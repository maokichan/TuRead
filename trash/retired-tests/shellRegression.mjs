/* @test-asset
{
  "id": "runtime.shell-regression",
  "kind": "diagnostic",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/renderer/src/components/FeatureCard.tsx",
    "client/src/renderer/src/features/ReaderFeature/index.tsx",
    "client/src/renderer/src/features/ReaderFeature/useReaderOpening.ts",
    "client/src/core/adapters/render/kookitRenderAdapter.ts",
    "client/src/core/domain/readerWidth.ts",
    "client/src/renderer/src/features/SettingsFeature",
    "client/src/renderer/src/features/appearance.ts",
    "client/src/renderer/src/components/ThemeModeSwitch.tsx",
    "client/src/renderer/src/components/themeTransition.ts",
    "client/src/renderer/src/features/ReaderFeature/useReaderFullscreen.ts",
    "client/src/renderer/src/features/ReaderFeature/usePdfLayoutSync.ts",
    "client/src/renderer/src/styles.css"
  ],
  "proves": "保留旧 DOM 驱动源码供探针迁移；执行已阻断，不再声明业务验收",
  "excludes": "不运行 CDP、不产出截图、不提供现行产品覆盖；旧报告不能作为新政策下验收",
  "lifecycle": "temporary",
  "trigger": "manual",
  "runner": "shell-regression",
  "review": "AppShell 转场、双卡布局 tokens、ReaderOpening 或 kookitRenderAdapter 排版契约变化时",
  "exit": "对应动作场景、应用内探针、日志断言与故障检测证据落地后退出旧入口及专属辅助",
  "task": "probe-log-migration"
}
*/
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { buildSampleBook } from '../demo/sample-book.mjs'
import { buildSamplePdf } from '../demo/sample-pdf.mjs'
import { launchApplication } from './electronSession.mjs'
import { enforceAccess } from '../../../ops/testing/access.mjs'
enforceAccess({ access: 'blocked' }, process.argv.slice(2))

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

// Fault modes exercise the same assertions against representative regressions; never accepted as product runs.
const fault = process.argv.find((arg) => arg.startsWith('--fault='))?.slice(8)
assert(!fault || ['underlay', 'pdf-reset', 'toc-zero', 'theme-instant'].includes(fault), `unknown fault: ${fault}`)

async function settle(page) {
  await page.locator('.reader-scrim').evaluate(async (element) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.all(element.getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => {})))
  })
}

async function readerReady(page) {
  await page.waitForFunction(() => {
    const state = window.tureadDev.getReaderState()
    const doc = document.querySelector('#page-area iframe')?.contentDocument
    return Boolean(doc?.body && (state.format === 'PDF'
      ? [...doc.querySelectorAll('.pdf-container iframe')]
        .some((frame) => frame.contentDocument?.querySelector('canvas')?.width > 0)
      : state.position.chapterHref))
  }, null, { timeout: 20000 })
  await settle(page)
}

async function checkGlobalFullscreen(session) {
  const { page } = session
  const win = await session.application.browserWindow(page)
  await page.getByRole('button', { name: '全屏（F11）', exact: true }).click()
  await page.getByRole('button', { name: '退出全屏（F11）', exact: true }).waitFor()
  assert(await win.evaluate((w) => w.isFullScreen()), 'global fullscreen did not enter')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.waitForFunction(() => window.tureadDev.getUiState().activeFeature === 'settings')
  assert(await win.evaluate((w) => w.isFullScreen()), 'switching from library to settings revoked global fullscreen')
  await page.getByRole('button', { name: '书架', exact: true }).click()
  await page.waitForFunction(() => window.tureadDev.getUiState().activeFeature === 'library')
  assert(await win.evaluate((w) => w.isFullScreen()), 'returning to library revoked global fullscreen')
  await page.getByRole('button', { name: '退出全屏（F11）', exact: true }).click()
  await page.getByRole('button', { name: '全屏（F11）', exact: true }).waitFor()
  assert(!(await win.evaluate((w) => w.isFullScreen())), 'global fullscreen did not exit')
  return { keptAcrossNavigation: true }
}

async function changeParams(page, patch) {
  const changed = await page.evaluate(async (value) => {
    const current = { readerMode: 'scroll', pdfZoom: 100,
      ...await window.tureadDev.container.store.getSetting('readerSettings', {}) }
    if (Object.entries(value).every(([key, setting]) => current[key] === setting)) return false
    window.__previousReaderFrame = document.querySelector('#page-area iframe')
    if (!window.tureadDev.setReaderParams(value)) throw new Error('reader parameters not registered')
    return true
  }, patch)
  if (changed) await page.waitForFunction(() => {
    const frame = document.querySelector('#page-area iframe')
    return frame && frame !== window.__previousReaderFrame
  }, null, { timeout: 20000 })
  await readerReady(page)
}

