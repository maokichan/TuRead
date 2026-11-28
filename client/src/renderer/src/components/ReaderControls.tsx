import { useRef } from 'react'
import type { PdfBakeMode } from '@core/domain/types'
import type { ReaderCapabilities } from '@core/domain/readerCapability'
import { paintVeil as paintVeilImpl } from './veil'

/**
 * 阅读参数面板内容（右欄卡片页的「參數」页；宿主与开合在 `ReaderRail`）——
 * 阅读参数分工 = style.md §5.9，视觉 = style/components-reader.md。
 *
 * 设计口径：
 * - **纯文字选项**（文字即界面）：无边框无底色，选中态靠 `--accent` 色温；每一行 = 小标签 + 若干文字按钮。
 * - **低透明度 = 遮罩按距离**（与目录同款）——文字全强度，
 *   每行盖一层桌色遮罩，不透明度按**行到鼠标的距离**调整（近 → 揭开，远 → 静息），
 *   不用静态灰字。
 * - **内容统一中间对齐**：标签与选项都居中。
 * - **容器全透明**（与目录同一语言），行间用发丝分割线。
 * - **按能力分组**（委托 R2）：面板行按 `ReaderCapabilities` 呈现——只显示该格式真正
 *   支持的控制（PDF 固定页位图没有字号/行距/段距；漫画图页没有排版三件；依据 =
 *   core/domain/readerCapability.ts 的渲染实现分组，不凭扩展名编造）。
 * - **连续数值 + 精确输入**（委托 R1）：纸宽（重排）与缩放（PDF）= 步进按钮 + 数字输入行，
 *   步长/范围见各自常量；预设只作快捷入口（PDF 的适宽/适页）。
 * - 组件是**纯 props**（值 + 回调），状态与持久化归 ReaderFeature —— 也方便样式样张直接复用。
 */
export interface ReaderParams {
  /** 正文字号 px；null = 不改（默認） */
  fontSize: number | null
  /** 行距倍数；null = 不改（默認） */
  lineHeight: number | null
  /** 段间距 px；null = 不改（默認） */
  paragraphSpacing: number | null
  /** 纸内边距 px（宿主 token --page-pad-x） */
  pagePadX: number
  /** 纸宽 px（宿主 token --read-width；重排类消费，连续调节） */
  readerWidth: number
  /** **PDF 固定页缩放**百分比（100 = 适合宽度；渲染宽 = 视口可用宽 × zoom/100） */
  pdfZoom: number
  /** 布局模式（kookit 渲染配置，**改 = 重开书生效**）。2026-09-13 用户定：从设置页移入参数栏（单一写者） */
  readerMode: ReaderModeValue
  /** **PDF 专属**烘焙模式（pdfBake.ts：保留色彩 = 各主题既定 profile；僅亮度 = 亮度映射到纸↔墨轴。改 = 重开书生效） */
  pdfBakeMode: PdfBakeMode
}

export type ReaderModeValue = 'single' | 'double' | 'scroll'

export const DEFAULT_READER_PARAMS: ReaderParams = {
  fontSize: null,
  lineHeight: null,
  paragraphSpacing: null,
  pagePadX: 44,
  readerWidth: 760,
  pdfZoom: 100,
  readerMode: 'scroll',
  pdfBakeMode: 'color'
}

/** 纸宽可调范围（委托 R1：解除固定三档上限；范围/步长 = 执行者实测定）：
 * 下限保住可读行长，上限覆盖大屏整页精读；步长 20px 让步进有手感、输入框不受限。 */
export const READER_WIDTH_MIN = 360
export const READER_WIDTH_MAX = 2400
export const READER_WIDTH_STEP = 20

/** PDF 缩放范围（%）：50% 缩小看整页梗概，400% 覆盖"现有最大档之后仍要继续放大"的验收
 * （《斯图尔特微积分》小字样书：视口 1/4 宽的页面文字要能看清）；步长 5%。 */
export const PDF_ZOOM_MIN = 50
export const PDF_ZOOM_MAX = 400
export const PDF_ZOOM_STEP = 5

interface Option<T> {
  value: T
  label: string
}

