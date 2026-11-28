# kookit 逆向文档（渲染引擎黑盒使用指南）

> **可替换性（ 定）**：kookit 连同 pdfjs 等被 vendor 单文件容器整体封装，对上层只暴露
> 端口（`IRenderService` / `IMetadataExtractor`）。**更换渲染内核 = 重写适配器层**，UI/应用层/领域层零改动；
> kookit 专属概念（config 字段、rendition 事件、`kookitmarker`）不得越过适配器上行。


> 归属：**client 专属**。基于 [`kookit/`](../../kookit) 子模块源码逆向整理：kookit 在做什么、该怎么用、违反什么会翻车。
> 版本基线：kookit HEAD `6e18465`；产物 [`client/src/vendor/kookit.esm.js`](../src/vendor/kookit.esm.js)（单文件 ESM，
> 构建配置 [`kookit/rollup.turead.config.mjs`](../../kookit/rollup.turead.config.mjs)，不受 kookit 版本控制）。
> 验证工具：[`client/scripts/kookit-harness/`](../scripts/kookit-harness)（§8）。历史定位过程见 git log，本文只记**当前事实**。

## 1. 一句话模型

**kookit = 电子书渲染引擎库**（Koodo Reader 的核心），不是阅读器 UI。
吃一个文件的 `ArrayBuffer` + config，产出"渲染进容器 DOM、可翻页/滚动的章节内容"，
对外暴露 `rendition`：`renderTo` + 导航 + 位置/进度读取 + 事件。

- 入口 `src/index.ts`（ESM，我们引用的）；许可证 **AGPL-3.0-or-later**。
- **单文件 ESM 并非全自包含**：依赖表见 §4，PDF/漫画需要宿主页面注入全局对象 + 静态资源。

## 2. 渲染生命周期（最重要）

```
1. BookHelper.getRendition(buffer, config, KookitNamespace)   // bookHelper.ts:33
     按 config.format 选渲染类：EPUB→EpubRender，MOBI/AZW3/AZW→MobiRender，
     PDF→PdfRender(或 PdfTextRender)，TXT/MD/HTML/FB2/DOCX/COMIC/CACHE 各对应类
2. rendition.renderTo(element)                                // EpubRender.ts:15
     解析 → chapterList / chapterDocList → createIframe → handleLayout
     ⚠ 只建 iframe + 布局，【不渲染任何章节正文】
3. 必须再调一次导航方法才渲染正文。renderTo 后 tempLocation 为空，可靠入口是
     goToChapterIndex(0) | goToPosition(lastLocation)
     （next()/prev() 空态下算不出章节号，只会渲染出空章节；有位置后在章节边界同样走渲染）
     → handleRenderChapter（navigationUtil.ts:318）：doc.body.innerHTML = chapterText
     → trigger("rendered")
4. 之后：record() / next() / prev() → handleRecord（算位置）+ trigger("page-changed")；
   "scroll-text" 只由 scrollToText()（文本跳转）发出（GeneralRender.ts:224/271）
```

## 3. 类层次与模块

```
GeneralRender (GeneralRender.ts，事件基类)
 ├─ EpubRender / MobiRender / HtmlRender / Fb2Render
 ├─ TxtRender / MdRender / DocxRender
 ├─ PdfRender / PdfTextRender
 ├─ ComicRender
 └─ CacheRender
```

| 文件 | 职责 |
|---|---|
| `helpers/bookHelper.ts` | 渲染工厂（按格式选类）+ `generateBook` |
| `renders/GeneralRender.ts` | 基类：生命周期、导航、位置/进度、事件 |
| `renders/PdfRender.ts` / `PdfTextRender.ts` | PDF 渲染 / 文本化(OCR)渲染 |
| `utils/layoutUtil.ts` | `createIframe`、`handleLayout`、`handleIframeHeight`、`progressInfo` |
| `utils/navigationUtil.ts` | `handleRenderChapter`、`handleNext/PrevChapter`、`handleRecord` |
| `utils/pdfUtil.ts` | PDF 容器/iframe、滚动定位、搜索 |
| `utils/noteUtil.ts` | 高亮笔记渲染/清除 |
| `libs/cfi.ts` `libs/epub.js` `libs/pdf.js` | CFI / EPUB 解析 / PDF 分页 |

