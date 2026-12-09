/* @test-asset
{
  "id": "ops.comment-probe",
  "kind": "diagnostic",
  "target": [
    "client",
    "server",
    "ops"
  ],
  "proves": "统计自有源码中真实注释的行数、正文字符数、分类、占比与长块位置，报告解析失败及排除范围",
  "excludes": "不判断注释必要性、准确性或跨模块规则归属；不设质量阈值，不作产品验收",
  "lifecycle": "permanent",
  "trigger": "related",
  "runner": "comment-report",
  "review": "语言语法、统计口径或源码排除范围变化时",
  "exit": "被同等语法识别及统计口径的观测器替代时"
}
*/
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectCommentReport } from '../comments/metrics.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const report = collectCommentReport(root)
const { rows, totals, errors } = report
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
else {
  console.log(`commentProbe：${rows.length} 个源码文件，注释 ${totals.commentLines} 行 / 正文 ${totals.characters} 字符，占源码物理行 ${(100 * totals.commentLines / (totals.sourceLines || 1)).toFixed(1)}%。`)
  for (const [name, value] of Object.entries(totals.categories)) console.log(`  ${name}: ${value.lines} 行，${value.characters} 字符，${value.blocks} 块`)
  console.log(`  最长单行注释：${totals.maxLineCharacters} 字符（观测值，不是限额）`)
  console.log(`  单行上限：${report.limits.maxLineCharacters} 字符；累计字数不设上限。`)
  console.log(`  全仓注释行占比上限：${report.limits.maxRatio * 100}%。`)
  console.log(`  门控口径（豁免测试声明）：${totals.enforced.commentLines} / ${totals.enforced.sourceLines} 行，占比 ${(totals.enforced.ratio * 100).toFixed(2)}%；最长单行 ${totals.enforced.maxLineCharacters} 字符。`)
  console.log('说明性注释字符数前十（只是审查线索）：')
  for (const row of rows.sort((a, b) => b.categories.explanation.characters - a.categories.explanation.characters).slice(0, 10)) console.log(`  ${row.path}: ${row.categories.explanation.lines} 行 / ${row.categories.explanation.characters} 字符`)
  for (const error of errors) console.error(`未统计 ${error.path}: ${error.message}`)
  console.log('口径：仅 Git 跟踪源码；测试声明独立保留统计、豁免长度及占比，声明独占行从门控分母排除。完整明细用 --json 查看；不作注释质量裁决。')
}
if (errors.length) process.exitCode = 2