const FONT_SIZES: Option<number | null>[] = [
  { value: null, label: '默認' },
  { value: 15, label: '小' },
  { value: 17, label: '中' },
  { value: 19, label: '大' }
]

const LINE_HEIGHTS: Option<number | null>[] = [
  { value: null, label: '默認' },
  { value: 1.5, label: '緊' },
  { value: 1.75, label: '標準' },
  { value: 2, label: '寬' }
]

const PARAGRAPH_SPACING: Option<number | null>[] = [
  { value: null, label: '默認' },
  { value: 0, label: '無' },
  { value: 8, label: '標準' },
  { value: 16, label: '寬' }
]

const PAGE_PAD: Option<number>[] = [
  { value: 24, label: '窄' },
  { value: 44, label: '中' },
  { value: 72, label: '寬' }
]

const READER_MODES: Option<ReaderModeValue>[] = [
  { value: 'scroll', label: '滾動' },
  { value: 'single', label: '單頁' },
  { value: 'double', label: '雙頁' }
]

/** PDF 专属档位：保留色彩 = 各主题既定 profile（默认）；僅亮度 = 逐像素亮度映射（不保留色彩） */
const BAKE_MODES: Option<PdfBakeMode>[] = [
  { value: 'color', label: '保留色彩' },
  { value: 'luma', label: '僅亮度' }
]

/** 一行参数：小标签 + 文字选项（选中态 = accent 色温）。
 * ⚠ 必须**模块级**定义：放在组件体内则每次父级重渲染都是新组件类型，
 * 六个参数行全部卸载重建（丢 DOM 态、veil span 重建）。 */
