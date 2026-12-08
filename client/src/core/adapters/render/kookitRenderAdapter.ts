/**
 * IRenderService 适配器 —— kookit（真实实现，黑盒引用 client/src/vendor/kookit.esm.js）。
 * 用法：BookHelper.getRendition(buffer, config, Kookit) → rendition.renderTo(el) → on('rendered'/'page-changed')。
 * 位置：kookit getPosition() 返回 tempLocation（chapterDocIndex/chapterHref/count/page/percentage/text/chapterTitle），
 *       与领域 BookLocation 对齐，本适配器负责换算（count/page/percentage 统一为 number）。
 *
 * PDF 注入口（kookit.md §8.1）：kookit 在模块顶层 `const pdfjsLib = window.pdfjsLib` 捕获全局，
 * 因此 vendor 必须【动态加载】且先 `ensurePdfjs()`（import('pdfjs-dist') 求值时自动挂
 * globalThis.pdfjsLib）再 `import('@vendor/kookit.esm')` —— 不能静态 import vendor。
 */
import type {
  KookitConfig,
  KookitPosition,
  KookitRendition
} from '@vendor/kookit.esm'
import { TypedEmitter } from '@core/ports/emitter'
import { normalizeLocation, isZeroLocation } from '@core/domain/location'
import { isDarkResolvedTheme, type ResolvedTheme, type ReaderThemeColors } from '@core/domain/theme'
import type { IRenderService, RenderServiceEvents } from '@core/ports/render'
import type {
  BookFormat,
  BookLocation,
  BookMetadata,
  BookRecord,
  Chapter,
  Note,
  PdfBakeMode,
  ReaderTypography,
  RenderOptions,
  TextAnchor
} from '@core/domain/types'
import { loadKookit, buildNamespace, buildKookitConfig } from './kookitLoader'
import { RenderOpenCache } from './renderOpenCache'
import { ensurePdfjs } from './pdfjsSetup'
import { detectTextCharset } from './charset'
import { normalizeAnchor } from '@core/domain/anchor'
import { selectionToAnchor, remeasureBySearch, PDF_STROKE_FRAGMENT_ENGINE } from './kookitAnchor'
import { PdfGeomCapturer, getPdfViewport, renderStrokeLayer } from './kookitGeom'
import { toKookitNote } from './kookitNote'
import { buildReaderCss, readCssVar } from './readerCss'
import { bakePagePixels } from './pdfBake'

export type ReadBookFile = (path: string) => Promise<ArrayBuffer>

/** 正文溢出的"真伪阈值"（px）：kookit 给文字类 iframe 的 height 留了 +300px 余量，
 *  ≤ 这个量级不算真的需要滚动，滚动条宽度归零（见 refreshScrollAffordance）。 */
const SCROLL_SLACK_PX = 320

/**
 * 性能打点开关（验收尺：缓存 hit/miss 的 open 读文件与 renderTo 解析+建页耗时对比）。
 * 不用 import.meta.env.DEV 门控——core 的 node 侧 tsconfig 无 vite/client 类型，且 dev
 * 机器的数据不是「量化埋点」要的真实分布；改为 localStorage 显式开关
 * （`localStorage.setItem('turead:perf','1')` 开，删掉即关），开发与打包版都可开——
 * 真机取样正是埋点立项要的东西。默认关，零开销（一次 try 的字符串比较）。
 */
function perfOn(): boolean {
  try {
    return localStorage.getItem('turead:perf') === '1'
  } catch {
    return false
  }
}

function perfNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function perfLog(message: string): void {
  if (perfOn()) console.info(`[render][perf] ${message}`)
}

/** 锚点 id 的 %-编码兜底：EPUB 允许非 ASCII id——href 里是百分号编码，DOM id 是原文 */
function tryDecodeId(id: string, lookup: (decoded: string) => Element | null): Element | null {
  try {
    return lookup(decodeURIComponent(id))
  } catch {
    return null
  }
}

export class KookitRenderAdapter extends TypedEmitter<RenderServiceEvents> implements IRenderService {
  private readFile: ReadBookFile
  private record: BookRecord | null = null
  private rendition: KookitRendition | null = null
  private element: HTMLElement | null = null
  /** open 的并发代次：close()/后一次 open() 推进它，让仍在读文件/解析的旧 open 作废 */
  private openToken = 0
  /**
   * 同书重开缓存（键 = 路径+指纹体积 → 已解析实例 + buffer）：resize / 切主题 / 切标签
   * 回来这类重开跳过「整书 IPC 重读 + 全文档解析」两大成本段——解析懒在 kookit 各渲染类
   * renderTo 的 `if (!this.book)` 守卫里，复用已解析实例即跳过。容量按本数计
   * （2 = 当前在读 + 上一次在读），PDF 吃内存是显式接受的代价；淘汰经 disposeRender
   * 正向销毁（`book.destroy()`；耦合点 = kookit.md §5 #16）。
   */
  private readonly openCache = new RenderOpenCache<KookitRendition>(2, (e) =>
    this.disposeRender(e.render)
  )
  /** 已挂 rendered/page-changed/scroll-text 监听的实例：缓存复用同一实例反复 open，绑一次防叠加 */
  private readonly boundRenders = new WeakSet<KookitRendition>()
  /** 笔记 id → 所属渲染节号（removeNote 需要章节号，不能拿"当前章节"顶替） */
  private noteChapters = new Map<string, number>()
  /**
   * 当前**已渲染**的节号（由 `rendered` 事件写入）。
   * 高亮回显的过滤依据：kookit 文字类只有一个 iframe（`GeneralRender.getIframe()` =
   * `#page-area` 下第一个 iframe），`renderHighlighters` 是在"当前那一节的 document"上
   * 按**字符偏移**重锚的 —— 喂进别的节的笔记会错位或抛错。null = 尚未渲染过任何节。
   */
  private renderedChapter: number | null = null
  /** 已挂选区监听的**书文档**集合（文字类一个；PDF = 已加载子页，随 rendered 对齐增减） */
  private selectionDocsBound = new Set<Document>()
  /** 已挂链接点击监听的**书文档**（Issue #2；文字类一个，PDF 位图无 HTML 链接不挂） */
  private linkDocsBound = new Set<Document>()
  /** 链接点击的拖选守卫：mousedown 落点；click 与它相距 >5px = 拖选划词，不算点击（同 kookit.md §5 #14 的笔记委托口径） */
  private linkDown: { x: number; y: number } | null = null
  private scrollTimer: number | null = null
  /** 当前主题（open 时由 options.theme 写入；applyTheme 热更新；深色 → 注入正文 CSS） */
  private theme: ResolvedTheme | null = null
  /** 布局模式（open 时由 options.readerMode 写入；PDF 页卡边缘只在 scroll 模式注入） */
  private readerMode: RenderOptions['readerMode'] = 'scroll'
  /** PDF 像素烘焙模式（open 时由 options.bakeMode 写入；参数面板唯一写者；pdfBake.ts 消费） */
  private bakeMode: PdfBakeMode = 'color'
  /**
   * 当前排版参数（`applyTypography` 写入）。**跨书保留**（是用户偏好，不是某本书的状态），
   * `close()` 不清它 —— 换书后 renderTo 末尾的注入会用同一份值。
   */
  private typography: ReaderTypography | null = null
  /**
   * 首次定位目标（由 `options.lastLocation` 传入——渲染层不该为拿一个位置去依赖阅读状态表）。
   * `close()` 清空。
   */
  private lastLocation: BookLocation | null = null
  /** 记号笔笔记（`kookit-pdf-stroke` 载荷）——kookit 不解释该形状，回显由自绘 SVG 层承担（`kookitGeom`） */
  private strokeNotesById = new Map<string, Note>()
  /** 几何标注捕获器（框選/記號筆一次性拖曳；PDF 专用） */
  private readonly geom: PdfGeomCapturer
  /** R3 闪白修复①：页画布烘焙观察器（外层文档 + 逐子文档两级；生命周期随 renderTo/close） */
  private bakeWatchOuter: MutationObserver | null = null
  private readonly bakeWatchInner = new Map<Document, MutationObserver>()
  /** 已烘焙画布按主题与模式记账；弱引用不延长页画布寿命 */
  private readonly bakedCanvases = new WeakMap<HTMLCanvasElement, string>()
  private readonly originalPdfPixels = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>()
  private pdfColors: ReaderThemeColors | null = null
  private pdfPaletteTheme: ResolvedTheme | null = null
  /**
   * PDF scroll 模式的**页内落点**（位移 px + 捕获时 stage 宽）：
   * captureScrollAnchor 在几何变化前调（changeParams / resize 观察点），renderTo 定位后
   * 回放并按宽度比缩放（验收 f264bd1b 问题3——引擎位置只有页号，缩放/重开会把页内位移
   * 丢回页顶）。会话内有效；跨会话恢复 = 页首（引擎位置语义）。
   */
  private pendingInPageOffset: { offset: number; stageW: number } | null = null
  /** 首次定位期间抑制中间位置事件（如 scroll=0 的预备 record），防止覆盖已保存的 ReadingState */
  private suppressLocationEvents = false

