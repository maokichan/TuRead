/**
 * 插件信关（broker）—— v2 沙箱运行时的宿主侧**单点**（决策笔记 2026-11-12-plugin-system-v2）。
 *
 * 每个插件贡献点 = 一个 sandbox iframe（`sandbox="allow-scripts"`，无 allow-same-origin →
 * opaque origin）：拿不到 `window.turead`、拿不到父窗口、拿不到 localStorage——v1 同源装载的
 * 整张攻击面表由构造消灭。本模块是插件与宿主之间**唯一的信关**：
 *
 * ① **帧注册表**：每帧一个宿主分配的 token；入站消息必须 `event.source === 帧.contentWindow`
 *    且信封 token 对得上——插件身份由宿主分配，**不信自报**（v1「密钥归属可伪造」漏洞的修补点）。
 * ② **能力门**：按 manifest.capabilities 强制（`capabilityForNamespace`）；未授予的调用面
 *    拒绝并进日志——不静默。
 * ③ **路由**：net/secrets 走主进程代理（IPC）；storage/notes/docs 走 ServiceContainer 端口；
 *    reader 走 ReaderFeature 注册进来的 PluginReaderContext。密钥与私有存储的归属 id 恒取
 *    broker 分配值。
 * ④ **推送**：流式分片（scoped reqId 认领）、推式选区、主题 token 更新（插件文档的视觉
 *    语汇仍走宿主 token——STYLE §5.8 红线同样约束插件）。
 *
 * 插件文档由宿主构造（srcdoc + CSP `script-src turead-plugin:`、`connect-src 'none'`），
 * 插件代码经主进程围栏的自定义协议 `turead-plugin://` 装载；帧内跑的桥 shim 属宿主可信代码
 * （源 = `main/pluginBridge.ts`，经协议 `turead-plugin://__host__/bridge.mjs` 送达）。
 */
import type { ServiceContainer } from '@core/container'
import { subscribeThemeFrames } from '../components/themeTransition'
import type { Note } from '@core/domain/types'
import { IPC } from '@shared/ipc'
import {
  capabilityForNamespace,
  type PluginCapability,
  type PluginManifest,
  type PluginNoteView,
  type PluginReaderContext
} from '@shared/plugin'
import { pushLog } from '../features/logStore'

/** 插件帧内可见的主题 token（视觉语汇的唯一通道：插件 CSS 只准引用这些变量，不写死色值） */
const PLUGIN_TOKENS = [
  '--bg', '--panel', '--panel-2', '--border', '--border-soft', '--text', '--muted',
  '--accent', '--accent-soft', '--accent-ring',
  '--ok', '--ok-border', '--warn', '--warn-border', '--err', '--err-border',
  '--input-bg',
  '--radius-control', '--radius-item',
  '--dur-press', '--dur-hover', '--ease-out',
  '--font-ui', '--font-serif-cn',
  '--disabled-opacity'
] as const

/**
 * 插件公共层（宿主注入，随 token 更新）：给插件复用的宿主语汇。
 * v2 起样式通道归插件文档自带，.plugin-<id>-* 私有层搬进各插件 styles.css；
 * 留在这里的只有跨插件共用的文字动作语汇（STYLE §5.1）。
 */
const PLUGIN_PUBLIC_LAYER_CSS = String.raw`
.text-action {
  font-family: var(--font-serif-cn);
  font-size: 18px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--muted);
  background: none;
  border: 0;
  padding: 0;
  cursor: pointer;
  transition: color var(--dur-hover) ease, transform var(--dur-press) ease-out;
}
.text-action:active { transform: scale(0.97); color: var(--text); transition: color 0ms; }
.text-action:hover { color: var(--text); }
.text-action:disabled { opacity: var(--disabled-opacity); cursor: default; }
.text-action--primary { color: var(--accent); }
.text-action--primary:hover { color: var(--accent); filter: brightness(1.25); }
.text-action--primary:active { color: var(--accent); filter: brightness(1.35); transition: color 0ms, filter 0ms; }
.text-action--danger:hover { color: var(--err); }
.text-action--danger:active { color: var(--err); transition: color 0ms; }
`

