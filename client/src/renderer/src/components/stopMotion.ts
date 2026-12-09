export function magneticStop(position: number, latched: number | null): { target: number; latched: number | null } {
  const raw = Math.max(0, Math.min(1, position))
  if (latched !== null && Math.abs(raw - latched) <= 0.12) return { target: latched, latched }
  const nearest = Math.round(raw * 2) / 2
  return Math.abs(raw - nearest) <= 0.07 ? { target: nearest, latched: nearest } : { target: raw, latched: null }
}

export function dampedStop(current: number, target: number, elapsedMs: number): number {
  return target + (current - target) * Math.exp(-Math.max(0, Math.min(64, elapsedMs)) / 38)
}
