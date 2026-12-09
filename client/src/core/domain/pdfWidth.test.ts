/* @test-asset
{"id":"client.unit.pdf-width","kind":"regression","target":["client/src/core/domain/pdfWidth.ts"],"proves":"整页和适宽端点、连续映射、窗口适应及旧比例迁移","excludes":"不验证真实 PDF 绘制或完整阅读器交互","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"PDF 宽度语义或布局变化时","exit":"该语义退役或被同等检查替代时"}
*/
import { expect, test } from 'vitest'
import { pdfPageFitZoom, pdfWidthPosition, pdfZoomAtPosition, pdfPagedRenderZoom, snapPdfWidth } from './pdfWidth'

test('整页与适宽之间连续映射，整页不受旧 50% 下限限制', () => {
  const page = pdfPageFitZoom(1200, 600, 1.5)
  expect(page).toBeCloseTo(100 / 3)
  expect(pdfZoomAtPosition(0, page)).toBeCloseTo(page, 2)
  expect(pdfZoomAtPosition(1, page)).toBe(100)
  expect(pdfZoomAtPosition(0.5, page)).toBeCloseTo((100 + page) / 2, 2)
  expect(pdfPageFitZoom(1200, 900, 1.5)).toBe(50)
  expect(pdfPageFitZoom(1200, 600, 1.5, true)).toBeCloseTo(200 / 3)
  expect(pdfPagedRenderZoom(page, page)).toBe(100)
  expect(pdfPagedRenderZoom(100, page)).toBeCloseTo(300)
})

test('迁移旧比例并钳住非法值，宽屏与横页均能得到有效端点', () => {
  expect(pdfWidthPosition(undefined, 75, 50)).toBe(0.5)
  expect(pdfWidthPosition(undefined, 400, 50)).toBe(1)
  expect(pdfWidthPosition(undefined, 20, 50)).toBe(0)
  expect(pdfWidthPosition(NaN)).toBe(1)
  expect(pdfPageFitZoom(500, 900, 0.5)).toBe(100)
  expect(pdfPageFitZoom(0, 900, 1.5)).toBe(100)
})

test('旧连续值落到最近语义档，边界与越界仍得到有效选择', () => {
  expect([0, 0.24, 0.25, 0.6, 0.74, 0.75, 1].map(snapPdfWidth)).toEqual([0, 0, 0.5, 0.5, 0.5, 1, 1])
  expect(snapPdfWidth(-2)).toBe(0)
  expect(snapPdfWidth(2)).toBe(1)
  expect(snapPdfWidth(NaN)).toBe(1)
})
