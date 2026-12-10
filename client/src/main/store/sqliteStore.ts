
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  BookContainer,
  BookFingerprint,
  BookLocation,
  EditionRecord,
  Holding,
  LibraryEntry,
  LibraryItem,
  Note,
  ReadingSession,
  ReadingState,
  WorkIdentity,
  ReadDayMinutes,
  TopReadEdition
} from '@core/domain/types'
import type {
  LibraryLevelQuery,
  LibraryListResult,
  NoteListItem,
  NotePatch,
  NoteQuery
} from '@core/ports/store'
import { normalizeLocation } from '@core/domain/location'
import { anchorToColumns, columnsToAnchor, compareNoteOrder } from '@core/domain/anchor'
import { runMigrations } from './migrate'
import { migrateSingleLibrary, needsSingleLibraryMigration } from './singleLibraryMigration'
import { pathKey, pathWithin, PERSONAL_LIBRARY_ID } from '@core/domain/library'
import type { BookFile, BookSource } from '@core/domain/types'

export interface SqliteStoreOptions {
  /** **全局**库文件绝对路径（`<userData>/store.db`） */
  dbPath: string
  /** **全局**封面目录（`<userData>/covers`） */
  coversDir: string
  /** 旧版引导文件（`config.json`）——迁移器读它才知道有哪些旧 .db 要合并 */
  bootstrapPath?: string
  /** 更早的 JSON 书库（`library.json`）——v1 时代留档 */
  legacyLibraryPath?: string
  /** 更早的设置文件（`config.json` 的旧形状）——v1 时代留档 */
  legacyConfigPath?: string
}

/** 当前库 id 存在**全局设置**里（D9：设置一律全局；"当前库"不再放引导文件） */
const SETTING_CURRENT_LIBRARY = 'currentLibraryId'

/** DATA_MODEL §2 v3 建表语句（IF NOT EXISTS：老库升级安全） */
export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- 身份 L1：作品（Work）——"这是哪本书"。只留接口，不做完整标准化（D11/F9）
CREATE TABLE IF NOT EXISTS works (
    id TEXT PRIMARY KEY,
    protocol TEXT NOT NULL,
    code TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE (protocol, code)
);

-- 身份 L2：电子版（Edition）——"这是哪个电子文件"。全局唯一键 = 指纹
CREATE TABLE IF NOT EXISTS editions (
    id TEXT PRIMARY KEY,
    work_id TEXT REFERENCES works(id) ON DELETE SET NULL,
    fp_algo TEXT NOT NULL, fp_hash TEXT NOT NULL, fp_size INTEGER NOT NULL,
    format TEXT NOT NULL,
    title TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    file_path TEXT NOT NULL,
    cover_path TEXT, cover_failed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE (fp_algo, fp_hash, fp_size)
);