## 4. 外部依赖（单文件不是全自包含）

| 依赖 | 是否内联进 vendor | 说明 |
|---|---|---|
| foliate-js（EPUB/MOBI/AZW3/FB2 解析） | ✅ | 以源码形式并入 kookit `src/libs/`（epub.js/mobi.js/fb2.js/epubcfi.js），非 npm 依赖 |
| jszip / fflate / @zip.js | ✅ | 三重解压容错 |
| rangy | ✅ | 选区/高亮（笔记 range） |
| mammoth / marked / mhtml2html | ✅ | DOCX/MD/MHTML |
| **pdf.js（pdfjsLib）** | ❌ **外部** | `window.pdfjsLib` + `/lib/pdfjs/` 静态资源 |
| fabric | ❌ 外部 | PDF 标注（`window.fabric`） |
| PDFLib / Tesseract / onnxruntime | ❌ 外部 | `PdfTextRender` 各 OCR 引擎的运行时依赖（按 `ocrEngine` 取用） |
| RPC / 7z-wasm | ❌ 外部 | 漫画：CBR = `window.RPC`（libunrar worker）、CB7 = `window.SevenZip` + `./lib/` 静态资源（v1 不支持） |

## 5. 关键硬编码契约 / 坑（违反就翻车）

> **术语 · 宿主容器**：阅读视图中承载 kookit 渲染 iframe 的滚动容器。本项目实现 = 带
> 硬编码 `id="page-area"` 的元素（`#page-area`，CSS 类 `.reader-stage`）。下文坑 §5.1/§5.8/§5.9/§5.10
> 中涉及的「宿主容器」均指它；「宿主页面」则指承载 kookit 的应用页面（CSP / 全局对象注入，见坑 §5.3/§5.5）。
> 术语锚点见 [`RENDER_INTERFACE.md`](RENDER_INTERFACE.md) §2；位置语义概念名 =「定位系统」（[`CONTRACTS.md`](CONTRACTS.md) §2.1）。

1. **`getDocument()` 硬编码 `document.getElementById("page-area")`**（GeneralRender.ts:582；
   PdfRender 侧同款硬编码在 `getSubDocument`/`getSubIframe`，PdfRender.ts:760/777）——
   不认 `renderTo` 传入的元素。**宿主容器必须带 `id="page-area"`**，
   否则 `renderTo` 后续流程直接 return（永不 resolve）。
2. **`renderTo` 不渲染正文** —— 必须补一次导航调用（§2 步骤 3）。
3. **blob URL 是内部通道**：正文经 `item.load()` → `fetch(blobUrl)` → `doc.body.innerHTML`；
   图片/CSS 经 `loadAsset` 转 blob。→ **宿主页面 CSP 必须放行 `blob:`**
   （connect/img/style/frame/font-src；worker-src 另需 PDF worker）。
4. **非 PDF/非移动时 iframe 带 `sandbox="allow-same-origin"`** —— 禁脚本。
5. **PDF/漫画需要外部全局**（§4 表）；vendor 必须在 `window.pdfjsLib` 注入**之后**动态 import
   （libs/pdf.js:3 顶层 `const pdfjsLib = window.pdfjsLib` 捕获全局，顺序不可反——适配器
   `loadKookit()` 已保证）。
