import type { PaletteCommand } from '../components/commandFilter'

let commands: PaletteCommand[] = []
const listeners = new Set<() => void>()
export const libraryCommands = {
  get: (): PaletteCommand[] => commands,
  subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
  register(next: PaletteCommand[]): void { commands = next; for (const listener of listeners) listener() }
}

const recoveryListeners = new Set<(editionId: string) => void>()
export const libraryRecovery = {
  request(editionId: string): void { for (const listener of recoveryListeners) listener(editionId) },
  subscribe(listener: (editionId: string) => void): () => void {
    recoveryListeners.add(listener); return () => { recoveryListeners.delete(listener) }
  }
}
