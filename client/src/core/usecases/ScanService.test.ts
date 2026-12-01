/* @test-asset
{
  "id": "client.unit.scan-service",
  "kind": "regression",
  "target": [
    "client/src/core/usecases/ScanService.ts"
  ],
  "proves": "注入存储与文件访问时的扫描完整性、对账和调度规则",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * ScanService 单测 —— R5「映射书库与磁盘状态同步」的对账判据。
 * 依据：contracts/services-container.md IScanService 节（完整性/最终状态/未变化跳过）。
 *
 * 分工口径（migrate.test.ts 先例）：**单测验判据**（对账语义、覆盖范围收敛、节流合并），
 * 真实文件系统夹具只用来喂 `listEbooks`/`readFile` 注入件；SQLite 侧（stat 快照列、
 * missing 持久化）由 Electron 侧 `library` 探针跑真链路验证（better-sqlite3 是 Electron ABI）。
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ScanService, type ScanSummary } from './ScanService'
import type { IBookService, ImportResult } from './BookService'
import { collectEbooks } from '../../main/fs/collectEbooks'
import type { EbookListing } from '@core/ports/picker'
import type { EditionRecord, Holding, LibraryEntry } from '@core/domain/types'
import type { ILibraryStore } from '@core/ports/store'

// ————— 内存版 ILibraryStore（只实现扫描对账碰到的面；upsert/addHolding 仿真真实 SQL 语义）—————

interface FakeState {
  libraries: Map<string, LibraryEntry>
  holdings: Map<string, Holding> // key = `${libraryId}|${editionId}`
  editions: Map<string, EditionRecord>
  missingCalls: Array<{ libraryId: string; editionId: string; missing: boolean }>
  statCalls: Array<{ libraryId: string; editionId: string; size: number; mtimeMs: number }>
}

function fakeStore(state: FakeState): ILibraryStore {
  const hkey = (libraryId: string, editionId: string): string => `${libraryId}|${editionId}`
  const store = {
    async getLibrary(id: string): Promise<LibraryEntry | null> {
      return state.libraries.get(id) ?? null
    },
    async listHoldings(libraryId: string): Promise<Holding[]> {
      return [...state.holdings.values()].filter((h) => h.libraryId === libraryId)
    },
    async addHolding(h: Holding): Promise<void> {
      // 仿真真实 upsert：path/parent/missing 全随新值；container/sort/addedAt 保留旧值
      const prev = state.holdings.get(hkey(h.libraryId, h.editionId))
      state.holdings.set(hkey(h.libraryId, h.editionId), {
        ...h,
        containerId: h.containerId ?? prev?.containerId ?? null,
        sort: prev?.sort ?? h.sort,
        addedAt: prev?.addedAt ?? h.addedAt,
        fileSize: h.fileSize ?? prev?.fileSize,
        fileMtime: h.fileMtime ?? prev?.fileMtime
      })
    },
    async setHoldingMissing(libraryId: string, editionId: string, missing: boolean): Promise<void> {
      state.missingCalls.push({ libraryId, editionId, missing })
      const h = state.holdings.get(hkey(libraryId, editionId))
      if (h) h.missing = missing
    },
    async setHoldingScanStat(
      libraryId: string,
      editionId: string,
      stat: { size: number; mtimeMs: number }
    ): Promise<void> {
      state.statCalls.push({ libraryId, editionId, ...stat })
      const h = state.holdings.get(hkey(libraryId, editionId))
      if (h) {
        h.fileSize = stat.size
        h.fileMtime = Math.round(stat.mtimeMs)
      }
    },
    async upsertEdition(record: EditionRecord): Promise<EditionRecord> {
      const prev = state.editions.get(record.id)
      const next = { ...record }
      if (prev) next.createdAt = prev.createdAt
      state.editions.set(record.id, next)
      return next
    },
    async findEditionByFingerprint(fp: { hash: string }): Promise<EditionRecord | null> {
      for (const e of state.editions.values()) if (e.fingerprint.hash === fp.hash) return e
      return null
    }
  } as unknown as ILibraryStore
  return store
}

/** 内存版 IBookService.importBook 与"一套 state 配齐"的装配入口（见 assemble） */

