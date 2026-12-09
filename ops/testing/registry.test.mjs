/* @test-asset
{
  "id": "ops.governance-tests",
  "kind": "governance",
  "target": [
    "ops/testing/registry.mjs",
    "ops/scripts/testGuard.mjs",
    "ops/scripts/testRun.mjs"
  ],
  "proves": "验证资产发现、归属、复核指纹、暂存快照和提交调度约束",
  "excludes": "只验证所属机制，不证明产品体验或全部测试覆盖充分",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "governance-unit",
  "review": "对应机制、接口或结果约定变化时",
  "exit": "被保留同等故障检测能力的检查替代时"
}
*/
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { inspect, snapshot, parseDeclaration, fingerprint, relevantToQuick, quickMismatch } from './registry.mjs'
import { runRequested } from '../scripts/testRun.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const declaration = (patch = {}) => ({ id: 'test.one', kind: 'regression', target: ['src/item.mjs'], proves: '验证输入输出规则', excludes: '不验证真实绘制', lifecycle: 'permanent', trigger: 'related', runner: 'unit', review: '规则变化时', exit: '对象退役时', ...patch })
const header = (data) => ['/* ', '@test-asset\n', JSON.stringify(data), '\n*/\n'].join('')
const configuration = () => ({ version: 1, discovery: { programRoots: ['tests'], exclude: [] }, runners: { unit: { command: ['node', 'node_modules/vitest/vitest.mjs', 'run'], cwd: '.', timeoutMs: 1000, protocol: 'vitest', outcome: 'assertion' } }, quick: ['unit'], support: [], nonTests: [], tasks: {} })
function fixture(config = configuration(), additions = {}) {
  const values = new Map(Object.entries({ 'ops/testing.json': JSON.stringify(config), 'tests/check.test.mjs': header(declaration()), 'src/item.mjs': 'export const value = 1\n', ...additions }))
  return { files: new Set(values.keys()), read: (path) => { if (!values.has(path)) throw new Error('missing'); return Buffer.isBuffer(values.get(path)) ? values.get(path).toString('utf8') : values.get(path) }, readBytes: (path) => Buffer.from(values.get(path)), has: (path) => values.has(path) || [...values.keys()].some((file) => file.startsWith(`${path}/`)) }
}
const check = (config, additions) => inspect(fixture(config, additions))

test('受限运行器只能按需诊断，固定命令不得预填人工许可', () => {
  const config = configuration()
  config.runners.unit.access = 'human-visual'
  assert(check(config).errors.some((error) => error.includes('受限入口')))
  delete config.runners.unit.access
  config.runners.unit.command.push('--visual-approval', 'pre-authorized')
  assert(check(config).errors.some((error) => error.includes('预填')))
})

test('已退役的 Node TAP 协议不能继续进入调度', () => {
  const config = configuration()
  config.runners.unit.protocol = 'node'
  assert(check(config).errors.some((error) => error.includes('protocol 无效')))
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

test('提交触发包括平铺治理脚本，纯文档修改不触发产品快速集合', () => {
  for (const file of ['ops/scripts/testGuard.mjs', 'ops/scripts/testRun.mjs', 'ops/scripts/typecheck.mjs', 'ops/testing.json', 'ops/comments/metrics.mjs', 'ops/comments/metrics.test.mjs', 'client/tsconfig.web.json', 'client/src/a.ts']) assert(relevantToQuick(file), file)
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
