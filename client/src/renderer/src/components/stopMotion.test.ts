/* @test-asset
{"id":"client.unit.stop-motion","kind":"regression","target":["client/src/renderer/src/components/stopMotion.ts"],"proves":"吸附进入与脱离使用不同距离，阻尼单调收敛且不越过目标","excludes":"不验证视觉或实际鼠标手感","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"档位吸附和阻尼参数变化时","exit":"该控件退役或被同等检查替代时"}
*/
import { expect, test } from 'vitest'
import { magneticStop, dampedStop } from './stopMotion'

test('靠近档位吸附，离开吸附区仍有保持区，越界后才释放', () => {
  expect(magneticStop(0.45, null)).toEqual({ target: 0.5, latched: 0.5 })
  expect(magneticStop(0.6, 0.5)).toEqual({ target: 0.5, latched: 0.5 })
  expect(magneticStop(0.64, 0.5)).toEqual({ target: 0.64, latched: null })
  expect(magneticStop(0.96, null)).toEqual({ target: 1, latched: 1 })
})

test('阻尼跟随目标且不弹跳，短步与长步给出一致收敛方向', () => {
  let current = 0
  for (let step = 0; step < 20; step++) {
    const next = dampedStop(current, 0.5, 16)
    expect(next).toBeGreaterThanOrEqual(current)
    expect(next).toBeLessThanOrEqual(0.5)
    current = next
  }
  expect(current).toBeCloseTo(0.5, 3)
  expect(dampedStop(1, 0.5, 16)).toBeGreaterThan(0.5)
})
