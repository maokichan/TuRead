import { useEffect, useRef, useState } from 'react'
import type { LibraryView, BookSource } from '@core/domain/types'
import { useViewSwitchFlash } from './viewSwitchFlash'

interface LibraryToolbarProps {
  scopeId?: string
  sources?: BookSource[]
  onScopeChange?: (id: string) => void
  view: LibraryView
  onViewChange: (v: LibraryView) => void
  onImportFiles: () => void
  onImportFolder: () => void
  /** 批量导入进度（null = 空闲）；可取消 */
  importing: { done: number; total: number } | null
  onCancelImport: () => void
  /** 后台封面提取进度（null = 空闲） */
  coverProgress: { done: number; total: number } | null

  onOpenManager: () => void

  onScan?: () => void
  /** 扫描进行中（按钮禁用 + 进度文案） */
  scanning?: boolean
  /** 当前层级面包屑（书架右下角，相对各模式根；
   *  末段 = 当前层不可点，其余可点回跳；把书/書箱拖到面包屑段 = 移动到该层
   *  （containerId=null 的根段 = 移出書箱回根层）） */
  crumbs: Array<{
    label: string
    onGo: () => void
    onDropBook?: (bookId: string) => void
    onDropContainer?: (containerId: string) => void
  }>
}

/** 视图名（繁体，配源流明体字栈）：按钮显示的是**当前**视图 */
const VIEW_LABEL: Record<LibraryView, string> = { list: '列表', grid: '網格' }

/**
 * 书库底部状态栏（纯展示）：**左** = 视图切换（单个文字按钮），**右** = 导入 + 書庫（文字按钮）。
 *
 * 视图切换是**一个**按钮：显示当前视图名，点击后在动画播放过程中切到另一种视图、
 * 文字也换成另一种（"列表" ↔ "網格"）。动画（`.view-switch-flash`）：
 * ① 判定区域变深色（旧文字被吞没）② 浅色新文字出现在深色区域上 ③ 区域与文字同时复原。
 * 因此文字在动画约 42% 处才替换（260ms），让"新文字从深色块里浮出来"。
 */
export function LibraryToolbar({
  scopeId = 'all', sources = [], onScopeChange,
  view,
  onViewChange,
  onImportFiles,
  onImportFolder,
  importing,
  onCancelImport,
  coverProgress,
  onOpenManager,
  onScan,
  scanning,
  crumbs
}: LibraryToolbarProps): React.JSX.Element {
  /** 共享动画状态机（viewSwitchFlash.ts，与 NotesToolbar 同款） */
  const { flashing, flashSeq, shown, toggle } = useViewSwitchFlash<LibraryView>(
    view,
    (v) => (v === 'list' ? 'grid' : 'list')
  )

  const toggleView = (): void => {
    onViewChange(toggle())
  }

  return (
    /* 状态栏：**所有元素统一左对齐**；分割线随内容区宽度铺开；`pt-4` 让线上移。 */
    <footer className="flex-none">
      <div className="flex flex-wrap items-center gap-x-7 gap-y-3 border-t border-[var(--border)] pt-4 pb-1 text-[12.5px]">
        {/* 闪屏中再点 = 重开一轮（key 重挂重启关键帧）—— 状态切换永远不被动画挡住 */}
        <button
          key={flashSeq}
          onClick={toggleView}
          title="切换显示模式"
          className={`view-switch ${flashing ? 'view-switch-flash' : ''}`}
        >
          {VIEW_LABEL[shown]}
        </button>
        {coverProgress && (
          <span className="text-[var(--muted)]">
            提取封面 {coverProgress.done}/{coverProgress.total}
          </span>
        )}
        {importing ? (
          <>
            <span className="text-[var(--muted)]">
              导入中 {importing.done}/{importing.total}
            </span>
            <button onClick={onCancelImport} className="text-action text-action--danger text-action--lg">
              取消
            </button>
          </>
        ) : (
          <ImportMenu
            onFiles={onImportFiles}
            onFolder={onImportFolder}
            className="text-action text-action--primary text-action--lg"
          />
        )}
        <select aria-label="書庫視圖" value={scopeId} onChange={e => onScopeChange?.(e.target.value)} className="max-w-[160px] bg-transparent text-[13px]">
          <option value="all">全部書</option><option value="unfiled">未分類</option><option value="missing">無可用文件</option>
          {sources.map(s => <option key={s.id} value={s.id}>來源 · {s.name}</option>)}
        </select>
        <button onClick={onOpenManager} className="text-action text-action--lg" title="添加、重新指定或移除文件來源">
          來源
        </button>

        {onScan && (
          <button
            onClick={onScan}
            disabled={scanning}
            className="text-action text-action--lg"
            title="在選定文件夾中找回已收錄的書，不加入其他新書"
          >
            {scanning ? '找回中…' : '掃描找回'}
          </button>
        )}
        {/* 当前层级（右下角）：根 = 库名；自建模式路径名 = 書箱名，虚拟映射 = 文件夹名。
            面包屑也是拖放目标：书/書箱拖到某段 = 移动到该层（资源管理器语义，拖入段高亮提示）。
            **根固定、子节点向右增生**：容器取固定宽度再 ml-auto 推到右侧，
            内容从左缘（固定）向右生长——路径变深时根的位置不动，不再整体左移。
            过长的截断/滚动策略暂不做。 */}
        <div className="ml-auto flex w-[420px] max-w-full flex-none items-center gap-1.5 overflow-hidden text-[12.5px] text-[var(--muted)]">
          {crumbs.map((c, i) => (
            <Crumb key={`${c.label}-${i}`} crumb={c} index={i} last={i === crumbs.length - 1} />
          ))}
        </div>
      </div>
    </footer>
  )
}