async function checkAdaptiveReading(session) {
  const { page } = session
  const width = () => page.evaluate(() => ({
    actual: document.getElementById('page-area').getBoundingClientRect().width,
    font: window.tureadDev.container.render.getTextFontSize(),
    pad: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-pad-x')),
    available: innerWidth - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'))
      - 2 * parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--inset-x'))
  }))
  if (!(await page.locator('.reader-controls').isVisible())) await page.keyboard.press('p')
  const row = page.locator('.reader-controls__field').filter({ hasText: '紙寬' })
  const measured = {}
  for (const label of ['窄', '標準', '寬', '填滿']) {
    await row.getByRole('button', { name: label, exact: true }).click()
    measured[label] = await width()
  }
  assert(measured['窄'].actual < measured['標準'].actual && measured['標準'].actual < measured['寬'].actual,
    `semantic measures not increasing: ${JSON.stringify(measured)}`)
  assert(Math.abs(measured['填滿'].actual - measured['填滿'].available) < 2, `fill did not use viewport: ${JSON.stringify(measured['填滿'])}`)
  const win = await session.application.browserWindow(page)
  const originalBounds = await win.evaluate((w) => w.getBounds())
  await win.evaluate((w) => w.setSize(820, 720))
  await page.waitForFunction((old) => innerWidth < old, measured['填滿'].available, { timeout: 5000 })
  const resized = await width()
  assert(Math.abs(resized.actual - resized.available) < 2, `fill did not follow resize: ${JSON.stringify(resized)}`)
  await win.evaluate((w, bounds) => w.setBounds(bounds), originalBounds)
  await page.waitForFunction((old) => innerWidth > old, resized.available, { timeout: 5000 })
  await row.getByRole('button', { name: '標準', exact: true }).click()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const input = page.getByRole('spinbutton', { name: '標準紙寬行長', exact: true })
  await input.fill('36')
  await input.press('Enter')
  await page.waitForFunction(async () => (await window.tureadDev.container.store.getSetting('readerLayout', {})).widthPresets?.standard === 36)
  await page.locator('.tag-rail button').first().click()
  await readerReady(page)
  const configured = await width()
  const expected = Math.min(configured.available, configured.font * 36 + configured.pad * 2)
  assert(Math.abs(configured.actual - expected) < 2, `configured line measure not applied: ${JSON.stringify({configured, expected})}`)
  await page.screenshot({ path: join(session.runDir, 'semantic-paper-width.png') })

  // System mode changes must update the sidebar value as well as the actual theme.
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark'
    && document.querySelector('.theme-mode-switch')?.textContent === '暗')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light'
    && document.querySelector('.theme-mode-switch')?.textContent === '明')
  await page.waitForFunction(() => !document.documentElement.classList.contains('theme-fade'))

  const colors = () => page.evaluate(() => {
    const doc = document.querySelector('#page-area iframe').contentDocument
    return { shell: getComputedStyle(document.querySelector('.chrome-base')).backgroundColor,
      paper: doc.defaultView.getComputedStyle(doc.body).backgroundColor,
      theme: document.documentElement.dataset.theme }
  })
  const before = await colors()
  if (fault === 'theme-instant') await page.evaluate(() => document.documentElement.style.setProperty('--dur-theme', '0ms'))
  await page.getByRole('button', { name: '切換明暗', exact: true }).click()
  await page.waitForTimeout(300)
  const middle = await colors()
  await page.screenshot({ path: join(session.runDir, 'theme-midpoint.png') })
  await page.waitForFunction(() => !document.documentElement.classList.contains('theme-fade'))
  const after = await colors()
  assert(before.theme !== after.theme, 'sidebar mode action did not change mode')
  assert(middle.shell !== before.shell && middle.shell !== after.shell, `shell did not show intermediate colors: ${JSON.stringify({ before, middle, after })}`)
  assert(middle.paper !== before.paper && middle.paper !== after.paper, `book did not show intermediate colors: ${JSON.stringify({ before, middle, after })}`)
  const persisted = await page.evaluate(() => window.tureadDev.container.store.getSetting('appearance', {}))
  assert(persisted.theme?.mode === (after.theme.endsWith('dark') ? 'dark' : 'light'), 'mode action was not persisted')
  await page.screenshot({ path: join(session.runDir, 'theme-complete.png') })
  return { measured, resized, configured, colors: { before, middle, after }, persisted }
}