6. **`isElectron()` 检测**影响 `pdfjsPath` 前缀（Electron 下 `.` 开头）。
7. **`tempLocation` 初始为 `{}`** —— 首次 `getPosition()` 字段可能 undefined，适配器已兜底。
8. **scroll 模式的滚动发生在宿主容器上**：kookit 把 iframe 拉到 `doc.body.scrollHeight + 300`
   （layoutUtil.ts:101-102，仅文字类 scroll 模式），翻页是对宿主容器 `scrollTo/scrollBy` →
   **宿主容器必须 `overflow-y: auto`，且 CSS 不得对其内 iframe 设 `height: 100%`**
   （作者样式会覆盖 kookit 设的 height 属性 → iframe 压回一屏、宿主容器不可滚、翻页退化为跳章，
   定位）。single/double 分页模式走 iframe 内列滚动，无此要求。
9. **PDF scroll 模式 kookit 不拉高外层 iframe**（`handleIframeHeight` 只被文字类调用）——
   页面容器全在外层 iframe 内，宿主容器永不可滚。适配器 `renderTo` 按 `doc.body.scrollHeight + 300` 补齐。
10. **文字类渲染不监听宿主容器 scroll**：`next()` 是 smooth 滚动刚开始就 `record()` → 位置是旧值。
    消费方须**滚动停稳后补一次 `record()`**（PDF 例外，PdfRender 自带 scroll 监听）。
    另：无头隐藏窗口（show:false）会把 smooth scroll 推迟 ~2s 才执行。
11. **`record()` 有动画等待**：`animation !== "none" && isMobile !== "yes"` 时 sleep(1000)。
12. **`getPosition()` 的数值字段是 string**（`tempLocation` 原样返回）——域层一律经
    `normalizeLocation` 归一为 number（[CONTRACTS](CONTRACTS.md) §2.1）。
13. **`rendered` 事件的载荷不可靠**（ 逆向 + `note` 探针实测，坑「静默型」）：
    - **文字类（`GeneralRender`，EPUB/MOBI/AZW3/AZW/TXT/MD/FB2/DOCX/HTML 全走它）**：
      `this.trigger("rendered")` —— **不带任何参数**（多处，如 goToChapter 尾、next/prev 尾）；
    - **`PdfRender`**：`this.trigger("rendered", [chapterDocIndex])` —— **带章号**（PdfRender.ts:1402）。
    ⚠ 按"事件带章号"实现时，文字类拿到 `undefined`：不等于 `null`、不报错，下游"按章过滤"
    恒不成立而**静默 0 命中**（高亮不出现，日志干净）。
    **正确做法**：一律以**位置**为权威 —— `getPosition().chapterDocIndex`
    （kookit 多数渲染路径在 `trigger("rendered")` 前已 `record()`，tempLocation 就绪）。
    实现见 `kookitRenderAdapter.resolveRenderedChapter()`；事件真给数字（PDF）时用事件值省一次读取。
