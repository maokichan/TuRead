/**
 * Electron 主进程入口。
 */
import { app, BrowserWindow, shell, Menu, ipcMain, protocol, screen } from 'electron'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { registerIpc } from './ipc'
import { WsNetAdapter } from './net/wsNetAdapter'
import { LibraryManager } from './store/libraryManager'
import { PluginManager } from './plugins'
import { PLUGIN_BRIDGE_SOURCE } from './pluginBridge'
import { initFileLog, fileLog } from './logFile'
import { consoleLevelToLogLevel } from '@shared/log'
import { IPC } from '@shared/ipc'
import { describeProbe, parseLegacyProbeResult, PROBE_RESULT_CHANNEL, PROBE_START_CHANNEL } from '@shared/probeContract'

// 插件沙箱帧的装载协议（v2 契约 = 决策笔记 2026-11-12-plugin-system-v2）：必须在 app ready
// 前登记特权（standard = 可作 origin 参与 CORS；supportFetchAPI + corsEnabled = 沙箱帧里的
// module script 能跨"opaque origin → 协议件"装载；CSP `script-src turead-plugin:` 依赖它）。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'turead-plugin',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }
])

// dev-only：独立 userData（TUREAD_USER_DATA=<目录>）—— 无头自检/迁移验证不污染真实书库。
// 必须在任何 getPath('userData') 之前执行（store 初始化、Chromium 缓存路径都跟随它）
if (process.env['TUREAD_USER_DATA']) {
  app.setPath('userData', process.env['TUREAD_USER_DATA'])
}

// —— 单实例锁（审计 B-6）——双开 exe = 两主进程共写同一 userData 的 store.db + 引导文件，
// 数据损坏事故在此前置拦截。锁按 **userData 目录**界定作用域：dev 双开 / 探针 / room-peer
// 第二实例走显式 TUREAD_USER_DATA 分离（上方 env 块），各自成实例互不影响；共用 userData
// 的第二实例拿不到锁直接退出（Electron 默认无提示）。必须在 setPath 之后、ready 之前调用。
if (!app.requestSingleInstanceLock()) {
  app.quit()
}
// 主窗口引用（仅供下方 second-instance 唤醒使用）：createWindow 装配，closed 时清空。
let mainWindow: BrowserWindow | null = null
// 已有实例期间再启动：唤醒现有主窗口到前台（最小化先还原）。无头探针态没有可见窗口，
// 回调空转无害；焦点抢占按 show+focus 常规口径（Windows 前台策略不允许强抢时落到任务栏闪烁）。
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
})

