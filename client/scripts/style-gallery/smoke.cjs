/**
 * 样式样张的**无头核验**（2026-09-16 立，起因见下）—— 回答一个问题："样张真的渲染出来了吗？"
 *
 * 为什么需要它：2026-09-16 发现 `npm run style` **整页黑屏**（body 底色 `--bg` + React 卸掉整棵树
 * = 一片黑）。根因是**数据层换代后样张没跟着走**：v0.4.0 把 `BookRecord` 拆成
 * `EditionRecord` + `ReadingState`，而 `LibraryToolbar` 的 `crumbs` 是必填 prop ——
 * 缺失时 `crumbs.map` 在**渲染期抛错**，React 卸载整棵树。⚠ 这不是"样式不对"，是**页面没了**，
 * 而样张又是 `STYLE.md` §8.0 规定的"效果确认第一手段" → 基线等于瞎了一半。
 *
 * 两道防线（**先跑第一道，它更便宜**）：
 * 1. `npm run typecheck:preview`（或 `typecheck:all`）—— tsconfig.preview.json 覆盖样张，
 *    任何 prop/类型漂移都会当场列出（本次 15 处漂移一个不漏）。**改数据层/组件 props 后必跑**。
 * 2. 本脚本 —— 类型过了**不等于**能渲染（运行时依然可能抛）。它用 Electron 真载入页面，
 *    量 DOM 事实 + 抓控制台，落盘 JSON。
 *
 * 用法（两个终端）：
 * ```
 * npm run style                                  # 起 dev server（5199；被占则顺延）
 * node_modules\electron\dist\electron.exe tools\style-gallery\smoke.cjs [url]
 * ```
 * ⚠ 环境约束（与 `dev/selfCheck.ts` 同类）：Electron 的 Mojo 通道走**命名管道**，
 *   **受限文件沙箱下必然 `FATAL: platform_channel.cc ... 拒绝访问`** → 必须在放宽模式下跑；
 *   且 userData 要落在**工作区内的可写目录**（默认 `%APPDATA%\Electron` 在工作区外会被拒）。
 *   脚本自己设 userData + `no-sandbox`，因此只需外层放宽。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { app, BrowserWindow } = require('electron')

const URL = process.argv[2] || 'http://localhost:5199/scripts/style-gallery/index.html'
/** `--scale=N`：附加跑压力场景（笔记管理瀑布流的规模数字，见 STYLE §5.10 的窗口化决策） */
const SCALE = Number((process.argv.find((a) => a.startsWith('--scale=')) ?? '').split('=')[1] ?? 0)
/** `--no-window`：压力场景关掉窗口化（A/B 对照） */
const NO_WINDOW = process.argv.includes('--no-window')
// 报告落统一日志收拢点（仓库根 logs/，gitignored；原 %TEMP% 落点随统一日志机制退役）
const OUT = path.join(__dirname, '..', '..', '..', 'logs', 'gallery-smoke.json')
const logs = []