14. **笔记/高亮契约（文字类）**（ 逆向，`note` 探针验证）：
    - 载荷 = **rangy 序列化字符范围**（不是 CFI）：`getHightlightCoords()` =
      `rangy.getSelection(iframe).saveCharacterRanges(doc.body)[0]`；无选区返回 `undefined`。
    - `createOneNote(item)` 读 `item.{range,color,key,notes}`，其中 **`range` 是 JSON 字符串**
      （内部 `JSON.parse`）、**`notes` 是字符串**（`item.notes !== ""` 判"是否带批注"）。
    - `renderHighlighters(notes, cb)` 同款解析；**开头 `notes.reverse()` 是原地改入参**（传拷贝）；
      且**只作用于"当前那一节的 document"**（`getDocument()` = `#page-area` 下第一个 iframe）——
      跨节笔记必须由调用方先过滤，换章后必须重挂。
    - 颜色要 **`"background-#RRGGBB"`** 形态（`buildHighlightStyleForType` 按 `-` 切分；
      传裸 hex 会让 switch 无命中而**静默不显色**），且内部再包成 `rgba(色, 0.8)` 叠在正文上
      → **深色主题必须给低亮度色**，否则浅色块配浅色字必然糊掉。
    - **点击高亮回调（`handleNoteClick`）是"委托 + 配对"的**：
      在 **`doc.body` 上以 capture 挂 `mousemove`/`mousedown`/`click`/`touchend` 四个监听**
      （`doc.body.__kookitDelegated` 一次性标记）。`click` 路径 =
      `e.target.closest('.kookit-note[data-key]')` → `handleNoteClick({ target })`；
      ⚠ **前置条件：`mousedown` 与 `click` 坐标相差 ≤ 5px**（防拖选误触）——
      `if (Math.abs(e.clientX - delegateDownX) > 5 || …) return`，`delegateDownX/Y` 由同文档
      的 `mousedown` 写入（初值 0）。三点含义：
      ① 回调**只在"点"而非"拖"时触发**；② 回调参数是 `{ target }`（**只有元素、没有鼠标坐标**）
      → 要坐标得自己 `getBoundingClientRect()` 量（适配器即这么做）；
      ③ 合成事件测它必须**成对派发且坐标一致**，否则 kookit 直接 return（**静默**，不报错）。
      `touchend` 路径走 `elementFromPoint` 命中（无选区时），不受 5px 约束。
      另：hover（mousemove）时读 `data-note-content` 弹 tooltip（`showNoteTooltip`）——
      带批注的笔记 hover 可见正文，kookit 自带能力，不需要我们实现。
15. **`contextmenu` 在桌面端是空的**（ 逆向）：本包内 `oncontextmenu` 只有两处赋值，
    都在 `addAndroidTouchEvent` / `addAppleTouchEvent` 里，而它们的唯一调用者 `addTouchEvent()`
    **全包只有定义、没有调用点** → 整条触屏/右键接线是**死代码**。
    **结论：桌面端书文档上没有任何 kookit 右键处理，右键槽位可自由使用**
    （Electron 默认也不弹原生菜单）。我们因此把"新建标记/批注"的主入口放在右键。

16. **解析懒在 renderTo、复用已解析实例的依赖面**（逆向）：开书缓存的四条依赖——
    ① 十个渲染类的 `renderTo` 全有 `if (!this.book) await this.parse()` 守卫：已解析实例
    二次 `renderTo` 跳过解析（PDF 重建页容器，无可见状态累积；kookit 给宿主容器挂的匿名
    scroll 监听逐次累积是现状即有行为，复用不改变其速率）；② config **构造期捕获**：
    `GeneralRender` 构造器捕 `this.readerMode` / `this.isDarkMode` / `this.convertChinese`
    并写 `window.readerMode` / `window.convertChinese` 全局，`PdfRender` 构造器捕
    `this.backgroundColor` / `this.scale` 等——复用实例换主题/布局必须就地改写字段
    （适配器 `mutateRenderConfig`），否则烘焙判据/分页几何/页底色按旧值走；
    另外 `PdfRender.getPdfScale` 是**渲染期 memo**（`this.pdfScale` 首算后 `>0` 即直接
    返回旧值）——缩放随容器宽走，复用必须清零让重开现算（漏清 = 重开全按首开缩放
    画页，「页面自动缩放失效」，真机实锤）；
    ③ `makePDF` 在 book 对象挂 `destroy = () => pdf.destroy()`（pdf.js 文档销毁句柄，
    **全包唯一** worker 侧回收口）——缓存淘汰据此正向销毁，文字类无此句柄断引用交 GC；
    ④ `EventEmitter.on` 无去重，同一实例反复 `on()` 会叠加监听（适配器 WeakSet 绑一次）。

## 6. 位置 / 进度语义（kookit 侧）

- `tempLocation`（`getPosition()` 返回，handleRecord 写，navigationUtil.ts:703-770）：
  `{ chapterDocIndex, chapterHref, count, page, percentage, text, chapterTitle, xpath, timestamp }`
  —— `count` = 可见滚动块序号；`page` = 分页模式页码（scroll 模式为空串）；
  `percentage` = 按 chapterDoc `text.size` 加权的累计比例；`text` = 可见块前 200 字。