/** 插件注册给宿主的一个贡献点描述（mount 留在帧内——函数过不了 postMessage，宿主只见形状） */
export interface PluginPanelDescriptor {
  id: string
  label: string
  title?: string
  hideWhenInRoom?: boolean
}

/** 激活结果：注册表或失败因（'error' = 帧内 boot 失败；'timeout' = 帧未在限期内应答） */
export type ActivationResult =
  | { ok: true; panels: PluginPanelDescriptor[] }
  | { ok: false; reason: 'error' | 'timeout'; message?: string }

interface FrameRecord {
  token: string
  pluginId: string
  pluginName: string
  capabilities: string[]
  kind: 'activation' | 'panel'
  /** panel 帧只认自己的贡献点（注册按 assignedPanel 过滤） */
  assignedPanel: string | null
  el: HTMLIFrameElement
  initSent: boolean
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>
  /** 推式选区退订（每帧一条；帧销毁时随宿主侧退订） */
  selUnsub: (() => void) | null
  onPanel: ((d: PluginPanelDescriptor) => void) | null
  onBoot: ((err: string | null) => void) | null
  dispose(): void
}

interface BrokerServices {
  container: ServiceContainer | null
  reader: PluginReaderContext | null
}

const services: BrokerServices = { container: null, reader: null }
const frames = new Map<string, FrameRecord>()
/** 流式分片认领表：scoped reqId → 帧 + 帧内原始 reqId */
const streams = new Map<string, { rec: FrameRecord; reqId: string }>()
let chunkSub: (() => void) | null = null
let messageBound = false
let themeBound = false
let seqCounter = 0

function log(line: string): void {
  pushLog(`[plugins] ${line}`)
}

function post(rec: FrameRecord, msg: Record<string, unknown>): void {
  try {
    rec.el.contentWindow?.postMessage({ token: rec.token, ...msg }, '*')
  } catch {
    /* 帧已销毁（卡片页收起）——静默，宿主侧清理随 dispose 走 */
  }
}

/** 读宿主主题 token，产出注入插件文档的 `:root{…}` 文本（帧内没有宿主 DOM，token 必须送进去） */
function computeTokenCss(): string {
  if (!document.documentElement) return ''
  const cs = getComputedStyle(document.documentElement)
  const parts: string[] = []
  for (const name of PLUGIN_TOKENS) {
    const v = cs.getPropertyValue(name).trim()
    if (v) parts.push(`${name}: ${v};`)
  }
  return `:root{${parts.join('')}}${PLUGIN_PUBLIC_LAYER_CSS}`
}

/** 主题 token 变化 → 推给所有帧（主题切换 / 跟随系统换深浅） */
function pushTokens(): void {
  if (!frames.size) return
  const css = computeTokenCss()
  for (const rec of frames.values()) post(rec, { type: 'tokens', css })
}

function bindThemeObserver(): void {
  if (themeBound || typeof MutationObserver === 'undefined') return
  themeBound = true
  subscribeThemeFrames(pushTokens)
  new MutationObserver(pushTokens).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  })
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', pushTokens)
}

/** 流式分片的单点订阅（懒建立）：主进程 chunks 按 scoped reqId 认领转发进帧 */
function ensureChunkSub(): void {
  if (chunkSub) return
  chunkSub = window.turead.subscribe(IPC.pluginsNetFetchChunk, (payload) => {
    const p = payload as {
      reqId?: string
      type?: string
      status?: number
      ok?: boolean
      contentType?: string
      text?: string
    }
    const route = p?.reqId !== undefined ? streams.get(p.reqId) : undefined
    if (!route || frames.get(route.rec.token) !== route.rec) return
    if (p.type === 'chunk') {
      post(route.rec, { type: 'event', event: 'net-chunk', reqId: route.reqId, text: p.text ?? '' })
    } else if (p.type === 'start') {
      post(route.rec, {
        type: 'event',
        event: 'net-head',
        reqId: route.reqId,
        status: p.status ?? 0,
        ok: p.ok === true,
        contentType: p.contentType ?? ''
      })
    }
    // end / error 不在这里转发：流末信息随 call 的 result 送达（见 dispatch net.stream）
  })
}

