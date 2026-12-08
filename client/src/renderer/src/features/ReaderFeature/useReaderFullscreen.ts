/** Window fullscreen persists across feature navigation. The reading preference only requests entry. */
import { useEffect, useRef, useState } from 'react'
import type { ServiceContainer } from '@core/container'
import type { FeatureId } from '../types'
import { IPC } from '@shared/ipc'
export function useReaderFullscreen({ container, activeFeature, readerBookId }: {
  container: ServiceContainer; activeFeature: FeatureId; readerBookId: string | null
}): { fullscreen: boolean } {
  const [fullscreen, setFullscreen] = useState(false)
  const wasReading = useRef(false)
  useEffect(() => window.turead.subscribe(IPC.winFullScreenChanged, (value) => setFullscreen(value === true)), [])
  useEffect(() => {
    const reading = activeFeature === 'reader' && Boolean(readerBookId)
    const entering = reading && !wasReading.current
    wasReading.current = reading
    let cancelled = false
    if (entering) {
      void container.store.getSetting<{ readerFullscreen?: boolean }>('appearance', {}).then((cfg) => {
        if (!cancelled && cfg.readerFullscreen === true) void window.turead.invoke(IPC.winSetFullScreen, true)
      })
    }
    return () => { cancelled = true }
  }, [container, activeFeature, readerBookId])
  return { fullscreen }
}
