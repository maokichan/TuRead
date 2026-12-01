/* @test-asset
{
  "id": "client.unit.pdf-bake",
  "kind": "regression",
  "target": [
    "client/src/core/adapters/render/pdfBake.ts"
  ],
  "proves": "像素数组的透明合成、主题颜色变换和非法颜色降级",
  "excludes": "不调用真实 Canvas 或 PDF 引擎，不验证实际像素绘制与转场",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * PDF 烘焙单测 —— 判据纯逻辑（数据数组级，不依赖 canvas）：
 * ① 透明合成（关键）：文字类 PDF 画布 = 透明底，烘焙前按白合成全不透明化
 *    （旧口径跳过透明像素 → 白页永不落烤，真书/样书实锤）
 * ② 保留色彩 profile 矩阵（纯色·浅恒等 / 羊皮·浅双色调 / 深色反色数学 = vendor 逐行移植）
 * ③ 仅亮度：整页判向（浅底正向 / 深底反向）+ 纸↔墨轴两端点
 * ④ 非法纸/墨色 = 诚实不烘焙；theme null 按 dark 兜底
 * 反色数学的期望值 = vendor `invertCanvasLightness` 的手算结果（白→rgb(6,6,6)、黑→rgb(249,249,249)）。
 */
import { describe, expect, it } from 'vitest'
import { bakePagePixels, pageIsDarkBased, type PdfBakeColors } from './pdfBake'

const PAPER_BLACK: PdfBakeColors = { paper: '#000000', ink: '#ffffff' }
const RGB_TOKENS: PdfBakeColors = { paper: '#ff0000', ink: '#00ff00' }

/** 逐像素打包（RGBA） */
function pack(pixels: number[][]): Uint8ClampedArray {
  return new Uint8ClampedArray(pixels.flat())
}
function at(data: Uint8ClampedArray, i: number): number[] {
  return [data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]
}
/** 灰 n（n,n,n,255）×count 的平铺 */
function grays(n: number, count: number): number[][] {
  return Array.from({ length: count }, () => [n, n, n, 255])
}

describe('pageIsDarkBased（整页判向；合成后均亮度）', () => {
  it('全白不透明页 = 浅底；全黑不透明页 = 深底', () => {
    expect(pageIsDarkBased(pack(grays(255, 4096)))).toBe(false)
    expect(pageIsDarkBased(pack(grays(0, 4096)))).toBe(true)
  })
  it('全透明页：合成后 = 白 → 非深底（白纸假设，与可见页色一致）', () => {
    expect(pageIsDarkBased(pack(Array.from({ length: 4096 }, () => [0, 0, 0, 0])))).toBe(false)
  })
  it('透明底 + 少量黑字（文字页典型）：合成后均亮度高 → 非深底', () => {
    const pixels: number[][] = []
    for (let i = 0; i < 4096; i++) pixels.push(i < 800 ? [0, 0, 0, 255] : [0, 0, 0, 0])
    expect(pageIsDarkBased(pack(pixels))).toBe(false)
  })
  it('黑底白字扫描页：合成后均亮度低 → 深底', () => {
    const pixels: number[][] = Array.from({ length: 4096 }, () => [0, 0, 0, 255])
    for (let i = 0; i < 200; i++) pixels[i] = [255, 255, 255, 255]
    expect(pageIsDarkBased(pack(pixels))).toBe(true)
  })
})