/** 沙箱帧构造：srcdoc 文档由宿主构造（bootstrap 属可信代码），插件代码经协议装载 */
function createFrame(
  manifest: PluginManifest,
  opts: { kind: FrameRecord['kind']; assignedPanel: string | null; token: string }
): FrameRecord {
  const el = document.createElement('iframe')
  el.setAttribute('sandbox', 'allow-scripts')
  el.className = opts.kind === 'panel' ? 'plugin-panel__frame' : 'plugin-frame--activation'
  el.setAttribute('title', manifest.name)
  const styles = manifest.styles
    ? `<link rel="stylesheet" href="turead-plugin://${manifest.id}/${manifest.styles}">`
    : ''
  const entry = `turead-plugin://${manifest.id}/${manifest.entry}`
  // CSP：script/style/img/font 只认插件协议件（+ data: 的字体/图）；connect-src 全禁——
  // 插件联网的唯一通道是桥（net 能力 → 主进程 https 代理）
  el.srcdoc =
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src turead-plugin:; style-src turead-plugin: 'unsafe-inline'; img-src turead-plugin: data:; font-src turead-plugin: data:; connect-src 'none'; form-action 'none'; base-uri 'none'">` +
    `${styles}` +
    `<style>html,body{height:100%;margin:0}body{font-family:var(--font-ui),system-ui,sans-serif;color:var(--text);background:transparent}#root{height:100%}</style>` +
    `</head><body><div id="root"></div>` +
    `<script type="module" src="turead-plugin://__host__/bridge.mjs?entry=${encodeURIComponent(entry)}&token=${encodeURIComponent(opts.token)}"></script>` +
    `</body></html>`

  const rec: FrameRecord = {
    token: opts.token,
    pluginId: manifest.id,
    pluginName: manifest.name,
    capabilities: manifest.capabilities,
    kind: opts.kind,
    assignedPanel: opts.assignedPanel,
    el,
    initSent: false,
    pending: new Map(),
    selUnsub: null,
    onPanel: null,
    onBoot: null,
    dispose(): void {
      if (frames.get(rec.token) !== rec) return
      frames.delete(rec.token)
      if (rec.selUnsub) {
        try {
          rec.selUnsub()
        } catch {
          /* 适配器已随书关闭——忽略 */
        }
        rec.selUnsub = null
      }
      for (const [scoped, route] of [...streams]) {
        if (route.rec === rec) streams.delete(scoped)
      }
      for (const p of rec.pending.values()) p.reject(new Error('插件已卸载'))
      rec.pending.clear()
      post(rec, { type: 'dispose' }) // 尽力通知：帧内 abort ctx.signal + 跑清理函数
      el.remove()
    }
  }
  frames.set(rec.token, rec)
  return rec
}

/** 激活帧的宿主容器（不可见；帧要活着完成 activate → 注册） */
function ensureActivationDock(): HTMLElement {
  let dock = document.getElementById('plugin-activation-dock')
  if (!dock) {
    dock = document.createElement('div')
    dock.id = 'plugin-activation-dock'
    dock.setAttribute('aria-hidden', 'true')
    dock.style.display = 'none'
    document.body.appendChild(dock)
  }
  return dock
}

interface InboundMessage {
  token?: string
  type?: string
  id?: number
  ok?: boolean
  value?: unknown
  error?: string
  ns?: string
  method?: string
  args?: unknown
  regType?: string
  descriptor?: PluginPanelDescriptor
  message?: string
  panelId?: string
  readerAvailable?: boolean
}

