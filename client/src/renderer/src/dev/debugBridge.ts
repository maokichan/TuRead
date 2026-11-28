/**
 * dev 调试桥（`window.tureadDev`）——把渲染层的**正式 API 面**（ServiceContainer）挂到 window，
 * 供控制台 / CDP / 探针调试。**不是新造一层**：container 就是渲染层唯一的 API 面
 * （ports/usecases，见 core/container.ts），它此前只住在 React 闭包里（AppShell useMemo），
 * 控制台够不到——调试只能 CDP 刨 DOM / 坐标点击 / 翻 fileLog。
 *
 * 门控（用户裁定：仅开发态挂载）：`window.turead.devBook || devProbe` 在场才挂
 * （与 main 探针态同一「开发态」定义，argv 被动形态）——打包产物永不挂载，安全面零增量。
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

export type { TureadDevBridge } from './debugBridgeTypes'

/** 门控：开发态（devBook/devProbe 任一在场）才挂载 */
export function debugBridgeGate(): boolean {
  return Boolean(window.turead.devBook || window.turead.devProbe)
}

/** 挂载调试桥（幂等：已挂载不重挂）；未过门控 = 无操作 */
export function mountDebugBridge(container: ServiceContainer, host: FeatureHost): void {
  if (!debugBridgeGate()) return
  if (window.tureadDev) return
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
}
