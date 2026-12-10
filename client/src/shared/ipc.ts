/**
 * IPC 共享契约（main ↔ preload ↔ renderer）。
 * 渲染进程的 core 适配器通过 `window.turead`（preload 注入）调用主进程实现；
 * 主进程通过 webContents.send 推送事件。本文件只定义通道名与桥接口，不含任何实现。
 */
export const IPC = {
  storeSetSourceUnavailable: 'store:set-source-unavailable',
  storeIsBookExcluded: 'store:is-book-excluded',
  storeRemoveContainerBook: 'store:remove-container-book',
  storeSetBookFileMissing: 'store:set-book-file-missing',
  storeSaveBookFile: 'store:save-book-file',
  storeListBookFiles: 'store:list-book-files',
  storeRemoveSource: 'store:remove-source',
  storeSaveSource: 'store:save-source',
  storeListSources: 'store:list-sources',
  netConnect: 'net:connect',
  netDisconnect: 'net:disconnect',
  // 房间 WS 连接是按房间建立的（服务器握手就要 room+nick，v0.4.3）—— 与"会话"分成两个动作
  netOpenRoom: 'net:open-room',
  netCloseRoom: 'net:close-room',
  netSend: 'net:send',
  netRequest: 'net:request',
  netGetMemberId: 'net:get-member-id',
  netMessage: 'net:message',
  netConnectionChanged: 'net:connection-changed',
  // ————— 内容身份（edition；v0.4.0「书的身份」：全局唯一键 = 指纹）—————
  // 原 store:add-book / update-book / get-book / list-books / remove-book 已由下列取代
  storeUpsertEdition: 'store:upsert-edition',
  storeGetEdition: 'store:get-edition',
  storeFindEditionByFingerprint: 'store:find-edition-by-fingerprint',
  storeUpdateEdition: 'store:update-edition',
  storeRemoveEdition: 'store:remove-edition',
  // ————— 收录（holding）："哪个书库里有这本书" —————
  storeAddHolding: 'store:add-holding',
  storeRemoveHolding: 'store:remove-holding',
  storeGetHolding: 'store:get-holding',
  storeListHoldings: 'store:list-holdings',
  storeListHoldingsOfEdition: 'store:list-holdings-of-edition',
  storeSetHoldingMissing: 'store:set-holding-missing',
  // 收录的文件 stat 快照（扫描对账"未变化跳过"）：上次扫描时的 size/mtime，未变即不重读整文件
  storeSetHoldingScanStat: 'store:set-holding-scan-stat',
  storeListItemsAtLevel: 'store:list-items-at-level',
  storeSearchHoldings: 'store:search-holdings',
  storeListAllHeldEditions: 'store:list-all-held-editions',
  storeAddContainerBook: 'store:add-container-book',
  storeGetSetting: 'store:get-setting',
  storeSetSetting: 'store:set-setting',
  storePatchSetting: 'store:patch-setting',
  // 前缀删键（插件 v2）：卸载清理 `plugin-secret:<id>:*` 密文键（store 原缺按前缀删键原语，
  // 密文残留是 v1 已知偏差——决策笔记 2026-11-12-plugin-system-v2 随批补齐）
  storeDeleteSettingsByPrefix: 'store:delete-settings-by-prefix',
  storeSetCover: 'store:set-cover',
  storeGetCover: 'store:get-cover',
  // ————— 阅读状态 / 阅读时间（③ 的落点）—————
  storeGetReadingState: 'store:get-reading-state',
  storeUpdateReadingLocation: 'store:update-reading-location',
  storeAppendReadingSession: 'store:append-reading-session',
  storeTotalReadMsByWork: 'store:total-read-ms-by-work',
  storeReadMinutesByDay: 'store:read-minutes-by-day',
  storeTopReadEditions: 'store:top-read-editions',
  storeGetLastReadEdition: 'store:get-last-read-edition',
  // 书库（组织模式，v0.4.0：库是库内实体；main 在切换/新建成功后广播 library-changed）
  storeListLibraries: 'store:list-libraries',
  storeCreateLibrary: 'store:create-library',
  storeSwitchLibrary: 'store:switch-library',
  storeRenameLibrary: 'store:rename-library',
  storeRemoveLibrary: 'store:remove-library',
  storeGetLibrary: 'store:get-library',
  storeLibraryChanged: 'store:library-changed',
  // 書箱/层级浏览（2026-09-13 用户定：书架 = 资源管理器式，書箱 = 文件夹；v0.4.0 起树在库内）
  storeListContainers: 'store:list-containers',
  storeCreateContainer: 'store:create-container',
  storeRenameContainer: 'store:rename-container',
  storeRemoveContainer: 'store:remove-container',
  storeMoveContainer: 'store:move-container',
  // 笔记/划线（2026-09-14）：笔记是**书外数据**，存笔记表（DATA_MODEL §2 notes），不写进电子书文件
  storeListNotes: 'store:list-notes',
  storeAddNote: 'store:add-note',
  storeUpdateNote: 'store:update-note',
  storeRemoveNote: 'store:remove-note',
  // 笔记**读模型**（v0.4.2，2026-09-16）：跨书管理用（列表 + 同口径计数）
  storeListAllNotes: 'store:list-all-notes',
  storeCountAllNotes: 'store:count-all-notes',
  // 在系统文件管理器中显示文件（库管理弹窗：「所在文件夾」）
  fsShowInFolder: 'fs:show-in-folder',
  // 列目录子目录（虚拟映射模式的层级浏览）
  fsListDirectories: 'fs:list-directories',
  // 路径存在性探测（映射库浏览回退：当前子目录被移动/删除后回到仍有效的祖先）
  fsPathExists: 'fs:path-exists',
  fsReadFile: 'fs:read-file',
  // 房间副本落盘（无书成员下载流程，v0.4.8）：渲染层给字节，main 写进托管的 downloads
  // 目录（路径由 main 决定，渲染层只给文件名 —— 不开"任意路径写"的口子）
  fsSaveBookCopy: 'fs:save-book-copy',
  // ————— 文档层 vault（笔记 v3 批N5）—————
  // 汇编/笔记档案 = **真实 .md 文件**（<userData>/vault），Obsidian 双向流通的物质基础
  // （决策笔记 notes-v3-data-model）。渲染层只给文件名不给路径（同 fs:save-book-copy 围栏）；
  // 文件名白名单在 main 侧判。
  vaultList: 'vault:list',
  vaultRead: 'vault:read',
  vaultWrite: 'vault:write',
  vaultReveal: 'vault:reveal',
  vaultDelete: 'vault:delete',
  pickerPickFiles: 'picker:pick-files',
  pickerPickDirectory: 'picker:pick-directory',
  pickerListEbooks: 'picker:list-ebooks',
  // 离屏解析（封面/元数据提取专用，2026-09-12）：主窗口 → main（请求）→ 解析窗口（任务）→
  // main → 主窗口（结果）。jobId 配对；解析页就绪后发 ready，main 才派发（防早派丢任务）
  metadataParseRequest: 'metadata:parse-request',
  metadataParseJob: 'metadata:parse-job',
  metadataParseResult: 'metadata:parse-result',
  metadataParseReady: 'metadata:parse-ready',
  // 无边框窗口（2026-09-12）：自绘控制键 → main 调窗口 API；main 广播最大化状态
  winMinimize: 'win:minimize',
  winMaximizeToggle: 'win:maximize-toggle',
  winClose: 'win:close',
  winMaximizedChanged: 'win:maximized-changed',
  // 沉浸全屏（2026-09-13）：渲染层（阅读器/标题栏）请求切换 OS 全屏；main 广播状态回渲染层
  winSetFullScreen: 'win:set-fullscreen',
  winFullScreenChanged: 'win:fullscreen-changed',
  // 显式**最大化**（2026-09-16）：退出阅读器时若刚从沉浸全屏出来，窗口要保持"大"而不是缩回小窗
  // （用户定："如果进入阅读器，且状态是F11的话，那么即便退出窗口也应该最大化"）。
  // ⚠ 不能复用 `win:maximize-toggle`：那会在"本来就最大化"时反向缩回，而这里要的是**幂等的"设为最大化"**。
  winSetMaximized: 'win:set-maximized',
  // 剪贴板写入（v0.4.2）：笔记管理的「複製批註」—— 走 preload 的**具名方法**，不用泛化 invoke
  clipboardWriteText: 'clipboard:write-text',
  // ————— 插件（契约 = `client/plugins/plugins.md`）—————
  // 渲染层**只发 id 不传路径**：main 扫描运行时插件文件夹，入口路径按它自己的扫描结果解析
  // （信任边界收在主进程，实现 = src/main/plugins.ts）
  pluginsList: 'plugins:list',
  // 安装（生命周期，plugins.md §4）：唯一产品获取管道 = 本地 zip 导入；对话框收在主进程，
  // 渲染层零参数零路径（取消回 null，成功回安装后的清单项）
  pluginsInstallZip: 'plugins:install-zip',
  // 卸载（生命周期，plugins.md §3）：main 只删文件（目录围栏）；settings
  // 数据清理由渲染层接手（store 无删键原语，写 null 清值——偏差如实记录在 plugins.md §3）
  pluginsUninstall: 'plugins:uninstall',
  // 插件通用能力（契约 v1.1；非 AI 专属——联网插件都走这两件）：
  // net-fetch = https 代理（主进程校验 + 超时 + 体积上限，CSP 不动）；
  // secret* = safeStorage 保险库（落库是密文；明文只在取用瞬间存在）
  pluginsNetFetch: 'plugins:net-fetch',
  // 流式联网（v1.1 增补；AI 对话/搜索类用）：invoke 发起，主进程经 pluginsNetFetchChunk
  // 回推分片（载荷 = { reqId, type: 'start'|'chunk'|'end'|'error', ... }，渲染层按 reqId 认领）。
  // 信任模型同 net-fetch（assertFetchableUrl / 累计 20MB 上限照走；CSP 不动）。
  pluginsNetFetchStream: 'plugins:net-fetch-stream',
  pluginsNetFetchChunk: 'plugins:net-fetch-chunk',
  pluginsSecretSet: 'plugins:secret-set',
  pluginsSecretGet: 'plugins:secret-get',
  pluginsSecretDelete: 'plugins:secret-delete'
} as const

