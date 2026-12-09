/* @test-asset
{"id":"client.unit.location-display","kind":"regression","target":["client/src/core/domain/location.ts"],"proves":"PDF 使用完整实际页数，重排页与屏有明确语义，空位置不编造进度","excludes":"不验证引擎原始位置准确度或视觉","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"阅读位置展示口径变化时","exit":"该展示退役或同等检查替代时"}
*/
import { expect, test } from 'vitest'
import { normalizeLocation, readingPositionText } from './location'

const loc = normalizeLocation({ chapterHref: 'chapter', chapterDocIndex: 40, percentage: 0.25, count: 8 })
test('PDF 页数来自渲染进度而非稀疏目录数量', () => {
  expect(readingPositionText(loc, 'PDF', { currentPage: 41, totalPage: 336 }, 'scroll', [{ chapterDocIndex: 30, label: '聲音' }]))
    .toBe('聲音 · 第 41 / 336 頁')
})
test('所有重排格式区分屏与当前排版页，不伪装固定页码', () => {
  const progress = { currentPage: 2, totalPage: 8 }
  expect(readingPositionText(loc, 'EPUB', progress, 'single')).toContain('章內排版 2 / 8 頁')
  expect(readingPositionText(loc, 'MOBI', progress, 'scroll')).toContain('章內約 2 / 8 屏')
  expect(readingPositionText(loc, 'TXT', { currentPage: 0, totalPage: 0 }, 'scroll')).toBe('正文 · 全書約 25%')
})
test('未就绪与页码不可用分别降级', () => {
  expect(readingPositionText(normalizeLocation(), 'PDF', { currentPage: 0, totalPage: 0 }, 'scroll')).toBe('正在定位…')
  expect(readingPositionText(loc, 'PDF', { currentPage: 0, totalPage: 0 }, 'scroll')).toBe('頁碼暫不可用')
})
