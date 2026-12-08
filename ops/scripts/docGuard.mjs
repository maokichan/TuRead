/* @test-asset
{
  "id": "ops.doc-guard",
  "kind": "governance",
  "target": [
    "docs",
    "client/docs",
    "server/docs"
  ],
  "proves": "Markdown 命名、篇幅、行长及散文日期约束",
  "excludes": "不判断文档业务语义、产品行为或测试覆盖充分性",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "doc-guard",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const DOC_LIMITS = {
  'AGENTS.md': 100, // agent 全局入口
  'docs/AGENTS.md': 80, // docs 子树入口
  'client/AGENTS.md': 80, // client 子树入口
  'client/docs/AGENTS.md': 80, // client/docs 文档群入口
  'ops/AGENTS.md': 80, // ops 子树入口（治理域）
  'client/scripts/README.md': 80, // 业务脚本清单（信任分级）
  'client/plugins/AGENTS.md': 80, // 插件子树入口
  'client/plugins/README.md': 80, // 插件工作区清单
  '.agents/notes/README.md': 80, // 决策日志机制
  '.agents/notes/AGENTS.md': 80 // 决策日志 agent 规则
}

const DEFAULT_LIMIT = 300

const tracked = execSync('git ls-files', { encoding: 'utf8' })
  .split('\n')
  .map((p) => p.trim())
  .filter((p) => /\.md$/i.test(p) && !p.startsWith('trash/'))

const validName = (p) => {
  const name = p.split('/').at(-1)
  if (name === 'AGENTS.md' || name === 'README.md') return true
  if (/^\.agents\/skills\/[a-z0-9]+(?:-[a-z0-9]+)*\/SKILL\.md$/.test(p)) return true
  if (/[A-Z]/.test(name) || !name.endsWith('.md')) return false
  return /[^\x00-\x7f]/.test(name) || /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)
}

const proseDates = (rel, text) => {
  if (rel.startsWith('.agents/notes/')) return []
  const hits = []
  let fence = false
  text.split('\n').forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) {
      fence = !fence
      return
    }
    if (fence) return
    // 链接构造先掩掉：链接文字/目标里的日期是文件名（引用），不是散文叙事
    const prose = l.replace(/\[[^\]]*\]\([^)\s]+\)/g, (m) => ' '.repeat(m.length))
    if (/\b20\d{2}-\d{2}-\d{2}\b/.test(prose)) hits.push(i + 1)
  })
  return hits
}

const report = process.argv.includes('--report')

const LINE_HARD_LIMIT = 800
const LINE_SOFT_LIMIT = 500
const longLines = (text) => {
  const hard = []
  const soft = []
  let fence = false
  text.split('\n').forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) {
      fence = !fence
      return
    }
    if (fence || /^\s*\|/.test(l)) return
    if (l.length > LINE_HARD_LIMIT) hard.push(i + 1)
    else if (l.length > LINE_SOFT_LIMIT) soft.push(i + 1)
  })
  return { hard, soft }
}

const rows = tracked
  .map((p) => {
    const text = readFileSync(p, 'utf8')
    const limit = DOC_LIMITS[p] ?? DEFAULT_LIMIT
    return {
      p,
      invalidName: !validName(p),
      lines: text.split('\n').length - (text.endsWith('\n') ? 1 : 0),
      limit,
      unregistered: !(p in DOC_LIMITS),
      dates: proseDates(p, text),
      long: longLines(text)
    }
  })
  .sort((a, b) => b.lines / b.limit - a.lines / a.limit)

const isTTY = process.stdout.isTTY
const paint = (s, c) => (isTTY ? `\x1b[${c}m${s}\x1b[0m` : s)
const red = (s) => paint(s, '31')
const yellow = (s) => paint(s, '33')
const green = (s) => paint(s, '32')
const dim = (s) => paint(s, '2')

if (report) {
  console.log('docGuard --report：全量文档体检（行数/上限/占用率）\n')
  for (const r of rows) {
    const pct = Math.round((r.lines / r.limit) * 100)
    const mark = r.lines > r.limit || r.invalidName ? red('✗') : pct >= 90 ? yellow('△') : green('✓')
    console.log(
      `${mark} ${String(r.lines).padStart(5)} / ${String(r.limit).padStart(5)}  ${String(pct).padStart(3)}%  ${r.p}${
        r.unregistered ? dim('  （未登记，按默认上限）') : ''
      }`
    )
  }
  const names = rows.filter((r) => r.invalidName)
  if (names.length > 0) {
    console.log('\n命名不合规：')
    for (const r of names) console.log(`  ${r.p} —— 普通英文文档使用小写连字符名，保留约定入口`)
  }
  const softRows = rows.filter((r) => r.long.soft.length > 0)
  if (softRows.length > 0) {
    console.log(`\n行长软提示（非表格行 ${LINE_SOFT_LIMIT}~${LINE_HARD_LIMIT} 字符，渐进收敛）：`)
    for (const r of softRows) {
      console.log(`  ${r.p}  ${r.long.soft.length} 行（行 ${r.long.soft.slice(0, 5).join(',')}${r.long.soft.length > 5 ? '…' : ''}）`)
    }
  }
  console.log(
    `\n${rows.length} 个文档。✓ 达标  △ ≥90%（容量提醒）  ✗ 超限或命名不合规。统计口径见文档维护规范。`
  )
  process.exit(0)
}

const over = rows.filter((r) => r.lines > r.limit)
const datedRows = rows.filter((r) => r.dates.length > 0)
const longRows = rows.filter((r) => r.long.hard.length > 0)
const namedRows = rows.filter((r) => r.invalidName)
if (over.length > 0 || datedRows.length > 0 || longRows.length > 0 || namedRows.length > 0) {
  console.error(red('docGuard：以下文档违规，提交被挡。\n'))
  for (const r of over) {
    console.error(`  ${r.p}  ${r.lines} 行 / 上限 ${r.limit} 行（超 ${r.lines - r.limit} 行）`)
  }
  for (const r of namedRows) {
    console.error(`  ${r.p}  命名不合规：普通英文文档改用小写连字符名，约定入口保留 AGENTS.md / README.md`)
  }
  for (const r of datedRows) {
    const sample = r.dates.slice(0, 5).join(',')
    console.error(
      `  ${r.p}  散文日期戳 ${r.dates.length} 处（行 ${sample}${r.dates.length > 5 ? '…' : ''}）——` +
        `日期归 git 历史与笔记文件名，正文不写日期（.agents/notes 事件日志放行）`
    )
  }
  for (const r of longRows) {
    const sample = r.long.hard.slice(0, 5).join(',')
    console.error(
      `  ${r.p}  行长超 ${LINE_HARD_LIMIT} 字符 ${r.long.hard.length} 处（行 ${sample}${r.long.hard.length > 5 ? '…' : ''}）——` +
        `叙述行拆段或下沉；表格行（| 开头）豁免`
    )
  }
  console.error(
    `\n修法（渐进式披露口径）：细节下沉到该在的小节或权威文档；过时段落退役进 git 历史。` +
      `篇幅与行长口径见文档维护规范。`
  )
  process.exit(1)
}

console.log(
  green(`docGuard：${rows.length} 个文档全部达标（含 ${rows.filter((r) => r.unregistered).length} 个未登记项按默认上限）。`)
)
