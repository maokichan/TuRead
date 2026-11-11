/**
 * 开书缓存（LRU）：键 → 已解析的 kookit 渲染实例 + 文件 buffer。
 *
 * 目的：同书重开（窗口 resize / 切主题 / 切阅读标签回来）跳过两大成本段——整书 IPC
 * 重读与全文档解析。解析本体懒在 kookit 各渲染类的 renderTo 里（`if (!this.book)` 守卫，
 * 十个渲染类全部如此），复用已解析实例即跳过；耦合点与销毁句柄登记 KOOKIT.md §5 #16。
 *
 * 容量按**本数**计（默认 2 = 当前在读 + 上一次在读），不按字节计——PDF 吃内存是
 * 显式接受的代价，条目数是硬上限。淘汰经 onDestroy 回调正向销毁（PDF 的
 * `book.destroy()` = makePDF 挂的 pdf.js 文档销毁句柄）；不销毁只会退回
 * "遗弃实例等 GC"的现行行为，销毁失败也只降级到同一价位。
 */
export interface RenderOpenCacheEntry<R> {
  render: R
  buffer: ArrayBuffer
}

export class RenderOpenCache<R> {
  private entries = new Map<string, RenderOpenCacheEntry<R>>()

  constructor(
    private readonly maxEntries: number,
    private readonly onDestroy?: (entry: RenderOpenCacheEntry<R>) => void
  ) {}

  /** 命中并触摸（重新插入尾部 = 最近使用）；未命中返回 null */
  get(key: string): RenderOpenCacheEntry<R> | null {
    const e = this.entries.get(key)
    if (!e) return null
    this.entries.delete(key)
    this.entries.set(key, e)
    return e
  }

  put(key: string, entry: RenderOpenCacheEntry<R>): void {
    const existing = this.entries.get(key)
    if (existing) this.drop(key)
    this.entries.set(key, entry)
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.drop(oldest)
    }
  }

  /** 显式失效（键不存在 = no-op） */
  invalidate(key: string): void {
    this.drop(key)
  }

  /** 淘汰/失效的共同出口：先摘条目再销毁——销毁抛错不阻断淘汰（实例照丢，降级同现行遗弃行为） */
  private drop(key: string): void {
    const e = this.entries.get(key)
    if (!e) return
    this.entries.delete(key)
    try {
      this.onDestroy?.(e)
    } catch {
      // 销毁失败不阻断淘汰
    }
  }
}