  constructor(readFile: ReadBookFile) {
    super()
    this.readFile = readFile
    this.geom = new PdfGeomCapturer({
      rendition: () => this.rendition,
      pageOf: (doc) => this.pageOfPdfDoc(doc),
      onCapture: (anchor, kind) => this.emit('geom-captured', { anchor, kind })
    })
  }

  async open(record: BookRecord, options?: RenderOptions): Promise<void> {
    await this.close()
    // 竞态守卫：open 内部要等"读文件 + 解析"（PDF 可达秒级），期间用户可能已切到另一本书
    // （ReaderFeature 会取消旧流程，但适配器状态是共享的）。先发起的那次解析完若直接写
    // this.rendition，就会覆盖后发起的书 —— 用代次令牌让过期的那次直接作废。
    const token = ++this.openToken
    this.theme = options?.theme ?? null
    if (!this.pdfColors || this.pdfPaletteTheme !== this.theme) {
      this.pdfColors = { paper: readCssVar('--page-bg'), ink: readCssVar('--page-text'), selection: readCssVar('--selection-bg') }
      this.pdfPaletteTheme = this.theme
    }
    this.readerMode = options?.readerMode ?? 'scroll'
    // PDF 烘焙模式（适配器自持状态：缓存命中重开时 open 重新赋值即追平，无需进 mutateRenderConfig）
    this.bakeMode = options?.bakeMode ?? 'color'
    this.lastLocation = options?.lastLocation ?? null
    const t0 = perfNow()
    const key = KookitRenderAdapter.cacheKey(record)
    const cached = this.openCache.get(key)
    let render: KookitRendition
    let readMs: number | null = null
    if (cached) {
      // 缓存命中：跳过整书 IPC 重读与解析。构造期捕获的 config 字段就地追平——
      // 主题/布局自上次打开可能已变（切主题重开、改布局档重开），见 mutateRenderConfig。
      render = cached.render
      KookitRenderAdapter.mutateRenderConfig(render, {
        readerMode: this.readerMode,
        // PDF 恒 'no'（内建烘焙停用，烘焙政策在适配器——与 toKookitConfig 同口径）
        isDarkMode: (record.format === 'PDF' ? false : KookitRenderAdapter.resolveIsDark(options)) ? 'yes' : 'no',
        backgroundColor: options?.backgroundColor || readCssVar('--page-bg'),
        pdfZoomFactor: (options?.pdfZoom ?? 100) / 100
      })
    } else {
      const tRead = perfNow()
      const [Kookit, buffer] = await Promise.all([loadKookit(), this.readFile(record.filePath)])
      readMs = perfNow() - tRead
      if (token !== this.openToken) {
        // 代次守卫命中：这次 open 已被更晚的 open/close 作废。**reject 而非静默 resolve**——
        // 静默返回让调用方无法区分"成功 / 什么都没发生"，也是"重开书偶发空白"难定位的根源。
        // 错误消息带固定前缀 `[render] open superseded`，调用方可识别并按"预期取消"处理。
        throw new Error(`[render] open superseded（已被更新的 open/close 作废）：${record.filePath}`)
      }
      const config = this.toKookitConfig(record.format, options)
      // TXT 的渲染路径要求调用方提供编码（kookit TxtRender `new TextDecoder(config.charset)`，
      // 传 '' 直接 RangeError）；MD 固定按 UTF-8 读，不在此列
      if (record.format === 'TXT') {
        config.charset = detectTextCharset(buffer)
      }
      render = Kookit.BookHelper.getRendition(buffer, config, buildNamespace(Kookit))
      // 入缓存：解析本体尚未发生（懒在 renderTo 里），本次 renderTo 补解析后条目即成"已解析"
      this.openCache.put(key, { render, buffer })
    }
    if (token !== this.openToken) {
      // 缓存命中路径的统一兜底检查（命中路径几乎无 await 窗口，保守对齐 miss 语义）
      throw new Error(`[render] open superseded（已被更新的 open/close 作废）：${record.filePath}`)
    }
    perfLog(
      `open(${cached ? 'hit' : 'miss'}${readMs !== null ? ` read=${readMs.toFixed(0)}ms` : ''} total=${(perfNow() - t0).toFixed(0)}ms）：${record.filePath}`
    )
    this.record = record
    this.rendition = render
    // 事件绑定一次性：缓存复用同一实例反复 open，重复 on() 会叠加监听
    // （location-changed 翻倍、attachSelectionWatch 重入）。实例亡随缓存条目淘汰。
    if (!this.boundRenders.has(render)) {
      this.boundRenders.add(render)
      // 复用同一 PdfRender 实例切布局重开时，旧 scroll 监听闭包仍持有已摘除的旧文档
      // （所有容器 getBoundingClientRect().left === 0），在分页模式下会把 0..N-1 逐页
      // 全部判为可见并重渲/卸载当前页；拦截非当前文档的 handlePDFScrollEvent。
      if (record.format === 'PDF') {
        const pdfRender = render as unknown as {
          handlePDFScrollEvent?: (doc: Document) => Promise<void>
          getDocument?: () => Document | null
        }
        if (typeof pdfRender.handlePDFScrollEvent === 'function' && typeof pdfRender.getDocument === 'function') {
          const origScrollEvent = pdfRender.handlePDFScrollEvent.bind(pdfRender)
          pdfRender.handlePDFScrollEvent = async (doc: Document) => {
            if (doc !== pdfRender.getDocument?.()) return
            await origScrollEvent(doc)
          }
        }
      }
      render.on('rendered', (chapterDocIndex?: number) => {
        this.renderedChapter = this.resolveRenderedChapter(chapterDocIndex)
        // PDF 像素烘焙（每页一次；kookit 内建烘焙已停用——政策收进适配器，见 pdfBake.ts）
        // 先于事件下游消费：续帧快照/外部 rendered 监听拿到的都是烘焙后的像素
        this.bakePdfPage(this.renderedChapter)
        this.attachSelectionWatch()
        this.attachLinkWatch()
        // 几何捕获武装中 → 跟随全部已加载子页（新页加载后拖曳也有效）
        if (this.geom.isArmed()) this.geom.bindDocs(this.selectionDocs())
        this.emit('rendered', this.renderedChapter)
        this.refreshScrollAffordance()
        this.emitLocationChanged()
      })
      render.on('page-changed', () => this.emitLocationChanged())
      render.on('scroll-text', () => this.emitLocationChanged())
    }
  }

  async close(): Promise<void> {
    this.openToken++ // 作废仍在进行的 open
    // 页内落点：changeParams / resize 观察点已在几何变化前捕获（captureScrollAnchor）；
    // 这里仅在尚无捕获时兜底一次（纯 closeReader 路径没有前置捕获点）。
    if (this.pendingInPageOffset == null) this.captureScrollAnchor()
    this.teardownPdfBakeWatch()
    this.clearScrollWatch()
    this.detachSelectionWatch()
    this.detachLinkWatch()
    this.geom.disarm()
    this.noteChapters.clear()
    this.strokeNotesById.clear()
    this.renderedChapter = null
    if (this.rendition) {
      this.rendition.removeContent()
    }
    if (this.element) {
      this.element.innerHTML = ''
    }
    this.rendition = null
    this.record = null
    this.element = null
    this.theme = null
    this.lastLocation = null
    this.suppressLocationEvents = false
  }

  getOpenBook(): BookRecord | null {
    return this.record
  }

  /**
   * 解析元数据（**无状态**，不碰当前阅读会话）：临时构造 rendition 取 metadata 后丢弃。
   * 用于封面提取（CoverQueue）——不能借用实例上的 rendition，否则会把用户正在读的书顶掉。
   * kookit 的 getMetadata() 内部会自行 parse（EPUB 读 zip / PDF 走 pdfjs），cover 是 data URL。
   */
  async getMetadata(buffer: ArrayBuffer, format: BookFormat): Promise<BookMetadata> {
    const Kookit = await loadKookit()
    const rendition = Kookit.BookHelper.getRendition(
      buffer,
      this.toKookitConfig(format),
      buildNamespace(Kookit)
    )
    const raw = await rendition.getMetadata()
    // 临时 rendition 持有 iframe/DOM 资源（close() 路径同样要 removeContent），取完即清，防泄漏
    rendition.removeContent()
    return {
      title: (raw.name ?? '').trim(),
      author: raw.author || undefined,
      publisher: raw.publisher || undefined,
      description: raw.description || undefined,
      language: raw.language || undefined,
      cover: raw.cover || undefined
    }
  }

