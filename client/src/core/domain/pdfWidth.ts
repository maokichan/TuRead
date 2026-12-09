/** PDF width is a position between fitting a whole page and fitting the available width. */
export function pdfWidthPosition(value: unknown, legacyZoom = 100, pageZoom = 100): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.min(1, value))
  return pageZoom < 100 ? Math.max(0, Math.min(1, (legacyZoom - pageZoom) / (100 - pageZoom))) : 1
}

export function pdfPageFitZoom(width: number, height: number, aspect: number, spread = false): number {
  if (![width, height, aspect].every((value) => Number.isFinite(value) && value > 0)) return 100
  return Math.min(100, height / aspect * (spread ? 2 : 1) / width * 100)
}

export function pdfZoomAtPosition(position: number, pageZoom: number): number {
  return Math.round((pageZoom + (100 - pageZoom) * pdfWidthPosition(position)) * 1000) / 1000
}

export function snapPdfWidth(position: number): number {
  return Math.round(pdfWidthPosition(position) * 2) / 2
}

export function pdfPagedRenderZoom(widthZoom: number, pageZoom: number | undefined): number {
  return pageZoom && pageZoom > 0 ? Math.max(100, widthZoom / pageZoom * 100) : 100
}