function handleMessage(ev: MessageEvent): void {
  const data = ev.data as InboundMessage | null
  if (!data || typeof data !== 'object' || typeof data.token !== 'string') return
  const rec = frames.get(data.token)
  if (!rec || ev.source !== rec.el.contentWindow) return // 来源与 token 双验（身份不信自报）

  switch (data.type) {
    case 'hello':
      if (!rec.initSent) {
        rec.initSent = true
        post(rec, {
          type: 'init',
          pluginId: rec.pluginId,
          name: rec.pluginName,
          capabilities: rec.capabilities,
          css: computeTokenCss()
        })
      }
      return
    case 'result': {
      const p = data.id !== undefined ? rec.pending.get(data.id) : undefined
      if (!p) return
      rec.pending.delete(data.id as number)
      if (data.ok === true) p.resolve(data.value)
      else p.reject(new Error(String(data.error ?? '宿主调用失败')))
      return
    }
    case 'register': {
      const d = data.descriptor
      if (data.regType !== 'panel' || !d || typeof d.id !== 'string' || typeof d.label !== 'string') {
        log(`插件 ${rec.pluginName} 注册了未知类型的贡献点，已忽略`)
        return
      }
      if (rec.kind === 'panel' && d.id !== rec.assignedPanel) {
        log(`插件 ${rec.pluginName} 在面板帧里注册了非本格的贡献点（${d.id}），已忽略`)
        return
      }
      rec.onPanel?.(d)
      return
    }
    case 'boot-ok':
      rec.onBoot?.(null)
      return
    case 'boot-error':
      rec.onBoot?.(String(data.message ?? '未知错误'))
      return
    case 'error-log':
      log(`插件 ${rec.pluginName}：${String(data.message ?? '').slice(0, 300)}`)
      return
    case 'call':
      void routeCall(rec, data.id as number, String(data.ns ?? ''), String(data.method ?? ''), data.args)
      return
    default:
      return
  }
}

function requireCapability(rec: FrameRecord, ns: string): PluginCapability | null {
  const required = capabilityForNamespace(ns)
  if (required === undefined) {
    log(`插件 ${rec.pluginName} 调用了未知调用面（${ns}），已拒绝`)
    throw new Error(`未知调用面：${ns}`)
  }
  if (required !== null && !rec.capabilities.includes(required)) {
    log(`插件 ${rec.pluginName} 越权调用 ${ns}（未授予能力 ${required}），已拒绝`)
    throw new Error(`未授予能力：${required}`)
  }
  return required
}

function requireReader(): PluginReaderContext {
  if (!services.reader) throw new Error('当前没有打开的书')
  return services.reader
}

