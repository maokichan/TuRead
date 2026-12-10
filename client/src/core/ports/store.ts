/**
 * ILibraryStore —— 本地持久化（端口）。
 * 行为契约 = client/docs/contracts/ports.md（形状权威 = 本文件，接口 1:1）。
 * 实现 = 主进程 `SqliteStore`；**全应用一个全局 `.db`**。
 *
 * 三层模型（DATA_MODEL §4.2/§6）：**内容（edition）／收录（holding）／书库（library）**——
 * 书库（library）也是库内实体，管理方法在本端口（不在 `LibraryManager`）。
 */
import type {
  BookContainer,
  BookFingerprint,
  BookFormat,
  BookLocation,
  EditionRecord,
  Holding,
  LibraryEntry,
  LibraryItem,
  Note,
  NoteColor,
  ReadingSession,
  ReadingState,
  WorkIdentity,
  ReadDayMinutes,
  TopReadEdition
} from '@core/domain/types'

export interface LibraryListResult {
  libraries: LibraryEntry[]
  currentId: string
}

/**
 * 笔记的可更新字段。白名单式：`id`/`editionId`/`kind`/`createdAt` **不可改**
 * （身份与种类是既成事实；改身份等于换一条记录）。`anchor` 可改 = 重锚（`remeasure` 的落点）。
 */
export type NotePatch = Partial<Pick<Note, 'anchor' | 'color' | 'markStyle' | 'body' | 'ink'>>


export interface LibraryLevelQuery {
  scope?: 'all' | 'unfiled' | 'missing'
  sourceId?: string
  libraryId: string

  containerId?: string | null

  folder?: string

  includeMissing?: boolean
}

/**
 * 笔记管理的查询口径（形态 = features/notes.md，视觉 = style/components-notes.md）。
 * 读模型性质的类型，故与 `LibraryLevelQuery` 同处端口层（不塞进领域层 —— 里面的
 * `editionTitle` 是**展示投影**，不是领域概念）。
 */
export interface NoteQuery {
  /** 库作用域：缺省 / null = **全部库**；给值 = 该库**收录**范围内的 edition（UI 默认传当前库）。
   *  实现 = `holdings` 的 EXISTS 子查询（笔记挂 edition、**不挂库** —— 所以这是**查询口径**）。 */
  libraryId?: string | null
  editionId?: string | null
  color?: NoteColor | null
  /**
   * 有无批注正文（`body` 非空）：`true` = 只看批注 / `false` = 只看划线 / 缺省 = 不限。
   * ⚠ **这是「划线 / 批注」的判据，不是 `kind`** —— 二者在实现里可互相矛盾
   * （`highlight` 可能带 body、`note` 可能 body 为空），详见 `domain/types.ts` 的 `NoteFilter` 注释。
   */
  hasBody?: boolean | null
  /**
   * 关键词：对 `excerpt`（摘录）+ `body`（批注）做**子串**匹配。
   * v1 = `LIKE '%q%'`（2000 条中文笔记实测 0.32 ms）；**将来换 FTS5 时签名与语义都不变**
   * （换装条件与两个静默坑见 `data-model.md` §5 问题 6）。
   */
  text?: string | null
  /** 排序：`updated`（默认，最近改动在前）/ `created` / `edition`（书内阅读序） */
  orderBy?: 'updated' | 'created' | 'edition'
  /** 分页（近千条列表的窗口化取数）；缺省 = 全量 */
  limit?: number
  offset?: number
}

/** 跨书列表项 = 笔记本体 + **展示投影**（列表要显示书名，而笔记自己不存书名）。
 *  ⚠ 不含章标题：v1 只显示「書名 · 節 N」（章标题冗余存列**已定不做**，见 `data-model.md` §5 问题 6）。 */
export interface NoteListItem {
  note: Note
  editionTitle: string
  editionFormat: BookFormat
  /** 该 edition 被哪些库收录（全局视角下标注来源；按库 sort 排序） */
  libraryNames: string[]
}

export interface ILibraryStore {
  setSourceUnavailable(id: string, unavailable: boolean): Promise<void>
  listSources(): Promise<import('@core/domain/types').BookSource[]>
  saveSource(input: { id?: string; name: string; rootPath: string }): Promise<import('@core/domain/types').BookSource>
  removeSource(id: string): Promise<void>
  listBookFiles(editionId?: string): Promise<import('@core/domain/types').BookFile[]>
  saveBookFile(file: import('@core/domain/types').BookFile): Promise<void>
  setBookFileMissing(path: string, missing: boolean): Promise<void>
  removeContainerBook(containerId: string, editionId: string): Promise<void>
  isBookExcluded(editionId: string): Promise<boolean>
  // ————— 内容身份（edition；**全局唯一键 = 指纹**，跨库共享的根）—————

