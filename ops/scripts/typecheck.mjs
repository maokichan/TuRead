/* @test-asset
{
  "id": "client.types",
  "kind": "governance",
  "target": [
    "client/tsconfig.node.json",
    "client/tsconfig.web.json",
    "client/tsconfig.test.json",
    "client/tsconfig.preview.json"
  ],
  "proves": "四个 TypeScript 工程的静态类型约束",
  "excludes": "不执行应用、组件、样张或业务断言",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-typecheck",
  "review": "TS 配置或覆盖范围变化时",
  "exit": "被覆盖同等项目集合的类型检查入口替代时"
}
*/
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const cwd = resolve(dirname(fileURLToPath(import.meta.url)), '../../client')
let code = 0
for (const config of ['node', 'web', 'test', 'preview']) {
  const result = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '-p', `tsconfig.${config}.json`], { cwd, stdio: 'inherit', windowsHide: true })
  if (result.error || result.status !== 0) { if (result.error) console.error(result.error.message); code = result.error ? 2 : Math.max(code, result.status || 1) }
}
process.exit(code)
