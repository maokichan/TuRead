/* @test-asset
{
  "id": "ops.governance-tests",
  "kind": "governance",
  "target": [
    "ops/testing/registry.mjs",
    "ops/testing/outcomes.mjs",
    "ops/scripts/docGuard.mjs",
    "ops/testing/access.mjs",
    "client/scripts/testing/electronSession.mjs",
    "ops/comments/metrics.mjs"
  ],
  "proves": "故障样例验证漏声明、坏归属、过期复核、关闭任务、暂存差异与结果误报会被拦截",
  "excludes": "不证明全仓不存在任意伪装测试，也不判断用户视觉要求",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "governance-unit",
  "review": "声明、快照、结果协议或门控规则变化时",
  "exit": "被保留故障检测能力的门控自测替代时"
}
*/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { inspect, snapshot, parseDeclaration, fingerprint, relevantToQuick, quickMismatch } from './registry.mjs'
import { assess } from './outcomes.mjs'
import { runRequested } from '../scripts/testRun.mjs'
import { enforceAccess, requireVisualApproval } from './access.mjs'
import { readTerminalResult, waitForProbeLog } from '../../client/scripts/testing/electronSession.mjs'
import { measureComments, commentLineViolations } from '../comments/metrics.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const declaration = (patch = {}) => ({ id: 'test.one', kind: 'regression', target: ['src/item.mjs'], proves: '验证输入输出规则', excludes: '不验证真实绘制', lifecycle: 'permanent', trigger: 'related', runner: 'unit', review: '规则变化时', exit: '对象退役时', ...patch })
const header = (data) => ['/* ', '@test-asset\n', JSON.stringify(data), '\n*/\n'].join('')
const configuration = () => ({ version: 1, discovery: { programRoots: ['tests'], exclude: [] }, runners: { unit: { command: ['node', '--test', 'tests/check.test.mjs'], cwd: '.', timeoutMs: 1000, protocol: 'node', outcome: 'assertion' } }, quick: ['unit'], support: [], nonTests: [], tasks: {} })
function fixture(config = configuration(), additions = {}) {
  const values = new Map(Object.entries({ 'ops/testing.json': JSON.stringify(config), 'tests/check.test.mjs': header(declaration()), 'src/item.mjs': 'export const value = 1\n', ...additions }))
  return { files: new Set(values.keys()), read: (path) => { if (!values.has(path)) throw new Error('missing'); return Buffer.isBuffer(values.get(path)) ? values.get(path).toString('utf8') : values.get(path) }, readBytes: (path) => Buffer.from(values.get(path)), has: (path) => values.has(path) || [...values.keys()].some((file) => file.startsWith(`${path}/`)) }
}
const check = (config, additions) => inspect(fixture(config, additions))

test('注释统计不把字符串、正则、模板正文和 JSX 文本当成注释', () => {
  const text = [
    '/** 局部原因 */',
    'const url = "https://example.test/*fake*/";',
    'const pattern = /[/*]/;',
    'const raw = `//fake ${1 /* 真 */} /*fake*/`;',
    'const node = <div>/*文字*/{/* 实 */}</div>;'
  ].join('\n')
  const result = measureComments('fixture.tsx', text)
  assert.equal(result.blocks.length, 3)
  assert.equal(result.characters, 6)
})

test('注释物理行去重，装饰空行保留，字数按非空白 Unicode 字符', () => {
  const inline = measureComments('fixture.ts', '/* 甲 */ const n = 1; // 乙\n')
  assert.equal(inline.commentLines, 1)
  assert.deepEqual(inline.lineCharacters, [{ line: 1, characters: 2, categories: { explanation: 2 } }])
  assert.equal(inline.maxLineCharacters, 2)
  const result = measureComments('fixture.ts', '/**\r\n * 甲😀\r\n *\r\n */\r\n')
  assert.equal(result.commentLines, 4)
  assert.equal(result.sourceLines, 4)
  assert.equal(result.characters, 2)
  assert.deepEqual(result.lineCharacters.map((row) => row.characters), [0, 2, 0, 0])
  assert.equal(result.lineCharacters.reduce((sum, row) => sum + row.characters, 0), result.characters)
})

test('说明、资产声明、编译指令与许可证分开统计', () => {
  const result = measureComments('fixture.ts', ['/* @test-asset {} */', '// @ts-ignore', '/* SPDX-License-Identifier: MIT */', '// 局部原因'].join('\n'))
  for (const category of ['explanation', 'declaration', 'directive', 'license']) assert.equal(result.categories[category].blocks, 1)
})

test('Go 原始字符串和 SQL 字符串及标识符不产生伪注释', () => {
  const go = measureComments('fixture.go', ['package fixture', 'var a = `/*fake*/`', 'var b = "//fake"', "var c = '/' // 真", '/* 实 */'].join('\n'))
  assert.equal(go.characters, 2)
  const sql = measureComments('fixture.sql', "SELECT 'a--fake', [column--fake], `/*fake*/`; /* 真 */")
  assert.equal(sql.characters, 1)
})

