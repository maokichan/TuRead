/* @test-asset
{
  "id": "client.unit.reader-jump-history",
  "kind": "regression",
  "target": [
    "client/src/renderer/src/features/ReaderFeature/readerJumpHistory.ts"
  ],
  "proves": "跳转历史的去重、分支、失败和标签隔离规则",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * ReaderJumpHistory 单测 —— R4「跳转后返回原处」的语义判据（interactions.md §9）：
 * 源/到达成对落账、同位去重、失败不入栈、新分支截断前进、重放不产生新历史。
 */
import { describe, expect, it } from 'vitest'
import { ReaderJumpHistory } from './readerJumpHistory'
import type { BookLocation } from '@core/domain/types'

const loc = (page: number): BookLocation =>
  ({ page, chapterDocIndex: page, chapterTitle: '', chapterHref: '', count: 0, percentage: 0, text: '', total: 14 }) as BookLocation

describe('ReaderJumpHistory（R4 跳转历史语义）', () => {
  it('主动跳转成对落账：源 + 到达点，后退/前进往返', () => {
    const h = new ReaderJumpHistory('PDF')
    expect(h.commit(loc(1), loc(5), '目錄')).toBe(true)
    expect(h.size()).toBe(2)
    expect(h.canBack).toBe(true)
    expect(h.canForward).toBe(false)

    const back1 = h.back()
    expect(back1?.location.page).toBe(1)
    expect(h.canBack).toBe(false)
    expect(h.canForward).toBe(true)

    const fwd = h.forward()
    expect(fwd?.location.page).toBe(5)
    expect(h.canForward).toBe(false)
  })

  it('同位去重：源与栈顶同位 → 不重复压源', () => {
    const h = new ReaderJumpHistory('PDF')
    h.commit(loc(1), loc(5), '第一次')
    // 从页 5（栈顶）再跳到页 9：源 = 栈顶 → 只压到达点
    expect(h.commit(loc(5), loc(9), '第二次')).toBe(true)
    expect(h.size()).toBe(3)
    expect(h.back()?.location.page).toBe(5)
    expect(h.back()?.location.page).toBe(1)
  })

  it('失败跳转不入栈：到达点与源同位 → 回滚（含空历史的失败）', () => {
    const h = new ReaderJumpHistory('PDF')
    expect(h.commit(loc(1), loc(1), '失败跳转')).toBe(false)
    expect(h.size()).toBe(0)
    expect(h.canBack).toBe(false)

    h.commit(loc(1), loc(5), 'ok')
    expect(h.commit(loc(5), loc(5), '原地失败')).toBe(false)
    expect(h.size()).toBe(2)
    expect(h.current()?.location.page).toBe(5)
  })

  it('后退后新跳转截断前进分支', () => {
    const h = new ReaderJumpHistory('PDF')
    h.commit(loc(1), loc(5), 'a')
    h.back()
    expect(h.canForward).toBe(true)
    h.commit(loc(1), loc(8), 'b') // 从后退位置的新跳转
    expect(h.canForward).toBe(false) // 前进分支（页 5）已作废
    expect(h.size()).toBe(2) // [1, 8]：源=栈顶同位不重压，前进分支截断
    expect(h.back()?.location.page).toBe(1)
  })

  it('普通漂移后跳转：漂移位置成为新源', () => {
    const h = new ReaderJumpHistory('PDF')
    h.commit(loc(1), loc(5), 'a')
    h.back() // 回到页 1
    // 用户从页 1 普通翻页到页 2（不入栈），再主动跳到页 9：源 = 页 2（漂移位置）
    h.commit(loc(2), loc(9), 'b')
    expect(h.size()).toBe(3) // [1, 2, 9]：页 5 的前进分支被截断
    expect(h.back()?.location.page).toBe(2)
    expect(h.back()?.location.page).toBe(1)
    expect(h.canBack).toBe(false)
  })

  it('真实 PDF 位置形状（kookit scroll 模式 page 恒 0）：同位判据回退 chapterDocIndex（验收问题4）', () => {
    const h = new ReaderJumpHistory('PDF')
    const realShape = (chapterDocIndex: number): BookLocation =>
      ({ page: 0, chapterDocIndex, chapterHref: '', count: 0, percentage: 0, text: '', chapterTitle: '', total: 0 }) as BookLocation
    expect(h.commit(realShape(0), realShape(108), '目录：第2章')).toBe(true)
    expect(h.size()).toBe(2)
    expect(h.back()?.location.chapterDocIndex).toBe(0)
    expect(h.canForward).toBe(true)
    // 同章原地"跳转"（目标 == 当前）：不截断、不入栈
    expect(h.commit(realShape(108), realShape(108), '原地')).toBe(false)
    expect(h.canForward).toBe(true) // 前进分支未被失败提交抹掉（原子性）
  })

  it('失败提交不截断前进分支（验收问题4 原子性场景）', () => {
    const h = new ReaderJumpHistory('PDF')
    h.commit(loc(1), loc(5), 'a')
    h.back() // 回到 1，前进分支 [5] 在场
    expect(h.canForward).toBe(true)
    expect(h.commit(loc(1), loc(1), '原地失败')).toBe(false)
    expect(h.canForward).toBe(true) // 前进分支保留
    expect(h.forward()?.location.page).toBe(5) // 仍可前进
  })

  it('文字类格式键（chapterDocIndex+count）去重口径与 PDF（page）互不影响', () => {
    const h = new ReaderJumpHistory('EPUB')
    const c1: BookLocation = {
      page: 0,
      chapterDocIndex: 3,
      chapterHref: '',
      count: 12,
      percentage: 0,
      text: '',
      chapterTitle: '',
      total: 0
    } as BookLocation
    const c2: BookLocation = { ...c1, count: 13 } as BookLocation
    expect(h.commit(c1, c2, '章内跳')).toBe(true)
    expect(h.commit(c2, c1, '跳回')).toBe(true)
    expect(h.size()).toBe(3) // [c1, c2, c1]（回跳是真实位移，不去重）
  })
})