/** 可导入的电子书扩展名（对话框过滤 + 目录扫描共用，唯一定义处） */
export const EBOOK_EXTENSIONS = [
  'epub', 'pdf', 'mobi', 'azw3', 'azw', 'txt', 'md', 'fb2',
  'docx', 'html', 'mhtml', 'xml', 'cbz', 'cbr', 'cbt', 'cb7'
] as const

/** preload 通过 contextBridge 暴露到 window.turead 的桥接口 */
export interface TureadBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>
  subscribe(channel: string, listener: (payload: unknown) => void): () => void
  /** 拖拽导入（2026-09-13）：Electron ≥29 移除 File.path，取真实路径须经 preload 的 webUtils */
  getPathForFile(file: File): string
  /** 写系统剪贴板（v0.4.2）：**具名方法**而非泛化 invoke —— 笔记管理的「複製批註」用 */
  writeClipboardText(text: string): Promise<void>
  /** Main-process controlled: true only for unpackaged development windows. */
  development?: boolean
  /** dev-only：TUREAD_DEV_BOOK 环境变量指定的书（启动即打开，用于无头验证渲染链路） */
  devBook?: string
  /** dev-only：TUREAD_DEV_PROBE 环境变量指定的探针名（如 pdf-width，无头复现专项现象） */
  devProbe?: string
  /** dev-only：TUREAD_DEV_SERVER / TUREAD_DEV_ACCESS —— 房间探针要连的真实服务器（v0.4.3） */
  devServer?: string
  devAccess?: string
  /** dev-only：TUREAD_DEV_ROOM / TUREAD_DEV_NICK —— **双开联调**（room-peer）：房间号与昵称（v0.4.3） */
  devRoom?: string
  devNick?: string
}
