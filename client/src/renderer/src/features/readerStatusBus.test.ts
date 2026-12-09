/* @test-asset
{"id":"client.unit.reader-status","kind":"regression","target":["client/src/renderer/src/features/readerStatusBus.ts","client/src/renderer/src/components/ReaderStatusBanner.tsx"],"proves":"切书和迟到时长不会串状态，分钟内更新不抖动，累计时长文案准确","excludes":"不验证 DOM、动画或视觉","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"顶栏状态生命周期和文案变化时","exit":"状态横幅退役或同等检查替代时"}
*/
import { expect, test } from 'vitest'
import { readerStatusBus as bus } from './readerStatusBus'
import { readingDurationText } from '../components/ReaderStatusBanner'

test('切书后忽略旧书时长与清理，同一分钟不重复通知', () => {
  bus.publish({ editionId: 'a', title: 'A', position: '正文' })
  bus.setTime('a', 61_000)
  const snapshot = bus.getState()
  bus.setTime('a', 65_000)
  expect(bus.getState()).toBe(snapshot)
  bus.publish({ editionId: 'b', title: 'B', position: '第二章' })
  bus.setTime('a', 120_000); bus.clear('a')
  expect(bus.getState()).toEqual({ editionId: 'b', title: 'B', position: '第二章', totalReadMs: null })
  bus.clear('b')
  expect(bus.getState()).toBeNull()
})
test('未读到的时长不冒充零，小时与分钟明确表达', () => {
  expect(readingDurationText(null)).toBe('累計時長暫不可用')
  expect(readingDurationText(45_000)).toBe('累計已讀不足 1 分鐘')
  expect(readingDurationText(3_660_000)).toBe('累計已讀 1 小時 1 分鐘')
})
