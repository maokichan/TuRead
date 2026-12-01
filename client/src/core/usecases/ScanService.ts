/**
 * IScanService —— **映射库与真实路径的对账**（应用服务 / 用例层，v0.4.0 新增；v0.5 R5 重写对账核心）。
 * 依据：`client/docs/data-model.md` §6.1 + `client/docs/contracts/services-container.md` IScanService 节。
 *
 * **为什么需要它**：映射库（`mode='mapped'`）**不能导入** —— 书只能在真实路径上添加
 * （DATA_MODEL D5）。所以"让书库跟着文件夹走"的唯一入口就是**扫描对账**。
 *
 * **对账语义**（不是"重新导入一遍"）：
 * - 磁盘上有、库里没有 → 读文件 → `importBook(origin='scan')`（指纹去重仍生效）；
 * - 库里有、确认磁盘上没了 → **标 `missing`**（**不删收录、不删笔记、不删阅读状态**）；
 * - 又回来了 → 清掉 `missing`；
 * - 路径变了但指纹相同 → `importBook` 的 upsert 更新 `file_path` 与收录路径。
 *
 * **R5 一致性三纪律**（委托定）：
 * 1. **对账按本次最终状态**：缺失判定在导入阶段**之后**重读 holdings——同指纹移动在阶段①已把
 *    收录指向新路径，不能用扫描前的旧路径快照再次把已更新的收录标 missing（交接时的实锤错误）。
 * 2. **缺失判定只对覆盖范围成立**：遍历返回 `coveredDirs`（成功列过的目录）与截断/不可读标志；
 *    根不可读 → 整次对账不改动任何缺失状态（BizError）；未覆盖范围的原状态**原样保留**。
 * 3. **未变化文件跳过整文件重读**：收录上有 stat 快照（size+mtime，本服务写入），一致即跳过
 *    readFile+importBook——大库反复对账不再读遍整库文件（性能口，委托 R5 实测项）。
 *
 * **触发**（`reconcile`）：进入映射库 / 返回书库域 / 窗口回焦点的自动对账走**节流 + 单飞合并**
 * （AUTO_MIN_INTERVAL_MS 内跳过；在飞请求合并）；手动「掃描」与建库后扫描走 `scanLibrary`
 * （总是执行）。⚠ **不做 `fs.watch`**（用户既定取舍：监听开销不会更低）。
 */
import type { ILibraryStore } from '@core/ports/store'
import type { EbookListing } from '@core/ports/picker'
import type { Holding } from '@core/domain/types'
import { BizError } from '@core/domain/errors'
import { basename, extToFormat } from '@core/domain/format'
import type { IBookService } from './BookService'

/** 遍历不完整的细节（`coverage` 非 null 时缺失判定只对 coveredDirs 生效，UI 给可理解提示） */
export interface ScanCoverageProblem {
  /** 读不动而跳过的子目录数（权限/竞态删除）——其下收录保留原状态 */
  unreadableDirs: number
  /** 数量上限截断 */
  truncatedByCount: boolean
  /** 深度上限截断 */
  truncatedByDepth: boolean
}

export interface ScanSummary {
  /** 本次扫到的磁盘文件数 */
  found: number
  /** 新增收录数 */
  added: number
  /** 指纹命中（已在库中）的数量 */
  reused: number
  /** stat 未变跳过整文件重读的数量（性能口径；`found = added+reused+unchanged+failed 中实际处理的`） */
  unchanged: number
  /** 标记为"来源缺失"的收录数 */
  missing: number
  /** 恢复（重新出现）的收录数 */
  restored: number
  /** 逐条失败（读不动/格式不认识） */
  failed: number
  /** 每条失败的原因与路径（与 `failed` 同长；日志/诊断用，不进库） */
  failures: Array<{ path: string; reason: string }>
  /** null = 完整覆盖；非 null = 遍历不完整（缺失判定已按覆盖范围收敛） */
  coverage: ScanCoverageProblem | null
}