  /**
   * 按指纹 upsert：已存在则返回既有行（`filePath` 变化时更新），否则新建。
   * **导入去重的唯一入口**。
   */
  upsertEdition(record: EditionRecord): Promise<EditionRecord>
  getEdition(id: string): Promise<EditionRecord | null>
  /** 全局按指纹查 —— "这本书别处也有吗"的判定入口 */
  findEditionByFingerprint(fp: BookFingerprint): Promise<EditionRecord | null>
  updateEdition(id: string, patch: Partial<EditionRecord>): Promise<void>
  /**
   * **彻底删除内容**（连带 `notes` / `reading_state` / `reading_sessions`）。
   * ⚠ 只在**显式维护动作**「清理未收录内容」时调用；"移除书"走 `removeHolding`，**不是**这个。
   */
  removeEdition(id: string): Promise<void>

  // ————— 收录（holding）："哪个书库里有这本书" —————
  /** 新增/更新一条收录（同一 `(libraryId, editionId)` 至多一行） */
  addHolding(holding: Holding): Promise<void>
  /**
   * 取消收录。⚠ **不得级联删除 edition / notes / reading_state**（contracts/domain-types.md 不变量）——
   * 笔记与阅读时长是用户资产，"移除"只是让它在这个书库里不可见。
   */
  removeHolding(libraryId: string, editionId: string): Promise<void>

  listItemsAtLevel(query: LibraryLevelQuery): Promise<LibraryItem[]>
  /**
   * **全库检索**（读模型）：跨書箱/文件夹层级，按 **标题 / 来源路径** 子串匹配
   * 某库收录的书（大小写不敏感；不含 `missing`；LIKE 通配符已转义）。
   * 检索是书库的"另一只眼睛"——不看当前层，看整库；SQL 侧完成，不走 N+1。
   */
  searchHoldings(libraryId: string, text: string): Promise<LibraryItem[]>

  addContainerBook(editionId: string, libraryId: string, containerId: string | null): Promise<void>
  /** 取某 edition 在某库的收录；`null` = 该库没有收录它 */
  getHolding(libraryId: string, editionId: string): Promise<Holding | null>
  /**
   * 某库的**全部**收录（跨层级，含 `missing`）—— **扫描对账**要用它算差集
   * （"旧收录里有哪些路径已经不在磁盘上了"）。`listItemsAtLevel` 只给一层，不够用。
   */
  listHoldings(libraryId: string): Promise<Holding[]>

  listHoldingsOfEdition(editionId: string): Promise<Holding[]>

  setHoldingMissing(libraryId: string, editionId: string, missing: boolean): Promise<void>
  /**
   * 写收录的源文件 stat 快照（size+mtime；`ScanService` 在成功读入/确认未变化后调用）——
   * 下次对账用它跳过未变化文件的整文件重读。**只动这两列**，不碰收录的其他字段
   * （path/missing 的更新走 `addHolding`/`setHoldingMissing`，各走各的口子）。
   */
  setHoldingScanStat(
    libraryId: string,
    editionId: string,
    stat: { size: number; mtimeMs: number }
  ): Promise<void>
  /** 全部被收录的 edition（去重）——"全部书"顶层视角的读模型 */
  listAllHeldEditions(): Promise<EditionRecord[]>

  // ————— 书库（组织模式；**不是物理分区**）—————
  /** 库列表 + 当前库 id */
  listLibraries(): Promise<LibraryListResult>
  /** 兼容旧调用；单书库模式拒绝新建。 */
  createLibrary(input: {
    name?: string
    mode: 'mapped' | 'curated'
    rootPath?: string
  }): Promise<LibraryEntry>
  /** 切换当前库；main 随后广播 `store:library-changed` */
  switchLibrary(id: string): Promise<void>

  renameLibrary(id: string, name: string): Promise<LibraryEntry>

  removeLibrary(id: string): Promise<void>
  getLibrary(id: string): Promise<LibraryEntry | null>

  // ————— 书箱（树在库内）—————

  listContainers(libraryId: string, parentId?: string | null): Promise<BookContainer[]>
  createContainer(params: {
    libraryId: string
    parentId: string | null
    name: string
  }): Promise<BookContainer>
  renameContainer(id: string, name: string): Promise<void>
  /** 移除书箱（**有子书箱时拒绝** —— 先清空子级，防误删整棵子树） */
  removeContainer(id: string): Promise<void>
  /** 移动书箱（`parentId=null` = 移回库根层）；目标是自己或自己的后代时拒绝（防成环） */
  moveContainer(id: string, parentId: string | null): Promise<void>

