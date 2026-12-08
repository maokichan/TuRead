/** Shared appearance preference for the sidebar, settings and command palette. */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ServiceContainer } from '@core/container'
import { normalizeThemeSetting, resolveThemePreference, type ThemePreference } from '@core/domain/theme'
import { applyDataThemeResolved, subscribeThemeFrames } from '../components/themeTransition'

function createAppearanceStore(container: ServiceContainer) {
  let preference: ThemePreference = { tone: 'solid', mode: 'system' }
  let loading: Promise<void> | undefined
  let revision = 0
  const listeners = new Set<() => void>()
  let offFrames: (() => void) | undefined
  const notify = (): void => listeners.forEach((fn) => fn())
  const apply = (): Promise<void> => {
    const resolved = resolveThemePreference(preference, window.matchMedia('(prefers-color-scheme: dark)').matches)
    return applyDataThemeResolved(resolved, (colors) => container.render.applyTheme(resolved, colors))
  }
  return {
    getSnapshot: () => preference,
    subscribe(fn: () => void) {
      if (!listeners.size) offFrames = subscribeThemeFrames((frame) => container.render.updateThemeColors(frame.colors))
      listeners.add(fn)
      return () => { listeners.delete(fn); if (!listeners.size) offFrames?.() }
    },
    load(): Promise<void> {
      if (!loading) {
        const atLoad = revision
        loading = container.store.getSetting<{ theme?: unknown }>('appearance', {}).then((cfg) => {
          if (revision !== atLoad) return
          preference = normalizeThemeSetting(cfg.theme)
          void apply()
          notify()
        })
      }
      return loading
    },
    async set(next: ThemePreference): Promise<void> {
      revision++
      preference = normalizeThemeSetting(next)
      const transition = apply()
      notify()
      await Promise.all([container.store.patchSetting('appearance', { theme: preference }), transition])
    },
    refreshSystem(): void {
      if (preference.mode !== 'system') return
      preference = { ...preference }
      void apply()
      notify()
    }
  }
}

const stores = new WeakMap<ServiceContainer, ReturnType<typeof createAppearanceStore>>()
export function useAppearance(container: ServiceContainer) {
  const store = useMemo(() => {
    let value = stores.get(container)
    if (!value) { value = createAppearanceStore(container); stores.set(container, value) }
    return value
  }, [container])
  const preference = useSyncExternalStore(store.subscribe, store.getSnapshot)
  useEffect(() => {
    void store.load()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const changed = (): void => store.refreshSystem()
    mq.addEventListener('change', changed)
    return () => mq.removeEventListener('change', changed)
  }, [store])
  return { preference, setPreference: store.set }
}
