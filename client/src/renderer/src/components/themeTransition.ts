/** A single color clock for chrome, book documents and PDF snapshots. */
import type { ReaderThemeColors } from '@core/domain/theme'
export interface ThemeColorFrame { phase: 'prepare' | 'frame' | 'end'; progress: number; colors: ReaderThemeColors }
const listeners = new Set<(frame: ThemeColorFrame) => void>()
export function subscribeThemeFrames(listener: (frame: ThemeColorFrame) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
let generation = 0
let active: { cancel: () => void } | undefined
let overridden: string[] = []
let registered = false

export function themeTransitionDuration(): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--dur-theme').trim()
  const amount = Number.parseFloat(value)
  return Number.isFinite(amount) && amount >= 0 ? amount * (value.endsWith('ms') ? 1 : 1000) : 1000
}
function palette(): Record<string, string> {
  const style = getComputedStyle(document.documentElement)
  // Chromium 130 does not enumerate custom properties in getComputedStyle().
  // Discover declared names from the actual stylesheets, then read their resolved root values.
  const names = new Set<string>()
  const visit = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      const declaration = (rule as CSSStyleRule).style
      if (declaration) for (let i = 0; i < declaration.length; i++) {
        const name = declaration.item(i)
        if (name.startsWith('--')) names.add(name)
      }
      if ('cssRules' in rule) visit((rule as CSSGroupingRule).cssRules)
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    try { visit(sheet.cssRules) } catch { /* unrelated cross-origin sheets cannot define the app palette */ }
  }
  return Object.fromEntries(Array.from(names).filter((name) => name.startsWith('--')
    && CSS.supports('color', style.getPropertyValue(name).trim()))
    .map((name) => [name, style.getPropertyValue(name).trim()]))
}
function readerColors(colors: Record<string, string>): ReaderThemeColors {
  return { paper: colors['--page-bg'] || '#141619', ink: colors['--page-text'] || '#d8dbe0', selection: colors['--selection-bg'] || 'transparent' }
}
function emit(phase: ThemeColorFrame['phase'], progress: number): void {
  const style = getComputedStyle(document.documentElement)
  const colors = readerColors(Object.fromEntries(['--page-bg', '--page-text', '--selection-bg'].map((name) => [name, style.getPropertyValue(name).trim()])))
  listeners.forEach((listener) => listener({ phase, progress, colors }))
}
export async function applyDataThemeResolved(
  resolved: string,
  applyReader?: (colors: ReaderThemeColors) => Promise<void>
): Promise<void> {
  const root = document.documentElement
  // Non-browser test/legacy surfaces have no typed custom-property animation.
  if (typeof CSS === 'undefined' || typeof CSS.registerProperty !== 'function') {
    root.setAttribute('data-theme', resolved)
    await applyReader?.(readerColors({}))
    return
  }
  if (!registered) {
    try { CSS.registerProperty({ name: '--theme-progress', syntax: '<number>', inherits: true, initialValue: '0' }) }
    catch (error) { if (!(error instanceof DOMException) || error.name !== 'InvalidModificationError') throw error }
    registered = true
  }
  if (root.getAttribute('data-theme') === resolved && !active) {
    await applyReader?.(readerColors(palette()))
    return
  }
  const from = palette()
  const token = ++generation
  active?.cancel()
  overridden.forEach((name) => root.style.removeProperty(name))
  root.setAttribute('data-theme', resolved)
  const to = palette()
  const duration = themeTransitionDuration()
  const easing = getComputedStyle(root).getPropertyValue('--ease-inout').trim() || 'ease-in-out'
  overridden = Object.keys(to)
  root.style.setProperty('--theme-progress', '0')
  for (const name of overridden) {
    root.style.setProperty(name, `color-mix(in srgb, ${from[name] || to[name]} calc((1 - var(--theme-progress)) * 100%), ${to[name]})`)
  }
  root.classList.add('theme-fade')
  emit('prepare', 0)
  try { await applyReader?.(readerColors(to)) } catch (error) {
    if (token === generation) {
      overridden.forEach((name) => root.style.removeProperty(name))
      root.classList.remove('theme-fade')
      emit('end', 1)
    }
    throw error
  }
  if (token !== generation) return
  emit('frame', 0)
  await new Promise<void>((resolve) => {
    let raf = 0
    let done = false
    const animation = root.animate({ '--theme-progress': ['0', '1'] }, { duration, easing, fill: 'forwards' })
    const finish = (): void => {
      if (done) return
      done = true
      cancelAnimationFrame(raf)
      if (token === generation) {
        root.style.setProperty('--theme-progress', '1')
        emit('frame', 1)
        overridden.forEach((name) => root.style.removeProperty(name))
        overridden = []
        root.classList.remove('theme-fade')
        animation.cancel()
        root.style.removeProperty('--theme-progress')
        active = undefined
        emit('end', 1)
      }
      resolve()
    }
    active = { cancel: () => { animation.cancel(); finish() } }
    const tick = (): void => {
      if (done || token !== generation) return
      const progress = Number.parseFloat(getComputedStyle(root).getPropertyValue('--theme-progress')) || 0
      emit('frame', progress)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    void animation.finished.then(finish, finish)
  })
}
