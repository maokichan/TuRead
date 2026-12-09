import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { readerStatusBus } from '../features/readerStatusBus'

export function readingDurationText(ms: number | null): string {
  if (ms === null) return '累計時長暫不可用'
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (!minutes) return '累計已讀不足 1 分鐘'
  const hours = Math.floor(minutes / 60)
  return `累計已讀 ${hours ? `${hours} 小時${minutes % 60 ? ` ${minutes % 60} 分鐘` : ''}` : `${minutes} 分鐘`}`
}

export function ReaderStatusBanner(): React.JSX.Element | null {
  const status = useSyncExternalStore(readerStatusBus.subscribe, readerStatusBus.getState)
  const box = useRef<HTMLDivElement | null>(null)
  const item = useRef<HTMLSpanElement | null>(null)
  useLayoutEffect(() => {
    if (!box.current || !item.current) return
    const root = box.current
    const text = item.current
    const measure = (): void => {
      root.style.setProperty('--reader-status-min', `${root.clientWidth}px`)
      root.style.setProperty('--dur-reading-banner', `${Math.max(root.clientWidth, text.scrollWidth) / 22}s`)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    observer.observe(text)
    measure()
    return () => observer.disconnect()
  }, [status !== null])
  if (!status) return null
  const text = `${status.title}　·　${status.position}　·　${readingDurationText(status.totalReadMs)}`
  return (
    <div ref={box} className="reader-status-banner" role="status" tabIndex={0} aria-label={text} aria-live="off" title={text} data-edition-id={status.editionId}>
      <div className="reader-status-banner__track" aria-hidden="true">
        <span ref={item} className="reader-status-banner__item">{text}</span>
        <span className="reader-status-banner__item">{text}</span>
      </div>
    </div>
  )
}
