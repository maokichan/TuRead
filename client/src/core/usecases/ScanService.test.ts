/* @test-asset
{
  "id": "client.unit.scan-service",
  "kind": "regression",
  "target": ["client/src/core/usecases/ScanService.ts", "client/src/core/usecases/BookService.ts", "client/src/main/store/sqliteStore.ts", "client/src/main/store/singleLibraryMigration.ts", "client/src/core/domain/library.ts"],
  "proves": "真实 SQLite 语句与临时文件上的组织迁移、回滚、成员引用、指纹恢复、多位置及扫描完整性和调度",
  "excludes": "SQLite 使用 Node 内置驱动的事务适配，不验证 Electron ABI、启动备份、IPC、React 或视觉；元数据使用文件名适配器",
  "lifecycle": "permanent", "trigger": "commit", "runner": "client-unit",
  "review": "组织模型、文件恢复、扫描及迁移规则变化时",
  "exit": "对应行为退役或可靠检查替代时"
}
*/
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { SqliteStore, SCHEMA_SQL } from '../../main/store/sqliteStore'
import { migrateSingleLibrary } from '../../main/store/singleLibraryMigration'
import { collectEbooks } from '../../main/fs/collectEbooks'
import { FingerprintService } from '../adapters/identity/fingerprint'
import { BookService } from './BookService'
import { ScanService } from './ScanService'
import type { EbookListing } from '../ports/picker'
import type { ILibraryStore } from '../ports/store'

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

function database(): Database {
  const sqlite = new DatabaseSync(':memory:')
  cleanups.push(() => sqlite.close())
  sqlite.exec(SCHEMA_SQL)
  return Object.assign(sqlite, { transaction: (fn: () => void) => () => {
    sqlite.exec('BEGIN')
    try { fn(); sqlite.exec('COMMIT') } catch (e) { sqlite.exec('ROLLBACK'); throw e }
  } }) as unknown as Database
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'turead-organization-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const db = database()
  migrateSingleLibrary(db)
  const store = new SqliteStore({ dbPath: join(root, 'store.db'), coversDir: root })
  Reflect.set(store, 'db', db)
  const books = new BookService(new FingerprintService(), store as ILibraryStore)
  const read = async (path: string): Promise<ArrayBuffer> => {
    const data = readFileSync(path)
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  }
  const listing = async (dir: string): Promise<EbookListing> => collectEbooks(dir, true)
  const scan = new ScanService(listing, read, books, store as ILibraryStore, 60_000)
  const add = async (name: string, text = name) => {
    const path = join(root, name); writeFileSync(path, text)
    return books.importBook(await read(path), name, 'EPUB', path, 'default')
  }
  const source = () => store.saveSource({ name: '來源', rootPath: root })
  return { root, db, store, books, read, scan, add, source, listing }
}

function seedLegacy(db: Database): void {
  db.exec(`INSERT INTO libraries VALUES ('default','舊分類','curated',NULL,0,1),('mapped','資料來源','mapped','D:/Books',1,2);
    INSERT INTO editions(id,fp_algo,fp_hash,fp_size,format,title,metadata,file_path,created_at) VALUES ('e','md5-sample3-v1','hash',1,'EPUB','書','{}','D:/Books/a.epub',1);
    INSERT INTO containers(id,library_id,parent_id,name) VALUES ('box','default',NULL,'主題');
    INSERT INTO holdings(library_id,edition_id,container_id,origin,path,missing,added_at)
      VALUES ('default','e','box','import','C:/one.epub',1,1),('mapped','e',NULL,'scan','D:/Books/a.epub',0,2);
    INSERT INTO reading_state VALUES ('e',1,NULL,12345);
    INSERT INTO notes(id,edition_id,kind,chapter_index,anchor_key,created_at,updated_at) VALUES ('note','e','bookmark',0,'anchor',1,1);`)
}

function seedFiles(db: Database, count: number, sourceId: string | null = null): void {
  const edition = db.prepare("INSERT INTO editions(id,fp_algo,fp_hash,fp_size,format,title,file_path,created_at) VALUES (?, 'md5-sample3-v1', ?, 1, 'EPUB', ?, ?, 1)")
  const holding = db.prepare("INSERT INTO holdings(library_id,edition_id,origin,missing,added_at) VALUES ('default', ?, 'import', 0, 1)")
  const file = db.prepare('INSERT INTO book_files(edition_id,path_key,path,source_id,missing) VALUES (?, ?, ?, ?, 0)')
  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = `seed-${i}`, path = `C:/library/${id}.epub`
      edition.run(id, id, id, path)
      holding.run(id)
      file.run(id, path.toLowerCase(), path, sourceId)
    }
  })()
}

