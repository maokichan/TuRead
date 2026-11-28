/**
 * dev 调试桥的类型面（独立类型模块——env.d.ts 的 Window 增补要引用它，
 * 与实现模块分文件避免声明循环）。机制与门控见 debugBridge.ts。
 */
import type { ServiceContainer } from '@core/container'
import type { ResolvedTheme } from '@core/domain/theme'

export interface TureadDevBridge {
  /** 渲染层正式 API 面（ports/usecases）全量引用——调试即调既有 API */
  container: ServiceContainer
  /** 导入书（走真实 ImportQueue——网格刷新事件照发，不绕过）→ 返回 editionId */
  openBook(filePath: string): Promise<string>
  /** 打开阅读器（host 真实路径） */
  openReader(editionId: string): void
  /** 关当前标签（host 真实路径） */
  closeReader(): void
  /**
   * 经 ReaderFeature 的真实 changeParams 应用一个阅读参数补丁（readerParamsBus 登记；
   * 应用 + 落库 + 重开编排全走产品管线）。PDF 缩放等"所有权在参数面板"的量，绕过面板
   * 直改 CSS 变量会被重开重置——探针驱动缩放必须走这里。返回 false = 无注册（未开书）。
   */
  setReaderParams(patch: Record<string, unknown>): boolean
  /** 主题（真实管线：落库 appearance.theme + applyDataThemeResolved） */
  setTheme(resolved: ResolvedTheme): Promise<void>
  /** 阅读器状态快照（调试断言用；同步 = 适配器权威值） */
  getReaderState(): {
    bookId: string | null
    format: string | null
    theme: string
    position: ReturnType<ServiceContainer['render']['getPosition']>
    chapterCount: number
  }
  /** 应用内诊断日志尾部（logStore） */
  getLogs(): string[]
}
