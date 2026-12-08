/** Log-driven probes own their process; Playwright is loaded only for human-approved visual diagnostics. */
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile, cp, rm, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve, relative, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const repoRoot = resolve(clientRoot, '..')
export const definitions = JSON.parse(await readFile(join(clientRoot, 'src/shared/probes.json'), 'utf8'))
const execFileAsync = promisify(execFile)

export async function launchApplication({ name, book, show = false, probe = null, build = true, visualApproval = null, timeoutMs = 180000, resident = false } = {}) {
  if (!visualApproval && !probe && !book) throw new Error('自动启动须指定已登记的日志探针；视觉诊断须有本次人工许可')
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 180000) throw new Error('Session timeout must be 100..180000ms')
  const runDir = join(repoRoot, 'logs/testing', `${name}-${Date.now()}-${randomUUID().slice(0, 8)}`)
  const userData = join(runDir, 'user-data')
  await mkdir(userData, { recursive: true })
  const env = { ...process.env, TUREAD_USER_DATA: userData, TUREAD_DEV_QUIET: show ? '0' : '1' }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'TUREAD_DEV_BOOK', 'TUREAD_DEV_PROBE', 'TUREAD_DEV_KEEPALIVE', 'TUREAD_DEV_CDP', 'TUREAD_DEV_OFFSCREEN', 'TUREAD_DEV_SQLITE', 'TUREAD_DEV_MIGRATE']) delete env[key]
  if (book) env.TUREAD_DEV_BOOK = resolve(book)
  // The main process persists the terminal probe record; no remote DOM query is needed.
  if (probe) env.TUREAD_DEV_PROBE = probe
  if (probe || book) env.TUREAD_DEV_TIMEOUT_MS = String(timeoutMs)
  if (resident) env.TUREAD_DEV_KEEPALIVE = '1'
  let application
  let deadline
  const controller = new AbortController()
  const messages = []
  let closing
  const cancel = () => {
    controller.abort(new Error('Session cancelled'))
    process.exitCode = 130
    void close().catch((error) => { console.error(String(error)); process.exitCode = 2 })
  }
  const close = () => closing ??= (async () => {
      clearTimeout(deadline)
      controller.abort(new Error('Probe session closed'))
      try {
        if (application) {
          let timer
          let closeError
          try {
            await Promise.race([
              application.close(),
              new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Electron close exceeded 10s')), 10000) })
            ])
          } catch (error) {
            closeError = error
            const child = application.process()
            if (child.exitCode === null) {
              if (process.platform === 'win32') await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 })
              else child.kill('SIGKILL')
            }
          } finally {
            clearTimeout(timer)
          }
          if (closeError) throw closeError
        }
      } finally {
        process.off('SIGINT', cancel)
        process.off('SIGTERM', cancel)
        const appLog = join(userData, 'logs/app.jsonl')
        if (existsSync(appLog)) await cp(appLog, join(runDir, 'app.jsonl'))
        await writeFile(join(runDir, 'console.json'), JSON.stringify(messages, null, 2))
        const rel = relative(runDir, userData)
        if (!rel || rel.startsWith('..') || resolve(runDir, rel) !== userData) throw new Error('Refusing cleanup outside this generated run directory')
        await rm(userData, { recursive: true, force: true })
      }
  })()
  try {
    if (build) {
      const built = await execFileAsync(process.execPath, [join(clientRoot, 'node_modules/electron-vite/bin/electron-vite.js'), 'build'], { cwd: clientRoot, env, timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
      await writeFile(join(runDir, 'build.log'), built.stdout + built.stderr)
    }
    let page
    if (visualApproval) {
      const { _electron } = await import('playwright-core')
      application = await _electron.launch({ executablePath: join(clientRoot, 'node_modules/electron/dist/electron.exe'), args: [clientRoot], cwd: clientRoot, env, timeout: 15000 })
      page = await application.firstWindow({ timeout: 15000 })
      page.setDefaultTimeout(5000)
      page.on('console', (message) => messages.push({ type: message.type(), text: message.text() }))
      page.on('pageerror', (error) => messages.push({ type: 'pageerror', text: String(error) }))
      await writeFile(join(runDir, 'visual-approval.json'), JSON.stringify({ reference: visualApproval, scope: name, timeoutMs }))
    } else {
      const child = spawn(join(clientRoot, 'node_modules/electron/dist/electron.exe'), [clientRoot], { cwd: clientRoot, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
      child.on('error', (error) => controller.abort(error))
      child.stderr.on('data', (data) => { if (messages.length < 100) messages.push({ type: 'stderr', text: data.toString().slice(0, 2048) }) })
      application = {
        process: () => child,
        async close() {
          if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
          if (process.platform === 'win32') {
            try { await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }) }
            catch (error) { if (child.exitCode === null && child.signalCode === null) throw error }
          }
          else { child.kill('SIGKILL'); await new Promise((resolve) => child.once('close', resolve)) }
        }
      }
    }
    deadline = setTimeout(() => {
      controller.abort(new Error(`Session exceeded ${timeoutMs}ms`))
      void close().catch((error) => { messages.push({ type: 'cleanup-error', text: String(error) }) })
    }, timeoutMs)
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    const source = { head: (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, windowsHide: true })).stdout.trim(), builtFiles: {} }
    const fingerprint = async (directory) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) await fingerprint(path)
        else if (/\.(?:js|css|html)$/.test(entry.name)) source.builtFiles[relative(clientRoot, path).replaceAll('\\', '/')] = createHash('sha256').update(await readFile(path)).digest('hex')
      }
    }
    await fingerprint(join(clientRoot, 'out'))
    await writeFile(join(runDir, 'source.json'), JSON.stringify(source, null, 2))
    const session = { application, page, runDir, userData, messages, source, close, signal: controller.signal }
    return { ...session, waitForTerminal: (definition) => waitForProbeLog(session, definition) }
  } catch (error) {
    await writeFile(join(runDir, 'setup-error.json'), JSON.stringify({ status: 'error', message: String(error) }, null, 2))
    try { await close() } catch (cleanupError) { await writeFile(join(runDir, 'cleanup-error.json'), JSON.stringify({ message: String(cleanupError) })) }
    throw new Error(`${String(error)}; setup artifacts: ${relative(repoRoot, runDir)}`)
  }
}

export async function readTerminalResult(session, expected) {
  const file = join(session.userData, 'logs/app.jsonl')
  if (!existsSync(file)) return null
  // A concurrently appended partial JSON line is not a record yet.
  const lines = (await readFile(file, 'utf8')).split('\n').slice(0, -1)
  let terminal = null
  for (const line of lines.reverse()) {
    try {
      const entry = JSON.parse(line)
      if (!entry.scope?.startsWith('probe:') || (expected && entry.scope !== `probe:${expected.name}`)) continue
      const result = JSON.parse(entry.msg)
      if (!['passed', 'failed', 'completed', 'skipped', 'error'].includes(result.status)) continue
      if (expected && (result.name !== expected.name || result.outcome !== expected.outcome)) continue
      if (typeof result.message !== 'string' || !Number.isFinite(result.finishedAt)) continue
      terminal ??= result
      if (result.status === 'failed' || result.status === 'error') return result
    } catch { /* Other application logs are not terminal probe records. */ }
  }
  return terminal
}

export async function waitForProbeLog(session, expected) {
  while (true) {
    session.signal.throwIfAborted()
    const result = await readTerminalResult(session, expected)
    if (result) return result
    const child = session.application.process()
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Probe process exited without a matching terminal log record')
    await delay(100, undefined, { signal: session.signal })
  }
}
