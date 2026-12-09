export function createHeldKeys(release: (intent: string) => void) {
  const keys = new Map<string, string>()
  return {
    press(key: string, intent: string): boolean {
      if (keys.has(key)) return false
      const active = [...keys.values()].includes(intent)
      keys.set(key, intent)
      return !active
    },
    lift(key: string): void {
      const intent = keys.get(key)
      keys.delete(key)
      if (intent && ![...keys.values()].includes(intent)) release(intent)
    },
    clear(): void {
      const active = new Set(keys.values())
      keys.clear()
      active.forEach((intent) => release(intent))
    }
  }
}
