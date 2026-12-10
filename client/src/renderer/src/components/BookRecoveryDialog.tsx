import { useRef, useState } from 'react'
import type { EditionRecord } from '@core/domain/types'
import type { ServiceContainer } from '@core/container'
import { BizError, bizMessage } from '@core/domain/errors'
import { LibraryDialog } from './LibraryDialog'
import { scanDescription } from './SourceManagerDialog'

export function BookRecoveryDialog({ book, container, onClose, onChanged }: {
  book: EditionRecord; container: ServiceContainer; onClose: () => void; onChanged: () => Promise<void>
}): React.JSX.Element {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const run = async (action: () => Promise<string>): Promise<void> => {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try { setMessage(await action()); await onChanged() }
    catch (e) { setError(bizMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }
  return <LibraryDialog title={`找回文件 · ${book.metadata.title}`} onClose={() => { if (!lock.current) onClose() }}>
    <p className="m-0">書仍在書庫裡，筆記、進度與分類都已保留。請選擇原電子版本；不同內容的文件不會替換原書。</p>
    <span className="break-all text-[12.5px] text-[var(--muted)]">最後已知位置：{book.filePath}</span>
    <div className="flex flex-wrap gap-4">
      <button className="text-action" disabled={busy} onClick={() => { void run(async () => {
        const paths = await container.picker.pickFiles()
        if (!paths.length) return '已取消，原書保持不變'
        if (paths.length !== 1) throw new BizError('請只選擇一個對應文件')
        await container.books.restoreFile(await container.picker.readFile(paths[0]), paths[0], book.id)
        return '已找回原書文件，筆記與閱讀進度保持不變。關閉後可重新打開。'
      }) }}>重新定位文件…</button>
      <button className="text-action" disabled={busy} onClick={() => { void run(async () => {
        const root = await container.picker.pickDirectory()
        if (!root) return '已取消'
        return scanDescription(await container.scan.recoverDirectory(root)) + '；未收錄無關新書'
      }) }}>掃描文件夾找回…</button>
    </div>
    <p role="status" className="m-0 break-words text-[var(--muted)]">{busy ? '正在核對文件…' : message}</p>
    {error && <p role="alert" className="m-0 break-words">{error}</p>}
  </LibraryDialog>
}