- `getProgress()` = `progressInfo()`（按 readerMode 算 totalPage/currentPage）+ percentage。
- **域层语义与比较规则以定位系统为权威**：[`CONTRACTS.md`](CONTRACTS.md) §2.1 + `core/domain/location.ts`。
  本节只描述 kookit 侧行为，消费方不要基于本节自行造比较逻辑。

## 7. 我们的使用（KookitRenderAdapter）

[`client/src/core/adapters/render/kookitRenderAdapter.ts`](../src/core/adapters/render/kookitRenderAdapter.ts)（行为细则见 [`RENDER_INTERFACE.md`](RENDER_INTERFACE.md)）：

- **vendor 动态加载**：`open()` 先 `ensurePdfjs()`（`import('pdfjs-dist')` 挂全局）再
  `import('@vendor/kookit.esm')` —— 不能静态 import（坑 §5.5）。
- **renderTo**：`rendition.renderTo(el)` → PDF 时补拉高外层 iframe（坑 §5.9）→
  `record()` 先算一次位置 → 有 `lastLocation` 走 `goToPosition`，否则 `goToChapterIndex(0)`
  （坑 §5.2）。
- **开书缓存**：同书重开（resize / 切主题 / 切标签回来）走适配器自持 LRU（容量 2 本，
  键 = 路径+指纹体积）复用已解析实例——跳过整书 IPC 重读与解析（依赖坑 §5 #16 ①②④）；
  淘汰调 `book.destroy()` 正向销毁（依赖 ③）。性能打点 =
  `localStorage.setItem('turead:perf','1')` 开、删掉即关（打包版同样可采样）。
- **目录（v0.2.3）**：`getChapter()` 返回 TOC 树，适配器把每项的 `index` 透传为
  `Chapter.chapterDocIndex`（= 起始渲染节号，与 `tempLocation.chapterDocIndex` 同标尺）；
  `goToChapter(idx)` = 透传 `goToChapterDocIndex(idx)`（直接按渲染节跳转，不依赖 flatten 顺序）。
- **宿主容器要求**（UI 侧）：带 `id="page-area"` + `overflow-y:auto` + 其内 iframe 无 `height:100%`
  （坑 §5.1/§5.8）；宿主页面 CSP 含 `blob:` + `worker-src`（坑 §5.3）。
- **书内链接点击拦截（Issue #2，）**：
  **术语 · 书内链接**（ 用户钦定）= 书中全部 `a[href]` 点击对象——脚注/尾注/注释/
  交叉引用在机制层是同一种东西（链接 → 锚点），这些词是**书籍编排用词**，不做功能名；
  与**外部链接**（交系统浏览器）成对；与用户批注（笔记 v3）是两个通道。交互形态 = 跳转
  （弹层为可接受备选；记录见决策笔记 footnote-link-semantics）。
  正文 iframe（`sandbox="allow-same-origin"`，
  无 src）里 kookit 不处理链接点击（§5 #15 死代码），点击落到浏览器默认行为——iframe 被导航到
  「宿主页面相对路径解析出的 URL」，正文文档被销毁 = **白屏**（issue 用户报的「点脚注白屏」）。
  适配器因此在书文档 capture 阶段拦下所有 `a[href]` 点击（`attachLinkWatch`，随 `rendered`
  重挂；mousedown/click ≤5px 拖选守卫同 §5 #14 口径），自持跳转语义（`activateLink`）：
  同章 `#锚点` → `goToNode`；跨章 `file#锚点` → `resolveChapter`（⚠ 内部**不剥 `#` 片段**，
  必须传 `href.split('#')[0]`）→ `goToChapterDocIndex` → 活文档 `getElementById` → `goToNode`；
  外链发 `link-external` 事件（[RENDER_INTERFACE](RENDER_INTERFACE.md) §4）。引擎新入黑盒声明：`resolveChapter`/
  `goToNode`（`kookit.esm.d.ts`）。回归探针 = `TUREAD_DEV_PROBE=link`（[TESTING.md](../../docs/TESTING.md)）。
  PDF 位图无 HTML 链接不挂；MOBI `kindle:` 链接不在语义内（点击原地不动，不再白屏）。
