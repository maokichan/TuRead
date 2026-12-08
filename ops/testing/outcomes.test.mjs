/* @test-asset
{
  "id": "ops.outcome-tests",
  "kind": "governance",
  "target": [
    "ops/testing/outcomes.mjs"
  ],
  "proves": "拒绝空结果、错误用途、缺终态及被后续成功覆盖的失败",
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
import { assess } from './outcomes.mjs'

test('结果协议拒绝零用例、全跳过、丢失报告和诊断冒充通过', () => {
  const execution = { code: 0, stdout: '', stderr: '' }, runner = { protocol: 'vitest', outcome: 'assertion' }
  const report = (patch) => ({ numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, success: true, ...patch })
  assert.equal(assess(runner, execution).status, 'environment-error')
  assert.equal(assess(runner, execution, report({ numTotalTests: 0, numPassedTests: 0 })).status, 'environment-error')
  assert.equal(assess(runner, execution, report({ numPassedTests: 0, numPendingTests: 2 })).status, 'skipped')
  assert.equal(assess(runner, execution, report({})).status, 'passed')
  assert.equal(assess(runner, execution, report({ numPassedTests: 1 })).status, 'environment-error')
  assert.equal(assess({ protocol: 'go' }, execution).status, 'environment-error')
  assert.equal(assess({ protocol: 'node' }, execution).status, 'environment-error')
  assert.equal(assess({ protocol: 'exit', outcome: 'diagnostic' }, execution).status, 'diagnostic-complete')
})

test('Node 与 Go 计数不能代替完整终止事件', () => {
  const tap = '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 1.2\n'
  assert.equal(assess({ protocol: 'node' }, { code: 0, stdout: tap }).status, 'passed')
  assert.equal(assess({ protocol: 'node' }, { code: 0, stdout: '# tests 1\n' }).status, 'environment-error')
  assert.equal(assess({ protocol: 'node' }, { code: 0, stdout: tap.replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1') }).status, 'skipped')
  assert.equal(assess({ protocol: 'node' }, { code: 0, stdout: tap.replace('# pass 1', '# pass 0').replace('# fail 0', '# fail 1') }).status, 'failed')
  const events = [{ Package: 'p', Test: 'TestOne', Action: 'run' }, { Package: 'p', Test: 'TestOne', Action: 'pass' }, { Package: 'p', Action: 'pass' }]
  const go = (values) => assess({ protocol: 'go' }, { code: 0, stdout: values.map((item) => JSON.stringify(item)).join('\n') }).status
  assert.equal(go(events), 'passed')
  assert.equal(go(events.slice(0, 1)), 'environment-error')
  assert.equal(go(events.slice(0, 2)), 'environment-error')
  assert.equal(go(events.map((event) => event.Test && event.Action === 'pass' ? { ...event, Action: 'skip' } : event)), 'skipped')
})

test('JSON 探针保留诊断、跳过、故障与清理错误边界', () => {
  const runner = { protocol: 'probe-json', outcome: 'assertion' }
  const run = (result, code = 0, chosen = runner) => assess(chosen, { code, stdout: JSON.stringify(result) }).status
  assert.equal(run({ status: 'passed', outcome: 'assertion' }), 'passed')
  assert.equal(run({ status: 'completed', outcome: 'diagnostic' }), 'environment-error')
  assert.equal(run({ status: 'completed', outcome: 'diagnostic' }, 0, { ...runner, outcome: 'diagnostic' }), 'diagnostic-complete')
  assert.equal(run({ status: 'skipped', message: 'missing fixture' }, 3), 'skipped')
  assert.equal(run({ status: 'error', message: 'missing fixture' }, 2), 'environment-error')
  assert.equal(run({ status: 'failed', outcome: 'assertion' }, 1), 'failed')
  assert.equal(run({ status: 'passed', outcome: 'assertion', cleanupError: 'still running' }, 2), 'environment-error')
  assert.equal(assess(runner, { code: 0, stdout: '[TUREAD-TEST-OK]' }).status, 'environment-error')
})

test('探针失败与跳过不被迟到 OK 或退出码掩盖', () => {
  const runner = { protocol: 'probe', outcome: 'assertion' }
  assert.equal(assess(runner, { code: 0, stdout: '[TUREAD-TEST-FAIL]\n[TUREAD-TEST-OK]' }).status, 'failed')
  assert.equal(assess(runner, { code: 0, stdout: '[TUREAD-TEST-SKIP]\n[TUREAD-TEST-OK]' }).status, 'skipped')
  assert.equal(assess(runner, { code: 1, stdout: '[TUREAD-TEST-SKIP]' }).status, 'environment-error')
  assert.equal(assess(runner, { code: 0, stdout: '' }).status, 'environment-error')
  assert.equal(assess({ ...runner, outcome: 'diagnostic' }, { code: 0, stdout: '[TUREAD-TEST-OK]' }).status, 'diagnostic-complete')
})
