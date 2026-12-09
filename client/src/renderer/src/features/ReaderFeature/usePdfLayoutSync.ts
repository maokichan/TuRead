/** PDF width changes use debounced reopen; theme snapshots consume the shared color clock without reopening. */
import { useEffect, useRef } from 'react'
import type { MutableRefObject } from 'react'
import type { ResolvedTheme } from '@core/domain/theme'
import type { ServiceContainer } from '@core/container'
import { currentTheme } from './useReaderOpening'
import { subscribeThemeFrames } from '../../components/themeTransition'
import { bridgeIframeDocuments } from '../../components/iframeBridge'
import {
  armOverlayFailsafe,
  dismissContinuityOverlay,
  mountContinuityOverlay
} from './pdfContinuityOverlay'

const REOPEN_DEBOUNCE_MS = 350
/** 宽度变化阈值：滤掉亚像素/DPR 抖动 */
const WIDTH_THRESHOLD_PX = 2

export function usePdfLayoutSync(params: {
  /** 正文列（kookit 渲染宿主）——宽度观察与置顶层的定位基准 */
  stageRef: MutableRefObject<HTMLDivElement | null>
  /** 渲染端口（页内落点捕获：几何变化前调 captureScrollAnchor） */
  container: ServiceContainer
  /** 仅 PDF 且阅读器激活时启用（文字类重排/注题均已工作，不进本钩子） */
  enabled: boolean
  /** 打开进行中（useReaderOpening 的 opening state） */
  opening: boolean
  /** 本次打开所烘焙的主题快照（useReaderOpening 在 open 时刻指认） */
  openedThemeRef: MutableRefObject<ResolvedTheme | null>
  /** 触发原地重开（= bump reopenTick） */
  requestReopen: () => void
}): void {
  const { stageRef, container, enabled, opening, openedThemeRef, requestReopen } = params
  /** 最近一次"已渲染落定"的 stage 宽度（重开完成或首次启用时种子化） */
  const lastWidthRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  const pendingRef = useRef(false)
  /** opening 的 ref 镜像：防抖到点/观察器回调里读实时值（不重挂观察器） */
  const openingRef = useRef(opening)
  openingRef.current = opening

  // 几何变化若发生在打开期间，保留 pending，等当前打开落定后补发。
  const scheduleRef = useRef<() => void>(() => {})
  scheduleRef.current = () => {
    pendingRef.current = true
    if (timerRef.current != null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (openingRef.current) return // 打开进行中：保持 pending，落定后按条件补发
      pendingRef.current = false
      requestReopen()
    }, REOPEN_DEBOUNCE_MS)
  }
  const schedule = useCallbackConst(() => scheduleRef.current())

  // —— 观察器（仅在启用时挂载）——
  useEffect(() => {
    if (!enabled) return
    const stage = stageRef.current
    const paper = stage?.parentElement
    if (!stage || !paper) return
    lastWidthRef.current = stage.clientWidth

    const requestIfWidthDrifted = (): void => {
      const w = stage.clientWidth
      if (lastWidthRef.current != null && Math.abs(w - lastWidthRef.current) <= WIDTH_THRESHOLD_PX) return
      const renderedWidth = lastWidthRef.current
      lastWidthRef.current = w
      // 页内落点捕获在几何变化后、重开前——按宽度比恢复（锚点记录了旧 stage 宽）
      container.render.captureScrollAnchor()
      {
        // 先定格（快照失败会静默不挂层——退化为无续帧的裸重开）
        if (mountContinuityOverlay(stage, paper, false, renderedWidth ?? undefined)) armOverlayFailsafe(paper)
      }
      schedule()
    }

    const ro = new ResizeObserver(() => requestIfWidthDrifted())
    ro.observe(stage)

    let themeOverlay: HTMLElement | null = null
    const offTheme = subscribeThemeFrames((frame) => {
      if (frame.phase === 'prepare') {
        if (mountContinuityOverlay(stage, paper, true)) {
          themeOverlay = paper.querySelector('.pdf-continuity-overlay')
          armOverlayFailsafe(paper)
        }
        openedThemeRef.current = currentTheme()
      }
      if (!themeOverlay || !themeOverlay.isConnected || themeOverlay.dataset.dismissing === '1') return
      themeOverlay.style.transition = 'none'
      themeOverlay.style.opacity = String(1 - frame.progress)
      if (frame.phase === 'end') { themeOverlay.remove(); themeOverlay = null }
    })

    // 置顶层存在期间用户滚动 → 立即撤层（定格帧不跟滚动；重开仍按计划进行）
    const onScroll = (): void => { if (!openingRef.current) dismissContinuityOverlay(paper) }
    stage.addEventListener('scroll', onScroll, { passive: true })
    // Programmatic position recovery during reopen is not user input. Real input cancels the frozen frame,
    // including events inside the nested PDF documents that never bubble to the host.
    const cancelFrame = (): void => dismissContinuityOverlay(paper)
    const offInput = bridgeIframeDocuments((doc) => {
      for (const event of ['wheel', 'pointerdown', 'keydown']) doc.addEventListener(event, cancelFrame, true)
      return () => {
        for (const event of ['wheel', 'pointerdown', 'keydown']) doc.removeEventListener(event, cancelFrame, true)
      }
    })

    return () => {
      ro.disconnect()
      offTheme()
      stage.removeEventListener('scroll', onScroll)
      offInput()
      if (timerRef.current != null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      pendingRef.current = false
      dismissContinuityOverlay(paper)
    }
  }, [container, enabled, stageRef, openedThemeRef, schedule])

  // —— 重开落定（opening 真→假）：撤层翻面 + 记账 + 补发检查 ——
  useEffect(() => {
    if (opening) return
    const stage = stageRef.current
    const paper = stage?.parentElement
    if (paper) dismissContinuityOverlay(paper)
    lastWidthRef.current = stage?.clientWidth ?? lastWidthRef.current
    if (pendingRef.current) {
      pendingRef.current = false
      requestReopen()
    }
  }, [opening, stageRef, openedThemeRef, requestReopen])
}

/** 常等回调（把 schedule 包成稳定引用，观察器 effect 依赖干净） */
function useCallbackConst(fn: () => void): () => void {
  const ref = useRef(fn)
  ref.current = fn
  return useRef(() => ref.current()).current
}