export interface IScanService {
  /**
   * 扫描一个映射库并对其收录做对账（**全量执行**：手动「掃描」/建库后扫描）。
   * 根不可读 → 抛 `BizError`（缺失状态原样保留）。
   */
  scanLibrary(libraryId: string): Promise<ScanSummary>
  /**
   * 自动触发的**有节制对账**（进入映射库 / 回书库域 / 窗口回焦点）：
   * 同库在飞请求合并返回同一个 Promise；距上次执行不足 `AUTO_MIN_INTERVAL_MS` → 返回 null（跳过）。
   * 需要立刻全量跑的场合（手动按钮）用 `scanLibrary`。
   */
  reconcile(libraryId: string): Promise<ScanSummary | null>
  /** 自动对账的最小间隔（毫秒）；测试可注入更小值 */
  readonly autoMinIntervalMs: number
}

export class ScanService implements IScanService {
  private readonly inflight = new Map<string, Promise<ScanSummary>>()
  private readonly lastRunAt = new Map<string, number>()
  readonly autoMinIntervalMs: number

  constructor(
    private listEbooks: (dir: string, recursive: boolean) => Promise<EbookListing>,
    private readFile: (path: string) => Promise<ArrayBuffer>,
    private books: IBookService,
    private store: ILibraryStore,
    /** 自动对账节流窗（默认 10s；"有节制"：不因每次小导航/焦点抖动读遍整库） */
    autoMinIntervalMs = 10_000
  ) {
    this.autoMinIntervalMs = autoMinIntervalMs
  }

  async scanLibrary(libraryId: string): Promise<ScanSummary> {
    return this.runTracked(libraryId)
  }

  async reconcile(libraryId: string): Promise<ScanSummary | null> {
    const inFlight = this.inflight.get(libraryId)
    if (inFlight) return inFlight // 合并并发请求：在飞的那次就是结果
    const last = this.lastRunAt.get(libraryId) ?? 0
    if (Date.now() - last < this.autoMinIntervalMs) return null // 节流窗内跳过
    return this.runTracked(libraryId)
  }

  /** 单飞：同库并发只跑一次；失败也记账（避免反复撞同一个错误） */
  private runTracked(libraryId: string): Promise<ScanSummary> {
    const existing = this.inflight.get(libraryId)
    if (existing) return existing
    const p = this.doScan(libraryId).finally(() => {
      this.inflight.delete(libraryId)
      this.lastRunAt.set(libraryId, Date.now())
    })
    this.inflight.set(libraryId, p)
    return p
  }

