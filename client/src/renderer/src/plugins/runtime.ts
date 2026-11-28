/**
 * 插件运行时（渲染层外壳模块）—— 契约 = `client/plugins/plugins.md`（v2），功能 = FEATURES §13。
 *
 * 与 `roomSession` / `logStore` 同一先例：**模块级单例 + 订阅**（不进 ServiceContainer、
 * 不进 React Context）。v2 沙箱模型下本模块只管**清单与注册表**：
 * ① 拉清单（`plugins:list`，主进程扫描 + manifest 校验[含 contract 断代]）→ 读启用状态；
 * ② 逐插件**激活帧**（broker 隐藏沙箱 iframe：activate(api) → 贡献点注册收集）→ 注册表；
 * ③ 面板格 `attach` 交给 ReaderRail——打开卡片页时 broker 再起**面板帧**（同入口、只认本格）。
 * 帧间通信/能力门/服务路由全在 broker（本模块不做安全裁决）。
 *
 * 渲染权在宿主：插件只拿到面板帧里的 #root（几何/页签/开合/滚动外壳都在 ReaderRail/宿主样式层）。
 */
import { useSyncExternalStore } from 'react'
import { IPC } from '@shared/ipc'
import type { PluginCapability, PluginManifest } from '@shared/plugin'
import type { ServiceContainer } from '@core/container'
import {
  attachPanelFrame,
  disposeAllFrames,
  disposePluginFrames,
  initBroker,
  runActivation,
  type PluginPanelDescriptor
} from './broker'
import { pushLog } from '../features/logStore'

/** 右欄卡片页的插件格（ReaderRail 消费；attach = broker 面板帧的挂/拆） */
export interface RailPluginPanel {
  key: `plugin:${string}`
  label: string
  title?: string
  /** true = 进房间时让位（该格被房间聊天占用，用户已定 AI 与聊天互斥） */
  hideWhenInRoom?: boolean
  /** v2：宿主把沙箱 iframe 挂进内容区；返回拆卸函数（卡片页收起/禁用/卸载时调） */
  attach: (el: HTMLElement) => () => void
}

/** 设置页「插件」分组的一行 */
export interface InstalledPluginInfo {
  id: string
  name: string
  version: string
  description?: string
  /** 授予的能力清单（授权面——设置页明示；零能力插件 = 空数组） */
  capabilities: PluginCapability[]
  enabled: boolean
  /** 该插件激活失败的原因（可见不静默） */
  error?: string
}

interface PluginState {
  status: 'loading' | 'ready'
  /** 已注册的插件格（按激活序；页签序 = 參數 → 聊天 → 插件格） */
  panels: RailPluginPanel[]
  /** 已安装清单（含被禁用的——设置页要显示开关） */
  installed: InstalledPluginInfo[]
  /** 整体失败（如 IPC 异常）——设置页可见 */
  error?: string
}

let state: PluginState = { status: 'loading', panels: [], installed: [] }
const listeners = new Set<() => void>()

function setState(next: PluginState): void {
  state = next
  for (const fn of listeners) fn()
}

export function subscribePlugins(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getPluginState(): PluginState {
  return state
}

export function usePluginState(): PluginState {
  return useSyncExternalStore(subscribePlugins, getPluginState)
}

/** 阅读器右欄消费：已启用的插件面板格 */
export function usePluginPanels(): RailPluginPanel[] {
  return usePluginState().panels
}

/** 单插件激活（沙箱帧）→ 面板注册表。失败 = 可见错误，不静默、不连坐其余插件 */
async function activateOne(
  manifest: PluginManifest,
  container: ServiceContainer
): Promise<RailPluginPanel[]> {
  const { done } = runActivation(manifest)
  const result = await done
  if (!result.ok) {
    throw new Error(result.message ?? '激活失败')
  }
  return result.panels.map((d: PluginPanelDescriptor) => ({
    key: `plugin:${manifest.id}:${d.id}` as const,
    label: d.label,
    title: d.title ?? d.label,
    hideWhenInRoom: d.hideWhenInRoom === true,
    attach: (el: HTMLElement) => attachPanelFrame(manifest, d.id, el)
  }))
}

/** 加载（或禁用切换/安装后重载）全部插件。AppShell 挂载时调一次；设置页操作后再调 */
export async function loadPlugins(container: ServiceContainer): Promise<void> {
  initBroker(container)
  disposeAllFrames()
  setState({ status: 'loading', panels: [], installed: [] })
  let list: PluginManifest[]
  try {
    list = (await window.turead.invoke(IPC.pluginsList)) as PluginManifest[]
  } catch (err) {
    const message = (err as Error).message
    pushLog(`插件清单读取失败：${message}`)
    setState({ status: 'ready', panels: [], installed: [], error: message })
    return
  }
  const cfg = await container.store.getSetting<{ enabled?: Record<string, boolean> }>('plugins', {})
  const panels: RailPluginPanel[] = []
  const installed: InstalledPluginInfo[] = []
  for (const manifest of list) {
    const enabled = cfg.enabled?.[manifest.id] !== false // 缺省启用
    installed.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      capabilities: manifest.capabilities as PluginCapability[],
      enabled
    })
    if (!enabled) continue
    try {
      const pluginPanels = await activateOne(manifest, container)
      panels.push(...pluginPanels)
      pushLog(
        `插件已啟用：${manifest.name} v${manifest.version}（能力：${
          manifest.capabilities.length > 0 ? manifest.capabilities.join(' ') : '—'
        }）`
      )
    } catch (err) {
      const message = (err as Error).message
      const row = installed.find((i) => i.id === manifest.id)
      if (row) row.error = message
      pushLog(`插件 ${manifest.name} 加载失败：${message}`)
    }
  }
  setState({ status: 'ready', panels, installed })
}

