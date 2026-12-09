import { useEffect, useRef, useState } from 'react'
import { dampedStop, magneticStop } from './stopMotion'

const LABELS = ['整頁', '適中', '適寬'] as const

export function WidthStops({ index, onPick }: { index: number; onPick: (index: number) => void }): React.JSX.Element {
  const railRef = useRef<HTMLDivElement | null>(null)
  const lineRef = useRef<HTMLSpanElement | null>(null)
  const drag = useRef<{ id: number; current: number; target: number; latched: number; offset: number; time: number; reduced: boolean } | null>(null)
  const frame = useRef(0)
  const [preview, setPreview] = useState<number | null>(null)
  const [pointerInput, setPointerInput] = useState(false)
  const position = preview ?? index / 2
  const highlighted = Math.round(position * 2)
  const atPointer = (clientX: number): number => {
    const rect = lineRef.current!.getBoundingClientRect()
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)))
  }
  const cancelDrag = (): void => {
    const active = drag.current
    drag.current = null
    cancelAnimationFrame(frame.current)
    setPreview(null)
    if (active && railRef.current?.hasPointerCapture(active.id)) railRef.current.releasePointerCapture(active.id)
  }
  useEffect(() => () => { cancelAnimationFrame(frame.current); drag.current = null }, [])
  const pick = (next: number): void => {
    cancelDrag()
    onPick(Math.max(0, Math.min(2, next)))
    railRef.current?.focus({ preventScroll: true })
  }
  const animate = (time: number): void => {
    const active = drag.current
    if (!active) return
    active.current = active.reduced ? active.target : dampedStop(active.current, active.target, active.time ? time - active.time : 16)
    active.time = time
    setPreview(active.current)
    frame.current = requestAnimationFrame(animate)
  }

  return (
    <div
      className="reader-width-stops"
      ref={railRef}
      role="slider"
      tabIndex={0}
      aria-label="紙寬"
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={2}
      aria-valuenow={highlighted}
      aria-valuetext={LABELS[highlighted]}
      data-dragging={preview !== null || undefined}
      data-pointer={pointerInput || undefined}
      style={{ '--reader-stop-progress': position } as React.CSSProperties}
      onBlur={() => { cancelDrag(); setPointerInput(false) }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && drag.current) {
          event.preventDefault(); event.stopPropagation(); cancelDrag(); return
        }
        const next = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? index + 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? index - 1
            : event.key === 'Home' ? 0 : event.key === 'End' ? 2 : null
        if (next === null) return
        event.preventDefault(); event.stopPropagation(); setPointerInput(false); pick(next)
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current || (event.target as HTMLElement).closest('button')) return
        event.preventDefault()
        setPointerInput(true)
        event.currentTarget.focus({ preventScroll: true })
        const pointer = atPointer(event.clientX)
        const offset = (event.target as HTMLElement).closest('.reader-width-stops__thumb') ? index / 2 - pointer : 0
        const initial = magneticStop(pointer + offset, index / 2)
        drag.current = { id: event.pointerId, current: index / 2, ...initial, offset, time: 0, reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches }
        event.currentTarget.setPointerCapture(event.pointerId)
        setPreview(index / 2)
        frame.current = requestAnimationFrame(animate)
      }}
      onPointerMove={(event) => {
        const active = drag.current
        if (active?.id === event.pointerId) Object.assign(active, magneticStop(atPointer(event.clientX) + active.offset, active.latched))
      }}
      onPointerUp={(event) => {
        const active = drag.current
        if (active?.id === event.pointerId) pick(magneticStop(atPointer(event.clientX) + active.offset, active.latched).latched * 2)
      }}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId) cancelDrag() }}
    >
      <div className="reader-width-stops__labels">
        {LABELS.map((label, item) => (
          <button
            type="button"
            key={label}
            tabIndex={-1}
            className="reader-width-stops__label"
            aria-pressed={item === highlighted}
            data-highlighted={item === highlighted || undefined}
            onClick={() => { setPointerInput(true); pick(item) }}
          >{label}</button>
        ))}
      </div>
      <div className="reader-width-stops__rail" aria-hidden="true">
        <span className="reader-width-stops__line" ref={lineRef} />
        <span className="reader-width-stops__thumb" />
      </div>
    </div>
  )
}
