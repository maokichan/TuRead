import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type {
  BookContainer,
  EditionRecord,
  LibraryEntry,
  BookSource,
  LibrarySettings,
  LibraryView,
  ReadingState
} from '@core/domain/types'
import type { LibraryLevelQuery } from '@core/ports/store'
import { PERSONAL_LIBRARY_ID, pathWithin } from '@core/domain/library'
import { libraryCommands, libraryRecovery } from '../libraryCommands'
import { bizMessage } from '@core/domain/errors'
import type { FeatureProps } from '../types'
import { forgetCover } from '../coverCache'
import { chromeSearchBus } from '../chromeSearchBus'
import { useLibraryNavHistory, type TrailEntry } from './navHistory'
import { useLibraryQueues } from './queues'
import { useContainerActions } from './containerActions'
import { coverUrlPairs, useLibrarySearch } from './librarySearch'
import { BookRow } from '../../components/BookRow'
import { BookTile } from '../../components/BookTile'
import { ContainerItem } from '../../components/ContainerItem'
import { ContextMenu, type ContextMenuItem } from '../../components/ContextMenu'
import { FocusStage } from '../../components/FocusStage'
import { stageSupported } from '../../components/focusStageEngine'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { SourceManagerDialog, scanDescription } from '../../components/SourceManagerDialog'
import { BookRecoveryDialog } from '../../components/BookRecoveryDialog'
import { LibraryToolbar } from '../../components/LibraryToolbar'
import { useVirtualRange } from '../../components/useVirtualRange'

/* WebGL 能力与会话同寿命：false 时单击只选中（无详情视觉；概率极低，见 TODO「聚焦舞台」） */
const STAGE_SUPPORTED = stageSupported()

const DEFAULT_SETTINGS: LibrarySettings = { view: 'list', importRecursive: false }


type LevelItem =
  | { kind: 'container'; container: BookContainer }
  | { kind: 'folder'; name: string; path: string }
  | { kind: 'book'; book: EditionRecord }

type CtxMenuState = { x: number; y: number; items: ContextMenuItem[] }