/** 面包屑段：可回跳（非末段）+ 拖放目标（书/書箱拖入 = 移动到该层；拖入时高亮提示可放）。
 *  分隔线挂在**段前且 i>0**——根段（i=0）前不许有分隔符，否则根会随路径变深被推右（违背"根固定"） */
function Crumb({
  crumb,
  index,
  last
}: {
  crumb: LibraryToolbarProps['crumbs'][number]
  index: number
  last: boolean
}): React.JSX.Element {
  const [dropHover, setDropHover] = useState(false)
  const dropProps =
    crumb.onDropBook || crumb.onDropContainer
      ? {
          onDragOver: (e: React.DragEvent): void => {
            e.preventDefault()
            e.dataTransfer.dropEffect = e.dataTransfer.types.includes('text/turead-book-id') ? 'copy' : 'move'
            setDropHover(true)
          },
          onDragLeave: (): void => setDropHover(false),
          onDrop: (e: React.DragEvent): void => {
            e.preventDefault()
            setDropHover(false)
            const bookId = e.dataTransfer.getData('text/turead-book-id')
            if (bookId) {
              crumb.onDropBook?.(bookId)
              return
            }
            const containerId = e.dataTransfer.getData('text/turead-container-id')
            if (containerId) crumb.onDropContainer?.(containerId)
          }
        }
      : {}
  // 拖入高亮 = 负片块（style/components-shell.md：负片一律直角，同侧边栏选中态先例）
  const highlight = dropHover ? ' bg-[var(--negative-bg)] px-1 text-[var(--negative-text)]' : ''
  return (
    <span className={`flex min-w-0 items-center gap-1.5${highlight}`} {...dropProps}>
      {index > 0 && <span className="opacity-50">/</span>}
      {last ? (
        <span className="max-w-[220px] truncate" title={crumb.label}>
          {crumb.label}
        </span>
      ) : (
        <button onClick={crumb.onGo} className="max-w-[160px] truncate hover:text-[var(--text)]" title={crumb.label}>
          {crumb.label}
        </button>
      )}
    </span>
  )
}

/** 导入菜单：文字按钮 + 小菜单（Windows 下文件与目录不能同框选择 → 两个入口） */
function ImportMenu({
  onFiles,
  onFolder,
  className
}: {
  onFiles: () => void
  onFolder: () => void
  className: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  return (
    <div ref={boxRef} className="relative">
      <button onClick={() => setOpen((v) => !v)} className={className}>
        導入
      </button>
      {open && (
        /* 浮层（style/components-shell.md 例外③）保留一层底色；**左缘与「導入」按钮左缘对齐**。
           菜单项本身是文字行，无边框无分隔线。 */
        <div className="absolute bottom-full left-0 z-[var(--z-chrome)] mb-2 flex w-40 flex-col items-start gap-1.5 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--panel)] p-2.5">
          <button
            onClick={() => {
              setOpen(false)
              onFiles()
            }}
            className="block w-full text-left text-[13px] text-[var(--muted)] hover:text-[var(--text)]"
          >
            导入文件…
          </button>
          <button
            onClick={() => {
              setOpen(false)
              onFolder()
            }}
            className="block w-full text-left text-[13px] text-[var(--muted)] hover:text-[var(--text)]"
          >
            导入文件夹…
          </button>
        </div>
      )}
    </div>
  )
}
