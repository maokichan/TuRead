/**
 * kookit 单文件 ESM（黑盒引用）的声明。
 * 产物由 kookit/rollup.turead.config.mjs 生成（依赖全内联）；类型按本项目实际用到的方法声明。
 */

export interface KookitConfig {
  format: string
  readerMode: string
  charset: string
  animation: string
  convertChinese: string
  parserRegex: string
  isDarkMode: string
  isMobile: string
  password: string
  isConvertPDF: string
  backgroundColor: string
  isScannedPDF: string
  ocrEngine: string
  /** TuRead 本地补丁：PDF 单/双页固定页缩放因子（scroll 模式由宿主 stage 宽承载，不消费） */
  pdfZoomFactor?: number
}

export interface KookitPosition {
  chapterDocIndex: number | string
  chapterHref: string
  count: number | string
  page: number | string
  percentage: number | string
  text: string
  chapterTitle?: string
}

export interface KookitRendition {
  renderTo(element: HTMLElement, bookLocation?: unknown): Promise<void>
  on(event: string, callback: (...args: any[]) => void): void
  getPosition(): KookitPosition
  getProgress(): { totalPage?: number; currentPage?: number; percentage?: number }
  getChapter(): Array<{ label: string; href: string; index?: number; subitems?: any[] }>
  /** 元数据：kookit 内部 `{...book.metadata, name, author, description, publisher, cover}` —— 原始 metadata 字段（如 language/identifier）会一并透传 */
  getMetadata(): Promise<{
    name?: string
    author?: string
    description?: string
    publisher?: string
    cover?: string
    language?: string
    identifier?: string
  }>
  next(): Promise<void>
  prev(): Promise<void>
  goToPage(page: number): Promise<void>
  goToPercentage(percentage: number): Promise<void>
  goToPosition(bookLocationStr: string): Promise<void>
  goToChapterIndex(index: number): Promise<void>
  goToChapterDocIndex(index: number): Promise<void>
  /**
   * 反查（2026-11-09，Issue #2 修复；逆向自 `GeneralRender.resolveChapter`）：
   * 链接 href → 目标章 `{index, href, label}`，`index` = **渲染节号**（flattenChapters 节点
   * 自带 index，fallback 是 chapterDocList 序号），可直通 `goToChapterDocIndex`。
   * 内部做 `#./` `/` `../` 前缀归一化后按**后缀包含**匹配；解析不到返回 undefined。
   * ⚠ 桌面端 kookit 自己的链接处理是死代码（touchUtil 仅被从未调用的 addTouchEvent 引用，
   *   见 KOOKIT.md §5 #15）——书内链接的点击拦截与跳转由本适配器承担。
   */
  resolveChapter(href: string): { index: number; href: string; label: string } | undefined
  /** 滚动到**当前章文档内**的元素（锚点跳转的引擎入口；跨章先 goToChapterDocIndex 再调它） */
  goToNode(node: Element): Promise<void>
  record(): Promise<void>
  removeContent(): void
  setStyle(css: string): void
  renderHighlighters(notes: unknown[], handleNoteClick: (...args: any[]) => void): Promise<void>
  createOneNote(item: unknown, handleNoteClick: (...args: any[]) => void): Promise<void>
  removeOneNote(key: string, chapterDocIndex: number): Promise<void>
  doSearch(keyword: string): Promise<unknown>
  getDocument(): Document | null
  getIframe(): HTMLIFrameElement | null
  /**
   * 反查（2026-09-14，逆向依据 `client/docs/KOOKIT.md` §7；笔记/划线落地所需）：
   * 取当前选区为 **rangy 序列化字符范围**。
   * ⚠ 两条硬约束（实测自 bundle 实现）：
   *  ① 返回值是**对象**，`createOneNote`/`renderHighlighters` 都做 `JSON.parse(item.range)`
   *    → 调用方必须 `JSON.stringify` 后才符合 range 契约；
   *  ② 无选区时返回 `undefined`（内部 `saveCharacterRanges(doc.body)[0]` 为空数组取值）。
   * PDF 类的同名方法签名不同（`getHightlightCoords(chapterDocIndex)` → 页+坐标）。
   */
  getHightlightCoords(chapterDocIndex?: number): Promise<unknown>
  /**
   * 反查（笔记 v3 几何锚；逆向自 `PdfRender`——**PDF 类才有子页结构**）：取某渲染节
   * （PDF = 页码）的**子页 document**。PDF 的文字选区/右键都发生在子页文档里
   * （外层 `getDocument()` 返回外层 iframe，拿不到子页选区）——选区监听、量取、清除都要来这里。
   * 文字类无子页（不调用）。
   */
  /**
   * 反查（笔记 v3 几何锚；逆向自 `PdfRender`——**PDF 类才有子页结构**）：取某渲染节
   * （PDF = 页码）的**子页 document**。PDF 的文字选区/右键都发生在子页文档里
   * （外层 `getDocument()` 返回外层 iframe，拿不到子页选区）——选区监听、量取、清除都要来这里。
   * 文字类无子页（不调用）。
   */
  getSubDocument(chapterDocIndex: number): Document | null
  /** PDF 类（PdfRender）当前渲染缩放（几何标注坐标换算用）。⚠ 升级敏感面（KOOKIT.md §9）。 */
  getPdfScale(): Promise<number>
  /**
   * PDF 类（PdfRender）内部页表——几何标注的坐标换算要拿 pdfjs page/viewport
   * （`convertToPdfPoint` / `convertToViewportPoint`）。⚠ **升级敏感面**（KOOKIT.md §9）：
   * kookit 升级必须复核 `chapterDocList[i].text.getPage()` 与 viewport 方法名。
   * 仅 PDF 分支访问；文字类实例无此成员。
   */
  chapterDocList: Array<{ text: { getPage(): Promise<KookitPdfPage> } }>
  /**
   * 反查：读当前选区位置并写入内部 `tempLocation`，返回该位置（kookit 位置形状）。
   * 无选区（或取不到 selectedElement）时返回 `undefined` —— 调用方必须判空。
   */
  getNotePosition(): Promise<KookitPosition | undefined>
}