async function checkPdfThemeFade(session) {
  const { page } = session
  await page.evaluate(() => window.tureadDev.container.render.goToChapter(4))
  await readerReady(page)
  await page.waitForFunction(() => !document.querySelector('.pdf-continuity-overlay'))
  const before = await page.evaluate(() => {
    window.__pdfThemeFrame = document.querySelector('#page-area iframe')
    return window.tureadDev.getReaderState().position.chapterDocIndex
  })
  await page.getByRole('button', { name: '切換明暗', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.pdf-continuity-overlay')
    && parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--theme-progress')) > 0.2)
  const frame = await page.evaluate(() => ({
    progress: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--theme-progress')),
    opacity: parseFloat(getComputedStyle(document.querySelector('.pdf-continuity-overlay')).opacity)
  }))
  const snapshot = await page.evaluate(() => {
    const stage = document.getElementById('page-area').getBoundingClientRect()
    const overlay = document.querySelector('.pdf-continuity-overlay')
    const copies = [...overlay.querySelectorAll('canvas')].map((canvas) => canvas.getBoundingClientRect())
    const visible = copies.filter((rect) => rect.right > stage.left && rect.left < stage.right
      && rect.bottom > stage.top && rect.top < stage.bottom)
    return { visibleCopies: visible.length, stageTop: stage.top, snapshotTop: visible[0]?.top }
  })
  assert(snapshot.visibleCopies > 0, `old PDF snapshot did not contain the current page: ${JSON.stringify(snapshot)}`)
  assert(Math.abs(frame.opacity - (1 - frame.progress)) < 0.08, `PDF is on a different theme clock: ${JSON.stringify(frame)}`)
  await page.screenshot({ path: join(session.runDir, 'pdf-theme-fade.png') })
  await page.waitForFunction(() => !document.documentElement.classList.contains('theme-fade'))
  assert(await page.evaluate(() => document.querySelector('#page-area iframe') === window.__pdfThemeFrame), 'theme change reopened the PDF')
  assert(await page.evaluate(() => window.tureadDev.getReaderState().position.chapterDocIndex) === before, 'theme change moved the PDF')
  await page.getByRole('button', { name: '切換明暗', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.pdf-continuity-overlay'))
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => !document.querySelector('.pdf-continuity-overlay'), null, { timeout: 1000 })
  await page.waitForFunction(() => !document.documentElement.classList.contains('theme-fade'))
  await readerReady(page)
  return { ...frame, snapshot, sameFrameAndPage: true, userInputCancelled: true }
}

async function checkThemeClock(session) {
  const { page } = session
  if (!(await page.locator('.reader-controls').isVisible())) await page.keyboard.press('p')
  const spacing = await page.evaluate(() => {
    const theme = document.querySelector('.theme-mode-switch').getBoundingClientRect()
    const setting = document.querySelector('button[aria-label="设置"]').getBoundingClientRect()
    const nav = document.querySelector('button[aria-label="书架"]').getBoundingClientRect()
    return { themeHeight: theme.height, settingHeight: setting.height, navHeight: nav.height, gap: setting.top - theme.bottom }
  })
  assert(spacing.themeHeight === spacing.navHeight && spacing.settingHeight === spacing.navHeight, `sidebar action height mismatch: ${JSON.stringify(spacing)}`)
  await page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const rgba = (value) => { context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data] }
    const read = () => {
      const doc = document.querySelector('#page-area iframe')?.contentDocument
      const paragraph = doc?.querySelector('p')
      const label = document.querySelector('.reader-controls__label')
      const button = document.querySelector('.theme-mode-switch__label')
      return { shell: rgba(getComputedStyle(document.querySelector('.chrome-base')).backgroundColor),
        label: rgba(getComputedStyle(label).color),
        text: rgba(doc.defaultView.getComputedStyle(paragraph).webkitTextFillColor),
        paper: rgba(doc.defaultView.getComputedStyle(doc.body).backgroundColor),
        button: rgba(getComputedStyle(button).backgroundColor) }
    }
    const watch = window.__themeWatch = { frames: [], before: read(), start: 0, running: true }
    document.querySelector('.theme-mode-switch').addEventListener('click', () => { watch.start = performance.now() }, { once: true })
    const tick = () => {
      if (!watch.running) return
      if (watch.start) watch.frames.push({ inline: document.documentElement.style.getPropertyValue('--bg'), t: performance.now() - watch.start,
        theme: document.documentElement.dataset.theme,
        progress: document.documentElement.classList.contains('theme-fade')
          ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--theme-progress')) || 0 : 1,
        colors: read() })
      requestAnimationFrame(tick)
    }
    watch.theme = document.documentElement.dataset.theme
    watch.read = read
    requestAnimationFrame(tick)
  })
  await page.getByRole('button', { name: '切換明暗', exact: true }).click()
  await page.waitForFunction(() => window.__themeWatch.frames.some((f) => f.theme !== window.__themeWatch.theme))
  await page.waitForFunction(() => !document.documentElement.classList.contains('theme-fade'))
  const watch = await page.evaluate(() => { const w = window.__themeWatch; w.running = false; return { ...w, read: undefined, after: w.read() } })
  await writeFile(join(session.runDir, 'theme-color-frames.json'), JSON.stringify(watch, null, 2))
  const changed = watch.frames.find((f) => f.theme !== watch.theme)
  assert(changed && changed.t >= 90, `page changed before button inversion: ${JSON.stringify(changed)}`)
  assert(watch.frames.some((f) => f.t < changed.t && f.colors.button[3] > 128), 'button did not invert before the page')
  const middle = watch.frames.filter((f) => f.theme !== watch.theme && f.progress > 0.15 && f.progress < 0.85)
  assert(middle.length >= 5, 'insufficient transition frames')
  const delta = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]))
  let maxError = 0
  for (const key of ['shell', 'label', 'text', 'paper']) {
    const total = delta(watch.after[key], watch.before[key])
    if (total < 10) continue
    for (const frame of middle) {
      const observed = delta(frame.colors[key], watch.before[key]) / total
      maxError = Math.max(maxError, Math.abs(observed - frame.progress))
    }
  }
  assert(maxError < 0.18, `text and page colors follow different clocks: ${maxError}`)
  await page.screenshot({ path: join(session.runDir, 'theme-clock-complete.png') })
  return { spacing, firstPageChangeMs: changed.t, samples: watch.frames.length, maxProgressError: maxError }
}

