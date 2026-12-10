/**
 * IPC 注册（主进程）：把 net / store / 文件选择适配器桥接到渲染进程。
 *
 * ⚠ v0.4.0（2026-09-15「书的身份」）：`store:*` 不再"打到当前库"——**全应用一个全局 .db**，
 * 书库是**库内实体**；写在收录/内容上的操作都**显式带 libraryId**（见 `ILibraryStore`）。
 */
import { ipcMain, dialog, BrowserWindow, shell, clipboard, app } from 'electron'
import { promises as fs } from 'node:fs'
import { extname, join } from 'node:path'
import { EBOOK_EXTENSIONS, IPC } from '@shared/ipc'
import { collectEbooks, sortListing } from './fs/collectEbooks'
import type { HttpRequestOptions } from '@core/ports/net'
import type {
  BookFingerprint,
  BookLocation,
  EditionRecord,
  Holding,
  LibraryEntry,
  NetConfig,
  MessageEnvelope,
  Note,
  ReadingSession,
  ReadingState,
  WorkIdentity
} from '@core/domain/types'
import { WsNetAdapter } from './net/wsNetAdapter'
import { LibraryManager } from './store/libraryManager'
import { SqliteStore } from './store/sqliteStore'
import type { PluginManager } from './plugins'
import type { LibraryLevelQuery, NotePatch, NoteQuery } from '@core/ports/store'

const EBOOK_FILTER = [{ name: '电子书', extensions: [...EBOOK_EXTENSIONS] }]