function listing(partial: Partial<EbookListing> & { files?: EbookListing['files'] }): EbookListing {
  return {
    files: partial.files ?? [],
    coveredDirs: partial.coveredDirs ?? [],
    subdirsSeen: partial.subdirsSeen ?? [],
    rootError: partial.rootError ?? false,
    unreadableDirs: partial.unreadableDirs ?? 0,
    truncatedByCount: partial.truncatedByCount ?? false,
    truncatedByDepth: partial.truncatedByDepth ?? false
  }
}

function makeState(root: string | undefined): FakeState {
  return {
    libraries: new Map([
      [
        'L1',
        {
          id: 'L1',
          name: '測試映射庫',
          mode: 'mapped',
          rootPath: root,
          sort: 0,
          createdAt: 1
        } as LibraryEntry
      ]
    ]),
    holdings: new Map(),
    editions: new Map(),
    missingCalls: [],
    statCalls: []
  }
}

// 注意：fakeBooks 内部引用 fakeStore 的方式 —— 直接把同一个 store 实例闭包进去更直白。
// 上面为了可读性拆了几个辅助层，这里提供一个"一套 state 配齐"的装配函数统一入口。
function assemble(state: FakeState, opts: { failPaths?: string[] } = {}): {
  scan: ScanService
  readPaths: string[]
} {
  const books = {
    async importBook(
      _file: ArrayBuffer,
      _name: string,
      _format: unknown,
      filePath: string,
      libraryId: string,
      origin?: 'scan' | 'import'
    ): Promise<ImportResult> {
      readPaths.push(filePath)
      if (opts.failPaths?.includes(filePath)) throw new Error('boom')
      const hash = `hash-${filePath.toLowerCase()}`
      const existing = [...state.editions.values()].find((e) => e.fingerprint.hash === hash)
      const edition: EditionRecord = {
        id: existing?.id ?? `e-${filePath}`,
        work: null,
        fingerprint: { algorithm: 'md5-sample3-v1', hash, size: 1 },
        metadata: { title: filePath },
        format: 'EPUB',
        filePath,
        createdAt: existing?.createdAt ?? 1
      } as EditionRecord
      state.editions.set(edition.id, edition)
      const prevHolding = [...state.holdings.values()].find(
        (h) => h.libraryId === libraryId && h.editionId === edition.id
      )
      const holding: Holding = {
        libraryId,
        editionId: edition.id,
        containerId: prevHolding?.containerId ?? null,
        origin: origin ?? 'import',
        path: filePath,
        parentPath: filePath.replace(/[\\/]+$/, '').replace(/\/+/g, '\\').split('\\').slice(0, -1).join('\\'),
        missing: false,
        sort: prevHolding?.sort ?? 0,
        addedAt: prevHolding?.addedAt ?? 1
      }
      state.holdings.set(`${libraryId}|${edition.id}`, {
        ...holding,
        fileSize: holding.fileSize ?? prevHolding?.fileSize,
        fileMtime: holding.fileMtime ?? prevHolding?.fileMtime
      })
      return { edition, holding, reused: existing != null }
    }
  } as unknown as IBookService
  const readPaths: string[] = []
  const readFile = async (path: string): Promise<ArrayBuffer> => {
    readPaths.push(path)
    return readFileSync(path).buffer as ArrayBuffer
  }
  const scan = new ScanService(
    async (dir) => realListEbooks(dir),
    readFile,
    books,
    fakeStore(state),
    60_000 // 节流窗拉大：单测里 reconcile 的节流行为用小窗的专门用例另测
  )
  return { scan, readPaths }
}

/** 真实目录扫描注入件（临时目录夹具 → EbookListing；与主进程 collectEbooks 同语义的简化版） */
async function realListEbooks(dir: string, recursive = true): Promise<EbookListing> {
  const files: EbookListing['files'] = []
  const coveredDirs: string[] = []
  const subdirsSeen: string[] = []
  const walk = async (d: string, depth: number): Promise<boolean> => {
    const { readdirSync, statSync, existsSync } = await import('node:fs')
    if (!existsSync(d)) return false
    let entries: Array<import('node:fs').Dirent>
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      return false
    }
    coveredDirs.push(d)
    const subs: string[] = []
    for (const it of entries) {
      const full = join(d, it.name)
      if (it.isFile() && /\.(epub|pdf)$/i.test(it.name)) {
        const st = statSync(full)
        files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs })
      } else if (recursive && it.isDirectory() && !it.name.startsWith('.')) {
        subs.push(full)
        subdirsSeen.push(full)
      }
    }
    for (const s of subs) await walk(s, depth + 1)
    return true
  }
  const rootOk = await walk(dir, 0)
  return listing({ files, coveredDirs, subdirsSeen, rootError: !rootOk })
}

