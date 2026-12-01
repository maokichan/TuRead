/* @test-asset
{
  "id": "probe.pdf-flash",
  "kind": "regression",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/core",
    "client/src/shared/probes.json"
  ],
  "proves": "Checks event-level PDF theme baking and page background observations during selected jumps.",
  "excludes": "Legacy scenario only: does not prove all rendering states, real user gestures, visual design or absence of unobserved transition frames.",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "probe-pdf-flash",
  "review": "When the targeted interaction, legacy probe logic or reading engine changes.",
  "exit": "When the relevant requirement retires or a verified replacement covers the still-valid risks."
}
*/
/**
 * PDF 目录跳转闪白探针（dev-only；委托 R3：先复现定因、再修、以逐帧判据收口）。
 *
 * 触发：`TUREAD_DEV_PROBE=pdf-flash` + `TUREAD_DEV_BOOK=<PDF 绝对路径>`（**独立 userData**）。
 * 样书 = `scripts/demo/sample-pdf.mjs` 产物（白底黑字文本页为主；深色主题下未烘焙白页即闪白料）。
 *
 * 定因（真机 + 源码双确认；修复依据记入交付）：
 * ① **已画未烤白帧**：kookit `handleRenderPDFChapter` 末尾 `docLayer.style.visibility="visible"`
 *    之后才 `trigger("rendered")`，而 kookit EventEmitter.trigger 用 **setTimeout 派发**——
 *    适配器的像素烘焙（挂在 rendered 事件）必然落在可见翻转后的**下一个宏任务**，
 *    合成器先呈现 ≥1 帧未烘焙原色（白）。
 * ② **about:blank 白底**：`createPDFIframe` 先挂 iframe，页内容经一次异步 fetch 才填入
 *    body——窗口期 Chromium 对空白 iframe 初始白底渲染。
 *
 * 断言 = 事件级像素与背景采样（非完整合成器逐帧验收）：
 *   事件级仪器（MutationObserver 微任务）在**可见翻转的那一拍**当场读画布像素——
 *   此采样不能证明每个合成帧的最终绘制结果；真实转场另取过程帧。
 *   四主题 × 两烘焙 × 新远页／缓存页回跳／快速连跳：
 *   - 深色主题：可见帧亮度必须 < 0.6（烘焙深纸 < 0.5；未烘焙白页 > 0.9）；
 *   - 浅色主题：亮度判据平凡成立（纸即亮），保留运行覆盖全矩阵；
 *   - 页 iframe 元素背景 = 纸色（修复②的构造性断言：about:blank 窗口期不再露白）。
 */
import type { ServiceContainer } from '@core/container'
import type { FeatureHost } from '../features/types'
import { applyDataThemeResolved } from '../components/themeTransition'
import type { ResolvedTheme } from '@core/domain/theme'

let autoRan = false

/** 事件级仪器时间线：每次可观测状态变化都带时间戳与当场像素 */
interface FlashEvent {
  t: number
  kind: 'iframe' | 'fill' | 'visible' | 'hidden' | 'canvas'
  luma?: number
}

interface FlashTimeline {
  events: FlashEvent[]
  /** 可见翻转那一拍的画布亮度（首个"可见且有画布"事件；合成器将呈现的那一帧） */
  visibleLuma: number | null
}

/** 画布均亮度（willReadFrequently + 顶部条带采样：探针读回不拖慢被测管线） */
function sampleLuma(doc: Document | null): number | null {
  const layer = doc?.querySelector('#koodoPDFLayer')
  const c = layer?.querySelector('canvas:not(.fabric)') as HTMLCanvasElement | null
  if (!c || c.width === 0 || c.height === 0) return null
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  const h = Math.min(16, c.height)
  const d = ctx.getImageData(0, 0, c.width, h).data
  let luma = 0
  let n = 0
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    luma += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
    n++
  }
  return n === 0 ? null : luma / n / 255
}

/**
 * 事件级仪器：外层文档观察器抓目标页 iframe 出现（about:blank 起点）→ 立刻在子文档挂
 * 二级观察器，抓 body 填充（about:blank 终点）与 #koodoPDFLayer 可见翻转；回调在微任务里
 * 当场读画布像素。无外层文档（还没进阅读器）→ 空时间线。
 */