  async renderTo(element: HTMLElement): Promise<void> {
    if (!this.rendition) throw new Error('未打开书籍（先调 open）')
    // 代次令牌：open 内部等"读文件+解析"期间可能已被下一次 open/close 作废，
    // 但调用方拿到 open 的 resolve 后仍会跑 renderTo —— 对已换成新书的状态执行
    // innerHTML='' + renderTo，会与新书的 renderTo 交错（「重开书偶发空白」的症状形状）。
    // 记住进入时的代次，await 返回后一旦不等即作废：不再做注入/定位/挂监听。
    const token = this.openToken
    const rendition = this.rendition
    this.element = element
    element.innerHTML = ''
    const tRender = perfNow()
    await rendition.renderTo(element)
    const renderMs = perfNow() - tRender
    if (token !== this.openToken) {
      console.warn('[render] renderTo 作废（代次守卫）：本次打开已被更新的 open/close 取代')
      return
    }
    // 解析跳过与否 = 实例是否已带解析结果（缓存命中/二次 renderTo）。缓存收益的直接
    // 观测量：hit 时本行耗时（只建页）应显著小于 miss（解析 + 建页）。
    const parseSkipped = Boolean((rendition as unknown as { book?: unknown }).book)
    perfLog(
      `renderTo=${renderMs.toFixed(0)}ms parse=${parseSkipped ? 'skip' : 'full'}：${this.record?.filePath ?? ''}`
    )
    // PDF scroll 模式：kookit 的 handleIframeHeight（把 iframe 拉到正文高度）只被文字类渲染调用，
    // PDF 的页面容器全在外层 iframe 里（每页一个固定 paddingTop 的 div，懒渲染 canvas），
    // 无人拉高 iframe → 宿主（scroll 模式的滚动发生地，kookit.md §5.10）永远不可滚。
    // 这里按容器总高补齐（与 handleIframeHeight 的 +300 余量同款）。
    if (this.record?.format === 'PDF') {
      const iframe = element.querySelector('iframe')
      const doc = iframe?.contentDocument
      if (iframe && doc?.body) {
        // R3 闪白修复②：页 iframe 的 about:blank 白底窗口封口——`createPDFIframe` 先挂
        // iframe，页内容经一次异步 fetch 才填入，窗口期 Chromium 对空白 iframe 初始白底。
        // 把 iframe 元素背景钉在纸色上（取宿主 --page-bg 内联；换主题本就要重开，不虑失配），
        // 空白期透出的就是纸色。全模式生效（分页模式同样建子 iframe）。
        const paper = readCssVar('--page-bg') || '#ffffff'
        const bgStyle = doc.createElement('style')
        bgStyle.id = 'turead-pdf-iframe-bg'
        bgStyle.textContent = `iframe[id^="pdf-iframe-"]{background:${paper};}`
        doc.head.appendChild(bgStyle)
        // PDF 滚动模式页卡边缘：页与页之间要有可见边界 —— 给每页
        // 容器描 1px 纸边（颜色取宿主 --page-edge，随主题；换主题本就要重开，不虑失配）。
        // 先注入后量高：边框 2px/页 要计入 iframe 总高。分页模式页本身占满视口，不注入。
        if (this.readerMode === 'scroll') {
          const edge = readCssVar('--page-edge') || '#ccd0d4'
          const style = doc.createElement('style')
          style.id = 'turead-pdf-page-edge'
          style.textContent = `.pdf-container{border:1px solid ${edge};}`
          doc.head.appendChild(style)
        }
        // R3 闪白修复①：烘焙前移到"画布插入的微任务"（见 setupPdfBakeWatch）
        this.setupPdfBakeWatch(doc)
        // scroll 模式把外层 iframe 拉高到全部页高；single/double 保持视口高度，不造出虚假纵向滚动区
        iframe.height =
          this.readerMode === 'scroll' ? `${doc.body.scrollHeight + 300}px` : `${element.clientHeight}px`
      }
    }
    // 首次定位：有历史位置就回到那里，否则渲染初始章节。
    // ⚠ kookit 契约（kookit.md §2/§8）：renderTo 只建 iframe + 布局，【不渲染正文】，
    //   必须再补一次导航调用（goToChapterIndex(0) / goToPosition）才真正渲染章节；
    //   有 lastLocation 时抑制中间位置事件，避免定位完成前 scroll=0 的预备状态覆盖持久化位置。
    this.suppressLocationEvents = true
    try {
      if (this.lastLocation) {
        const target =
          this.record?.format === 'PDF'
            ? Number(this.lastLocation.chapterDocIndex) || (Number(this.lastLocation.page) || 0)
            : Number(this.lastLocation.chapterDocIndex) || 0
        const locArg =
          this.record?.format === 'PDF' && target !== (Number(this.lastLocation.chapterDocIndex) || 0)
            ? { ...this.lastLocation, chapterDocIndex: target }
            : this.lastLocation
        await rendition.goToPosition(JSON.stringify(locArg))
        if (token !== this.openToken) return
        if (this.record?.format === 'PDF') {
          if (target > 0) {
            const cur = Number(rendition.getPosition?.()?.chapterDocIndex ?? 0) || 0
            if (cur !== target) await rendition.goToChapterDocIndex(target)
          }
          this.syncPdfScrollPosition(target)
        }
      } else {
        await rendition.record()
        if (token !== this.openToken) return
        await rendition.goToChapterIndex(0)
        if (token !== this.openToken) return
      }
      this.restoreInPageOffset()
    } finally {
      this.suppressLocationEvents = false
    }
    // 坑 §5.10：文字类渲染【不监听宿主容器 scroll】—— 用户手动滚动既不触发位置事件，
    // 也不会有人补 record()，位置永远停在"上一次翻页/初始定位"的旧值（进度条、lastLocation
    // 持久化、房间同步全跟着错）。这里在宿主容器上自建滚动监听：停稳 400ms 后补一次 record()。
    // PDF 自带 scroll 监听，多这一次 record() 只是重复算一次，无副作用。
    element.removeEventListener('scroll', this.onHostScroll)
    element.addEventListener('scroll', this.onHostScroll, { passive: true })
    // 深色模式：注入正文主题 CSS（四主题都注入底色+文字色；深色另有补偿项，见 readerCss.ts ③）
    await this.applyStoredTheme()
    // 内容高度已定 → 决定滚动条是否该出现（见 refreshScrollAffordance）
    this.refreshScrollAffordance()
    this.emitLocationChanged()
  }

  /** 向已打开的正文注入/更新主题样式（契约 = contracts/ports.md）。未 open 时只记录、renderTo 时生效。 */
  async applyTheme(theme: ResolvedTheme, colors?: ReaderThemeColors): Promise<void> {
    this.theme = theme
    this.pdfColors = colors ?? (this.pdfPaletteTheme === theme ? this.pdfColors : null)
      ?? { paper: readCssVar('--page-bg'), ink: readCssVar('--page-text'), selection: readCssVar('--selection-bg') }
    this.pdfPaletteTheme = theme
    if (this.record?.format === 'PDF') {
      const outer = this.element?.querySelector('iframe')?.contentDocument
      outer?.querySelectorAll('iframe').forEach((frame) => {
        const layer = frame.contentDocument?.querySelector('#koodoPDFLayer')
        if (layer) this.bakeDocLayerCanvases(layer, true)
      })
    }
    await this.applyStoredTheme()
  }

  updateThemeColors(colors: ReaderThemeColors): void {
    const outer = this.element?.querySelector('iframe')?.contentDocument
    if (!outer) return
    const documents = [outer, ...Array.from(outer.querySelectorAll('iframe')).map((frame) => frame.contentDocument)]
    for (const doc of documents) {
      if (!doc) continue
      doc.documentElement.style.setProperty('--reader-paper', colors.paper)
      doc.documentElement.style.setProperty('--reader-ink', colors.ink)
      doc.documentElement.style.setProperty('--reader-selection', colors.selection)
      if (this.record?.format === 'PDF') {
        // The old bitmap is composited once against the target page, using the shared progress.
        // Interpolating the target backdrop as well would square the visual progress of transparent pages.
        const targetPaper = this.pdfColors?.paper ?? colors.paper
        doc.documentElement.style.backgroundColor = targetPaper
        if (doc.body) doc.body.style.backgroundColor = targetPaper
      }
    }
  }

  /** 向已打开的正文注入/更新排版参数（契约 = contracts/ports.md）。与 applyTheme 共用一份 CSS。 */
  async applyTypography(typography: ReaderTypography): Promise<void> {
    this.typography = typography
    await this.applyStoredTheme()
  }

  getTextFontSize(): number | null {
    if (this.record?.format === 'PDF') return null
    const doc = this.element?.querySelector('iframe')?.contentDocument
    const text = doc?.querySelector('p,li,blockquote') ?? doc?.body
    if (!text || !doc?.defaultView) return null
    const size = Number.parseFloat(doc.defaultView.getComputedStyle(text).fontSize)
    return Number.isFinite(size) && size > 0 ? size : null
  }

  /**
   * PDF 像素烘焙（rendered 钩子，每页一次）：四主题 profile × 保留色彩/仅亮度，实现 = pdfBake.ts。
   * kookit 内建烘焙已停用（config isDarkMode 恒 'no'——政策收进适配器，kookit.md §7 改判）。
   * DOM 到达 = **三跳**（与 pdfContinuityOverlay 快照同款）：宿主 stage → kookit 外层 iframe
   * （contentDocument）→ 子 iframe `#pdf-iframe-<index>`（contentDocument）→ `#koodoPDFLayer`。
   * ⚠ 页 iframe 不是宿主 DOM 的后代——单跳 querySelector 永远够不到（真机实锤过）。
   * 纸/墨二色取宿主 token（open 时 data-theme 已落）。
   * ⚠ R3 起 rendered 钩子只是**兜底**：主烘焙在 setupPdfBakeWatch 的观察器里（画布插入的
   * 微任务，先于可见翻转）——kookit 的 `rendered` 事件经 setTimeout 派发（可见翻转之后的
   * 下一宏任务），挂在这里必然让合成器先呈现 ≥1 帧未烘焙白页（真机复现实锤）。
   */
  private bakePdfPage(index: number): void {
    if (this.record?.format !== 'PDF') return
    const outer = this.element?.querySelector<HTMLIFrameElement>('iframe')
    const sub = outer?.contentDocument?.querySelector<HTMLIFrameElement>(`iframe[id="pdf-iframe-${index}"]`)
    const docLayer = sub?.contentDocument?.querySelector('#koodoPDFLayer')
    if (!docLayer) return
    this.bakeDocLayerCanvases(docLayer)
  }

