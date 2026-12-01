/* @test-asset
{
  "id": "probe.pdf-width",
  "kind": "diagnostic",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/core",
    "client/src/shared/probes.json"
  ],
  "proves": "Collects actual PDF width and parameter-reset facts; successful collection is diagnostic completion.",
  "excludes": "Legacy scenario only: does not prove all rendering states, real user gestures, visual design or absence of unobserved transition frames.",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "probe-pdf-width",
  "review": "When the targeted interaction, legacy probe logic or reading engine changes.",
  "exit": "When the relevant requirement retires or a verified replacement covers the still-valid risks."
}
*/
/**
 * dev-only 无头探针：PDF 改纸宽行为复现（TODO「渲染与阅读器」首条，2026-09-12）。
 *
 * 背景：用户实测 PDF 在右侧面板改「纸宽」（--read-width 档位）后表现与预期不符。
 * 读码假设：kookit `PdfRender` 在渲染时用 `doc.body.clientWidth` 算出缩放（getPdfScale），
 * canvas/子 iframe 尺寸落成**固定像素**，且 kookit 全库无 resize 监听 → 改宿主宽度不触发重排/重算。
 * 本探针把现象量化成数字，**不做产品断言**（完成即 OK，"复现与否"看事实行里的 `复现=` 字段）。
 *
 * 触发：`TUREAD_DEV_PROBE=pdf-width` + `TUREAD_DEV_BOOK=<pdf 绝对路径>`（务必独立 userData）。
 * 手段：真实链路开书 → 等渲染完成 → 依次 760(默认)→920→620→760 就地改 documentElement 的
 * `--read-width`（与 ReaderFeature.applyParams 同一机制，绕开 UI 是刻意的：先隔离"参数没送达"，
 * 只看渲染层对宽度变化的响应）→ 每档测量 宿主/顶层iframe/子iframe/canvas 宽与水平溢出。
 * 归属：开发工具，不是产品代码（同 dev/selfCheck.ts 的纪律）。
 */
import type { ServiceContainer } from '@core/container'
import { extToFormat } from '@core/domain/format'
import type { FeatureHost } from '../features/types'

/** 防重入（同 selfCheck：StrictMode dev 会 mount→unmount→remount） */
let autoRan = false