function Row<T>({ label, options, value, onPick }: {
  label: string
  options: Option<T>[]
  value: T
  onPick: (v: T) => void
}): React.JSX.Element {
  return (
    <section className="reader-controls__field">
      <span className="reader-controls__label">{label}</span>
      <div className="reader-controls__options">
        {options.map((o, i) => (
          <button
            key={i}
            className={`text-action ${o.value === value ? 'text-action--primary' : ''}`}
            onClick={() => onPick(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
      <span className="reader-controls__veil" aria-hidden="true" />
    </section>
  )
}

/**
 * 连续数值行（委托 R1）：步进按钮 + **精确输入**（数字框）+ 单位。
 * 输入越界即钳到范围（blur/Enter 提交时）；空/乱输入 = 还原当前值。
 * ⚠ 输入框是**非受控**（defaultValue + key=value）：受控模型会在任何无关重渲染时
 * 把进行中的键入打回 prop 值；key 让外部改值（适宽/适页快捷）可靠同步进输入框。
 * 视觉同 Row 语汇（无边框文字按钮；输入框透明底、accent 光标）。
 */
function StepRow({ label, value, min, max, step, unit, onCommit }: {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit: string
  onCommit: (v: number) => void
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const clamp = (v: number): number => Math.min(max, Math.max(min, v))
  const commitInput = (): void => {
    const el = inputRef.current
    if (!el) return
    const parsed = Number.parseInt(el.value, 10)
    if (Number.isFinite(parsed)) onCommit(clamp(parsed))
    else el.value = String(value) // 乱输入 = 还原当前值
  }
  return (
    <section className="reader-controls__field">
      <span className="reader-controls__label">{label}</span>
      <div className="reader-controls__options reader-controls__stepper">
        <button
          className="text-action"
          aria-label={`減少${label}`}
          onClick={() => onCommit(clamp(value - step))}
        >
          −
        </button>
        <input
          key={value}
          ref={inputRef}
          className="reader-controls__num"
          inputMode="numeric"
          defaultValue={String(value)}
          aria-label={`${label}精確輸入`}
          onChange={(e) => {
            // 只挡非数字字符（直改 DOM，不触发重渲染——提交见 blur/Enter）
            e.target.value = e.target.value.replace(/[^0-9]/g, '')
          }}
          onBlur={commitInput}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitInput()
              inputRef.current?.blur()
            }
          }}
        />
        <span className="reader-controls__unit">{unit}</span>
        <button
          className="text-action"
          aria-label={`增加${label}`}
          onClick={() => onCommit(clamp(value + step))}
        >
          +
        </button>
      </div>
      <span className="reader-controls__veil" aria-hidden="true" />
    </section>
  )
}

interface ReaderControlsProps {
  params: ReaderParams
  onChange: (patch: Partial<ReaderParams>) => void
  /** 当前书格式的能力面（按渲染实现分组；见 core/domain/readerCapability.ts） */
  capabilities: ReaderCapabilities
  /** 「適合整頁」：由 Feature 解析首页纵横比后算出缩放值（适配器没有现成入口时给人话日志） */
  onFitPage: () => void
  /** 当前已知的"适页缩放"快照（Feature 侧缓存；null = 尚未算过 → 適應行不亮适页选中态） */
  fitPageZoom: number | null
}

export function ReaderControls({
  params,
  onChange,
  capabilities,
  onFitPage,
  fitPageZoom
}: ReaderControlsProps): React.JSX.Element {
  const boxRef = useRef<HTMLDivElement | null>(null)

  /**
   * 按鼠标位置重画行遮罩（遮罩按距离，共享实现见 veil.ts）：
   * 近 → 揭开，远 → 静息（--reader-veil-rest，缺省回落 --toc-veil-rest）。
   */
  const paint = (clientX: number | null, clientY: number | null): void => {
    paintVeilImpl(
      boxRef.current,
      {
        selector: '.reader-controls__field',
        veilVar: '--reader-veil',
        restVars: ['--reader-veil-rest', '--toc-veil-rest']
      },
      clientY
    )
  }

  return (
    <div
      className="reader-controls"
      ref={boxRef}
      onMouseMove={(e) => paint(e.clientX, e.clientY)}
      onMouseLeave={() => paint(null, null)}
    >
      <div className="reader-controls__body">
        {capabilities.pdfZoom && (
          <>
            <StepRow
              label="縮放"
              value={params.pdfZoom}
              min={PDF_ZOOM_MIN}
              max={PDF_ZOOM_MAX}
              step={PDF_ZOOM_STEP}
              unit="%"
              onCommit={(v) => onChange({ pdfZoom: v })}
            />
            <Row
              label="適應"
              options={[
                { value: 'width' as const, label: '適合寬度' },
                { value: 'page' as const, label: '適合整頁' }
              ]}
              value={
                params.pdfZoom === 100
                  ? 'width'
                  : fitPageZoom != null && Math.abs(params.pdfZoom - fitPageZoom) < 0.5
                    ? 'page'
                    : 'custom'
              }
              onPick={(v) => {
                if (v === 'width') onChange({ pdfZoom: 100 })
                else if (v === 'page') onFitPage()
                // custom 无独立语义：用户用步进/输入改出非快捷值即自动呈现
              }}
            />
          </>
        )}
        {capabilities.paperWidth && (
          <StepRow
            label="紙寬"
            value={params.readerWidth}
            min={READER_WIDTH_MIN}
            max={READER_WIDTH_MAX}
            step={READER_WIDTH_STEP}
            unit="px"
            onCommit={(v) => onChange({ readerWidth: v })}
          />
        )}
        {capabilities.typography && (
          <>
            <Row
              label="字號"
              options={FONT_SIZES}
              value={params.fontSize}
              onPick={(v) => onChange({ fontSize: v })}
            />
            <Row
              label="行距"
              options={LINE_HEIGHTS}
              value={params.lineHeight}
              onPick={(v) => onChange({ lineHeight: v })}
            />
            <Row
              label="段距"
              options={PARAGRAPH_SPACING}
              value={params.paragraphSpacing}
              onPick={(v) => onChange({ paragraphSpacing: v })}
            />
          </>
        )}
        {capabilities.pagePad && (
          <Row
            label="內邊距"
            options={PAGE_PAD}
            value={params.pagePadX}
            onPick={(v) => onChange({ pagePadX: v })}
          />
        )}
        {capabilities.layout && (
          <Row
            label="佈局"
            options={READER_MODES}
            value={params.readerMode}
            onPick={(v) => onChange({ readerMode: v })}
          />
        )}
        {capabilities.bake && (
          <Row
            label="烘焙"
            options={BAKE_MODES}
            value={params.pdfBakeMode}
            onPick={(v) => onChange({ pdfBakeMode: v })}
          />
        )}
      </div>
    </div>
  )
}
