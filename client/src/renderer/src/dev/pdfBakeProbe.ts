/* @test-asset
{
  "id": "probe.pdf-bake",
  "kind": "regression",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/core",
    "client/src/shared/probes.json"
  ],
  "proves": "Checks selected PDF canvas pixel baking invariants for the generated fixture.",
  "excludes": "Legacy scenario only: does not prove all rendering states, real user gestures, visual design or absence of unobserved transition frames.",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "probe-pdf-bake",
  "review": "When the targeted interaction, legacy probe logic or reading engine changes.",
  "exit": "When the relevant requirement retires or a verified replacement covers the still-valid risks."
}
*/
/**
 * PDF 烘焙探针（dev-only，不是产品代码）。
 *
 * 触发：`TUREAD_DEV_PROBE=pdf-bake` + `TUREAD_DEV_BOOK=<PDF 绝对路径>`（**独立 userData**）。
 * 样书 = `scripts/demo/sample-pdf.mjs` 产物（页 1 饱和蓝封面 / 页 2..N 白底黑字 / 末页黑底白字）。
 *
 * 断言（深色主题；探针开局强制落 dark——烘焙随 open 主题走）：
 *   ① 保留色彩档（默认）：文本页画布已烘焙——均亮度落到深纸区间（< 0.5；未烘焙白页 > 0.9）
 *   ② 切僅亮度（真实管线：patchSetting readerSettings + 关书重开）：画布无彩色
 *      （通道极差 ≤ 8/255）且深底页判向正确（黑底页烤后仍偏深）
 *   ③ 封面页（饱和蓝）在僅亮度下同样无彩色（色相剥离 = 用户口径「不保留色彩只保留亮度」）
 *
 * DOM 到达 = **三跳**（宿主 stage → 外层 iframe → 子 iframe `#pdf-iframe-<页>`），与
 * pdfContinuityOverlay / kookitRenderAdapter.bakePdfPage 同款路径（页 iframe 不是宿主 DOM
 * 后代——单跳永远够不到，真机实锤）。采样直接读子页 canvas getImageData（烘焙在 rendered
 * 钩子已完成，canvas 像素即最终值）。
 */
import type { ServiceContainer } from '@core/container'
import type { FeatureHost } from '../features/types'
import { applyDataThemeResolved } from '../components/themeTransition'

let autoRan = false

interface PageSample {
  meanLuma: number
  spread: number
}

/** 三跳到达 PDF 子页 document（宿主 stage → 外层 iframe → 子 iframe） */
function pdfPageDoc(index: number): Document | null {
  const stage = document.querySelector('.reader-stage')
  const outer = stage?.querySelector<HTMLIFrameElement>('iframe')
  const sub = outer?.contentDocument?.querySelector<HTMLIFrameElement>(`iframe[id="pdf-iframe-${index}"]`)
  return sub?.contentDocument ?? null
}

/** 画布网格采样：均亮度（0..1）与通道极差（0..255） */
function sampleCanvas(doc: Document | null): PageSample | null {
  const layer = doc?.querySelector('#koodoPDFLayer')
  const c = layer?.querySelector('canvas:not(.fabric)') as HTMLCanvasElement | null
  if (!c || c.width === 0 || c.height === 0) return null
  const ctx = c.getContext('2d')
  if (!ctx) return null
  const d = ctx.getImageData(0, 0, c.width, c.height).data
  const total = d.length / 4
  const stride = Math.max(1, Math.floor(total / 2048))
  let luma = 0
  let spread = 0
  let n = 0
  for (let p = 0; p < total; p += stride) {
    const i = p * 4
    if (d[i + 3] === 0) continue
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    luma += 0.2126 * r + 0.7152 * g + 0.0722 * b
    spread += Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b))
    n++
  }
  if (n === 0) return null
  return { meanLuma: luma / n / 255, spread: spread / n }
}

/** 等某页 canvas 出现并可采样（轮询 25s） */
async function waitSample(index: number): Promise<PageSample> {
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    const s = sampleCanvas(pdfPageDoc(index))
    if (s) return s
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`页 ${index} canvas 25s 未就绪`)
}

/**
 * 等某页满足烘焙谓词（轮询）：**烘焙在 rendered 钩子异步落地**——canvas 先被 pdfjs 画成
 * 原始色、数毫秒后才被烤，单次采样会落在「已画未烤」窗口里（首跑实锤：白页 0.981 假 FAIL）。
 * 超时返回末次采样交由调用方断言（真实失败而不是挂死）。
 */
