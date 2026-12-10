import type { Database } from 'better-sqlite3'
import { pathKey, pathWithin, PERSONAL_LIBRARY_ID } from '@core/domain/library'

export const ORGANIZATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS book_exclusions (edition_id TEXT PRIMARY KEY REFERENCES editions(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS book_sources (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL,
  path_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'unknown'
);
CREATE TABLE IF NOT EXISTS book_files (
  edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
  path_key TEXT NOT NULL, path TEXT NOT NULL,
  source_id TEXT REFERENCES book_sources(id) ON DELETE SET NULL,
  missing INTEGER NOT NULL DEFAULT 0, file_size INTEGER, file_mtime INTEGER,
  PRIMARY KEY (edition_id, path_key)
);
CREATE INDEX IF NOT EXISTS idx_book_files_path ON book_files(path_key);
CREATE INDEX IF NOT EXISTS idx_book_files_source ON book_files(source_id);
CREATE TABLE IF NOT EXISTS book_memberships (
  container_id TEXT NOT NULL REFERENCES containers(id) ON DELETE CASCADE,
  library_id TEXT NOT NULL, edition_id TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (container_id, edition_id),
  FOREIGN KEY (library_id, edition_id) REFERENCES holdings(library_id, edition_id) ON DELETE CASCADE
);
`

export function needsSingleLibraryMigration(db: Database): boolean {
  return !db.prepare("SELECT 1 FROM meta WHERE key = 'single_library_v1'").get()
}

export function migrateSingleLibrary(db: Database): void {
  db.transaction(() => {
    db.exec(ORGANIZATION_SCHEMA)
    if (!needsSingleLibraryMigration(db)) return
    const libraries = db.prepare('SELECT * FROM libraries ORDER BY sort, created_at').all() as Array<{
      id: string; name: string; mode: string; root_path: string | null
    }>
    const holdings = db.prepare('SELECT * FROM holdings ORDER BY added_at').all() as Array<{
      library_id: string; edition_id: string; container_id: string | null; path: string | null;
      missing: number; file_size: number | null; file_mtime: number | null; origin: string;
      parent_path: string | null; sort: number; added_at: number
    }>
    db.prepare(`INSERT OR IGNORE INTO libraries (id,name,mode,sort,created_at)
      VALUES (?, '書庫', 'curated', 0, ?)`).run(PERSONAL_LIBRARY_ID, Date.now())
    const sources = libraries.filter(l => l.mode === 'mapped' && l.root_path)
    for (const source of sources) {
      db.prepare('INSERT OR IGNORE INTO book_sources (id,name,root_path,path_key) VALUES (?, ?, ?, ?)')
        .run(source.id, source.name, source.root_path, pathKey(source.root_path!))
    }
    for (const h of holdings) {
      if (!h.path) continue
      const source = sources.find(s => s.id === h.library_id && pathWithin(h.path!, s.root_path!))
      const sourceRow = source ? db.prepare('SELECT id FROM book_sources WHERE path_key = ?')
        .get(pathKey(source.root_path!)) as { id: string } : null
      db.prepare(`INSERT INTO book_files VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(edition_id,path_key) DO UPDATE SET
        source_id=COALESCE(excluded.source_id,book_files.source_id),
        missing=MIN(book_files.missing,excluded.missing),
        file_size=COALESCE(excluded.file_size,book_files.file_size),
        file_mtime=COALESCE(excluded.file_mtime,book_files.file_mtime)`)
        .run(h.edition_id, pathKey(h.path), h.path, sourceRow?.id ?? null, h.missing, h.file_size, h.file_mtime)
    }
    const wrappers = new Map<string, string>()
    for (const library of libraries) {
      if (libraries.length === 1 && library.mode === 'curated') continue
      const id = `legacy-library-${library.id}`
      db.prepare('INSERT INTO containers (id,library_id,parent_id,name,sort) VALUES (?, ?, NULL, ?, 0)')
        .run(id, PERSONAL_LIBRARY_ID, library.name)
      wrappers.set(library.id, id)
      db.prepare('UPDATE containers SET parent_id = ? WHERE library_id = ? AND parent_id IS NULL AND id <> ?')
        .run(id, library.id, id)
    }
    db.prepare('UPDATE containers SET library_id = ?').run(PERSONAL_LIBRARY_ID)
    db.prepare('DELETE FROM holdings').run()
    for (const h of holdings) {
      db.prepare(`INSERT OR IGNORE INTO holdings
        (library_id,edition_id,container_id,origin,path,parent_path,missing,sort,added_at)
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`).run(PERSONAL_LIBRARY_ID, h.edition_id,
          h.origin, h.path, h.parent_path, h.missing, h.sort, h.added_at)
      const target = h.container_id ?? wrappers.get(h.library_id)
      if (target) db.prepare('INSERT OR IGNORE INTO book_memberships VALUES (?, ?, ?, ?)')
        .run(target, PERSONAL_LIBRARY_ID, h.edition_id, h.sort)
    }
    db.prepare('DELETE FROM libraries WHERE id <> ?').run(PERSONAL_LIBRARY_ID)
    db.prepare("UPDATE libraries SET name = '書庫', mode = 'curated', root_path = NULL WHERE id = ?")
      .run(PERSONAL_LIBRARY_ID)
    db.prepare(`UPDATE holdings SET missing = NOT EXISTS (
      SELECT 1 FROM book_files f WHERE f.edition_id = holdings.edition_id AND f.missing = 0)`).run()
    db.prepare("INSERT OR REPLACE INTO settings VALUES ('currentLibraryId', ?)")
      .run(JSON.stringify(PERSONAL_LIBRARY_ID))
    db.prepare("INSERT INTO meta VALUES ('single_library_v1', 'done')").run()
  })()
}