function holdingOf(state: FakeState, editionId: string): Holding | undefined {
  for (const h of state.holdings.values()) if (h.editionId === editionId) return h
  return undefined
}

// ————— 用例 —————

describe('ScanService 对账（R5 一致性）', () => {
  it('同指纹移动：收录指向新路径，不再被旧路径快照误标缺失（交接时的实锤错误）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-scan-move-'))
    try {
      const oldDir = join(root, '舊位置')
      const newDir = join(root, '新位置')
      mkdirSync(oldDir)
      mkdirSync(newDir)
      const content = 'fake epub bytes'
      writeFileSync(join(newDir, 'book.epub'), content) // 文件已移动到新位置

      const state = makeState(root)
      // 预置：收录还在旧路径（parent_path 已随旧位置落库）
      state.holdings.set('L1|e1', {
        libraryId: 'L1',
        editionId: 'e1',
        containerId: null,
        origin: 'scan',
        path: join(oldDir, 'book.epub'),
        parentPath: oldDir,
        missing: false,
        sort: 0,
        addedAt: 1
      })
      state.editions.set('e1', {
        id: 'e1',
        work: null,
        fingerprint: { algorithm: 'md5-sample3-v1', hash: `hash-${join(newDir, 'book.epub').toLowerCase()}` },
        metadata: {},
        format: 'EPUB',
        filePath: join(oldDir, 'book.epub'),
        createdAt: 1
      } as EditionRecord)

      const { scan } = assemble(state)
      const s = await scan.scanLibrary('L1')

      expect(s.missing).toBe(0) // ← 旧实现这里会把刚更新的收录再标 missing
      expect(s.reused).toBe(1)
      expect(s.restored).toBe(0)
      const h = holdingOf(state, 'e1')
      expect(h?.path).toBe(join(newDir, 'book.epub')) // 有效路径已更新
      expect(h?.missing).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('文件删除 → 标缺失，收录/笔记数据不动（只标不删）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-scan-del-'))
    try {
      const state = makeState(root)
      state.holdings.set('L1|e1', {
        libraryId: 'L1',
        editionId: 'e1',
        containerId: null,
        origin: 'scan',
        path: join(root, 'gone.epub'),
        parentPath: root,
        missing: false,
        sort: 0,
        addedAt: 1
      })
      const { scan } = assemble(state)
      const s = await scan.scanLibrary('L1')
      expect(s.missing).toBe(1)
      expect(state.holdings.has('L1|e1')).toBe(true) // 收录还在
      expect(holdingOf(state, 'e1')?.missing).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('文件回来 + stat 快照一致 → 只清缺失，不重读整文件', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-scan-back-'))
    try {
      const content = 'fake epub bytes'
      const path = join(root, 'book.epub')
      writeFileSync(path, content)
      const { statSync } = await import('node:fs')
      const st = statSync(path)
      const state = makeState(root)
      state.holdings.set('L1|e1', {
        libraryId: 'L1',
        editionId: 'e1',
        containerId: null,
        origin: 'scan',
        path,
        parentPath: root,
        missing: true,
        fileSize: st.size,
        fileMtime: Math.round(st.mtimeMs),
        sort: 0,
        addedAt: 1
      })
      const { scan, readPaths } = assemble(state)
      const s = await scan.scanLibrary('L1')
      expect(s.restored).toBe(1)
      expect(s.unchanged).toBe(1)
      expect(readPaths).toHaveLength(0) // 未重读文件
      expect(holdingOf(state, 'e1')?.missing).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('根离线 → BizError，缺失状态原样保留', async () => {
    const state = makeState('X:\\不存在的根\\離線盤')
    state.holdings.set('L1|e1', {
      libraryId: 'L1',
      editionId: 'e1',
      containerId: null,
      origin: 'scan',
      path: 'X:\\不存在的根\\離線盤\\book.epub',
      parentPath: 'X:\\不存在的根\\離線盤',
      missing: false,
      sort: 0,
      addedAt: 1
    })
    const scan = new ScanService(
      async () => listing({ rootError: true, coveredDirs: [] }),
      async () => new ArrayBuffer(0),
      {} as IBookService,
      fakeStore(state)
    )
    await expect(scan.scanLibrary('L1')).rejects.toThrow(/不可讀/)
    expect(state.missingCalls).toHaveLength(0) // 一次缺失状态都没动
  })

  it('局部遍历失败/截断 → 未覆盖范围的缺失状态保留，覆盖范围内正常判定', async () => {
    const state = makeState('C:\\lib')
    const dirUnreadable = 'C:\\lib\\權限子目錄'
    state.holdings.set('L1|e-unreadable', {
      libraryId: 'L1',
      editionId: 'e-unreadable',
      containerId: null,
      origin: 'scan',
      path: join(dirUnreadable, 'a.epub'),
      parentPath: dirUnreadable,
      missing: false,
      sort: 0,
      addedAt: 1
    })
    state.holdings.set('L1|e-root', {
      libraryId: 'L1',
      editionId: 'e-root',
      containerId: null,
      origin: 'scan',
      path: join('C:\\lib', 'gone.epub'),
      parentPath: 'C:\\lib',
      missing: false,
      sort: 0,
      addedAt: 1
    })
    const scan = new ScanService(
      async () =>
        listing({
          files: [],
          coveredDirs: ['C:\\lib'], // 只有根被成功覆盖；子目录读不动 → 不在覆盖范围
          subdirsSeen: ['C:\\lib\\權限子目錄'], // 父目录列出了它（目录存在，只是读不动）→ 不构成"确认不存在"
          unreadableDirs: 1
        }),
      async () => new ArrayBuffer(0),
      {} as IBookService,
      fakeStore(state)
    )
    const s = await scan.scanLibrary('L1')
    expect(s.coverage).toEqual({ unreadableDirs: 1, truncatedByCount: false, truncatedByDepth: false })
    // 覆盖范围内的确认缺失 → 标
    expect(holdingOf(state, 'e-root')?.missing).toBe(true)
    // 未覆盖范围（读不动的子目录）→ 原状态保留
    expect(holdingOf(state, 'e-unreadable')?.missing).toBe(false)
    expect(state.missingCalls).toHaveLength(1)
  })

  it('数量截断：本目录不算覆盖 → 截断点后仍存在的书不误标缺失（验收问题5）', async () => {
    const state = makeState('C:\\lib')
    state.holdings.set('L1|e-late', {
      libraryId: 'L1',
      editionId: 'e-late',
      containerId: null,
      origin: 'scan',
      path: 'C:\\lib\\第2001本.epub',
      parentPath: 'C:\\lib',
      missing: false,
      sort: 0,
      addedAt: 1
    })
    const scan = new ScanService(
      async () =>
        listing({
          files: [],
          coveredDirs: [], // 根目录文件循环中途截断 → 本目录不算覆盖
          truncatedByCount: true
        }),
      async () => new ArrayBuffer(0),
      {} as IBookService,
      fakeStore(state)
    )
    const s2 = await scan.scanLibrary('L1')
    expect(s2.coverage?.truncatedByCount).toBe(true)
    expect(holdingOf(state, 'e-late')?.missing).toBe(false) // 未覆盖：保留原状态
    expect(state.missingCalls).toHaveLength(0)
  })

  it('整子目录移走：父目录完整列出且不含它 → 确认缺失（验收问题6）', async () => {
    const state = makeState('C:\\lib')
    // 收录还在已移走的 chapter 子目录下
    state.holdings.set('L1|e-moved', {
      libraryId: 'L1',
      editionId: 'e-moved',
      containerId: null,
      origin: 'scan',
      path: 'C:\\lib\\chapter\\book.epub',
      parentPath: 'C:\\lib\\chapter',
      missing: false,
      sort: 0,
      addedAt: 1
    })
    const scan = new ScanService(
      async () =>
        listing({
          files: [],
          coveredDirs: ['C:\\lib'], // 根完整列出，chapter 已不在其中
          subdirsSeen: ['C:\\lib\\other'] // 根下只剩 other
        }),
      async () => new ArrayBuffer(0),
      {} as IBookService,
      fakeStore(state)
    )
    const s2 = await scan.scanLibrary('L1')
    expect(s2.missing).toBe(1)
    expect(holdingOf(state, 'e-moved')?.missing).toBe(true)
  })

  it('新增文件 → 建收录并写 stat 快照', async () => {
    const root = mkdtempSync(join(tmpdir(), 'turead-scan-add-'))
    try {
      writeFileSync(join(root, 'new.epub'), 'fake epub bytes')
      const state = makeState(root)
      const { scan } = assemble(state)
      const s = await scan.scanLibrary('L1')
      expect(s.added).toBe(1)
      expect(state.statCalls).toHaveLength(1)
      expect(state.statCalls[0].libraryId).toBe('L1')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('深层祖先目录移出与移回（真实临时目录 + collectEbooks）：多层子树移出标缺失，移回恢复', async () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'turead-scan-ancestor-'))
    try {
      const root = join(sandbox, '映射根')
      const outside = join(sandbox, '外部暫存')
      const catDir = join(root, '分類')
      const subDir = join(catDir, '子類')
      const bookPath = join(subDir, '書.epub')
      mkdirSync(subDir, { recursive: true })
      mkdirSync(outside, { recursive: true })
      writeFileSync(bookPath, 'fake epub bytes')

      const state = makeState(root)
      // 另一书库 L2 对同一 edition 持有有效路径（验证跨库互不误伤）
      state.libraries.set('L2', {
        id: 'L2',
        name: '另一映射庫',
        mode: 'mapped',
        rootPath: join(sandbox, '另一根'),
        sort: 1,
        createdAt: 1
      } as LibraryEntry)

      const { readPaths } = assemble(state)
      const books = {
        async importBook(
          _file: ArrayBuffer,
          _name: string,
          _format: unknown,
          filePath: string,
          libraryId: string,
          origin?: 'scan' | 'import'
        ): Promise<ImportResult> {
          readPaths.push(filePath)
          const hash = 'hash-same-book'
          const existing = [...state.editions.values()].find((e) => e.fingerprint.hash === hash)
          const edition: EditionRecord = {
            id: existing?.id ?? 'e-deep',
            work: null,
            fingerprint: { algorithm: 'md5-sample3-v1', hash, size: 15 },
            metadata: { title: '深層書' },
            format: 'EPUB',
            filePath,
            createdAt: existing?.createdAt ?? 1
          } as EditionRecord
          state.editions.set(edition.id, edition)
          const holding: Holding = {
            libraryId,
            editionId: edition.id,
            containerId: null,
            origin: origin ?? 'import',
            path: filePath,
            parentPath: filePath.replace(/[\\/]+$/, '').replace(/\/+/g, '\\').split('\\').slice(0, -1).join('\\'),
            missing: false,
            sort: 0,
            addedAt: 1
          }
          state.holdings.set(`${libraryId}|${edition.id}`, holding)
          return { edition, holding, reused: existing != null }
        }
      } as unknown as IBookService
      const scan = new ScanService(
        (dir, recursive) => collectEbooks(dir, recursive),
        async (p) => readFileSync(p).buffer as ArrayBuffer,
        books,
        fakeStore(state),
        60_000
      )

      // 首次扫描入库
      const s1 = await scan.scanLibrary('L1')
      expect(s1.added).toBe(1)
      expect(holdingOf(state, 'e-deep')?.missing).toBe(false)

      // 另一库 L2 也收录该 edition
      state.holdings.set('L2|e-deep', {
        libraryId: 'L2',
        editionId: 'e-deep',
        containerId: null,
        origin: 'scan',
        path: join(sandbox, '另一根', '書.epub'),
        parentPath: join(sandbox, '另一根'),
        missing: false,
        sort: 0,
        addedAt: 1
      })

      // 把整个「分類」移出映射根
      const movedCat = join(outside, '分類')
      renameSync(catDir, movedCat)
      const s2 = await scan.scanLibrary('L1')
      expect(s2.missing).toBe(1)
      expect(state.holdings.get('L1|e-deep')?.missing).toBe(true)
      expect(state.holdings.get('L2|e-deep')?.missing).toBe(false) // 跨库有效路径保留

      // 把「分類」移回映射根 → 恢复且 stat 未变免重读
      readPaths.length = 0
      renameSync(movedCat, catDir)
      const s3 = await scan.scanLibrary('L1')
      expect(s3.restored).toBe(1)
      expect(s3.unchanged).toBe(1)
      expect(readPaths).toHaveLength(0)
      expect(state.holdings.get('L1|e-deep')?.missing).toBe(false)

      // 库内改名移动：把「書.epub」移动到「新分類/改名.epub」并删空旧「分類」
      const newDir = join(root, '新分類')
      mkdirSync(newDir)
      const renamedPath = join(newDir, '改名.epub')
      renameSync(bookPath, renamedPath)
      rmSync(catDir, { recursive: true, force: true })
      const s4 = await scan.scanLibrary('L1')
      expect(s4.missing).toBe(0)
      expect(s4.reused).toBe(1)
      expect(state.holdings.get('L1|e-deep')?.path).toBe(renamedPath)
      expect(state.holdings.get('L1|e-deep')?.missing).toBe(false)
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })

  it('深层祖先存在于 subdirsSeen 但不可读/被深度或数量截断 → 不得标缺失', async () => {
    const state = makeState('C:\\lib')
    state.holdings.set('L1|e-unreadable-anc', {
      libraryId: 'L1',
      editionId: 'e-unreadable-anc',
      containerId: null,
      origin: 'scan',
      path: 'C:\\lib\\壞祖先\\子類\\book.epub',
      parentPath: 'C:\\lib\\壞祖先\\子類',
      missing: false,
      sort: 0,
      addedAt: 1
    })
    state.holdings.set('L1|e-deep-trunc', {
      libraryId: 'L1',
      editionId: 'e-deep-trunc',
      containerId: null,
      origin: 'scan',
      path: 'C:\\lib\\正常祖先\\超深\\末層\\book.epub',
      parentPath: 'C:\\lib\\正常祖先\\超深\\末層',
      missing: false,
      sort: 0,
      addedAt: 1
    })
    state.holdings.set('L1|e-absent-anc', {
      libraryId: 'L1',
      editionId: 'e-absent-anc',
      containerId: null,
      origin: 'scan',
      path: 'C:\\lib\\已移走分類\\子類\\孫類\\book.epub',
      parentPath: 'C:\\lib\\已移走分類\\子類\\孫類',
      missing: false,
      sort: 0,
      addedAt: 1
    })
    const scan = new ScanService(
      async () =>
        listing({
          files: [],
          coveredDirs: ['C:\\lib', 'C:\\lib\\正常祖先'],
          subdirsSeen: ['C:\\lib\\壞祖先', 'C:\\lib\\正常祖先', 'C:\\lib\\正常祖先\\超深'],
          unreadableDirs: 1,
          truncatedByDepth: true
        }),
      async () => new ArrayBuffer(0),
      {} as IBookService,
      fakeStore(state)
    )
    const s = await scan.scanLibrary('L1')
    expect(s.missing).toBe(1)
    expect(holdingOf(state, 'e-unreadable-anc')?.missing).toBe(false)
    expect(holdingOf(state, 'e-deep-trunc')?.missing).toBe(false)
    expect(holdingOf(state, 'e-absent-anc')?.missing).toBe(true)
  })
})

describe('ScanService reconcile（节流与单飞合并）', () => {
  function makeTimedScan(): { scan: ScanService; runs: number[] } {
    const runs: number[] = []
    const state = makeState('C:\\lib')
    const books = {
      async importBook(): Promise<ImportResult> {
        runs.push(Date.now())
        throw new Error('not expected in this test')
      }
    } as unknown as IBookService
    const scan = new ScanService(
      async () => {
        runs.push(1)
        return listing({})
      },
      async () => new ArrayBuffer(0),
      books,
      fakeStore(state),
      10_000
    )
    return { scan, runs }
  }

  it('同库并发 reconcile 合并为一次在飞扫描', async () => {
    const runs: number[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const slowScan = new ScanService(
      async () => {
        runs.push(1)
        await gate
        return listing({ files: [] })
      },
      async () => new ArrayBuffer(0),
      {} as IBookService,
      fakeStore(makeState('C:\\lib')),
      10_000
    )
    const p1 = slowScan.reconcile('L1')
    const p2 = slowScan.reconcile('L1')
    release()
    const [s1, s2] = await Promise.all([p1, p2])
    expect(s2).toBe(s1) // 同一个底层扫描 = 同一个结果对象（合并生效）
    expect(runs).toHaveLength(1) // 只跑了一次
  })

  it('节流窗内跳过（返回 null）；scanLibrary 总是执行', async () => {
    const { scan, runs } = makeTimedScan()
    const first = await scan.reconcile('L1')
    expect(first).not.toBeNull()
    const throttled = await scan.reconcile('L1')
    expect(throttled).toBeNull() // 节流窗内
    const before = runs.length
    await scan.scanLibrary('L1') // 手动口径：不受节流
    expect(runs.length).toBe(before + 1)
  })
})