  /** 烘焙一层里全部主画布（跳过 fabric 批注画布与已烘焙画布——reload 换新画布会再入烤） */
  private bakeDocLayerCanvases(docLayer: Element, force = false): void {
    const colors = this.pdfColors ?? { paper: readCssVar('--page-bg'), ink: readCssVar('--page-text') }
    for (const canvas of Array.from(docLayer.querySelectorAll<HTMLCanvasElement>('canvas'))) {
      if (canvas.classList.contains('fabric')) continue
      this.bakeCanvas(canvas, colors, force)
    }
  }

  /** 单画布按配置幂等；换主题从原像素重算，避免在已烘焙结果上重复变换 */
  private bakeCanvas(canvas: HTMLCanvasElement, colors: { paper: string; ink: string }, force = false): void {
    const profile = `${this.theme}|${this.bakeMode}|${colors.paper}|${colors.ink}`
    if (this.bakedCanvases.get(canvas) === profile && !force) return
    try {
      const ctx2d = canvas.getContext('2d')
      if (!ctx2d) return
      const image = ctx2d.getImageData(0, 0, canvas.width, canvas.height)
      const original = this.originalPdfPixels.get(canvas)
      if (original?.length === image.data.length) image.data.set(original)
      else this.originalPdfPixels.set(canvas, image.data.slice())
      bakePagePixels(image.data, { theme: this.theme, mode: this.bakeMode, colors })
      ctx2d.putImageData(image, 0, 0)
      this.bakedCanvases.set(canvas, profile)
    } catch (err) {
      console.warn('[render] PDF 烘焙失败（跳过该画布）：', err)
    }
  }