async function checkReadingFullscreen(session) {
  const { page } = session
  const win = await session.application.browserWindow(page)
  await page.getByRole('button', { name: '全屏（F11）', exact: true }).click()
  await page.getByRole('button', { name: '退出全屏（F11）', exact: true }).waitFor()
  await page.getByRole('button', { name: '书架', exact: true }).click()
  await page.waitForFunction(() => window.tureadDev.getUiState().activeFeature === 'library')
  assert(await win.evaluate((w) => w.isFullScreen()), 'leaving reader revoked manually entered fullscreen')
  await page.locator('.tag-rail button').first().click()
  await readerReady(page)
  await page.getByRole('button', { name: '退出全屏（F11）', exact: true }).click()
  await page.getByRole('button', { name: '全屏（F11）', exact: true }).waitFor()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const row = page.getByText('進入時全屏', { exact: true }).locator('..')
  await row.getByRole('button', { name: '開', exact: true }).click()
  await page.waitForFunction(async () => (await window.tureadDev.container.store.getSetting('appearance', {})).readerFullscreen === true)
  await page.locator('.tag-rail button').first().click()
  await page.getByRole('button', { name: '退出全屏（F11）', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '全屏（F11）', exact: true }).waitFor()
  assert(await page.evaluate(() => window.tureadDev.getUiState().activeFeature === 'reader'), 'Escape closed reader instead of exiting fullscreen')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await row.getByRole('button', { name: '關', exact: true }).click()
  await page.waitForFunction(async () => (await window.tureadDev.container.store.getSetting('appearance', {})).readerFullscreen === false)
  await page.locator('.tag-rail button').first().click()
  await readerReady(page)
  assert(!(await win.evaluate((w) => w.isFullScreen())), 'disabled preference still auto-entered fullscreen')
  return { manualKept: true, livePreference: true, escapeStayedOut: true }
}

async function measureDualCardAndPaperStill(page) {
  // Ensure controls card starts closed
  const initiallyOpen = await page.evaluate(() =>
    Boolean(document.querySelector('.reader-scrim')?.hasAttribute('data-card-open'))
  )
  if (initiallyOpen) {
    await page.keyboard.press('p')
    await settle(page)
  }

  const startSampler = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const scrim = document.querySelector('.reader-scrim')
          const stage = scrim?.querySelector('.reader-stage')
          const slot = scrim?.querySelector('.reader-card-slot')
          if (!scrim || !stage || !slot) {
            resolve({ error: 'scrim/stage/slot missing' })
            return
          }
          const samples = []
          const t0 = performance.now()
          const tick = () => {
            samples.push({
              left: stage.getBoundingClientRect().left,
              width: stage.getBoundingClientRect().width
            })
            if (performance.now() - t0 < 450) requestAnimationFrame(tick)
            else resolve({ samples })
          }
          requestAnimationFrame(tick)
        })
    )

  const restLeft = await page.evaluate(() => {
    const stage = document.querySelector('.reader-scrim .reader-stage')
    return stage ? stage.getBoundingClientRect().left : -1
  })
  assert(restLeft >= 0, 'reader-stage missing before opening controls card')

  const openSamplerPromise = startSampler()
  await page.keyboard.press('p')
  const openSampler = await openSamplerPromise
  await settle(page)

  if (fault === 'underlay') await page.evaluate(() => {
    const scrim = document.querySelector('.reader-scrim')
    const library = [...scrim.parentElement.children].find((node) => node !== scrim && node.querySelector('.feature-card'))
    if (!library) throw new Error('fault injection could not find library surface')
    library.style.display = 'block'
  })

  const openInspection = await page.evaluate(() => {
    const scrim = document.querySelector('.reader-scrim')
    const stage = scrim?.querySelector('.reader-stage')
    const slot = scrim?.querySelector('.reader-card-slot')
    const mainSlot = slot?.previousElementSibling
    const readerCard = mainSlot?.querySelector('.feature-card') ?? mainSlot
    const railCard = scrim?.querySelector('.rail-card')
    if (!scrim || !stage || !slot || !mainSlot || !readerCard || !railCard) {
      return { error: 'dual-card DOM nodes missing when controls card open' }
    }
    const scrimRect = scrim.getBoundingClientRect()
    const mainRect = mainSlot.getBoundingClientRect()
    const cardRect = railCard.getBoundingClientRect()
    const scrimCs = getComputedStyle(scrim)
    const railCs = getComputedStyle(railCard)
    const readerCs = getComputedStyle(readerCard)
    return {
      underlays: [...scrim.parentElement.children].filter((node) => node !== scrim &&
        node.querySelector('.feature-card') && node.getBoundingClientRect().width > 0 &&
        getComputedStyle(node).visibility !== 'hidden').length,
      openLeft: stage.getBoundingClientRect().left,
      siblingGap: Math.round(cardRect.left - mainRect.right),
      railGap: Math.round(Number.parseFloat(scrimCs.getPropertyValue('--rail-gap')) || 16),
      cardRightInset: Math.round(scrimRect.right - cardRect.right),
      cardWidth: Math.round(cardRect.width),
      cardRadius: railCs.borderRadius,
      cardBorder: railCs.borderTopWidth,
      railShadow: railCs.boxShadow,
      readerShadow: readerCs.boxShadow,
      readerBg: readerCs.backgroundColor,
      railBg: railCs.backgroundColor,
      baseBg: getComputedStyle(document.body).backgroundColor,
      expectedRadius: Number.parseFloat(scrimCs.getPropertyValue('--radius-panel'))
    }
  })
  assert(!openInspection.error, openInspection.error)
  assert(openInspection.underlays === 0, `expected 0 underlays in dual-card mode, got ${openInspection.underlays}`)
  assert(openInspection.railShadow === 'none' && openInspection.readerShadow === 'none', `unexpected card shadow: ${JSON.stringify(openInspection)}`)
  assert(openInspection.readerBg === openInspection.baseBg && openInspection.railBg === openInspection.baseBg,
    `cards must use base background: ${JSON.stringify(openInspection)}`)
  assert(Math.abs(openInspection.siblingGap - openInspection.railGap) <= 2, `dual-card gap mismatch: ${JSON.stringify(openInspection)}`)
  assert(Math.abs(openInspection.cardRightInset) <= 2, `rail-card not flush right: ${JSON.stringify(openInspection)}`)
  assert(Math.abs(Number.parseFloat(openInspection.cardRadius) - openInspection.expectedRadius) <= 0.6, `unexpected rail-card radius: ${openInspection.cardRadius}`)
  const bw = Number.parseFloat(openInspection.cardBorder)
  assert(bw > 0 && bw <= 1.5, `unexpected rail-card hairline border: ${openInspection.cardBorder}`)
  await page.screenshot({ path: join(session.runDir, 'dual-cards.png') })

  const closeSamplerPromise = startSampler()
  await page.keyboard.press('p')
  const closeSampler = await closeSamplerPromise
  await settle(page)
  const restLeft2 = await page.evaluate(() => document.querySelector('.reader-scrim .reader-stage')?.getBoundingClientRect().left ?? -1)

  const openSamples = openSampler.samples ?? []
  const closeSamples = closeSampler.samples ?? []
  const drift = (arr) => arr.reduce((m, s) => Math.max(m, Math.abs(s.left - restLeft)), 0)
  const driftOpen = Math.round(drift(openSamples) * 100) / 100
  const driftClose = Math.round(drift(closeSamples) * 100) / 100
  const widths = [...openSamples, ...closeSamples].map((sample) => sample.width)
  assert(Math.max(...widths) - Math.min(...widths) <= 1, 'tools changed paper width during transition')
  assert(openSamples.length + closeSamples.length >= 6, 'too few rAF samples during controls card transition')
  assert(driftOpen <= 1 && driftClose <= 1 && Math.abs(openInspection.openLeft - restLeft) <= 1 && Math.abs(restLeft2 - restLeft) <= 1, `paper drifted during transition: rest=${restLeft}, open=${openInspection.openLeft}, rest2=${restLeft2}, driftOpen=${driftOpen}, driftClose=${driftClose}`)

  return {
    siblingGap: openInspection.siblingGap,
    railGap: openInspection.railGap,
    cardWidth: openInspection.cardWidth,
    driftOpen,
    driftClose,
    backgrounds: { reader: openInspection.readerBg, rail: openInspection.railBg, base: openInspection.baseBg },
    samples: openSamples.length + closeSamples.length
  }
}

