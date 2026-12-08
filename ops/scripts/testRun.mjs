/* @test-asset
{
  "id": "ops.test-runner",
  "kind": "governance",
  "target": [
    "ops/testing.json",
    "ops/testing/outcomes.mjs"
  ],
  "proves": "依配置执行程序、保留输出及源码快照，区分断言与诊断结果",
  "excludes": "不补足被执行程序的覆盖、不自动确认视觉基线",
  "lifecycle": "permanent",
  "trigger": "related",
  "runner": "governance-unit",
  "review": "运行协议、结果格式或进程清理变化时",
  "exit": "被保留结果语义与清理能力的新调度器替代时"
}
*/
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { snapshot, inspect, fingerprint, git, quickMismatch } from '../testing/registry.mjs'
import { assess } from '../testing/outcomes.mjs'
import { enforceAccess } from '../testing/access.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

async function execute(runner, root, reportPath, args) {
  const command = [...runner.command, ...args]
  if (runner.protocol === 'vitest') command.push('--reporter=json', `--outputFile=${reportPath}`)
  const exe = command.shift() === 'node' ? process.execPath : runner.command[0]
  return await new Promise((done) => {
    let child, timer, settled = false, stdout = '', stderr = '', timedOut = false
    const finish = (value) => { if (!settled) { settled = true; clearTimeout(timer); done({ stdout, stderr, timedOut, ...value }) } }
    try {
      child = spawn(exe, command, { cwd: resolve(root, runner.cwd), env: { ...process.env, ...runner.env }, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
      child.stdout.on('data', (data) => { stdout += data; process.stdout.write(data) })
      child.stderr.on('data', (data) => { stderr += data; process.stderr.write(data) })
      child.on('error', (error) => finish({ code: null, error: error.message }))
      child.on('close', (code) => finish({ code }))
      timer = setTimeout(() => {
        timedOut = true
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        else child.kill('SIGTERM')
        setTimeout(() => finish({ code: null, error: '超时后的进程清理未正常结束' }), 3000).unref()
      }, runner.timeoutMs)
    } catch (error) { finish({ code: null, error: error.message }) }
  })
}

export async function runRequested(request, { root = ROOT, staged = false, args = [] } = {}) {
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string') || (request === 'quick' && args.length)) { console.error('quick 不接受场景参数；指定 runner-id 后传入其场景参数。'); return 2 }
  if (staged) {
    const mismatch = quickMismatch(root)
    if (mismatch) { console.error(`拒绝把与暂存区不同的工作区执行记为暂存快照结果：\n${mismatch}`); return 2 }
  }
  // Running checks is part of the semantic review, so a stale review record
  // blocks the commit gate, not ordinary worktree execution needed to review it.
  const view = snapshot(root, staged), inventory = inspect(view, { reviews: staged })
  if (inventory.errors.length) { console.error(inventory.errors.join('\n')); return 2 }
  const ids = request === 'quick' ? inventory.config.quick : [request]
  if (!ids?.length || ids.some((id) => !inventory.config.runners[id])) { console.error(`未知或空 runner 集合 ${request}`); return 2 }
  try { for (const id of ids) enforceAccess(inventory.config.runners[id], args) }
  catch (error) { console.error(error.message); return 2 }
  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`, directory = resolve(root, 'logs/testing', runId)
  mkdirSync(directory, { recursive: true })
  const inputs = ['client', 'server', 'ops', '.githooks']
  const source = { ...fingerprint(view, inputs, (inventory.config.reviews ?? []).map((rule) => rule.evidence)), inputs }
  const results = [], writeEvent = (lvl, scope, msg) => appendFileSync(resolve(directory, 'runner.jsonl'), `${JSON.stringify({ t: Date.now(), lvl, scope, msg })}\n`)
  for (const id of ids) {
    const runner = inventory.config.runners[id], start = Date.now(), frameworkPath = resolve(directory, `${id}.framework.json`)
    writeEvent('info', `test:${id}`, '开始执行')
    const execution = await execute(runner, root, frameworkPath, args)
    let framework
    try { framework = JSON.parse(readFileSync(frameworkPath, 'utf8')) } catch {}
    const result = { id, outcome: runner.outcome, command: [...runner.command, ...args], cwd: runner.cwd, declaredAssets: inventory.assets.filter((asset) => asset.runner === id).map((asset) => asset.id), ...assess(runner, execution, framework), durationMs: Date.now() - start, code: execution.code, knownIssues: runner.knownIssues ?? [] }
    results.push(result)
    writeFileSync(resolve(directory, `${id}.stdout.log`), execution.stdout)
    writeFileSync(resolve(directory, `${id}.stderr.log`), execution.stderr)
    writeEvent(result.status === 'passed' || result.status === 'diagnostic-complete' ? 'info' : 'error', `test:${id}`, JSON.stringify(result))
  }
  const report = { runId, request, snapshot: staged ? 'index' : 'worktree', head: git(root, ['rev-parse', 'HEAD']).trim(), runtime: { versions: process.versions, platform: process.platform, arch: process.arch }, source, results }
  writeFileSync(resolve(directory, 'result.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`测试执行报告：${relative(root, resolve(directory, 'result.json')).replaceAll('\\', '/')}`)
  for (const result of results) console.log(`${result.id}: ${result.status}${result.skipped ? `（${result.skipped} 项跳过）` : ''}${result.detail ? `；${result.detail}` : ''}`)
  if (results.some((item) => item.status === 'environment-error')) return 2
  if (results.some((item) => !['passed', 'diagnostic-complete'].includes(item.status))) return 1
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await runRequested(process.argv[2] ?? 'quick', { args: process.argv.slice(3) }))
