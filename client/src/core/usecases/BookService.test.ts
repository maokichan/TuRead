/* @test-asset
{
  "id": "client.unit.book-service",
  "kind": "regression",
  "target": [
    "client/src/core/usecases/BookService.ts"
  ],
  "proves": "注入存储与文件端口时的有效副本路径回退",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * BookService 单测——打开路径回退判据（验收 f264bd1b 问题7）：
 * edition.filePath 是全局单值，任一库缺失不悬空另一库的有效副本。
 */
import { describe, expect, it } from 'vitest'
import { BookService } from './BookService'
import type { EditionRecord, Holding } from '@core/domain/types'
import type { ILibraryStore } from '@core/ports/store'

function fakeStore(holdings: Holding[], filePath: string): ILibraryStore {
  const edition: EditionRecord = {
    id: 'e1',
    work: null,
    fingerprint: { algorithm: 'md5-sample3-v1', hash: 'h', size: 1 },
    metadata: { title: '測試書' },
    format: 'PDF',
    filePath,
    createdAt: 1
  }
  return {
    async getEdition() {
      return edition
    },
    async listBookFiles() {
      return holdings.map(h => ({ editionId: h.editionId, path: h.path, missing: h.missing }))
    }
  } as unknown as ILibraryStore
}

describe('BookService.get 打开路径回退（验收问题7）', () => {
  it('收录中存在非缺失路径 → 返回的 edition 指向有效路径（库 A 有效 / 库 B 缺失）', async () => {
    const svc = new BookService({} as never, fakeStore([
      { libraryId: 'A', editionId: 'e1', containerId: null, origin: 'scan', path: 'D:\\libA\\book.pdf', missing: false, sort: 0, addedAt: 1 },
      { libraryId: 'B', editionId: 'e1', containerId: null, origin: 'scan', path: 'D:\\libB\\book.pdf', missing: true, sort: 0, addedAt: 2 }
    ], 'D:\\libB\\book.pdf'))
    const e = await svc.get('e1')
    expect(e?.filePath).toBe('D:\\libA\\book.pdf')
  })

  it('全部收录缺失 / 无收录 → 维持 edition.filePath 原值（缺失语义归扫描对账）', async () => {
    const svcAllMissing = new BookService({} as never, fakeStore([
      { libraryId: 'A', editionId: 'e1', containerId: null, origin: 'scan', path: 'D:\\libA\\book.pdf', missing: true, sort: 0, addedAt: 1 }
    ], 'D:\\libA\\book.pdf'))
    expect((await svcAllMissing.get('e1'))?.filePath).toBe('D:\\libA\\book.pdf')

    const svcNone = new BookService({} as never, fakeStore([], 'D:\\libA\\book.pdf'))
    expect((await svcNone.get('e1'))?.filePath).toBe('D:\\libA\\book.pdf')
  })

  it('有效路径已与 filePath 一致 → 不改写（无多余拷贝语义）', async () => {
    const store = fakeStore([
      { libraryId: 'A', editionId: 'e1', containerId: null, origin: 'scan', path: 'D:\\libA\\book.pdf', missing: false, sort: 0, addedAt: 1 }
    ], 'D:\\libA\\book.pdf')
    const svc = new BookService({} as never, store)
    const e = await svc.get('e1')
    expect(e?.filePath).toBe('D:\\libA\\book.pdf')
    expect(e?.id).toBe('e1')
  })
})
