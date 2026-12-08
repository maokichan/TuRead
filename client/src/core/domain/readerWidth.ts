/** Semantic paper widths. Measures are full-width character advances; CSS caps the result to the viewport. */
export type PaperWidthMode = 'narrow' | 'standard' | 'wide' | 'fill'
export interface PaperWidthPresets { narrow: number; standard: number; wide: number }
export const DEFAULT_PAPER_WIDTH_PRESETS: Readonly<PaperWidthPresets> = Object.freeze({ narrow: 28, standard: 34, wide: 40 })

export function validPaperWidthPresets(value: unknown): value is PaperWidthPresets {
  if (!value || typeof value !== 'object') return false
  const { narrow, standard, wide } = value as PaperWidthPresets
  return [narrow, standard, wide].every((n) => Number.isInteger(n) && n >= 12 && n <= 80)
    && narrow < standard && standard < wide
}

export function normalizePaperWidthPresets(value: unknown): PaperWidthPresets {
  return { ...(validPaperWidthPresets(value) ? value : DEFAULT_PAPER_WIDTH_PRESETS) }
}

export function normalizePaperWidthMode(value: unknown, legacyWidth?: number, fontSize = 17, pad = 44): PaperWidthMode {
  if (value === 'narrow' || value === 'standard' || value === 'wide' || value === 'fill') return value
  if (!Number.isFinite(legacyWidth) || !legacyWidth) return 'standard'
  const modes = ['narrow', 'standard', 'wide'] as const
  return modes.reduce((best, mode) =>
    Math.abs(DEFAULT_PAPER_WIDTH_PRESETS[mode] * fontSize + pad * 2 - legacyWidth!)
      < Math.abs(DEFAULT_PAPER_WIDTH_PRESETS[best] * fontSize + pad * 2 - legacyWidth!) ? mode : best)
}

export function paperWidthExpression(mode: PaperWidthMode, presets: PaperWidthPresets, fontSize: number, pad: number): string {
  return mode === 'fill' ? 'var(--flow-w)' : `${presets[mode] * fontSize + pad * 2}px`
}
