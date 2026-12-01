/** Owns isolated Electron launch/cleanup; browsers are supplied by the application's Electron runtime. */
import { _electron } from 'playwright-core'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile, cp, rm, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve, relative, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash } from 'node:crypto'

export const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const repoRoot = resolve(clientRoot, '..')
export const definitions = JSON.parse(await readFile(join(clientRoot, 'src/shared/probes.json'), 'utf8'))
const execFileAsync = promisify(execFile)

export async function launchApplication({ name, book, show = false, probe = null, build = true } = {}) {
  const runDir = join(repoRoot, 'logs/testing', `${name}-${Date.now()}-${randomUUID().slice(0, 8)}`)
  const userData = join(runDir, 'user-data')
  await mkdir(userData, { recursive: true })
  const env = { ...process.env, TUREAD_USER_DATA: userData, TUREAD_DEV_QUIET: show ? '0' : '1' }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'TUREAD_DEV_BOOK', 'TUREAD_DEV_PROBE', 'TUREAD_DEV_KEEPALIVE', 'TUREAD_DEV_CDP', 'TUREAD_DEV_OFFSCREEN', 'TUREAD_DEV_SQLITE', 'TUREAD_DEV_MIGRATE']) delete env[key]
  if (book) env.TUREAD_DEV_BOOK = resolve(book)
  // KEEPALIVE lets the driver collect the final IPC state before gracefully closing the application.
  if (probe) env.TUREAD_DEV_PROBE = probe
  if (probe || book) env.TUREAD_DEV_KEEPALIVE = '1'
  let application
  const messages = []
  let closed = false
  const close = async () => {
      if (closed) return
      closed = true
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
        const appLog = join(userData, 'logs/app.jsonl')
        if (existsSync(appLog)) await cp(appLog, join(runDir, 'app.jsonl'))
        await writeFile(join(runDir, 'console.json'), JSON.stringify(messages, null, 2))
        const rel = relative(runDir, userData)
        if (!rel || rel.startsWith('..') || resolve(runDir, rel) !== userData) throw new Error('Refusing cleanup outside this generated run directory')
        await rm(userData, { recursive: true, force: true })
      }
  }
  try {
    if (build) {
      const built = await execFileAsync(process.execPath, [join(clientRoot, 'node_modules/electron-vite/bin/electron-vite.js'), 'build'], { cwd: clientRoot, env, timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
      await writeFile(join(runDir, 'build.log'), built.stdout + built.stderr)
    }
    application = await _electron.launch({ executablePath: join(clientRoot, 'node_modules/electron/dist/electron.exe'), args: [clientRoot], cwd: clientRoot, env, timeout: 45000 })
    const page = await application.firstWindow({ timeout: 45000 })
    page.on('console', (message) => messages.push({ type: message.type(), text: message.text() }))
    page.on('pageerror', (error) => messages.push({ type: 'pageerror', text: String(error) }))
    await page.waitForFunction(() => Boolean(window.tureadDev), null, { timeout: 45000 })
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
    return { application, page, runDir, userData, messages, source, close }
  } catch (error) {
    await writeFile(join(runDir, 'setup-error.json'), JSON.stringify({ status: 'error', message: String(error) }, null, 2))
    try { await close() } catch (cleanupError) { await writeFile(join(runDir, 'cleanup-error.json'), JSON.stringify({ message: String(cleanupError) })) }
    throw new Error(`${String(error)}; setup artifacts: ${relative(repoRoot, runDir)}`)
  }
}

export async function readTerminalResult(session) {
  const file = join(session.userData, 'logs/app.jsonl')
  if (!existsSync(file)) return null
  const lines = (await readFile(file, 'utf8')).trim().split('\n')
  for (const line of lines.reverse()) {
    try {
      const entry = JSON.parse(line)
      if (!entry.scope?.startsWith('probe:')) continue
      const result = JSON.parse(entry.msg)
      if (['passed', 'failed', 'completed', 'skipped', 'error'].includes(result.status)) return result
    } catch { /* Other application logs are not terminal probe records. */ }
  }
  return null
}
