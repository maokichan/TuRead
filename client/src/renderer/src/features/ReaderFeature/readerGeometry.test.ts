/* @test-asset
{"id":"client.unit.reader-geometry","kind":"regression","target":["client/src/renderer/src/features/ReaderFeature/readerGeometry.ts","client/src/renderer/src/features/ReaderFeature/pdfContinuityOverlay.ts"],"proves":"卡片收窄但正文未动时目录留白不变；PDF 续帧跟随正文而非靠左贴纸容器","excludes":"不验证真实画布、逐帧绘制或页内恢复","lifecycle":"permanent","trigger":"commit","runner":"client-unit","review":"阅读器几何与续帧坐标变化时","exit":"相关几何退役或被同等检查替代时"}
*/
import { expect, test } from 'vitest'
import { continuityFrame, tocGutter } from './readerGeometry'

test('目录只依据正文实际左边界退让，不因卡片收窄误判', () => {
  const stage = { left: 300, top: 20, width: 650, height: 800 }
  expect(tocGutter({ left: 50, top: 20, width: 1200, height: 800 }, stage)).toBe(242)
  expect(tocGutter({ left: 50, top: 20, width: 904, height: 800 }, stage)).toBe(242)
})

test('续帧使用正文在纸容器内的坐标，居中和横向滚动均不跳回左缘', () => {
  const stage = { left: 300, top: 50, width: 650, height: 800 }
  const paper = { left: 50, top: 30, width: 1200, height: 800 }
  expect(continuityFrame(stage, paper, 0, 0)).toEqual({ left: 250, top: 20, width: 650, height: 800 })
  expect(continuityFrame({ ...stage, left: -50 }, paper, 400, 0).left).toBe(300)
})
