/* @test-asset
{
  "id": "probe.self-check",
  "kind": "regression",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/core",
    "client/src/shared/probes.json"
  ],
  "proves": "Imports and opens a book through the app, then checks selected rendered content, position and rendering facts.",
  "excludes": "Legacy scenario only: does not prove all rendering states, real user gestures, visual design or absence of unobserved transition frames.",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "probe-self-check",
  "review": "When the targeted interaction, legacy probe logic or reading engine changes.",
  "exit": "When the relevant requirement retires or a verified replacement covers the still-valid risks."
}
*/
/**
 * dev-only 无头自检（TUREAD_DEV_BOOK）—— 从 AppShell 抽出（v0.1.7）。
 *
 * 为什么独立成文件：AppShell 的职责是"谁在哪个模式"（interactions.md §3），此前它内嵌了约 155 行
 * 渲染自检代码（DOM 探测 + 滚动停稳轮询 + PDF canvas 计数），既是 UI 层最大的技术债，
 * 也让"shell 只做组合"这条纪律名存实亡。
 *
 * 归属：**开发工具，不是产品代码**。走真实交互链路（books.importBook → host.openReader →
 * ReaderFeature 渲染），以 `[TUREAD-TEST-OK/FAIL]` 标记结束（main/index.ts 捕获后 app.exit(0/1/2)）。
 * 已知例外：直接用 `window.turead` 桥读文件（与 LibraryFeature 选文件同类，见 interactions.md §8）。
 */
import type { ServiceContainer } from '@core/container'
import { sameLocation } from '@core/domain/location'
import type { BookLocation } from '@core/domain/types'
import type { CoverSummary } from '@core/usecases/CoverQueue'
import { getLogs, pushLog } from '../features/logStore'
import type { FeatureHost } from '../features/types'

/** 防重入标记（模块级）：StrictMode 在 dev 会 mount→unmount→remount，
 *  用 useRef 会在 remount 时重置，导致两个并发 openReader 竞争。 */
let autoOpened = false

