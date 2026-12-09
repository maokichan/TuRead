/* @test-asset
{"id":"client.unit.held-keys","kind":"regression","target":["client/src/renderer/src/components/heldKeys.ts","client/src/renderer/src/components/useKeyIntents.ts"],"proves":"按住只启动一次，最后一个键释放结束，失焦与销毁清空不会重复结束","excludes":"不验证原生键盘设备或视觉","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"按住交互生命周期变化时","exit":"该机制退役或被同等检查替代时"}
*/
import { expect, test, vi } from 'vitest'
import { createHeldKeys } from './heldKeys'

test('重复按下不重启，两个别名都释放后才取消', () => {
  const release = vi.fn()
  const held = createHeldKeys(release)
  expect(held.press('KeyT', 'toc')).toBe(true)
  expect(held.press('KeyT', 'toc')).toBe(false)
  expect(held.press('F6', 'toc')).toBe(false)
  held.lift('KeyT')
  expect(release).not.toHaveBeenCalled()
  held.lift('F6')
  expect(release).toHaveBeenCalledExactlyOnceWith('toc')
})

test('失焦、切域或销毁共同清空，只终止一次且允许下次按住', () => {
  const release = vi.fn()
  const held = createHeldKeys(release)
  held.press('F6', 'toc'); held.clear(); held.clear(); held.lift('F6')
  expect(release).toHaveBeenCalledExactlyOnceWith('toc')
  expect(held.press('F6', 'toc')).toBe(true)
})