export function LibraryFeature({
  container,
  host,
  selectedBookId,
  activeFeature
}: FeatureProps): React.JSX.Element {
  /** 书库检索词（底面全局搜索框经 chromeSearchBus 写入；防抖过滤链路不变） */
  const [libraryQuery, setLibraryQuery] = useState('')
  const [scopeId, setScopeId] = useState('all')
  const [sources, setSources] = useState<BookSource[]>([])
  const [allContainers, setAllContainers] = useState<BookContainer[]>([])
  const [dataKey, setDataKey] = useState(0)
  const [recoveryBook, setRecoveryBook] = useState<EditionRecord | null>(null)
  const [scanNotice, setScanNotice] = useState('')
  useEffect(() => libraryRecovery.subscribe(id => {
    void container.books.get(id).then(book => {
      if (book) { host.navigate('library'); setRecoveryBook(book) }
    }).catch(err => host.pushLog(bizMessage(err)))
  }), [container, host])
  const [books, setBooks] = useState<EditionRecord[]>([])
  /** 本层每本书的阅读状态（与 `books` 并列，来自 `listItemsAtLevel` 的读模型 —— 避免 N+1） */
  const [readingStates, setReadingStates] = useState<Record<string, ReadingState | null>>({})
  /** 当前库 id（收录关系是库内的，凡涉及收录/书箱的调用都要带它） */
  const [libraryId, setLibraryId] = useState('')
  const [view, setView] = useState<LibraryView>(DEFAULT_SETTINGS.view)
  const [covers, setCovers] = useState<Record<string, string>>({})
  const [detailId, setDetailId] = useState<string | null>(null)
  const [importing, setImporting] = useState<{ done: number; total: number } | null>(null)
  const [coverProgress, setCoverProgress] = useState<{ done: number; total: number } | null>(null)

  const [scanning, setScanning] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<EditionRecord | null>(null)
  const [skipDeleteNotice, setSkipDeleteNotice] = useState(false)

  const [managerOpen, setManagerOpen] = useState(false)

  // —— 层级浏览状态（导航 id 放 ref：加载器按 ref 取值，靠 navKey 触发重载，避免闭包过期）——
  const navRef = useRef<{ containerId: string | null; folder: string | null }>({
    containerId: null,
    folder: null
  })
  const [navKey, setNavKey] = useState(0)
  const [trail, setTrail] = useState<TrailEntry[]>([])
  const [libMode, setLibMode] = useState<LibraryEntry['mode']>('curated')
  const [libName, setLibName] = useState('')
  const [containers, setContainers] = useState<BookContainer[]>([])
  const [folders, setFolders] = useState<Array<{ name: string; path: string }>>([])
  /** 行内更名中的書箱（资源管理器 F2 语义：Enter/失焦提交，不用 Esc） */
  const [renamingContainerId, setRenamingContainerId] = useState<string | null>(null)
  /** 选中的書箱（资源管理器单击选中；F2/Delete 作用于它） */
  const [activeContainerId, setActiveContainerId] = useState<string | null>(null)
  const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null)
  const loadSeq = useRef(0)
  const trailRef = useRef<TrailEntry[]>([])
  const setTrailBoth = useCallback<Dispatch<SetStateAction<TrailEntry[]>>>(
    (v) => {
      setTrail((prev) => {
        const next = typeof v === 'function' ? v(prev) : v
        trailRef.current = next
        return next
      })
    },
    [setTrail]
  )

  // 导航历史与层级动作（历史栈 / 后退前进 / 鼠标侧键 / libraryNavBus；见 navHistory.ts）
  const { commitNav, enterContainer, enterFolder, goToLevel, resetHistory } = useLibraryNavHistory({
    navRef,
    setNavKey,
    setTrail: setTrailBoth,
    activeFeature
  })

  // 底面全局搜索（搜索上底板）：书库被激活时向 chromeSearchBus 注册绑定（恒驻挂载，
  // 必须跟激活态走）；value 变化即重注册（绑定闭包要拿到新词，见 chromeSearchBus 注释）。
  // Ctrl+F 的聚焦在 AppShell（全局输入框归 ChromeControls），不经过这里。
  useEffect(() => {
    if (activeFeature !== 'library') return
    chromeSearchBus.register({
      placeholder: '搜索書庫…',
      value: libraryQuery,
      onChange: setLibraryQuery
    })
    return () => chromeSearchBus.register(null)
  }, [activeFeature, libraryQuery])


  const loadLevel = useCallback(async (): Promise<void> => {
    const seq = ++loadSeq.current
    const listSources = await container.store.listSources()
    const source = listSources.find(s => s.id === scopeId)
    if (!source && !['all', 'unfiled', 'missing'].includes(scopeId)) {
      setScopeId('all'); goToLevel(-1); return
    }
    const mode: LibraryEntry['mode'] = source ? 'mapped' : 'curated'
    const root = source?.rootPath
    if (seq !== loadSeq.current) return
    setSources(listSources)
    setLibMode(mode)
    setLibraryId(PERSONAL_LIBRARY_ID)
    setLibName(source?.name ?? (scopeId === 'unfiled' ? '未分類' : scopeId === 'missing' ? '無可用文件' : '全部書'))
    setAllContainers(await container.store.listContainers(PERSONAL_LIBRARY_ID, undefined))
    const nav = navRef.current
    // 映射库：当前浏览的子目录可能已被外部移动/删除（对账/焦点对账之间文件系统是自由的）——
    // 失效则回退到**最近的仍有效祖先**（面包屑一次导航入历史栈，可前进回来）；
    // 祖先也失效则下一轮继续向上（收敛到库根），避免保留无法操作的旧面包屑。
    if (mode === 'mapped' && nav.folder && root && !pathWithin(nav.folder, root)) { goToLevel(-1); return }
    if (mode === 'mapped' && nav.folder && nav.folder !== root) {
      if (!(await container.picker.pathExists(nav.folder))) {
        if (seq !== loadSeq.current) return
        const trailNow = trailRef.current
        for (let i = trailNow.length - 1; i >= 0; i--) {
          const f = trailNow[i].folder
          if (f && (await container.picker.pathExists(f))) {
            goToLevel(i)
            return // goToLevel 已触发 navKey 重载，本轮作废
          }
        }
        goToLevel(-1) // 面包屑里没有仍有效的祖先 → 库根
        return
      }
    }
    const query: LibraryLevelQuery = source
      ? { libraryId: PERSONAL_LIBRARY_ID, sourceId: source.id, folder: nav.folder ?? root }
      : { libraryId: PERSONAL_LIBRARY_ID, containerId: nav.containerId, scope: scopeId as 'all' | 'unfiled' | 'missing' }
    const [list, subs] = await Promise.all([
      container.store.listItemsAtLevel(query),
      source ? container.picker.listSubdirectories(nav.folder ?? root ?? '')
        : scopeId === 'all' ? container.store.listContainers(PERSONAL_LIBRARY_ID, nav.containerId) : Promise.resolve([])
    ])
    if (seq !== loadSeq.current) return
    setContainers(mode === 'curated' ? (subs as BookContainer[]) : [])
    setFolders(mode === 'mapped' ? (subs as Array<{ name: string; path: string }>) : [])
    setBooks(list.map((it) => it.edition))
    setReadingStates(Object.fromEntries(list.map((it) => [it.edition.id, it.readingState])))
    const pairs = await coverUrlPairs(container.store, list)
    if (seq !== loadSeq.current) return
    setCovers(Object.fromEntries(pairs))
    setDataKey(k => k + 1)
  }, [container, goToLevel, scopeId])


  const reconcileAuto = useCallback(async (): Promise<void> => {
    for (const source of await container.store.listSources()) {
      try {
        const result = await container.scan.reconcile(source.id)
        if (result && (result.added || result.reused || result.missing || result.restored)) await loadLevel()
      } catch (err) { host.pushLog('來源對賬未完成：' + bizMessage(err)); await loadLevel() }
    }
  }, [container, host, loadLevel])

  // 触发 ①：回到书库功能域（含首次进入）→ 若当前是映射库则有节制对账
  useEffect(() => {
    if (activeFeature === 'library') { void loadLevel(); void reconcileAuto() }
  }, [activeFeature, reconcileAuto])

  // 触发 ②：窗口重新获得焦点（仅书库功能域在场时；节流在 ScanService）
  useEffect(() => {
    if (activeFeature !== 'library') return
    const onFocus = (): void => void reconcileAuto()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [activeFeature, reconcileAuto])

  // 启动 + 每次导航/切库：读设置 + 加载层级
  useEffect(() => {
    void container.store
      .getSetting<LibrarySettings>('librarySettings', DEFAULT_SETTINGS)
      .then((s) => setView(s.view === 'grid' ? 'grid' : 'list'))
    void container.store
      .getSetting<{ skip?: boolean }>('deleteNotice', {})
      .then((s) => setSkipDeleteNotice(s.skip === true))
  }, [container, navKey])
  useEffect(() => {
    void loadLevel()
  }, [loadLevel, navKey])

  // 三条后台事件接线（封面提取 / 批量导入 / 存量补封面；见 queues.ts）
  useLibraryQueues({
    container,
    host,
    loadLevel,
    setCovers,
    setBooks,
    setCoverProgress,
    setImporting
  })

  // 离开书库（进阅读器/设置/房间）时收起聚焦舞台与右键菜单（功能组件常驻挂载，状态继承）
  useEffect(() => {
    if (activeFeature !== 'library') {
      setDetailId(null)
      setCtxMenu(null)
    }
  }, [activeFeature])

  /** 切换视图并持久化（**局部更新**：主进程原子合并，不会冲掉设置界面管的 importRecursive） */
  const changeView = useCallback(
    (v: LibraryView) => {
      setView(v)
      void container.store.patchSetting('librarySettings', { view: v })
    },
    [container]
  )


  const importFiles = useCallback(async (): Promise<void> => {
    container.imports.enqueue(await container.picker.pickFiles(), libraryId)
  }, [container, host, libMode, libraryId])

  const importFolder = useCallback(async (): Promise<void> => {
    const dir = await container.picker.pickDirectory()
    if (!dir) return
    // "是否含子目录"在设置界面配置 —— 这里每次导入时现读，避免跨 Feature 的变更通知问题
    const cfg = await container.store.getSetting<LibrarySettings>(
      'librarySettings',
      DEFAULT_SETTINGS
    )
    const recursive = cfg.importRecursive === true
    const listing = await container.picker.listEbooks(dir, recursive)
    if (listing.files.length === 0) {
      host.pushLog(`该目录下没有可导入的电子书：${dir}${recursive ? '（含子目录）' : '（仅此节点）'}`)
      return
    }
    container.imports.enqueue(
      listing.files.map((f) => f.path),
      libraryId
    )
  }, [container, host, libMode, libraryId])

  const runScan = useCallback(async (): Promise<void> => {
    if (scanning) return
    const root = await container.picker.pickDirectory()
    if (!root) return
    setScanning(true)
    try {
      const summary = await container.scan.recoverDirectory(root)
      setScanNotice(scanDescription(summary) + '；未收錄無關新書')
      await loadLevel()
    } catch (err) { setScanNotice(bizMessage(err)) }
    finally { setScanning(false) }
  }, [container, scanning, loadLevel])


  const removeBook = useCallback(
    async (id: string): Promise<void> => {
      const book = books.find((b) => b.id === id)
      try {
        await container.books.remove(id, libraryId)
        forgetCover(id)
        setDetailId((cur) => (cur === id ? null : cur))
        if (selectedBookId === id) host.selectBook(null)
        await loadLevel()
        host.pushLog(`已從書庫移除：${book?.metadata.title ?? id}（源文件與筆記保留）`)
      } catch (err) {
        host.pushLog(`移除失败：${(err as Error).message}`)
      }
    },
    [books, container, host, libraryId, loadLevel, selectedBookId]
  )

  /** 删除入口：首次弹确认（说明"只删索引、不删源文件"，可勾选不再提示） */
  const requestDelete = useCallback(
    (book: EditionRecord) => {
      if (skipDeleteNotice) void removeBook(book.id)
      else setPendingDelete(book)
    },
    [removeBook, skipDeleteNotice]
  )

  const confirmDelete = useCallback(
    async (remembered: boolean): Promise<void> => {
      const target = pendingDelete
      setPendingDelete(null)
      if (!target) return
      if (remembered) {
        setSkipDeleteNotice(true)
        void container.store.patchSetting('deleteNotice', { skip: true })
      }
      await removeBook(target.id)
    },
    [container, pendingDelete, removeBook]
  )

  /** 单击 → 选中并弹详情（详情显示的书 = selectedBookId，单一真相） */
  const openDetail = useCallback(
    (id: string) => {
      host.selectBook(id)
      if (STAGE_SUPPORTED) setDetailId(id)
    },
    [host]
  )

  /** 双击 / Enter → 打开阅读（同时收起聚焦舞台，避免回到书库时还挂着上一本） */
  const openBook = useCallback((id: string): void => {
    void container.books.get(id).then(book => {
      setDetailId(null)
      if (book?.fileUnavailable) { setRecoveryBook(book); void loadLevel() }
      else if (book) host.openReader(id)
    }).catch(err => host.pushLog(bizMessage(err)))
  }, [container, host, loadLevel])

  // 書箱操作与「移動到」子菜单（资源管理器语义；见 containerActions.ts）
  const {
    createContainerHere,
    commitContainerRename,
    removeContainerById,
    moveBook,
    moveContainerHere,
    containerKeyDown,
    bookMoveChildren,
    containerMoveChildren
  } = useContainerActions({
    container,
    host,
    libraryId,
    libMode,
    containers,
    allContainers,
    books,
    trail,
    libName,
    activeContainerId,
    setActiveContainerId,
    renamingContainerId,
    setRenamingContainerId,
    commitNav,
    navRef,
    enterContainer
  })

  // 书库全库检索（底面全局搜索·书库作用域；见 librarySearch.ts）
  const { debouncedLibraryQuery, q, searching, searchResults, searchCovers, searchReadingStates } =
    useLibrarySearch({ container, host, libraryQuery, libraryId, refreshKey: dataKey })

  useEffect(() => {
    if (activeFeature !== 'library' || managerOpen || recoveryBook || !libraryId) { libraryCommands.register([]); return }
    libraryCommands.register([
      { id: 'library.import-files', label: '導入文件', run: () => { void importFiles() } },
      { id: 'library.import-folder', label: '導入文件夾', run: () => { void importFolder() } },
      { id: 'library.sources', label: '管理文件來源', run: () => setManagerOpen(true) },
      { id: 'library.create-box', label: '新建書箱', run: () => { void createContainerHere(navRef.current.containerId) } },
      ...(!scanning ? [{ id: 'library.recover', label: '掃描找回書籍文件', run: () => { void runScan() } }] : [])
    ])
    return () => libraryCommands.register([])
  }, [activeFeature, managerOpen, recoveryBook, libraryId, importFiles, importFolder, createContainerHere, scanning, runScan])


  const onContentContextMenu = useCallback(
    (e: React.MouseEvent): void => {
      const target = e.target as HTMLElement
      const containerEl = target.closest<HTMLElement>('[data-container-id]')
      if (containerEl) {
        e.preventDefault()
        const c = containers.find((x) => x.id === containerEl.dataset.containerId)
        if (!c) return
        setActiveContainerId(c.id)
        const moveChildren = containerMoveChildren(c)
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            { label: '新建子書箱', onClick: () => void createContainerHere(c.id) },
            { label: '更名', onClick: () => setRenamingContainerId(c.id) },
            ...(moveChildren.length > 0 ? [{ label: '移動到', children: moveChildren }] : []),
            { label: '移除', onClick: () => void removeContainerById(c.id) }
          ]
        })
        return
      }
      const bookEl = target.closest<HTMLElement>('[data-book-id]')
      if (bookEl) {
        e.preventDefault()
        const b = [...books, ...(searchResults ?? [])].find((x) => x.id === bookEl.dataset.bookId)
        if (!b) return
        const moveChildren = bookMoveChildren(b)
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            { label: '打開', onClick: () => openBook(b.id) },
            { label: '詳情', onClick: () => openDetail(b.id) },
            ...(moveChildren.length > 0 ? [{ label: '加入書箱', children: moveChildren }] : []),
            ...(!searching && navRef.current.containerId ? [{ label: '從此書箱移除', onClick: () => {
              void container.store.removeContainerBook(navRef.current.containerId!, b.id).then(loadLevel).catch(err => host.pushLog(bizMessage(err)))
            } }] : []),
            { label: '找回文件…', onClick: () => setRecoveryBook(b) },
            { label: '從書庫移除', onClick: () => requestDelete(b) }
          ]
        })
        return
      }
      if (libMode !== 'curated') return
      e.preventDefault()
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          { label: '新建書箱', onClick: () => void createContainerHere(navRef.current.containerId) }
        ]
      })
    },
    [
      containers,
      books,
      searchResults,
      libMode,
      trail,
      createContainerHere,
      removeContainerById,
      openBook,
      openDetail,
      requestDelete,
      moveBook,
      moveContainerHere
    ]
  )

  const visibleBooks = searching ? (searchResults ?? []) : books

  // 条目源：检索态 = 全库命中书的平面列表；常态 = 当前层（書箱/文件夹在前、书在后）
  const levelItems: LevelItem[] = searching
    ? visibleBooks.map((book) => ({ kind: 'book' as const, book }))
    : [
        ...containers.map((container) => ({ kind: 'container' as const, container })),
        ...folders.map((f) => ({ kind: 'folder' as const, name: f.name, path: f.path })),
        ...books.map((book) => ({ kind: 'book' as const, book }))
      ]

  // 详情对象从两个来源找（常态 = 当前层 books；检索态 = 全库命中 searchResults）
  // 单击详情 = 「聚焦舞台」（唯一形态；旧抽屉已退役进 trash/，见 TODO「聚焦舞台」）
  const detailBook =
    books.find((b) => b.id === detailId) ??
    (searching ? (searchResults ?? []).find((b) => b.id === detailId) ?? null : null)

  // —— 窗口化渲染：只挂载可视区 ± 缓冲条目。
  // 書箱/文件夹条目与书籍条目同几何（网格 2:3+34px 标签；列表 h-16），共用同一 stride。
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const listVirtual = useVirtualRange(scrollRef, {
    itemCount: levelItems.length,
    stride: 68,
    resetKey: `list-${view}-${levelItems.length}-${q}-${navKey}`
  })
  // 网格列数：等价于 auto-fill minmax(118px,1fr) + gap-x-4(16) 的显式口径
  const gridCols = Math.max(1, Math.floor((listVirtual.width + 16) / (118 + 16)))
  const gridColW = (listVirtual.width - (gridCols - 1) * 16) / gridCols
  const gridStride = gridColW * 1.5 + 6 + 34 + 20
  const gridVirtual = useVirtualRange(scrollRef, {
    itemCount: levelItems.length,
    stride: gridStride,
    perRow: gridCols,
    resetKey: `grid-${view}-${levelItems.length}-${q}-${navKey}`
  })
  const onContentScroll = (): void => {
    listVirtual.onScroll()
    gridVirtual.onScroll()
  }

  const itemProps = (b: EditionRecord) => ({
    book: b,
    active: b.id === selectedBookId,
    coverUrl: covers[b.id] ?? searchCovers[b.id] ?? null,
    onDetail: () => openDetail(b.id),
    onOpen: () => openBook(b.id),
    onDelete: () => {
      const box = navRef.current.containerId
      if (!searching && box) void container.store.removeContainerBook(box, b.id).then(loadLevel).catch(err => host.pushLog(bizMessage(err)))
      else requestDelete(b)
    },
    /* 聚焦舞台在场：该卡变"空缺提示槽"（原位留空 + 浅提示，点击 = 直接打开阅读） */
    vacant: detailId === b.id,
    // 页面内拖拽源（书 → 書箱 移动）：数据走 dataTransfer，路径真实 id
    draggable: true,
    onDragStartBook: (e: React.DragEvent) => {
      e.dataTransfer.setData('text/turead-book-id', b.id)
      e.dataTransfer.effectAllowed = 'copy'
    }
  })

  const containerProps = (c: BookContainer) => ({
    containerId: c.id,
    name: c.name,
    active: c.id === activeContainerId,
    renaming: c.id === renamingContainerId,
    onOpen: () => enterContainer(c),
    onSelect: () => {
      setActiveContainerId(c.id)
      setDetailId(null)
    },
    onKeyDown: containerKeyDown(c),
    onContextMenu: (e: React.MouseEvent) => {
      // 让内容区统一右键处理（菜单按 data-container-id 定位条目）
      onContentContextMenu(e)
    },
    onRenameCommit: (name: string) => void commitContainerRename(c.id, name),
    onDropBook: (bookId: string) => void moveBook(bookId, c.id),
    // 書箱也是拖拽源（资源管理器"剪切文件夹"）：拖箱入箱 / 拖到面包屑段 = 移动
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData('text/turead-container-id', c.id)
      e.dataTransfer.effectAllowed = 'move'
    },
    onDropContainer: (id: string) => void moveContainerHere(id, c.id, c.name)
  })

  const folderProps = (f: { name: string; path: string }) => ({
    name: f.name,
    onOpen: () => enterFolder(f.name, f.path)
  })

  const renderLevelItem = (it: LevelItem): React.JSX.Element => {
    switch (it.kind) {
      case 'book':
        return <BookTile key={it.book.id} {...itemProps(it.book)} />
      case 'container':
        return <ContainerItem key={`c-${it.container.id}`} view="grid" {...containerProps(it.container)} />
      case 'folder':
        return <ContainerItem key={`f-${it.path}`} view="grid" {...folderProps(it)} />
    }
  }

  const renderLevelRow = (it: LevelItem): React.JSX.Element => {
    switch (it.kind) {
      case 'book':
        return (
          <BookRow
            key={it.book.id}
            {...itemProps(it.book)}
            readingState={readingStates[it.book.id] ?? searchReadingStates[it.book.id] ?? null}
          />
        )
      case 'container':
        return <ContainerItem key={`c-${it.container.id}`} view="list" {...containerProps(it.container)} />
      case 'folder':
        return <ContainerItem key={`f-${it.path}`} view="list" {...folderProps(it)} />
    }
  }

  // 面包屑（状态栏右端"当前层级"）：根 = 库名，其后是書箱名（自建）/ 文件夹名（虚拟映射）。
  // 面包屑也是拖放目标：书/書箱拖到某段 = 移动到该层（根段 = 移出書箱，仅自建模式）
  const crumbs = [
    {
      label: libName || '書庫',
      onGo: () => goToLevel(-1),
      onDropBook: undefined,
      onDropContainer:
        libMode === 'curated' ? (id: string) => void moveContainerHere(id, null, libName || '書庫') : undefined
    },
    ...trail.map((t, i) => ({
      label: t.label,
      onGo: () => goToLevel(i),
      onDropBook:
        libMode === 'curated' && t.containerId
          ? (id: string) => void moveBook(id, t.containerId)
          : undefined,
      onDropContainer:
        libMode === 'curated' && t.containerId
          ? (id: string) => void moveContainerHere(id, t.containerId, t.label)
          : undefined
    }))
  ]
  const insideVirtual = libMode === 'curated' && trail.length > 0

  return (
    <section className="flex h-full flex-col gap-3">
      <div className="min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onContentScroll}
          onContextMenu={onContentContextMenu}
          className="h-full overflow-y-auto pr-1"
        >
          {searching && searchResults === null ? (
            // 检索结果在途（代次守卫防乱序；不闪空态）
            null
          ) : searching && visibleBooks.length === 0 ? (
            // 检索态空态优先于"書架為空"（两个空态分层）：全库没命中就是说没命中
            <p className="m-0 py-10 text-center text-[12.5px] text-[var(--muted)]">
              整座書庫沒有匹配「{debouncedLibraryQuery.trim()}」的书
            </p>
          ) : !searching && levelItems.length === 0 ? (
            <p className="m-0 py-10 text-center text-[12.5px] text-[var(--muted)]">
              {libMode === 'curated'
                ? insideVirtual
                  ? '此書箱還沒有書。右鍵空白處可新建子書箱'
                  : '書架為空：點右下角「導入」添加電子書，或右鍵空白處新建書箱'
                : '此文件夾沒有電子書'}
            </p>
          ) : view === 'grid' ? (
            <div
              className="grid gap-x-4"
              style={{
                gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
                rowGap: 20,
                paddingTop: gridVirtual.padTop,
                paddingBottom: gridVirtual.padBottom
              }}
            >
              {levelItems.slice(gridVirtual.sliceStart, gridVirtual.sliceStop).map(renderLevelItem)}
            </div>
          ) : (
            <div
              className="flex flex-col gap-1"
              style={{ paddingTop: listVirtual.padTop, paddingBottom: listVirtual.padBottom }}
            >
              {levelItems.slice(listVirtual.sliceStart, listVirtual.sliceStop).map(renderLevelRow)}
            </div>
          )}
        </div>

        {detailBook && (
          /* 单击详情 = 「聚焦舞台」（key = book.id：换书即重挂，编排一次性）。
             舞台内无操作（功能键交给右键菜单）；聚焦期原卡 = 空缺提示槽 */
          <FocusStage
            key={detailBook.id}
            book={detailBook}
            readingState={
              readingStates[detailBook.id] ?? searchReadingStates[detailBook.id] ?? null
            }
            coverUrl={covers[detailBook.id] ?? searchCovers[detailBook.id] ?? null}
            collectionLabel={crumbs.at(-1)?.label ?? null}
            onClose={() => setDetailId(null)}
            onOpen={() => openBook(detailBook.id)}
          />
        )}

        {ctxMenu && (
          <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={ctxMenu.items} onClose={() => setCtxMenu(null)} />
        )}
      </div>

      {scanNotice && <p role="status" className="m-0 text-[12.5px] text-[var(--muted)]">{scanNotice}</p>}
      <LibraryToolbar
        scopeId={scopeId}
        sources={sources}
        onScopeChange={id => { navRef.current = { containerId: null, folder: null }; setTrailBoth([]); resetHistory(); setScopeId(id); setNavKey(k => k + 1) }}
        view={view}
        onViewChange={changeView}
        onImportFiles={() => void importFiles()}
        onImportFolder={() => void importFolder()}
        importing={importing}
        onCancelImport={() => container.imports.cancel()}
        coverProgress={coverProgress}
        onOpenManager={() => setManagerOpen(true)}
        onScan={() => void runScan()}
        scanning={scanning}
        crumbs={crumbs}
      />

      {managerOpen && <SourceManagerDialog container={container} onClose={() => setManagerOpen(false)} onChanged={loadLevel} />}
      {recoveryBook && <BookRecoveryDialog book={recoveryBook} container={container} onClose={() => setRecoveryBook(null)} onChanged={loadLevel} />}

      {pendingDelete && (
        <ConfirmDialog
          title="从书库移除？"
          message={`《${pendingDelete.metadata.title || '未命名'}》會從書庫及書箱中取消收錄，源文件、筆記與閱讀進度都會保留。來源掃描不會自動重新收錄。`}
          confirmLabel="移除"
          rememberLabel="下次不再提示"
          onConfirm={(remembered) => void confirmDelete(remembered)}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </section>
  )
}
