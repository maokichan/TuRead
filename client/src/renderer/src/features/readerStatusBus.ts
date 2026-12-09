export interface ReaderStatus {
  editionId: string
  title: string
  position: string
  totalReadMs: number | null
}

let state: ReaderStatus | null = null
const listeners = new Set<() => void>()
const emit = (): void => { listeners.forEach((listener) => listener()) }

export const readerStatusBus = {
  getState: (): ReaderStatus | null => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  publish(value: Omit<ReaderStatus, 'totalReadMs'>): void {
    const totalReadMs = state?.editionId === value.editionId ? state.totalReadMs : null
    if (state?.editionId === value.editionId && state.title === value.title && state.position === value.position) return
    state = { ...value, totalReadMs }
    emit()
  },
  setTime(editionId: string, totalReadMs: number | null): void {
    if (totalReadMs !== null) totalReadMs = Math.floor(Math.max(0, totalReadMs) / 60_000) * 60_000
    if (state?.editionId !== editionId || state.totalReadMs === totalReadMs) return
    state = { ...state, totalReadMs }
    emit()
  },
  clear(editionId: string): void {
    if (state?.editionId !== editionId) return
    state = null
    emit()
  }
}