async function waitBaked(index: number, ok: (s: PageSample) => boolean, timeoutMs = 12000): Promise<PageSample> {
  const deadline = Date.now() + timeoutMs
  let last: PageSample | null = null
  while (Date.now() < deadline) {
    last = sampleCanvas(pdfPageDoc(index))
    if (last && ok(last)) return last
    await new Promise((r) => setTimeout(r, 200))
  }
  if (!last) throw new Error(`页 ${index} canvas ${timeoutMs}ms 未就绪`)
  return last
}

export function runPdfBakeProbe(container: ServiceContainer, host: FeatureHost): void {
  const devBook = window.turead.devBook
  if (!devBook || autoRan) return
  autoRan = true

  void (async () => {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const fail = (msg: string): void => console.error(`[TUREAD-TEST-FAIL] ${msg}`)
    try {
      // 开局强制深色（烘焙随 open 主题走；此时尚未开书，落主题即生效无需重开）
      await applyDataThemeResolved('dark')

      // 队列导入（真实管线）→ 打开
      const { currentId: libraryId } = await container.store.listLibraries()
      const imported = new Promise<string>((resolve) =>
        container.imports.on('imported', (e) => resolve(e.id))
      )
      const done = new Promise<void>((resolve) => container.imports.on('done', () => resolve()))
      container.imports.enqueue([devBook], libraryId)
      const editionId = await imported
      await done
      host.openReader(editionId)
      await wait(1500)

      // ① 保留色彩档：文本页（页索引 1）画布 = 深纸（未烘焙白页亮度 > 0.9；烘焙异步落地 → 谓词轮询）
      const textPage = await waitBaked(1, (s) => s.meanLuma < 0.5)
      console.warn(`[probe] 保留色彩 文本页: 均亮度=${textPage.meanLuma.toFixed(3)} 极差=${textPage.spread.toFixed(1)}`)
      if (!(textPage.meanLuma < 0.5)) {
        fail(`保留色彩 文本页未烘焙（均亮度 ${textPage.meanLuma.toFixed(3)} ≥ 0.5，12s 未落烤）`)
        return
      }

      // 切僅亮度（真实管线：patchSetting + 关书重开——重开读新档）
      await container.store.patchSetting('readerSettings', { pdfBakeMode: 'luma' })
      host.closeReader()
      await wait(600)
      host.openReader(editionId)
      await wait(1500)

      // ② 文本页无彩色且仍偏深
      const lumaText = await waitBaked(1, (s) => s.spread <= 8)
      console.warn(`[probe] 僅亮度 文本页: 均亮度=${lumaText.meanLuma.toFixed(3)} 极差=${lumaText.spread.toFixed(1)}`)
      if (!(lumaText.spread <= 8)) {
        fail(`僅亮度 文本页仍带色相（通道极差 ${lumaText.spread.toFixed(1)} > 8，12s 未落烤）`)
        return
      }

      // ③ 封面页（饱和蓝）无彩色 + 深底末页判向（黑底烤后仍偏深）
      const total = container.render.getProgress().totalPage
      const last = Math.max(0, total - 1)
      await container.render.goToChapter(0)
      await wait(1200)
      const lumaCover = await waitBaked(0, (s) => s.spread <= 8)
      console.warn(`[probe] 僅亮度 封面页: 均亮度=${lumaCover.meanLuma.toFixed(3)} 极差=${lumaCover.spread.toFixed(1)}`)
      if (!(lumaCover.spread <= 8)) {
        fail(`僅亮度 封面页仍带色相（通道极差 ${lumaCover.spread.toFixed(1)} > 8，12s 未落烤）`)
        return
      }
      await container.render.goToChapter(last)
      await wait(1500)
      const lumaDark = await waitBaked(last, (s) => s.meanLuma < 0.6)
      console.warn(`[probe] 僅亮度 深底页: 均亮度=${lumaDark.meanLuma.toFixed(3)} 极差=${lumaDark.spread.toFixed(1)}`)
      if (!(lumaDark.meanLuma < 0.6)) {
        fail(`僅亮度 深底页判向异常（均亮度 ${lumaDark.meanLuma.toFixed(3)} ≥ 0.6）`)
        return
      }

      console.log(
        `[TUREAD-TEST-OK] 烘焙探针 保留色彩文本页=${textPage.meanLuma.toFixed(3)} 僅亮度文本页极差=${lumaText.spread.toFixed(1)} 封面极差=${lumaCover.spread.toFixed(1)} 深底页亮度=${lumaDark.meanLuma.toFixed(3)}`
      )
    } catch (err) {
      fail(`烘焙探针异常：${(err as Error).message}`)
    }
  })()
}
