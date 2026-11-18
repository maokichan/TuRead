/**
 * ICoverQueue —— 封面缩略图异步提取（应用服务 / 用例层）。
 * 依据：client/docs/features/library.md（封面提取时机：导入后异步）。
 *
 * 为什么异步 + 队列：封面提取要读整个文件 + 解析（大 PDF 可达秒级）。导入时同步做会把
 * "选完文件"变成"卡住不动"；改成导入后串行后台跑，界面立刻可用，进度经事件上报。
 *
 * 编排（用例 = 编排多个能力服务）：
 *   IMetadataExtractor.extractFromFile（离屏解析：kookit getMetadata 在独立进程跑——
 *   主窗口主线程解析大库会饿死 UI）
 *   → makeThumbnail（canvas）→ ILibraryStore.setCover / updateEdition（落盘 + 记 coverPath）
 *
 * ⚠ 队列元素是 **edition id**（内容身份）——封面由内容决定，是 edition 级数据；与库无关。
 *
 * 纪律：串行（一次一本，避免 N 个大文件同时进内存）；可取消；单本失败不影响其余（事件上报）；
 * 负缓存只落「确认无内嵌封面」——瞬态失败（解析窗崩溃/超时、文件暂不可读）不落，下次
 * 「存量补封面」自然重试（判据 = NoCoverError；旧口径任何失败都落，解析窗崩一次 = 在途书
 * 跨重启永久无封面）。
 */
import type { ILibraryStore } from '@core/ports/store'
import type { IMetadataExtractor } from '@core/ports/metadata'
import type { IImageThumbnailer } from '@core/ports/image'
import { TypedEmitter } from '@core/ports/emitter'

/**
 * 「解析成功但确认无内嵌封面」——唯一落 `coverFailed` 负缓存的失败类。
 * 其余失败一律视作瞬态：不落标记，只经 `cover-failed` 事件上报。
 */
export class NoCoverError extends Error {}

export interface CoverSummary {
  total: number
  ok: number
  failed: number
  cancelled: boolean
}

export interface CoverQueueEvents {
  /** done/total 随队列增长而更新（导入过程中可继续入队） */
  progress: (done: number, total: number) => void
  'cover-ready': (editionId: string) => void
  'cover-failed': (editionId: string, message: string) => void
  done: (summary: CoverSummary) => void
}

export interface ICoverQueue extends TypedEmitter<CoverQueueEvents> {
  /** 入队提取封面（重复 id 只入队一次；已有 coverPath 的会被跳过） */
  enqueue(editionIds: string[]): void
  /** 取消剩余队列（正在处理的那本会跑完） */
  cancel(): void
  isRunning(): boolean
}

export class CoverQueue extends TypedEmitter<CoverQueueEvents> implements ICoverQueue {
  private queue: string[] = []
  private planned = new Set<string>()
  private total = 0
  private done = 0
  private ok = 0
  private failed = 0
  private running = false
  private cancelled = false

  constructor(
    private extractor: IMetadataExtractor,
    private thumbnailer: IImageThumbnailer,
    private store: ILibraryStore
  ) {
    super()
  }

  enqueue(editionIds: string[]): void {
    this.cancelled = false
    for (const id of editionIds) {
      if (this.planned.has(id)) continue
      this.planned.add(id)
      this.queue.push(id)
      this.total++
    }
    this.emit('progress', this.done, this.total)
    void this.pump()
  }

  cancel(): void {
    this.cancelled = true
    this.queue = []
  }

  isRunning(): boolean {
    return this.running
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    while (this.queue.length > 0 && !this.cancelled) {
      const id = this.queue.shift() as string
      try {
        await this.extractOne(id)
        this.ok++
      } catch (err) {
        this.failed++
        // 负缓存只落「确认无内嵌封面」：永久性失败不再随每次启动重试，否则书库一大，
        // 「存量补封面」会把同样的失败书每次启动重新解析一遍。其余失败视作瞬态——
        // 不落标记只上报（下一次「存量补封面」过滤的是 coverFailed 落标者，会自然重试）。
        if (err instanceof NoCoverError) {
          try {
            await this.store.updateEdition(id, { coverFailed: true })
          } catch {
            /* 落标记失败不影响队列继续 */
          }
        }
        this.emit('cover-failed', id, (err as Error).message)
      }
      this.done++
      this.emit('progress', this.done, this.total)
      // 每本之间让一拍：让主窗口的 cover-ready 处理（IPC 读封面 + setState）有机会穿插，
      // 批量不至于挤爆事件循环。
      await new Promise((r) => setTimeout(r, 0))
    }
    const summary: CoverSummary = {
      total: this.total,
      ok: this.ok,
      failed: this.failed,
      cancelled: this.cancelled
    }
    this.running = false
    // 批次重置必须先于 emit('done')：done 监听里同步 enqueue 是合法用法，重置放在
    // 后面会把刚入队的新批次整个抹掉（queue/planned/统计全被清）
    this.queue = []
    this.planned.clear()
    this.total = 0
    this.done = 0
    this.ok = 0
    this.failed = 0
    this.emit('done', summary)
  }

  private async extractOne(id: string): Promise<void> {
    const edition = await this.store.getEdition(id)
    if (!edition) throw new Error('内容不在库中')
    if (edition.coverPath) return // 已有封面：跳过（计入 ok，保证进度连续）
    if (edition.coverFailed) return // 已判定拿不到封面（负缓存）：跳过，不重复解析

    const metadata = await this.extractor.extractFromFile(edition.filePath, edition.format)
    if (!metadata.cover) throw new NoCoverError('该书没有封面')

    const thumb = await this.thumbnailer.make(metadata.cover)
    const coverPath = await this.store.setCover(id, thumb.bytes, thumb.ext)
    await this.store.updateEdition(id, { coverPath })
    this.emit('cover-ready', id)
  }
}
