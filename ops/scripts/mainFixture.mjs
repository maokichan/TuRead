/* @test-asset
{
  "id": "legacy.main-driver",
  "kind": "diagnostic",
  "target": [
    "client/src/main/dev/sqliteSpike.ts",
    "client/src/main/dev/migrateFixture.ts"
  ],
  "proves": "以隔离 userData 运行历史主进程 SQLite 和迁移检查并保留子进程退出结果",
  "excludes": "兼容驱动只报告执行完成；未独立校准旧断言，不证明完整应用或 UI 正确",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "legacy-sqlite",
  "review": "旧主进程夹具、Electron ABI 或编译入口变化时",
  "exit": "历史夹具被统一运行时可靠接管后"
}
*/
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), client = resolve(root, 'client')
const mode = process.argv[2]
if (!['sqlite', 'migrate'].includes(mode)) { console.error('mainFixture sqlite|migrate'); process.exit(2) }
const cache = resolve(root, '.serena/cache/testing')
mkdirSync(cache, { recursive: true })
const data = mkdtempSync(resolve(cache, 'main-'))
let code = 0
try {
  const build = spawnSync(process.execPath, ['node_modules/electron-vite/bin/electron-vite.js', 'build'], { cwd: client, encoding: 'utf8', windowsHide: true, timeout: 120000 })
  process.stdout.write(build.stdout ?? ''); process.stderr.write(build.stderr ?? '')
  if (build.error || build.status !== 0) throw new Error(`主进程构建失败: ${build.error?.message ?? build.status}`)
  const baseEnv = { ...process.env, TUREAD_USER_DATA: data }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'TUREAD_DEV_BOOK', 'TUREAD_DEV_PROBE', 'TUREAD_DEV_SQLITE', 'TUREAD_DEV_MIGRATE', 'ELECTRON_RENDERER_URL']) delete baseEnv[key]
  const run = (env) => {
    const result = spawnSync(resolve(client, 'node_modules/electron/dist/electron.exe'), ['out/main/index.js'], { cwd: client, env: { ...baseEnv, ...env }, windowsHide: true, encoding: 'utf8', timeout: 60000 })
    process.stdout.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? '')
    if (result.error || result.status !== 0) throw new Error(`历史主进程检查执行失败: ${result.error?.message ?? result.status}`)
  }
  if (mode === 'sqlite') {
    run({ TUREAD_DEV_SQLITE: '1' })
    if (readFileSync(resolve(data, 'sqlite-spike/result.txt'), 'utf8').trim() !== 'OK') throw new Error('SQLite 历史结果文件未通过')
  } else {
    for (const kind of ['fixture', 'json']) {
      run({ TUREAD_DEV_MIGRATE: kind })
      run({ TUREAD_DEV_MIGRATE: 'verify' })
    }
  }
  console.log(`历史主进程 ${mode} 执行完成（兼容诊断，不升级为业务通过）`)
} catch (error) { console.error(error.message); code = 2 }
finally {
  if (!data.startsWith(`${cache}${sep}`)) throw new Error('拒绝清理隔离目录之外的路径')
  rmSync(data, { recursive: true, force: true })
}
process.exit(code)