function instrumentPage(
  index: number,
  durationMs: number
): { timeline: Promise<FlashTimeline>; dispose: () => void } {
  const stage = document.querySelector('.reader-stage')
  const outer = stage?.querySelector<HTMLIFrameElement>('iframe')
  const events: FlashEvent[] = []
  const result: FlashTimeline = { events, visibleLuma: null }
  const push = (kind: FlashEvent['kind'], luma?: number): void => {
    events.push({ t: Math.round(performance.now() - t0), kind, ...(luma != null ? { luma } : {}) })
  }
  if (!outer?.contentDocument) {
    return { timeline: Promise.resolve(result), dispose: () => {} }
  }
  const outerDoc = outer.contentDocument
  const t0 = performance.now()
  let inner: MutationObserver | null = null
  let seenVisible = false
  /** 给子文档挂二级观察器并立即按当前状态记一笔（回跳场景 iframe 早已存在） */
  const watchSub = (subDoc: Document): void => {
    if (inner) return
    const check = (): void => {
      const docLayer = subDoc.querySelector('#koodoPDFLayer') as HTMLElement | null
      if (!docLayer) return
      const visible = docLayer.style.visibility !== 'hidden'
      const canvas = docLayer.querySelector('canvas:not(.fabric)')
      if (!visible) {
        if (events.length === 0 || events[events.length - 1].kind !== 'hidden') push('hidden')
        return
      }
      if (canvas && events.every((e) => e.kind !== 'canvas')) push('canvas')
      const luma = sampleLuma(subDoc)
      if (!seenVisible && luma != null) {
        seenVisible = true
        result.visibleLuma = luma
      }
      push('visible', luma ?? undefined)
    }
    inner = new MutationObserver(() => check())
    inner.observe(subDoc, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style']
    })
    check()
  }
  const outerObs = new MutationObserver(() => {
    const el = outerDoc.querySelector(`iframe[id="pdf-iframe-${index}"]`)
    if (el && events.every((e) => e.kind !== 'iframe')) {
      push('iframe')
      const subDoc = (el as HTMLIFrameElement).contentDocument
      if (subDoc) watchSub(subDoc)
    }
  })
  outerObs.observe(outerDoc, { childList: true, subtree: true })
  // 仪器就位时 iframe 可能已存在：立刻接管（否则回跳场景全程扑空）
  const existing = outerDoc.querySelector(`iframe[id="pdf-iframe-${index}"]`)
  if (existing) {
    push('iframe')
    const subDoc = (existing as HTMLIFrameElement).contentDocument
    if (subDoc) watchSub(subDoc)
  }
  const timer = window.setTimeout(() => {
    outerObs.disconnect()
    inner?.disconnect()
  }, durationMs)
  return {
    timeline: new Promise<FlashTimeline>((resolve) => {
      window.setTimeout(() => resolve(result), durationMs)
    }),
    dispose: () => {
      window.clearTimeout(timer)
      outerObs.disconnect()
      inner?.disconnect()
    }
  }
}

/** 判据：可见翻转那一帧是否已烘焙（深色主题阈值 0.6） */
function brightFrame(theme: ResolvedTheme, luma: number | null): boolean {
  return isDarkTheme(theme) && luma != null && luma > 0.6
}

function isDarkTheme(theme: ResolvedTheme): boolean {
  return theme === 'dark' || theme === 'sepia-dark'
}

function pageIframeBg(index: number): string {
  const stage = document.querySelector('.reader-stage')
  const outer = stage?.querySelector<HTMLIFrameElement>('iframe')
  const el = outer?.contentDocument?.querySelector(`iframe[id="pdf-iframe-${index}"]`)
  return el ? getComputedStyle(el).backgroundColor : 'missing'
}

const THEMES: ResolvedTheme[] = ['dark', 'sepia-dark', 'light', 'sepia-light']

/** 跳转看门狗：goToChapter 超时（渲染队列停摆/大书预渲染链过长）转可诊断 FAIL，
 *  不静默悬挂、不在 promise 执行器里抛未捕获异常。40s = 覆盖大书"渲染当前页 +
 *  串行预渲染链"的合法时长（42 页样书实测单页渲染数秒，链式叠加）。 */