async function checkSettingsTransitionAndReturn(page) {
  await page.evaluate(() => window.tureadDev.container.render.goToChapter(1))
  await page.waitForFunction(() => window.tureadDev.getReaderState().position.chapterDocIndex === 1)
  await settle(page)
  const before = await page.evaluate(() => ({
    ui: window.tureadDev.getUiState(),
    reader: window.tureadDev.getReaderState()
  }))

  await page.evaluate(() => {
    window.__transitionWatch = { underlayCount: 0, nonHiddenFeatureCards: 0, running: true }
    const w = window.__transitionWatch
    const probeDom = () => {
      if (document.querySelectorAll('.feature-underlay').length > 0) w.underlayCount += 1
      const visibleCards = [...document.querySelectorAll('.feature-card')].filter((el) => el.getClientRects().length > 0)
      if (visibleCards.length > 1) w.nonHiddenFeatureCards = Math.max(w.nonHiddenFeatureCards, visibleCards.length)
      if (w.running) requestAnimationFrame(probeDom)
    }
    requestAnimationFrame(probeDom)
  })

  const framesDir = join(session.runDir, 'settings-frames')
  await mkdir(framesDir)
  const cdp = await page.context().newCDPSession(page)
  const writes = []
  let frames = 0
  cdp.on('Page.screencastFrame', (event) => {
    writes.push(writeFile(join(framesDir, `${String(frames++).padStart(3, '0')}.png`), Buffer.from(event.data, 'base64')))
    void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.waitForFunction(() => window.tureadDev.getUiState().activeFeature === 'settings', null, { timeout: 10000 })
  await settle(page)
  await page.screenshot({ path: join(session.runDir, 'settings.png') })
  await cdp.send('Page.stopScreencast')
  await Promise.all(writes)
  await cdp.detach()
  assert(frames >= 2, `insufficient settings transition frames: ${frames}`)

  const transitionWatch = await page.evaluate(() => {
    const w = window.__transitionWatch
    w.running = false
    return { underlayCount: w.underlayCount, nonHiddenFeatureCards: w.nonHiddenFeatureCards }
  })
  assert(transitionWatch.underlayCount === 0, `saw ${transitionWatch.underlayCount} frames with .feature-underlay during settings transition`)
  assert(transitionWatch.nonHiddenFeatureCards <= 1, `saw ${transitionWatch.nonHiddenFeatureCards} simultaneous visible feature cards`)

  await page.locator('.tag-rail button').first().click()
  await page.waitForFunction(() => window.tureadDev.getUiState().activeFeature === 'reader', null, { timeout: 10000 })
  await readerReady(page)

  const after = await page.evaluate(() => ({
    ui: window.tureadDev.getUiState(),
    reader: window.tureadDev.getReaderState()
  }))
  assert(after.reader.bookId === before.reader.bookId, `bookId lost on return: ${before.reader.bookId} -> ${after.reader.bookId}`)
  assert(JSON.stringify(after.reader.position) === JSON.stringify(before.reader.position), `position changed on return: ${JSON.stringify({ before, after })}`)
  assert(JSON.stringify(after.ui.readerTabs) === JSON.stringify(before.ui.readerTabs), 'readerTabs changed across settings transition')

  await page.screenshot({ path: join(session.runDir, 'reader-return.png') })
  return { transitionWatch, frames, position: after.reader.position, tabs: after.ui.readerTabs }
}

async function checkPdfModeSwitch(page) {
  await changeParams(page, { readerMode: 'scroll' })
  await page.evaluate(async () => {
    await window.tureadDev.container.render.goToChapter(5)
  })
  await page.waitForFunction(() => window.tureadDev.getReaderState().position.chapterDocIndex === 5)

  const verifyMode = async (label, allowedPages) => {
    await page.waitForFunction((pages) => {
      const doc = document.querySelector('#page-area iframe')?.contentDocument
      return pages.some((p) => doc?.querySelector(`#pdf-container-${p} iframe`)?.contentDocument?.querySelector('canvas')?.width > 0)
    }, allowedPages, { timeout: 20000 })
    await settle(page)
    const state = await page.evaluate(async () => {
      const st = window.tureadDev.getReaderState()
      const stage = document.getElementById('page-area')
      const outer = stage?.querySelector('iframe')
      const doc = outer?.contentDocument
      const docTop = doc?.documentElement?.getBoundingClientRect().top ?? 0
      const containers = [...(doc?.querySelectorAll('.pdf-container') ?? [])]
      const scrollMode = stage && stage.scrollHeight > stage.clientHeight + 50
      const visible = containers
        .filter((el) => {
          const r = el.getBoundingClientRect()
          if (scrollMode) return r.bottom - docTop > stage.scrollTop + 20 && r.top - docTop < stage.scrollTop + stage.clientHeight - 20
          return r.right > 5 && r.left < (doc?.body?.clientWidth ?? 1200) - 5
        })
        .map((el) => {
          const subDoc = el.querySelector('iframe')?.contentDocument
          return {
            pageIdx: Number(el.id.replace('pdf-container-', '')),
            canvasW: subDoc?.querySelector('canvas')?.width ?? 0
          }
        })
      const rs = await window.tureadDev.container.books.getReadingState(st.bookId)
      return { reported: st.position.chapterDocIndex, saved: rs?.lastLocation?.chapterDocIndex, visible }
    })
    const visiblePages = state.visible.map((v) => v.pageIdx)
    assert(allowedPages.includes(state.reported), `${label}: unexpected reported page ${state.reported}`)
    assert(visiblePages.some((p) => allowedPages.includes(p)), `${label}: visible pages ${JSON.stringify(visiblePages)} missed ${JSON.stringify(allowedPages)}`)
    assert(state.visible.every((v) => v.canvasW > 0), `${label}: zero-width canvas in ${JSON.stringify(state.visible)}`)
    await page.screenshot({ path: join(session.runDir, `pdf-${String(steps.length).padStart(2, '0')}-${label.replace(/[^a-z0-9-]/gi, '-')}.png`) })
    return { label, reported: state.reported, saved: state.saved, visiblePages }
  }

  const steps = []
  steps.push(await verifyMode('start-p5', [5]))
  for (const mode of ['single', 'double', 'scroll', 'double', 'single', 'scroll']) {
    await changeParams(page, { readerMode: mode })
    if (fault === 'pdf-reset') await page.evaluate(() => window.tureadDev.container.render.goToChapter(0))
    steps.push(await verifyMode(`switch->${mode}`, [4, 5]))
  }
  return steps
}

async function checkPdfForcedToc(page) {
  const results = []
  checks.pdfForcedToc = results
  for (const zoom of [100, 200]) {
    await changeParams(page, { pdfZoom: zoom })

    const before = await page.evaluate(() => ({
      stageW: document.getElementById('page-area')?.clientWidth ?? 0,
      zoomCss: getComputedStyle(document.documentElement).getPropertyValue('--pdf-zoom').trim(),
      tocCount: document.querySelectorAll('.toc-list').length
    }))
    assert(before.tocCount === 0, `zoom=${zoom}: expected auto-yielded TOC, got ${before.tocCount}`)

    await page.keyboard.press('t')
    await page.locator('.rail-hang .toc-row').first().waitFor({ state: 'visible' })
    await settle(page)
    if (fault === 'toc-zero') await page.locator('.toc-list').evaluate((element) => { element.style.width = '0px' })

    const during = await page.evaluate(() => {
      const paper = document.querySelector('.reader-paper')
      const stage = document.getElementById('page-area')
      const toc = document.querySelector('.rail-hang .toc-list')
      const rows = [...document.querySelectorAll('.rail-hang .toc-row')]
      const readableRows = rows.filter((row) => {
        const range = document.createRange()
        range.selectNodeContents(row)
        const textRect = range.getBoundingClientRect()
        const rowRect = row.getBoundingClientRect()
        return textRect.width > 0 && Math.min(textRect.right, rowRect.right) - Math.max(textRect.left, rowRect.left) >= 60
      }).length
      const pRect = paper?.getBoundingClientRect().toJSON()
      const tRect = toc?.getBoundingClientRect().toJSON()
      const maxScrollLeft = paper ? paper.scrollWidth - paper.clientWidth : 0
      if (paper && maxScrollLeft > 0) paper.scrollLeft = maxScrollLeft
      const scrolledLeft = paper?.scrollLeft ?? 0
      if (paper) paper.scrollLeft = 0
      return {
        stageW: stage?.clientWidth ?? 0,
        zoomCss: getComputedStyle(document.documentElement).getPropertyValue('--pdf-zoom').trim(),
        tocW: tRect?.width ?? 0,
        rowCount: rows.length,
        readableRows,
        maxScrollLeft,
        scrolledLeft,
        noOverlap: Boolean(tRect && pRect && tRect.right <= pRect.left + 1)
      }
    })
    assert(during.stageW === before.stageW && during.zoomCss === before.zoomCss, `zoom=${zoom}: forced TOC altered zoom/stageW`)
    assert(during.tocW >= 160 && during.rowCount >= 5 && during.readableRows >= 5, `zoom=${zoom}: forced TOC not readable: ${JSON.stringify(during)}`)
    assert(during.noOverlap, `zoom=${zoom}: forced TOC overlapped reader paper`)
    assert(during.maxScrollLeft > 0 && during.scrolledLeft > 0, `zoom=${zoom}: reader paper not horizontally scrollable`)
    await page.screenshot({ path: join(session.runDir, `pdf-toc-${zoom}.png`) })

    await page.locator('.rail-hang .toc-row').nth(5).click()
    await page.waitForFunction(() => window.tureadDev.getReaderState().position.chapterDocIndex === 8)
    await page.waitForFunction(() => {
      const stage = document.getElementById('page-area')
      const doc = stage?.querySelector('iframe')?.contentDocument
      const container = doc?.getElementById('pdf-container-8')
      const canvas = container?.querySelector('iframe')?.contentDocument?.querySelector('canvas')
      if (!stage || !doc || !container || !canvas?.width) return false
      const rect = container.getBoundingClientRect()
      const top = rect.top - doc.documentElement.getBoundingClientRect().top
      return top < stage.scrollTop + stage.clientHeight && top + rect.height > stage.scrollTop
    }, null, { timeout: 20000 })
    await page.screenshot({ path: join(session.runDir, `pdf-toc-jumped-${zoom}.png`) })
    const jumped = await page.evaluate(() => window.tureadDev.getReaderState().position.chapterDocIndex)
    assert(jumped === 8, `zoom=${zoom}: expected chapterDocIndex=8 after TOC click, got ${jumped}`)

    await page.keyboard.press('t')
    await page.locator('.rail-hang .toc-list').waitFor({ state: 'detached' })
    await settle(page)
    const afterClose = await page.evaluate(() => ({
      stageW: document.getElementById('page-area')?.clientWidth ?? 0,
      tocCount: document.querySelectorAll('.rail-hang .toc-list').length
    }))
    assert(afterClose.stageW === before.stageW && afterClose.tocCount === 0, `zoom=${zoom}: forced TOC did not close cleanly`)

    results.push({ zoom, stageW: during.stageW, tocW: Math.round(during.tocW), maxScrollLeft: during.maxScrollLeft, jumped })
  }
  return results
}

async function checkEpubSingleInteraction(page) {
  await changeParams(page, { readerMode: 'single' })

  const readPos = () =>
    page.evaluate(() => {
      const st = window.tureadDev.getReaderState()
      const doc = document.querySelector('#page-area iframe')?.contentDocument
      const scrollLeft = doc?.body?.scrollLeft ?? 0
      const scrollWidth = doc?.body?.scrollWidth ?? 0
      const clientWidth = doc?.body?.clientWidth ?? 0
      return {
        chapterDocIndex: st.position.chapterDocIndex,
        count: st.position.count,
        scrollLeft: Math.round(scrollLeft),
        scrollWidth: Math.round(scrollWidth),
        clientWidth: Math.round(clientWidth)
      }
    })

  const p0 = await readPos()
  await page.keyboard.press('ArrowRight')
  const waitMoved = (previous) => page.waitForFunction((old) => {
    const position = window.tureadDev.getReaderState().position
    const doc = document.querySelector('#page-area iframe')?.contentDocument
    return doc?.body?.textContent?.trim() && (position.chapterDocIndex !== old.chapterDocIndex ||
      position.count !== old.count || Math.round(doc.body.scrollLeft) !== old.scrollLeft)
  }, previous)
  await waitMoved(p0)
  const p1 = await readPos()
  const arrowMoved = p1.scrollLeft !== p0.scrollLeft || p1.chapterDocIndex !== p0.chapterDocIndex || p1.count !== p0.count
  assert(arrowMoved, `EPUB single ArrowRight did not move view: p0=${JSON.stringify(p0)} p1=${JSON.stringify(p1)}`)

  const stageBox = await page.locator('#page-area').boundingBox()
  assert(stageBox, 'missing #page-area bounding box for wheel check')
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2)
  await page.mouse.wheel(0, 120)
  await waitMoved(p1)
  const p2 = await readPos()
  const wheelMoved = p2.scrollLeft !== p1.scrollLeft || p2.chapterDocIndex !== p1.chapterDocIndex || p2.count !== p1.count
  assert(wheelMoved, `EPUB single wheel did not advance view: p1=${JSON.stringify(p1)} p2=${JSON.stringify(p2)}`)

  // Ensure TOC visible then click a later chapter row in UI
  const hasToc = await page.locator('.rail-hang .toc-row').count()
  if (hasToc === 0) {
    await page.keyboard.press('t')
    await page.locator('.rail-hang .toc-row').first().waitFor({ state: 'visible' })
  }
  const rowCount = await page.locator('.rail-hang .toc-row').count()
  assert(rowCount >= 3, `expected EPUB TOC rows >= 3, got ${rowCount}`)
  const targetRow = p2.chapterDocIndex === 0 ? rowCount - 1 : 0
  await page.locator('.rail-hang .toc-row').nth(targetRow).click()
  await page.waitForFunction((previous) => window.tureadDev.getReaderState().position.chapterDocIndex !== previous, p2.chapterDocIndex)
  const p3 = await readPos()
  assert(p3.chapterDocIndex !== p2.chapterDocIndex, `EPUB TOC click failed to jump: p2=${JSON.stringify(p2)} p3=${JSON.stringify(p3)}`)

  return { p0, p1, p2, p3 }
}

const checks = {}
const tocOnly = process.argv.includes('--case=toc')
const pdfThemeOnly = process.argv.includes('--case=pdf-theme')
const fullscreenOnly = process.argv.includes('--case=fullscreen')
const themeOnly = process.argv.includes('--case=theme')
let cleanupError = null
let session = null
let report
try {
  session = await launchApplication({ name: 'shell-regression', build: true })
  const { page, runDir } = session
  if (fullscreenOnly) {
    checks.fullscreen = await checkGlobalFullscreen(session)
  } else {

  if (!tocOnly && !pdfThemeOnly) {
    const epubPath = join(runDir, 'shell-regression.epub')
    await buildSampleBook(epubPath)
    const epubBookId = await page.evaluate(async (p) => window.tureadDev.openBook(p), epubPath)
    await page.evaluate((bid) => window.tureadDev.openReader(bid), epubBookId)
    await page.waitForFunction(
      (bid) => window.tureadDev.getReaderState().bookId === bid && Boolean(document.querySelector('.reader-scrim iframe')),
      epubBookId,
      { timeout: 45000 }
    )
    await readerReady(page)

    if (!themeOnly) {
    checks.dualCardAndPaperStill = await measureDualCardAndPaperStill(page)
    checks.epubSingleInteraction = await checkEpubSingleInteraction(page)
    checks.settingsTransition = await checkSettingsTransitionAndReturn(page)
    checks.adaptiveReading = await checkAdaptiveReading(session)
    }
    checks.readingFullscreen = await checkReadingFullscreen(session)
    checks.themeClock = await checkThemeClock(session)
  }

  const pdfPath = join(runDir, 'shell-regression-toc.pdf')
  buildSamplePdf(pdfPath, { textPages: 10, withToc: true })
  const pdfBookId = await page.evaluate(async (p) => window.tureadDev.openBook(p), pdfPath)
  await page.evaluate((bid) => window.tureadDev.openReader(bid), pdfBookId)
  await page.waitForFunction(
    (bid) => window.tureadDev.getReaderState().bookId === bid && Boolean(document.querySelector('.reader-scrim iframe')),
    pdfBookId,
    { timeout: 45000 }
  )
  await readerReady(page)

  if (pdfThemeOnly) {
    await page.evaluate(async () => window.tureadDev.container.render.goToChapter(4))
    await readerReady(page)
  }
  if (!tocOnly && !pdfThemeOnly && !themeOnly) checks.pdfModeSwitch = await checkPdfModeSwitch(page)
  if (!tocOnly) checks.pdfThemeFade = await checkPdfThemeFade(session)
  if (!pdfThemeOnly && !themeOnly) checks.pdfForcedToc = await checkPdfForcedToc(page)
  }

  report = { status: 'passed', outcome: 'assertion', checks }
} catch (error) {
  report = {
      status: session ? 'failed' : 'error',
      outcome: 'assertion',
      error: error instanceof Error ? error.message : String(error),
      checks
  }
  if (session) await session.page.screenshot({ path: join(session.runDir, 'failure.png') }).catch(() => {})
  if (session) report.view = await session.page.evaluate(() => {
    const stage = document.getElementById('page-area')
    const doc = stage?.querySelector('iframe')?.contentDocument
    return { state: window.tureadDev.getReaderState(), scrollTop: stage?.scrollTop,
      scrollHeight: stage?.scrollHeight, height: stage?.clientHeight,
      docTop: doc?.documentElement.getBoundingClientRect().top,
      themeInline: document.documentElement.style.cssText,
      pages: [...(doc?.querySelectorAll('.pdf-container') ?? [])].map((node) => ({
        id: node.id, top: node.getBoundingClientRect().top, height: node.getBoundingClientRect().height,
        canvas: node.querySelector('iframe')?.contentDocument?.querySelector('canvas')?.width
      })) }
  }).catch(() => null)
  process.exitCode = 1
} finally {
  if (session) {
    try {
      await session.close()
    } catch (err) {
      cleanupError = err instanceof Error ? err.message : String(err)
    }
  }
  if (cleanupError) {
    report.status = 'error'
    process.exitCode = 2
  }
  report.cleanupError = cleanupError ?? false
  report.injectedFault = fault ?? null
  if (session) {
    report.artifacts = session.runDir
    await writeFile(join(session.runDir, 'result.json'), JSON.stringify({ ...report, source: session.source }, null, 2))
  }
  console.log(JSON.stringify(report))
}