// dev-only：远程调试口（TUREAD_DEV_CDP=<端口>）—— ui-shot/cdp-shot 与几何排障走 CDP，
// 产品与常规探针（不设本变量）不受影响。必须在 app ready 前追加。
if (!app.isPackaged && process.env['TUREAD_DEV_CDP']) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env['TUREAD_DEV_CDP'])
}
// dev-only：动图编排器的屏外拍摄（TUREAD_DEV_OFFSCREEN=1，demo/run.mjs 专用）——
// 窗口挪出屏幕 + 关掉遮蔽节流，compositor 照常出帧，桌面与真实光标零打扰。
// 与 TUREAD_DEV_CDP 同族 env 门控；不设即产品行为分毫不动。
const quietDevelopment = !app.isPackaged && (process.env['TUREAD_DEV_QUIET'] === '1' || process.env['TUREAD_DEV_OFFSCREEN'] === '1')
if (quietDevelopment) {
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

// —— 离屏解析窗口（封面/元数据提取专用，2026-09-12）——
// 为什么：kookit getMetadata 全书解析（EPUB zip / PDF pdfjs）在主窗口渲染进程跑会把
// UI 整个饿死（328 本书库实测启动挂死）。隐藏 BrowserWindow = **独立进程**、DOM 齐全
// （EPUB 解析需 DOMParser，Worker 走不通），kookit 零改动。
// 协议：主窗口 invoke(parseRequest) → 这里排队/派发 → 解析页 invoke(parseResult) →
// 按 jobId 回给请求方。解析页就绪（parseReady）前只排队不派发，防早派丢任务。
// 崩溃自愈：在途快速失败 → 销毁重建 → 队列自动续派（连崩 ≥3 停手，见 render-process-gone）。
let parseWindow: BrowserWindow | null = null
let parseReady = false
const parseQueue: Array<{ jobId: string; path: string; format: string }> = []
const parsePending = new Map<string, { sender: WebContents; job: { jobId: string } }>()
/** 已派发到解析页的任务（崩溃时只快速失败这批；排队未派的保留登记，续派后结果才有人认领） */
const parseDispatched = new Set<string>()
/** 连续崩溃计数（parseReady 成功起排归零；≥3 停止自动重建，防毒书循环崩窗） */
let parseCrashStreak = 0

function ensureParseWindow(): BrowserWindow {
  if (parseWindow && !parseWindow.isDestroyed()) return parseWindow
  parseReady = false
  parseWindow = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false // 隐藏窗口默认节流定时器；解析是纯计算不受影响，但关掉保险
    }
  })
  parseWindow.webContents.on('render-process-gone', (_e, details) => {
    // 自愈收口（原口径只快速失败不重建——死窗一直占位，parseQueue 再无人排空，之后
    // 每次元数据提取都干等 60s 超时）：① 只快速失败**已派发**的任务；排队未派的保留
    // 登记（旧口径 parsePending 一刀切清空，续派的结果没人认领 = 请求方照样干等）。
    for (const jobId of parseDispatched) {
      const entry = parsePending.get(jobId)
      if (entry && !entry.sender.isDestroyed()) {
        entry.sender.send(IPC.metadataParseResult, { jobId, error: '解析进程退出' })
      }
      parsePending.delete(jobId)
    }
    parseDispatched.clear()
    parseReady = false
    fileLog({
      t: Date.now(),
      lvl: 'error',
      scope: 'main',
      msg: `解析窗口渲染进程退出：${details.reason}（在途已快速失败，排队 ${parseQueue.length} 条待续派）`,
      err: details.exitCode ? `exitCode=${details.exitCode}` : undefined
    })
    // ② 销毁死窗重建：队列非空立即重建（parseReady 后自动续派）；队列空则留给下次
    // parseRequest 的 ensureParseWindow。连崩 ≥3 停止自动重建（防毒书循环崩窗），
    // 排队任务连登记一起快速失败——错误不落封面负缓存（CoverQueue 只认「确认无内嵌
    // 封面」），下次「存量补封面」自然重试。
    if (parseWindow && !parseWindow.isDestroyed()) parseWindow.destroy()
    parseWindow = null
    parseCrashStreak++
    if (parseQueue.length === 0) return // 无排队：留待下次 parseRequest 重建
    if (parseCrashStreak >= 3) {
      for (const job of parseQueue.splice(0)) {
        const entry = parsePending.get(job.jobId)
        if (entry && !entry.sender.isDestroyed()) {
          entry.sender.send(IPC.metadataParseResult, { jobId: job.jobId, error: '解析进程连续崩溃' })
        }
        parsePending.delete(job.jobId)
      }
      return
    }
    ensureParseWindow()
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void parseWindow.loadURL(`${devUrl}/parse.html`)
  else void parseWindow.loadFile(join(__dirname, '../renderer/parse.html'))
  return parseWindow
}

function registerMetadataRelay(): void {
  ipcMain.handle(IPC.metadataParseRequest, (e, job: { jobId: string; path: string; format: string }) => {
    if (!job?.jobId) return
    if (!job.path) {
      // 畸形任务必须立即回错误：请求方（OffscreenMetadataExtractor）挂着 pending，
      // 静默丢弃 = 干等 60s 超时且无任何线索。
      e.sender.send(IPC.metadataParseResult, { jobId: job.jobId, error: '解析任务缺少 path' })
      return
    }
    parsePending.set(job.jobId, { sender: e.sender, job })
    if (parseReady && parseWindow && !parseWindow.isDestroyed()) {
      parseDispatched.add(job.jobId)
      parseWindow.webContents.send(IPC.metadataParseJob, job)
    } else {
      parseQueue.push(job)
      ensureParseWindow()
    }
  })
  ipcMain.handle(IPC.metadataParseReady, () => {
    parseReady = true
    parseCrashStreak = 0 // 起排成功 = 健康页，连崩计数归零
    if (!parseWindow || parseWindow.isDestroyed()) return
    const queued = parseQueue.splice(0)
    for (const job of queued) {
      parseDispatched.add(job.jobId)
      parseWindow.webContents.send(IPC.metadataParseJob, job)
    }
  })
  ipcMain.handle(IPC.metadataParseResult, (e, payload: { jobId?: string; meta?: unknown; error?: string }) => {
    if (!payload?.jobId) return
    parseDispatched.delete(payload.jobId)
    const entry = parsePending.get(payload.jobId)
    parsePending.delete(payload.jobId)
    if (entry && !entry.sender.isDestroyed()) entry.sender.send(IPC.metadataParseResult, payload)
  })
}

function createWindow(): void {
  const development = !app.isPackaged
  const devBook = development ? process.env['TUREAD_DEV_BOOK'] : undefined
  const devProbe = development ? process.env['TUREAD_DEV_PROBE'] : undefined
  let activeProbe = devProbe || (devBook ? 'self-check' : null)
  const displays = quietDevelopment ? screen.getAllDisplays() : []
  const quietPosition = displays.length ? { x: Math.min(...displays.map((display) => display.bounds.x)) - 1360, y: Math.min(...displays.map((display) => display.bounds.y)) } : {}
  // 探针态的自检退出逻辑（timeout/keepAlive）由下方常驻 console-message 监听读写
  let keepAlive = false
  let timeout: NodeJS.Timeout | null = null
  /** 房间探针（v0.4.3）：要连的真实服务器地址与二级令牌（可选；留空 = 探针用默认地址） */
  const devServer = process.env['TUREAD_DEV_SERVER']
  const devAccess = process.env['TUREAD_DEV_ACCESS']
  /** 双开联调（v0.4.3）：room-peer 的房间号与昵称（留空 = 自动取大厅里最新的一间 / 默认昵称） */
  const devRoom = process.env['TUREAD_DEV_ROOM']
  const devNick = process.env['TUREAD_DEV_NICK']
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    ...quietPosition,
    title: 'TuRead',
    // 无边框（2026-09-12 用户定）：不用系统窗口控制键，窗控自绘（今 ChromeControls 顶条带）——
    // 窗口拖拽/双击最大化/右键系统菜单由逻辑顶条带的 -webkit-app-region 承担（styles.css
    // .chrome-topbar；底板不是镶边，右键不弹系统菜单——用户定），控制键经 win:* IPC 调本进程 API
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !quietDevelopment,
      additionalArguments: [
        ...(development ? ['--turead-development'] : []),
        ...(devBook ? [`--turead-dev-book=${devBook}`] : []),
        ...(devProbe ? [`--turead-dev-probe=${devProbe}`] : []),
        ...(devServer ? [`--turead-dev-server=${devServer}`] : []),
        ...(devAccess ? [`--turead-dev-access=${devAccess}`] : []),
        ...(devRoom ? [`--turead-dev-room=${devRoom}`] : []),
        ...(devNick ? [`--turead-dev-nick=${devNick}`] : [])
      ]
    }
  })
  // 单实例锁的唤醒目标（second-instance，见模块顶部锁块）：唯一主窗口赋值点；closed 清空
  mainWindow = win
  if (development) {
    ipcMain.handle(PROBE_START_CHANNEL, (event, request: { name?: string }) => {
      if (event.sender !== win.webContents || !request || !describeProbe(request.name ?? '')) throw new Error('Unknown development probe')
      if (activeProbe && activeProbe !== request.name) throw new Error(`Probe session already used by ${activeProbe}`)
      activeProbe = request.name!
      fileLog({ t: Date.now(), lvl: 'info', scope: `probe:${activeProbe}`, msg: 'Probe dispatched; awaiting terminal result' })
    })
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && (input.key === 'F12' || ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i'))) {
        event.preventDefault()
        win.webContents.toggleDevTools()
      }
    })
    win.webContents.on('context-menu', (_event, params) => {
      Menu.buildFromTemplate([{ label: '检查元素', click: () => win.webContents.inspectElement(params.x, params.y) }]).popup({ window: win })
    })
  }

  // 最大化状态广播（自绘控制键要切换 □/❐ 图标）
  const broadcastMaximized = (is: boolean): void => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send(IPC.winMaximizedChanged, is)
    }
  }
  win.on('maximize', () => broadcastMaximized(true))
  win.on('unmaximize', () => broadcastMaximized(false))

  // 全屏状态广播（沉浸全屏：标题栏退场、Esc 分流都要跟随真实状态，见 ChromeControls/ReaderFeature）
  const broadcastFullScreen = (is: boolean): void => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.send(IPC.winFullScreenChanged, is)
    }
  }
  win.on('enter-full-screen', () => broadcastFullScreen(true))
  win.on('leave-full-screen', () => broadcastFullScreen(false))

  win.on('ready-to-show', () => {
    if (quietDevelopment) win.showInactive()
    else win.show()
  })
  // 主窗口关闭 = 应用退出（离屏解析窗口不计数，否则关掉主窗口后应用挂着不退）
  win.on('closed', () => {
    if (development) ipcMain.removeHandler(PROBE_START_CHANNEL)
    if (timeout) clearTimeout(timeout)
    mainWindow = null
    if (parseWindow && !parseWindow.isDestroyed()) parseWindow.destroy()
    if (process.platform !== 'darwin') app.quit()
  })
  // 双保险：应用菜单置空 + 移除本窗口菜单（Windows 下 autoHideMenuBar 按 Alt 仍可能弹出）
  win.removeMenu()

  // 渲染进程崩溃留痕（自动销毁重建是 TODO 工程项；此处先保证「崩了有据可查」——
  // 之前主窗口没有 render-process-gone 处理，崩溃只在打包产物里无声消失）
  win.webContents.on('render-process-gone', (_e, details) => {
    fileLog({
      t: Date.now(),
      lvl: 'error',
      scope: 'main',
      msg: `渲染进程退出：${details.reason}`,
      err: details.exitCode ? `exitCode=${details.exitCode}` : undefined
    })
  })

  if (devBook || devProbe) {
    // dev-only 无头验证：渲染进程打印 TUREAD-TEST-* 标记后自动退出
    // 上限 180s：文字类书（尤其 MOBI/AZW3）找不到正文时会逐章向前扫描，单次可耗 60~120s，
    // 原来 120s 会把「跑得慢」误报成 FAIL（2026-09-11 实测）。
    // ⚠ 2026-09-16：`note` 探针**最多连试两轮重开**（每轮 3 次 × 15s）—— 命中「重开书偶发空白」
    //   时 180s 会被吃满并报「超时未完成」（那不是回归，是跑不完）。故允许用
    //   `TUREAD_DEV_TIMEOUT_MS` 覆盖（排障用；默认不变，避免把"卡死"也一起放过）。
    // ⚠ 2026-09-17：**双开联调**（`TUREAD_DEV_PROBE=room-peer` + `TUREAD_DEV_KEEPALIVE=1`）时
    //   第二个实例要**一直活着**当"另一个 client"用（要的就是一个真实窗口，不是跑完即退的探针）：
    //   此时不设自动退出计时器；失败标记仍会退出（否则失败会静默变成一个"看着正常"的窗口）。
    keepAlive = process.env['TUREAD_DEV_KEEPALIVE'] === '1'
    const timeoutMs = Number(process.env['TUREAD_DEV_TIMEOUT_MS'] ?? '') || 180000
    timeout = keepAlive
      ? null
      : setTimeout(() => {
          fileLog({ t: Date.now(), lvl: 'error', scope: `probe:${activeProbe ?? 'unknown'}`, msg: JSON.stringify({ name: activeProbe, outcome: activeProbe ? describeProbe(activeProbe)?.outcome : 'diagnostic', status: 'error', message: 'Probe timed out without a terminal result', finishedAt: Date.now() }) })
          console.error('[TUREAD-TEST-FAIL] 超时未完成')
          app.exit(2)
        }, timeoutMs)
  }

  // 常驻：渲染进程 console → 统一日志文件。生产记 warn/error（kookit vendor 的
  // info 噪音不进文件）；探针态全量记（自检标记、插件日志、探针输出都要落盘——
  // 打包产物自检的输出从此可拿，见 TODO「打包产物跑自检不自退」）。
  const probeMode = Boolean(devBook || devProbe)
  win.webContents.on('console-message', (_e, level, message) => {
    const result = activeProbe ? parseLegacyProbeResult(activeProbe, message) : null
    if (result) {
      fileLog({ t: Date.now(), lvl: result.status === 'failed' || result.status === 'error' ? 'error' : 'info', scope: `probe:${activeProbe}`, msg: JSON.stringify(result) })
      win.webContents.send(PROBE_RESULT_CHANNEL, result)
      console.log(message)
      if (timeout) clearTimeout(timeout)
      if (probeMode && (!keepAlive || result.status === 'failed' || result.status === 'error')) {
        app.exit(result.status === 'passed' || result.status === 'completed' ? 0 : result.status === 'skipped' ? 3 : 1)
      }
      return
    }
    if (level >= 2 || activeProbe !== null) {
      fileLog({
        t: Date.now(),
        lvl: consoleLevelToLogLevel(level),
        scope: 'renderer',
        msg: message
      })
    }
    if (activeProbe !== null && level >= 2 && !message.startsWith('[dev]')) {
      // dev 诊断照旧进 stdout：转发渲染进程的 error/warning（CSP 拦截、JS 异常等）
      console.log(`[renderer:${level === 3 ? 'error' : 'warn'}] ${message}`)
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

void app.whenReady().then(async () => {
  // 统一日志（决策笔记 2026-11-05-unified-logging）：先于一切业务装配。
  // Windows 下 Electron 的 stdout 抓不到，文件是生产可诊断的唯一通道。
  initFileLog()
  process.on('unhandledRejection', (reason) => {
    fileLog({ t: Date.now(), lvl: 'error', scope: 'main', msg: '未处理的 Promise 拒绝', err: String(reason) })
  })
  process.on('uncaughtException', (err) => {
    fileLog({ t: Date.now(), lvl: 'error', scope: 'main', msg: '主进程未捕获异常', err: err.stack ?? String(err) })
    app.exit(1)
  })

  // dev-only spike（DATA_MODEL 开放问题 1）：TUREAD_DEV_SQLITE=1 时验证 better-sqlite3
  // 在 Electron 主进程的连通性，跑完即退，不创建窗口、不进应用（结论回写 data-model.md）
  if (process.env['TUREAD_DEV_SQLITE'] === '1') {
    const { runSqliteSpike } = await import('./dev/sqliteSpike')
    await runSqliteSpike()
    app.exit(Number(process.exitCode) || 0)
    return
  }

  // dev-only 夹具（DATA_MODEL §6.3 T1/T2）：TUREAD_DEV_MIGRATE=fixture|json|verify 时
  // 造旧 userData / 走真实迁移路径并断言迁移结果，跑完即退，不创建窗口、不进应用
  if (process.env['TUREAD_DEV_MIGRATE']) {
    const { runMigrateFixture } = await import('./dev/migrateFixture')
    await runMigrateFixture(process.env['TUREAD_DEV_MIGRATE'])
    app.exit(Number(process.exitCode) || 0)
    return
  }

  // 去掉 Electron 自带菜单栏（File/Edit/...），应用内统一由侧边栏功能组件导航
  Menu.setApplicationMenu(null)

  const net = new WsNetAdapter()
  // 多书库（2026-09-13 用户立项）：config.json 降级为**引导文件**（库注册表 + 当前库），
  // 每个 .db = 一份书库（SqliteStore）；旧 JSON 的 one-shot 迁移在默认库首启时自动进行
  const libraries = new LibraryManager(app.getPath('userData'))
  await libraries.init()

  // 插件（契约 = client/plugins/plugins.md）：获取形态 = 手动安装（用户 2026-11-10 裁定）——
  // 无任何自动补齐，官方插件经 GitHub Release 分发 zip、设置页「安裝插件…」导入。
  // dev 豁免（政策住装配点）：非打包时把工作区 client/plugins 覆盖同步进运行时目录
  // （改完源码重启 dev 即生效）；打包路径物理触达不到 syncFrom。
  const plugins = new PluginManager(join(app.getPath('userData'), 'plugins'), libraries.store)
  if (!app.isPackaged) {
    await plugins.syncFrom([join(app.getAppPath(), 'plugins')])
  }

  registerIpc(net, libraries, plugins, (channel, payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(channel, payload)
    }
  })

  // 插件装载协议（v2 沙箱帧的唯一代码来源）：id = 插件目录（主进程围栏，见 PluginManager
  // readPluginFile）；`__host__` = 宿主可信的桥 shim（pluginBridge.ts 的字符串源）。
  // 响应一律带 ACAO:*（沙箱帧是 opaque origin，module script 按 CORS 取件）与 no-store
  // （插件文件随安装/升级换——绝不缓存旧代码）。
  const pluginNotFound = (): Response => new Response('not found', { status: 404 })
  const pluginFileResponse = (body: Buffer | string, contentType: string): Response =>
    new Response(new Uint8Array(typeof body === 'string' ? Buffer.from(body, 'utf8') : body), {
      headers: {
        'content-type': contentType.startsWith('font/') ? contentType : `${contentType}; charset=utf-8`,
        'access-control-allow-origin': '*',
        'cache-control': 'no-store'
      }
    })
  protocol.handle('turead-plugin', async (request) => {
    try {
      const url = new URL(request.url)
      const id = url.host.toLowerCase()
      const sub = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      if (id === '__host__') {
        return sub === 'bridge.mjs'
          ? pluginFileResponse(PLUGIN_BRIDGE_SOURCE, 'text/javascript')
          : pluginNotFound()
      }
      const file = await plugins.readPluginFile(id, sub)
      return file ? pluginFileResponse(file.body, file.contentType) : pluginNotFound()
    } catch {
      return pluginNotFound()
    }
  })

  registerMetadataRelay()

  // 自绘窗口控制键（无边框窗口，2026-09-12）：控制键只操作**发起调用的那个窗口**。
  // ⚠ 渲染层桥是 invoke（ipcRenderer.invoke）→ 这里必须 ipcMain.handle，用 .on 会报
  // "No handler registered"（2026-09-12 实测踩坑）
  ipcMain.handle(IPC.winMinimize, (e) => BrowserWindow.fromWebContents(e.sender)?.minimize())
  ipcMain.handle(IPC.winMaximizeToggle, (e) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w) return
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  ipcMain.handle(IPC.winClose, (e) => BrowserWindow.fromWebContents(e.sender)?.close())
  ipcMain.handle(IPC.winSetFullScreen, (e, v: boolean) =>
    BrowserWindow.fromWebContents(e.sender)?.setFullScreen(v === true)
  )
  /**
   * 显式最大化（2026-09-16）：退出阅读器时若刚从沉浸全屏出来 → 窗口留下"大"的状态。
   * ⚠ 全屏未退干净时**不能**立刻 maximize（Windows 会用"原 bounds"把最大化覆盖掉）——
   * 故还在全屏就先挂到 `leave-full-screen` 上再最大化；调用是**幂等**的"设为最大化"。
   */
  ipcMain.handle(IPC.winSetMaximized, (e, v: boolean) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w || w.isDestroyed()) return
    if (v !== true) {
      if (w.isMaximized()) w.unmaximize()
      return
    }
    if (w.isFullScreen()) {
      w.once('leave-full-screen', () => {
        if (!w.isDestroyed() && !w.isMaximized()) w.maximize()
      })
      return
    }
    if (!w.isMaximized()) w.maximize()
  })

  createWindow()

  // WAL checkpoint 随 close 落盘：退出前收起全局库句柄（v0.4.0：只有一个库）
  app.on('will-quit', () => libraries.store.close())

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