  private async doScan(libraryId: string): Promise<ScanSummary> {
    const library = await this.store.getLibrary(libraryId)
    if (!library) throw new Error('書庫不存在')
    if (library.mode !== 'mapped') throw new Error('只有映射庫需要掃描（自建庫的書靠導入）')
    const root = library.rootPath
    if (!root) throw new Error('映射庫沒有跟蹤文件夾')

    const summary: ScanSummary = {
      found: 0,
      added: 0,
      reused: 0,
      unchanged: 0,
      missing: 0,
      restored: 0,
      failed: 0,
      failures: [],
      coverage: null
    }

    // ⓪ 遍历（完整性显式表达；本服务只信 coveredDirs 内的"没了"）
    const listing = await this.listEbooks(root, true)
    if (listing.rootError) {
      // 根离线/权限失败 ≠ 全部删除：缺失状态原样保留，给人话
      throw new BizError(
        `跟蹤文件夾目前不可讀（離線或無權限）：${root}——本次對賬未改動任何缺失狀態`
      )
    }
    summary.found = listing.files.length
    const covered = new Set(listing.coveredDirs.map(normalizePath))
    const subdirsSeen = new Set(listing.subdirsSeen.map(normalizePath))
    if (listing.unreadableDirs > 0 || listing.truncatedByCount || listing.truncatedByDepth) {
      summary.coverage = {
        unreadableDirs: listing.unreadableDirs,
        truncatedByCount: listing.truncatedByCount,
        truncatedByDepth: listing.truncatedByDepth
      }
    }

    // 对账基线：扫描**开始时**的收录（路径 → 收录），用于"这条路径是否已有收录"与 stat 比对。
    // ⚠ 只用它判断"路径已知"，**缺失判定不用它**（纪律 1：按导入后的最终状态）。
    const before = await this.store.listHoldings(libraryId)
    const byPath = new Map<string, Holding>()
    for (const h of before) if (h.path) byPath.set(normalizePath(h.path), h)

    // ① 磁盘 → 库（未变化跳过；变了/新文件才读）
    const seen = new Set<string>()
    for (const file of listing.files) {
      const key = normalizePath(file.path)
      seen.add(key)
      const prev = byPath.get(key)
      const snapshotUnchanged =
        prev != null && prev.fileSize != null && prev.fileMtime != null &&
        prev.fileSize === file.size && prev.fileMtime === Math.round(file.mtimeMs)
      if (snapshotUnchanged) {
        if (prev.missing) {
          // 文件回来了且内容未变：只清缺失，不重读（笔记/进度本来就留着）
          await this.store.setHoldingMissing(libraryId, prev.editionId, false)
          summary.restored++
        }
        summary.unchanged++
        continue
      }
      try {
        const buffer = await this.readFile(file.path)
        const res = await this.books.importBook(
          buffer,
          basename(file.path),
          extToFormat(basename(file.path)),
          file.path,
          libraryId,
          'scan'
        )
        if (res.reused) summary.reused++
        else summary.added++
        // upsert（addHolding ON CONFLICT）已把 path 指到当前路径并清了 missing；
        // 这里补记 stat 快照（下次未变化即跳过）。旧收录若原本缺失 → 视为恢复。
        await this.store.setHoldingScanStat(libraryId, res.edition.id, {
          size: file.size,
          mtimeMs: file.mtimeMs
        })
        if (prev?.missing) summary.restored++
      } catch (err) {
        // 与 ImportQueue 的 import-failed 同口径：失败必须带"哪本、为什么"，只给个数字无法排查
        summary.failed++
        summary.failures.push({ path: file.path, reason: (err as Error).message })
      }
    }

    // ② 库 → 磁盘：**重读 holdings**（阶段①的 upsert 已把移动/改名的收录指向最终路径）。
    //    缺失判据（覆盖模型 + 祖先链证明）：
    //    ① 父目录本次枚举完整且最终路径不在磁盘结果 → 确认缺失；
    //    ② 沿映射根内祖先链向上找：某祖先的父目录已完整枚举且**没有列出该祖先** → 整支子树被移出，确认缺失；
    //    ③ 若祖先已出现在子目录清单中（但自身不可读/被截断/未遍历）或向上未遇完整覆盖 → 状态未知，保留原状。
    const rootKey = normalizePath(root)
    const current = await this.store.listHoldings(libraryId)
    for (const h of current) {
      if (!h.path) continue
      if (seen.has(normalizePath(h.path))) continue
      const parent = h.parentPath ?? parentDir(h.path)
      if (!parent) continue
      const parentKey = normalizePath(parent)
      if (!isMissingConfirmed(parentKey, rootKey, covered, subdirsSeen)) continue
      if (h.missing) continue // 已经是缺失态，不重复计数
      await this.store.setHoldingMissing(libraryId, h.editionId, true)
      summary.missing++
    }

    return summary
  }
}

/** 路径归一（与主进程 `holdings.parent_path` 同口径：去尾分隔符 + 统一反斜杠 + 小写比较） */
function normalizePath(p: string): string {
  return p.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase()
}

/** 父目录（对收录上没存 parent_path 的兜底；归一交给 normalizePath） */
function parentDir(filePath: string): string | undefined {
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'))
  if (idx <= 0) return undefined
  return filePath.slice(0, idx)
}

/** 父目录的父目录（"确认不存在"推断用；入参/出参都是未归一路径） */
function parentOf(dir: string): string {
  const idx = Math.max(dir.lastIndexOf('\\'), dir.lastIndexOf('/'))
  return idx > 0 ? dir.slice(0, idx) : dir
}

/**
 * 在映射根内沿祖先链寻找可靠的缺失证明：
 * - 直接父目录已完整覆盖 → 确认缺失；
 * - 否则沿祖先链向上到映射根：遇到首个已完整覆盖的祖先父目录时，若未列出该祖先则确认缺失；
 *   若已列出该祖先（说明该祖先自身不可读/被截断/未遍历）则状态未知，不标缺失。
 */
function isMissingConfirmed(
  parentKey: string,
  rootKey: string,
  covered: Set<string>,
  subdirsSeen: Set<string>
): boolean {
  if (covered.has(parentKey)) return true
  let cur = parentKey
  while (cur !== rootKey && cur.startsWith(`${rootKey}\\`)) {
    const ancParent = parentOf(cur)
    if (ancParent === cur) break
    if (covered.has(ancParent)) {
      return !subdirsSeen.has(cur)
    }
    cur = ancParent
  }
  return false
}
