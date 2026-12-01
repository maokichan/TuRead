/* @test-asset
{"id":"ops.test-guard","kind":"governance","target":["ops/testing.json","ops/testing/registry.mjs"],"proves":"发现、声明、归属、入口、暂存快照与复核记录的结构约束","excludes":"不证明业务断言充分、注释语义真实或视觉正确","lifecycle":"permanent","trigger":"commit","runner":"asset-check","review":"资产格式、发现范围或执行入口变化时","exit":"被保留同等结构检查能力的门控替代时"}
*/
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { git, snapshot, inspect, fingerprint, relevantToQuick, quickMismatch } from '../testing/registry.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const [command = 'check', ...args] = process.argv.slice(2)
const staged = command === 'hook' || args.includes('--staged')
const view = snapshot(root, staged)
if (command === 'hook') {
  const mismatch = git(root, ['diff', '--name-only', '--', 'ops/scripts/testGuard.mjs', 'ops/scripts/testRun.mjs', 'ops/testing']).trim()
  if (mismatch) { console.error(`门控实现与暂存区不同，拒绝用未暂存的门控判断提交：\n${mismatch}`); process.exit(1) }
}

if (command === 'review') {
  const id = args[0], noteAt = args.indexOf('--note'), note = noteAt >= 0 ? args[noteAt + 1] : ''
  const result = inspect(view, { reviews: false }), rule = result.config?.reviews?.find((item) => item.id === id)
  if (!rule || !note?.trim()) { console.error('用法：testGuard review <复核规则 id> --note <已完成复核的说明>'); process.exit(1) }
  const record = { id, ...fingerprint(view, rule.inputs, [rule.evidence]), note: note.trim() }
  writeFileSync(resolve(root, rule.evidence), `${JSON.stringify(record, null, 2)}\n`)
  console.log(`已记录 ${id} 对 ${record.files} 个输入文件的复核声明；这不是语义正确或测试通过的证明。`)
  process.exit(0)
}

if (!['check', 'list', 'hook'].includes(command)) { console.error('用法：testGuard check|list|hook [--json] [--staged]；review <id> --note <说明>'); process.exit(1) }
const result = inspect(view)
if (args.includes('--json')) console.log(JSON.stringify({ snapshot: staged ? 'index' : 'worktree', ...result }, null, 2))
else {
  if (command === 'list') for (const asset of result.assets) console.log(`${asset.id}\t${asset.kind}\t${asset.trigger}\t${asset.runner}\t${asset.path}\n  对象：${asset.target.join(', ')}\n  验证：${asset.proves}\n  不验证：${asset.excludes}\n  留存：${asset.lifecycle}；复核：${asset.review}；退出：${asset.exit}`)
  if (command === 'list' || args.includes('--verbose')) for (const message of result.warnings) console.warn(`△ ${message}`)
  for (const message of result.errors) console.error(`✗ ${message}`)
  console.log(`test-guard：${result.assets.length} 个程序、${result.support?.length ?? 0} 个辅助文件；${result.errors.length ? '结构检查失败' : '结构检查通过'}（${staged ? '暂存区' : '工作区'}；不代表业务测试通过）。${result.warnings.length ? `已知限制 ${result.warnings.length} 项，list --json 可查。` : ''}`)
}
if (result.errors.length) process.exit(1)
if (command === 'hook') {
  const changed = git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACDMRT']).split('\n').filter(Boolean)
  const shouldRun = changed.some(relevantToQuick)
  if (shouldRun) {
    const mismatch = quickMismatch(root)
    if (mismatch) { console.error(`快速回归拒绝使用与暂存区不同的工作区程序。请完整暂存或先处理这些差异：\n${mismatch}`); process.exit(1) }
    const { runRequested } = await import('./testRun.mjs')
    process.exit(await runRequested('quick', { root, staged: true }))
  }
}
