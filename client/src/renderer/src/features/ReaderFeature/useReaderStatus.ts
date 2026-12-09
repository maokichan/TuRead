import { useEffect } from 'react'
import type { ServiceContainer } from '@core/container'
import type { BookRecord } from '@core/domain/types'
import { basename } from '@core/domain/format'
import { readingPositionText } from '@core/domain/location'
import type { TocRow } from '../../components/TocPanel'
import { readerStatusBus } from '../readerStatusBus'

export function useReaderStatus(container: ServiceContainer, book: BookRecord | null, enabled: boolean, mode: string, toc: TocRow[]): void {
  useEffect(() => {
    if (book && enabled) return () => readerStatusBus.clear(book.id)
    return undefined
  }, [book?.id, enabled])
  useEffect(() => {
    if (!book || !enabled) return
    const update = (): void => {
      readerStatusBus.publish({
        editionId: book.id,
        title: book.metadata.title || basename(book.filePath),
        position: readingPositionText(container.render.getPosition(), book.format, container.render.getProgress(), mode, toc)
      })
    }
    update()
    const offLocation = container.render.on('location-changed', update)
    const offRender = container.render.on('rendered', update)
    return () => { offLocation(); offRender() }
  }, [container, book, enabled, mode, toc])
}
