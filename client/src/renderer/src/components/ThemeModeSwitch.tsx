import { modeOf, resolveThemePreference, type ThemeMode, type ThemePreference } from '@core/domain/theme'
import { useViewSwitchFlash } from './viewSwitchFlash'

/** High-frequency mode action above settings; the current value changes midway through the existing switch animation. */
export function ThemeModeSwitch({ preference, onChange }: {
  preference: ThemePreference
  onChange: (preference: ThemePreference) => void
}): React.JSX.Element {
  const mode = modeOf(resolveThemePreference(preference, window.matchMedia('(prefers-color-scheme: dark)').matches))
  const { flashing, flashSeq, shown, toggle } = useViewSwitchFlash<ThemeMode>(mode, (v) => v === 'dark' ? 'light' : 'dark')
  return (
    <button
      key={flashSeq}
      className={`view-switch theme-mode-switch${flashing ? ' view-switch-flash' : ''}`}
      aria-label="切換明暗"
      title={mode === 'dark' ? '切換為淺色' : '切換為深色'}
      onClick={() => onChange({ ...preference, mode: toggle() })}
    >
      {shown === 'dark' ? '暗' : '明'}
    </button>
  )
}
