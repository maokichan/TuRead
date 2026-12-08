/* @test-asset
{
  "id": "client.unit.probe-session",
  "kind": "regression",
  "target": [
    "client/src/renderer/src/dev/probeSession.ts",
    "client/src/shared/probeContract.ts"
  ],
  "proves": "Single-use dispatch waits for terminal evidence; diagnostic completion, skipped runs and unknown probes retain distinct meanings.",
  "excludes": "Actual Electron lifecycle, legacy assertions, paint timing and user-visible correctness.",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "When probe dispatch or result semantics change.",
  "exit": "When the shared probe session contract is retired or covered by a reliable replacement."
}
*/
import { describe, expect, it, vi } from 'vitest'
import { createProbeSession } from './probeSession'
import { parseLegacyProbeResult } from '@shared/probeContract'

describe('transitional probe session', () => {
  it('does not treat a void starter as successful completion or dispatch twice', () => {
    const session = createProbeSession()
    const start = vi.fn()
    expect(session.start('pdf-width', start).status).toBe('running')
    expect(session.start('pdf-width', start).status).toBe('running')
    expect(start).toHaveBeenCalledTimes(1)
    expect(() => session.start('note', start)).toThrow('fresh isolated')
  })
  it('unknown probes are rejected before running any product action', () => {
    const session = createProbeSession()
    const start = vi.fn()
    expect(() => session.start('typo', start)).toThrow('Unknown probe')
    expect(start).not.toHaveBeenCalled()
    expect(session.snapshot().status).toBe('idle')
  })
  it('only a matching terminal observation settles a run', () => {
    const session = createProbeSession()
    session.start('pdf-width', () => {})
    session.observe(parseLegacyProbeResult('note', '[TUREAD-TEST-OK] done')!)
    expect(session.snapshot().status).toBe('running')
    session.observe(parseLegacyProbeResult('pdf-width', '[TUREAD-TEST-OK] collected')!)
    expect(session.snapshot().status).toBe('completed')
    expect(session.snapshot().outcome).toBe('diagnostic')
  })
  it('reports synchronous dispatch failure and returns copied snapshots', () => {
    const session = createProbeSession()
    expect(() => session.start('note', () => { throw new Error('setup') })).toThrow('setup')
    const snapshot = session.snapshot()
    expect(snapshot.status).toBe('error')
    snapshot.message = 'changed'
    expect(session.snapshot().message).toContain('setup')
  })
  it('a matching late failure overrides success and remains sticky', () => {
    const session = createProbeSession()
    session.start('note', () => {})
    session.observe(parseLegacyProbeResult('note', '[TUREAD-TEST-OK] early')!)
    session.observe(parseLegacyProbeResult('note', '[TUREAD-TEST-FAIL] late')!)
    session.observe(parseLegacyProbeResult('note', '[TUREAD-TEST-OK] misleading')!)
    expect(session.snapshot().status).toBe('failed')
    expect(session.snapshot().message).toContain('late')
  })
})

describe('legacy result boundary', () => {
  it('distinguishes pass, completion, failure, skip and unknown program', () => {
    expect(parseLegacyProbeResult('note', '[TUREAD-TEST-OK] done')?.status).toBe('passed')
    expect(parseLegacyProbeResult('pdf-width', '[TUREAD-TEST-OK] done')?.status).toBe('completed')
    expect(parseLegacyProbeResult('note', '[TUREAD-TEST-SKIP] no fixture')?.status).toBe('skipped')
    expect(parseLegacyProbeResult('note', '[TUREAD-TEST-FAIL] failure')?.status).toBe('failed')
    expect(parseLegacyProbeResult('unknown', '[TUREAD-TEST-OK] done')?.status).toBe('error')
    expect(parseLegacyProbeResult('note', '[TUREAD-TEST-PROGRESS] step')).toBeNull()
  })
})
