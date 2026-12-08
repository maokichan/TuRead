/** Shared appearance preference for the sidebar, settings and command palette. */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ServiceContainer } from '@core/container'
import { normalizeThemeSetting, resolveThemePreference, type ThemePreference } from '@core/domain/theme'
import { applyDataThemeResolved } from '../components/themeTransition'

function createAppearanceStore(container: ServiceContainer) {
  let preference: ThemePreference = { tone: 'solid', mode: 'system' }
  let loading: Promise<void> | undefined
  let revision = 0
  const listeners = new Set<() => void>()
  const notify = (): void => listeners.forEach((fn) => fn())
  const apply = (): void => {
    const resolved = resolveThemePreference(preference, window.matchMedia('(prefers-color-scheme: dark)').matches)
    applyDataThemeResolved(resolved)
    void container.render.applyTheme(resolved)
  }
  return {
    getSnapshot: () => preference,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    load(): Promise<void> {
      if (!loading) {
        const atLoad = revision
        loading = container.store.getSetting<{ theme?: unknown }>('appearance', {}).then((cfg) => {
          if (revision !== atLoad) return
          preference = normalizeThemeSetting(cfg.theme)
          apply()
          notify()
        })
      }
      return loading
    },
    async set(next: ThemePreference): Promise<void> {
      revision++
      preference = normalizeThemeSetting(next)
      apply()
      notify()
      await container.store.patchSetting('appearance', { theme: preference })
    },
    refreshSystem(): void {
      if (preference.mode !== 'system') return
      preference = { ...preference }
      apply()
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