async function dispatch(
  rec: FrameRecord,
  ns: string,
  method: string,
  args: Record<string, unknown>
): Promise<unknown> {
  requireCapability(rec, ns)
  const invoke = window.turead.invoke
  switch (`${ns}.${method}`) {
    case 'net.fetch':
      return await invoke(IPC.pluginsNetFetch, { url: args['url'], init: args['init'] })
    case 'net.stream': {
      // 分片路由：scoped reqId（帧内原始 reqId 不直接进主进程——帧不可信）
      const raw = typeof args['reqId'] === 'string' ? (args['reqId'] as string).slice(0, 32) : ''
      if (!raw) throw new Error('流式请求缺少 reqId')
      const scoped = `${rec.token}:${raw}`
      const head = await new Promise<{ status: number; ok: boolean; contentType: string }>(
        (resolve, reject) => {
          ensureChunkSub()
          let head: { status: number; ok: boolean; contentType: string } | null = null
          const off = window.turead.subscribe(IPC.pluginsNetFetchChunk, (payload) => {
            const p = payload as {
              reqId?: string
              type?: string
              status?: number
              ok?: boolean
              contentType?: string
              message?: string
            }
            if (p?.reqId !== scoped) return
            if (p.type === 'start') {
              head = { status: p.status ?? 0, ok: p.ok === true, contentType: p.contentType ?? '' }
            } else if (p.type === 'end') {
              off()
              streams.delete(scoped)
              resolve(head ?? { status: 0, ok: false, contentType: '' })
            } else if (p.type === 'error') {
              off()
              streams.delete(scoped)
              reject(new Error(String(p.message || '插件流式请求失败')))
            }
          })
          invoke(IPC.pluginsNetFetchStream, {
            url: args['url'],
            init: args['init'],
            reqId: scoped
          }).catch((err: unknown) => {
            off()
            streams.delete(scoped)
            reject(err as Error)
          })
        }
      )
      return head
    }
    case 'secrets.set':
      await invoke(IPC.pluginsSecretSet, {
        pluginId: rec.pluginId, // 归属恒取 broker 分配值（不信帧自报）
        name: args['name'],
        value: args['value']
      })
      return null
    case 'secrets.get':
      return await invoke(IPC.pluginsSecretGet, { pluginId: rec.pluginId, name: args['name'] })
    case 'secrets.delete':
      await invoke(IPC.pluginsSecretDelete, { pluginId: rec.pluginId, name: args['name'] })
      return null
    case 'storage.get': {
      const cfg =
        (await services.container?.store.getSetting<Record<string, unknown>>(
          `plugin:${rec.pluginId}`,
          {}
        )) ?? {}
      return (cfg[String(args['key'])] as unknown) ?? args['fallback']
    }
    case 'storage.set':
      await services.container?.store.patchSetting(`plugin:${rec.pluginId}`, {
        [String(args['key'])]: args['value']
      })
      return null
    case 'reader.snapshot':
      return requireReader().snapshot()
    case 'reader.getSelection': {
      if (!services.reader) return null // 无书 = 无选区（同 v1 null 口径，不抛）
      return await services.reader.getSelection()
    }
    case 'reader.subscribeSelection': {
      const ctx = requireReader()
      rec.selUnsub?.()
      rec.selUnsub = ctx.onSelectionChanged((sel) =>
        post(rec, { type: 'event', event: 'selection', payload: sel })
      )
      return true
    }
    case 'reader.unsubscribeSelection': {
      rec.selUnsub?.()
      rec.selUnsub = null
      return null
    }
    case 'reader.jumpToQuote': {
      await requireReader().jumpToQuote(
        String(args['exact'] ?? ''),
        args['chapterIndex'] as number | undefined
      )
      return null
    }
    case 'notes.list': {
      const snap = requireReader().snapshot()
      const notes = (await services.container?.store.listNotes(snap.editionId)) ?? []
      const view: PluginNoteView[] = notes.map((n: Note) => ({
        id: n.id,
        kind: n.kind,
        ...(n.color ? { color: n.color } : {}),
        body: n.body,
        excerpt: n.anchor?.norm?.quote?.exact ?? '',
        chapterIndex: n.anchor?.norm?.chapterIndex ?? 0,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt
      }))
      return { editionId: snap.editionId, title: snap.title, notes: view }
    }
    case 'docs.list':
      return await invoke(IPC.vaultList)
    case 'docs.read':
      return await invoke(IPC.vaultRead, { name: String(args['name'] ?? '') })
    case 'log.log':
      log(`[${rec.pluginName}] ${String(args['line'] ?? '').slice(0, 500)}`)
      return null
    default:
      throw new Error(`未知调用：${ns}.${method}`)
  }
}

async function routeCall(
  rec: FrameRecord,
  id: number,
  ns: string,
  method: string,
  rawArgs: unknown
): Promise<void> {
  if (!Number.isFinite(id) || rec.pending.has(id)) return
  const args = (rawArgs ?? {}) as Record<string, unknown>
  try {
    const value = await dispatch(rec, ns, method, args)
    post(rec, { type: 'result', id, ok: true, value })
  } catch (err) {
    post(rec, { type: 'result', id, ok: false, error: (err as Error).message })
  }
}

