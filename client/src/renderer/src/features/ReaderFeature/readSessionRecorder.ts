/**
 * 将聚焦阅读时长按段追加到 reading_sessions，并向顶栏发布累计时长。
 * 段保留开始时的 editionId，换书仍记原书；唯一写入口为 appendReadingSession。
 * 失焦、隐藏、离开阅读或退出时结段，不足十秒丢弃，每小时结段；每秒刷新只影响展示。
 * total_read_ms 含迁移旧账，按日统计来自会话明细，两者不能互相替代。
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