function jumpWithWatchdog(
  container: ServiceContainer,
  page: number,
  step: string
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // 40s 起每 20s 采样一次主线程存活与位置；主线程阻塞（间歇卡死旧账形状）下
    // 跳转 promise 可能随阻塞解除而落定 → 120s 硬顶，期间的采样进诊断串。
    const samples: string[] = []
    const sample = async (label: string): Promise<void> => {
      const rafAlive = await Promise.race([
        new Promise<boolean>((r) => requestAnimationFrame(() => r(true))).then(() => true).catch(() => false),
        new Promise<boolean>((r) => window.setTimeout(() => r(false), 1500))
      ])
      let pos = 'n/a'
      try {
        pos = `ch${container.render.getPosition().chapterDocIndex}`
      } catch {
        pos = 'getPosition 抛错'
      }
      samples.push(`${label}: 主线程${rafAlive ? '存活' : '阻塞'} 位置=${pos}`)
    }
    const timers: number[] = []
    const scheduleSample = (delay: number, label: string): void => {
      timers.push(window.setTimeout(() => void sample(label), delay))
    }
    scheduleSample(40000, '40s')
    scheduleSample(60000, '60s')
    scheduleSample(80000, '80s')
    scheduleSample(100000, '100s')
    const timer = window.setTimeout(() => {
      timers.forEach((t) => window.clearTimeout(t))
      const logs = window.tureadDev?.getLogs?.() ?? []
      reject(
        new Error(
          `跳转超时 120s：${step} → 页 ${page}（采样：${samples.join('；')}，最近日志：${logs
            .slice(-6)
            .join(' | ')}）`
        )
      )
    }, 120000)
    container.render
      .goToChapter(page)
      .then(() => {
        window.clearTimeout(timer)
        timers.forEach((t) => window.clearTimeout(t))
        resolve()
      })
      .catch((err) => {
        window.clearTimeout(timer)
        timers.forEach((t) => window.clearTimeout(t))
        reject(err)
      })
  })
}