/** 设置页切换启用/禁用：落库后重载运行时（禁用 = 不激活，激活中的面板随重载消失） */
export async function setPluginEnabled(
  container: ServiceContainer,
  id: string,
  enabled: boolean
): Promise<void> {
  const cfg = await container.store.getSetting<{ enabled?: Record<string, boolean> }>('plugins', {})
  await container.store.patchSetting('plugins', { enabled: { ...cfg.enabled, [id]: enabled } })
  await loadPlugins(container)
}

/**
 * 逐插件重载（设置页动作；v2 起为廉价操作——模块图住在沙箱帧里，帧销毁 = 模块图逐出，
 * v1「旧模块图驻留到窗口重开」的代价退役）。只动本插件帧，其余格不受牵连。
 */
export async function reloadPlugin(container: ServiceContainer, id: string): Promise<void> {
  disposePluginFrames(id)
  const list = (await window.turead.invoke(IPC.pluginsList)) as PluginManifest[]
  const manifest = list.find((m) => m.id === id)
  if (!manifest) return
  const cfg = await container.store.getSetting<{ enabled?: Record<string, boolean> }>('plugins', {})
  if (cfg.enabled?.[id] === false) return
  const panels = [...state.panels.filter((p) => !p.key.startsWith(`plugin:${id}:`))]
  const installed = state.installed.map((i) =>
    i.id === id ? { ...i, error: undefined } : i
  )
  try {
    const fresh = await activateOne(manifest, container)
    panels.push(...fresh)
    pushLog(`插件已重新載入：${manifest.name} v${manifest.version}`)
  } catch (err) {
    const row = installed.find((i) => i.id === id)
    if (row) row.error = (err as Error).message
    pushLog(`插件 ${manifest.name} 重载失败：${(err as Error).message}`)
  }
  setState({ ...state, panels, installed })
}

/**
 * 设置页卸载（plugins.md §4）：文件删除在主进程（目录围栏）；数据清理在这——启用清单摘除
 * 该件（卸载隐含禁用）、`plugin:<id>` 与 `plugin-secret:<id>:*` 走 store
 * （v2 起有按前缀删键原语，v1 的「密文清不掉」偏差已补齐）。卸载即全量重载（同启停口径）。
 */
export async function uninstallPlugin(container: ServiceContainer, id: string): Promise<void> {
  try {
    await window.turead.invoke(IPC.pluginsUninstall, { id })
  } catch (err) {
    pushLog(`插件卸载失败：${(err as Error).message}`) // 可见不静默，不重载
    return
  }
  const cfg = await container.store.getSetting<{ enabled?: Record<string, boolean> }>('plugins', {})
  const enabled = { ...cfg.enabled }
  delete enabled[id]
  await container.store.patchSetting('plugins', { enabled })
  await container.store.setSetting(`plugin:${id}`, null)
  // 密文键按前缀清（id 不含 `:`，前缀自含边界不会误伤其他插件）
  await container.store.deleteSettingsByPrefix(`plugin-secret:${id}:`)
  await loadPlugins(container)
}

/**
 * 设置页安装（生命周期，plugins.md §4）：唯一产品获取管道 = 本地 zip 导入。对话框收在主进程
 * （渲染层零参数零路径，同信任边界）。取消静默返回；成功全量重载（同启停口径）；
 * 失败可见不静默（错误原样交调用方展示，不重载）。
 */
export async function installPlugin(container: ServiceContainer): Promise<{
  cancelled?: boolean
  error?: string
}> {
  let result: unknown
  try {
    result = await window.turead.invoke(IPC.pluginsInstallZip)
  } catch (err) {
    const message = (err as Error).message
    pushLog(`插件安装失败：${message}`)
    return { error: message }
  }
  if (result === null || result === undefined) return { cancelled: true }
  await loadPlugins(container)
  return {}
}
