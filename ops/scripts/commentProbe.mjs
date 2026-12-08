/* @test-asset
{"id":"ops.comment-probe","kind":"diagnostic","target":["client","server","ops"],"proves":"统计自有源码中真实注释的行数、正文字符数、分类、占比与长块位置，报告解析失败及排除范围","excludes":"不判断注释必要性、准确性或跨模块规则归属；不设质量阈值，不作产品验收","lifecycle":"permanent","trigger":"related","runner":"comment-report","review":"语言语法、统计口径或源码排除范围变化时","exit":"被同等语法识别及统计口径的观测器替代时"}
*/
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SOURCE_EXTENSIONS, EXCLUDED_PREFIXES, measureComments } from '../comments/metrics.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
const rows = [], errors = [], excluded = []
for (const path of files) {
  if (EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix))) { excluded.push(path); continue }
  if (!SOURCE_EXTENSIONS.test(path)) continue
  try { rows.push(measureComments(path, readFileSync(resolve(root, path), 'utf8'))) }
  catch (error) { errors.push({ path, message: error.message }) }
}
const totals = rows.reduce((total, row) => {
  for (const key of ['sourceLines', 'commentLines', 'characters']) total[key] += row[key]
  for (const [key, value] of Object.entries(row.categories)) for (const metric of ['blocks', 'lines', 'characters']) total.categories[key][metric] += value[metric]
  return total
}, { sourceLines: 0, commentLines: 0, characters: 0, categories: Object.fromEntries(['explanation', 'declaration', 'directive', 'license'].map((name) => [name, { blocks: 0, lines: 0, characters: 0 }])) })
const report = { scope: { extensions: SOURCE_EXTENSIONS.source, excludedPrefixes: EXCLUDED_PREFIXES, trackedFilesOnly: true, counts: { measured: rows.length, excluded: excluded.length } }, totals, errors, rows }
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
else {
  console.log(`commentProbe：${rows.length} 个源码文件，注释 ${totals.commentLines} 行 / 正文 ${totals.characters} 字符，占源码物理行 ${(100 * totals.commentLines / (totals.sourceLines || 1)).toFixed(1)}%。`)
  for (const [name, value] of Object.entries(totals.categories)) console.log(`  ${name}: ${value.lines} 行，${value.characters} 字符，${value.blocks} 块`)
  console.log('说明性注释字符数前十（只是审查线索）：')
  for (const row of rows.sort((a, b) => b.categories.explanation.characters - a.categories.explanation.characters).slice(0, 10)) console.log(`  ${row.path}: ${row.categories.explanation.lines} 行 / ${row.categories.explanation.characters} 字符`)
  for (const error of errors) console.error(`未统计 ${error.path}: ${error.message}`)
  console.log('口径：仅 Git 跟踪源码；排除范围及完整明细用 --json 查看。字符数去定界符、行首装饰及空白；不作注释质量裁决。')
}
if (errors.length) process.exitCode = 2