- **滚动位置补录（v0.1.7）**：`renderTo` 在宿主容器上挂 `scroll` 监听，停稳 400ms 后补一次 `record()`
  并上报 `location-changed` —— 即坑 §5.10 的消费侧义务落到了适配器里（文字类手动滚动此前不留任何位置痕迹）。
- **PDF**：pdfjs-dist@4.8.69 注入 + `/lib/pdfjs/` 静态资源（cmaps/standard_fonts/
  text_layer_builder.css/annotation_layer_builder.css/worker）。pdfjs-dist v4.x 是匹配版本线
  （v5+ 移除 `PDFDataRangeTransport` 等 `API`，勿升；kookit libs/pdf.js:402 在用）。
  **定位**：页码为主键（`chapterDocIndex` = 页码，每页一个 section，libs/pdf.js:495），不依赖 OCR。
  **PDF 文字选区锚点已产出（笔记 v3）**：`selectionToAnchor` 的 PDF 分支经
  `getSubDocument(page)` 取子页选区（外层文档拿不到），载荷 = `getHightlightCoords(page)`
  的 `{page, coords（pdf 用户空间点，缩放无关）, readerMode}`（`engine: 'kookit-pdf-rect'`），
  quote = 子页选区文字快照；无文本层选不出文字 → 自然 null（诚实不可标）。
  渲染/删除/回显 = `showPDFHighlight`（`class="kookit-note"` + `data-key`，reveal 约定同文字类）。
  **几何标注（批N2b）**：无选区拖曳 = `armGeomCapture('rect' | 'stroke')` 一次性捕获
  （`kookitGeom.ts`，监听绑子页文档；坐标经 `chapterDocList[page].text.getPage()` +
  `getPdfScale()` 换算 pdf 用户空间点——**升级敏感面**：kookit 升级必跑全探针）。
  框选 = `{page, coords}` 走 kookit 现成路径；记号笔 = `{page, stroke}` 适配器自绘 SVG 层
  （挂 `.noteLayer`——每页模板自带，与 `showPDFHighlight` 同层同定位口径；
  `.turead-note-stroke` 每页全量重建，polyline 带 `class="kookit-note" data-key` → reveal/命中同约定）。
- **扫描版 PDF（当前未启用）**：文本化路由由 `isConvertPDF:"yes"` 决定（bookHelper.ts:67 →
  `PdfTextRender`）；`isScannedPDF:"yes"` + `ocrEngine:"external-engine"` 时 bookHelper 把
  `config.externalWorker` **覆写**为 kookit 内置 RN 桥 `getPDFOcrResult`（`PdfTextRender`
  构造函数读 `config.externalWorker`）。适配器恒传 `isConvertPDF:"no"`，
  `RenderOptions.isScannedPDF` 只透传、不影响路由。引擎实现单独立项。
- **PDF 深色/主题色 = 逐像素烘焙（适配器层政策；四主题推广 + 仅亮度模式）**：PDF 页面是**位图**
  （pdfjs 渲染到 canvas），改 CSS 文字颜色对它无效。烘焙政策收进适配器（`pdfBake.ts`）：
  kookit config 对 PDF 恒 `isDarkMode:'no'`——内建 `PdfRender.bakeDarkModePixels` 唯一门控关闭、
  成死代码（子模块禁提交，政策演进不再绑 vendor）；适配器对每页 `#koodoPDFLayer` 主画布
  `getImageData` → profile 变换 → `putImageData`（`.fabric` 批注画布不烘焙；**时机见下条**）。
  **保留色彩** = 各主题既定 profile（浅恒等/羊皮纸双色调/深色反色矩阵，逐行移植内建）；**僅亮度** =
  Rec.709 亮度落 纸↔墨 轴 + 整页判向（深底页反向映射），**无跳过**（用户裁定"不会部分烘焙"）。
  **透明合成**：透明底 canvas 烘焙前按白合成全不透明化（否则透明区域永不落烤，实锤）。开关住
  参数面板随 open 选项下发；运行时切主题 = UI 层原地重开（`applyTheme` 对 PDF no-op）。
  扫描版 OCR 路径独立渲染、无烘焙，存量缺口另立项。
