/* @test-asset
{
  "id": "ops.access-tests",
  "kind": "governance",
  "target": [
    "ops/testing/access.mjs"
  ],
  "proves": "验证人工许可门禁及受限入口不可由许可参数重开",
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
import { enforceAccess, requireVisualApproval } from './access.mjs'

test('视觉入口默认拒绝，已停用入口不可用许可参数重开', () => {
  assert.throws(() => requireVisualApproval([]), /人工许可/)
  assert.throws(() => requireVisualApproval(['--visual-approval', '--show']), /人工许可/)
  assert.throws(() => enforceAccess({ access: 'blocked' }, ['--visual-approval', 'test permission']), /已停用/)
  assert.equal(enforceAccess({ access: 'human-visual' }, ['--visual-approval', 'test fixture only']), 'test fixture only')
})
