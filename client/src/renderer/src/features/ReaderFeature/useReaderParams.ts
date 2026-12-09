/**
 * 阅读参数钩子（自 ReaderFeature 拆出）：参数态 + 应用到渲染层。
 * 应用分工（style.md §5.9）：**宿主几何** → CSS 变量挂在 documentElement（与主题同款做法，
 * 渲染层不感知设置来源）；**正文排版** → `applyTypography` 注入正文 iframe。
 * 改阅读参数的落库与重开编排（readerSettings 归参数面板，低频行长归设置页的 readerLayout）留在 Feature（要粘 book 格式）。
 *
 * R1/R2 几何模型（委托定）：
 * - **文字重排**：`--read-width` = 语义行长 × 正文实际字号 + 两侧内边距，`--page-w` = min(纸宽, 视口可用宽)
 *   ——**不再为两侧工具永久让位**（components-reader.md §空间优先级：目录先收缩、再退让）。
 * - **PDF 固定页**：`--read-width` = **随视口缩放的算式**（视口可用宽 × `--pdf-zoom`），
 *   `--page-w-cap` 抬到无穷（缩放可以超出视口 → 横向查看）。宽度变化（缩放或窗口 resize）
 *   由 `usePdfLayoutSync` 的观察器接住 → 连续调节合并、最终值重开、保留落点。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { MutableRefObject } from 'react'
import type { BookFormat, ReaderSettings } from '@core/domain/types'
import { readerCapabilities } from '@core/domain/readerCapability'
import { normalizePaperWidthMode, normalizePaperWidthPresets, paperWidthExpression, type PaperWidthPresets } from '@core/domain/readerWidth'
import { snapPdfWidth } from '@core/domain/pdfWidth'
import { subscribeReaderLayout } from '../readerLayout'
import type { ServiceContainer } from '@core/container'
import { DEFAULT_READER_PARAMS, type ReaderParams } from '../../components/ReaderControls'

/**
 * PDF 渲染宽算式：视口可用宽（100vw − 侧边栏 − 两侧 inset，全是固定 token）
 * × 缩放因子。stage 宽随它走 → 窗口 resize 与缩放调节都表现为**宽度变化**，
 * 由既有观察器统一接住（连续调节合并 + 续帧）。
 */
const PDF_RENDER_WIDTH_EXPR =
  'calc((100vw - var(--sidebar-w, 56px) - 2 * var(--inset-x, 20px)) * var(--pdf-zoom, 1))'

/** PDF 时 `--page-w-cap` 的"不钳制"值（缩放渲染宽可以超出视口，横向查看） */
const PAGE_W_CAP_UNLIMITED = '100000px'

