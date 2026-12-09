/**
 * 阅读会话记录器：
 * 把"阅读态里实际盯着正文的时长"按**会话段**写进 `reading_sessions`（经 appendReadingSession，
 * 时长累加的唯一写入口）。本文件 = 那条写入路径。
 *
 * **口径**：
 * - 累计范围 = 阅读态（阅读器激活且开着书）；
 * - **失焦暂停**：窗口 blur → 结段落笔，focus → 开新段；
 * - **边界落笔**（展示每秒刷新，不额外心跳写库）：失焦 / 换书 / 关标签退阅读器 / 退 app（pagehide + beforeunload +
 *   visibilitychange hidden 三重兜底）四处各记一笔；单段超 1h 强制结段（防悬挂）；
 * - **<10s 丢弃**：误开不算；
 * - 落笔 = append-only，幂等安全（StrictMode 双挂载多 flush 一次只是把同一段拆两行，总和不变）。
 *
 * ⚠ **段携带自己的 edition 快照**（`Segment.editionId`）：flush 记**开段时刻**的账。
 * 不能读"当前 ref"——ref 在渲染期先更新、effect 清理后跑，换书/离开阅读器时 flush 会把
 * 旧段记到新书名下或因 enabled 已变被静默丢弃。
 * invoke 的请求在 send 时即入主进程管道，渲染层随后被拆不回滚主进程侧写入 —— 退 app 路径成立。
 *
 * 数据事实：贡献图（按日聚合）只有从这里开始才有形状；迁移旧账只存在于
 * `reading_state.total_read_ms` 投影（Top 榜的数据源），两者口径不同。
 */
import { useEffect, useRef } from 'react'
import type { ServiceContainer } from '@core/container'
import { createReadingClock } from './readingClock'

const MAX_SEGMENT_MS = 3_600_000

export function useReadSessionRecorder(
  container: ServiceContainer,
  enabled: boolean,
  editionId: string | null,
  onTime?: (editionId: string, totalReadMs: number | null) => void
): void {
  const clock = useRef(createReadingClock()).current
  const callback = useRef(onTime)
  callback.current = onTime

  useEffect(() => {
    if (!editionId || !enabled) return
    let disposed = false
    const publish = (): void => { if (!disposed) callback.current?.(editionId, clock.total(editionId, Date.now())) }
    // 首次读累计投影在任何本地段写入前发出；返回旧书时复用本地累计，避免重复加账。
    if (clock.track(editionId)) {
      void container.store.getReadingState(editionId).then((state) => {
        clock.setBaseline(editionId, state?.totalReadMs ?? 0)
        publish()
      }).catch((error) => console.error('[reading-clock] 读取累计时长失败', error))
    }
    const flush = (): void => {
      const segment = clock.finish(Date.now())
      if (segment) void container.store.appendReadingSession(segment).catch((error) => console.error('[reading-clock] 保存阅读时长失败', error))
      publish()
    }
    const start = (): void => {
      if (document.visibilityState === 'hidden' || !document.hasFocus()) return
      clock.start(editionId, Date.now())
      publish()
    }
    const onBlur = (): void => { if (!document.hasFocus()) flush() }
    const onVisibility = (): void => { if (document.hidden) flush(); else start() }
    start()
    const timer = window.setInterval(() => {
      const segment = clock.current()
      if (segment && Date.now() - segment.start >= MAX_SEGMENT_MS) { flush(); start() }
      publish()
    }, 1000)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', start)
    window.addEventListener('pagehide', flush)
    window.addEventListener('beforeunload', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', start)
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('beforeunload', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [container, enabled, editionId, clock])
}