export function runDevSelfCheck(container: ServiceContainer, host: FeatureHost): void {
  const devBook = window.turead.devBook
  if (!devBook || autoOpened) return
  autoOpened = true

  void (async () => {
    try {
      // 导入走**真实 ImportQueue**：直连 books.importBook 不发 imported/done
      // 事件 → 书库网格刷新被绕过（queues.ts 只挂队列事件）→ 「恢复」断言的 [data-book-id]
      // 查无行（"书库无书行"假 flake 实锤）。edition 取队列的 imported 事件（内容身份同源）。
      const { currentId: libraryId } = await container.store.listLibraries()
      const imported = new Promise<{ id: string; reused: boolean }>((resolve) =>
        container.imports.on('imported', (e, reused) => resolve({ id: e.id, reused }))
      )
      const done = new Promise<void>((resolve) => container.imports.on('done', () => resolve()))
      container.imports.enqueue([devBook], libraryId)
      const { id: editionId, reused } = await imported
      await done
      const edition = await container.books.get(editionId)
      if (!edition) throw new Error('导入完成但查无 edition')
      pushLog(reused ? '[dev] 已在书架（指纹命中，复用）' : `[dev] 已导入：${edition.metadata.title}`)
      host.openReader(edition.id)

      const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      /**
       * 阅读器可见性保障：功能组件**常驻挂载、非激活 `display:none`** —— 隐藏时所有
       * getBoundingClientRect/scrollHeight 都是 0，"可滚动/iframeH"断言必然假阴性
       * （2026-09-08 观察到偶发；渲染本身正常）。这里等它可见，必要时重试 openReader。
       */
      const ensureReaderVisible = async (): Promise<boolean> => {
        for (let i = 0; i < 24; i++) {
          if (document.getElementById('page-area')?.offsetParent) return true
          if (i > 0 && i % 4 === 0) host.openReader(edition.id)
          await wait(250)
        }
        return false
      }
      const visible = await ensureReaderVisible()
      if (!visible) {
        const line = '[dev] 阅读器面板始终不可见（功能组件非激活隐藏？）'
        pushLog(line)
        console.error('[TUREAD-TEST-FAIL]' + line)
        return
      }

      // 等 ReaderFeature 打开流程完成（轮询宿主容器内 iframe 出现，跨组件解耦）
      const deadline = Date.now() + 30000
      while (
        !document.getElementById('page-area')?.querySelector('iframe') &&
        Date.now() < deadline
      ) {
        await wait(200)
      }
      await wait(2500)
      // 读取当前渲染状态（iframe 内 doc 的正文/图片/宿主滚动）
      const stage = (): HTMLElement | null => document.getElementById('page-area')
      const readDocState = (): {
        el: HTMLElement | null
        doc: Document | null
        innerLen: number
        textLen: number
        htmlLen: number
        imgCount: number
        scrollH: number
        iframeH: number
        docScrollH: number
      } => {
        const el = stage()
        const iframeEl = el?.querySelector('iframe')
        const doc = iframeEl?.contentDocument
        return {
          el,
          doc: doc ?? null,
          innerLen: doc?.body?.innerText?.length ?? -1,
          textLen: doc?.body?.textContent?.length ?? -1,
          htmlLen: doc?.body?.innerHTML?.length ?? -1,
          imgCount: doc?.body?.querySelectorAll('img').length ?? 0,
          scrollH: el?.scrollHeight ?? -1,
          iframeH: iframeEl?.getBoundingClientRect().height ?? -1,
          docScrollH: doc?.body?.scrollHeight ?? -1
        }
      }
      const changed = (p1: BookLocation, p2: BookLocation): boolean =>
        !sameLocation(p1, p2, edition.format)
      // 等宿主滚动停稳再取位置（next() 是 smooth 滚动 + record 算旧位置；
      // 无头隐藏窗口下 Chromium 还会推迟 smooth scroll 动画 ~2s，固定短等待会取到旧值）
      const waitScrollSettle = async (): Promise<void> => {
        const el = stage()
        if (!el) return
        let prev = el.scrollTop
        let stable = 0
        const start = performance.now()
        while (stable < 3 && performance.now() - start < 8000) {
          await wait(150)
          if (el.scrollTop === prev) stable++
          else {
            stable = 0
            prev = el.scrollTop
          }
        }
      }
      // 等宿主容器里的 iframe 高度落地再测量：MobiRender/AZW3 偶发晚于首帧才设高度，
      // 高度为 0 时 `可滚动/iframeH` 会被误判为"渲染可疑"（v0.1.8 观察到，重跑即绿）。
      // 注意这是**测量等待**，不是掩盖问题：真没设高度会走到超时，仍会判可疑。
      const waitIframeSized = async (): Promise<void> => {
        const deadline = performance.now() + 10000
        while (performance.now() < deadline) {
          if (readDocState().iframeH > 0) return
          await wait(200)
        }
      }

      /** 等"翻页生效"出现（位置或宿主滚动变化），而不是"停稳后再量" ——
       *  隐藏窗口的 smooth 滚动会被推迟 ~2s，固定等待+停稳检测分不清"未开始/已结束"。 */
      const waitForTurn = async (
        beforeLoc: BookLocation,
        beforeScrollTop: number
      ): Promise<boolean> => {
        const deadline = performance.now() + 15000
        while (performance.now() < deadline) {
          await wait(250)
          if (
            changed(beforeLoc, container.render.getPosition()) ||
            (stage()?.scrollTop ?? 0) !== beforeScrollTop
          ) {
            return true
          }
        }
        return false
      }

      /**
       * PDF 的正文是**每页子 iframe 里的 canvas**（顶层 iframe 只有壳），所以"有没有内容"
       * 不能看顶层 `body.textContent` —— 必须数子 iframe 里的 canvas（阈值见下）。
       */
      const countPdfCanvases = (): number => {
        const el = document.getElementById('page-area')
        const doc = el?.querySelector('iframe')?.contentDocument
        const subs = doc?.querySelectorAll('iframe[data-pdf-page], iframe[id^="pdf-iframe-"]') ?? []
        return Array.from(subs).reduce(
          (n, f) =>
            n + ((f as HTMLIFrameElement).contentDocument?.querySelectorAll('canvas').length ?? 0),
          0
        )
      }

      // PDF：渲染产物是嵌套 iframe（每页一个 pdf-iframe-N）+ 内部 canvas，顶层 iframe 无 innerText
      /** 文字类的"正文回来了"判据（PDF 不走这条，见 countPdfCanvases） */
      const stageHasText = (): boolean => {
        const s = readDocState()
        return Boolean(s.doc) && s.textLen > 0
      }

      /** 正文内容量（**判定用**）：textContent，与排版无关 —— 见下方 innerLen 说明 */
      let contentLen = -1
      let innerLen = -1
      let subInfo = ''
      let posChanged = false
      if (edition.format === 'PDF') {
        const countCanvases = countPdfCanvases
        // PDF 页面 canvas 异步渲染（大文件冷启动较慢；封面等空页无 canvas 属正常）→
        // 聚合所有页面 iframe 的 canvas 数并轮询其出现
        let canvasCount = 0
        const canvasDeadline = Date.now() + 25000
        while (Date.now() < canvasDeadline) {
          canvasCount = countCanvases()
          if (canvasCount > 0) break
          await wait(300)
        }
        const s = readDocState()
        const subIframes = s.doc?.querySelectorAll('iframe[data-pdf-page], iframe[id^="pdf-iframe-"]') ?? []
        const firstSub = subIframes[0] as HTMLIFrameElement | undefined
        innerLen = canvasCount
        contentLen = canvasCount
        subInfo = `子iframe=${subIframes.length} canvas=${canvasCount} subHtml=${firstSub?.contentDocument?.body?.innerHTML?.length ?? -1} visible=${s.el?.offsetParent != null}`
        const p1 = container.render.getPosition()
        const st1 = s.el?.scrollTop ?? 0
        await container.render.next()
        await wait(3000)
        await waitScrollSettle()
        const st2 = s.el?.scrollTop ?? 0
        posChanged = changed(p1, container.render.getPosition()) || st1 !== st2
      } else {
        await waitIframeSized()
        const s1 = readDocState()
        innerLen = s1.innerLen
        contentLen = s1.textLen
        subInfo =
          `bodyHtml=${s1.htmlLen} img=${s1.imgCount} docOk=${s1.doc ? 'yes' : 'no'} ` +
          `pageAreaSame=${document.getElementById('page-area') === s1.el ? 'yes' : 'no'} stageIframes=${s1.el?.querySelectorAll('iframe').length ?? -1} iframeH=${s1.iframeH} docScrollH=${s1.docScrollH}`
        /**
         * 注入是否真的落到正文（**早发**：用 console.error → main 立即转发，即使后面超时也能拿到数据）。
         * 事实源 = 正文 iframe 里那份 `style#kookit-default-style` + body 的**计算样式**
         * （字号/行距/内边距）——「改了参数没反应」和「整个流程跑不完」要能分开判断。
         */
        const injected = s1.doc?.querySelector('style#kookit-default-style') as HTMLElement | null
        const bodyStyle = s1.doc ? getComputedStyle(s1.doc.body) : null
        const injectFacts =
          `注入樣式=${injected ? injected.innerHTML.length : -1}字 ` +
          `字號=${bodyStyle?.fontSize ?? '-'} 行距=${bodyStyle?.lineHeight ?? '-'} ` +
          `內邊距=${bodyStyle?.paddingLeft ?? '-'}`
        console.error(`[probe] 正文注入：${injectFacts}`)
        subInfo += ` ${injectFacts}`
        // 翻页断言从章节 0 起跑：书可能被"上次阅读位置"恢复到接近结尾处，
        // 那种情况下 next() 本就无处可去 —— 不是渲染问题，是测试起点问题。
        await container.render.goToChapter(0)
        await wait(1500)
        await waitScrollSettle()
        /**
         * 图片页感知：首章常是纯图片扉页（正文=0 属正常，2026-09-07 销案结论），
         * 文字为空时向前翻最多 10 章找正文，同时覆盖"翻页位置必须变化"断言。
         *
         * ⚠ 内容量一律用 **textContent**（上文的 contentLen），不用 innerText：
         *   innerText 是"排版后可见文本"，依赖布局与时机 —— 同一本书、同一模式、同一章，
         *   两次运行实测给过 70 与 109 两个值（2026-09-11），拿它当"正文长度"会自己造出
         *   假异常（2026-09-11 销案，见 `style.md` §5.6：
         *   "深色正文长度偏低"就是这样来的 —— 浅色 70 / 深色 109，
         *   而 `bodyHtml` 两侧同为 704 = 内容其实一模一样）。
         *   innerText 仅作参考值随行输出。
         */
        const scans: string[] = []
        let prev = container.render.getPosition()
        for (let i = 0; i < 10 && contentLen <= 100; i++) {
          // 等"翻页生效"（位置/滚动变化）而不是死等 3s：固定等待 + 停稳检测
          // 在长内容下会一路吃满预算（10 章 × (3s + 12s) ≈ 150s，会把"跑得慢"报成 FAIL）。
          const beforeTop = stage()?.scrollTop ?? 0
          await container.render.next()
          await waitForTurn(prev, beforeTop)
          await waitScrollSettle()
          const loc = container.render.getPosition()
          posChanged = posChanged || changed(loc, prev)
          prev = loc
          const s = readDocState()
          innerLen = Math.max(innerLen, s.innerLen)
          contentLen = Math.max(contentLen, s.textLen)
          scans.push(`翻${i + 1}:章${loc.chapterDocIndex}/文${s.textLen}/图${s.imgCount}`)
        }
        if (scans.length > 0) subInfo += ` 扫描[${scans.join(' ')}]`
        if (!posChanged) {
          // kookit 坑 §5.10：文字类 smooth 滚动开始即 record → 位置旧值。
          // 这里等"变化出现"（位置或 scrollTop），比"停稳后再量"更可靠（见 waitForTurn）。
          const beforeLoc = container.render.getPosition()
          const beforeTop = stage()?.scrollTop ?? 0
          await container.render.next()
          posChanged = await waitForTurn(beforeLoc, beforeTop)
        }
      }
      // 封面管线自检（v0.1.8）：异步提取 → 解析元数据 → canvas 缩略图 → 落盘 → 回写 coverPath。
      // 平时由 LibraryFeature 在导入后入队；dev 模式跳过自动入队（保证渲染断言确定性），这里显式跑一次。
      const coverLine = await (async (): Promise<string> => {
        try {
          const finished = new Promise<CoverSummary>((resolve) => {
            const off = container.covers.on('done', (s) => {
              off()
              resolve(s)
            })
          })
          container.covers.enqueue([edition.id])
          const summary = await Promise.race([finished, wait(45000).then(() => null)])
          const fresh = await container.books.get(edition.id)
          if (!fresh?.coverPath) {
            return `封面=无(${summary ? `ok${summary.ok}/fail${summary.failed}` : '超时'})`
          }
          const bytes = await container.store.getCover(edition.id)
          return `封面=${fresh.coverPath}(${bytes ? `${Math.round(bytes.byteLength / 1024)}KB` : '读回失败'})`
        } catch (err) {
          return `封面=异常(${(err as Error).message})`
        }
      })()

      // 收尾前再确认一次阅读器可见：已知偶发（面板在测量前被隐藏 → 所有尺寸读成 0 的假阴性）
      await ensureReaderVisible()
      await waitIframeSized()
      const s2 = readDocState()
      // 判定"渲染成功"：有内容（文字**或图片** —— 纯图片页也是有效渲染）且可滚动且翻页生效
      const ok = (contentLen > 0 || s2.imgCount > 0) && s2.scrollH > 0 && posChanged
      // 打包字体（源流明體）是否真的可用（侧边栏符号与文字封面都依赖它）
      const fontLine = document.fonts.check('700 16px "GenRyuMin TW"') ? '字体=ok' : '字体=缺失'

      /**
       * 文字封面填充回归断言（2026-09-08 加）：离屏渲染一个 118×177 的 FittedTitle，
       * 量它的字号与文字块高度。此前的 bug（用 scrollWidth 当宽度上限 → 字号永远停在 minSize）
       * 正是这条断言会抓到的。
       */
      const fittedLine = await (async (): Promise<string> => {
        try {
          const [{ createElement }, { createRoot }, { FittedTitle }] = await Promise.all([
            import('react'),
            import('react-dom/client'),
            import('../components/FittedTitle')
          ])
          const probeHost = document.createElement('div')
          probeHost.style.cssText = 'position:fixed;left:-9999px;top:0;width:118px;height:177px'
          document.body.appendChild(probeHost)
          const root = createRoot(probeHost)
          root.render(createElement(FittedTitle, { text: '年代四部曲' }))
          await wait(900)
          const span = probeHost.querySelector('span')
          const size = span ? parseFloat(getComputedStyle(span).fontSize) : 0
          const used = span ? span.getBoundingClientRect().height : 0
          const ratio = Math.round((used / 177) * 100)
          root.unmount()
          probeHost.remove()
          const verdict = size > 20 && ratio > 55 ? 'ok' : '可疑'
          return `文字封面=${verdict}(字号${size.toFixed(0)}px/填充${ratio}%)`
        } catch (err) {
          return `文字封面=异常(${(err as Error).message})`
        }
      })()

      /**
       * 正文注入回归断言（`style.md` §8.1 / §5.6 的机器化；原「夜間注入」扩展为四主题口径）
       * 症状假设："注入把正文吞掉了"（曾表现为深色下正文长度骤降）。
       * 做法：对**当前已渲染的正文**先后落 深色/浅色（宿主 data-theme 与 applyTheme 同步）
       * → 等一帧 → 比较 textContent 与子元素数。
       *   - 注入必须真的落在正文 iframe（`style#kookit-default-style` 长度 > 0）；
       *   - 页色值必须跟主题（深 = --page-bg #141619；浅 = #ffffff——四主题注入的用户裁定）；
       *   - 正文内容量必须**一字不少**（textContent 与元素数不变）。
       * 这条断言与排版无关，因此不会像 innerText 那样自己产生假异常；
       * 真正的"注入吞正文"（例如注入 CSS 打坏 head / 触发重渲染清空 body）会被它抓住。
       * 结束后把主题还原为进入时的 resolved 值，不改变用户状态。
       */
      const nightLine = await (async (): Promise<string> => {
        try {
          // PDF 是位图：`applyTheme` 对 PDF **本来就是 no-op**（正文颜色随开书主题逐像素烘焙，
          // 四主题 profile + 仅亮度模式见 pdfBake.ts；改主题需重开生效）
          // → 不能对 PDF 断言"注入必须存在"，否则是对着正确行为报假阴性（2026-09-11 实测）。
          if (edition.format === 'PDF') return '夜間注入=跳过(PDF 位圖，正文顏色走烘焙)'
          const root = document.documentElement
          const original = root.getAttribute('data-theme')
          const before = readDocState()
          if (!before.doc) return '夜間注入=跳过(无正文)'
          const beforeText = before.textLen
          const beforeKids = before.doc.body.querySelectorAll('*').length
          /** 落一个主题（宿主 data-theme + applyTheme 同步）→ 断言注入含预期页色且正文原样 */
          const probe = async (theme: 'dark' | 'light', expectBg: string): Promise<string> => {
            root.setAttribute('data-theme', theme)
            await container.render.applyTheme(theme)
            await wait(600)
            const after = readDocState()
            const styleEl = after.doc?.querySelector('style#kookit-default-style') as HTMLElement | null
            const css = styleEl ? styleEl.innerHTML : ''
            const intact =
              after.textLen === beforeText && (after.doc?.body?.querySelectorAll('*').length ?? -1) === beforeKids
            return css.length > 0 && css.includes(expectBg) && intact ? 'ok' : `可疑(${theme}注入${css.length}字/页色${css.includes(expectBg) ? '合' : '离'}/正文${beforeText}→${after.textLen})`
          }
          const darkVerdict = await probe('dark', '#141619')
          const lightVerdict = await probe('light', '#ffffff')
          // 还原进入时的主题（reader 激活时 ReaderFeature 也会重算，但这里显式还原以免污染后续断言）
          const restored = original === 'light' || original === 'sepia-light' || original === 'sepia-dark' ? original : 'dark'
          root.setAttribute('data-theme', restored)
          await container.render.applyTheme(restored as Parameters<typeof container.render.applyTheme>[0])
          const verdict = darkVerdict === 'ok' && lightVerdict === 'ok' ? 'ok' : `深${darkVerdict}/浅${lightVerdict}`
          return `夜間注入=${verdict}`
        } catch (err) {
          return `夜間注入=异常(${(err as Error).message})`
        }
      })()

      /**
       * "阅读器记住上次内容"回归断言（v0.1.9）：关闭阅读器后再进入，应自动恢复上次阅读的书。
       * ⚠ 必须走**真实用户路径**：卡片模型（批1.5）下阅读入口只有书 —— 侧边栏「閱」已退役，
       *   用户路径 = 回书库**双击书行**（此前是点侧边栏「阅读」按钮，2026-09-08 修正的路径已不存在）。
       * v0.1.12：判定改为"宿主里真的有正文回来了"（iframe 出现 + textContent>0），
       *   不再只看 `isZeroLocation` —— 首章首块（ch=0/count=0 且 chapterHref 为空）是**有效位置**
       *   却被判为零位置，会让这条断言对"正文确实回来了"的书报假失败（2026-09-11 实测）。
       */
      const restoreLine = await (async (): Promise<string> => {
        try {
          // 记录重开前的宿主节点：若重开后 `#page-area` 换了节点，说明 renderTo 把 iframe
          // 画进了**已被 React 换掉**的旧节点（内容在 DOM 里但看不见）—— 必须能一眼分辨
          const stageBefore = stage()
          host.closeReader()
          await wait(500)
          const row = document.querySelector<HTMLElement>('[data-book-id]')
          if (!row) return '恢复=失败(书库无书行)'
          row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          const deadline = Date.now() + 12000
          while (Date.now() < deadline) {
            // 判据按格式分：文字类看正文 textContent；**PDF 看子 iframe 里的 canvas**
            // （顶层 iframe 只有壳，textContent 是 0 —— 用它判 PDF 会对着"其实已恢复"报失败）
            if (edition.format === 'PDF' ? countPdfCanvases() > 0 : stageHasText()) return '恢复=ok'
            await wait(200)
          }
          const s = readDocState()
          const loc = container.render.getPosition()
          // 附上应用内日志尾（ReaderFeature 的"已打开/打开失败"都记在 pushLog）：
          // 这条失败信息要能自己说清"断在哪一步"，否则只能靠猜。
          const tail = getLogs().slice(-4).join(' ⏎ ')
          return (
            `恢复=失败(正文未回来) textLen=${s.textLen} iframe=${s.el?.querySelectorAll('iframe').length ?? -1} ` +
            `节点同一=${s.el === stageBefore ? 'y' : 'n'} stage=${s.el ? 'yes' : 'no'} ` +
            `适配器位置=章${loc.chapterDocIndex}/count${loc.count}/pct${loc.percentage} 日志尾=[${tail}]`
          )
        } catch (err) {
          return `恢复=异常(${(err as Error).message})`
        }
      })()

      /**
       * 「重开缩放」回归断言（开书缓存批配套）：上面的 `restoreLine` 走 关阅读器 → 重开
       * 同书 = **缓存命中路径**（复用已解析 kookit 实例）。kookit `PdfRender.getPdfScale`
       * 是渲染期 memo（首算后钉在实例上），复用路径必须清掉它让重开按当前容器宽现算——
       * 漏清 = 重开全按首开缩放画页（真机实锤的回归，且是现行探针的盲区）。
       * 判据 = 首个可见 canvas 宽 ≈ stage 宽：scroll 口径下 canvas = 容器宽 −10px
       * （kookit getPdfScale 的 scroll 分支），容差给到 max(16, 4%)；单页/双页按高度
       * 适配不适用（自检默认档即 scroll）。耦合面 = kookit.md §5 #16。
       */
      const scaleLine = await (async (): Promise<string> => {
        try {
          if (edition.format !== 'PDF') return '重開縮放=跳过(非PDF)'
          await wait(800) // restoreLine 轮询到 canvas 出现即返回，可能还在首绘
          const st = stage()
          const topDoc = st?.querySelector('iframe')?.contentDocument ?? null
          const subIframe = topDoc?.querySelector(
            'iframe[id^="pdf-iframe-"]'
          ) as HTMLIFrameElement | null
          const firstCanvas = (subIframe?.contentDocument?.querySelector('canvas') ??
            null) as HTMLCanvasElement | null
          if (!st || !firstCanvas) return '重開縮放=可疑(stage或canvas缺失)'
          const stageW = st.clientWidth
          const canvasW = Math.round(firstCanvas.getBoundingClientRect().width)
          const okScale = Math.abs(canvasW - stageW) <= Math.max(16, stageW * 0.04)
          return `重開縮放=${okScale ? 'ok' : '可疑'}(canvas=${canvasW}/宿主=${stageW})`
        } catch (err) {
          return `重開縮放=异常(${(err as Error).message})`
        }
      })()

      const pos1 = container.render.getPosition()
      const ch = container.render.getChapter().length
      const themeAttr = document.documentElement.getAttribute('data-theme') ?? 'dark'
      // 滚动条应否出现（适配器按"扣除 kookit +300px 余量后是否真溢出"决定，见 refreshScrollAffordance）
      const st = stage()
      const overflowPx = st ? st.scrollHeight - st.clientHeight : -1
      const sbHidden = st?.style.getPropertyValue('scrollbar-width') === 'none'
      const sbLine = `滚动条=${sbHidden ? '隐藏' : '显示'}(溢出${overflowPx})`
      const line =
        `[dev] ${ok ? '渲染OK' : '渲染可疑'} 主题=${themeAttr} 格式=${edition.format} 章节数=${ch} ` +
        `正文textContent=${contentLen} 正文innerText=${innerLen} 可滚动=${s2.scrollH} iframeH=${s2.iframeH} docScrollH=${s2.docScrollH} ${sbLine} ${subInfo} ${nightLine} ${coverLine} ${fontLine} ${fittedLine} ${restoreLine} ${scaleLine} 位置=第${pos1.page}页/${pos1.percentage}`
      pushLog(line)
      console.log(ok ? '[TUREAD-TEST-OK]' + line : '[TUREAD-TEST-FAIL]' + line)
    } catch (err) {
      const e = err as Error
      const line = `[dev] 渲染失败：${e.message}`
      pushLog(line)
      console.error('[TUREAD-TEST-FAIL]' + line)
    }
  })()
}
