/* @test-asset {"id":"runtime.probe-launcher","kind":"diagnostic","target":["client/src/renderer/src/dev/probeRegistry.ts","client/src/shared/probes.json"],"proves":"Launches a named legacy probe in isolated real Electron and preserves its declared result category and unified logs.","excludes":"Discovery list output and diagnostic completion are not business acceptance; legacy assertions retain their stated gaps.","lifecycle":"permanent","trigger":"manual","runner":"probe-list","review":"When probe names, runtime prerequisites or legacy result interpretation change.","exit":"When the application probe launcher is replaced or its targets retire."} */
import { definitions, launchApplication, readTerminalResult, repoRoot } from './electronSession.mjs'
import { resolve, join } from 'node:path'
import { writeFile } from 'node:fs/promises'

const args = process.argv.slice(2)
if (args.includes('--list')) {
  console.log(JSON.stringify(definitions, null, 2))
} else {
  const name = args[0]
  const definition = definitions[name]
  const bookIndex = args.indexOf('--book')
  const book = bookIndex >= 0 ? args[bookIndex + 1] : undefined
  const residenceIndex = args.indexOf('--residence-ms')
  const residenceMs = residenceIndex >= 0 ? Number(args[residenceIndex + 1]) : 0
  if (!definition || (definition.requiresBook && !book) || (definition.resident && (!Number.isFinite(residenceMs) || residenceMs <= 0 || residenceMs > 60000))) {
    console.error(JSON.stringify({ status: 'error', message: !definition ? `Unknown probe: ${name}` : definition.requiresBook && !book ? `${name} requires --book <path>` : `${name} requires --residence-ms <1..60000>; readiness is diagnostic only` }))
    process.exitCode = 2
  } else {
    let session
    let result
    try {
      session = await launchApplication({ name: `probe-${name}`, probe: name === 'self-check' ? null : name, book: book ? resolve(repoRoot, book) : undefined, show: args.includes('--show') })
      await session.page.waitForFunction(() => {
        const state = window.tureadDev?.probes.state()
        return state && !['idle', 'running'].includes(state.status)
      }, null, { timeout: 180000 })
      result = await session.page.evaluate(() => window.tureadDev.probes.state())
      if (definition.resident) {
        await new Promise((resolve) => setTimeout(resolve, residenceMs))
        result.residenceMs = residenceMs
      }
      process.exitCode = result.status === 'passed' || result.status === 'completed' ? 0 : result.status === 'skipped' ? 3 : 1
    } catch (error) {
      result = session ? await readTerminalResult(session) : null
      result ??= { status: 'error', name, message: String(error) }
      process.exitCode = result.status === 'failed' ? 1 : result.status === 'skipped' ? 3 : 2
    } finally {
      if (session) {
        try { await session.close(); result.cleaned = true } catch (error) { result.cleanupError = String(error); process.exitCode = 2 }
        await writeFile(join(session.runDir, 'result.json'), JSON.stringify(result, null, 2))
      }
    }
    console.log(JSON.stringify({ ...result, artifacts: session ? session.runDir.replace(repoRoot + '\\', '').replaceAll('\\', '/') : undefined }))
  }
}