-- 组织：书库（Library）——组织模式，非物理分区（D2）
CREATE TABLE IF NOT EXISTS libraries (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mode TEXT NOT NULL,
    root_path TEXT,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

-- 组织：书箱（Container）——树在库内（v3 新增 library_id）
CREATE TABLE IF NOT EXISTS containers (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES containers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    collapsed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_containers_library ON containers(library_id, parent_id);

-- 收录（Holding）——"哪个书库里有这本书"
CREATE TABLE IF NOT EXISTS holdings (
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    container_id TEXT REFERENCES containers(id) ON DELETE SET NULL,
    origin TEXT NOT NULL,
    path TEXT,
    parent_path TEXT,
    missing INTEGER NOT NULL DEFAULT 0,
    file_size INTEGER,
    file_mtime INTEGER,
    sort INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (library_id, edition_id)
);
CREATE INDEX IF NOT EXISTS idx_holdings_level ON holdings(library_id, parent_path);
CREATE INDEX IF NOT EXISTS idx_holdings_edition ON holdings(edition_id);

-- 笔记（物理挂 edition；跨库共享、不随条目消失）
CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    owner TEXT,
    kind TEXT NOT NULL,
    chapter_index INTEGER NOT NULL,
    anchor_key TEXT NOT NULL,
    anchor_hint TEXT NOT NULL DEFAULT '',
    color TEXT,
    mark_style TEXT NOT NULL DEFAULT 'background',
    excerpt TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    ink TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_edition ON notes(edition_id, chapter_index);
CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at);
CREATE INDEX IF NOT EXISTS idx_notes_owner ON notes(owner);

-- 阅读状态（逐 edition）
CREATE TABLE IF NOT EXISTS reading_state (
    edition_id TEXT PRIMARY KEY REFERENCES editions(id) ON DELETE CASCADE,
    last_read_at INTEGER,
    last_location TEXT,
    total_read_ms INTEGER NOT NULL DEFAULT 0
);

-- 阅读会话（③ 阅读时间模型的落点）
CREATE TABLE IF NOT EXISTS reading_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    owner TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_edition ON reading_sessions(edition_id, started_at);

-- 自建目录存储位（目录是 edition 级数据，先留位不实现）
CREATE TABLE IF NOT EXISTS edition_toc (
    edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
    origin TEXT NOT NULL,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (edition_id, origin)
);

-- 全局设置（D9：没有库级设置）
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

export class SqliteStore {
  private opts: SqliteStoreOptions
  // better-sqlite3 动态加载（原生模块，ABI 出错要在可行动的位置失败）
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private db: any = null
  private initPromise: Promise<void> | null = null

  constructor(opts: SqliteStoreOptions) {
    this.opts = opts
  }

  async init(): Promise<void> {
    if (!this.initPromise) this.initPromise = this.open()
    await this.initPromise
  }

  private async open(): Promise<void> {
    const mod = await import('better-sqlite3')
    const Database = (mod as unknown as { default: typeof import('better-sqlite3') }).default
    let db: import('better-sqlite3').Database
    try {
      await fs.mkdir(dirname(this.opts.dbPath), { recursive: true })
      db = new Database(this.opts.dbPath)
    } catch (err) {
      throw new Error(
        `SQLite 库打开失败（${this.opts.dbPath}）：${(err as Error).message}。` +
          `若是原生模块 ABI 不匹配，请在 client/ 下执行 npm run rebuild:sqlite`
      )
    }
    // ⚠ **形状守卫**：`CREATE TABLE IF NOT EXISTS` 对**已存在但形状
    // 不同**的表是**静默跳过**的 —— 于是后面针对新列的索引会以 `no such column: xxx` 炸掉，
    // 报错点离真因很远（全局库误用旧 `store.db` 即此症状）。
    // 这里先判"这文件是不是旧版书库"，把密码般的 SQL 错误换成一句能直接照做的话。
    if (existsSync(this.opts.dbPath) && looksLikeLegacyStore(db)) {
      db.close()
      throw new Error(
        `全局库路径上是一个**旧版书库文件**（旧 schema：books/containers/notes），不能当作全局库打开：\n` +
          `  ${this.opts.dbPath}\n` +
          `旧版"一库一 .db"的文件应当交给迁移器**只读合并**，而不是直接在这里建表。\n` +
          `请确认 LibraryManager 给出的全局库路径不是旧默认库的 store.db（全局库文件名 = store.db）。`
      )
    }
    db.exec(SCHEMA_SQL)
    ensureNotesV4(db)
    ensureHoldingsScanStat(db)
    this.db = db
    await runMigrations({
      db: this.db,
      coversDir: this.opts.coversDir,
      bootstrapPath: this.opts.bootstrapPath,
      legacyLibraryPath: this.opts.legacyLibraryPath,
      legacyConfigPath: this.opts.legacyConfigPath
    })
    if (this.migrationState() === 'failed') throw new Error('舊資料遷移未完成，已保留原始資料；請先完成舊版遷移後重試')
    if (needsSingleLibraryMigration(db) && db.prepare('SELECT 1 FROM holdings LIMIT 1').get()) {
      const base = this.opts.dbPath + '.before-single-library'
      await db.backup(existsSync(base) ? `${base}.${Date.now()}` : base)
    }
    migrateSingleLibrary(db)
    await this.ensureDefaultLibrary()
  }

  /** 应用退出时关闭句柄（WAL checkpoint 随之落盘）。close 后允许 init() 重开 */
  close(): void {
    this.db?.close()
    this.db = null
    this.initPromise = null
  }

  /**
   * 迁移状态（`meta.migrated_v3`）：`'fresh' | 'from-v2' | 'from-json' | 'failed' | null`。
   * 引导文件只在**非 failed** 时才允许被覆盖写（否则 v1 的 `libraries[]` 一丢，重试就找不到旧 .db）。
   */
  migrationState(): string | null {
    if (!this.db) return null
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get('migrated_v3') as
      | { value: string }
      | undefined
    return row?.value ?? null
  }

  /** 全局库文件路径（只用于"在文件管理器中揭示"，不接受调用方给路径 —— 防任意路径 IPC） */
  describeDbPath(): string {
    return this.opts.dbPath
  }

  // ————— 内容身份（edition）—————

  async upsertEdition(record: EditionRecord): Promise<EditionRecord> {
    const existing = await this.findEditionByFingerprint(record.fingerprint)
    if (existing) {
      // 内容身份不变（指纹相同）；只有"这份文件在哪 / 元数据"可能变
      const patch: Partial<EditionRecord> = {}
      if (record.filePath && record.filePath !== existing.filePath) patch.filePath = record.filePath
      if (record.metadata?.title && record.metadata.title !== existing.metadata.title) {
        patch.metadata = record.metadata
      }
      if (record.work && !existing.work) patch.work = record.work
      if (Object.keys(patch).length > 0) {
        await this.updateEdition(existing.id, patch)
        return { ...existing, ...patch }
      }
      return existing
    }
    const workId = this.ensureWorkId(record.work ?? null)
    // `INSERT OR IGNORE` 而非裸 INSERT：指纹是**全局唯一键**，并发/重入（如导入与扫描交错）
    // 时裸 INSERT 会抛唯一约束错误，在上层表现为一条莫名其妙的"导入失败"。
    this.db
      .prepare(
        `INSERT OR IGNORE INTO editions
           (id, work_id, fp_algo, fp_hash, fp_size, format, title, metadata, file_path,
            cover_path, cover_failed, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        workId,
        record.fingerprint.algorithm,
        record.fingerprint.hash,
        record.fingerprint.size,
        record.format,
        record.metadata?.title ?? '',
        JSON.stringify(record.metadata ?? { title: '' }),
        record.filePath,
        record.coverPath ?? null,
        record.coverFailed ? 1 : 0,
        record.createdAt
      )
    // 回读权威行：正常路径读回刚插入的那行；我 ignore 掉的那次则读回**先到的那行**
    // （唯一键保证了"同一指纹只有一行"，所以两种情形都返回正确结果）
    const stored = await this.findEditionByFingerprint(record.fingerprint)
    return stored ?? { ...record, work: record.work ?? null }
  }

  async getEdition(id: string): Promise<EditionRecord | null> {
    const row = this.db.prepare(
      'SELECT e.*, NOT EXISTS (SELECT 1 FROM book_files f WHERE f.edition_id = e.id AND f.missing = 0) AS file_unavailable FROM editions e WHERE id = ?'
    ).get(id)
    return row ? { ...this.fromEditionRow(row), fileUnavailable: !!row.file_unavailable } : null
  }

  async findEditionByFingerprint(fp: BookFingerprint): Promise<EditionRecord | null> {
    const row = this.db
      .prepare('SELECT * FROM editions WHERE fp_algo = ? AND fp_hash = ? AND fp_size = ?')
      .get(fp.algorithm, fp.hash, fp.size)
    return row ? this.fromEditionRow(row) : null
  }

  async updateEdition(id: string, patch: Partial<EditionRecord>): Promise<void> {
    const sets: string[] = []
    const args: unknown[] = []
    if (patch.filePath !== undefined) {
      sets.push('file_path = ?')
      args.push(patch.filePath)
    }
    if (patch.coverPath !== undefined) {
      sets.push('cover_path = ?')
      args.push(patch.coverPath ?? null)
    }
    if (patch.coverFailed !== undefined) {
      sets.push('cover_failed = ?')
      args.push(patch.coverFailed ? 1 : 0)
    }
    if (patch.metadata !== undefined) {
      sets.push('metadata = ?', 'title = ?')
      args.push(JSON.stringify(patch.metadata), patch.metadata?.title ?? '')
    }
    if (patch.work !== undefined) {
      // work 变更 = 标准化补录（T3 状态转移）。⚠ 只改这一列，**笔记零重写**（DATA_MODEL §6.1）
      sets.push('work_id = ?')
      args.push(this.ensureWorkId(patch.work ?? null))
    }
    if (sets.length === 0) return
    args.push(id)
    this.db.prepare(`UPDATE editions SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  }

  /** 彻底删除内容（连带 notes/reading_state/sessions/holdings）——只在显式维护动作里用 */
  async removeEdition(id: string): Promise<void> {
    const record = await this.getEdition(id)
    this.db.prepare('DELETE FROM editions WHERE id = ?').run(id)
    if (record?.coverPath) {
      await fs.rm(join(this.opts.coversDir, record.coverPath), { force: true })
    }
  }

  // ————— 收录（holding）—————


  async addHolding(holding: Holding): Promise<void> {
    if (holding.libraryId !== PERSONAL_LIBRARY_ID) throw new Error('只有一個個人書庫')
    if (holding.origin === 'scan' && await this.isBookExcluded(holding.editionId)) return
    if (holding.origin !== 'scan') this.db.prepare('DELETE FROM book_exclusions WHERE edition_id = ?').run(holding.editionId)
    this.db
      .prepare(
        `INSERT INTO holdings
           (library_id, edition_id, container_id, origin, path, parent_path, missing, file_size, file_mtime, sort, added_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(library_id, edition_id) DO UPDATE SET
           container_id = COALESCE(excluded.container_id, holdings.container_id),
           path = excluded.path,
           parent_path = excluded.parent_path,
           missing = excluded.missing,
           file_size = COALESCE(excluded.file_size, holdings.file_size),
           file_mtime = COALESCE(excluded.file_mtime, holdings.file_mtime)`
      )
      .run(
        holding.libraryId,
        holding.editionId,
        holding.containerId,
        holding.origin,
        holding.path ?? null,
        normalizeDir(holding.parentPath ?? (holding.path ? dirname(holding.path) : null)),
        holding.missing ? 1 : 0,
        holding.fileSize ?? null,
        holding.fileMtime ?? null,
        holding.sort,
        holding.addedAt
      )
  }

  async removeHolding(libraryId: string, editionId: string): Promise<void> {
    this.db.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO book_exclusions VALUES (?)').run(editionId)
      this.db.prepare('DELETE FROM holdings WHERE library_id = ? AND edition_id = ?').run(libraryId, editionId)
    })()
  }

  async getHolding(libraryId: string, editionId: string): Promise<Holding | null> {
    const row = this.db
      .prepare('SELECT * FROM holdings WHERE library_id = ? AND edition_id = ?')
      .get(libraryId, editionId)
    return row ? fromHoldingRow(row) : null
  }

  /** 某库的全部收录（跨层级，含 missing）—— 扫描对账算差集用 */
  async listHoldings(libraryId: string): Promise<Holding[]> {
    const rows = this.db
      .prepare('SELECT * FROM holdings WHERE library_id = ? ORDER BY parent_path, sort')
      .all(libraryId)
    return rows.map(fromHoldingRow)
  }


  async listHoldingsOfEdition(editionId: string): Promise<Holding[]> {
    const rows = this.db
      .prepare('SELECT * FROM holdings WHERE edition_id = ? ORDER BY added_at')
      .all(editionId)
    return rows.map(fromHoldingRow)
  }

  async setHoldingMissing(libraryId: string, editionId: string, missing: boolean): Promise<void> {
    this.db
      .prepare('UPDATE holdings SET missing = ? WHERE library_id = ? AND edition_id = ?')
      .run(missing ? 1 : 0, libraryId, editionId)
  }

  /** 收录的源文件 stat 快照（扫描对账"未变化跳过"）；只动两列，不碰收录其余字段 */
  async setHoldingScanStat(
    libraryId: string,
    editionId: string,
    stat: { size: number; mtimeMs: number }
  ): Promise<void> {
    this.db
      .prepare(
        'UPDATE holdings SET file_size = ?, file_mtime = ? WHERE library_id = ? AND edition_id = ?'
      )
      .run(stat.size, Math.round(stat.mtimeMs), libraryId, editionId)
  }

  async listItemsAtLevel(query: LibraryLevelQuery): Promise<LibraryItem[]> {
    const clauses = ['h.library_id = ?'], args: unknown[] = [query.libraryId]
    if (query.containerId) {
      clauses.push('EXISTS (SELECT 1 FROM book_memberships m WHERE m.container_id = ? AND m.edition_id = e.id)')
      args.push(query.containerId)
    }
    if (query.scope === 'unfiled') clauses.push('NOT EXISTS (SELECT 1 FROM book_memberships m WHERE m.edition_id = e.id)')
    if (query.scope === 'missing') clauses.push('h.missing = 1')
    if (query.sourceId) {
      const source = this.db.prepare('SELECT root_path FROM book_sources WHERE id = ?').get(query.sourceId)
      if (!source) return []
      const folder = pathKey(query.folder ?? source.root_path).replace(/\/$/, '')
      clauses.push("EXISTS (SELECT 1 FROM book_files f WHERE f.edition_id = e.id AND f.path_key LIKE ? ESCAPE '\\' AND instr(substr(f.path_key, ?), '/') = 0)")
      args.push(folder.replace(/[\\%_]/g, c => '\\' + c) + '/%', folder.length + 2)
    }
    return this.db.prepare('SELECT ' + ITEM_COLS + ' ' + ITEM_FROM + ' WHERE ' + clauses.join(' AND ') +
      ' ORDER BY e.title COLLATE NOCASE').all(...args).map((r: Record<string, unknown>) => this.fromItemRow(r))
  }

  /**
   * 全库检索：跨层级 LIKE 匹配 标题/来源路径/收录路径，SQL 侧完成（无 N+1）。
   * 口径与 listItemsAtLevel 对齐：不含 `missing`；空串 = 不检索（返回空，调用方自行分流）。
   */
  async searchHoldings(libraryId: string, text: string): Promise<LibraryItem[]> {
    const q = text.trim()
    if (!q) return []
    // LIKE 通配符转义（%/_/\），配合 ESCAPE——用户输入"100%"不能变成通配模式
    const pat = `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    const rows: Record<string, unknown>[] = this.db
      .prepare(
        `SELECT ${ITEM_COLS} ${ITEM_FROM}
         WHERE h.library_id = ?
           AND (LOWER(e.title) LIKE ? ESCAPE '\\'
             OR LOWER(e.file_path) LIKE ? ESCAPE '\\'
             OR LOWER(COALESCE(h.path, '')) LIKE ? ESCAPE '\\')
         ORDER BY e.title COLLATE NOCASE`
      )
      .all(libraryId, pat, pat, pat)
    return rows.map((r) => this.fromItemRow(r))
  }

  async addContainerBook(editionId: string, libraryId: string, containerId: string | null): Promise<void> {
    if (!containerId) return
    const box = this.db.prepare('SELECT 1 FROM containers WHERE id = ? AND library_id = ?').get(containerId, libraryId)
    if (!box) throw new Error('書箱不存在')
    this.db.prepare('INSERT OR IGNORE INTO book_memberships VALUES (?, ?, ?, 0)').run(containerId, libraryId, editionId)
  }

  /** 全部被收录的 edition（去重）——"全部书"顶层视角的读模型 */
  async listAllHeldEditions(): Promise<EditionRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT ${EDITION_COLS} FROM editions e
         WHERE EXISTS (SELECT 1 FROM holdings h WHERE h.edition_id = e.id)
         ORDER BY e.created_at DESC`
      )
      .all()
    return rows.map((r: Record<string, unknown>) => this.fromEditionRow(r))
  }

  // ————— 书库（组织模式）—————

  async listLibraries(): Promise<LibraryListResult> {
    const rows = this.db.prepare('SELECT * FROM libraries ORDER BY sort, created_at').all()
    const libraries = rows.map(fromLibraryRow)
    const currentId =
      (await this.getSetting<string | null>(SETTING_CURRENT_LIBRARY, null)) ??
      libraries[0]?.id ??
      ''
    return { libraries, currentId }
  }

  async getLibrary(id: string): Promise<LibraryEntry | null> {
    const row = this.db.prepare('SELECT * FROM libraries WHERE id = ?').get(id)
    return row ? fromLibraryRow(row) : null
  }

  async createLibrary(_input: { name?: string; mode: 'mapped' | 'curated'; rootPath?: string }): Promise<LibraryEntry> {
    throw new Error('個人書庫只有一個；請添加來源或書箱')
  }

  async switchLibrary(id: string): Promise<void> {
    const entry = await this.getLibrary(id)
    if (!entry) throw new Error(`書庫不存在：${id}`)
    await this.setSetting(SETTING_CURRENT_LIBRARY, id)
  }

  async renameLibrary(id: string, name: string): Promise<LibraryEntry> {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('書庫名不能為空')
    this.db.prepare('UPDATE libraries SET name = ? WHERE id = ?').run(trimmed, id)
    const entry = await this.getLibrary(id)
    if (!entry) throw new Error(`書庫不存在：${id}`)
    return entry
  }

  async removeLibrary(_id: string): Promise<void> {
    throw new Error('個人書庫不能刪除；可移除來源或取消書籍收錄')
  }

  // ————— 书箱（树在库内）—————

  async listContainers(libraryId: string, parentId?: string | null): Promise<BookContainer[]> {
    if (parentId === undefined) return this.db.prepare('SELECT * FROM containers WHERE library_id = ? ORDER BY sort, name').all(libraryId).map(fromContainerRow)
    const rows = this.db
      .prepare(
        'SELECT * FROM containers WHERE library_id = ? AND parent_id IS ? ORDER BY sort, name'
      )
      .all(libraryId, parentId)
    return rows.map(fromContainerRow)
  }

  async createContainer(params: {
    libraryId: string
    parentId: string | null
    name: string
  }): Promise<BookContainer> {
    const name = params.name.trim()
    if (!name) throw new Error('書箱名不能為空')
    const id = randomUUID()
    this.db
      .prepare(
        'INSERT INTO containers (id, library_id, parent_id, name, sort, collapsed) VALUES (?, ?, ?, ?, 0, 0)'
      )
      .run(id, params.libraryId, params.parentId, name)
    return { id, libraryId: params.libraryId, parentId: params.parentId, name, sort: 0 }
  }

  async renameContainer(id: string, name: string): Promise<void> {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('書箱名不能為空')
    this.db.prepare('UPDATE containers SET name = ? WHERE id = ?').run(trimmed, id)
  }

  async removeContainer(id: string): Promise<void> {
    const children = this.db
      .prepare('SELECT COUNT(*) AS c FROM containers WHERE parent_id = ?')
      .get(id) as { c: number }
    if (children.c > 0) throw new Error('書箱仍有子書箱，先清空子级再移除')
    // 成员收录的 container_id 由外键 SET NULL 归回库根层（PRAGMA foreign_keys=ON）
    this.db.prepare('DELETE FROM containers WHERE id = ?').run(id)
  }

  /** 移动书箱（parentId=null = 移回库根层）；目标是自己或自己的后代时拒绝（防成环） */
  async moveContainer(id: string, parentId: string | null): Promise<void> {
    if (id === parentId) throw new Error('不能把書箱移进它自己')
    if (parentId !== null) {
      const exists = this.db.prepare('SELECT 1 FROM containers WHERE id = ?').get(parentId)
      if (!exists) throw new Error('目标書箱不存在')
      let cursor: string | null = parentId
      while (cursor !== null) {
        if (cursor === id) throw new Error('不能把書箱移进它自己的子書箱')
        const row = this.db.prepare('SELECT parent_id FROM containers WHERE id = ?').get(cursor) as
          | { parent_id: string | null }
          | undefined
        cursor = row?.parent_id ?? null
      }
    }
    this.db.prepare('UPDATE containers SET parent_id = ? WHERE id = ?').run(parentId, id)
  }

  // ————— 阅读状态 / 阅读时间 ——————

  async listSources(): Promise<BookSource[]> {
    return this.db.prepare('SELECT id, name, root_path AS rootPath, status FROM book_sources ORDER BY name').all()
  }

  async saveSource(input: { id?: string; name: string; rootPath: string }): Promise<BookSource> {
    const name = input.name.trim(), rootPath = input.rootPath.trim()
    if (!name || !rootPath) throw new Error('來源名稱與文件夾不能為空')
    const id = input.id ?? randomUUID()
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO book_sources (id,name,root_path,path_key) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, root_path=excluded.root_path,
        status=CASE WHEN book_sources.path_key=excluded.path_key THEN book_sources.status ELSE 'unknown' END,
        path_key=excluded.path_key`).run(id, name, rootPath, pathKey(rootPath))
      this.refreshAvailability(this.fileEditionIds('source_id', id))
    })()
    return { id, name, rootPath }
  }

  async removeSource(id: string): Promise<void> {
    this.db.transaction(() => {
      const editions = this.fileEditionIds('source_id', id)
      this.db.prepare('DELETE FROM book_sources WHERE id = ?').run(id)
      this.refreshAvailability(editions)
    })()
  }

  async setSourceUnavailable(id: string, unavailable: boolean): Promise<void> {
    const status = unavailable ? 'unavailable' : 'available'
    this.db.transaction(() => {
      const result = this.db.prepare('UPDATE book_sources SET status = ? WHERE id = ? AND status <> ?')
        .run(status, id, status)
      if (result.changes) this.refreshAvailability(this.fileEditionIds('source_id', id))
    })()
  }

  async listBookFiles(editionId?: string): Promise<BookFile[]> {
    const rows = editionId
      ? this.db.prepare('SELECT * FROM book_files WHERE edition_id = ? ORDER BY missing, rowid DESC').all(editionId)
      : this.db.prepare('SELECT * FROM book_files').all()
    const files: BookFile[] = rows.map((r: Record<string, unknown>) => ({ editionId: r.edition_id, path: r.path,
      sourceId: r.source_id, missing: r.missing === 1, fileSize: r.file_size ?? undefined,
      fileMtime: r.file_mtime ?? undefined }))
    if (!editionId) return files
    return Promise.all(files.map(async file => {
      try {
        await fs.stat(file.path)
        return file
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { ...file, unavailable: true }
        const sources = (await this.listSources()).filter(s => pathWithin(file.path, s.rootPath))
          .sort((a, b) => b.rootPath.length - a.rootPath.length)
        const source = sources.find(s => s.id === file.sourceId) ?? sources[0]
        if (source) {
          try { await fs.stat(source.rootPath) }
          catch { await this.setSourceUnavailable(source.id, true); return { ...file, unavailable: true } }
        }
        await this.setBookFileMissing(file.path, true)
        return { ...file, missing: true }
      }
    }))
  }

  async confirmFileMissing(path: string): Promise<void> {
    for (const editionId of this.fileEditionIds('path_key', pathKey(path))) await this.listBookFiles(editionId)
  }

  private fileEditionIds(column: 'path_key' | 'source_id', value: string): string[] {
    return this.db.prepare(`SELECT DISTINCT edition_id FROM book_files WHERE ${column} = ?`)
      .all(value).map((row: { edition_id: string }) => row.edition_id)
  }

  private refreshAvailability(editionIds: string[]): void {
    const ids = [...new Set(editionIds)]
    const unavailable = `NOT EXISTS (SELECT 1 FROM book_files f LEFT JOIN book_sources s ON s.id = f.source_id
      WHERE f.edition_id = holdings.edition_id AND f.missing = 0 AND COALESCE(s.status, 'unknown') <> 'unavailable')`
    for (let offset = 0; offset < ids.length; offset += 500) {
      const batch = ids.slice(offset, offset + 500)
      const placeholders = batch.map(() => '?').join(',')
      this.db.prepare(`UPDATE holdings SET missing = ${unavailable}
        WHERE edition_id IN (${placeholders}) AND missing <> ${unavailable}`).run(...batch)
    }
  }

  async saveBookFile(file: BookFile): Promise<void> {
    this.db.transaction(() => {
      const editions = this.fileEditionIds('path_key', pathKey(file.path))
      if (!file.missing) {
        this.db.prepare('UPDATE book_files SET missing = 1 WHERE path_key = ? AND edition_id <> ? AND missing <> 1')
          .run(pathKey(file.path), file.editionId)
      }
      this.db.prepare('INSERT INTO book_files VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(edition_id,path_key) DO UPDATE SET path=excluded.path, source_id=COALESCE(excluded.source_id,book_files.source_id), missing=excluded.missing, file_size=excluded.file_size, file_mtime=excluded.file_mtime')
        .run(file.editionId, pathKey(file.path), file.path, file.sourceId ?? null, file.missing ? 1 : 0, file.fileSize ?? null, file.fileMtime ?? null)
      this.refreshAvailability([...editions, file.editionId])
    })()
  }

  async setBookFileMissing(path: string, missing: boolean): Promise<void> {
    this.db.transaction(() => {
      const result = this.db.prepare('UPDATE book_files SET missing = ? WHERE path_key = ? AND missing <> ?')
        .run(missing ? 1 : 0, pathKey(path), missing ? 1 : 0)
      if (result.changes) this.refreshAvailability(this.fileEditionIds('path_key', pathKey(path)))
    })()
  }

  async removeContainerBook(containerId: string, editionId: string): Promise<void> {
    this.db.prepare('DELETE FROM book_memberships WHERE container_id = ? AND edition_id = ?').run(containerId, editionId)
  }

  async isBookExcluded(editionId: string): Promise<boolean> {
    return !!this.db.prepare('SELECT 1 FROM book_exclusions WHERE edition_id = ?').get(editionId)
  }

  async getReadingState(editionId: string): Promise<ReadingState | null> {
    const row = this.db.prepare('SELECT * FROM reading_state WHERE edition_id = ?').get(editionId)
    if (!row) return null
    const state: ReadingState = {
      editionId,
      totalReadMs: (row.total_read_ms as number) ?? 0
    }
    if (row.last_read_at != null) state.lastReadAt = row.last_read_at as number
    if (row.last_location) {
      const loc = safeParse<Partial<BookLocation>>(row.last_location as string)
      if (loc) state.lastLocation = normalizeLocation(loc)
    }
    return state
  }

  /** 只更新位置与最后阅读时间；`total_read_ms` 的唯一写入口是 `appendReadingSession`（端口注释） */
  async updateReadingLocation(editionId: string, location: BookLocation, lastReadAt: number): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO reading_state (edition_id, last_read_at, last_location, total_read_ms)
         VALUES (?, ?, ?, 0)
         ON CONFLICT(edition_id) DO UPDATE SET
           last_read_at = excluded.last_read_at,
           last_location = excluded.last_location`
      )
      .run(editionId, lastReadAt, JSON.stringify(location))
  }

  /** 追加一次阅读会话，并**在同一事务里**把时长累进 `reading_state.total_read_ms`（投影不许两处各写各的） */
  async appendReadingSession(session: Omit<ReadingSession, 'id'>): Promise<void> {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO reading_sessions (edition_id, owner, started_at, ended_at, duration_ms)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          session.editionId,
          session.owner ?? null,
          session.startedAt,
          session.endedAt,
          session.durationMs
        )
      this.db
        .prepare(
          `INSERT INTO reading_state (edition_id, total_read_ms) VALUES (?, ?)
           ON CONFLICT(edition_id) DO UPDATE SET total_read_ms = total_read_ms + excluded.total_read_ms`
        )
        .run(session.editionId, session.durationMs)
    })
    tx()
  }

  /** 按 work 汇总阅读时长（逐 edition 记录、按 work 汇总是查询口径 —— DATA_MODEL §6.1） */
  async totalReadMsByWork(work: WorkIdentity): Promise<number> {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(rs.total_read_ms), 0) AS total
         FROM reading_state rs
         JOIN editions e ON e.id = rs.edition_id
         JOIN works w ON w.id = e.work_id
         WHERE w.protocol = ? AND w.code = ?`
      )
      .get(work.protocol, work.code) as { total: number } | undefined
    return row?.total ?? 0
  }

  /** 逐日阅读分钟数（贡献图）：本地时区归日、只含有会话的日子（稀疏），最近 `days` 天 */
  async readMinutesByDay(days: number): Promise<ReadDayMinutes[]> {
    const rows = this.db
      .prepare(
        `SELECT date(started_at / 1000, 'unixepoch', 'localtime') AS day,
                SUM(duration_ms) / 60000.0 AS minutes
         FROM reading_sessions
         WHERE started_at >= ?
         GROUP BY day
         ORDER BY day`
      )
      .all(Date.now() - days * 86_400_000) as Array<{ day: string; minutes: number }>
    return rows
      .filter((r) => typeof r.day === 'string' && r.minutes > 0)
      .map((r) => ({ day: r.day, minutes: r.minutes }))
  }

  /** 阅读时长 Top N（Top 榜）：reading_state 投影倒序（含迁移旧账），书名随行 */
  async topReadEditions(limit: number): Promise<TopReadEdition[]> {
    const rows = this.db
      .prepare(
        `SELECT rs.edition_id AS editionId, rs.total_read_ms AS totalMs, e.title AS title
         FROM reading_state rs
         JOIN editions e ON e.id = rs.edition_id
         WHERE rs.total_read_ms > 0
         ORDER BY rs.total_read_ms DESC
         LIMIT ?`
      )
      .all(Math.max(1, Math.min(50, limit))) as Array<{ editionId: string; totalMs: number; title: string }>
    return rows
  }

  /** 最近阅读的 edition（无阅读记录 → 回退最近入库） */
  async getLastReadEdition(): Promise<EditionRecord | null> {
    const row = this.db
      .prepare(
        `SELECT ${EDITION_COLS} FROM editions e
         LEFT JOIN reading_state rs ON rs.edition_id = e.id
         ORDER BY COALESCE(rs.last_read_at, 0) DESC, e.created_at DESC
         LIMIT 1`
      )
      .get()
    return row ? this.fromEditionRow(row) : null
  }

  // ————— 封面（edition 级）—————

  async setCover(editionId: string, bytes: ArrayBuffer, ext: string): Promise<string> {
    const safeExt = /^[a-z0-9]{2,5}$/i.test(ext) ? ext.toLowerCase() : 'jpg'
    const name = `${editionId}.${safeExt}`
    await fs.mkdir(this.opts.coversDir, { recursive: true })
    await fs.writeFile(join(this.opts.coversDir, name), Buffer.from(bytes))
    return name
  }

  async getCover(editionId: string): Promise<ArrayBuffer | null> {
    const record = await this.getEdition(editionId)
    if (!record?.coverPath) return null
    try {
      const buf = await fs.readFile(join(this.opts.coversDir, record.coverPath))
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
    } catch {
      return null // 文件被手工删掉：视为无封面，不报错
    }
  }

  // ————— 设置（全局）—————

  async getSetting<T>(key: string, fallback: T): Promise<T> {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    if (!row) return fallback
    try {
      return JSON.parse(row.value) as T
    } catch {
      return fallback
    }
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(key, JSON.stringify(value))
  }

  /** 原子合并一个设置对象（避免渲染进程侧"读-改-写"造成的互相覆盖） */
  async patchSetting(key: string, patch: Record<string, unknown>): Promise<void> {
    const cur = await this.getSetting<Record<string, unknown>>(key, {})
    await this.setSetting(key, { ...cur, ...patch })
  }

  /**
   * 按前缀删键（插件 v2 随批补齐）：`substr` 逐字节比对（不走 LIKE——前缀里的 `%`/`_`
   * 会被当通配符）。卸载清理密文键是唯一调用方（见 ports/store.ts 注）。
   */
  async deleteSettingsByPrefix(prefix: string): Promise<void> {
    this.db
      .prepare('DELETE FROM settings WHERE substr(key, 1, length(?)) = ?')
      .run(prefix, prefix)
  }

  // ————— 笔记 / 划线（挂 edition）—————

  async listNotes(editionId: string, chapterIndex?: number): Promise<Note[]> {
    const rows =
      chapterIndex === undefined
        ? this.db
            .prepare('SELECT * FROM notes WHERE edition_id = ? ORDER BY chapter_index, id')
            .all(editionId)
        : this.db
            .prepare(
              'SELECT * FROM notes WHERE edition_id = ? AND chapter_index = ? ORDER BY chapter_index, id'
            )
            .all(editionId, chapterIndex)
    return rows.map(fromNoteRow).sort(compareNotes)
  }

  async addNote(note: Note): Promise<void> {
    const cols = anchorToColumns(note.anchor)
    this.db
      .prepare(
        `INSERT INTO notes
           (id, edition_id, owner, kind, chapter_index, anchor_key, anchor_hint, color, mark_style, excerpt, body, ink, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        note.id,
        note.editionId,
        note.owner ?? null,
        note.kind,
        cols.chapterIndex,
        cols.anchorKey,
        cols.anchorHint,
        note.color ?? null,
        note.markStyle ?? 'background',
        note.anchor.norm.quote.exact, // excerpt 列 = quote.exact 的投影（§3.1.1 ①）
        note.body,
        note.ink ?? null,
        note.createdAt,
        note.updatedAt
      )
  }

  /**
   * 局部更新。两条**必须由存储层统一保证**的一致性：
   * ① `anchor` 给了 → 三个锚点列**一起**重写（含 `excerpt`）—— 否则 quote 与 anchor_key 会脱节，
   *    而 `excerpt` 是 `anchor.norm.quote.exact` 的投影，绝不允许两处各写各的；
   * ② `updated_at` 一律由本方法盖时间戳，调用方不必（也不该）自己维护。
   */
  async updateNote(id: string, patch: NotePatch): Promise<void> {
    const sets: string[] = []
    const args: unknown[] = []
    if (patch.anchor) {
      const cols = anchorToColumns(patch.anchor)
      sets.push('chapter_index = ?', 'anchor_key = ?', 'anchor_hint = ?', 'excerpt = ?')
      args.push(cols.chapterIndex, cols.anchorKey, cols.anchorHint, patch.anchor.norm.quote.exact)
    }
    if (patch.color !== undefined) {
      sets.push('color = ?')
      args.push(patch.color ?? null)
    }
    if (patch.markStyle !== undefined) {
      sets.push('mark_style = ?')
      args.push(patch.markStyle)
    }
    if (patch.body !== undefined) {
      sets.push('body = ?')
      args.push(patch.body)
    }
    if (patch.ink !== undefined) {
      sets.push('ink = ?')
      args.push(patch.ink ?? null)
    }
    // 无可改字段也照样推进 updated_at：调用方表达的是"这条笔记被触碰过"
    sets.push('updated_at = ?')
    args.push(Date.now(), id)
    this.db.prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  }

  async removeNote(id: string): Promise<void> {
    this.db.prepare('DELETE FROM notes WHERE id = ?').run(id)
  }

  // ————— 笔记读模型（跨书管理）—————

  /**
   * 跨书列笔记（笔记管理工具的数据口）。
   *
   * 三处口径写死在这里（都对应契约，别在外部再解释一遍）：
   * ① **库作用域经 `holdings` 的 EXISTS**：笔记挂 edition、**不挂库** → "某库的笔记"是**查询口径**；
   *    用 EXISTS 而不是 JOIN，是为了不因同一 edition 被多库收录而**重复出行**。
   * ② **「划线 / 批注」按 `body` 是否为空判**，**不按 `kind`**（二者可矛盾，见 `NoteFilter` 注释）。
   * ③ **关键词 = 子串**（`LIKE '%q%'`，`excerpt` + `body` 两列）—— 中文语义正确且千条级足够快；
   *    换 FTS5 时**只换这里**，端口签名与调用方不动（换装条件见 DATA_MODEL §5 问题 6）。
   */
  async listAllNotes(query: NoteQuery = {}): Promise<NoteListItem[]> {
    const { where, args } = buildNoteFilter(query)
    const order = NOTE_ORDER[query.orderBy ?? 'updated']
    const limit = Number.isFinite(query.limit) ? Math.max(0, query.limit as number) : null
    const offset = Number.isFinite(query.offset) ? Math.max(0, query.offset as number) : 0
    const rows = this.db
      .prepare(
        `SELECT n.*, e.title AS edition_title, e.format AS edition_format
           FROM notes n
           JOIN editions e ON e.id = n.edition_id
          WHERE ${where}
          ORDER BY ${order}
          ${limit === null ? '' : 'LIMIT ? OFFSET ?'}`
      )
      .all(...args, ...(limit === null ? [] : [limit, offset])) as Array<Record<string, unknown>>

    // 展示投影：该 edition 被哪些库收录（库表与收录表都很小，一次拉全再按需取，不做 N+1）
    const libsByEdition = this.libraryNamesByEdition()
    return rows.map((r) => {
      const editionId = r.edition_id as string
      return {
        note: fromNoteRow(r),
        editionTitle: (r.edition_title as string) || '未命名',
        editionFormat: r.edition_format as NoteListItem['editionFormat'],
        libraryNames: libsByEdition.get(editionId) ?? []
      }
    })
  }

  /** 与 `listAllNotes` **同口径**的计数（筛选器显示"多少条"，不必取回全量再数） */
  async countAllNotes(query: NoteQuery = {}): Promise<number> {
    const { where, args } = buildNoteFilter(query)
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c
           FROM notes n
           JOIN editions e ON e.id = n.edition_id
          WHERE ${where}`
      )
      .get(...args) as { c: number } | undefined
    return row?.c ?? 0
  }

  /** edition → 收录它的库名（按库 sort）；供读模型的展示投影用 */
  private libraryNamesByEdition(): Map<string, string[]> {
    const rows = this.db
      .prepare(
        `SELECT h.edition_id AS eid, l.name AS name
           FROM holdings h JOIN libraries l ON l.id = h.library_id
          ORDER BY l.sort, l.name`
      )
      .all() as Array<{ eid: string; name: string }>
    const map = new Map<string, string[]>()
    for (const r of rows) {
      const list = map.get(r.eid)
      if (list) list.push(r.name)
      else map.set(r.eid, [r.name])
    }
    return map
  }

  // ————— 内部 —————

  /**
   * work 身份 upsert（T3 状态转移的落点）：按 `(protocol, code)` 唯一。
   * ⚠ 本次**只留接口**（D11/F9）—— 没有 UI 也允许写入，"阅读时间按 work 汇总"要先能跑。
   */
  private ensureWorkId(work: WorkIdentity | null): string | null {
    if (!work) return null
    const found = this.db
      .prepare('SELECT id FROM works WHERE protocol = ? AND code = ?')
      .get(work.protocol, work.code) as { id: string } | undefined
    if (found) return found.id
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO works (id, protocol, code, title, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, work.protocol, work.code, '', Date.now())
    return id
  }

  /** 保证至少有一个书库（全新安装 / 迁移后兜底），并把"当前库"设好 */
  private async ensureDefaultLibrary(): Promise<void> {
    const count = (this.db.prepare('SELECT COUNT(*) AS c FROM libraries').get() as { c: number }).c
    if (count === 0) {
      this.db
        .prepare(
          'INSERT INTO libraries (id, name, mode, root_path, sort, created_at) VALUES (?, ?, ?, NULL, 0, ?)'
        )
        .run('default', '書庫', 'curated', Date.now())
    }
    const cur = await this.getSetting<string | null>(SETTING_CURRENT_LIBRARY, null)
    if (!cur || !(await this.getLibrary(cur))) {
      const first = this.db.prepare('SELECT id FROM libraries ORDER BY sort LIMIT 1').get() as
        | { id: string }
        | undefined
      if (first) await this.setSetting(SETTING_CURRENT_LIBRARY, first.id)
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private fromEditionRow(row: any): EditionRecord {
    const metadata = safeParse<Record<string, unknown>>(row.metadata as string) ?? {}
    if (!metadata.title) metadata.title = row.title as string
    const record: EditionRecord = {
      id: row.id as string,
      work: this.workOf(row.work_id as string | null),
      fingerprint: {
        algorithm: row.fp_algo as BookFingerprint['algorithm'],
        hash: row.fp_hash as string,
        size: row.fp_size as number
      },
      metadata: metadata as unknown as EditionRecord['metadata'],
      format: row.format as EditionRecord['format'],
      filePath: row.file_path as string,
      createdAt: row.created_at as number
    }
    if (row.cover_path) record.coverPath = row.cover_path as string
    if (row.cover_failed === 1) record.coverFailed = true
    return record
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private workOf(workId: string | null): WorkIdentity | null {
    if (!workId) return null
    const row = this.db.prepare('SELECT protocol, code FROM works WHERE id = ?').get(workId) as
      | { protocol: string; code: string }
      | undefined
    if (!row) return null
    return { protocol: row.protocol as WorkIdentity['protocol'], code: row.code }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private fromItemRow(row: any): LibraryItem {
    const hasState = row.rs_last_read_at != null || row.rs_last_location != null
    let readingState: ReadingState | null = null
    if (hasState) {
      readingState = { editionId: row.id as string, totalReadMs: (row.rs_total_read_ms as number) ?? 0 }
      if (row.rs_last_read_at != null) readingState.lastReadAt = row.rs_last_read_at as number
      if (row.rs_last_location) {
        const loc = safeParse<Partial<BookLocation>>(row.rs_last_location as string)
        if (loc) readingState.lastLocation = normalizeLocation(loc)
      }
    }
    return {
      edition: { ...this.fromEditionRow(row), fileUnavailable: row.h_missing === 1, sourceUnavailable: row.h_missing === 1 && row.source_unavailable === 1 },
      holding: {
        libraryId: row.h_library_id as string,
        editionId: row.id as string,
        containerId: (row.h_container_id as string | null) ?? null,
        origin: row.h_origin as Holding['origin'],
        path: (row.h_path as string | null) ?? undefined,
        parentPath: (row.h_parent_path as string | null) ?? undefined,
        missing: row.h_missing === 1,
        sort: (row.h_sort as number) ?? 0,
        addedAt: row.h_added_at as number
      },
      readingState
    }
  }
}

/** editions 列的单表前缀选择（JOIN 时两表都有 id/created_at，必须显式列出） */
const EDITION_COLS = `e.id AS id, e.work_id AS work_id, e.fp_algo AS fp_algo, e.fp_hash AS fp_hash,
  e.fp_size AS fp_size, e.format AS format, e.title AS title, e.metadata AS metadata,
  e.file_path AS file_path, e.cover_path AS cover_path, e.cover_failed AS cover_failed,
  e.created_at AS created_at`

/** 层级/检索读模型的公共 SELECT 主体（holdings ⨝ editions ⨝ reading_state）—— listItemsAtLevel 与 searchHoldings 共用 */
const ITEM_COLS = `${EDITION_COLS},
  EXISTS (SELECT 1 FROM book_files bf JOIN book_sources bs ON bs.id = bf.source_id WHERE bf.edition_id = e.id AND bs.status = 'unavailable') AS source_unavailable,
  h.library_id AS h_library_id, h.container_id AS h_container_id,
  h.origin AS h_origin, h.path AS h_path, h.parent_path AS h_parent_path,
  h.missing AS h_missing, h.sort AS h_sort, h.added_at AS h_added_at,
  rs.last_read_at AS rs_last_read_at, rs.last_location AS rs_last_location,
  rs.total_read_ms AS rs_total_read_ms`
const ITEM_FROM =
  'FROM holdings h JOIN editions e ON e.id = h.edition_id LEFT JOIN reading_state rs ON rs.edition_id = e.id'

/**
 * 路径父目录归一：去尾分隔符 + 统一为**反斜杠**（Windows 主导）。
 * ⚠ 只做这个程度：**不做大小写归一**（Windows 文件系统大小写不敏感，但用户可能用不同大小写
 * 登记同一目录 → 会各自成为一层。这是已知边界，登记在 `todo.md` 工程组的规模条目里）。
 */
function normalizeDir(p: string | null | undefined): string | null {
  if (p == null) return null
  return p.replace(/[\\/]+$/, '').replace(/\//g, '\\')
}

/** holdings 行 → 领域 Holding（不含 edition） */
function fromHoldingRow(r: Record<string, unknown>): Holding {
  return {
    libraryId: r.library_id as string,
    editionId: r.edition_id as string,
    containerId: (r.container_id as string | null) ?? null,
    origin: r.origin as Holding['origin'],
    path: (r.path as string | null) ?? undefined,
    parentPath: (r.parent_path as string | null) ?? undefined,
    missing: r.missing === 1,
    fileSize: (r.file_size as number | null) ?? undefined,
    fileMtime: (r.file_mtime as number | null) ?? undefined,
    sort: (r.sort as number) ?? 0,
    addedAt: r.added_at as number
  }
}

function fromLibraryRow(r: Record<string, unknown>): LibraryEntry {
  return {
    id: r.id as string,
    name: r.name as string,
    mode: r.mode as LibraryEntry['mode'],
    rootPath: (r.root_path as string | null) ?? undefined,
    sort: (r.sort as number) ?? 0
  }
}

function fromContainerRow(r: Record<string, unknown>): BookContainer {
  return {
    id: r.id as string,
    libraryId: r.library_id as string,
    parentId: (r.parent_id as string | null) ?? null,
    name: r.name as string,
    sort: (r.sort as number) ?? 0
  }
}

/**
 * 笔记阅读序比较（章 → 章内进度 → 创建时间）：**实现已上收领域层**
 * （`@core/domain/anchor` 的 `compareNoteOrder`）—— 渲染层新建笔记时插入同一条序列也要用它，
 * 两处各写一份迟早分叉。这里只保留 SQL 侧的名字，读起来仍在本文件语境里。
 */
const compareNotes = compareNoteOrder

/** notes 行 → 领域 Note（锚点三列 + excerpt 走 columnsToAnchor 装配，与写入侧同一套映射） */
function fromNoteRow(r: Record<string, unknown>): Note {
  return {
    id: r.id as string,
    editionId: r.edition_id as string,
    owner: (r.owner as string | null) ?? null,
    kind: r.kind as Note['kind'],
    anchor: columnsToAnchor({
      chapterIndex: r.chapter_index as number,
      anchorKey: r.anchor_key as string,
      anchorHint: r.anchor_hint as string,
      excerpt: r.excerpt as string
    }),
    color: (r.color as Note['color'] | null) ?? undefined,
    markStyle: (r.mark_style as Note['markStyle'] | null) ?? 'background',
    body: (r.body as string) ?? '',
    ink: (r.ink as string | null) ?? undefined,
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number
  }
}

/**
 * 笔记 v3 的存量升级（幂等，旧库路径）：① `mark_style` 列补齐（notes v3 新增；缺省
 * `background` = 历史行为）；② `'note'` kind 收敛为 `'highlight'`（DATA_MODEL §3.2.1）。
 * SCHEMA_SQL 只管新库——`CREATE TABLE IF NOT EXISTS` 对旧表静默跳过，列级升级只能走这里。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ensureNotesV4(db: any): void {
  const cols = (
    db.prepare('PRAGMA table_info(notes)').all() as Array<{ name: string }>
  ).map((c) => c.name)
  if (!cols.includes('mark_style')) {
    db.exec("ALTER TABLE notes ADD COLUMN mark_style TEXT NOT NULL DEFAULT 'background'")
  }
  db.prepare("UPDATE notes SET kind = 'highlight' WHERE kind = 'note'").run()
}


// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ensureHoldingsScanStat(db: any): void {
  const cols = (
    db.prepare('PRAGMA table_info(holdings)').all() as Array<{ name: string }>
  ).map((c) => c.name)
  if (!cols.includes('file_size')) {
    db.exec('ALTER TABLE holdings ADD COLUMN file_size INTEGER')
  }
  if (!cols.includes('file_mtime')) {
    db.exec('ALTER TABLE holdings ADD COLUMN file_mtime INTEGER')
  }
}

/** 笔记读模型的排序口径（`NoteQuery.orderBy`；默认 `updated` = 最近改动在前） */
const NOTE_ORDER: Record<NonNullable<NoteQuery['orderBy']>, string> = {
  updated: 'n.updated_at DESC, n.id',
  created: 'n.created_at DESC, n.id',
  edition: 'n.edition_id, n.chapter_index, n.id'
}

/**
 * `NoteQuery` → WHERE 子句 + 参数。**筛选口径只此一处** —— `listAllNotes` 与 `countAllNotes`
 * 共用它，否则"列表与计数不一致"这类 bug 迟早出现。
 */
function buildNoteFilter(query: NoteQuery): { where: string; args: unknown[] } {
  const conds: string[] = ['1=1']
  const args: unknown[] = []
  if (query.libraryId) {
    // 库作用域 = 该库**收录**范围内的 edition（笔记挂 edition、不挂库）；
    // 用 EXISTS 而非 JOIN：同一 edition 被多库收录也不会重复出行
    conds.push(
      'EXISTS (SELECT 1 FROM holdings h WHERE h.edition_id = n.edition_id AND h.library_id = ?)'
    )
    args.push(query.libraryId)
  }
  if (query.editionId) {
    conds.push('n.edition_id = ?')
    args.push(query.editionId)
  }
  if (query.color) {
    conds.push('n.color = ?')
    args.push(query.color)
  }
  // 「划线 / 批注」判据 = body 是否为空（**不是 kind**，见 NoteFilter 注释）
  if (query.hasBody === true) conds.push("n.body <> ''")
  else if (query.hasBody === false) conds.push("n.body = ''")
  const text = query.text?.trim()
  if (text) {
    // ⚠ LIKE 的通配符要转义：否则用户搜 "100%" 会变成"匹配一切"
    const escaped = text.replace(/[\\%_]/g, (m) => `\\${m}`)
    conds.push("(n.excerpt LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\')")
    args.push(`%${escaped}%`, `%${escaped}%`)
  }
  return { where: conds.join(' AND '), args }
}

function safeParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/**
 * 这个已存在的库文件是不是**旧版（一库一 .db 时代）的书库**？
 * 判据（任一命中即可）：① 有 `books` 表（v3 已改名 `editions`）；
 * ② 有 `notes` 表但**没有 `edition_id` 列**（v3 把 `book_id` 改成了 `edition_id`）。
 * 只读探测，不修改任何东西。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function looksLikeLegacyStore(db: any): boolean {
  try {
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
        name: string
      }>
    ).map((r) => r.name)
    if (tables.includes('books')) return true
    if (tables.includes('notes')) {
      const cols = (
        db.prepare('PRAGMA table_info(notes)').all() as Array<{ name: string }>
      ).map((c) => c.name)
      if (!cols.includes('edition_id')) return true
    }
    return false
  } catch {
    // 探测失败就放行：宁可让后面的 SQL 报错，也不要因为守卫生效而误拒一个正常库
    return false
  }
}
