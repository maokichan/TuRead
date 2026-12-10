import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'

export function LibraryDialog({ title, onClose, children }: {
  title: string; onClose: () => void; children: ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    ref.current?.focus()
    return () => previous?.focus()
  }, [])
  return <div className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-[var(--overlay-dim)]" onMouseDown={e => {
    if (e.target === e.currentTarget) onClose()
  }}>
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
      className="flex max-h-[80vh] w-[560px] max-w-[90vw] flex-col gap-4 overflow-auto rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--panel)] p-6 text-[13px] shadow-[var(--shadow-modal)]"
      onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); onClose() }
        if (e.key !== 'Tab') return
        const focusable = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? [])]
        if (!focusable.length) { e.preventDefault(); return }
        const first = focusable[0], last = focusable[focusable.length - 1]
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && (document.activeElement === last || document.activeElement === ref.current)) { e.preventDefault(); first.focus() }
      }}>
      <div className="flex items-center justify-between gap-4"><h2 id={titleId} className="m-0 text-[17px]">{title}</h2><button className="text-action" onClick={onClose}>關閉</button></div>
      {children}
    </div>
  </div>
}
