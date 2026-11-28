/**
 * 电子书目录遍历（主进程）——`picker:list-ebooks` 的实现核心。
 *
 * ⚠ **返回值必须显式表达遍历完整性**（v0.5，委托 R5）：旧实现只回路径数组，三处静默丢范围——
 * ① 数量上限截断；② 深度上限截断；③ 子目录读取失败（权限/竞态删除）。对账方（ScanService）
 * 拿到"没扫到"无法区分"确认删除"与"没扫到"，会把整库收录误标缺失（根离线 = 全部消失）。
 * 现在的语义：**只有"成功列出过内容"的目录才算覆盖范围**（coveredDirs），缺失判定只对覆盖范围成立。
 */
import { promises as fs } from 'node:fs'
import type { Dirent } from 'node:fs'
import { extname, join } from 'node:path'
import { EBOOK_EXTENSIONS } from '@shared/ipc'
import type { EbookFileInfo, EbookListing } from '@core/ports/picker'

const EBOOK_EXT_SET = new Set<string>(EBOOK_EXTENSIONS)

/** 防误选巨大目录树的保护上限（沿用旧值；命中即 truncated，绝不静默当全量） */
const MAX_SCAN = 2000
const MAX_DEPTH = 12

export async function collectEbooks(
  dir: string,
  recursive: boolean
): Promise<EbookListing> {
  const files: EbookFileInfo[] = []
  const coveredDirs: string[] = []
  const subdirsSeen: string[] = []
  const state = { truncatedByCount: false, truncatedByDepth: false, unreadableDirs: 0 }
  const rootReadable = await walk(dir, recursive, files, coveredDirs, subdirsSeen, state, 0)
  return {
    files,
    coveredDirs,
    subdirsSeen,
    rootError: !rootReadable,
    unreadableDirs: state.unreadableDirs,
    truncatedByCount: state.truncatedByCount,
    truncatedByDepth: state.truncatedByDepth
  }
}

/**
 * 深度优先遍历。返回值 = **这个目录是否成功列出**（根目录失败 → rootError；
 * 子目录失败只减覆盖范围，不打断整次扫描——旧语义保留）。
 * ⚠ 覆盖记账（验收 f264bd1b 问题5/6）：
 * - 只有**文件枚举完整走完**的目录才进 coveredDirs——数量截断发生在本目录文件循环中途时
 *   本目录**不算覆盖**（readdir 成功 ≠ 候选处理完整，否则第 2001 个仍存在的书被误标缺失）；
 * - 完整列出的目录把其子目录路径记入 subdirsSeen——父目录完整列出而某收录父目录不在其中
 *   = "确认不存在"（整子目录被移走的缺失判定依据），与"不可读/被截断"（保留原状态）区分。
 */
async function walk(
  dir: string,
  recursive: boolean,
  files: EbookFileInfo[],
  coveredDirs: string[],
  subdirsSeen: string[],
  state: { truncatedByCount: boolean; truncatedByDepth: boolean; unreadableDirs: number },
  depth: number
): Promise<boolean> {
  if (files.length >= MAX_SCAN) {
    state.truncatedByCount = true
    return false // 这个目录还没列就走不到——不算覆盖
  }
  if (depth > MAX_DEPTH) {
    state.truncatedByDepth = true
    return false
  }
  let entries: Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    if (depth === 0) return false // 根不可读（离线/权限）→ 调用方不得改任何缺失状态
    state.unreadableDirs++
    return false // 子目录不可读 → 只是不覆盖它，不整体失败
  }
  const subdirs: string[] = []
  let truncatedHere = false
  for (const it of entries) {
    if (it.isFile() && EBOOK_EXT_SET.has(extname(it.name).slice(1).toLowerCase())) {
      if (files.length >= MAX_SCAN) {
        state.truncatedByCount = true
        truncatedHere = true
        break
      }
      const path = join(dir, it.name)
      try {
        const st = await fs.stat(path)
        files.push({ path, size: st.size, mtimeMs: st.mtimeMs })
      } catch {
        // stat 失败（列出后瞬间消失）：不给 stat 也没法跳过——干脆不当发现过
        // （其所在目录已覆盖 → 对账会把它标缺失，语义正确）
      }
    } else if (recursive && it.isDirectory() && !it.name.startsWith('.')) {
      subdirs.push(join(dir, it.name))
    }
  }
  if (!truncatedHere) {
    // 文件枚举完整走完 = 本目录覆盖成立 + 子目录清单可信
    coveredDirs.push(dir)
    subdirsSeen.push(...subdirs)
  }
  for (const sub of subdirs) {
    if (files.length >= MAX_SCAN) {
      state.truncatedByCount = true
      break // 后续子树未遍历——不进任何覆盖账
    }
    await walk(sub, recursive, files, coveredDirs, subdirsSeen, state, depth + 1)
  }
  return true
}

/** 排序收敛一处（与旧实现同口径：zh-Hans-CN localeCompare，稳定展示序） */
export function sortListing(listing: EbookListing): EbookListing {
  return {
    ...listing,
    files: [...listing.files].sort((a, b) => a.path.localeCompare(b.path, 'zh-Hans-CN')),
    coveredDirs: [...listing.coveredDirs].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')),
    subdirsSeen: [...listing.subdirsSeen].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
  }
}
