/* @test-asset
{
  "id": "ops.comment-guard",
  "kind": "governance",
  "target": ["client", "server", "ops/comments/metrics.mjs"],
  "proves": "拦截自有源码中单行注释正文超过 300 字符及统计解析失败",
  "excludes": "不判断注释必要性，不限制总行数或总字数，不作产品运行验收",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "comment-check",
  "review": "用户调整单行限额、统计口径或语言范围时",
  "exit": "被同等单行限制与语法识别能力的守卫替代时"
}
*/
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectCommentReport, commentLineViolations, COMMENT_LINE_CHARACTER_LIMIT } from '../comments/metrics.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const report = collectCommentReport(root)
const violations = report.rows.flatMap((row) => commentLineViolations(row).map((line) => ({ path: row.path, ...line })))
for (const error of report.errors) console.error(`${error.path}: 注释解析失败：${error.message}`)
for (const line of violations) console.error(`${line.path}:${line.line}: 注释 ${line.characters} 字符，上限 ${COMMENT_LINE_CHARACTER_LIMIT}；请换行，不删除必要内容`)
if (report.errors.length) process.exitCode = 2
else if (violations.length) process.exitCode = 1
else console.log(`commentGuard：${report.rows.length} 个源码文件的单行注释均不超过 ${COMMENT_LINE_CHARACTER_LIMIT} 字符；不设总量上限。`)