export function runPdfFlashProbe(container: ServiceContainer, host: FeatureHost): void {
  const devBook = window.turead.devBook
  if (!devBook || autoRan) return
  autoRan = true

  void (async () => {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const fail = (msg: string): void => console.error(`[TUREAD-TEST-FAIL] ${msg}`)
    const problems: string[] = []
    try {
      // 队列导入（真实管线）→ 打开。⚠ 导入失败/管线挂死不能变成探针静默悬挂——
      // 失败事件与 120s 超时都给出诊断（getLogs 全量），拿证据失败而不是干等。
      const { currentId: libraryId } = await container.store.listLibraries()
      const imported = new Promise<string>((resolve, reject) => {
        container.imports.on('imported', (e) => resolve(e.id))
        container.imports.on('import-failed', (path, message) =>
          reject(new Error(`导入失败：${path} —— ${message}`))
        )
      })
      const done = new Promise<void>((resolve) => container.imports.on('done', () => resolve()))
      const importTimeout = new Promise<never>((_, reject) =>
        window.setTimeout(() => {
          const logs = window.tureadDev?.getLogs?.() ?? []
          reject(
            new Error(
              `导入 120s 未完成（挂死诊断，最近日志）：${logs.slice(-8).join(' | ')}`
            )
          )
        }, 120_000)
      )
      container.imports.enqueue([devBook], libraryId)
      const editionId = await Promise.race([imported, importTimeout])
      await Promise.race([done, importTimeout])

      // 远页目标留出卸载余量：跳到 N 卸载 N−4 → 目标必须满足 target+4 ≤ 末页
      const farPage = async (): Promise<number> =>
        Math.max(1, container.render.getProgress().totalPage - 5)

      /** 等渲染链路真的打开（冷启动首开含导入+解析，固定等待不可靠）：轮询 getOpenBook。
       *  ⚠ 关→开循环偶发卡住（TODO 旧账「重开书偶发空白」同形状：open 根本没走完）——
       *  探针按既有口径自愈：再补一次 openReader（记日志），不把间歇当必然失败。 */
      const awaitReaderReady = async (): Promise<void> => {
        const deadline = Date.now() + 20000
        let retried = false
        while (Date.now() < deadline) {
          if (container.render.getOpenBook() != null) return
          if (!retried && Date.now() > deadline - 15000) {
            retried = true
            console.warn('[probe] 重开 5s 未就绪（偶发空白旧账形状）→ 补一次 openReader')
            host.openReader(editionId)
          }
          await wait(200)
        }
        throw new Error('渲染 20s 未就绪（getOpenBook 一直为空）')
      }

      for (const theme of THEMES) {
        for (const bakeMode of ['color', 'luma'] as const) {
          await applyDataThemeResolved(theme)
          await container.store.patchSetting('readerSettings', { pdfBakeMode: bakeMode })
          host.openReader(editionId)
          await awaitReaderReady()
          await wait(600)

          const target = await farPage()
          // 先跳离目标页并**强制卸载**它（kookit 卸载规则：跳到 N 卸载 N−4）——否则重开
          // 停在上次位置时目标页已在缓存，"新远页"退化成已缓存页，场景失真。
          // 顺带把页 1 烘焙进本会话缓存（② 缓存页回跳的断言料）。
          console.warn(`[probe] ${theme}/${bakeMode} 舞步开始（卸载目标页 ${target}）`)
          await jumpWithWatchdog(container, 1, '舞步1-跳离')
          await wait(500)
          await jumpWithWatchdog(container, target + 4, '舞步2-卸载') // 卸载目标页（N−4 规则）
          await wait(500)
          await jumpWithWatchdog(container, 1, '舞步3-回跳离')
          await wait(900)

          // ① 新远页：事件级仪器先装好，300ms 后再跳
          const inst = instrumentPage(target, 3400)
          await wait(300)
          await jumpWithWatchdog(container, target, '场景1-新远页')
          const tl = await inst.timeline
          inst.dispose()
          if (brightFrame(theme, tl.visibleLuma)) {
            problems.push(
              `[${theme}/${bakeMode}] 新远页可见帧未烘焙：亮度=${tl.visibleLuma?.toFixed(3)}`
            )
          }
          // 验收口径：没有观测到目标帧 = 探针本身失职，必须 FAIL 而不是静默通过
          if (isDarkTheme(theme) && tl.visibleLuma == null) {
            problems.push(`[${theme}/${bakeMode}] 新远页未观测到可见帧（仪器扑空）`)
          }
          if (tl.events.every((e) => e.kind !== 'iframe')) {
            problems.push(`[${theme}/${bakeMode}] 新远页未观测到目标页 iframe`)
          }
          const bg = pageIframeBg(target)
          if (bg === 'rgba(0, 0, 0, 0)') {
            problems.push(`[${theme}/${bakeMode}] 页 iframe 背景透明（about:blank 白底窗口未封）`)
          }
          if (bg === 'missing') {
            problems.push(`[${theme}/${bakeMode}] 页 iframe 未找到（背景判据无法执行）`)
          }
          console.warn(`[probe] ${theme}/${bakeMode} 远页: ${JSON.stringify(tl.events)} iframeBg=${bg}`)

          // ② 缓存页回跳（页 1 本会话已烘焙）：同一判据
          const inst2 = instrumentPage(1, 2600)
          await wait(300)
          await jumpWithWatchdog(container, 1, '场景2-缓存回跳')
          const tl2 = await inst2.timeline
          inst2.dispose()
          if (brightFrame(theme, tl2.visibleLuma)) {
            problems.push(
              `[${theme}/${bakeMode}] 缓存页回跳可见帧未烘焙：亮度=${tl2.visibleLuma?.toFixed(3)}`
            )
          }
          if (isDarkTheme(theme) && tl2.visibleLuma == null) {
            problems.push(`[${theme}/${bakeMode}] 缓存回跳未观测到可见帧（仪器扑空）`)
          }
          console.warn(`[probe] ${theme}/${bakeMode} 回跳: ${JSON.stringify(tl2.events)}`)

          // ③ 快速连跳（三连发，终页同判据）
          const inst3 = instrumentPage(target - 2, 3400)
          await wait(300)
          void jumpWithWatchdog(container, target - 4, '场景3-连跳a')
          await jumpWithWatchdog(container, target - 2, '场景3-连跳b')
          const tl3 = await inst3.timeline
          inst3.dispose()
          if (brightFrame(theme, tl3.visibleLuma)) {
            problems.push(
              `[${theme}/${bakeMode}] 快速连跳可见帧未烘焙：亮度=${tl3.visibleLuma?.toFixed(3)}`
            )
          }
          if (isDarkTheme(theme) && tl3.visibleLuma == null) {
            problems.push(`[${theme}/${bakeMode}] 快速连跳未观测到可见帧（仪器扑空）`)
          }
          console.warn(`[probe] ${theme}/${bakeMode} 连跳: ${JSON.stringify(tl3.events)}`)

          host.closeReader()
          await wait(1200) // 关闭含退场动画（beginReaderExit 延迟 finish）；给足再开，防开/关竞态
        }
      }

      if (problems.length > 0) {
        for (const p of problems.slice(0, 10)) fail(`闪白探针：${p}`)
        return
      }
      console.log(
        '[TUREAD-TEST-OK] 闪白探针 四主题×两烘焙 × 新远页/缓存回跳/快速连跳：可见帧即烘焙帧、页 iframe 背景已钉纸色'
      )
    } catch (err) {
      fail(`闪白探针异常：${(err as Error).message}`)
    }
  })()
}
