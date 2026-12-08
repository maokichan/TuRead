import { useEffect, useRef, useState } from 'react'
import type { ServiceContainer } from '@core/container'
import { DEFAULT_PAPER_WIDTH_PRESETS, normalizePaperWidthPresets, validPaperWidthPresets, type PaperWidthPresets } from '@core/domain/readerWidth'
import { publishReaderLayout } from '../readerLayout'

const FIELDS = [{ key: 'narrow', label: '窄' }, { key: 'standard', label: '標準' }, { key: 'wide', label: '寬' }] as const
const draftsOf = (p: PaperWidthPresets) => ({ narrow: String(p.narrow), standard: String(p.standard), wide: String(p.wide) })

export function PaperWidthSettings({ container }: { container: ServiceContainer }): React.JSX.Element {
  const [drafts, setDrafts] = useState(draftsOf(DEFAULT_PAPER_WIDTH_PRESETS))
  const [error, setError] = useState('')
  const changed = useRef(false)
  useEffect(() => {
    let cancelled = false
    void container.store.getSetting<{ widthPresets?: unknown }>('readerLayout', {}).then((cfg) => {
      if (!cancelled && !changed.current) setDrafts(draftsOf(normalizePaperWidthPresets(cfg.widthPresets)))
    })
    return () => { cancelled = true }
  }, [container])

  const save = async (presets: PaperWidthPresets): Promise<void> => {
    if (!validPaperWidthPresets(presets)) {
      setError('請填入 12–80 的整數，並依窄、標準、寬遞增。')
      return
    }
    changed.current = true
    setError('')
    setDrafts(draftsOf(presets))
    try {
      await container.store.patchSetting('readerLayout', { widthPresets: presets })
      publishReaderLayout(presets)
    } catch { setError('紙寬設定未能儲存，請重試。') }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-3">
        <span className="set-label">紙寬行長（漢字）</span>
        {FIELDS.map(({ key, label }) => (
          <label key={key} className="flex items-baseline gap-2">
            <span className="text-[15px]">{label}</span>
            <input
              className="set-number"
              type="number" min={12} max={80} step={1}
              aria-label={`${label}紙寬行長`}
              value={drafts[key]}
              onChange={(event) => { changed.current = true; setDrafts({ ...drafts, [key]: event.target.value }) }}
              onBlur={() => void save({ narrow: Number(drafts.narrow), standard: Number(drafts.standard), wide: Number(drafts.wide) })}
              onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
            />
          </label>
        ))}
        <button className="text-action" onClick={() => void save({ ...DEFAULT_PAPER_WIDTH_PRESETS })}>恢復預設</button>
      </div>
      {error && <p role="alert" className="m-0 text-[13px] text-[var(--err)]">{error}</p>}
    </div>
  )
}