// ————— 对 runtime 的接口 —————

/** 装配：容器注入 + 全局监听（幂等；loadPlugins 时调一次） */
export function initBroker(container: ServiceContainer): void {
  services.container = container
  if (!messageBound && typeof window !== 'undefined') {
    messageBound = true
    window.addEventListener('message', handleMessage)
  }
  bindThemeObserver()
}

/** ReaderFeature 接线：当前书的阅读上下文（换书 = 换注册；无书 = null） */
export function setPluginReaderContext(ctx: PluginReaderContext | null): void {
  services.reader = ctx
}

/** 全部帧下线（loadPlugins 开头的全量清场） */
export function disposeAllFrames(): void {
  for (const rec of [...frames.values()]) rec.dispose()
  streams.clear()
}

/** 指定插件的帧下线（逐插件重载/卸载用） */
export function disposePluginFrames(pluginId: string): void {
  for (const rec of [...frames.values()]) {
    if (rec.pluginId === pluginId) rec.dispose()
  }
}

/**
 * 激活帧：隐藏装载插件入口 → activate(api) → 收贡献点注册 → 帧即下线
 * （激活是一次性的：注册表归宿主，模块图随帧销毁——不驻留内存，v1「旧模块图无法逐出」的解）。
 * 返回 `done`（含注册表或失败因）与手动 dispose（超时路径由调用方决定是否提前清）。
 */
export function runActivation(
  manifest: PluginManifest,
  timeoutMs = 10_000
): { done: Promise<ActivationResult>; dispose(): void } {
  const token = `t${++seqCounter}-${Math.random().toString(36).slice(2, 8)}`
  const rec = createFrame(manifest, { kind: 'activation', assignedPanel: null, token })
  const panels: PluginPanelDescriptor[] = []
  rec.onPanel = (d) => panels.push(d)
  ensureActivationDock().appendChild(rec.el)
  const done = new Promise<ActivationResult>((resolve) => {
    const timer = window.setTimeout(() => {
      rec.onBoot = null
      resolve({ ok: false, reason: 'timeout', message: `激活超时（${timeoutMs / 1000}s）` })
    }, timeoutMs)
    rec.onBoot = (err) => {
      window.clearTimeout(timer)
      rec.onBoot = null
      if (err) resolve({ ok: false, reason: 'error', message: err })
      else resolve({ ok: true, panels: [...panels] })
    }
  }).finally(() => rec.dispose())
  return { done, dispose: () => rec.dispose() }
}

/**
 * 面板帧：把插件格挂进宿主给的内容区（ReaderRail 的 attach 落点）。
 * 返回拆卸函数（卡片页收起 = 帧随宿主 DOM 卸载；插件状态经 api.storage 持久化，
 * 与 v1 mount/清理循环同语义）。boot 失败/帧内异常进日志（可见不静默）。
 */
export function attachPanelFrame(manifest: PluginManifest, panelId: string, host: HTMLElement): () => void {
  const token = `t${++seqCounter}-${Math.random().toString(36).slice(2, 8)}`
  const rec = createFrame(manifest, { kind: 'panel', assignedPanel: panelId, token })
  rec.onBoot = (err) => {
    if (err) {
      log(`插件 ${rec.pluginName}（${panelId}）加载失败：${err}`)
      return
    }
    // activate 同步注册（契约口径）：boot-ok 前注册必已送达（消息按序处理）→ 这里即发 mount。
    // readerAvailable 恒 true——插件格只活在打开的书上（ReaderFeature 有书才渲染卡片页）。
    post(rec, { type: 'mount', panelId, readerAvailable: true })
  }
  host.appendChild(rec.el)
  return () => rec.dispose()
}
