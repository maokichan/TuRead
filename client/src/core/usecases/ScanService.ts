import type { ILibraryStore } from '@core/ports/store'
import type { EbookListing } from '@core/ports/picker'
import { BizError } from '@core/domain/errors'
import { basename, extToFormat } from '@core/domain/format'
import { pathKey, pathWithin, PERSONAL_LIBRARY_ID } from '@core/domain/library'
import type { IBookService } from './BookService'

export interface ScanCoverageProblem {
  unreadableDirs: number
  truncatedByCount: boolean
  truncatedByDepth: boolean
}
export interface ScanSummary {
  found: number; added: number; reused: number; unchanged: number; missing: number; restored: number
  failed: number; failures: Array<{ path: string; reason: string }>; coverage: ScanCoverageProblem | null
}
export type ScanMode = 'discover' | 'recover'
export interface IScanService {
  scanSource(sourceId: string, mode?: ScanMode): Promise<ScanSummary>
  recoverDirectory(root: string): Promise<ScanSummary>
  reconcile(sourceId: string): Promise<ScanSummary | null>
  readonly autoMinIntervalMs: number
}
export class ScanService implements IScanService {
  private inflight = new Map<string, { mode: ScanMode; promise: Promise<ScanSummary> }>()
  private lastRunAt = new Map<string, number>()
  constructor(
    private listEbooks: (dir: string, recursive: boolean) => Promise<EbookListing>,
    private readFile: (path: string) => Promise<ArrayBuffer>,
    private books: IBookService,
    private store: ILibraryStore,
    readonly autoMinIntervalMs = 10_000
  ) {}


  async scanSource(sourceId: string, mode: ScanMode = 'discover'): Promise<ScanSummary> {
    const source = (await this.store.listSources()).find(s => s.id === sourceId)
    if (!source) throw new BizError('來源不存在')
    return this.run(source.id, source.rootPath, mode, source.id)
  }

  recoverDirectory(root: string): Promise<ScanSummary> {
    return this.run('recover:' + pathKey(root), root, 'recover')
  }

  async reconcile(sourceId: string): Promise<ScanSummary | null> {
    const running = this.inflight.get(sourceId)
    if (running) return running.promise
    if (Date.now() - (this.lastRunAt.get(sourceId) ?? 0) < this.autoMinIntervalMs) return null
    return this.scanSource(sourceId)
  }

  private async run(key: string, root: string, mode: ScanMode, sourceId?: string): Promise<ScanSummary> {
    const running = this.inflight.get(key)
    if (running) {
      if (running.mode === mode) return running.promise
      await running.promise.catch(() => undefined)
      return this.run(key, root, mode, sourceId)
    }
    const promise = this.doScan(root, mode, sourceId).finally(() => {
      this.inflight.delete(key)
      this.lastRunAt.set(key, Date.now())
    })
    this.inflight.set(key, { mode, promise })
    return promise
  }

  private async doScan(root: string, mode: ScanMode, sourceId?: string): Promise<ScanSummary> {
    const summary: ScanSummary = { found: 0, added: 0, reused: 0, unchanged: 0, missing: 0,
      restored: 0, failed: 0, failures: [], coverage: null }
    const listing = await this.listEbooks(root, true)
    if (listing.rootError) {
      if (sourceId) await this.store.setSourceUnavailable(sourceId, true)
      throw new BizError('來源文件夾目前不可讀（離線或無權限），未改動文件缺失狀態：' + root)
    }
    if (sourceId) await this.store.setSourceUnavailable(sourceId, false)
    summary.found = listing.files.length
    if (listing.unreadableDirs || listing.truncatedByCount || listing.truncatedByDepth) {
      summary.coverage = { unreadableDirs: listing.unreadableDirs,
        truncatedByCount: listing.truncatedByCount, truncatedByDepth: listing.truncatedByDepth }
    }
    const before = await this.store.listBookFiles()
    const held = new Set((await this.store.listHoldings(PERSONAL_LIBRARY_ID)).map(h => h.editionId))
    const byPath = new Map(before.filter(f => held.has(f.editionId) && !f.missing).map(f => [pathKey(f.path), f]))
    const seen = new Set<string>()
    for (const file of listing.files) {
      seen.add(pathKey(file.path))
      const previous = byPath.get(pathKey(file.path))
      if (mode === 'discover' && previous && previous.fileSize === file.size && previous.fileMtime === Math.round(file.mtimeMs)) {
        summary.unchanged++
        continue
      }
      try {
        const bytes = await this.readFile(file.path)
        let editionId: string | undefined
        if (mode === 'recover') {
          const restored = await this.books.restoreFile(bytes, file.path, undefined, sourceId)
          if (!restored) continue
          editionId = restored.id
          summary.restored++
        } else {
          const result = await this.books.importBook(bytes, basename(file.path), extToFormat(basename(file.path)), file.path, PERSONAL_LIBRARY_ID, 'scan')
          if (result.excluded) continue
          editionId = result.edition.id
          if (result.reused) summary.reused++
          else summary.added++
          if (before.some(f => f.editionId === editionId && f.missing)) summary.restored++
        }
        await this.store.saveBookFile({ editionId, path: file.path, sourceId, missing: false,
          fileSize: file.size, fileMtime: Math.round(file.mtimeMs) })
      } catch (err) {
        summary.failed++
        summary.failures.push({ path: file.path, reason: (err as Error).message })
      }
    }
    const covered = new Set(listing.coveredDirs.map(normalizePath))
    const subdirs = new Set(listing.subdirsSeen.map(normalizePath))
    for (const file of before) {
      if (file.missing || !pathWithin(file.path, root) || seen.has(pathKey(file.path))) continue
      const parent = parentDir(file.path)
      if (parent && isMissingConfirmed(normalizePath(parent), normalizePath(root), covered, subdirs)) {
        await this.store.setBookFileMissing(file.path, true)
        summary.missing++
      }
    }
    return summary
  }
}

function normalizePath(p: string): string {
  return pathKey(p).replace(/\//g, '\\')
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