/** pdf.js viewport 的最小形状（kookit PDF 路径在用的方法；见 KOOKIT.md §7） */
export interface KookitPdfViewport {
  width: number
  height: number
  convertToPdfPoint(x: number, y: number): number[]
  convertToViewportPoint(x: number, y: number): number[]
  convertToViewportRectangle(rect: number[]): number[]
}

/** pdf.js page 的最小形状（kookit PDF 路径在用） */
export interface KookitPdfPage {
  getViewport(params: { scale: number }): KookitPdfViewport
}

export interface KookitNamespace {
  CacheRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  EpubRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  MobiRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  PdfRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  PdfTextRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  TxtRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  ComicRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  Fb2Render: new (buffer: ArrayBuffer, config: any) => KookitRendition
  DocxRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  MdRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
  HtmlRender: new (buffer: ArrayBuffer, config: any) => KookitRendition
}

/** 渲染类的统一形态（KookitNamespace 的 value 类型，供适配器 buildNamespace 使用） */
export type KookitRenderClass = new (buffer: ArrayBuffer, config: any) => KookitRendition

export const BookHelper: {
  getRendition(result: ArrayBuffer, config: KookitConfig, Kookit: KookitNamespace): KookitRendition
}

export const StyleHelper: any

export declare class CacheRender {}
export declare class EpubRender {}
export declare class MobiRender {}
export declare class PdfRender {}
export declare class PdfTextRender {}
export declare class TxtRender {}
export declare class ComicRender {}
export declare class Fb2Render {}
export declare class DocxRender {}
export declare class MdRender {}
export declare class HtmlRender {}
