/** Shared result interpretation for transitional probes; legacy completion never expands coverage. */
import definitions from './probes.json'
export type ProbeOutcome = 'assertion' | 'diagnostic'
export type ProbeStatus = 'passed' | 'failed' | 'completed' | 'skipped' | 'error'
export const PROBE_START_CHANNEL = 'dev:probe-start'
export const PROBE_RESULT_CHANNEL = 'dev:probe-result'

export type ProbeName = keyof typeof definitions
export const PROBE_DEFINITIONS = Object.entries(definitions).map(([name, definition]) => ({
  name: name as ProbeName,
  outcome: definition.outcome as ProbeOutcome,
  requiresBook: definition.requiresBook,
  resident: 'resident' in definition && definition.resident === true
}))

export interface ProbeResult {
  name: string
  outcome: ProbeOutcome
  status: ProbeStatus
  message: string
  finishedAt: number
}

export function describeProbe(name: string): (typeof PROBE_DEFINITIONS)[number] | undefined {
  return PROBE_DEFINITIONS.find((probe) => probe.name === name)
}

export function parseLegacyProbeResult(name: string, message: string): ProbeResult | null {
  const marker = /^\[TUREAD-TEST-(OK|FAIL|SKIP)\]/.exec(message)
  if (!marker) return null
  const definition = describeProbe(name)
  return {
    name,
    outcome: definition?.outcome ?? 'diagnostic',
    status: !definition ? 'error' : marker[1] === 'FAIL' ? 'failed' : marker[1] === 'SKIP' ? 'skipped' : definition.outcome === 'diagnostic' ? 'completed' : 'passed',
    message,
    finishedAt: Date.now()
  }
}