// 必须在 ready 之前：userData 落在工作区外会被沙箱拒绝（实测默认 %APPDATA%\Electron 直接 FATAL）
app.setPath('userData', path.join(__dirname, '.smoke-user-data'))
app.commandLine.appendSwitch('no-sandbox')
app.commandLine.appendSwitch('disable-gpu')

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1280, height: 1200 })
  /**
   * ⚠ **计时环境的两个前提**（2026-09-16 踩过：一个假数字差点进了决策文档）：
   * ① 从未显示过的窗口（`show:false`）**合成器不出帧** → `requestAnimationFrame` 的间隔被拉到
   *    ~850ms（实测），于是所有"基于 rAF 的耗时"（如 `refreshMs`）都会虚高成 ~1.7s。
   * ② 隐藏窗口还会节流计时器。
   * 故：关掉后台节流，并**用 `showInactive()` 让窗口真的出帧**（不抢焦点）。
   * 页面侧还有一道自检：空闲 rAF 间隔（见下方 `rafGapMs`），环境不可信就直接判 FAIL ——
   * **探针的假阴性/假数字比 FAIL 更危险**，它会把真回归盖住。
   */
  win.webContents.setBackgroundThrottling(false)
  win.showInactive()
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    logs.push({ kind: 'console', level, message: String(message).slice(0, 500), line, sourceId })
  })
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logs.push({ kind: 'fail-load', message: `${code} ${desc} ${url}` })
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    logs.push({ kind: 'gone', message: JSON.stringify(details) })
  })

  // ⚠ 预热加载：Vite 在"配置变了/首次请求"时会**重新优化依赖并整页 reload**，
  // 那次 reload 会让随后的测量拿到空 DOM（实测出现过 rootChildren=0 的**假阴性** ——
  // 探针假阴性比 FAIL 更危险，它会把真回归盖住）。故先空跑一次，再正式载入测量。
  try {
    await win.loadURL(URL)
    await new Promise((r) => setTimeout(r, 1200))
    await win.loadURL(URL)
  } catch (e) {
    logs.push({ kind: 'loadURL-throw', message: String(e) })
  }
  await new Promise((r) => setTimeout(r, 3000))

  let stats = null
  try {
    // ⚠ 先把笔记流滚进视野再量：窗口化（正确地）不渲染视口外的条目，
    // 而样张里这一节在首屏之下 —— 不滚过去就量到 0 张卡（曾因此假通过一次断言）。
    await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('.note-flow')
      if (el) el.scrollIntoView({ block: 'center' })
      return true
    })()`)
    await new Promise((r) => setTimeout(r, 600))
    stats = await win.webContents.executeJavaScript(`(() => {
      const root = document.getElementById('root')
      const body = document.body
      return {
        title: document.title,
        rootChildren: root ? root.children.length : -1,
        panels: document.querySelectorAll('section').length,
        textLen: (body.innerText || '').length,
        bodyBg: getComputedStyle(body).backgroundColor,
        tocEmbeds: document.querySelectorAll('.rail-hang .toc-list').length,
        tocLists: document.querySelectorAll('.toc-list').length,
        noteCards: document.querySelectorAll('.note-card').length,
        noteFlows: document.querySelectorAll('.note-flow').length,
        /* 笔记卡片的实测高度（去重、升序）—— 用来断言「条目大小随内容长度变」：
           STYLE §5.10 的核心要求，若退化成等高（或全被算成同一跨行数）这里会露出来。 */
        noteHeights: [...new Set([...document.querySelectorAll('.note-card')]
          .map((el) => Math.round(el.getBoundingClientRect().height)))].sort((a, b) => a - b),
        fontOk: document.fonts.check('700 16px "GenRyuMin TW"')
      }
    })()`)
  } catch (e) {
    logs.push({ kind: 'eval-throw', message: String(e) })
  }

  /**
   * ————— 挂载线 + 右欄卡片页几何机检（批1.13 重定义；原"镜像"口径随右段换形退役）—————
   *
   * 为什么必须机检：这些都是**几何**要求，肉眼在样张里"看着差不多"根本不可靠
   * （项目已有教训：`show:false` 的窗口量出的 1.6s 假数字）。故量真实矩形：
   * ① **左垂挂贴卡缘**（目录段：left = 0、宽度 = token——镜像口径的左半边仍然成立）；
   * ② **右欄卡片页 = 卡**：圆角 `--radius-panel`、1px 边、右缘**内收一道沟**（--rail-gap）、
   *    宽度 = 同一 token（批1.13 用户定"独立的卡片页"）；
   * ③ **宽度不得由纸宽派生** —— 把 `--read-width` 现场改掉，两件宽度必须**一点不变**
   *    （v1.8 曾把宽度写成纸宽的函数，用户判定"可笑之极"）；
   * ④ **纸不许被压住** —— 让位的是**纸**（`.reader-stage` 的 min() 夹取）；
   * ⑤ **目录当前条目居中** —— 位置钉在第 12 章，量那一条的中心与滚动容器中心之差。
   */
  let geometry = null
  try {
    geometry = await win.webContents.executeJavaScript(`(async () => {
      const demos = Array.prototype.slice.call(document.querySelectorAll('[data-rail-demo]'))
      const demo = demos.filter((el) => (el.dataset.railDemo || '').indexOf('基準') >= 0)[0]
      if (!demo) return { error: 'base demo not found', demoCount: demos.length }
      const toc = demo.querySelector('.toc-list')
      const card = demo.querySelector('.rail-card')
      if (!toc || !card) return { error: 'panels missing', toc: !!toc, card: !!card }
      const box = demo.getBoundingClientRect()
      const t = toc.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      const cardCs = getComputedStyle(card)
      const gap = Number.parseFloat(getComputedStyle(demo).getPropertyValue('--rail-gap')) || 16
      /* 批1.18 定稿（flex 行）：阅读区 = 槽位的左邻（flex-1），卡片页是它的兄弟卡 */
      const mainArea = card.closest('.reader-card-slot')?.previousElementSibling
      const mainRight = mainArea ? Math.round(mainArea.getBoundingClientRect().right - box.left) : -1
      // 目录当前条目：滚动容器必须真的能滚，否则"居中"是平凡成立的
      const rowsBox = demo.querySelector('.toc-list__rows')
      const rows = rowsBox ? rowsBox.querySelectorAll('.toc-row') : []
      let hit = null
      for (let i = 0; i < rows.length; i++) {
        if ((rows[i].textContent || '').indexOf('第十二章') >= 0) { hit = rows[i]; break }
      }
      const rowsRect = rowsBox ? rowsBox.getBoundingClientRect() : null
      const hitRect = hit ? hit.getBoundingClientRect() : null
      const first = {
        demoWidth: Math.round(box.width),
        /* ① 左垂挂贴卡缘（阅读区左缘 = 演示框左缘） */
        tocFlushLeft: Math.round(t.left - box.left),
        tocWidth: Math.round(t.width),
        tocMaxH: getComputedStyle(toc).maxHeight,
        /* ② 右欄卡片页 = 兄弟卡：贴演示框右缘、圆角/描边、与阅读区之间一道沟（--rail-gap） */
        cardWidth: Math.round(c.width),
        cardRightInset: Math.round(box.right - c.right),
        siblingGap: mainRight >= 0 ? Math.round(c.left - box.left - mainRight) : -1,
        railGap: Math.round(gap),
        cardRadius: cardCs.borderRadius,
        cardBorder: cardCs.borderTopWidth,
        /* ④ **工具不遮可见正文**（R1 新语义：目录收缩到留白内——toc 右缘 ≤ 纸左缘；
           旧判据"纸让位后的净空"已随永久让位算式退役） */
        paperLeft: null,
        tocRight: null,
        tocInsideGutter: false
      }
      const paperEl = demo.querySelector('.reader-stage')
      if (paperEl) {
        const pr = paperEl.getBoundingClientRect()
        first.paperLeft = Math.round(pr.left - box.left)
        first.tocRight = Math.round(t.right - box.left)
        first.tocInsideGutter = t.right <= pr.left + 1
      }
      /* 目录收缩量算吻合（R1 §空间优先级的机检：先收缩、再退让——
         实测宽 = min(档位, max(0, (主区宽 − 纸宽)/2 − 8))，与 styles.css .toc-list 同式独立重算） */
      const mainW = mainArea ? Math.round(mainArea.getBoundingClientRect().width) : -1
      const pageW =
        Number.parseFloat(getComputedStyle(demo).getPropertyValue('--page-w')) || 150
      const railW =
        Number.parseFloat(getComputedStyle(demo).getPropertyValue('--rail-panel-w')) || 120
      const tocExpected = Math.min(railW, Math.max(0, (mainW - pageW) / 2 - 8))
      first.tocShrinkExpected = Math.round(tocExpected)
      // 换一个纸宽再量宽度（判据 ③：**卡宽**不许是纸宽的函数；目录宽随纸收缩是 R1 的新语义，
      // 由 tocShrinkExpected 的量算吻合覆盖——旧"两件都不随纸变"断言随让位算式退役）
      demo.style.setProperty('--read-width', '520px')
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const wide = {
        cardWidth: Math.round(card.getBoundingClientRect().width)
      }
      demo.style.setProperty('--read-width', '260px')
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      return Object.assign(first, {
        widthAtOtherPaper: wide.cardWidth,
        rows: rows.length,
        scrollable: rowsBox ? rowsBox.scrollHeight - rowsBox.clientHeight : -1,
        hitFound: !!hit,
        centeredDelta: rowsRect && hitRect
          ? Math.round((hitRect.top + hitRect.height / 2) - (rowsRect.top + rowsRect.height / 2))
          : null
      })
    })()`)
  } catch (e) {
    logs.push({ kind: 'geometry-throw', message: String(e) })
  }

  /**
   * ————— 纸静止机检（批1.19 立）—————
   *
   * 批1.18 的准绳"呼出/收起，纸纹丝不动"此前只有静帧量法（cardOk/paperClearOk 量的是停稳态），
   * 过渡进行中的漂移"实机截图静帧看不出来"（TODO 批1.18 收尾原话）。根因 = 旧机制两条
   * 独立 transition（槽位 width 走主线程排版、纸补偿 transform 走合成器）靠"同 token 同曲线"
   * 在时间上对齐，线程一忙就错开。批1.19 改单驱动（--slot-w 注册属性，两处每帧同值），
   * 这里给**过渡中**的动态判据：
   * ① still：拨真实开合（window.__railDemoToggleCtl，基準演示注册），过渡全程采样纸的
   *    视口左缘（getBoundingClientRect 含 transform），与收回态基线差 ≤ 1px；
   * ② 同源：每帧实测槽位宽 ≈ 2 × 纸位移（都派生自同一个 --slot-w；旧机制下 --slot-w
   *    会瞬时跳到终值而槽位宽还在过渡，中途必然量出大幅偏差 → 此判据能抓住回归）。
   */
  let paperStill = null
  try {
    paperStill = await win.webContents.executeJavaScript(`(async () => {
      const demos = Array.prototype.slice.call(document.querySelectorAll('[data-rail-demo]'))
      const demo = demos.filter((el) => (el.dataset.railDemo || '').indexOf('基準') >= 0)[0]
      if (!demo) return { error: 'base demo not found' }
      const stage = demo.querySelector('.reader-stage')
      const slot = demo.querySelector('.reader-card-slot')
      if (!stage || !slot) return { error: 'stage/slot missing' }
      const toggle = window.__railDemoToggleCtl
      if (typeof toggle !== 'function') return { error: 'toggle hook missing' }
      const settle = (ms) => new Promise((r) => setTimeout(r, ms))
      await settle(300)
      /* 基线：收回态的纸左缘（基準演示默认开着 → 先收到位） */
      if (demo.hasAttribute('data-card-open')) {
        toggle()
        await settle(400)
      }
      const restLeft = stage.getBoundingClientRect().left
      const sample = () => {
        const w = Number.parseFloat(getComputedStyle(demo).getPropertyValue('--slot-w')) || 0
        const tf = getComputedStyle(stage).transform
        const tx = tf === 'none' ? 0 : new DOMMatrixReadOnly(tf).m41
        return { slotW: slot.getBoundingClientRect().width, tx, left: stage.getBoundingClientRect().left }
      }
      const run = async () => {
        const out = []
        const t0 = performance.now()
        while (performance.now() - t0 < 400) {
          out.push(sample())
          await new Promise((r) => requestAnimationFrame(r))
        }
        return out
      }
      toggle()
      const openSamples = await run()
      await settle(120)
      const openLeft = stage.getBoundingClientRect().left
      toggle()
      const closeSamples = await run()
      await settle(120)
      const restLeft2 = stage.getBoundingClientRect().left
      const drift = (arr) => arr.reduce((m, s) => Math.max(m, Math.abs(s.left - restLeft)), 0)
      const srcDev = (arr) => arr.reduce((m, s) => Math.max(m, Math.abs(s.slotW - 2 * s.tx)), 0)
      return {
        restLeft,
        openLeft,
        restLeft2,
        driftOpen: Math.round(drift(openSamples) * 100) / 100,
        driftClose: Math.round(drift(closeSamples) * 100) / 100,
        srcMaxDev: Math.round(Math.max(srcDev(openSamples), srcDev(closeSamples)) * 100) / 100,
        n: openSamples.length + closeSamples.length
      }
    })()`)
  } catch (e) {
    logs.push({ kind: 'paperstill-throw', message: String(e) })
  }
  const paperStillOk = Boolean(
    paperStill &&
      !paperStill.error &&
      paperStill.n >= 6 &&
      paperStill.driftOpen <= 1 &&
      paperStill.driftClose <= 1 &&
      Math.abs(paperStill.openLeft - paperStill.restLeft) <= 1 &&
      Math.abs(paperStill.restLeft2 - paperStill.restLeft) <= 1 &&
      paperStill.srcMaxDev <= 1
  )

  /**
   * ————— 聊天卡片页机检（2026-09-17 立，批1.13 随右段换形重定义）—————
   *
   * 用户定的口径（语义不变，形态随批1.13 从"右抽屉"换"卡片页"）：
   * ① "和右边的閱讀參數面板……**但是沒有通過房間進入一本書就不會有這個項**"
   *    → 房间里：聊天卡片页三格页签（參數/筆記/聊天）、聊天行与输入框都在；
   *      输入框是输入类（§5.2 例外①）→ 发丝描边；卡片与参数卡**同宽同高上限**、页签行对卡片中心居中。
   *    → 非房间：卡片页族里**不该出现「聊天」页签** —— "这一项不存在"要机器可证。
   * ② 同族：卡片外壳（.rail-card）几何同源（由 cardOk 的同款量法覆盖，这里量"聊天卡自己"）。
   */
  let chatGeometry = null
  try {
    chatGeometry = await win.webContents.executeJavaScript(`(() => {
      const demos = Array.prototype.slice.call(document.querySelectorAll('[data-rail-demo]'))
      const chatDemo = demos.filter((el) => (el.dataset.railDemo || '').indexOf('聊天') >= 0)[0]
      const paramOnlyDemo = demos.filter((el) => (el.dataset.railDemo || '').indexOf('閱讀參數卡片') >= 0)[0]
      if (!chatDemo) return { error: 'chat demo not found', demoCount: demos.length }
      const card = chatDemo.querySelector('.rail-card')
      const tabs = chatDemo.querySelectorAll('.rail-tabs__tab')
      const rows = chatDemo.querySelectorAll('.chat-row')
      const input = chatDemo.querySelector('.chat-composer__input')
      const paramCard = paramOnlyDemo ? paramOnlyDemo.querySelector('.rail-card') : null
      const labels = Array.prototype.map.call(tabs, (tb) => (tb.textContent || '').trim())
      const out = {
        chatFound: !!card,
        tabs: tabs.length,
        labels,
        rows: rows.length,
        inputFound: !!input,
        inputBorderTopPx: input ? Number.parseFloat(getComputedStyle(input).borderTopWidth) : -1,
        chatWidth: card ? Math.round(card.getBoundingClientRect().width) : -1,
        paramsWidth: paramCard ? Math.round(paramCard.getBoundingClientRect().width) : -1,
        chatMaxH: card ? getComputedStyle(card).maxHeight : null,
        paramsMaxH: paramCard ? getComputedStyle(paramCard).maxHeight : null,
        tabsRowCenterDelta: null,
        /* 非房间阅读（"閱讀參數卡片"那格）：卡片页族的页签里**不许有「聊天」** */
        noRoomChatTab: paramCard
          ? Array.prototype.some.call(
              paramOnlyDemo.querySelectorAll('.rail-tabs__tab'),
              (tb) => (tb.textContent || '').indexOf('聊天') >= 0
            )
          : null
      }
      if (card && tabs.length > 0) {
        const cr = card.getBoundingClientRect()
        const cardCenter = (cr.left + cr.right) / 2
        let sum = 0
        for (const tb of tabs) {
          const r = tb.getBoundingClientRect()
          sum += (r.left + r.right) / 2
        }
        out.tabsRowCenterDelta = Math.round(sum / tabs.length - cardCenter)
      }
      return out
    })()`)
  } catch (e) {
    logs.push({ kind: 'chat-geometry-throw', message: String(e) })
  }

  /**
   * ————— 卡片页顶部页签行对称（批1.13）—————
   * 页签行住卡片（.rail-card）顶部，等宽 flex 构造对称；量"页签行中心 = 卡片中心"（±1px）。
   * 样本 = 「筆記卡片頁」那格（參數/筆記 两格）。
   */
  let cardTabs = null
  try {
    cardTabs = await win.webContents.executeJavaScript(`(() => {
      const demos = Array.prototype.slice.call(document.querySelectorAll('[data-rail-demo]'))
      const demo = demos.filter((el) => (el.dataset.railDemo || '').indexOf('筆記卡片') >= 0)[0]
      const card = demo ? demo.querySelector('.rail-card') : null
      const tabs = card ? card.querySelectorAll('.rail-tabs__tab') : []
      if (!card || tabs.length < 2) return { error: 'card tabs missing' }
      const cr = card.getBoundingClientRect()
      const center = (cr.left + cr.right) / 2
      let sum = 0
      const labels = []
      for (const tb of tabs) {
        const r = tb.getBoundingClientRect()
        sum += (r.left + r.right) / 2
        labels.push((tb.textContent || '').trim())
      }
      return { tabs: tabs.length, labels, rowCenterDelta: Math.round(sum / tabs.length - center) }
    })()`)
  } catch (e) {
    logs.push({ kind: 'card-tabs-throw', message: String(e) })
  }

  // ③ 批注输入栏：点开再量（React 状态 → 渲染，等一拍）
  let composer = null
  try {
    await win.webContents.executeJavaScript(
      `(() => { const b = document.getElementById('demo-composer-toggle'); if (b) b.click(); return true })()`
    )
    await new Promise((r) => setTimeout(r, 400))
    composer = await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('.note-composer')
      if (!el) return { error: 'composer not mounted' }
      const cs = getComputedStyle(el)
      const ta = el.querySelector('textarea')
      // ⚠ 两个量法上的坑（第一版判据在这里**假 FAIL** 过）：
      // ① 描边宽度不能断言字面 "1px"：Windows 125% 缩放下 DPR=1.25，1 CSS px 吸附成 1 设备 px
      //    → getComputedStyle 报 **0.8px**（实测）。判据应是"有描边且是发丝级"。
      // ② 居中要跟 **documentElement.clientWidth** 比：window.innerWidth 含滚动条
      //    → 页面长到出现滚动条时，fixed 元素（按视口定位）会被判成偏了 5~8px。
      const cw = document.documentElement.clientWidth
      /* ⚠ 期望的"纸宽"要与 styles.css 的 :root 变量 --page-w **同一口径**（探针独立重算一遍，
         算式见那里的注释）。R1 新算式：**不再为两侧挂件让位**——
         min(用户纸宽, max(160, 100vw − 侧边栏 − 2×inset))，全是固定 token →
         纸宽与卡片页开合无关（目录先收缩、再退让，另有机检）。 */
      const rootCs2 = getComputedStyle(document.documentElement)
      const rw2 = Number.parseFloat(rootCs2.getPropertyValue('--read-width')) || 760
      const sb2 = Number.parseFloat(rootCs2.getPropertyValue('--sidebar-w')) || 56
      const ix2 = Number.parseFloat(rootCs2.getPropertyValue('--inset-x')) || 20
      /* ⚠ 真算式用 **100vw**（含滚动条占位）→ 期望值要用 innerWidth，不是 clientWidth
         （clientWidth 少一条滚动条宽，量出 ~8px 的假偏差） */
      const vw2 = window.innerWidth
      const paperW = Math.min(rw2, Math.max(160, vw2 - sb2 - 2 * ix2))
      const lineH = ta ? Number.parseFloat(getComputedStyle(ta).fontSize) * 1.55 : 0
      const emptyH = Math.round(el.getBoundingClientRect().height)
      // ③b **自增长**（用户 2026-09-16）：默认至少两行、内容多了自己撑起来、上限五行后转滚动。
      //    用原生 setter 写值再派发 input（React 受控组件必须这样喂）。
      let grownH = null
      let taScroll = null
      let taClient = null
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        setter.call(ta, 'a\\nb\\nc\\nd\\ne\\nf\\ng\\nh')
        ta.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (ta) {
            grownH = Math.round(el.getBoundingClientRect().height)
            taScroll = ta.scrollHeight
            taClient = ta.clientHeight
          }
          resolve({
            visibleText: (el.innerText || '').trim().length,
            placeholder: ta ? ta.placeholder : null,
            background: cs.backgroundColor,
            borderTopPx: Number.parseFloat(cs.borderTopWidth),
            centerDelta: Math.round(el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2 - cw / 2),
            /* 「填充阅读纸、两侧各留 5% 缝」= 宽 = 纸宽 × 0.9（纸宽 = min(视口, --read-width)） */
            widthDelta: Math.round(el.getBoundingClientRect().width - paperW * 0.9),
            emptyHeightPx: emptyH,
            grownHeightPx: grownH,
            lineHeightPx: Math.round(lineH * 100) / 100,
            taValueLen: ta ? ta.value.length : -1,
            fieldSizing: ta ? getComputedStyle(ta).getPropertyValue('field-sizing') : 'n/a',
            taScrollH: taScroll,
            taClientH: taClient,
            dpr: window.devicePixelRatio,
            focusIsTextarea: document.activeElement === ta
          })
        }))
      })
    })()`)
    await win.webContents.executeJavaScript(
      `(() => { const b = document.getElementById('demo-composer-toggle'); if (b) b.click(); return true })()`
    )
    await new Promise((r) => setTimeout(r, 200))
  } catch (e) {
    logs.push({ kind: 'composer-throw', message: String(e) })
  }


  // 判据：有面板 + 有文字 + 无 page error（level 2 里排除 Electron 的开发期 CSP 警告）
  const pageErrors = logs.filter(
    (l) =>
      (l.kind === 'console' && l.level >= 2 && !/Content-Security-Policy/.test(l.message)) ||
      l.kind !== 'console'
  )
  // 「条目大小随内容变」+「笔记流真的渲染出来了」（STYLE §5.10）：
  // ⚠ 这条曾**假通过** —— 一次 bug 让样张的笔记流渲染出 0 张卡，而旧判据写的是
  //   `noteCards < 2 || ...`（0 张时**豁免**）→ 探针没响。故改为**必须**有卡片、
  //   且实测高度至少 3 种（样张里的批注长短刻意拉开）。若将来要撤掉这一节，**得显式改探针**，
  //   不许它悄悄豁免（探针假阴性比 FAIL 更危险）。
  const notesOk =
    !stats || (stats.noteFlows > 0 && stats.noteCards >= 2 && (stats.noteHeights?.length ?? 0) >= 3)

  /**
   * 几何判据（**逐条独立**，便于失败时一眼看出是哪一条破了）：
   * ① 镜像 = 两挂件**等宽**且**各贴线的一端**（等宽 + 贴齐 ⟺ 关于线中心互为镜像）+ 高度上限同值；
   * ② 不随内容 = 把 `--read-width` 改成 520px 后，两挂件宽度**一点不变**（v1.8 的错就在这条）；
   * ③ 跟随 = 目录滚动容器**真的能滚**（否则平凡成立，必须防假通过）+「第十二章」落在容器正中（±8px）；
   * ④ 输入栏 = 零可见文字 + 无 placeholder + 非透明纯色底 + 发丝描边 + 居中 ±2px + 挂载即聚焦
   *    + **宽 = 纸宽 × 0.9**（两侧各 5% 缝）+ **矮**（单行；三轮文本约 90px，这里判 ≤56px）。
   */
  /**
   * 卡片页几何（批1.13 立，批1.14 平级化再定义；原 mirrorOk 随右段换形退役）：
   * ① cardOk = 右欄卡片页是阅读卡的**兄弟卡**（批1.18 定稿）：与左垂挂同宽（同一 token）、
   *    左垂挂贴阅读区左缘、卡贴演示框右缘、**与阅读区之间一道沟**（--rail-gap）、圆角、1px 边；
   * ② 不随内容 = 改 --read-width 后两件宽度**一点不变**（v1.8 的错就在这条）；
   * ③ 跟随 = 目录滚动容器**真的能滚**（否则平凡成立，必须防假通过）+「第十二章」落在容器正中（±8px）；
   * ④ 输入栏 = 零可见文字 + 无 placeholder + 非透明纯色底 + 发丝描边 + 居中 ±2px + 挂载即聚焦
   *    + **宽 = 纸宽 × 0.9**（两侧各 5% 缝）+ **矮**（单行；三轮文本约 90px，这里判 ≤56px）。
   */
  const cardOk = Boolean(
    geometry &&
      !geometry.error &&
      geometry.tocWidth === geometry.tocShrinkExpected &&
      Math.abs(geometry.tocFlushLeft ?? 99) <= 1 &&
      Math.abs(geometry.cardRightInset ?? 99) <= 1 &&
      Math.abs((geometry.siblingGap ?? 99) - (geometry.railGap ?? -1)) <= 1 &&
      Math.abs(Number.parseFloat(geometry.cardRadius ?? '') - 12) <= 0.6 &&
      Number.parseFloat(geometry.cardBorder ?? '0') > 0 &&
      Number.parseFloat(geometry.cardBorder ?? '0') <= 1.5
  )
  const widthIndependentOk = Boolean(
    geometry && !geometry.error && geometry.widthAtOtherPaper === geometry.cardWidth
  )
  /** 工具不遮可见正文（R1 新语义：目录收缩到左侧留白内；旧"纸让位净空"随让位算式退役） */
  const paperClearOk = Boolean(geometry && !geometry.error && geometry.tocInsideGutter === true)
  /** 卡片页顶部页签行关于卡片中心对称（原左抽屉两格页签的判据，批1.13 随页签迁入卡片改样本）。
   *  ⚠ 页签标签带计数后缀（「筆記 2」）→ 判据用**前缀**匹配，不写全等 */
  const tabsSymOk = Boolean(
    cardTabs &&
      !cardTabs.error &&
      cardTabs.tabs >= 2 &&
      Math.abs(cardTabs.rowCenterDelta ?? 99) <= 1 &&
      (cardTabs.labels ?? []).some((l) => l.indexOf('參數') === 0) &&
      (cardTabs.labels ?? []).some((l) => l.indexOf('筆記') === 0)
  )
  const followedOk = Boolean(
    geometry && !geometry.error && (geometry.scrollable ?? -1) > 40 && geometry.hitFound && Math.abs(geometry.centeredDelta ?? 999) <= 8
  )
  /**
   * 聊天卡片页（2026-09-17 用户定；批1.13 形态重定义）：三格页签（參數/筆記/聊天）、页签行对
   * 卡片中心居中、与参数卡同宽同高上限、聊天行渲染、输入框发丝描边。
   * ⚠ 参照必须是**卡片自己的中心**（同 tabsSymOk 的教训：拿演示框中心比会量出假 FAIL）。
   */
  const chatDrawerOk = Boolean(
    chatGeometry &&
      !chatGeometry.error &&
      chatGeometry.chatFound &&
      chatGeometry.tabs === 3 &&
      (chatGeometry.labels ?? []).indexOf('聊天') >= 0 &&
      chatGeometry.rows >= 1 &&
      chatGeometry.inputFound &&
      chatGeometry.inputBorderTopPx > 0 &&
      chatGeometry.inputBorderTopPx <= 1.5 &&
      chatGeometry.chatWidth === chatGeometry.paramsWidth &&
      chatGeometry.chatMaxH === chatGeometry.paramsMaxH &&
      Math.abs(chatGeometry.tabsRowCenterDelta ?? 99) <= 1
  )
  /** 「沒有通過房間進入一本書就不會有這個項」：非房间阅读的卡片页族里**不许出现「聊天」页签** */
  const noRoomTabsOk = Boolean(chatGeometry && !chatGeometry.error && chatGeometry.noRoomChatTab === false)
  /**
   * 输入栏：零文字 + 纯色底 + 发丝描边 + 居中 + 宽 = 纸宽×0.9 + **自增长**（用户 2026-09-16）：
   * 空态 ≈ **两行**高、灌 8 行后 ≈ **五行**高（封顶）且内容溢出转滚动。
   * 判据用实测行高算，不写死 px（DPR/字体差异都不会把它变成假 FAIL）。
   */
  const lineH = composer?.lineHeightPx ?? 23.25
  const composerOk = Boolean(
    composer &&
      !composer.error &&
      composer.visibleText === 0 &&
      composer.placeholder === '' &&
      composer.background !== 'rgba(0, 0, 0, 0)' &&
      composer.background !== 'transparent' &&
      composer.borderTopPx > 0 &&
      composer.borderTopPx <= 1.5 && // 发丝级（125% 缩放下实测 0.8px，见上面的量法说明）
      Math.abs(composer.centerDelta ?? 999) <= 2 &&
      Math.abs(composer.widthDelta ?? 999) <= 2 &&
      (composer.emptyHeightPx ?? 0) >= 1.7 * lineH &&
      (composer.emptyHeightPx ?? 0) <= 2.9 * lineH &&
      (composer.grownHeightPx ?? 0) >= 4.2 * lineH &&
      (composer.grownHeightPx ?? 0) <= 5.9 * lineH &&
      (composer.taScrollH ?? 0) > (composer.taClientH ?? 0) && // 到了上限就转滚动，而不是继续长高
      composer.focusIsTextarea === true
  )
  // 压力场景（可选）：`?notes-scale=N` → 读 window.__notesScale（笔记管理瀑布流的规模数字）
  let scale = null
  let rafGapMs = -1
  if (SCALE > 0) {
    try {
      await win.loadURL(`${URL}?notes-scale=${SCALE}${NO_WINDOW ? '&no-window=1' : ''}`)
      // 计时环境自检：空闲时 rAF 的平均间隔（> 60ms 说明被节流 → 所有 rAF 指标不可信）
      rafGapMs = await win.webContents.executeJavaScript(`new Promise((res) => {
        const t0 = performance.now()
        requestAnimationFrame(() => requestAnimationFrame(() => res(Math.round((performance.now() - t0) / 2))))
      })`)
      if (rafGapMs > 60) logs.push({ kind: 'timing-env', message: `rAF 间隔 ${rafGapMs}ms（被节流）—— rAF 类指标不可信` })
      const deadline = Date.now() + 120000
      while (Date.now() < deadline) {
        scale = await win.webContents.executeJavaScript('window.__notesScale || null')
        if (scale) break
        await new Promise((r) => setTimeout(r, 500))
      }
    } catch (e) {
      logs.push({ kind: 'scale-throw', message: String(e) })
    }
  }

  const verdict = {
    ok: Boolean(
      stats &&
        stats.rootChildren > 0 &&
        stats.panels > 0 &&
        stats.textLen > 500 &&
        pageErrors.length === 0 &&
        notesOk &&
        cardOk &&
        widthIndependentOk &&
        paperClearOk &&
        tabsSymOk &&
        followedOk &&
        chatDrawerOk &&
        noRoomTabsOk &&
        composerOk &&
        paperStillOk &&
        (SCALE <= 0 || (scale && rafGapMs <= 60))
    ),
    url: URL,
    notesOk,
    /** 几何判据（批1.13 重定义）：卡片页成卡 / 宽度不随纸变 / 纸不被压住 / 卡内页签对称 /
     *  当前条目居中 / 输入栏 ＋ 聊天卡片页 `chatDrawerOk` / 非房间无聊天页签 `noRoomTabsOk`
     *  （原 mirrorOk = 两挂件镜像，随右段换形退役——右段已是内收沟的独立卡片）
     *  批1.19 增 `paperStillOk` = 开合**过渡中**纸纹丝不动（单驱动 --slot-w 的动态判据） */
    cardOk,
    widthIndependentOk,
    paperClearOk,
    tabsSymOk,
    followedOk,
    chatDrawerOk,
    noRoomTabsOk,
    composerOk,
    paperStillOk,
    paperStill,
    stats,
    geometry,
    chatGeometry,
    cardTabs,
    composer,
    scale,
    /** 空闲 rAF 间隔（计时环境是否可信；> 60ms 时上面的 commit/refresh 数字都不要当真） */
    rafGapMs,
    pageErrors
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify({ verdict, logs }, null, 2))
  console.log(
    `[style-gallery smoke] ${verdict.ok ? 'OK' : 'FAIL'}` +
      ` | card=${cardOk ? 'ok' : 'FAIL'} fixedWidth=${widthIndependentOk ? 'ok' : 'FAIL'} paperClear=${paperClearOk ? 'ok' : 'FAIL'} tabsSym=${tabsSymOk ? 'ok' : 'FAIL'} followed=${followedOk ? 'ok' : 'FAIL'} chatCard=${chatDrawerOk ? 'ok' : 'FAIL'} noRoomChatTab=${noRoomTabsOk ? 'ok' : 'FAIL'} composer=${composerOk ? 'ok' : 'FAIL'} paperStill=${paperStillOk ? 'ok' : 'FAIL'}` +
      (scale ? ` | scale n=${scale.n} commit=${scale.commitMs}ms settle=${scale.settleMs}ms refresh=${scale.refreshMs}ms cards=${scale.cardCount}/${scale.n} rafGap=${rafGapMs}ms` : '') +
      ` → ${OUT}`
  )
  app.exit(verdict.ok ? 0 : 1)
})