describe('仅亮度模式（luma）', () => {
  it('浅底页：白→纸、黑→墨、灰=轴上插值', () => {
    const data = pack([
      [255, 255, 255, 255],
      [0, 0, 0, 255],
      [128, 128, 128, 255]
    ])
    bakePagePixels(data, { theme: 'dark', mode: 'luma', colors: RGB_TOKENS })
    expect(at(data, 0)).toEqual([255, 0, 0, 255]) // 白 → 纸 #ff0000
    expect(at(data, 1)).toEqual([0, 255, 0, 255]) // 黑 → 墨 #00ff00
    expect(at(data, 2)).toEqual([128, 127, 0, 255]) // 灰 = 轴上插值
  })
  it('透明像素合成后按白映射 → 纸（旧口径跳过 = 白页永不落烤的根因）', () => {
    const data = pack([[0, 0, 0, 0]])
    bakePagePixels(data, { theme: 'dark', mode: 'luma', colors: RGB_TOKENS })
    expect(at(data, 0)).toEqual([255, 0, 0, 255]) // 全不透明纸色
  })
  it('深底页判向反向：黑→纸、白→墨（无跳过、无原色保留）', () => {
    const pixels: number[][] = Array.from({ length: 100 }, () => [0, 0, 0, 255])
    pixels[95] = [255, 255, 255, 255]
    const data = pack(pixels)
    bakePagePixels(data, { theme: 'dark', mode: 'luma', colors: RGB_TOKENS })
    expect(at(data, 0)).toEqual([255, 0, 0, 255]) // 黑底 → 纸
    expect(at(data, 95)).toEqual([0, 255, 0, 255]) // 白字 → 墨
  })
  it('四主题统一：浅色主题的 luma 同一公式', () => {
    const data = pack([[255, 255, 255, 255]])
    bakePagePixels(data, { theme: 'light', mode: 'luma', colors: RGB_TOKENS })
    expect(at(data, 0)).toEqual([255, 0, 0, 255])
  })
})

describe('保留色彩模式（color）', () => {
  it('纯色·浅 = 恒等（透明底透出白 = 设计页色，合成也不做）', () => {
    const data = pack([[255, 0, 0, 255], [0, 0, 0, 0]])
    bakePagePixels(data, { theme: 'light', mode: 'color', colors: PAPER_BLACK })
    expect(at(data, 0)).toEqual([255, 0, 0, 255])
    expect(at(data, 1)).toEqual([0, 0, 0, 0])
  })
  it('羊皮纸·浅 = 双色调（透明合成白 → 纸）', () => {
    const data = pack([[255, 255, 255, 255], [0, 0, 0, 255], [0, 0, 0, 0]])
    bakePagePixels(data, { theme: 'sepia-light', mode: 'color', colors: RGB_TOKENS })
    expect(at(data, 0)).toEqual([255, 0, 0, 255])
    expect(at(data, 1)).toEqual([0, 255, 0, 255])
    expect(at(data, 2)).toEqual([255, 0, 0, 255]) // 透明 → 合成白 → 纸
  })
  it('纯色·深 = 反色数学（vendor 移植：白→rgb(6,6,6)、黑→rgb(249,249,249)）', () => {
    const data = pack([[255, 255, 255, 255], [0, 0, 0, 255]])
    bakePagePixels(data, { theme: 'dark', mode: 'color', colors: PAPER_BLACK })
    expect(at(data, 0)).toEqual([6, 6, 6, 255])
    expect(at(data, 1)).toEqual([249, 249, 249, 255])
  })
  it('纯色·深透明像素：合成白 → 反色 = 深纸（深色下透明底不再透白）', () => {
    const data = pack([[0, 0, 0, 0]])
    bakePagePixels(data, { theme: 'dark', mode: 'color', colors: PAPER_BLACK })
    expect(at(data, 0)).toEqual([6, 6, 6, 255])
  })
  it('羊皮纸·深 = 同一套反色数学（用户裁定④）', () => {
    const data = pack([[255, 255, 255, 255]])
    bakePagePixels(data, { theme: 'sepia-dark', mode: 'color', colors: PAPER_BLACK })
    expect(at(data, 0)).toEqual([6, 6, 6, 255])
  })
  it('theme null 按 dark 兜底（历史默认行为）', () => {
    const data = pack([[255, 255, 255, 255]])
    bakePagePixels(data, { theme: null, mode: 'color', colors: PAPER_BLACK })
    expect(at(data, 0)).toEqual([6, 6, 6, 255])
  })
  it('非法纸/墨色 = 诚实不烘焙（防止整页染黑）', () => {
    const data = pack([[255, 0, 0, 255]])
    bakePagePixels(data, { theme: 'dark', mode: 'luma', colors: { paper: 'oops', ink: '#00ff00' } })
    expect(at(data, 0)).toEqual([255, 0, 0, 255])
  })
})