export function registerIpc(
  net: WsNetAdapter,
  libraries: LibraryManager,
  plugins: PluginManager,
  send: (channel: string, payload: unknown) => void
): void {
  /** 全局 store（v0.4.0：只有一个；书库是库内实体） */
  const store = (): SqliteStore => libraries.store
  ipcMain.handle(IPC.storeSetSourceUnavailable, (_e, p: { id: string; unavailable: boolean }) => store().setSourceUnavailable(p.id, p.unavailable))

  ipcMain.handle(IPC.storeListSources, () => store().listSources())

  ipcMain.handle(IPC.storeSaveSource, (_e, p: { id?: string; name: string; rootPath: string }) => store().saveSource(p))

  ipcMain.handle(IPC.storeRemoveSource, (_e, id: string) => store().removeSource(id))

  ipcMain.handle(IPC.storeListBookFiles, (_e, id?: string) => store().listBookFiles(id))

  ipcMain.handle(IPC.storeSaveBookFile, (_e, file: import("@core/domain/types").BookFile) => store().saveBookFile(file))

  ipcMain.handle(IPC.storeSetBookFileMissing, (_e, p: { path: string; missing: boolean }) => store().setBookFileMissing(p.path, p.missing))

  ipcMain.handle(IPC.storeRemoveContainerBook, (_e, p: { containerId: string; editionId: string }) => store().removeContainerBook(p.containerId, p.editionId))

  ipcMain.handle(IPC.storeIsBookExcluded, (_e, id: string) => store().isBookExcluded(id))

  net.on('message', (env) => send(IPC.netMessage, env))
  net.on('connection-changed', (state) => send(IPC.netConnectionChanged, state))

  ipcMain.handle(IPC.netConnect, (_e, config: NetConfig) => net.connect(config))
  ipcMain.handle(IPC.netOpenRoom, (_e, roomId: string) => net.openRoom(roomId))
  ipcMain.handle(IPC.netCloseRoom, () => net.closeRoom())
  ipcMain.handle(IPC.netDisconnect, () => net.disconnect())
  ipcMain.handle(IPC.netSend, (_e, env: MessageEnvelope) => net.send(env))
  ipcMain.handle(IPC.netRequest, (_e, opts: HttpRequestOptions) => net.request(opts))
  ipcMain.handle(IPC.netGetMemberId, () => net.getMemberId())

  // ————— 内容身份（edition）—————
  ipcMain.handle(IPC.storeUpsertEdition, (_e, record: EditionRecord) => store().upsertEdition(record))
  ipcMain.handle(IPC.storeGetEdition, (_e, id: string) => store().getEdition(id))
  ipcMain.handle(IPC.storeFindEditionByFingerprint, (_e, fp: BookFingerprint) =>
    store().findEditionByFingerprint(fp)
  )
  ipcMain.handle(
    IPC.storeUpdateEdition,
    (_e, p: { id: string; patch: Partial<EditionRecord> }) => store().updateEdition(p.id, p.patch)
  )
  ipcMain.handle(IPC.storeRemoveEdition, (_e, id: string) => store().removeEdition(id))

  // ————— 收录（holding）—————
  ipcMain.handle(IPC.storeAddHolding, (_e, h: Holding) => store().addHolding(h))
  ipcMain.handle(IPC.storeRemoveHolding, (_e, p: { libraryId: string; editionId: string }) =>
    store().removeHolding(p.libraryId, p.editionId)
  )
  ipcMain.handle(IPC.storeGetHolding, (_e, p: { libraryId: string; editionId: string }) =>
    store().getHolding(p.libraryId, p.editionId)
  )
  ipcMain.handle(IPC.storeListHoldings, (_e, libraryId: string) => store().listHoldings(libraryId))
  ipcMain.handle(IPC.storeListHoldingsOfEdition, (_e, editionId: string) =>
    store().listHoldingsOfEdition(editionId)
  )
  ipcMain.handle(
    IPC.storeSetHoldingMissing,
    (_e, p: { libraryId: string; editionId: string; missing: boolean }) =>
      store().setHoldingMissing(p.libraryId, p.editionId, p.missing)
  )
  ipcMain.handle(
    IPC.storeSetHoldingScanStat,
    (_e, p: { libraryId: string; editionId: string; size: number; mtimeMs: number }) =>
      store().setHoldingScanStat(p.libraryId, p.editionId, { size: p.size, mtimeMs: p.mtimeMs })
  )
  ipcMain.handle(IPC.storeListItemsAtLevel, (_e, q: LibraryLevelQuery) =>
    store().listItemsAtLevel(q)
  )
  ipcMain.handle(IPC.storeSearchHoldings, (_e, p: { libraryId: string; text: string }) =>
    store().searchHoldings(p.libraryId, p.text)
  )
  ipcMain.handle(IPC.storeListAllHeldEditions, () => store().listAllHeldEditions())
  ipcMain.handle(
    IPC.storeAddContainerBook,
    (_e, p: { editionId: string; libraryId: string; containerId: string | null }) =>
      store().addContainerBook(p.editionId, p.libraryId, p.containerId)
  )

  // ————— 设置（全局，D9）—————
  ipcMain.handle(
    IPC.storeGetSetting,
    (_e, p: { key: string; fallback: unknown }) => store().getSetting(p.key, p.fallback)
  )
  ipcMain.handle(IPC.storeSetSetting, (_e, p: { key: string; value: unknown }) =>
    store().setSetting(p.key, p.value)
  )
  ipcMain.handle(IPC.storePatchSetting, (_e, p: { key: string; patch: Record<string, unknown> }) =>
    store().patchSetting(p.key, p.patch)
  )
  ipcMain.handle(IPC.storeDeleteSettingsByPrefix, (_e, p: { prefix: string }) =>
    store().deleteSettingsByPrefix(String(p?.prefix ?? ''))
  )
  ipcMain.handle(IPC.storeSetCover, (_e, p: { editionId: string; bytes: ArrayBuffer; ext: string }) =>
    store().setCover(p.editionId, p.bytes, p.ext)
  )
  ipcMain.handle(IPC.storeGetCover, (_e, editionId: string) => store().getCover(editionId))

  // ————— 插件（契约 = client/plugins/plugins.md）—————
  // 渲染层只发 id：入口路径按主进程自己的扫描结果解析（信任边界收在 main/plugins.ts）
  ipcMain.handle(IPC.pluginsList, () => plugins.list())
  // 安装（唯一产品获取管道，plugins.md §4）：对话框收在主进程——渲染层零参数零路径（同信任边界）；
  // 取消回 null，成功回安装后的清单项
  ipcMain.handle(IPC.pluginsInstallZip, async () => {
    const picked = await dialog.showOpenDialog({
      title: '安裝插件',
      filters: [{ name: '插件包', extensions: ['zip'] }],
      properties: ['openFile']
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    return plugins.installZip(picked.filePaths[0])
  })
  // 卸载：main 只删文件（目录围栏）；settings 数据清理由渲染层做（plugins.md §3）
  ipcMain.handle(IPC.pluginsUninstall, (_e, p: { id?: string }) => plugins.uninstall(p?.id ?? ''))
  // 插件通用能力（契约 v1.1）：https 代理 + 密钥保险库（safeStorage，落库是密文）
  ipcMain.handle(IPC.pluginsNetFetch, (_e, p: Parameters<PluginManager['netFetch']>[0]) => plugins.netFetch(p))
  // 流式联网（v1.1）：invoke 仅发起，分片经 Chunk 通道回推（netFetchStream 内部 sender.send）
  ipcMain.handle(IPC.pluginsNetFetchStream, (e, p: Parameters<PluginManager['netFetchStream']>[0]) =>
    plugins.netFetchStream(p, e.sender)
  )
  ipcMain.handle(IPC.pluginsSecretSet, (_e, p: Parameters<PluginManager['secretSet']>[0]) => plugins.secretSet(p))
  ipcMain.handle(IPC.pluginsSecretGet, (_e, p: Parameters<PluginManager['secretGet']>[0]) => plugins.secretGet(p))
  ipcMain.handle(IPC.pluginsSecretDelete, (_e, p: Parameters<PluginManager['secretDelete']>[0]) =>
    plugins.secretDelete(p)
  )

  // ————— 阅读状态 / 阅读时间 —————
  ipcMain.handle(IPC.storeGetReadingState, (_e, editionId: string) =>
    store().getReadingState(editionId)
  )
  ipcMain.handle(
    IPC.storeUpdateReadingLocation,
    (_e, p: { editionId: string; location: BookLocation; lastReadAt: number }) =>
      store().updateReadingLocation(p.editionId, p.location, p.lastReadAt)
  )
  ipcMain.handle(IPC.storeAppendReadingSession, (_e, s: Omit<ReadingSession, 'id'>) =>
    store().appendReadingSession(s)
  )
  ipcMain.handle(IPC.storeTotalReadMsByWork, (_e, work: WorkIdentity) =>
    store().totalReadMsByWork(work)
  )
  ipcMain.handle(IPC.storeReadMinutesByDay, (_e, days: number) => store().readMinutesByDay(days))
  ipcMain.handle(IPC.storeTopReadEditions, (_e, limit: number) => store().topReadEditions(limit))
  ipcMain.handle(IPC.storeGetLastReadEdition, () => store().getLastReadEdition())

  // ————— 书库（组织模式）—————
  ipcMain.handle(IPC.storeListLibraries, () => store().listLibraries())
  ipcMain.handle(
    IPC.storeCreateLibrary,
    async (_e, p: { name?: string; mode?: 'mapped' | 'curated'; rootPath?: string }) => {
      // name 契约以 port 为权威（可选）：缺名走 core 自动命名（書庫 N）——原必填校验与
      // port/core 两方冲突（library 探针曾因此必败，显式传名绕开）。2026-10-03 清理的是
      // "直接传字符串"旧调用 shim（对象形状），与本可选项无关，不回潮。
      const input: { name?: string; mode: 'mapped' | 'curated'; rootPath?: string } = {
        name: p?.name,
        mode: p?.mode ?? 'curated',
        rootPath: p?.rootPath
      }
      const entry: LibraryEntry = await store().createLibrary(input)
      send(IPC.storeLibraryChanged, entry)
      return entry
    }
  )
  ipcMain.handle(IPC.storeSwitchLibrary, async (_e, id: string) => {
    await store().switchLibrary(id)
    const entry = await store().getLibrary(id)
    send(IPC.storeLibraryChanged, entry)
    return entry
  })
  ipcMain.handle(IPC.storeRenameLibrary, async (_e, p: { id: string; name: string }) => {
    return store().renameLibrary(p.id, p.name)
  })
  ipcMain.handle(IPC.storeRemoveLibrary, async (_e, id: string) => {
    await store().removeLibrary(id)
    const { currentId } = await store().listLibraries()
    const entry = await store().getLibrary(currentId)
    send(IPC.storeLibraryChanged, entry)
    return entry
  })
  ipcMain.handle(IPC.storeGetLibrary, (_e, id: string) => store().getLibrary(id))

  // 在系统文件管理器中显示数据库文件（库管理弹窗「所在文件夾」）：
  // ⚠ 只有一个全局 .db，**不接受任意路径**（只揭示引导文件指向的那个库文件）
  ipcMain.handle(IPC.fsShowInFolder, (_e, p: { libraryId?: string }) => {
    const dbPath = store().describeDbPath()
    if (!dbPath) return false
    shell.showItemInFolder(dbPath)
    return true
  })

  // ————— 文档层 vault（笔记 v3 批N5）：汇编与笔记档案的落点 —————
  // 真实 .md 文件目录（<userData>/vault）。文件名白名单：单段、无路径分隔、不以点开头
  // （目录由 main 决定，渲染层只给文件名——不开"任意路径写"的口子，同 fs:save-book-copy）。
  const vaultDir = (): string => join(app.getPath('userData'), 'vault')
  const vaultSafeName = (raw: unknown): string => {
    if (
      typeof raw !== 'string' ||
      !/^[^\/:*?"<>|\u0000-\u001f]{1,80}\.md$/.test(raw) ||
      raw.startsWith('.')
    ) {
      throw new Error(`vault 文件名非法：${String(raw).slice(0, 40)}`)
    }
    return raw
  }
  ipcMain.handle(IPC.vaultList, async () => {
    await fs.mkdir(vaultDir(), { recursive: true })
    return (await fs.readdir(vaultDir())).filter((n) => n.endsWith('.md')).sort()
  })
  ipcMain.handle(IPC.vaultRead, async (_e, p: { name: string }) =>
    fs.readFile(join(vaultDir(), vaultSafeName(p?.name)), 'utf-8')
  )
  ipcMain.handle(IPC.vaultWrite, async (_e, p: { name: string; content: string }) => {
    const name = vaultSafeName(p?.name)
    await fs.mkdir(vaultDir(), { recursive: true })
    const path = join(vaultDir(), name)
    await fs.writeFile(path, p.content, 'utf-8')
    return { path }
  })
  ipcMain.handle(IPC.vaultReveal, async () => {
    await fs.mkdir(vaultDir(), { recursive: true })
    void shell.openPath(vaultDir())
    return { path: vaultDir() }
  })
  ipcMain.handle(IPC.vaultDelete, async (_e, p: { name: string }) => {
    const name = vaultSafeName(p?.name)
    await fs.rm(join(vaultDir(), name), { force: true })
    return true
  })

  // ————— 書箱 / 层级浏览（树在库内）—————
  ipcMain.handle(IPC.storeListContainers, (_e, p: { libraryId: string; parentId: string | null }) =>
    store().listContainers(p.libraryId, p.parentId)
  )
  ipcMain.handle(
    IPC.storeCreateContainer,
    (_e, p: { libraryId: string; parentId: string | null; name: string }) =>
      store().createContainer(p)
  )
  ipcMain.handle(IPC.storeRenameContainer, (_e, p: { id: string; name: string }) =>
    store().renameContainer(p.id, p.name)
  )
  ipcMain.handle(IPC.storeRemoveContainer, (_e, id: string) => store().removeContainer(id))
  ipcMain.handle(IPC.storeMoveContainer, (_e, p: { id: string; parentId: string | null }) =>
    store().moveContainer(p.id, p.parentId)
  )

  // ————— 笔记 / 划线（挂 edition）—————
  ipcMain.handle(IPC.storeListNotes, (_e, p: { editionId: string; chapterIndex?: number }) =>
    store().listNotes(p.editionId, p.chapterIndex)
  )
  ipcMain.handle(IPC.storeAddNote, (_e, note: Note) => store().addNote(note))
  ipcMain.handle(IPC.storeUpdateNote, (_e, p: { id: string; patch: NotePatch }) =>
    store().updateNote(p.id, p.patch)
  )
  ipcMain.handle(IPC.storeRemoveNote, (_e, id: string) => store().removeNote(id))
  // 笔记读模型（跨书管理）：查询对象整个过桥；筛选/排序/分页口径全在 store 侧（buildNoteFilter）
  ipcMain.handle(IPC.storeListAllNotes, (_e, query: NoteQuery) => store().listAllNotes(query))
  ipcMain.handle(IPC.storeCountAllNotes, (_e, query: NoteQuery) => store().countAllNotes(query))

  // 剪贴板（v0.4.2）：只接受**纯文本**（具名通道，不是泛化 invoke —— 见 preload 注释）
  ipcMain.handle(IPC.clipboardWriteText, (_e, text: string) => {
    clipboard.writeText(String(text ?? ''))
  })

  // 虚拟映射模式的层级浏览：列子目录（不递归，名称+绝对路径，稳定排序）
  ipcMain.handle(IPC.fsListDirectories, async (_e, dir: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    return entries
      .filter((it) => it.isDirectory() && !it.name.startsWith('.'))
      .map((it) => ({ name: it.name, path: join(dir, it.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
  })

  ipcMain.handle(IPC.fsReadFile, async (_e, path: string) => {
    try {
      const buf = await fs.readFile(path)
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') await store().confirmFileMissing(path)
      throw err
    }
  })

  // 房间副本落盘（IBookPicker.saveBookCopy）：写入托管的 downloads 目录，返回可打开的绝对路径。
  // ⚠ 信任边界：路径由 main 决定（userData/downloads），渲染层只给**文件名**（剥掉任何目录成分），
  // 重名自动加序号 —— 不开"任意路径写"的口子（审计 C-1 的同族关切）。
  ipcMain.handle(IPC.fsSaveBookCopy, async (_e, p: { fileName: string; bytes: ArrayBuffer }) => {
    const dir = join(app.getPath('userData'), 'downloads')
    await fs.mkdir(dir, { recursive: true })
    const base = p.fileName.split(/[\\/]/).pop() || 'book-copy'
    const ext = extname(base)
    const stem = ext ? base.slice(0, -ext.length) : base
    let target = join(dir, base)
    for (let i = 1; ; i++) {
      try {
        // 'wx' = 已存在即抛 —— 重名换序号，不覆盖既有副本
        await fs.writeFile(target, Buffer.from(p.bytes), { flag: 'wx' })
        break
      } catch (err) {
        const e = err as NodeJS.ErrnoException
        if (e.code !== 'EEXIST') throw err
        target = join(dir, `${stem} (${i})${ext}`)
      }
    }
    return target
  })

  // 文件选择（IBookPicker 适配）：Windows 下文件与目录不能同框选择 → 两个通道
  ipcMain.handle(IPC.pickerPickFiles, async (e) => {
    const { canceled, filePaths } = await showOpen(e, {
      title: '导入电子书',
      properties: ['openFile', 'multiSelections'],
      filters: EBOOK_FILTER
    })
    return canceled ? [] : filePaths
  })

  ipcMain.handle(IPC.pickerPickDirectory, async (e) => {
    const { canceled, filePaths } = await showOpen(e, {
      title: '导入文件夹（该目录下的电子书）',
      properties: ['openDirectory']
    })
    return canceled || filePaths.length === 0 ? null : filePaths[0]
  })

  /**
   * 列目录下的电子书：`recursive=false` 只此节点，`true` 则连子节点（用户可配置）。
   * 返回**完整版扫描结果**（文件 stat + 覆盖目录 + 截断/不可读标志）——对账方据此把
   * "没扫到"与"确认删除"分开（委托 R5：截断/局部失败 ≠ 全部删除）。实现 = main/fs/collectEbooks。
   */
  ipcMain.handle(IPC.pickerListEbooks, async (_e, p: { dir: string; recursive: boolean }) =>
    sortListing(await collectEbooks(p.dir, p.recursive))
  )

  // 路径存在性（只读 stat）：映射库浏览的"当前子目录失效 → 回退有效祖先"
  ipcMain.handle(IPC.fsPathExists, async (_e, path: string) => {
    if (typeof path !== 'string' || path.length === 0) return false
    try {
      await fs.stat(path)
      return true
    } catch {
      return false
    }
  })
}

async function showOpen(
  e: Electron.IpcMainInvokeEvent,
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const win = BrowserWindow.fromWebContents(e.sender)
  return win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
}