test('HTML 区分属性、原始文本及脚本样式语法，CSS URL 不产生伪注释', () => {
  const css = measureComments('fixture.css', 'a { content: "/*fake*/"; background: url("data:x,)/' + '*fake*/"); } /* 甲 */')
  assert.equal(css.characters, 1)
  const html = measureComments('fixture.html', '<div data-text="<!--fake-->"></div><!--甲--><textarea><!--fake--></textarea><script>const a = "<!--fake-->"; //乙\n</script><style>/*丙*/a{content:"/*fake*/"}</style>')
  assert.equal(html.characters, 3)
  assert.equal(html.blocks.length, 3)
})

test('语法解析失败不能伪装成没有注释', () => {
  assert.throws(() => measureComments('broken.ts', 'const = ;'))
})

test('单行注释 300 字允许、301 字拒绝，不设累计字数上限', () => {
  assert.equal(commentLineViolations(measureComments('fixture.ts', '// ' + '字'.repeat(300))).length, 0)
  assert.equal(commentLineViolations(measureComments('fixture.ts', '// ' + '字'.repeat(301))).length, 1)
  const longFile = measureComments('fixture.ts', Array.from({ length: 100 }, () => '// ' + '字'.repeat(300)).join('\n'))
  assert.equal(longFile.characters, 30000)
  assert.equal(commentLineViolations(longFile).length, 0)
})

test('视觉入口默认拒绝，旧 CDP 验收不能用许可参数重新开启', () => {
  assert.throws(() => requireVisualApproval([]), /人工许可/)
  assert.throws(() => requireVisualApproval(['--visual-approval', '--show']), /人工许可/)
  assert.throws(() => enforceAccess({ access: 'blocked' }, ['--visual-approval', 'test permission']), /已停用/)
  assert.equal(enforceAccess({ access: 'human-visual' }, ['--visual-approval', 'test fixture only']), 'test fixture only')
  const config = configuration()
  config.runners.unit.access = 'human-visual'
  assert(check(config).errors.some((error) => error.includes('受限入口')))
  delete config.runners.unit.access
  config.runners.unit.command.push('--visual-approval', 'pre-authorized')
  assert(check(config).errors.some((error) => error.includes('预填')))
})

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

test('有效声明可被列出，缺声明与无资产扫描被拒绝', () => {
  assert.equal(check().errors.length, 0)
  assert.equal(check().assets[0].id, 'test.one')
  assert(check(undefined, { 'tests/check.test.mjs': 'export const nothing = 1' }).errors.length > 0)
  assert(check(undefined, { 'tests/unknown.js': 'console.log(1)' }).errors.some((message) => message.includes('unknown.js')))
})

test('拒绝无效 JSON、同文件多声明及重复资产 ID', () => {
  assert.throws(() => parseDeclaration(header({}) + header({}), 'two.mjs'))
  assert.throws(() => parseDeclaration(['/* ', '@test-asset invalid */'].join(''), 'bad.mjs'))
  assert(check(undefined, { 'tests/duplicate.test.mjs': header(declaration()) }).errors.some((message) => message.includes('id 重复')))
})

test('拒绝不存在的对象、越界路径、runner 与工作目录', () => {
  assert(check(undefined, { 'tests/check.test.mjs': header(declaration({ target: ['../outside'] })) }).errors.length > 0)
  assert(check(undefined, { 'tests/check.test.mjs': header(declaration({ target: ['src/missing.mjs'] })) }).errors.length > 0)
  assert(check(undefined, { 'tests/check.test.mjs': header(declaration({ runner: 'absent' })) }).errors.length > 0)
  const config = configuration(); config.runners.unit.cwd = 'absent'
  assert(check(config).errors.length > 0)
})

test('辅助资产必须归属存在的测试，退休所有者会暴露遗留辅助物', () => {
  const config = configuration(); config.support.push({ path: 'tests/helper.mjs', serves: ['test.one'], reason: '准备输入' })
  assert.equal(check(config, { 'tests/helper.mjs': '' }).errors.length, 0)
  config.support[0].serves = ['retired.owner']
  assert(check(config, { 'tests/helper.mjs': '' }).errors.some((message) => message.includes('retired.owner')))
})

test('临时资产在关联任务缺失或关闭后不能继续留存', () => {
  const config = configuration(), file = { 'tests/check.test.mjs': header(declaration({ lifecycle: 'temporary', task: 'investigation' })) }
  assert(check(config, file).errors.length > 0)
  config.tasks.investigation = { status: 'active', reason: '调查一次故障' }
  assert.equal(check(config, file).errors.length, 0)
  config.tasks.investigation.status = 'closed'
  assert(check(config, file).errors.length > 0)
})

