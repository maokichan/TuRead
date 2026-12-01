import { describeProbe, type ProbeResult, type ProbeOutcome } from '@shared/probeContract'

export interface ProbeSnapshot {
  name: string | null
  status: 'idle' | 'running' | ProbeResult['status']
  outcome: ProbeOutcome | null
  message: string
  startedAt: number | null
  finishedAt: number | null
}

/** Legacy probes are single-use async starters; only a terminal observation settles them. */
export function createProbeSession() {
  let state: ProbeSnapshot = { name: null, status: 'idle', outcome: null, message: '', startedAt: null, finishedAt: null }
  const snapshot = (): ProbeSnapshot => ({ ...state })
  return {
    snapshot,
    start(name: string, run: () => void): ProbeSnapshot {
      const definition = describeProbe(name)
      if (!definition) throw new Error(`Unknown probe: ${name}`)
      if (state.name === name) return snapshot()
      if (state.name !== null) throw new Error(`Probe session already used by ${state.name}; start a fresh isolated application`)
      state = { name, status: 'running', outcome: definition.outcome, message: 'Dispatched; awaiting terminal result', startedAt: Date.now(), finishedAt: null }
      try {
        run()
      } catch (error) {
        state = { ...state, status: 'error', message: String(error), finishedAt: Date.now() }
        throw error
      }
      return snapshot()
    },
    observe(result: ProbeResult): void {
      if (result.name !== state.name || !['passed', 'failed', 'completed', 'skipped', 'error'].includes(result.status)) return
      if (state.status === 'failed' || state.status === 'error') return
      if (state.status !== 'running' && result.status !== 'failed' && result.status !== 'error') return
      state = { ...state, status: result.status, message: result.message, finishedAt: result.finishedAt }
    }
  }
}

export const activeProbeSession = createProbeSession()
