/**
 * dev 调试桥（`window.tureadDev`）——把渲染层的**正式 API 面**（ServiceContainer）挂到 window，
 * 供控制台 / CDP / 探针调试。**不是新造一层**：container 就是渲染层唯一的 API 面
 * （ports/usecases，见 core/container.ts），它此前只住在 React 闭包里（AppShell useMemo），
 * 控制台够不到——调试只能 CDP 刨 DOM / 坐标点击 / 翻 fileLog。
 *
 * 门控：仅主进程确认的未打包开发窗口挂载，普通开发启动也可查询；打包产物不挂载。
 * 动作全部复用真实管线：导入走 ImportQueue（网格刷新事件照发，不绕过）、主题走
 * patchSetting + applyDataThemeResolved（与 SettingsFeature 同口径）——不开任何产品内
 * 不存在的捷径，调试看到的路径就是用户路径。
 */
import type { ServiceContainer } from '@core/container'
import { toneOf, modeOf, type ResolvedTheme, type ThemePreference } from '@core/domain/theme'
import type { FeatureHost } from '../features/types'
import { applyDataThemeResolved } from '../components/themeTransition'
import { getLogs } from '../features/logStore'
import { readerParamsBus } from '../features/readerParamsBus'
import type { TureadDevBridge } from './debugBridgeTypes'
import type { DevUiState } from './debugBridgeTypes'
import { PROBE_DEFINITIONS, PROBE_RESULT_CHANNEL, type ProbeResult } from '@shared/probeContract'
import { activeProbeSession } from './probeSession'

export type { TureadDevBridge } from './debugBridgeTypes'

/** The main process provides this flag only to unpackaged development windows. */
export function debugBridgeGate(): boolean {
  return window.turead.development === true
}

/** 挂载调试桥（幂等：已挂载不重挂）；未过门控 = 无操作 */
export function mountDebugBridge(container: ServiceContainer, host: FeatureHost, readUiState: () => DevUiState = () => ({ activeFeature: 'library', readerBookId: null, readerClosing: false, readerTabs: [] })): () => void {
  if (!debugBridgeGate() || window.tureadDev) return () => {}
  const unsubscribe = window.turead.subscribe(PROBE_RESULT_CHANNEL, (value) => {
    if (value && typeof value === 'object') activeProbeSession.observe(value as ProbeResult)
  })
  const bridge: TureadDevBridge = {
    container,
    async openBook(filePath: string): Promise<string> {
      const { currentId: libraryId } = await container.store.listLibraries()
      const ids: string[] = []
      const offImported = container.imports.on('imported', (edition) => {
        ids.push(edition.id)
      })
      const done = new Promise<void>((resolve) => container.imports.on('done', () => resolve()))
      container.imports.enqueue([filePath], libraryId)
      await done
      offImported()
      const id = ids[ids.length - 1]
      if (!id) throw new Error('[tureadDev] 导入完成但无 edition id（检查文件格式与路径）')
      return id
    },
    openReader(editionId: string): void {
      host.openReader(editionId)
    },
    closeReader(): void {
      host.closeReader()
    },
    navigate(feature): void {
      host.navigate(feature)
    },
    getUiState: () => {
      const state = readUiState()
      return { ...state, readerTabs: [...state.readerTabs] }
    },
    probes: {
      list: () => PROBE_DEFINITIONS.map((definition) => ({ ...definition, singleUse: true })),
      state: activeProbeSession.snapshot,
      run: async (name) => (await import('./probeRegistry')).runRegisteredProbe(name, container, host)
    },
    setReaderParams(patch: Record<string, unknown>): boolean {
      // 真实管线（readerParamsBus 登记 = ReaderFeature.changeParams）；无注册 = 未开书
      return readerParamsBus.apply(patch)
    },
    async setTheme(resolved: ResolvedTheme): Promise<void> {
      const pref: ThemePreference = { tone: toneOf(resolved), mode: modeOf(resolved) }
      await container.store.patchSetting('appearance', { theme: pref })
      applyDataThemeResolved(resolved)
      // 正文同步（真实管线另一半）：data-theme 不会自动跟上 iframe（features/reader.md「主题注入」）
      await container.render.applyTheme(resolved)
    },
    getReaderState() {
      const book = container.render.getOpenBook()
      return {
        bookId: book?.id ?? null,
        format: book?.format ?? null,
        theme: document.documentElement.getAttribute('data-theme') ?? '',
        position: container.render.getPosition(),
        chapterCount: container.render.getChapter().length
      }
    },
    getLogs: () => getLogs()
  }
  window.tureadDev = bridge
  console.warn('[dev] 调试桥已挂载：window.tureadDev（container 全量 + openBook/openReader/setTheme/getReaderState/getLogs）')
  return () => {
    unsubscribe()
    if (window.tureadDev === bridge) delete window.tureadDev
  }
}