- **PDF 滚动模式渲染调度（kookit 侧，； 收队列）**：滚动卡手根因在
  kookit `PdfRender`（旧写法滚动 debounce 100ms 即开火，当前页渲染 + 3 页预渲染并发抢主线程）。
  现为：① 滚动回调挂 `requestIdleCallback`（300ms 兜底），滚动帧先落地；
  ② **页级工作（卸载旧页 / 渲染当前页 / 预渲染）一律串行过同一条队列**（`pdfPrefetchChain` +
  `pdfPrefetchGen` 代次令牌）——当前页任务带新代次入队，排在前面的旧任务一运行即在代次
  检查处退出，等价插队到队首；调用方仍 await 当前页任务。触屏缩放整页重载走
  `reloadPdfPage`（同一队列）。消除两类竞态：同页并发渲染时后完成者 `replaceChildren`
  把已烘焙 canvas 换成未烘焙的（暗色挂白页），以及卸载与在飞渲染互踩致 `replaceChildren`
  查 `#canvas` 得 null 抛 TypeError。
- **PDF 滚动模式页卡边缘（适配器侧，）**：滚动模式本就是"每页独立容器 + 2% 页间
  距"，但页边界不可见。适配器 `renderTo` 在 PDF scroll 模式往书文档注入
  `.pdf-container{border:1px solid <--page-edge>}`（`turead-pdf-page-edge`，先注入后量
  iframe 总高）；分页模式不注入。页眉页脚**不裁**（用户 定：远期再议，候选 =
  kookit 现成 `pdfCrop` 百分比裁切 + 每书记忆）。
- **PDF 缩放模型（R1 改判 + 验收返工）**：固定页 = **连续缩放** `readerSettings.pdfZoom`（100 = 适合宽度；
  旧键 `readerWidthPdf` 退役不读）。scroll 模式：渲染宽 = `--read-width` = 视口可用宽算式 × `--pdf-zoom`
  （CSS calc），stage 宽变化由 `usePdfLayoutSync` 观察器统一接住（合并重开/续帧保落点）；单/双页模式：
  引擎 `getPdfScale` 受高度约束、宽度档无效 → **本地补丁** `config.pdfZoomFactor` 乘进非滚动分支
  （fit × 因子；scroll 不乘防双重缩放）。超视口横向查看；"开书前切 `--read-width`"硬契约不变。
- **PDF 像素烘焙时序（R3 改判）**：烘焙主路径 = 适配器 `setupPdfBakeWatch`（**画布插入的微任务**，
  MutationObserver 两级）——`rendered` 事件经 setTimeout 派发（可见翻转后的下一宏任务），挂它必先呈现
  ≥1 帧未烘焙白页（实锤，pdf-flash 探针钉住）；rendered 钩子只兜底（WeakSet 去重）。页 iframe 的 about:blank 白底由 `turead-pdf-iframe-bg` 封口（背景 = 纸色，renderTo 注入）。
- **OCR 多端一致性**（已知边界）：页码跨端稳定；count/text/笔记 range 随 OCR 引擎变化，
  同步回跳与笔记回显只在同引擎族内有效。

## 8. 独立测试工具（kookit-harness）
[`client/scripts/kookit-harness/`](../scripts/kookit-harness)，隔离 App 环境验证单体：

