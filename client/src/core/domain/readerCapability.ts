/**
 * 渲染能力分组（委托 R2："参数栏按格式提供有效控制……对其他格式按渲染能力分组，
 * 不凭扩展名编造能力"）。
 *
 * 分组依据 = kookit 的**真实渲染实现**（kookit.md §3 类层次），不是扩展名猜的：
 * - **固定页位图**（`PdfRender`/`PdfTextRender`）：每页 canvas 按渲染时刻容器宽定像素，
 *   无重排入口 —— 排版注入对它 no-op（适配器已分流），有效控制 = 缩放/适应/布局/烘焙。
 * - **图页重排**（`ComicRender`，CBZ/CBR/CBT/CB7）：页面 = HTML 里的图片，随容器宽缩放
 *   （CSS 改宽即时生效，无烘焙），无文字 —— 排版三件无效，纸宽/内边距/布局有效。
 * - **文字重排**（EPUB/MOBI/AZW3/AZW/TXT/MD/FB2/DOCX/HTML/MHTML/XML）：全部排版参数有效，
 *   无固定页概念 —— 缩放/烘焙无效。
 */
import type { BookFormat } from './types'

/** 阅读参数面板的能力面（每项 = 该格式是否真的支持这类控制） */
export interface ReaderCapabilities {
  /** 排版三件（字号/行距/段距）——`applyTypography` 注入通道是否有意义 */
  typography: boolean
  /** 重排纸宽（`--read-width` 用户档，CSS 即时重排） */
  paperWidth: boolean
  /** 纸内边距（`--page-pad-x` → 正文 body padding-inline） */
  pagePad: boolean
  /** 页面布局（single/double/scroll；kookit open 选项，所有渲染类都消费） */
  layout: boolean
  /** 固定页缩放（PDF：连续缩放 + 适宽/适页；改 = 宽度变化走既有重开链路） */
  pdfZoom: boolean
  /** 像素烘焙模式（PDF 位图页专属，pdfBake.ts） */
  bake: boolean
}

const TEXT_CAPS: ReaderCapabilities = {
  typography: true,
  paperWidth: true,
  pagePad: true,
  layout: true,
  pdfZoom: false,
  bake: false
}

const PDF_CAPS: ReaderCapabilities = {
  typography: false,
  paperWidth: false,
  pagePad: false,
  layout: true,
  pdfZoom: true,
  bake: true
}

const COMIC_CAPS: ReaderCapabilities = {
  typography: false,
  paperWidth: true,
  pagePad: true,
  layout: true,
  pdfZoom: false,
  bake: false
}

const COMIC_FORMATS = new Set<string>(['CBZ', 'CBR', 'CBT', 'CB7'])

export function readerCapabilities(format: BookFormat | null | undefined): ReaderCapabilities {
  if (!format) return TEXT_CAPS // 无书（首开前）按文字类预设，开书后按本书格式再切
  if (format === 'PDF') return PDF_CAPS
  if (COMIC_FORMATS.has(format)) return COMIC_CAPS
  return TEXT_CAPS
}