  /**
   * R3 闪白修复①：**烘焙观察器**——把像素烘焙从"rendered 事件（setTimeout 之后的宏任务）"
   * 前移到**画布插入的微任务**。时序依据：kookit `handleRenderPDFChapter` 里 canvas 由 pdf.js
   * 画完才 `replaceChildren` 进文档（此刻 docLayer 仍 hidden），可见翻转在其后的独立语句——
   * 观察器微任务在两次批改之间运行，画布**在可见之前就已烤好**，合成器拿不到未烘焙帧。
   * 结构：外层文档观察器发现新页 iframe → 给子文档挂二级观察器 → 任何批改到达即按当前
   * DOM 状态烘焙未烤画布（懒渲染/预渲染/reload 统一覆盖）。rendered 钩子的 bakePdfPage
   * 保留为兜底（按配置幂等去重）。
   */
  private setupPdfBakeWatch(outerDoc: Document): void {
    this.teardownPdfBakeWatch()
    this.bakeWatchOuter = new MutationObserver(() => {
      for (const el of Array.from(outerDoc.querySelectorAll('iframe[id^="pdf-iframe-"]'))) {
        const subDoc = (el as HTMLIFrameElement).contentDocument
        if (!subDoc || this.bakeWatchInner.has(subDoc)) continue
        const obs = new MutationObserver(() => {
          const docLayer = subDoc.querySelector('#koodoPDFLayer')
          if (docLayer) this.bakeDocLayerCanvases(docLayer)
        })
        obs.observe(subDoc, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style']
        })
        this.bakeWatchInner.set(subDoc, obs)
      }
    })
    this.bakeWatchOuter.observe(outerDoc, { childList: true, subtree: true })
  }

  private teardownPdfBakeWatch(): void {
    this.bakeWatchOuter?.disconnect()
    this.bakeWatchOuter = null
    for (const obs of this.bakeWatchInner.values()) obs.disconnect()
    this.bakeWatchInner.clear()
  }

  /** 捕获 PDF scroll 模式的页内位移（几何变化前调；坐标 = stage scrollTop − 当前页容器顶）。
   *  记录 {位移, stage 宽}——恢复按宽度比缩放（200% 下同逻辑位移 ≈ ×2）。 */
  captureScrollAnchor(): void {
    if (this.record?.format !== 'PDF' || this.readerMode !== 'scroll') return
    try {
      const stage = this.element
      const outer = stage?.querySelector<HTMLIFrameElement>('iframe')
      const doc = outer?.contentDocument
      const chapter = this.renderedChapter
      const container = chapter != null ? doc?.getElementById(`pdf-container-${chapter}`) : null
      if (!stage || !doc || !container) return
      const docTop = doc.documentElement.getBoundingClientRect().top
      const containerTop = (container as HTMLElement).getBoundingClientRect().top - docTop
      const offset = stage.scrollTop - containerTop
      this.pendingInPageOffset =
        Number.isFinite(offset) && offset > 0 ? { offset, stageW: stage.clientWidth } : null
    } catch {
      // 尽力而为：拿不到就按页首恢复
    }
  }

  /** 回放页内位移（renderTo 定位完成后调；按宽度比缩放位移，钳在当前页容器顶之下不越界） */
  private restoreInPageOffset(): void {
    const anchor = this.pendingInPageOffset
    this.pendingInPageOffset = null
    if (anchor == null) return
    if (this.record?.format !== 'PDF' || this.readerMode !== 'scroll') return
    try {
      const stage = this.element
      const outer = stage?.querySelector<HTMLIFrameElement>('iframe')
      const doc = outer?.contentDocument
      const chapter = this.renderedChapter
      const container = chapter != null ? doc?.getElementById(`pdf-container-${chapter}`) : null
      if (!stage || !doc || !container) return
      const docTop = doc.documentElement.getBoundingClientRect().top
      const containerTop = (container as HTMLElement).getBoundingClientRect().top - docTop
      const ratio = stage.clientWidth > 0 && anchor.stageW > 0 ? stage.clientWidth / anchor.stageW : 1
      stage.scrollTop = Math.max(containerTop, containerTop + anchor.offset * ratio)
    } catch {
      // 尽力而为
    }
  }

  private async applyStoredTheme(): Promise<void> {
    const rendition = this.rendition
    if (!rendition) return
    // PDF 是位图（canvas），正文颜色走像素烘焙（四主题 profile + 仅亮度模式，见 pdfBake.ts）；
    // 这里对 PDF 无操作——文字注入与像素烘焙两条通道分离。
    if (this.record?.format === 'PDF') return
    // ⚠ 注意：**排版参数（纸内边距）与主题无关，任何主题下都要注入** ——
    // 颜色部分四主题都注入（浅色范围 = 底色+文字色，见 readerCss.ts ③），不是整份样式照搬。
    rendition.setStyle(buildReaderCss(this.theme, this.typography))
  }

  /**
   * 固定页（PDF）首页纵横比（委托 R1「適合整頁」的判据）：按 DOM 顺序找到**第一张已渲染**
   * 的页画布（懒渲染下首页未必在），取像素尺寸比。三跳遍历同 bakePdfPage（页 iframe 不是
   * 宿主 DOM 后代）。没有已渲染页 / 非固定页 → null（调用方给人话提示）。
   */
  async getFixedPageAspect(): Promise<number | null> {
    if (this.record?.format !== 'PDF') return null
    const outer = this.element?.querySelector<HTMLIFrameElement>('iframe')
    const subs =
      outer?.contentDocument?.querySelectorAll<HTMLIFrameElement>('iframe[id^="pdf-iframe-"]') ?? []
    for (const sub of Array.from(subs)) {
      const canvas = sub.contentDocument?.querySelector<HTMLCanvasElement>(
        '#koodoPDFLayer canvas:not(.fabric)'
      )
      if (canvas && canvas.width > 0 && canvas.height > 0) return canvas.height / canvas.width
    }
    return null
  }

  async next(): Promise<void> {
    await this.requireRendition('next').next()
  }

  async prev(): Promise<void> {
    await this.requireRendition('prev').prev()
  }

  async goToPage(page: number): Promise<void> {
    await this.requireRendition('goToPage').goToPage(page)
    this.syncPdfScrollPosition(Math.max(0, Math.floor(page - 1)))
  }

  async goToPercentage(percentage: number): Promise<void> {
    await this.requireRendition('goToPercentage').goToPercentage(percentage)
    const cur = this.getPosition().chapterDocIndex
    this.syncPdfScrollPosition(cur)
  }

  /** 目录跳转：透传 kookit goToChapterDocIndex（按渲染节号直达章节起点；PDF=页码） */
  async goToChapter(chapterDocIndex: number): Promise<void> {
    await this.requireRendition('goToChapter').goToChapterDocIndex(chapterDocIndex)
    this.syncPdfScrollPosition(chapterDocIndex)
  }

  async goToPosition(location: BookLocation): Promise<void> {
    await this.requireRendition('goToPosition').goToPosition(JSON.stringify(location))
    const target = Number(location.chapterDocIndex) || (Number(location.page) || 0)
    this.syncPdfScrollPosition(target)
  }

  /**
   * 修正 PDF 定位后的实际滚动落点：
   * Chromium CSS multicolumn 下 element.offsetLeft 恒为 0，kookit 的 handleScrollPDFPosition
   * 在 single/double 分页模式下会误调 doc.body.scrollTo(0, 0) 回到封面；改为用
   * getBoundingClientRect().left + scrollLeft 计算目标页容器的真实列偏移。
   */
  private syncPdfScrollPosition(targetIndex: number): void {
    if (this.record?.format !== 'PDF') return
    const stage = this.element
    const outer = stage?.querySelector<HTMLIFrameElement>('iframe')
    const doc = outer?.contentDocument
    if (!stage || !doc?.body) return
    // PDF 的真实目录可以稀疏：目录条目数不是页数。按实际页容器定位，越界时由缺失节点降级。
    const clampedIndex = Math.max(0, Math.floor(targetIndex))
    const pageIdx =
      this.readerMode === 'double' && clampedIndex % 2 === 1
        ? Math.max(0, clampedIndex - 1)
        : clampedIndex
    const node = doc.getElementById(`pdf-container-${pageIdx}`) as HTMLElement | null
    if (!node) return
    if (this.readerMode === 'scroll') {
      const docTop = doc.documentElement.getBoundingClientRect().top
      const targetTop = Math.max(0, Math.round(node.getBoundingClientRect().top - docTop))
      const maxTop = Math.max(0, stage.scrollHeight - stage.clientHeight)
      const clampedTop = Math.min(targetTop, maxTop)
      if (Math.abs(stage.scrollTop - clampedTop) > 4) {
        stage.scrollTop = clampedTop
      }
      return
    }
    const marginLeft = parseFloat(doc.defaultView?.getComputedStyle(node).marginLeft || '0') || 0
    const targetLeft = Math.max(
      0,
      Math.round(doc.body.scrollLeft + node.getBoundingClientRect().left - marginLeft)
    )
    if (Math.abs(doc.body.scrollLeft - targetLeft) > 2) {
      doc.body.scrollTo(targetLeft, 0)
    }
  }

  /**
   * 导航方法的未打开守卫：与 renderTo 同口径——**未 open 即抛错**，
   * 调用方（UI/自检/用例）能明确收到"什么都没发生"的失败，而不是把静默 no-op 当成功吞掉。
   * getPosition/getProgress/getChapter 例外：它们是查询，返回零值是文档化语义（contracts/ports.md）。
   */
  private requireRendition(method: string): KookitRendition {
    if (!this.rendition) throw new Error(`渲染未打开：${method}（先调 open）`)
    return this.rendition
  }

  getPosition(): BookLocation {
    if (!this.rendition) {
      return { chapterDocIndex: 0, chapterHref: '', count: 0, page: 0, percentage: 0, text: '' }
    }
    const p = this.rendition.getPosition()
    return this.toBookLocation(p)
  }

  getProgress(): { totalPage: number; currentPage: number } {
    const p = this.rendition?.getProgress()
    return { totalPage: p?.totalPage ?? 0, currentPage: p?.currentPage ?? 0 }
  }

  getChapter(): Chapter[] {
    if (!this.rendition) return []
    const map = (list: Array<{ label: string; href: string; index?: number; subitems?: unknown[] }>): Chapter[] =>
      list.map((c) => {
        const item = c as {
          label: string
          href: string
          index?: number
          subitems?: Array<{ label: string; href: string; index?: number; subitems?: unknown[] }>
        }
        return {
          label: item.label,
          href: item.href,
          // 目录项起始渲染节号透传（kookit Chapter.index = chapterDocIndex；PDF 下为页码）
          chapterDocIndex: typeof item.index === 'number' ? item.index : undefined,
          subitems: item.subitems ? map(item.subitems) : undefined
        }
      })
    return map(this.rendition.getChapter())
  }

  async search(keyword: string): Promise<unknown> {
    return this.rendition?.doSearch(keyword)
  }

  async createNote(note: Note): Promise<void> {
    const chapterIndex = note.anchor.norm.chapterIndex
    // 无引擎载荷 = 引擎无从回显（弱锚点笔记只该存库、不该走到渲染）。抛错而非静默 no-op。
    if (!note.anchor.fragment) {
      throw new Error(
        `[render] createNote 缺少引擎载荷（engine fragment）：note=${note.id} chapter=${chapterIndex}`
      )
    }
    // 先取引擎再登记章节（requireRendition 抛错时不污染 noteChapters）
    const rendition = this.requireRendition('createNote')
    this.noteChapters.set(note.id, chapterIndex)
    // 记号笔：kookit 不解释 stroke 载荷 → 自绘 SVG 层即时回显（全量重建该页，成本 = 笔迹数）
    if (note.anchor.fragment.engine === PDF_STROKE_FRAGMENT_ENGINE) {
      this.strokeNotesById.set(note.id, note)
      await this.renderStrokes(chapterIndex)
      return
    }
    await rendition.createOneNote(toKookitNote(note), this.onNoteClick)
  }

  async removeNote(noteId: string): Promise<void> {
    const rendition = this.requireRendition('removeNote')
    // 用【笔记自身】所属的渲染节号：kookit removeOneNote(key, chapterDocIndex) 会在该节内查找。
    // ⚠ "当前所在章节"顶不得：跨章节删除会找不到/删错。
    const chapterDocIndex =
      this.noteChapters.get(noteId) ?? normalizeLocation(this.getPosition()).chapterDocIndex
    // 记号笔：自绘层自己删（kookit 的 removeOneNote 找不到它）
    if (this.strokeNotesById.delete(noteId)) {
      await this.renderStrokes(chapterDocIndex)
      this.noteChapters.delete(noteId)
      return
    }
    await rendition.removeOneNote(noteId, chapterDocIndex)
    this.noteChapters.delete(noteId)
  }

  async renderHighlighters(notes: Note[]): Promise<void> {
    const rendition = this.requireRendition('renderHighlighters')
    for (const n of notes) {
      this.noteChapters.set(n.id, n.anchor.norm.chapterIndex)
    }
    // ① 过滤到"当前已渲染的节"：kookit 只对当前 document 按字符偏移重锚，
    //    跨节笔记喂进去会错位或抛错。
    const chapter = this.renderedChapter
    const current = chapter === null
      ? []
      : notes.filter((n) => n.anchor.norm.chapterIndex === chapter)
    // ② 按解释者分派：记号笔（stroke）kookit 不解释 → 自绘层；其余无载荷跳过（合法降级态，只记日志）
    const strokes = current.filter((n) => n.anchor.fragment?.engine === PDF_STROKE_FRAGMENT_ENGINE)
    for (const n of strokes) this.strokeNotesById.set(n.id, n)
    const renderable = current.filter((n) => n.anchor.fragment && n.anchor.fragment.engine !== PDF_STROKE_FRAGMENT_ENGINE)
    const noPayload = current.length - strokes.length - renderable.length
    if (noPayload > 0) {
      console.warn(`[render] renderHighlighters 跳过 ${noPayload} 条无引擎载荷的笔记（章 ${chapter}）`)
    }
    // ③ 传**拷贝**：kookit `renderHighlighters` 内部 `notes.reverse()` 是原地修改入参，
    //    直接传调用方数组会把 store/Feature 持有的顺序改掉。
    if (renderable.length > 0) {
      await rendition.renderHighlighters(
        renderable.map((n) => toKookitNote(n)),
        this.onNoteClick
      )
    }
    // ④ 记号笔层重建（该页全量；kookit 的 clearHighlight 不碰 .turead-note-stroke）
    if (chapter !== null) await this.renderStrokes(chapter)
  }

  /** 重建某页的记号笔 SVG 层（自 `strokeNotesById` 取该页条目；PDF 专用，其他格式 no-op） */
  private async renderStrokes(chapter: number): Promise<void> {
    const rendition = this.rendition
    if (!rendition || this.record?.format !== 'PDF') return
    // 只对**已加载**页回显（DOM 直查；getSubDocument 对缺失页会建 iframe——禁止）
    const subDoc = this.loadedPdfPages().find((p) => p.page === chapter)?.doc ?? null
    if (!subDoc) return
    const viewport = await getPdfViewport(rendition, chapter)
    if (!viewport) return
    const pageStrokes = [...this.strokeNotesById.values()].filter(
      (n) => n.anchor.norm.chapterIndex === chapter
    )
    renderStrokeLayer(subDoc, pageStrokes, viewport, this.onNoteClick)
  }

  // ————— 几何标注捕获（笔记 v3 批N2b；PDF 专用）—————

  armGeomCapture(mode: 'rect' | 'stroke'): void {
    if (this.record?.format !== 'PDF') return
    this.geom.arm(mode, this.selectionDocs())
  }

  disarmGeomCapture(): void {
    this.geom.disarm()
  }

  // ————— 选区级锚点（定位转换机制的引擎侧原语，本体在 `kookitAnchor.ts`）—————

  /**
   * `fromSelection`：把当前正文选区取成统一锚点。
   * 三层证据一次取齐 —— Fragment（引擎精确载荷）、Norm（章 + 章内进度）、quote（原文快照 + 前后文）。
   * 只读：不改引擎状态、不落库（落库是用例层的事）。
   */
  async getSelectionAnchor(): Promise<TextAnchor | null> {
    const rendition = this.rendition
    if (!rendition) return null
    return selectionToAnchor(rendition, {
      format: this.record?.format,
      renderedChapter: this.renderedChapter,
      positionOf: () => this.getPosition()
    })
  }

  /**
   * `resolveToView`：导航到锚点（笔记面板点击 / 房间同步回跳）。
   * 本轮精度 = **章级**（`chapterDocIndex`；PDF 下即页码）—— 与"标在哪一章"同标尺，
   * 对"回到那条笔记"够用；`revealNoteId` 给值时再把该条高亮元素滚进视野，达成面板点击的
   * "精确落点"观感（**不依赖 Fragment 解算**，故弱锚点笔记也能看到落点）。
   */
  async resolveAnchor(anchor: TextAnchor, opts?: { revealNoteId?: string }): Promise<boolean> {
    const rendition = this.rendition
    if (!rendition) return false
    const n = normalizeAnchor(anchor)
    await rendition.goToChapterDocIndex(n.norm.chapterIndex)
    this.syncPdfScrollPosition(n.norm.chapterIndex)
    if (opts?.revealNoteId) {
      // goToChapterDocIndex 内部异步渲染 → 等 rendered 事件再找元素（固定 sleep 在慢机器/
      // 大章节上会不够，精确落点静默失效）。兜底超时防悬挂：同章重导航等场景可能不再发事件。
      await new Promise<void>((resolve) => {
        const off = this.on('rendered', () => {
          clearTimeout(timer)
          off()
          resolve()
        })
        const timer = window.setTimeout(() => {
          off()
          resolve()
        }, 1500)
      })
      // PDF 的高亮元素长在**子页文档**里（外层 querySelector 查不到）——目标章导航完成后
      // renderedChapter = 目标页，逐页查已加载子文档（文字类仍是书文档，同一取口）。
      let el: Element | null = null
      for (const doc of [this.rendition?.getDocument() ?? null, ...this.selectionDocs()]) {
        el = doc?.querySelector(`.kookit-note[data-key="${CSS.escape(opts.revealNoteId)}"]`) ?? null
        if (el) break
      }
      el?.scrollIntoView({ block: 'center' })
    }
    return true
  }

  /**
   * `remeasure`：Fragment 失效后按原文快照找回位置（本体 = `kookitAnchor.remeasureBySearch`）。
   * 产出一定是**弱锚点**（搜索不给字符偏移，只能重建到章级）—— 诚实降级而非缺陷；
   * 多条命中按相似度选路，代价是全书搜索（用户显式触发的恢复动作，可接受）。
   */
  async remeasureAnchor(anchor: TextAnchor): Promise<TextAnchor | null> {
    const rendition = this.rendition
    const quote = anchor?.norm?.quote?.exact ?? ''
    if (!rendition || quote === '') return null
    return remeasureBySearch(rendition, anchor)
  }

  /** 清掉书文档里的选区（宿主清不掉另一个文档的选区）；PDF 逐页清 */
  clearSelection(): void {
    for (const doc of this.selectionDocs()) {
      doc.getSelection()?.removeAllRanges()
    }
    // 选区没了，UI 那边的色板也该收起 —— 不让调用方自己记得补这一下
    this.emit('selection-changed', null)
  }

  /**
   * 选区所在的**目标文档族**：文字类 = 书文档；PDF = **全部已加载子页文档**。
   * ⚠ 为什么是"全部"而不是"当前渲染页"：PDF 滚动模式预渲染会让"最后渲染页"≠"用户正在看的页"，
   * 只绑一页 = 右键/选区在隔壁页上生效、在眼前这页**毫无反应**（真机实锤）。
   * `rendered` 驱动重绑（新页加载后跟上；卸载页的监听随文档一起消亡）。
   */
  private selectionDocs(): Document[] {
    const rendition = this.rendition
    if (!rendition) return []
    if (this.record?.format !== 'PDF') {
      const doc = rendition.getDocument()
      return doc ? [doc] : []
    }
    return this.loadedPdfPages().map((p) => p.doc)
  }

  /**
   * PDF：**已加载**子页（DOM 直查，page 解析自 iframe id = `pdf-iframe-<N>`）。
   * ⚠ 绝不走 `getSubDocument(i)` 逐页摸——它对缺失页会**顺手创建 iframe**
   * （`createPDFIframe`，kookit 源码 PdfRender.ts:772），多页循环 = 把全书页框都强建出来，
   * 炸性能且破坏 kookit 渲染状态（真机实锤：几何捕获被它搞死）。
   */
  private loadedPdfPages(): Array<{ page: number; doc: Document }> {
    const top = this.rendition?.getDocument()
    if (!top) return []
    const out: Array<{ page: number; doc: Document }> = []
    for (const f of Array.from(top.querySelectorAll('iframe[id^="pdf-iframe-"]'))) {
      const n = Number((f.getAttribute('id') ?? '').slice('pdf-iframe-'.length))
      const doc = (f as HTMLIFrameElement).contentDocument
      // 空壳子页（刚创建/未填充）不算已加载
      if (Number.isFinite(n) && doc && doc.body?.innerHTML !== '') out.push({ page: n, doc })
    }
    return out
  }

  /** 子页文档 → 页号（读 iframe id；非子页 = null） */
  private pageOfPdfDoc(doc: Document): number | null {
    const id = (doc.defaultView?.frameElement as HTMLElement | null)?.getAttribute('id') ?? ''
    if (!id.startsWith('pdf-iframe-')) return null
    const n = Number(id.slice('pdf-iframe-'.length))
    return Number.isFinite(n) ? n : null
  }

  /** 有**非塌陷选区**的那个文档（PDF = 逐页找；文字类 = 书文档）。菜单定位/锚点解算用它。 */
  private selectionActiveDoc(): Document | null {
    if (this.record?.format !== 'PDF') return this.rendition?.getDocument() ?? null
    for (const doc of this.selectionDocs()) {
      const sel = doc.getSelection()
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) return doc
    }
    return null
  }

  /** 选区观察：事件必须绑在**选区所在的书文档**上 —— 宿主 window 收不到 iframe 内的事件
   *  （事件被文档边界挡住，同 `iframeBridge` 的根因）；PDF = 全部已加载子页（见 selectionDocs）。 */
  private attachSelectionWatch(): void {
    const docs = this.selectionDocs()
    const fresh = docs.filter((d) => !this.selectionDocsBound.has(d))
    if (fresh.length === 0 && this.selectionDocsBound.size === docs.length) return
    this.detachSelectionWatch()
    for (const doc of docs) {
      this.selectionDocsBound.add(doc)
      // 选区手势的收尾事件：鼠标（含双击/三击选中）与键盘（Shift+方向键）
      doc.addEventListener('mouseup', this.onSelectionGesture)
      doc.addEventListener('keyup', this.onSelectionGesture)
      // 右键：唯一能拿到"正文内右键"的地方（事件跨不过文档边界）。
      // ⚠ 桌面端**没有** kookit 的 contextmenu 抢占（那两处 preventDefault 都在从未被调用的
      //   触屏路径里，见 kookit.md §5 #15）→ 这个槽位是我们的。
      doc.addEventListener('contextmenu', this.onContextMenu)
    }
  }

  private detachSelectionWatch(): void {
    for (const doc of this.selectionDocsBound) {
      doc.removeEventListener('mouseup', this.onSelectionGesture)
      doc.removeEventListener('keyup', this.onSelectionGesture)
      doc.removeEventListener('contextmenu', this.onContextMenu)
    }
    this.selectionDocsBound.clear()
  }

  /**
   * 链接点击拦截（Issue #2，2026-11-09）。书内正文 iframe 带 `sandbox="allow-same-origin"`
   * 且无人处理链接点击——kookit 的链接路径只接在触屏死代码里（kookit.md §5 #15），点击
   * 落到浏览器默认行为：iframe 被导航到「宿主页面相对路径解析出的 URL」→ 正文文档被销毁
   * （白屏）。这里在书文档 capture 阶段拦下所有 `a[href]` 点击，内部链接走适配器跳转语义
   * （`activateLink`），外部链接发 `link-external` 交 UI 开系统浏览器。
   * 随 `rendered` 重挂（新文档须重新绑定）；PDF 位图无 HTML 链接，不挂。
   */
  private attachLinkWatch(): void {
    if (this.record?.format === 'PDF') return
    const doc = this.rendition?.getDocument()
    if (!doc || this.linkDocsBound.has(doc)) return
    this.linkDocsBound.add(doc)
    doc.addEventListener('mousedown', this.onBookLinkDown, true)
    doc.addEventListener('click', this.onBookLinkClick, true)
  }

  private detachLinkWatch(): void {
    for (const doc of this.linkDocsBound) {
      doc.removeEventListener('mousedown', this.onBookLinkDown, true)
      doc.removeEventListener('click', this.onBookLinkClick, true)
    }
    this.linkDocsBound.clear()
    this.linkDown = null
  }

  private readonly onBookLinkDown = (e: MouseEvent): void => {
    this.linkDown = { x: e.clientX, y: e.clientY }
  }

  private readonly onBookLinkClick = (e: MouseEvent): void => {
    const anchor = (e.target as Element | null)?.closest('[href]')
    const href = anchor?.getAttribute('href') ?? ''
    if (!anchor || !href) return
    // 拖选守卫：mousedown 起点相距 >5px = 划词拖选扫过链接，不算点击
    if (this.linkDown && Math.hypot(e.clientX - this.linkDown.x, e.clientY - this.linkDown.y) > 5) {
      return
    }
    // 掐死默认导航（白屏根源）；放行冒泡同文档内无害。此后无论跳转成败都不再导航 iframe。
    e.preventDefault()
    e.stopPropagation()
    void this.activateLink(href)
  }

  /**
   * 书内链接语义（自持，不依赖 kookit 的 handleLinkJump——那是移动端弹层语义）：
   * - `#id`（同章锚点）→ 当前文档找节点，`goToNode` 滚动；
   * - `file#id` / `file`（跨章）→ `resolveChapter` 解析目标渲染节号，`goToChapterDocIndex`
   *   跳章（kookit 导航 resolve 时本章 innerHTML 已写完，kookit.md §2），再在**活文档**上
   *   `getElementById` 定锚 `goToNode`；锚点缺失落在章首（诚实降级）。
   * - `http(s)://` / `mailto:` → `link-external` 事件（开系统浏览器归 UI）。
   * 解析不到 / 节点缺失一律原地不动（绝不把 iframe 导航走）。
   */
  private async activateLink(href: string): Promise<void> {
    const rendition = this.rendition
    if (!rendition) return
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      this.emit('link-external', { href })
      return
    }
    // 内部跳转起跑哨（R4 跳转历史）：同步派发（TypedEmitter）——监听方此刻还能拿到
    // 跳转前的位置作为"跳转源"；导航成败由监听方按到达点判定（失败不入栈）。
    this.emit('link-navigated', { href })
    try {
      const hashAt = href.indexOf('#')
      if (hashAt === -1) {
        // 纯文件链接（目录式跳转）：整章跳
        const chapter = rendition.resolveChapter(href)
        if (chapter) await rendition.goToChapterDocIndex(chapter.index)
        return
      }
      const id = hashAt === href.length - 1 ? '' : href.slice(hashAt + 1)
      if (hashAt > 0) {
        // 跨章链接：先跳目标章（同章已渲染则 kookit 直接返回原节，无重渲染开销）。
        // ⚠ resolveChapter 不剥 # 片段（kookit 自己的调用点都先 split('#')[0]），必须传文件部分
        const chapter = rendition.resolveChapter(href.slice(0, hashAt))
        if (!chapter) return
        if (chapter.index !== this.renderedChapter) {
          await rendition.goToChapterDocIndex(chapter.index)
        }
      } else if (!id) {
        return
      }
      const doc = rendition.getDocument()
      if (!doc || !id) return
      const node =
        doc.getElementById(id) ??
        (/%/.test(id)
          ? tryDecodeId(id, (decoded) => doc.getElementById(decoded))
          : null)
      if (node) await rendition.goToNode(node)
    } catch (err) {
      // 跳转失败保持原地（正文文档完好），错误进渲染层日志便于书源问题定位
      console.error('[render] 书内链接跳转失败:', href, err)
    }
  }

  private readonly onSelectionGesture = (): void => {
    void this.emitSelectionAnchor()
  }

  /**
   * 书文档内的一点 → **宿主视口坐标**（UI 摆放浮层用）。
   *
   * 为什么要**逐层累加**、不能只加一层：文字类的正文 iframe 直接挂在宿主里（一层），
   * 但 **PDF 的每一页是"顶层 iframe 里再嵌的子 iframe"**（`kookit.md` §5）——
   * 只加一层就少算中间那层偏移。故沿 `frameElement` 链一路累加到宿主文档为止。
   *
   * ⚠ `clientX/clientY` 是**事件所属文档**的视口坐标，**不是宿主坐标**——
   *   直接把 `me.clientX` 当宿主坐标发出去，右键菜单就会出现在错误位置。
   */
  private hostOffset(fromDoc: Document | null): { x: number; y: number } {
    let x = 0
    let y = 0
    let cur: Document | null = fromDoc
    while (cur && cur !== document) {
      const frame = cur.defaultView?.frameElement
      if (!frame) break
      const r = frame.getBoundingClientRect()
      x += r.left
      y += r.top
      cur = frame.ownerDocument
    }
    return { x, y }
  }

  /**
   * 正文内右键 → 换算成宿主坐标 + 判定"是否点在已有笔记上"→ 交给 UI 弹菜单。
   *
   * 命中判定走 `event.target.closest('.kookit-note[data-key]')` —— 与我们写进 span 的
   * `data-key`（= 笔记 id）对齐；kookit 自己的 `handleNoteClick` 也是这么找的（KOOKIT §5 #14）。
   */
  private readonly onContextMenu = (e: Event): void => {
    const me = e as MouseEvent
    me.preventDefault()
    const target = me.target as (HTMLElement & { closest?: (s: string) => Element | null }) | null
    const hit = target?.closest?.('.kookit-note[data-key]') ?? null
    const noteId = hit?.getAttribute('data-key') ?? undefined
    // 事件所属文档 → 宿主偏移（PDF 子页要多层累加，见 hostOffset）
    const off = this.hostOffset(
      (me.target as Node | null)?.ownerDocument ?? this.rendition?.getDocument() ?? null
    )
    // 选区锚点：右键时若仍有选区 → 可用于"新建"；点在笔记上时通常无选区（单击已清空）。
    // getSelectionAnchor 内部走引擎解算，换章/文档销毁瞬间会抛 → 必须接住，否则
    // unhandled rejection 且右键菜单静默不弹（失败时降级为无锚点菜单，位置仍正确）。
    this.getSelectionAnchor()
      .then((anchor) => {
        this.emit('context-menu', {
          x: off.x + me.clientX,
          y: off.y + me.clientY,
          anchor,
          noteId
        })
      })
      .catch((err) => {
        console.warn('[render] 右键取选区锚点失败，降级为无锚点菜单：', err)
        this.emit('context-menu', {
          x: off.x + me.clientX,
          y: off.y + me.clientY,
          anchor: null,
          noteId
        })
      })
  }

  /**
   * kookit `handleNoteClick(event)` 回调：从 `event.target.dataset.key` 取笔记 id（KOOKIT §5 #14）。
   * 坐标**从元素矩形量取**而不是取 `clientX/clientY` —— kookit 有一条调用路径只传 `{ target }`
   * （无鼠标坐标，见 bundle 的捕获阶段代理），量矩形两条路径都成立。
   */
  private readonly onNoteClick = (event?: { target?: unknown }): void => {
    const el = event?.target as (HTMLElement & { dataset?: { key?: string } }) | undefined
    const key = el?.dataset?.key
    if (!key) return
    let x: number | undefined
    let y: number | undefined
    if (el && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect()
      // 元素所在文档 → 宿主偏移（元素在 PDF 子页里时，链上不止一层）
      const off = this.hostOffset(el.ownerDocument ?? this.rendition?.getDocument() ?? null)
      x = off.x + r.left
      y = off.y + r.bottom
    }
    this.emit('note-clicked', { noteId: key, x, y })
  }

  private async emitSelectionAnchor(): Promise<void> {
    let anchor: TextAnchor | null
    try {
      anchor = await this.getSelectionAnchor()
    } catch (err) {
      // 换章/文档销毁瞬间引擎解算会抛：选区已不存在，按"无选区"上报而非 unhandled rejection
      console.warn('[render] 选区锚点解算失败（按无选区处理）：', err)
      anchor = null
    }
    if (!anchor) {
      this.emit('selection-changed', null)
      return
    }
    this.emit('selection-changed', { anchor, rect: this.selectionRect() })
  }

  /**
   * 选区矩形 → **宿主视口坐标**（浮层摆放用）。
   * `getBoundingClientRect()` 在书文档里本就是相对该 iframe 视口的，加上**逐层**的 iframe
   * 偏移（`hostOffset`，PDF 子页不止一层）即得宿主视口坐标。
   * 取不到（选区已消失）→ 全零矩形：UI 退到默认摆放位置，而不是崩。
   */
  private selectionRect(): { x: number; y: number; width: number; height: number } {
    const zero = { x: 0, y: 0, width: 0, height: 0 }
    const doc = this.selectionActiveDoc()
    const range = doc?.getSelection()?.getRangeAt(0)
    if (!doc || !range) return zero
    const r = range.getBoundingClientRect()
    const off = this.hostOffset(doc)
    return { x: off.x + r.left, y: off.y + r.top, width: r.width, height: r.height }
  }

  /** 宿主容器滚动（防抖 400ms）—— 只在停稳后补 record()，避免滚动过程中反复重算 */
  private readonly onHostScroll = (): void => {
    if (this.scrollTimer !== null) window.clearTimeout(this.scrollTimer)
    this.scrollTimer = window.setTimeout(() => {
      this.scrollTimer = null
      void this.recordSettled()
    }, 400)
  }

  /** 滚动停稳后重算位置并上报（坑 §5.10：滚动刚开始时 record() 拿到的是旧位置） */
  private async recordSettled(): Promise<void> {
    const rendition = this.rendition
    if (!rendition) return
    await rendition.record()
    // record() 期间可能已 close() 或打开了另一本书 —— 此时再上报会把"零位置/他书位置"发出去
    if (rendition !== this.rendition) return
    this.refreshScrollAffordance()
    this.emitLocationChanged()
  }

  /**
   * kookit 对文字类 iframe 的 height 硬留了 **+300px 余量**（`handleIframeHeight`，KOOKIT §5.8），
   * 所以"短章节"也总有 ~300px 可滚 —— 那不是真正的内容溢出。这种量级下**隐藏滚动条**，
   * 否则短章节会顶着一根接近满高的长条。
   *
   * 隐藏手段：设内联 `scrollbar-width: none` —— 标准属性优先于 `::-webkit-scrollbar`
   * （Chromium 121+，见 styles.css 的坑注释），正好当开关用，而且**完全不占位**；
   * 真正溢出时清掉它，让 2px 的 webkit 规则生效。
   * 用内联 style 而不是 class：宿主元素的 `className` 归 React 管，外部改 class 会被渲染冲掉。
   * 溢出像素数写到 `data-scroll-overflow`（排查用，自检读它）。
   */
  private refreshScrollAffordance(): void {
    const el = this.element
    if (!el) return
    const overflow = el.scrollHeight - el.clientHeight
    const fits = overflow <= SCROLL_SLACK_PX
    el.style.setProperty('scrollbar-width', fits ? 'none' : '')
    el.dataset.scrollOverflow = String(overflow)
  }

  private clearScrollWatch(): void {
    if (this.scrollTimer !== null) {
      window.clearTimeout(this.scrollTimer)
      this.scrollTimer = null
    }
    this.element?.removeEventListener('scroll', this.onHostScroll)
  }

  /**
   * 缓存键 = 路径 + 指纹体积：同路径文件被覆盖重导入时 size 变 → 旧条目自然失配
   * （与导入指纹"同路径同体积视为同版"的采样语义一致；换内容保体积的极端情况不设防，
   * 与 fingerprint 本身同级）。
   */
  private static cacheKey(record: BookRecord): string {
    return `${record.filePath}#${record.fingerprint.size}`
  }

  /**
   * 复用已解析实例时的 config 追平：kookit 在**构造期**把部分 config 捕进实例字段
   * （GeneralRender 构造器 `this.readerMode` / `this.isDarkMode`；PdfRender 构造器
   * `this.backgroundColor`），此后渲染路径读字段而非 config。缓存复用不重建实例 →
   * 主题/布局自上次打开已变时必须就地改写，否则烘焙判据（PdfRender 读
   * `this.isDarkMode`）、分页几何（读 `this.readerMode`）、页底色全按旧值走。
   * `window.readerMode` 全局随改（构造器同款行为；本环境无消费者，防将来踩）。
   * 耦合点登记 = kookit.md §5 #16。
   */
  private static mutateRenderConfig(
    render: KookitRendition,
    values: { readerMode: string; isDarkMode: string; backgroundColor: string; pdfZoomFactor: number }
  ): void {
    const r = render as unknown as Record<string, unknown>
    r.readerMode = values.readerMode
    ;(window as unknown as { readerMode: string }).readerMode = values.readerMode
    r.isDarkMode = values.isDarkMode
    r.backgroundColor = values.backgroundColor
    // 缩放因子（TuRead 本地补丁）：单/双页非滚动分支乘它；pdfScale memo 下方统一清零
    r.pdfZoomFactor = values.pdfZoomFactor
    // `pdfScale` 是**渲染期 memo**（getPdfScale 首算后 `>0` 即直接返回旧值，钉死在实例上）。
    // 缩放随容器宽走，复用实例的重开必须清掉让它现算——漏清 = resize/切主题/换纸宽的重开
    // 全按首开缩放画页（「页面自动缩放失效」回归，真机实锤）。
    r.pdfScale = undefined
  }

  /** 深色判定（open 选项 → kookit isDarkMode）：优先 theme，isDarkMode 为兼容兜底 */
  private static resolveIsDark(options?: RenderOptions): boolean {
    return options?.theme ? isDarkResolvedTheme(options.theme) : (options?.isDarkMode ?? false)
  }

  /**
   * 缓存淘汰的销毁：PDF 的 `makePDF` 在 book 对象上挂了 `destroy = () => pdf.destroy()`
   * （pdf.js 文档销毁句柄，worker 侧资源真正回收）；文字类无此句柄 → 断引用交 GC。
   * 不调它只会回到"遗弃实例等 GC"的现行行为——调了是把淘汰做得比现状（每次重开遗弃
   * 一个已解析实例且从不销毁）更好。耦合点 = kookit.md §5 #16。
   */
  private disposeRender(render: KookitRendition): void {
    try {
      ;(render as unknown as { book?: { destroy?: () => void } }).book?.destroy?.()
    } catch (err) {
      console.warn('[render] 缓存淘汰销毁失败（断引用交 GC 兜底）：', err)
    }
  }

  private toKookitConfig(format: BookRecord['format'], options?: RenderOptions): KookitConfig {
    // 深色判定优先走 theme：纯色·深 / 羊皮纸·深 = 深色；isDarkMode 为兼容兜底。
    // ⚠ PDF 恒 'no'：kookit 内建烘焙停用（isDarkMode 是它的唯一门控），烘焙政策收进适配器
    // （pdfBake.ts，四主题 profile + 仅亮度）——'yes' 会让内建数学抢先烘焙，与适配器层叠加。
    const isDark = format === 'PDF' ? false : KookitRenderAdapter.resolveIsDark(options)
    // 字段全集与缺省收敛在 buildKookitConfig（kookitLoader）；这里只解析宿主关注点
    return buildKookitConfig(format, {
      readerMode: options?.readerMode,
      animation: options?.animation,
      convertChinese: options?.convertChinese,
      parserRegex: '',
      isDarkMode: isDark,
      isMobile: false,
      password: options?.password || '',
      isConvertPDF: false,
      // 正文纸色单一来源 = 宿主 --page-bg token（styles.css）；分页模式的折页阴影据此配色
      backgroundColor: options?.backgroundColor || readCssVar('--page-bg'),
      isScannedPDF: options?.isScannedPDF,
      ocrEngine: options?.ocrEngine || '',
      pdfZoomFactor: (options?.pdfZoom ?? 100) / 100
    })
  }

  private toBookLocation(p: KookitPosition): BookLocation {
    // 统一经定位标准归一（kookit 内部是 string，域层一律 number；语义权威见 domain/location.ts）
    return normalizeLocation({
      chapterDocIndex: p.chapterDocIndex,
      chapterHref: p.chapterHref ?? '',
      count: Number(p.count ?? 0),
      page: Number(p.page ?? 0),
      percentage: Number(p.percentage ?? 0),
      text: p.text ?? '',
      chapterTitle: p.chapterTitle
    })
  }

  private emitLocationChanged(): void {
    // 未打开（或已 close / 首次定位途中）不上报：避免零位置或 scroll=0 预备位置覆盖真实进度
    if (!this.rendition || this.suppressLocationEvents) return
    const loc = this.getPosition()
    // 顺带用权威位置纠正"当前已渲染节"（见 resolveRenderedChapter 的注释）——自愈，不依赖事件载荷
    if (!isZeroLocation(loc)) this.renderedChapter = loc.chapterDocIndex
    this.emit('location-changed', loc)
  }

  /**
   * 求"当前已渲染的那一节"。
   *
   * ⚠ **不能信 `rendered` 事件的载荷**：kookit 文字类
   * （`GeneralRender`，EPUB/TXT/MD/MOBI/AZW3/FB2/DOCX/HTML 全走它）触发的是
   * `this.trigger("rendered")` —— **不带任何参数**；只有 `PdfRender` 是
   * `this.trigger("rendered", [chapterDocIndex])`。若按"事件带章号"实现，文字类拿到
   * `undefined`：`renderedChapter` 变成 undefined，而 `undefined === null` 为假 →
   * `renderHighlighters` 的章节过滤静默命中 0 条（**高亮永远不出现**，且不报错）。
   *
   * 故一律以**位置**为权威（`getPosition().chapterDocIndex`）—— kookit 多数渲染路径在
   * `trigger("rendered")` 之前已 `yield this.record()`，tempLocation 已就绪。
   * 事件真带了数字（PDF 路径）则优先用它，省一次读取。
   */
  private resolveRenderedChapter(fromEvent?: number): number {
    if (typeof fromEvent === 'number' && Number.isFinite(fromEvent)) return fromEvent
    return this.getPosition().chapterDocIndex
  }
}