test('声明 commit 的资产必须在真实提交调度集合内', () => {
  const config = configuration(); config.quick = []
  assert(check(config, { 'tests/check.test.mjs': header(declaration({ trigger: 'commit' })) }).errors.length > 0)
})

test('复核指纹包含测试断言和二进制字体，并规范文本行尾', () => {
  const lf = fixture(undefined, { 'src/item.mjs': 'a\nb\n', 'src/font.woff2': Buffer.from([255, 0, 1]) })
  const crlf = fixture(undefined, { 'src/item.mjs': 'a\r\nb\r\n', 'src/font.woff2': Buffer.from([255, 0, 1]) })
  assert.equal(fingerprint(lf, ['src']).sha256, fingerprint(crlf, ['src']).sha256)
  const changedFont = fixture(undefined, { 'src/item.mjs': 'a\nb\n', 'src/font.woff2': Buffer.from([254, 0, 1]) })
  assert.notEqual(fingerprint(lf, ['src']).sha256, fingerprint(changedFont, ['src']).sha256)
  const changedTest = fixture(undefined, { 'tests/check.test.mjs': header(declaration()) + 'assert(false)' })
  assert.notEqual(fingerprint(lf, ['tests']).sha256, fingerprint(changedTest, ['tests']).sha256)
})

test('修改输入后，仅触摸复核文件不能让旧记录通过', () => {
  const config = configuration(); config.reviews = [{ id: 'gallery', asset: 'test.one', inputs: ['src'], evidence: 'ops/review.json' }]
  const record = { id: 'gallery', ...fingerprint(fixture(config), ['src']), note: '已对照要求复核' }
  assert.equal(check(config, { 'ops/review.json': JSON.stringify(record) }).errors.length, 0)
  assert(check(config, { 'src/item.mjs': 'changed', 'ops/review.json': JSON.stringify(record) + '\n' }).errors.length > 0)
})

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

test('提交触发包括平铺治理脚本，纯文档修改不触发产品快速集合', () => {
  for (const file of ['ops/scripts/testGuard.mjs', 'ops/scripts/testRun.mjs', 'ops/scripts/typecheck.mjs', 'ops/testing.json', 'client/tsconfig.web.json', 'client/src/a.ts']) assert(relevantToQuick(file), file)
  assert.equal(relevantToQuick('docs/testing.md'), false)
})

test('Git 暂存新文件可发现；未暂存修复不能掩盖暂存漏声明', async () => {
  // A pre-commit run exports its own index (and Git may export repository-local
  // paths). The nested repository must never read or mutate that outer index.
  const gitEnvironment = new Map(['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX'].map((key) => [key, process.env[key]]))
  for (const key of gitEnvironment.keys()) delete process.env[key]
  const parent = resolve(ROOT, '.serena/cache/testing'); mkdirSync(parent, { recursive: true })
  const directory = mkdtempSync(resolve(parent, 'guard-fixture-'))
  try {
    const run = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    run('init', '-q')
    const config = configuration()
    for (const [file, text] of Object.entries({ 'ops/testing.json': JSON.stringify(config), 'tests/check.test.mjs': 'missing declaration', 'src/item.mjs': 'export const value=1' })) { mkdirSync(dirname(resolve(directory, file)), { recursive: true }); writeFileSync(resolve(directory, file), text) }
    run('add', '.')
    writeFileSync(resolve(directory, 'tests/check.test.mjs'), header(declaration()))
    assert(inspect(snapshot(directory, true)).errors.length > 0)
    assert.equal(inspect(snapshot(directory, false)).errors.length, 0)
    mkdirSync(resolve(directory, 'client/src'), { recursive: true }); writeFileSync(resolve(directory, 'client/src/new.test.ts'), 'new')
    assert(quickMismatch(directory).includes('client/src/new.test.ts'))
    const originalIndex = run('ls-files', '--stage')
    assert.equal(await runRequested('unit', { root: directory, staged: true }), 2)
    assert.equal(run('ls-files', '--stage'), originalIndex)
    const skill = '.agents/skills/example/SKILL.md'; mkdirSync(dirname(resolve(directory, skill)), { recursive: true }); writeFileSync(resolve(directory, skill), '# Test skill\n'); run('add', skill)
    const guard = execFileSync(process.execPath, [resolve(ROOT, 'ops/scripts/docGuard.mjs')], { cwd: directory, encoding: 'utf8', windowsHide: true })
    assert(guard.includes('文档'))
    writeFileSync(resolve(directory, 'BAD.md'), '# Wrong name\n'); run('add', 'BAD.md')
    assert.throws(() => execFileSync(process.execPath, [resolve(ROOT, 'ops/scripts/docGuard.mjs')], { cwd: directory, encoding: 'utf8', windowsHide: true, stdio: 'pipe' }))
  } finally {
    for (const [key, value] of gitEnvironment) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    if (!directory.startsWith(`${parent}${sep}`)) throw new Error('拒绝清理夹具目录之外的路径')
    rmSync(directory, { recursive: true, force: true })
  }
})
