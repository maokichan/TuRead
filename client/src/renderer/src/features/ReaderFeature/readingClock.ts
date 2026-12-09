interface Segment { editionId: string; start: number }
interface Total { baseline: number | null; accepted: number }

export function createReadingClock() {
  const totals = new Map<string, Total>()
  let segment: Segment | null = null
  return {
    track(id: string): boolean {
      if (totals.has(id)) return false
      totals.set(id, { baseline: null, accepted: 0 })
      return true
    },
    setBaseline(id: string, total: number): void {
      const entry = totals.get(id)
      if (entry) entry.baseline = Number.isFinite(total) ? Math.max(0, total) : 0
    },
    start(id: string, now: number): void {
      if (!segment) segment = { editionId: id, start: now }
    },
    current(): Readonly<Segment> | null { return segment },
    finish(now: number) {
      const previous = segment
      segment = null
      if (!previous) return null
      const durationMs = Math.max(0, now - previous.start)
      if (durationMs < 10_000) return null
      totals.get(previous.editionId)!.accepted += durationMs
      return { editionId: previous.editionId, startedAt: previous.start, endedAt: now, durationMs }
    },
    total(id: string, now: number): number | null {
      const entry = totals.get(id)
      if (entry?.baseline == null) return null
      const live = segment?.editionId === id ? Math.max(0, now - segment.start) : 0
      return entry.baseline + entry.accepted + live
    }
  }
}