  // ————— 阅读状态 / 阅读时间（③ 的落点）—————
  getReadingState(editionId: string): Promise<ReadingState | null>
  /**
   * 记录阅读位置与最后阅读时间。⚠ **只动 `lastReadAt` / `lastLocation`，绝不动 `totalReadMs`** ——
   * 时长的唯一写入口是 `appendReadingSession`（事务内累加）。若这里允许整行覆盖，
   * 与累加路径并发交错时会静默丢会话时长（读-改-写竞态）。
   */
  updateReadingLocation(editionId: string, location: BookLocation, lastReadAt: number): Promise<void>
  appendReadingSession(session: Omit<ReadingSession, 'id'>): Promise<void>
  /**
   * 按 work 汇总阅读时长（**逐 edition 记录、按 work 汇总是查询口径**，DATA_MODEL §6.1）——
   * "我在这本书上花了多少时间"。无 work 时退化为单 edition。
   */
  totalReadMsByWork(work: WorkIdentity): Promise<number>
  /**
   * 逐日阅读分钟数（贡献图数据源）：最近 `days` 天内**有会话的日子**（稀疏，空日由
   * 渲染层补齐），按**本地时区**归日。数据源 = `reading_sessions`（逐日分布只有接入记录器后
   * 才存在；迁移旧账只住在 `reading_state` 投影，画不进格子）。
   */
  readMinutesByDay(days: number): Promise<ReadDayMinutes[]>
  /**
   * 阅读时长 Top N（Top 榜数据源）：按 `reading_state.total_read_ms` 投影倒序，
   * **含迁移旧账**（接入记录器前也有数据）；书名随行（JOIN），渲染层不补 N+1。
   */
  topReadEditions(limit: number): Promise<TopReadEdition[]>
  /** 最近阅读的 edition（无阅读记录 → 回退最近入库）—— "进入阅读器恢复上次内容" */
  getLastReadEdition(): Promise<EditionRecord | null>

  // ————— 封面（**edition 级**：封面由内容决定）—————
  /** 封面缩略图落盘；返回写入的相对文件名（存入 `EditionRecord.coverPath`）。字节不进库 */
  setCover(editionId: string, bytes: ArrayBuffer, ext: string): Promise<string>
  /** 读封面缩略图字节；无封面 → null */
  getCover(editionId: string): Promise<ArrayBuffer | null>

  // ————— 设置（**一律全局**，D9/F7：没有库级设置）—————
  getSetting<T>(key: string, fallback: T): Promise<T>
  setSetting(key: string, value: unknown): Promise<void>
  /** 局部更新一个设置对象（主进程内**原子合并**，避免两个 Feature "读-改-写"互相覆盖） */
  patchSetting(key: string, patch: Record<string, unknown>): Promise<void>
  /**
   * 按前缀删键（插件 v2 随批补齐）：卸载清理 `plugin-secret:<id>:*` 密文键的唯一原语——
   * v1 无此原语时密文清不掉（写 null 只清值、键壳残留）。调用方保证前缀自含边界
   * （如 `plugin-secret:<id>:`——id 不含 `:`，前缀不会误伤其他插件）。
   */
  deleteSettingsByPrefix(prefix: string): Promise<void>

  // ————— 笔记 / 划线（**挂 edition**：跨库共享、不随条目消失）—————
  /**
   * 按内容取笔记。`chapterIndex` 给值 = 只取该渲染节（高亮回显用）；缺省 = 全书（笔记面板用）。
   * 排序 = 阅读顺序（章 → 章内进度正序），依据走锚点 Norm 层（弱锚点笔记不会掉队）。
   */
  listNotes(editionId: string, chapterIndex?: number): Promise<Note[]>
  /**
   * 新增一条笔记。**整条 Note 由调用方给全**（含 `id`/`createdAt`/`updatedAt`）——
   * `id` 是同步主键，须由用例层一次生成、跨端稳定；存储层不代生成。
   */
  addNote(note: Note): Promise<void>
  /** 局部更新（批注正文/颜色/墨迹/重锚）。`updatedAt` 由本方法统一写入 */
  updateNote(id: string, patch: NotePatch): Promise<void>
  /** 删除一条笔记（按 edition 删除内容时由外键级联，不必逐条调本方法） */
  removeNote(id: string): Promise<void>

  // ————— 笔记读模型（**跨书管理**；笔记管理工具的数据口）—————
  /**
   * 跨书列笔记：库作用域 / 按书 / 按色 / 有无批注 / 关键词子串。
   * 排序默认 `updated` 倒序；`limit`/`offset` 供近千条列表分页取数。
   */
  listAllNotes(query?: NoteQuery): Promise<NoteListItem[]>
  /** 与 `listAllNotes` **同口径**的计数（筛选器要显示"多少条"，不必取回全量再数） */
  countAllNotes(query?: NoteQuery): Promise<number>
}