export function useReaderParams(container: ServiceContainer): {
  params: ReaderParams
  paramsRef: MutableRefObject<ReaderParams>
  /** 参数面板写入 React state（changeParams 用——只改 ref 不改 state = 界面永远显示旧值） */
  setParams: Dispatch<SetStateAction<ReaderParams>>
  applyParams: (p: ReaderParams, format: BookFormat | null) => void
} {
  const [params, setParams] = useState<ReaderParams>(DEFAULT_READER_PARAMS)
  const paramsRef = useRef<ReaderParams>(DEFAULT_READER_PARAMS)
  const presetsRef = useRef<PaperWidthPresets>(normalizePaperWidthPresets(null))
  const formatRef = useRef<BookFormat | null>(null)
  const updatePaperWidth = useCallback((p: ReaderParams) => {
    const caps = readerCapabilities(formatRef.current)
    if (caps.pdfZoom) return
    const fontSize = container.render.getTextFontSize() ?? p.fontSize ?? 17
    document.documentElement.style.setProperty('--read-width', paperWidthExpression(p.paperWidth, presetsRef.current, fontSize, p.pagePadX))
  }, [container])

  /**
   * 应用参数到渲染层（按本书格式的**能力面**，见 readerCapability.ts）。
   * - **宿主几何** → CSS 变量挂在 documentElement（与主题同款做法，渲染层不感知设置来源）
   * - **正文排版** → `applyTypography` 注入正文 iframe（能力不支持时跳过——对固定页/图页
   *   注入字号不是"无效但无害"，而是编造能力，参数面板与注入通道口径一致）
   */
  const applyParams = useCallback(
    (p: ReaderParams, format: BookFormat | null) => {
      const root = document.documentElement
      formatRef.current = format
      const caps = readerCapabilities(format)
      if (caps.pdfZoom) {
        // PDF：渲染宽 = 视口算式 × 缩放；让位钳制解除（横向查看）
        root.style.setProperty('--pdf-zoom', String((p.pdfWidth === undefined ? Math.min(100, p.pdfZoom) : p.pdfZoom) / 100))
        root.style.setProperty('--read-width', PDF_RENDER_WIDTH_EXPR)
        root.style.setProperty('--page-w-cap', PAGE_W_CAP_UNLIMITED)
      } else {
        // 重排（文字/漫画）：纸宽 = 用户值；钳制回落 :root 默认（视口可用宽）
        root.style.removeProperty('--pdf-zoom')
        updatePaperWidth(p)
        root.style.removeProperty('--page-w-cap')
      }
      if (caps.pagePad) root.style.setProperty('--page-pad-x', `${p.pagePadX}px`)
      if (caps.typography) {
        void container.render.applyTypography({
          fontSize: p.fontSize ?? undefined,
          lineHeight: p.lineHeight ?? undefined,
          paragraphSpacing: p.paragraphSpacing ?? undefined
        }).then(() => {
          if (paramsRef.current === p) updatePaperWidth(p)
        })
      }
    },
    [container, updatePaperWidth]
  )

  // 启动载入阅读参数（缺省 = 不改，尊重书自带排版）
  useEffect(() => {
    let cancelled = false
    let layoutChanged = false
    const offLayout = subscribeReaderLayout((presets) => {
      layoutChanged = true
      presetsRef.current = presets
      updatePaperWidth(paramsRef.current)
    })
    const offRendered = container.render.on('rendered', () => updatePaperWidth(paramsRef.current))
    void Promise.all([
      container.store.getSetting<ReaderSettings>('readerSettings', {}),
      container.store.getSetting<{ widthPresets?: unknown }>('readerLayout', {})
    ]).then(([cfg, layout]) => {
      if (cancelled) return
      if (!layoutChanged) presetsRef.current = normalizePaperWidthPresets(layout.widthPresets)
      const loaded: ReaderParams = {
        fontSize: cfg.fontSize ?? DEFAULT_READER_PARAMS.fontSize,
        lineHeight: cfg.lineHeight ?? DEFAULT_READER_PARAMS.lineHeight,
        paragraphSpacing: cfg.paragraphSpacing ?? DEFAULT_READER_PARAMS.paragraphSpacing,
        pagePadX: cfg.pagePadX ?? DEFAULT_READER_PARAMS.pagePadX,
        paperWidth: normalizePaperWidthMode(cfg.paperWidth, cfg.readerWidth, cfg.fontSize ?? 17, cfg.pagePadX ?? 44),
        pdfZoom: cfg.pdfZoom ?? DEFAULT_READER_PARAMS.pdfZoom,
        pdfWidth: cfg.pdfWidth === undefined ? undefined : snapPdfWidth(cfg.pdfWidth),
        readerMode: cfg.readerMode ?? DEFAULT_READER_PARAMS.readerMode,
        pdfBakeMode: cfg.pdfBakeMode ?? DEFAULT_READER_PARAMS.pdfBakeMode
      }
      paramsRef.current = loaded
      setParams(loaded)
      // 此时尚无"当前书"格式信息 → 先按文字类应用；开书 effect 里会按本书格式再切一次。
      // readerMode 由 Feature 经打开流程读 readerSettings 消费（这里不重复设置）。
      applyParams(loaded, formatRef.current)
    })
    return () => { cancelled = true; offLayout(); offRendered() }
  }, [container, applyParams, updatePaperWidth])

  return { params, paramsRef, setParams, applyParams }
}
