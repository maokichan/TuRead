import { useEffect, useRef, useState } from 'react'
import type { BookSource } from '@core/domain/types'
import type { ServiceContainer } from '@core/container'
import type { ScanMode, ScanSummary } from '@core/usecases/ScanService'
import { BizError, bizMessage } from '@core/domain/errors'
import { pathKey } from '@core/domain/library'
import { LibraryDialog } from './LibraryDialog'

export function scanDescription(s: ScanSummary): string {
  return `發現 ${s.found}，新增 ${s.added}，恢復 ${s.restored}，文件缺失 ${s.missing}，失敗 ${s.failed}` +
    (s.coverage ? '；部分目錄未完整掃描，未改動未覆蓋範圍的缺失狀態' : '') +
    (s.failures.length ? '；' + s.failures.slice(0, 3).map(f => `${f.path}：${f.reason}`).join('；') : '')
}

export function SourceManagerDialog({ container, onClose, onChanged }: {
  container: ServiceContainer; onClose: () => void; onChanged: () => Promise<void>
}): React.JSX.Element {
  const [sources, setSources] = useState<BookSource[]>([])
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<string | null>(null)
  const refresh = async (): Promise<void> => setSources(await container.store.listSources())
  useEffect(() => { void refresh().catch(e => setError(bizMessage(e))) }, [container])
  const run = async (action: () => Promise<string>): Promise<void> => {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try { setMessage(await action()); await refresh(); await onChanged() }
    catch (e) { setError(bizMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }
  const choose = (source?: BookSource): void => { void run(async () => {
    const rootPath = await container.picker.pickDirectory()
    if (!rootPath) return '已取消，原來源保持不變'
    if (sources.some(s => s.id !== source?.id && pathKey(s.rootPath) === pathKey(rootPath))) throw new BizError('這個文件夾已是來源，請使用已有來源的掃描入口')
    await container.store.saveSource({ id: source?.id, name: source?.name ?? rootPath.split(/[\\/]/).filter(Boolean).pop() ?? '文件來源', rootPath })
    return '來源已保存。使用「掃描加入」發現新書，或「掃描找回」修復已收錄書籍的文件位置。'
  }) }
  const scan = (source: BookSource, mode: ScanMode): void => { void run(async () => scanDescription(await container.scan.scanSource(source.id, mode))) }
  return <LibraryDialog title="文件來源" onClose={() => { if (!lock.current) { if (removing) setRemoving(null); else onClose() } }}>
    <p className="m-0 text-[var(--muted)]">來源用來發現和跟蹤文件。移除來源會停止跟蹤，已收錄的書、分類與閱讀資料仍然保留。</p>
    <button className="text-action self-start" disabled={busy} onClick={() => choose()}>添加來源文件夾…</button>
    {sources.map(source => <div key={source.id} className="flex flex-col gap-2">
      <span>{source.name}{source.status === 'unavailable' ? ' · 暫不可讀' : ''}</span><span className="break-all text-[12.5px] text-[var(--muted)]">{source.rootPath}</span>
      <div className="flex flex-wrap gap-4">
        <button className="text-action" disabled={busy} onClick={() => scan(source, 'discover')}>掃描加入</button>
        <button className="text-action" disabled={busy} onClick={() => scan(source, 'recover')}>掃描找回</button>
        <button className="text-action" disabled={busy} onClick={() => choose(source)}>重新指定文件夾…</button>
        <button className="text-action" disabled={busy} onClick={() => setRemoving(source.id)}>移除來源</button>
      </div>
      {removing === source.id && <div className="flex flex-wrap items-center gap-4"><span>停止跟蹤這個來源？書籍和文件都會保留。</span>
        <button className="text-action" disabled={busy} onClick={() => { void run(async () => { await container.store.removeSource(source.id); setRemoving(null); return '已停止跟蹤來源，書籍與閱讀資料保留' }) }}>確認移除</button>
        <button className="text-action" disabled={busy} onClick={() => setRemoving(null)}>取消</button></div>}
    </div>)}
    <p role="status" className="m-0 break-words text-[var(--muted)]">{busy ? '處理中…' : message || (!sources.length ? '尚未添加來源；也可以直接導入文件。' : '')}</p>
    {error && <p role="alert" className="m-0 break-words">{error}</p>}
  </LibraryDialog>
}
