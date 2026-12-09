/* @test-asset
{"id":"client.unit.reading-clock","kind":"regression","target":["client/src/renderer/src/features/ReaderFeature/readingClock.ts","client/src/renderer/src/features/ReaderFeature/readSessionRecorder.ts"],"proves":"历史累计与实时段不重复计时，暂停不增长，短段不落库，换书仍归原书","excludes":"不验证窗口事件接线或视觉","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"计时和落段规则变化时","exit":"会话记录器退役或同等检查替代时"}
*/
import { expect, test } from 'vitest'
import { createReadingClock } from './readingClock'

test('累计投影加实时段，落段后不重复加账，暂停不增长', () => {
  const clock = createReadingClock()
  expect(clock.track('a')).toBe(true)
  clock.start('a', 1000)
  expect(clock.total('a', 2000)).toBeNull()
  clock.setBaseline('a', 60_000)
  expect(clock.total('a', 21_000)).toBe(80_000)
  expect(clock.finish(21_000)).toEqual({ editionId: 'a', startedAt: 1000, endedAt: 21_000, durationMs: 20_000 })
  expect(clock.total('a', 90_000)).toBe(80_000)
  expect(clock.finish(90_000)).toBeNull()
  expect(clock.track('a')).toBe(false)
  clock.start('a', 100_000)
  expect(clock.total('a', 110_000)).toBe(90_000)
})

test('不足十秒的段不落库，返回原书不串入其他书的时长', () => {
  const clock = createReadingClock()
  clock.track('a'); clock.setBaseline('a', 10_000); clock.start('a', 0)
  expect(clock.finish(9000)).toBeNull()
  expect(clock.total('a', 9000)).toBe(10_000)
  clock.track('b'); clock.setBaseline('b', 0); clock.start('b', 10_000)
  expect(clock.finish(30_000)?.editionId).toBe('b')
  expect(clock.total('a', 40_000)).toBe(10_000)
  expect(clock.total('b', 40_000)).toBe(20_000)
})
