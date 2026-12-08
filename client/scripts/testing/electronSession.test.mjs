/* @test-asset
{
  "id": "runtime.log-session-tests",
  "kind": "governance",
  "target": [
    "client/scripts/testing/electronSession.mjs"
  ],
  "proves": "验证匹配日志终态、失败优先及进程早退和取消退出",
  "excludes": "只验证所属机制，不证明产品体验或全部测试覆盖充分",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "governance-unit",
  "review": "对应机制、接口或结果约定变化时",
  "exit": "被保留同等故障检测能力的检查替代时"
}
*/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readTerminalResult, waitForProbeLog } from './electronSession.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

function logFixture() {
  const userData = mkdtempSync(resolve(ROOT, 'logs-probe-test-'))
  mkdirSync(resolve(userData, 'logs'))
  const controller = new AbortController()
  return {
    userData, signal: controller.signal, controller,
    application: { process: () => ({ exitCode: null, signalCode: null }) },
    write: (text) => writeFileSync(resolve(userData, 'logs/app.jsonl'), text),
    dispose: () => { controller.abort(); rmSync(userData, { recursive: true, force: true }) }
  }
}
const probeRecord = (status, extra = {}) => JSON.stringify({ scope: 'probe:library', msg: JSON.stringify({ name: 'library', outcome: 'assertion', status, message: 'fixture', finishedAt: 1, ...extra }) }) + '\n'

test('日志验收排除其他探针、错误用途和未完成 JSON 行', async () => {
  const session = logFixture()
  try {
    session.write(probeRecord('passed', { name: 'note' }) + probeRecord('passed', { outcome: 'diagnostic' }) + probeRecord('passed').trimEnd())
    assert.equal(await readTerminalResult(session, { name: 'library', outcome: 'assertion' }), null)
    session.write(probeRecord('passed'))
    assert.equal((await waitForProbeLog(session, { name: 'library', outcome: 'assertion' })).status, 'passed')
  } finally { session.dispose() }
})

test('日志中的失败不会被迟到的成功覆盖', async () => {
  const session = logFixture()
  try {
    session.write(probeRecord('failed') + probeRecord('passed'))
    assert.equal((await readTerminalResult(session, { name: 'library', outcome: 'assertion' })).status, 'failed')
  } finally { session.dispose() }
})

test('进程早退、取消及无终态超时不能冒充探针通过', async () => {
  const session = logFixture()
  try {
    session.application.process = () => ({ exitCode: 0, signalCode: null })
    await assert.rejects(waitForProbeLog(session, { name: 'library', outcome: 'assertion' }), /without a matching terminal/)
    session.application.process = () => ({ exitCode: null, signalCode: null })
    const timer = setTimeout(() => session.controller.abort(new Error('fixture deadline')), 20)
    try { await assert.rejects(waitForProbeLog(session, { name: 'library', outcome: 'assertion' }), /abort/i) }
    finally { clearTimeout(timer) }
  } finally { session.dispose() }
})
