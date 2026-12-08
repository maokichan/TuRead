import type { PaperWidthPresets } from '@core/domain/readerWidth'
const listeners = new Set<(presets: PaperWidthPresets) => void>()
export function subscribeReaderLayout(listener: (presets: PaperWidthPresets) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function publishReaderLayout(presets: PaperWidthPresets): void {
  listeners.forEach((fn) => fn(presets))
}