- `serve.mjs`：零依赖静态服务器（root=项目 client 一侧），映射 `/lib/pdfjs/` → [`src/renderer/public/lib/pdfjs/`](../src/renderer/public/lib/pdfjs)。
- `index.html`：无 CSP 测试页。先动态 import pdfjs 再 import vendor（顺序不可反）；
  `?auto=<路径>` 自动跑自检（章节列表/正文量/翻页快照断言）；`&probe=<js表达式>`
  在页面上下文执行诊断（可访问 `rendition`），结果以 `[TUREAD-TEST-PROBE]` 打印。
- `electron.mjs`：无头入口（`--url` 兼容等号/空格传参，`TUREAD_HARNESS_URL` 亦可）；
  捕获 `[TUREAD-TEST-OK/FAIL/PROBE]` 退出（0/1/2）；`--verbose` 透传页面 console。
- **自检语义**：① 首章正文 <100 字时先推进到第一篇文字章节（纯图片扉页属正常书本结构，
  如《高级运动营养学》第 0 章只有一张图——innerText=0 不是 bug）② `next()` 后先 sleep(3000)
  再停稳检测 + 补 `record()`（坑 §5.10：隐藏窗口推迟 smooth scroll ~2s，停稳检测无法区分
  「未开始/已结束」）③ 位置快照（章节索引/count/percentage/scrollTop 任一变化）才算翻页生效。
- **v0.1.8 健壮性修正（App 自检 `dev/selfCheck.ts`，）**：书库启动即渲染封面后，
  自检时序窗口变窄，暴露出下列假阴性/无效断言 ——
  ① `MobiRender`/AZW3 偶发晚于首帧才设 iframe 高度 → 加 `waitIframeSized()`（等高度落地，超时仍判可疑）；
  ② 书被"上次阅读位置"恢复到接近结尾处时 `next()` 本就无处可去 → 翻页断言**先 `goToChapter(0)` 再起跑**；
  ③ 翻页判定改为"等变化出现"（`waitForTurn`：位置或宿主 scrollTop 变化，15s 超时）而不是"停稳后再量"；
  ④ **阅读器面板偶发不可见**（功能组件常驻挂载、非激活 `display:none`，隐藏时所有 rect/scrollHeight 均为 0）
  → `ensureReaderVisible()` 等可见、必要时重试 `openReader`，仍不可见则明确报错（渲染本身正常）；
  ⑤ **断言必须走真实用户路径**：「恢复上次阅读」要**点击侧边栏按钮** —— 按钮路径绕过
    `host.navigate`，直接调 `host.navigate('reader')` 的断言在真机失效时仍然"通过"。
- **当前结果**：EPUB/MOBI/AZW3 全绿（App 无头自检四格式亦全绿，含 PDF）；
  harness 侧 PDF canvas 未渲染待定位（低优先级，见待办）。

## 9. 升级指南

1. [`kookit/`](../../kookit) 是 submodule（HEAD `6e18465`），**升级 = 子模块 pull 新 commit**
   （子模块内禁止 commit/push，见其上游 CLAUDE 规则）。
2. 重打 vendor：[`kookit/`](../../kookit) 下 `npx rollup -c rollup.turead.config.mjs` → 覆盖
   [`client/src/vendor/kookit.esm.js`](../src/vendor/kookit.esm.js)（`external: []` 全内联；外部全局依赖不因内联消失）。
3. 改了导出/签名 → 同步 [`client/src/vendor/kookit.esm.d.ts`](../src/vendor/kookit.esm.d.ts)（黑盒声明）。
4. 契约回归（每次升级必跑）：
   - harness 无头验证 4 格式 —— 确认"renderTo 后需导航才渲染"未变；
   - `#page-area` 硬编码未变（grep `getElementById("page-area")`）；
   - blob URL 用法未变（grep `blob:` in layoutUtil/navigationUtil）；
   - 外部全局清单未新增（grep `window\.` in renders/）。
5. 本文件 §2/§5/§4 是升级敏感区，升级后核对。
