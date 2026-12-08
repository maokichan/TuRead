/* @test-asset
{
  "id": "runtime.electron-inspect",
  "kind": "diagnostic",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/renderer/src/components/FeatureCard.tsx",
    "client/src/main/index.ts"
  ],
  "proves": "仅在本次人工许可后采集真实应用画面及诊断数据；60s 活动预算后退出",
  "excludes": "人工视觉取证不构成自动验收，不作为业务通过依据",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "electron-inspect",
  "review": "When AppShell surface structure, navigation, book readiness or frame observation changes.",
  "exit": "When reliable real-application regressions replace this diagnostic or the observed interaction retires."
}
*/
import { launchApplication, repoRoot } from './electronSession.mjs'
import { requireVisualApproval } from '../../../ops/testing/access.mjs'
import { buildSamplePdf } from '../demo/sample-pdf.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

const visualApproval = requireVisualApproval(process.argv.slice(2))
let session
const report = { status: 'error', capability: 'diagnostic', findings: [], qualification: 'Structural/style observations and captured frames; not an approved screenshot baseline, exhaustive paint oracle, or an error-free application verdict.' }
const settle = async (page, selector) => page.locator(selector).evaluate(async (element) => {
  await Promise.race([
    (async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await Promise.all(element.getAnimations({ subtree: true }).filter((animation) => animation.effect?.getTiming().iterations !== Infinity).map((animation) => animation.finished.catch(() => {})))
    })(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Surface animations did not settle')), 5000))
  ])
})
try {
  session = await launchApplication({ name: 'electron-inspect', show: process.argv.includes('--show'), visualApproval, timeoutMs: 60000 })
  const { page, application, runDir } = session
  report.source = session.source
  report.runtime = await application.evaluate(({ app, BrowserWindow }) => ({ versions: process.versions, packaged: app.isPackaged, windows: BrowserWindow.getAllWindows().map((win) => ({ title: win.getTitle(), focused: win.isFocused(), visible: win.isVisible(), bounds: win.getBounds() })) }))
  const fixture = join(runDir, 'sample.pdf')
  buildSamplePdf(fixture, { textPages: 3 })
  report.fixture = relative(repoRoot, fixture).replaceAll('\\', '/')
  const editionId = await page.evaluate(async (path) => window.tureadDev.openBook(path), fixture)
  await page.evaluate((id) => window.tureadDev.openReader(id), editionId)
  await page.waitForFunction(() => Boolean(window.tureadDev.getReaderState().bookId) && Boolean(document.querySelector('.reader-scrim iframe')), null, { timeout: 45000 })
  await settle(page, '.reader-scrim')
  report.readerState = await page.evaluate(() => window.tureadDev.getReaderState())
  report.raf = await page.evaluate(() => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('rAF did not produce frames')), 3000)
    const gaps = []
    let previous = performance.now()
    const tick = (now) => {
      gaps.push(now - previous); previous = now
      if (gaps.length >= 12) { clearTimeout(timeout); resolve({ maxGapMs: Math.max(...gaps.slice(1)), samples: gaps.length }) }
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
  await page.keyboard.press('`')
  await page.locator('.reader-card-slot[data-open]').waitFor({ timeout: 10000 })
  await settle(page, '.reader-scrim')
  report.surfaces = await page.evaluate(() => {
    const scrim = document.querySelector('.reader-scrim')
    const underlays = [...scrim.parentElement.children].filter((element) => element !== scrim && getComputedStyle(element).display !== 'none')
    const describe = (element) => ({ className: element.className, background: getComputedStyle(element).backgroundColor, shadow: getComputedStyle(element).boxShadow, bounds: element.getBoundingClientRect().toJSON() })
    return { reader: describe(scrim.querySelector('.feature-card')), rail: [...document.querySelectorAll('.rail-card')].map(describe), underlays: underlays.map((element) => describe(element.querySelector('.feature-card') ?? element)) }
  })
  await page.screenshot({ path: join(runDir, 'reader-cards.png') })
  if (process.argv.includes('--underlay-ab')) {
    await page.evaluate(() => {
      const scrim = document.querySelector('.reader-scrim')
      window.__tureadUnderlays = [...scrim.parentElement.children].filter((element) => element !== scrim && getComputedStyle(element).display !== 'none').map((element) => ({ element, style: element.getAttribute('style') }))
      for (const { element } of window.__tureadUnderlays) element.style.visibility = 'hidden'
    })
    try {
      await page.screenshot({ path: join(runDir, 'reader-cards-underlay-suppressed.png') })
      report.intervention = 'Diagnostic A/B only: temporarily hid underlying sibling surfaces, captured comparison, restored their original style attributes before navigation. Not an acceptance path.'
    } finally {
      await page.evaluate(() => { for (const { element, style } of window.__tureadUnderlays) { if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style) } })
    }
  }
  const framesDir = join(runDir, 'transition-frames')
  await mkdir(framesDir)
  const cdp = await page.context().newCDPSession(page)
  const frameWrites = []
  let frameIndex = 0
  cdp.on('Page.screencastFrame', (event) => {
    const index = frameIndex++
    frameWrites.push(writeFile(join(framesDir, `${String(index).padStart(3, '0')}.png`), Buffer.from(event.data, 'base64')))
    void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  await page.evaluate(() => {
    window.__tureadTransition = []
    const started = performance.now()
    const observe = () => {
      const scrim = document.querySelector('.reader-scrim')
      const style = getComputedStyle(scrim)
      const underlays = [...scrim.parentElement.children].filter((element) => element !== scrim && getComputedStyle(element).display !== 'none')
      window.__tureadTransition.push({ elapsedMs: performance.now() - started, ...window.tureadDev.getUiState(), display: style.display, opacity: Number(style.opacity), underlays: underlays.length })
      if (performance.now() - started < 700) requestAnimationFrame(observe)
    }
    requestAnimationFrame(observe)
  })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.waitForFunction(() => window.tureadDev.getUiState().activeFeature === 'settings', null, { timeout: 10000 })
  await page.waitForFunction(() => window.__tureadTransition.at(-1)?.elapsedMs >= 700, null, { timeout: 5000 })
  await cdp.send('Page.stopScreencast')
  await Promise.all(frameWrites)
  report.transition = await page.evaluate(() => window.__tureadTransition)
  report.frames = frameIndex
  report.findings.push({ id: 'reader-underlay', observed: report.surfaces.underlays.some((surface) => surface.shadow !== 'none'), basis: 'A visible sibling surface with shadow exists beneath actual reader/card surfaces.' })
  report.findings.push({ id: 'transition-underlay', observed: report.transition.some((sample) => sample.readerClosing && sample.display !== 'none' && sample.opacity < 0.95 && sample.underlays > 0), basis: 'During real settings-button navigation, reader opacity falls while a sibling surface remains displayed; inspect captured frames for visual confirmation.' })
  report.windowAfter = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((win) => ({ title: win.getTitle(), focused: win.isFocused() })))
  await page.screenshot({ path: join(runDir, 'settings.png') })
  report.status = 'completed'
} catch (error) {
  report.error = String(error)
  process.exitCode = 2
} finally {
  if (session) {
    try { await session.close(); report.cleaned = true } catch (error) { report.cleanupError = String(error); report.status = 'error'; process.exitCode = 2 }
    report.consoleIssues = session.messages.filter((message) => message.type === 'error' || message.type === 'pageerror')
    await writeFile(join(session.runDir, 'result.json'), JSON.stringify(report, null, 2))
  }
}
console.log(JSON.stringify({ ...report, source: report.source ? 'HEAD and built-file SHA256 fingerprints in source.json' : undefined, transition: report.transition ? `${report.transition.length} samples; see result.json` : undefined, artifacts: session ? relative(repoRoot, session.runDir).replaceAll('\\', '/') : undefined }, null, 2))
