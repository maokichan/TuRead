import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { modeOf, resolveThemePreference, type ThemeMode, type ThemePreference } from '@core/domain/theme'
import { useViewSwitchFlash } from './viewSwitchFlash'

/** Invert the action first; keep its ink fixed while the surrounding page catches up. */
export function ThemeModeSwitch({ preference, onChange }: {
  preference: ThemePreference
  onChange: (preference: ThemePreference) => Promise<void>
}): React.JSX.Element {
  const mode = modeOf(resolveThemePreference(preference, window.matchMedia('(prefers-color-scheme: dark)').matches))
  const [pending, setPending] = useState(false)
  const [ink, setInk] = useState<CSSProperties>({})
  const sequence = useRef(0)
  const requested = useRef<ThemeMode>(mode)
  const { flashing, flashSeq, shown, toggle } = useViewSwitchFlash<ThemeMode>(mode,
    () => requested.current === 'dark' ? 'light' : 'dark',
    (next) => {
      const token = sequence.current
      setPending(true)
      void onChange({ ...preference, mode: next }).finally(() => {
        if (sequence.current === token) { setPending(false); setInk({}) }
      })
    })
  useEffect(() => { if (!pending && !flashing) requested.current = mode }, [mode, pending, flashing])
  return (
    <button className="feature-nav theme-mode-switch" aria-label="切換明暗"
      title={mode === 'dark' ? '切換為淺色' : '切換為深色'}
      onClick={() => {
        sequence.current++
        const style = getComputedStyle(document.documentElement)
        setInk({ '--switch-ink': style.getPropertyValue('--text'),
          '--switch-bg': style.getPropertyValue('--flash-bg'),
          '--switch-text': style.getPropertyValue('--flash-text') } as CSSProperties)
        requested.current = toggle()
      }}>
      <span key={flashSeq} style={ink}
        className={`view-switch theme-mode-switch__label${flashing || pending ? ' theme-mode-switch__invert' : ''}`}>
        {shown === 'dark' ? '暗' : '明'}
      </span>
    </button>
  )
}
