/* @test-asset
{
  "id": "ops.comment-guard",
  "kind": "governance",
  "target": ["client", "server", "ops/comments/metrics.mjs"],
  "proves": "测试资产声明豁免；拦截其他注释单行超过 300 字符及解析失败，过渡期报告占比超限，严格模式检查全仓 10% 目标",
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
import { collectCommentReport, commentLineViolations, commentRatioExceeded, COMMENT_LINE_CHARACTER_LIMIT, COMMENT_RATIO_LIMIT } from '../comments/metrics.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const report = collectCommentReport(root)
const counted = report.totals.enforced
const strictRatio = process.argv.includes('--strict-ratio')
const violations = report.rows.flatMap((row) => commentLineViolations(row).map((line) => ({ path: row.path, ...line })))
const ratioExceeded = commentRatioExceeded(report.totals)
for (const error of report.errors) console.error(`${error.path}: 注释解析失败：${error.message}`)
for (const line of violations) console.error(`${line.path}:${line.line}: 注释 ${line.characters} 字符，上限 ${COMMENT_LINE_CHARACTER_LIMIT}；请换行，不删除必要内容`)
if (ratioExceeded) console.error(`commentGuard：豁免测试声明后注释行占比 ${(counted.ratio * 100).toFixed(2)}%，目标上限 ${COMMENT_RATIO_LIMIT * 100}%；${strictRatio ? '严格目标检查失败' : '过渡期存量超限，渐进收敛；达标后应切换为提交阻塞'}。`)
if (report.errors.length) process.exitCode = 2
else if (violations.length || (strictRatio && ratioExceeded)) process.exitCode = 1
else console.log(`commentGuard：单行长度检查通过（测试声明豁免）；${ratioExceeded ? '全仓占比目标仍未达标' : '全仓占比目标已达标'}，不设累计字数上限。`)
