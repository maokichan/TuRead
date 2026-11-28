/**
 * IBookPicker —— 文件/目录选择与目录扫描（端口）。
 * 依据：client/docs/FEATURES.md §10（书库重做：导入菜单「文件…/文件夹…」）。
 *
 * 为什么立这个端口：书库导入此前直接调用 `window.turead` 桥（IPC 通道名渗进 UI 层），
 * 而"导入文件夹"还需要目录扫描能力 —— 两件事都属于**文件系统能力**，应收敛为端口，
 * UI 只依赖 `ServiceContainer`（六边形纪律）。
 *
 * 平台约束（Electron，2026-09-08 核实）：**同一对话框不能既选文件又选目录**
 * （Windows 下 `openFile` + `openDirectory` 只会给出目录，见 electron#26885）→ 因此是两个方法。
 */
/**
 * 单个发现的电子书文件：路径 + stat 快照。
 * stat 是**对账的"未变化跳过"判据**（size+mtime 未变 → 不重读整文件），不是内容身份——
 * 身份仍以指纹为准；stat 只回答"要不要花一次整文件读取去重新确认"。
 */
export interface EbookFileInfo {
  path: string
  size: number
  /** 上次修改时间（毫秒）。文件系统时间粒度有限，只用于跳过决策，不做身份判据 */
  mtimeMs: number
}

/**
 * 目录扫描结果（完整版本）：路径数组**不能表达遍历完整性**（数量/深度截断、子目录读取失败、
 * 根不可读都可能静默丢范围）——对账方（ScanService）必须显式知道本次覆盖了哪些范围，
 * 否则会把"没扫到"误判成"已删除"（把全部收录标 missing）。见 services-container.md IScanService。
 */
export interface EbookListing {
  /** 按扩展名过滤、排序稳定的电子书（路径 + stat） */
  files: EbookFileInfo[]
  /** 本次**枚举完整**的目录（绝对路径）——只有这些目录范围内的"缺失"判定可信
   * （数量截断发生在文件循环中途的目录不算覆盖，验收 f264bd1b 问题5） */
  coveredDirs: string[]
  /** 上述完整目录所列出的**全部子目录**路径——父目录完整列出而收录父目录不在此列
   * = "确认不存在"（整子目录被移走的缺失判定依据，验收问题6） */
  subdirsSeen: string[]
  /** 根目录本身不可读（离线/权限）→ 本次对账不得改动任何缺失状态 */
  rootError: boolean
  /** 读不动而跳过的子目录数（权限/竞态删除）——这些子树不在 coveredDirs 里 */
  unreadableDirs: number
  /** 命中数量上限截断（更深层未遍历，不在 coveredDirs） */
  truncatedByCount: boolean
  /** 命中深度上限截断（更深层的子树未遍历，不在 coveredDirs） */
  truncatedByDepth: boolean
}

export interface IBookPicker {

  /** 系统对话框选**多个文件**；取消 → 空数组 */
  pickFiles(): Promise<string[]>
  /** 系统对话框选**一个目录**；取消 → null */
  pickDirectory(): Promise<string | null>
  /**
   * 列出目录下的电子书（按扩展名过滤，排序稳定）。
   * 返回**完整版扫描结果**（文件 stat + 覆盖范围 + 完整性标志）——调用方不得把
   * `files` 当全量使用，缺失判定只对 `coveredDirs` 生效（ScanService 对账纪律）。
   * @param recursive false = 只此节点（当前目录）；true = 此节点及其所有子节点（可配置选项）
   */
  listEbooks(dir: string, recursive: boolean): Promise<EbookListing>
  /**
   * 路径存在性探测（映射库浏览：当前子目录被移动/删除后，回到仍有效的祖先或库根）。
   * 只做只读 stat，不跟随到内容。
   */
  pathExists(path: string): Promise<boolean>
  /** 读文件字节（导入用）—— 同属"本地文件能力"，放这里以彻底消除 UI 直用 IPC 桥的例外 */
  readFile(path: string): Promise<ArrayBuffer>
  /**
   * 把字节写进**应用托管的下载目录**，返回可打开的绝对路径（v0.4.8）。
   * 用途：房间副本下载（无书成员）—— 下载的字节必须落盘才能被渲染适配器按路径打开。
   * 信任边界：目录由主进程决定（userData/downloads），调用方只给文件名；
   * 重名自动加序号（不覆盖既有副本）。
   */
  saveBookCopy(bytes: ArrayBuffer, fileName: string): Promise<string>
  /**
   * 列出目录下的**子目录**（不递归，名称 + 绝对路径，稳定排序）。
   * 虚拟映射模式（2026-09-13）：书架照搬真实文件夹树，层级浏览用。
   */
  listSubdirectories(dir: string): Promise<Array<{ name: string; path: string }>>
}