describe('单书库组织迁移与持久化', () => {
  it('合并收录、保留两条文件位置及旧分类；阅读资产不重挂，重复迁移幂等', () => {
    const db = database(); seedLegacy(db); migrateSingleLibrary(db)
    expect(db.prepare('SELECT id FROM libraries').all()).toEqual([{ id: 'default' }])
    expect(db.prepare('SELECT * FROM holdings').all()).toHaveLength(1)
    expect(db.prepare('SELECT * FROM book_files').all()).toHaveLength(2)
    expect(db.prepare('SELECT * FROM book_memberships').all()).toHaveLength(2)
    expect(db.prepare('SELECT * FROM book_sources').all()).toHaveLength(1)
    expect(db.prepare('SELECT edition_id, total_read_ms FROM reading_state').get()).toEqual({ edition_id: 'e', total_read_ms: 12345 })
    expect(db.prepare('SELECT edition_id,anchor_key FROM notes').get()).toEqual({ edition_id: 'e', anchor_key: 'anchor' })
    migrateSingleLibrary(db)
    expect(db.prepare('SELECT * FROM book_memberships').all()).toHaveLength(2)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
  it('迁移遇到目标标识冲突时整体回滚，旧库和收录保持原状', () => {
    const db = database(); seedLegacy(db)
    db.exec("INSERT INTO containers(id,library_id,name) VALUES ('legacy-library-mapped','default','collision')")
    expect(() => migrateSingleLibrary(db)).toThrow()
    expect(db.prepare('SELECT * FROM libraries').all()).toHaveLength(2)
    expect(db.prepare('SELECT * FROM holdings').all()).toHaveLength(2)
    expect(db.prepare("SELECT * FROM meta WHERE key='single_library_v1'").get()).toBeUndefined()
  })
  it('旧库重复收录同一位置时保留来源关联和任一可用证据', () => {
    const db=database(); seedLegacy(db)
    db.exec("UPDATE holdings SET path='D:/Books/a.epub' WHERE library_id='default'")
    migrateSingleLibrary(db)
    expect(db.prepare('SELECT source_id,missing FROM book_files').all()).toEqual([{source_id:'mapped',missing:0}])
  })
  it('同一本书进入多个书箱，移除一个引用或书箱都不影响全部书及另一个引用', async () => {
    const f = fixture(), { edition } = await f.add('book.epub')
    const a = await f.store.createContainer({ libraryId:'default', parentId:null, name:'A' })
    const b = await f.store.createContainer({ libraryId:'default', parentId:null, name:'B' })
    await f.store.addContainerBook(edition.id,'default',a.id); await f.store.addContainerBook(edition.id,'default',b.id)
    await f.store.removeContainerBook(a.id,edition.id); await f.store.removeContainer(a.id)
    expect(await f.store.listItemsAtLevel({ libraryId:'default', containerId:b.id })).toHaveLength(1)
    expect(await f.store.listItemsAtLevel({ libraryId:'default' })).toHaveLength(1)
    expect(await f.store.listItemsAtLevel({ libraryId:'default', scope:'unfiled' })).toHaveLength(0)
  })
  it('缺失书仍可检索，缺失视图只包含所有位置均失效的书', async () => {
    const f=fixture(), { edition }=await f.add('lost.epub')
    await f.store.setBookFileMissing(edition.filePath,true)
    expect(await f.store.searchHoldings('default','lost')).toHaveLength(1)
    expect((await f.store.listItemsAtLevel({libraryId:'default',scope:'missing'}))[0].edition.fileUnavailable).toBe(true)
    await f.store.saveBookFile({ editionId:edition.id,path:join(f.root,'other.epub'),missing:false })
    expect(await f.store.listItemsAtLevel({libraryId:'default',scope:'missing'})).toHaveLength(0)
  })
  it('取消来源保留文件、收录及分类；取消收录不会被来源扫描复活，显式导入可重新加入', async () => {
    const f=fixture(), {edition}=await f.add('book.epub'), source=await f.source()
    await f.scan.scanSource(source.id)
    await f.store.removeSource(source.id)
    expect(await f.store.listHoldings('default')).toHaveLength(1)
    expect(await f.store.listBookFiles()).toHaveLength(1)
    await f.books.remove(edition.id,'default')
    const newSource=await f.source(); await f.scan.scanSource(newSource.id)
    expect(await f.store.listHoldings('default')).toHaveLength(0)
    await f.books.importBook(await f.read(edition.filePath),'book.epub','EPUB',edition.filePath,'default')
    expect(await f.store.listHoldings('default')).toHaveLength(1)
  })
  it('目录视图只列当前层，目录名称中的 LIKE 通配字符不扩大范围', async () => {
    const f=fixture(), folder=join(f.root,'100%_目录'); mkdirSync(folder); mkdirSync(join(folder,'child'))
    writeFileSync(join(folder,'one.epub'),'one'); writeFileSync(join(folder,'child','two.epub'),'two')
    const source=await f.source(); await f.scan.scanSource(source.id)
    expect(await f.store.listItemsAtLevel({libraryId:'default',sourceId:source.id,folder})).toHaveLength(1)
  })
  it('单个文件失效的写入量不随无关书籍数量增长', async () => {
    const f = fixture()
    seedFiles(f.db, 300)
    const changes = (): number => (f.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
    const before = changes()
    await f.store.setBookFileMissing('C:/library/seed-0.epub', true)
    expect(changes() - before).toBeLessThanOrEqual(3)
    expect(await f.store.listItemsAtLevel({libraryId:'default',scope:'missing'})).toHaveLength(1)
  })
  it('来源状态没有变化时不重复写入来源或书籍投影', async () => {
    const f = fixture(), source = await f.source()
    const { edition } = await f.add('book.epub')
    await f.store.saveBookFile({editionId:edition.id,path:edition.filePath,sourceId:source.id,missing:false})
    await f.store.setSourceUnavailable(source.id, true)
    const before = (f.db.prepare('SELECT total_changes() AS n').get() as {n:number}).n
    await f.store.setSourceUnavailable(source.id, true)
    const after = (f.db.prepare('SELECT total_changes() AS n').get() as {n:number}).n
    expect(after - before).toBe(0)
    expect((await f.store.listBookFiles())[0].missing).toBe(false)
  })
  it('记录旧版本已缺失的位置不会使同路径的新版本失效', async () => {
    const f = fixture(), original = await f.add('book.epub', 'old')
    const replacement = await f.add('book.epub', 'new')
    await f.store.saveBookFile({editionId:original.edition.id,path:original.edition.filePath,missing:true})
    expect((await f.store.getHolding('default', replacement.edition.id))?.missing).toBe(false)
    expect((await f.books.get(replacement.edition.id))?.fileUnavailable).toBe(false)
    expect((await f.store.getHolding('default', original.edition.id))?.missing).toBe(true)
  })
  it('大来源的可用性分批更新完整，保留收录并可恢复', async () => {
    const f = fixture(), source = await f.source()
    seedFiles(f.db, 650, source.id)
    await f.store.setSourceUnavailable(source.id, true)
    expect(await f.store.listItemsAtLevel({libraryId:'default',scope:'missing'})).toHaveLength(650)
    await f.store.setSourceUnavailable(source.id, false)
    expect(await f.store.listItemsAtLevel({libraryId:'default',scope:'missing'})).toHaveLength(0)
    expect(await f.store.listHoldings('default')).toHaveLength(650)
  })
})

describe('文件恢复与来源对账', () => {
  it('内容未变但路径改变，扫描认回原身份，保留阅读状态和书箱引用', async () => {
    const f=fixture(), {edition}=await f.add('old.epub','same content'), source=await f.source()
    const box=await f.store.createContainer({libraryId:'default',parentId:null,name:'研究'})
    await f.store.addContainerBook(edition.id,'default',box.id)
    f.db.prepare('INSERT INTO reading_state(edition_id,total_read_ms) VALUES (?,42)').run(edition.id)
    renameSync(edition.filePath,join(f.root,'new.epub'))
    const result=await f.scan.scanSource(source.id)
    expect(result.reused).toBe(1)
    expect((await f.books.get(edition.id))?.filePath).toBe(join(f.root,'new.epub'))
    expect((await f.store.getReadingState(edition.id))?.totalReadMs).toBe(42)
    expect(await f.store.listItemsAtLevel({libraryId:'default',containerId:box.id})).toHaveLength(1)
  })
  it('定向重新定位拒绝不同指纹，拒绝前不写入任何文件位置', async () => {
    const f=fixture(), {edition}=await f.add('original.epub','old')
    const wrong=await f.add('wrong.epub','different'), before=await f.store.listBookFiles()
    await expect(f.books.restoreFile(await f.read(wrong.edition.filePath),wrong.edition.filePath,edition.id)).rejects.toThrow(/身份不同/)
    expect(await f.store.listBookFiles()).toEqual(before)
  })
  it('恢复扫描只找回仍收录的书，不加入其他新书或复活已移除书', async () => {
    const f=fixture(), {edition}=await f.add('old.epub','old'), removed=await f.add('removed.epub','removed')
    await f.books.remove(removed.edition.id,'default')
    renameSync(edition.filePath,join(f.root,'moved.epub')); writeFileSync(join(f.root,'new.epub'),'new')
    const s=await f.scan.recoverDirectory(f.root)
    expect(s.restored).toBe(1); expect(s.added).toBe(0)
    expect(await f.store.listHoldings('default')).toHaveLength(1)
    expect((await f.books.get(edition.id))?.fileUnavailable).toBe(false)
  })
  it('来源离线不确认每个文件缺失；恢复可读后重新对账', async () => {
    const f=fixture(), {edition}=await f.add('book.epub'), source=await f.source()
    await f.scan.scanSource(source.id)
    const offline=new ScanService(async()=>({files:[],coveredDirs:[],subdirsSeen:[],rootError:true,unreadableDirs:0,truncatedByCount:false,truncatedByDepth:false}),f.read,f.books,f.store as ILibraryStore)
    await expect(offline.scanSource(source.id)).rejects.toThrow(/不可讀/)
    expect((await f.store.listBookFiles())[0].missing).toBe(false)
    expect((await f.store.listSources())[0].status).toBe('unavailable')
    await f.scan.scanSource(source.id)
    expect((await f.store.getHolding('default',edition.id))?.missing).toBe(false)
  })
  it('局部未覆盖范围保持原状态；父目录确认未列出子目录才标缺失', async () => {
    const f=fixture(), source=await f.source(); mkdirSync(join(f.root,'sub'))
    const {edition}=await f.add('sub/book.epub')
    const partial:EbookListing={files:[],coveredDirs:[f.root],subdirsSeen:[join(f.root,'sub')],rootError:false,unreadableDirs:1,truncatedByCount:false,truncatedByDepth:false}
    const scan=new ScanService(async()=>partial,f.read,f.books,f.store as ILibraryStore)
    await scan.scanSource(source.id)
    expect((await f.store.getHolding('default',edition.id))?.missing).toBe(false)
    partial.subdirsSeen=[]; partial.unreadableDirs=0
    await scan.scanSource(source.id)
    expect((await f.store.getHolding('default',edition.id))?.missing).toBe(true)
  })
  it('数量或深度截断的当前目录不被当作完整清单', async () => {
    const f=fixture(), {edition}=await f.add('book.epub'), source=await f.source()
    for (const flag of ['truncatedByCount','truncatedByDepth'] as const) {
      const listing:EbookListing={files:[],coveredDirs:[],subdirsSeen:[],rootError:false,unreadableDirs:0,truncatedByCount:false,truncatedByDepth:false,[flag]:true}
      const scan=new ScanService(async()=>listing,f.read,f.books,f.store as ILibraryStore)
      expect((await scan.scanSource(source.id)).coverage?.[flag]).toBe(true)
      expect((await f.store.getHolding('default',edition.id))?.missing).toBe(false)
    }
  })
  it('存在其他副本时打开回退；打开前确认消失的路径被标记缺失', async () => {
    const f=fixture(), a=await f.add('a.epub','same'), b=await f.add('b.epub','same')
    rmSync(b.edition.filePath)
    expect((await f.books.get(a.edition.id))?.filePath).toBe(a.edition.filePath)
    rmSync(a.edition.filePath)
    expect((await f.books.get(a.edition.id))?.fileUnavailable).toBe(true)
  })
  it('文件恢复即使 stat 快照相同仍核对内容，不能把不同版本恢复成原书', async () => {
    const f=fixture(), {edition}=await f.add('book.epub','old'), source=await f.source()
    await f.scan.scanSource(source.id); await f.store.setBookFileMissing(edition.filePath,true)
    const snapshot=(await f.store.listBookFiles())[0]
    writeFileSync(edition.filePath,'new')
    utimesSync(edition.filePath,snapshot.fileMtime!/1000,snapshot.fileMtime!/1000)
    await f.scan.scanSource(source.id)
    expect((await f.store.getHolding('default',edition.id))?.missing).toBe(true)
  })
  it('未变化来源文件跳过重读；同模式单飞，自动对账节流不影响手动扫描', async () => {
    const f=fixture(); await f.add('book.epub'); const source=await f.source()
    await f.scan.scanSource(source.id)
    expect((await f.scan.scanSource(source.id)).unchanged).toBe(1)
    expect(await f.scan.reconcile(source.id)).toBeNull()
    const enumerate=vi.fn(async()=>f.listing(f.root))
    const scan=new ScanService(enumerate,f.read,f.books,f.store as ILibraryStore)
    await Promise.all([scan.scanSource(source.id),scan.scanSource(source.id)])
    expect(enumerate).toHaveBeenCalledTimes(1)
  })
})