export function runPdfWidthProbe(container: ServiceContainer, host: FeatureHost): void {
  if (!window.turead.development || autoRan) return
  autoRan = true

  void (async () => {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    try {
      const devBook = window.turead.devBook
      if (!devBook) throw new Error('pdf-width 探针需要 TUREAD_DEV_BOOK 指向 PDF 文件')
      const buffer = await container.picker.readFile(devBook)
      // v0.4.0：导入必须给出目标书库（收录关系是库内的）；返回的 `edition` = **内容身份**，
      // 书库归属改由 holding 表达（同一个 edition 可被多个库收录）。
      const { currentId: libraryId } = await container.store.listLibraries()
      const { edition } = await container.books.importBook(
        buffer,
        devBook.split(/[\\/]/).pop() ?? devBook,
        extToFormat(devBook),
        devBook,
        libraryId
      )
      if (edition.format !== 'PDF') throw new Error(`探针只针对 PDF，实际 ${edition.format}`)
      host.openReader(edition.id)

      // 等阅读器面板可见（功能组件非激活 display:none 时一切尺寸读成 0，同 selfCheck 的坑）
      let visible = false
      for (let i = 0; i < 24 && !visible; i++) {
        visible = Boolean(document.getElementById('page-area')?.offsetParent)
        if (!visible && i > 0 && i % 4 === 0) host.openReader(edition.id)
        await wait(250)
      }
      if (!visible) throw new Error('阅读器面板不可见')

      // 等渲染：每页子 iframe + canvas 出现（PDF 顶层 iframe 只有壳）
      const topDoc = (): Document | null =>
        document.getElementById('page-area')?.querySelector('iframe')?.contentDocument ?? null
      const subs = (): HTMLIFrameElement[] =>
        Array.from(
          topDoc()?.querySelectorAll('iframe[data-pdf-page], iframe[id^="pdf-iframe-"]') ?? []
        ) as HTMLIFrameElement[]
      const canvasCount = (): number =>
        subs().reduce(
          (n, f) => n + (f.contentDocument?.querySelectorAll('canvas').length ?? 0),
          0
        )
      const deadline = Date.now() + 30000
      while (Date.now() < deadline && !(subs().length > 0 && canvasCount() > 0)) await wait(300)
      if (canvasCount() === 0) throw new Error('PDF 渲染未出现 canvas（30s）')
      await wait(2000)

      /** 一档纸宽下的事实快照（数字为主，判断在数字后面做） */
      const measure = (): string => {
        const stage = document.getElementById('page-area')
        const top = stage?.querySelector('iframe') as HTMLIFrameElement | null
        const firstSub = subs()[0]
        const firstCanvas = firstSub?.contentDocument?.querySelector('canvas')
        const subDoc = firstSub?.contentDocument
        const attrs = firstCanvas
          ? `${firstCanvas.getAttribute('width') ?? '?'}x${firstCanvas.getAttribute('height') ?? '?'}`
          : '?'
        return (
          `宿主=${stage?.clientWidth ?? -1} 顶层iframe=${Math.round(top?.getBoundingClientRect().width ?? -1)} ` +
          `子iframe=${Math.round(firstSub?.getBoundingClientRect().width ?? -1)} ` +
          `canvas=${Math.round(firstCanvas?.getBoundingClientRect().width ?? -1)}(attr ${attrs}) ` +
          `子doc.scrollW=${subDoc?.body?.scrollWidth ?? -1}/clientW=${subDoc?.body?.clientWidth ?? -1} ` +
          `顶层doc.scrollW=${topDoc()?.body?.scrollWidth ?? -1} ` +
          `水平溢出=${stage ? stage.scrollWidth - stage.clientWidth : -1}`
        )
      }

      const snap = (): { stageW: number; canvasW: number } => {
        const stage = document.getElementById('page-area')
        const firstCanvas = subs()[0]?.contentDocument?.querySelector('canvas')
        return {
          stageW: stage?.clientWidth ?? -1,
          canvasW: Math.round(firstCanvas?.getBoundingClientRect().width ?? -1)
        }
      }

      const setWidth = async (px: number): Promise<{ stageW: number; canvasW: number }> => {
        document.documentElement.style.setProperty('--read-width', `${px}px`)
        await wait(1500)
        console.error(`[probe] 纸宽${px}: ${measure()}`)
        return snap()
      }

      const base = await setWidth(760)
      const wide = await setWidth(920)
      const narrow = await setWidth(620)
      await setWidth(760) // 还原默认档（独立 userData，仅为输出对称）

      // 纸宽判定 = **事实行**（console.error，不触发探针 OK 退出——OK 收敛到末行）
      const stageMoved =
        Math.abs(wide.stageW - base.stageW) >= 80 && Math.abs(narrow.stageW - base.stageW) >= 80
      const canvasStatic =
        Math.abs(wide.canvasW - base.canvasW) <= Math.max(4, base.canvasW * 0.02) &&
        Math.abs(narrow.canvasW - base.canvasW) <= Math.max(4, base.canvasW * 0.02)
      const narrowCropped = narrow.canvasW > narrow.stageW
      console.error(
        `[probe] 纸宽事实 复现=${stageMoved && canvasStatic ? '是' : '否'}` +
          `(宿主随档位变=${stageMoved} canvas不重排=${canvasStatic}) ` +
          `窄档裁切=${narrowCropped ? '是(canvas宽于宿主列)' : '否'} ` +
          `基准canvas=${base.canvasW} 宽档canvas=${wide.canvasW} 窄档canvas=${narrow.canvasW}`
      )

      const waitCanvas = async (timeoutMs: number): Promise<void> => {
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline) {
          const c = subs()[0]?.contentDocument?.querySelector('canvas')
          if (c && (c.getAttribute('width') ?? '0') !== '0') return
          await wait(300)
        }
      }
      const canvasAttr = (): number => {
        const c = subs()[0]?.contentDocument?.querySelector('canvas')
        return Number(c?.getAttribute('width') ?? -1)
      }

      // ————— R1 缩放相位（重开驱动，确定性）：每组测量 = patchSetting(参数) → 完整重开 →
      // applyParams 按 open 选项渲染（真实 open 管线，无链式 in-place 干扰）。
      // scroll：stage = 视口算式 × zoom（CSS calc）；single：引擎 pdfZoomFactor 乘非滚动分支。
      const reopenWith = async (mode: 'scroll' | 'single', zoom: number): Promise<{ stageW: number; attrW: number; pageOffset: number }> => {
        host.closeReader()
        await wait(1200)
        // ⚠ zoom 的所有权在 changeParams（paramsRef）——patchSetting 不更新 paramsRef，
        //   重开时 applyParams 会按旧值渲染（实测 stage 不随动）；mode 是 open 选项，读 cfg。
        window.tureadDev?.setReaderParams?.({ pdfZoom: zoom })
        await wait(400)
        await container.store.patchSetting('readerSettings', { readerMode: mode })
        host.openReader(edition.id)
        const deadline = Date.now() + 25000
        while (Date.now() < deadline && canvasAttr() <= 0) await wait(300)
        await wait(2500)
        const stage = document.getElementById('page-area')
        const outer = stage?.querySelector('iframe')?.contentDocument
        const chapter = container.render.getPosition().chapterDocIndex
        const container0 = outer?.getElementById(`pdf-container-${chapter}`) as HTMLElement | null
        return {
          stageW: stage?.clientWidth ?? -1,
          attrW: canvasAttr(),
          pageOffset: stage && container0 ? Math.max(0, stage.scrollTop - container0.offsetTop) : -1
        }
      }
      const facts: string[] = []

      // scroll：stage 随算式（×1.5 / ×0.75）
      const sBase = await reopenWith('scroll', 100)
      const sWide = await reopenWith('scroll', 150)
      const scrollStageFollows =
        sWide.stageW > sBase.stageW * 1.35 && sWide.stageW < sBase.stageW * 1.65
      facts.push(`scroll: stage=${sBase.stageW}→${sWide.stageW}（100→150%）随算式=${scrollStageFollows}`)

      // single（验收问题2 原始场景）：高度约束下宽度档无效 → 引擎 pdfZoomFactor 乘非滚动分支
      const dBase = await reopenWith('single', 100)
      const dWide = await reopenWith('single', 200)
      const singleFollows = dWide.attrW > dBase.attrW * 1.6
      facts.push(`single: canvasAttr=${dBase.attrW}→${dWide.attrW}（100→200%）随动=${singleFollows}`)

      // 页内落点（验收问题3）：制造 400px 页内位移 → 200% 缩放（观察器自动重开）→
      // 同逻辑位移应按比例放大保留（capture/restore = 适配器 close/renderTo）
      await reopenWith('scroll', 100)
      const stageEl = document.getElementById('page-area')
      const outer0 = stageEl?.querySelector('iframe')?.contentDocument
      const ch0 = container.render.getPosition().chapterDocIndex
      const c0 = outer0?.getElementById(`pdf-container-${ch0}`) as HTMLElement | null
      if (stageEl && c0) {
        const docTop0 = outer0!.documentElement.getBoundingClientRect().top
        stageEl.scrollTop = c0.getBoundingClientRect().top - docTop0 + 400
        await wait(1200)
      }
      window.tureadDev?.setReaderParams?.({ pdfZoom: 200 })
      await wait(9000)
      await waitCanvas(20000)
      await wait(2500)
      const stage2 = document.getElementById('page-area')
      const outer2 = stage2?.querySelector('iframe')?.contentDocument
      const ch2 = container.render.getPosition().chapterDocIndex
      const c2 = outer2?.getElementById(`pdf-container-${ch2}`) as HTMLElement | null
      const docTop2 = c2 && outer2 ? outer2.documentElement.getBoundingClientRect().top : 0
      const offsetAfter = stage2 && c2 ? Math.max(0, stage2.scrollTop - (c2.getBoundingClientRect().top - docTop2)) : -1
      const offsetRatio = offsetAfter / 400
      const offsetKept = offsetRatio > 0.8 && offsetRatio < 3.2 // 200% 下同逻辑位移 ≈ ×2
      facts.push(`页内位移 400px→${offsetAfter.toFixed(0)}px（×${offsetRatio.toFixed(2)}，200% 后）保持=${offsetKept}`)
      window.tureadDev?.setReaderParams?.({ pdfZoom: 100 })
      await wait(9000)

      // 参数态（验收问题1）：连续 3× +5%，落库值必须累加（旧 bug = 恒 105）
      window.tureadDev?.setReaderParams?.({ pdfZoom: 100 })
      await wait(400)
      for (let i = 0; i < 3; i++) {
        window.tureadDev?.setReaderParams?.({ pdfZoom: 100 + (i + 1) * 5 })
        await wait(300)
      }
      const saved = await container.store.getSetting<{ pdfZoom?: number }>('readerSettings', {})
      const paramsStateOk = saved.pdfZoom === 115
      facts.push(`参数态: 3×+5% 后落库=${saved.pdfZoom}（期望 115）一致=${paramsStateOk}`)
      window.tureadDev?.setReaderParams?.({ pdfZoom: 100 })

      console.log(`[TUREAD-TEST-OK] pdf-width 事实汇总：纸宽=raw覆盖被参数重置（R1 所有权语义）；${facts.join('；')}`)
    } catch (err) {
      console.error(`[TUREAD-TEST-FAIL] pdf-width 探针失败：${(err as Error).message}`)
    }
  })()
}
