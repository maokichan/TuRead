/* @test-asset
{
  "id": "client.unit.reader-width",
  "kind": "regression",
  "target": [
    "client/src/core/domain/readerWidth.ts"
  ],
  "proves": "Semantic width defaults, legacy selection, configurable ordered measures and fill geometry independent of screen pixels.",
  "excludes": "Does not measure book fonts, mount React, resize a window or inspect actual text reflow.",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "When width semantics, default measures or settings migration changes.",
  "exit": "When semantic paper widths are retired or covered by equivalent checks."
}
*/
import { describe, expect, it } from 'vitest'
import { DEFAULT_PAPER_WIDTH_PRESETS as defaults, normalizePaperWidthMode, normalizePaperWidthPresets, paperWidthExpression, validPaperWidthPresets } from './readerWidth'

describe('semantic reading width', () => {
  it('keeps legacy choices close without introducing an extra custom UI state', () => {
    expect(normalizePaperWidthMode(undefined, 620)).toBe('standard')
    expect(normalizePaperWidthMode(undefined, 760)).toBe('wide')
    expect(normalizePaperWidthMode(undefined, NaN)).toBe('standard')
    expect(normalizePaperWidthMode('fill', 760)).toBe('fill')
  })
  it('scales the text measure with actual font size, preserving margins separately', () => {
    expect(paperWidthExpression('standard', defaults, 17, 44)).toBe('666px')
    expect(paperWidthExpression('standard', defaults, 19, 44)).toBe('734px')
    expect(paperWidthExpression('standard', defaults, 17, 24)).toBe('626px')
  })
  it('fill follows the viewport rather than a stored pixel ceiling', () => {
    expect(paperWidthExpression('fill', defaults, 17, 44)).toBe('var(--flow-w)')
  })
  it('accepts custom measures while rejecting nonfinite, reversed, fractional and empty settings', () => {
    expect(validPaperWidthPresets({ narrow: 24, standard: 32, wide: 48 })).toBe(true)
    for (const value of [null, {}, { narrow: 40, standard: 34, wide: 28 },
      { narrow: 28, standard: 28, wide: 40 }, { narrow: 28, standard: NaN, wide: 40 },
      { narrow: 0, standard: 34, wide: 40 }, { narrow: 28.5, standard: 34, wide: 40 }]) {
      expect(normalizePaperWidthPresets(value)).toEqual(defaults)
    }
    expect(paperWidthExpression('wide', { narrow: 24, standard: 32, wide: 48 }, 17, 44)).toBe('904px')
  })
})
