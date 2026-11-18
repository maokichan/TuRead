/**
 * PDF 像素烘焙（四主题 profile × 保留色彩/仅亮度两模式；适配器层政策）。
 *
 * 为什么在适配器而不是 kookit：子模块禁提交（KOOKIT.md §9），烘焙政策收进自己代码——
 * kookit config 对 PDF 恒 `isDarkMode:'no'`（内建 `bakeDarkModePixels` 停用为死代码），
 * 本模块在 rendered 钩子上对每页 canvas 做同型逐像素处理。时机 = kookit 渲染收尾
 * （canvas 已完整）；排除 `.fabric` 批注画布（口径与 pdfContinuityOverlay 快照一致）。
 *
 * profile 矩阵（用户裁定，2026-11-19）：
 * - **保留色彩**：纯色·浅 = 恒等（白纸贴白桌）；羊皮纸·浅 = 双色调（白→纸 黑→墨，亮度守恒）；
 *   纯色·深 = 羊皮纸·深 = 反色数学（invert(1) → hue-rotate(180°) → contrast(0.95)，
 *   逐行移植 vendor `invertCanvasLightness`——羊皮·深沿用同套数学，暖调偏移作废）。
 * - **仅亮度**：全主题统一。逐像素 Rec.709 亮度 L 落到 纸↔墨 轴，**整页判向**：
 *   浅底页 out = lerp(墨,纸,L)、深底页 out = lerp(纸,墨,L)——判据移植 vendor `isSelfDarkCanvas`
 *   （不透明覆盖率 > 0.6 且不透明像素均亮度 < 0.35 = 深底页）。**无跳过**：所有页都烘焙，
 *   深底扫描页不再保留原色（用户裁定「不会部分烘培部分不烘培」）。
 * 二色来源 = 宿主 token `--page-bg/--page-text`（调用方随 open 主题取值）。
 */
import { isDarkResolvedTheme, type ResolvedTheme } from '@core/domain/theme'
import type { PdfBakeMode } from '@core/domain/types'

export interface PdfBakeColors {
  paper: string
  ink: string
}

export interface PdfBakeContext {
  theme: ResolvedTheme | null
  mode: PdfBakeMode
  colors: PdfBakeColors
}

type RGB = [number, number, number]

/** hex（#rgb/#rrggbb）→ 0..1 三元组；非法 = null（调用方诚实不烘焙） */
function hexToRgb01(hex: string): RGB | null {
  const h = hex.trim().replace(/^#/, '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null
  const n = parseInt(full, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

/** Rec.709 亮度（0..255 输入） */
function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 整页判向（纯数据版判向探针）：stride 采样 ~4k 像素。
 * 判据逐行移植 vendor `isSelfDarkCanvas`：不透明覆盖率 > 0.6 且不透明像素均亮度 < 0.35 = 深底页。
 * 全透明页（透明底 canvas）覆盖率 0 → 非深底 → 正向映射（白纸假设，与 vendor 行为一致）。
 */
export function pageIsDarkBased(data: Uint8ClampedArray): boolean {
  const total = data.length / 4
  if (total === 0) return false
  const stride = Math.max(1, Math.floor(Math.sqrt(total / 4096)))
  let alphaSum = 0
  let lumaSum = 0
  let sampled = 0
  for (let p = 0; p < total; p += stride) {
    const i = p * 4
    const alpha = data[i + 3] / 255
    alphaSum += alpha
    lumaSum += (alpha * lumaOf(data[i], data[i + 1], data[i + 2])) / 255
    sampled++
  }
  if (sampled === 0 || alphaSum === 0) return false
  const coverage = alphaSum / sampled
  return coverage > 0.6 && lumaSum / alphaSum < 0.35
}

/** 亮度映射：浅底页 L→lerp(墨,纸,L)；深底页反向（黑底→纸、白字→墨） */
function bakeLumaMap(
  data: Uint8ClampedArray,
  paper: RGB,
  ink: RGB,
  dir: 'light-based' | 'dark-based'
): void {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    const L = lumaOf(data[i], data[i + 1], data[i + 2]) / 255
    const t = dir === 'light-based' ? L : 1 - L
    data[i] = Math.round((ink[0] + (paper[0] - ink[0]) * t) * 255)
    data[i + 1] = Math.round((ink[1] + (paper[1] - ink[1]) * t) * 255)
    data[i + 2] = Math.round((ink[2] + (paper[2] - ink[2]) * t) * 255)
  }
}

/**
 * 反色数学（保留色彩档，两套深色主题共用）：逐行移植 vendor `invertCanvasLightness`——
 * invert(1)（sRGB 分量各自取反）→ hue-rotate(180deg) 规范矩阵（含钳制）→ contrast(0.95)。
 * 浮点运算保持 vendor 原顺序（像素级等价，勿"化简"）。
 */
function bakeInvertHueContrast(data: Uint8ClampedArray): void {
  const M = [
    [-0.574, 1.43, 0.144],
    [0.426, 0.43, 0.144],
    [0.426, 1.43, -0.856]
  ]
  const clamp = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    const r = 1 - data[i] / 255
    const g = 1 - data[i + 1] / 255
    const b = 1 - data[i + 2] / 255
    const oR = clamp(M[0][0] * r + M[0][1] * g + M[0][2] * b)
    const oG = clamp(M[1][0] * r + M[1][1] * g + M[1][2] * b)
    const oB = clamp(M[2][0] * r + M[2][1] * g + M[2][2] * b)
    data[i] = Math.round(((oR - 0.5) * 0.95 + 0.5) * 255)
    data[i + 1] = Math.round(((oG - 0.5) * 0.95 + 0.5) * 255)
    data[i + 2] = Math.round(((oB - 0.5) * 0.95 + 0.5) * 255)
  }
}

/**
 * 页级烘焙入口：每页 `getImageData` 后调用一次，**原地改写**像素。
 * theme null 按 dark 兜底（历史默认行为）；纸/墨色非法 = 诚实不烘焙（防止整页染黑）。
 */
export function bakePagePixels(data: Uint8ClampedArray, ctx: PdfBakeContext): void {
  const paper = hexToRgb01(ctx.colors.paper)
  const ink = hexToRgb01(ctx.colors.ink)
  if (!paper || !ink) return
  if (ctx.mode === 'luma') {
    bakeLumaMap(data, paper, ink, pageIsDarkBased(data) ? 'dark-based' : 'light-based')
    return
  }
  if (ctx.theme && !isDarkResolvedTheme(ctx.theme)) {
    if (ctx.theme === 'light') return // 纯色·浅 = 恒等（白纸贴白桌）
    bakeLumaMap(data, paper, ink, 'light-based') // 羊皮纸·浅 = 双色调（白→纸 黑→墨）
    return
  }
  bakeInvertHueContrast(data) // 两套深色主题（用户裁定④：沿用同一反色数学）
}
