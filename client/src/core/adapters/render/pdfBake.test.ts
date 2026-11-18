/**
 * PDF 烘焙单测 —— 判据纯逻辑（数据数组级，不依赖 canvas）：
 * ① 保留色彩 profile 矩阵（纯色·浅恒等 / 羊皮·浅双色调 / 深色反色数学=vendor 逐行移植）
 * ② 仅亮度：整页判向（浅底正向 / 深底反向）+ 纸↔墨轴两端点 + alpha=0 跳过
 * ③ 非法纸/墨色 = 诚实不烘焙；theme null 按 dark 兜底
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

describe('pageIsDarkBased（整页判向）', () => {
  it('全白不透明页 = 浅底；全黑不透明页 = 深底', () => {
    expect(pageIsDarkBased(pack(grays(255, 4096)))).toBe(false)
    expect(pageIsDarkBased(pack(grays(0, 4096)))).toBe(true)
  })
  it('全透明页 = 非深底（覆盖率 0 → 正向映射的白纸假设）', () => {
    expect(pageIsDarkBased(pack(Array.from({ length: 4096 }, () => [0, 0, 0, 0])))).toBe(false)
  })
  it('低覆盖率（透明底 + 少量黑字）= 非深底，不触发反向', () => {
    const pixels: number[][] = []
    for (let i = 0; i < 4096; i++) pixels.push(i < 800 ? [0, 0, 0, 255] : [0, 0, 0, 0])
    expect(pageIsDarkBased(pack(pixels))).toBe(false)
  })
})

describe('仅亮度模式（luma）', () => {
  it('浅底页：白→纸、黑→墨、灰=轴上插值；alpha=0 跳过', () => {
    const data = pack([
      [255, 255, 255, 255],
      [0, 0, 0, 255],
      [128, 128, 128, 255],
      [0, 0, 0, 0]
    ])
    bakePagePixels(data, { theme: 'dark', mode: 'luma', colors: RGB_TOKENS })
    expect(at(data, 0)).toEqual([255, 0, 0, 255]) // 白 → 纸 #ff0000
    expect(at(data, 1)).toEqual([0, 255, 0, 255]) // 黑 → 墨 #00ff00
    expect(at(data, 2)).toEqual([128, 127, 0, 255]) // 灰 = 轴上插值
    expect(at(data, 3)).toEqual([0, 0, 0, 0]) // 全透明不动
  })
  it('深底页判向反向：黑→纸、白→墨（无跳过、无原色保留）', () => {
    // 深底页构造 = 黑底占绝对多数 + 少量白字（coverage=1、均亮度 0.01 < 0.35 → 判深底）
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
  it('纯色·浅 = 恒等（白纸贴白桌，不烘焙）', () => {
    const data = pack([[255, 0, 0, 255], [0, 0, 0, 255]])
    bakePagePixels(data, { theme: 'light', mode: 'color', colors: PAPER_BLACK })
    expect(at(data, 0)).toEqual([255, 0, 0, 255])
    expect(at(data, 1)).toEqual([0, 0, 0, 255])
  })
  it('羊皮纸·浅 = 双色调（白→纸 黑→墨，与亮度映射正向同式）', () => {
    const data = pack([[255, 255, 255, 255], [0, 0, 0, 255]])
    bakePagePixels(data, { theme: 'sepia-light', mode: 'color', colors: RGB_TOKENS })
    expect(at(data, 0)).toEqual([255, 0, 0, 255])
    expect(at(data, 1)).toEqual([0, 255, 0, 255])
  })
  it('纯色·深 = 反色数学（vendor 移植：白→rgb(6,6,6)、黑→rgb(249,249,249)）', () => {
    const data = pack([[255, 255, 255, 255], [0, 0, 0, 255], [0, 0, 0, 0]])
    bakePagePixels(data, { theme: 'dark', mode: 'color', colors: PAPER_BLACK })
    expect(at(data, 0)).toEqual([6, 6, 6, 255])
    expect(at(data, 1)).toEqual([249, 249, 249, 255])
    expect(at(data, 2)).toEqual([0, 0, 0, 0])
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
