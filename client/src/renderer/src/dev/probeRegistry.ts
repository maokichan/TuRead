import type { ServiceContainer } from '@core/container'
import type { FeatureHost } from '../features/types'
import { PROBE_DEFINITIONS, PROBE_START_CHANNEL, type ProbeName, type ProbeResult } from '@shared/probeContract'
import { activeProbeSession as session } from './probeSession'
import { runDevSelfCheck } from './selfCheck'
import { runReaderLayoutProbe } from './readerLayoutProbe'
import { runReaderStatusProbe } from './readerStatusProbe'
import { runPdfWidthProbe } from './pdfWidthProbe'
import { runLibraryProbe } from './libraryProbe'
import { runNoteProbe } from './noteProbe'
import { runLinkProbe } from './linkProbe'
import { runPdfNoteProbe } from './pdfNoteProbe'
import { runPdfBakeProbe } from './pdfBakeProbe'
import { runPdfFlashProbe } from './pdfFlashProbe'
import { runRoomProbe } from './roomProbe'
import { runRoomPeer } from './roomPeer'

const starters: Record<ProbeName, (container: ServiceContainer, host: FeatureHost) => void> = {
  'self-check': runDevSelfCheck,
  'reader-layout': runReaderLayoutProbe,
  'reader-status': runReaderStatusProbe,
  'pdf-width': runPdfWidthProbe,
  library: runLibraryProbe,
  note: runNoteProbe,
  link: runLinkProbe,
  'pdf-note': runPdfNoteProbe,
  'pdf-bake': runPdfBakeProbe,
  'pdf-flash': runPdfFlashProbe,
  room: runRoomProbe,
  'room-peer': runRoomPeer
}

export const getProbeState = session.snapshot
export const getProbeCapabilities = () => PROBE_DEFINITIONS.map((definition) => ({ ...definition, singleUse: true }))

export function observeProbeResult(value: unknown): void {
  if (!value || typeof value !== 'object') return
  const result = value as ProbeResult
  if (typeof result.name === 'string' && typeof result.status === 'string') session.observe(result)
}

export async function runRegisteredProbe(name: string, container: ServiceContainer, host: FeatureHost) {
  const definition = PROBE_DEFINITIONS.find((probe) => probe.name === name)
  if (!definition) throw new Error(`Unknown probe: ${name}`)
  if (!window.turead.development) throw new Error('Probe execution is development-only')
  if (definition.requiresBook && !window.turead.devBook) throw new Error(`${name} requires TUREAD_DEV_BOOK`)
  return session.start(name, () => {
    void window.turead.invoke(PROBE_START_CHANNEL, { name }).then(() => {
      starters[definition.name](container, host)
    }).catch((error) => {
      session.observe({ name, outcome: definition.outcome, status: 'error', message: String(error), finishedAt: Date.now() })
      console.error(`[TUREAD-TEST-FAIL] ${String(error)}`)
    })
  })
}
