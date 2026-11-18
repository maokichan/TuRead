/**
 * 业务错误弹窗（错误二分通道的承载面）。
 *
 * 职能：只展示**领域说得出名字的结果**（BizAlert 经 bizDialogBus 排队送达）；
 * 单键「知道了」——业务错误的处置在别处（重导入/修路径/换文件），这里只负责「必达」。
 * 风格：ConfirmDialog 同款骨架（遮罩点击/Esc 关闭、面板 = token 边框 + panel 底），
 * z 走 --z-modal 档（z-index 登记表）。
 */
import { useEffect } from 'react'
import type { BizAlert } from '../features/bizDialogBus'

interface BizErrorDialogProps {
  alert: BizAlert
  onClose: () => void
}

export function BizErrorDialog({ alert, onClose }: BizErrorDialogProps): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-[var(--overlay-dim)] p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[420px] rounded-[var(--radius-modal)] border border-[var(--border)] bg-[var(--panel)] p-4"
      >
        <h3 className="m-0 text-[14px] font-semibold">{alert.title}</h3>
        <div className="mt-2 mb-0 flex flex-col gap-1.5">
          {alert.lines.map((l, i) => (
            <p key={i} className="m-0 break-all text-[12.5px] leading-relaxed text-[var(--muted)]">
              {l}
            </p>
          ))}
        </div>
        <div className="mt-4 flex justify-end">
          <button onClick={onClose} className="text-action text-action--primary">
            知道了
          </button>
        </div>
      </div>
    </div>
  )
}
