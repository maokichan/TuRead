/* @test-asset
{"id":"client.unit.stop-motion","kind":"regression","target":["client/src/renderer/src/components/stopMotion.ts"],"proves":"未越换档门槛时只在当前档周边非线性偏移，越界换档且回推有滞回，阻尼不越过目标","excludes":"不验证视觉或实际鼠标手感","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"档位吸附和阻尼参数变化时","exit":"该控件退役或被同等检查替代时"}
*/
import { expect, test } from 'vitest'
import { magneticStop, dampedStop } from './stopMotion'

test('没有推过下一档门槛，鼠标大幅移动也只牵动当前档周边', () => {
  const pulled = magneticStop(0.3, 0)
  expect(pulled.latched).toBe(0)
  expect(pulled.target).toBeGreaterThan(0)
  expect(pulled.target).toBeLessThan(0.05)
  expect(Math.round(pulled.target * 2)).toBe(0)
  const reversed = magneticStop(0.7, 1)
  expect(reversed.latched).toBe(1)
  expect(reversed.target).toBeGreaterThan(0.95)
  const early = magneticStop(0.1, 0).target
  expect(magneticStop(0.2, 0).target).toBeLessThan(early * 2)
})

test('推过门槛才换档，回推需越过另一侧门槛，边界可以到达', () => {
  expect(magneticStop(0.34, 0).latched).toBe(0)
  expect(magneticStop(0.36, 0).latched).toBe(0.5)
  expect(magneticStop(0.22, 0.5).latched).toBe(0.5)
  expect(magneticStop(0.14, 0.5).latched).toBe(0)
  expect(magneticStop(0.84, 0.5).latched).toBe(0.5)
  expect(magneticStop(0.87, 0.5).latched).toBe(1)
  expect(magneticStop(0, 0).target).toBe(0)
  expect(magneticStop(1, 1).target).toBe(1)
})

test('阻尼跟随目标且不弹跳，短步与长步给出一致收敛方向', () => {
  let current = 0
  expect(dampedStop(0, 1, 16)).toBeLessThan(0.2)
  for (let step = 0; step < 80; step++) {
    const next = dampedStop(current, 0.5, 16)
    expect(next).toBeGreaterThanOrEqual(current)
    expect(next).toBeLessThanOrEqual(0.5)
    current = next
  }
  expect(current).toBeCloseTo(0.5, 3)
  expect(dampedStop(1, 0.5, 16)).toBeGreaterThan(0.5)
})
