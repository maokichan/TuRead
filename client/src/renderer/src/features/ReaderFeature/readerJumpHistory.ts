/**
 * 阅读跳转历史（委托 R4）：**每本书独立**的会话级线性后退/前进栈。
 *
 * 语义（interactions.md §9「阅读跳转历史」）：
 * - 只记**主动跳转**（目录/笔记/AI 引文/书内链接）：commit(源, 到达点) 成对落账——
 *   源与当前栈顶同位 → 不重复压源（同位去重）；到达点与源同位 = 跳转失败/无位移 →
 *   回滚本次落账（失败/过期跳转不污染历史）。
 * - 落账即**截断前进分支**（资源管理器语义：后退后的新跳转，前进作废）。
 * - 普通滚动/翻页、自动恢复、参数重开、房间跟随**不经过本类**（调用方纪律）；
 *   回放（back/forward）由调用方持重放旗标，不 commit。
 * - 关闭标签销毁（`disposeReaderJumpHistory`，AppShell 的关标签路径调用）；
 *   切换功能域/标签不串历史（每 bookId 一实例）。
 */
import type { BookFormat, BookLocation } from '@core/domain/types'
import { sameLocation } from '@core/domain/location'

export interface JumpEntry {
  location: BookLocation
  /** 产生这次跳转的动作（日志/调试用；"源"条目与"到达"条目共用同一标签） */
  label: string
}

export class ReaderJumpHistory {
  private entries: JumpEntry[] = []
  private idx = -1

  constructor(readonly format: BookFormat) {}

  get canBack(): boolean {
    return this.idx > 0
  }

  get canForward(): boolean {
    return this.idx >= 0 && this.idx < this.entries.length - 1
  }

  /** 当前指向的条目（无历史 = null） */
  current(): JumpEntry | null {
    return this.entries[this.idx] ?? null
  }

  size(): number {
    return this.entries.length
  }

  /**
   * 主动跳转落账：`source` = 跳转前位置，`arrival` = 成功到达位置。
   * 返回是否有条目入栈（false = 失败/同位被去重，**历史完全未动**——
   * 验收问题4：截断前进分支必须发生在"确认真实位移"之后，否则一次原地失败
   * 就会把前进分支抹掉 = 污染）。
   */
  commit(source: BookLocation, arrival: BookLocation, label: string): boolean {
    if (sameLocation(arrival, source, this.format)) return false // 失败/无位移：不入栈不截断
    const top = this.entries[this.idx]
    const sourceIsTop = top != null && sameLocation(top.location, source, this.format)
    // 确认真实位移后才截断前进分支（新分支从当前位置起）
    this.entries = this.entries.slice(0, this.idx + 1)
    if (!sourceIsTop) {
      this.entries.push({ location: source, label })
    }
    this.entries.push({ location: arrival, label })
    this.idx = this.entries.length - 1
    return true
  }

  /**
   * 回放失败恢复：back()/forward() 先移动指针再返回条目，导航抛错时调用方按原方向
   * 调本方法把指针拨回去（验收问题4：异常时指针不能停在没到达的条目上）。
   */
  cancelReplay(dir: 'back' | 'forward'): void {
    this.idx = Math.max(-1, Math.min(this.entries.length - 1, dir === 'back' ? this.idx + 1 : this.idx - 1))
  }

  /** 后退：栈指针回退一格并返回目标条目（调用方负责重放到该位置；重放不再入栈） */
  back(): JumpEntry | null {
    if (!this.canBack) return null
    this.idx -= 1
    return this.entries[this.idx]
  }

  /** 前进：栈指针前进一格并返回目标条目 */
  forward(): JumpEntry | null {
    if (!this.canForward) return null
    this.idx += 1
    return this.entries[this.idx]
  }
}

/** 每本书的会话级历史登记表（模块级：跨 ReaderFeature 重挂存活，会话级 = 随窗口生命周期） */
const registry = new Map<string, ReaderJumpHistory>()

/** 取某本书的历史实例（无则建；格式即建时所定——同一本书格式不变） */
export function readerJumpHistoryFor(bookId: string, format: BookFormat): ReaderJumpHistory {
  let h = registry.get(bookId)
  if (!h) {
    h = new ReaderJumpHistory(format)
    registry.set(bookId, h)
  }
  return h
}

/** 关闭标签销毁历史（AppShell 关标签路径调用；切标签/切域不调） */
export function disposeReaderJumpHistory(bookId: string): void {
  registry.delete(bookId)
}
