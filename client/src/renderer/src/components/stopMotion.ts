export function magneticStop(position: number, latched: number): { target: number; latched: number } {
  const raw = Math.max(0, Math.min(1, position))
  // 推过相邻档距的 70% 才换档；中间路程只牵动当前档，不自由追赶鼠标。
  while (raw - latched >= 0.35 && latched < 1) latched += 0.5
  while (latched - raw >= 0.35 && latched > 0) latched -= 0.5
  const offset = 0.045 * Math.tanh((raw - latched) / 0.16)
  return { target: Math.max(0, Math.min(1, latched + offset)), latched }
}

export function dampedStop(current: number, target: number, elapsedMs: number): number {
  return target + (current - target) * Math.exp(-Math.max(0, Math.min(64, elapsedMs)) / 110)
}
