/** 主题颜色过渡唯一入口；约一秒，独立于按钮与视图动效。纯颜色过渡不引入位移动画。 */
let fadeTimer: number | undefined

export function themeTransitionDuration(): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--dur-theme').trim()
  const amount = Number.parseFloat(value)
  return Number.isFinite(amount) && amount >= 0 ? amount * (value.endsWith('ms') ? 1 : 1000) : 1000
}

export function applyDataThemeResolved(resolved: string): void {
  const root = document.documentElement
  if (root.getAttribute('data-theme') === resolved) return
  root.classList.add('theme-fade')
  // Resolve the old palette before changing custom properties; rapid reversals continue from the current colors.
  void getComputedStyle(document.body).backgroundColor
  root.setAttribute('data-theme', resolved)
  window.clearTimeout(fadeTimer)
  fadeTimer = window.setTimeout(() => root.classList.remove('theme-fade'), themeTransitionDuration() + 80)
}
