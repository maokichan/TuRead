/**
 * 插件 manifest 契约与校验（纯函数，零依赖）—— 契约 = `client/plugins/PLUGINS.md`。
 * 主进程（扫描/安装运行时插件）与渲染层（展示）共用同一份判据；坏 manifest 一律拒绝并进日志，
 * **不静默**（缺失要可见）。
 */

export interface PluginManifest {
  /** /^[a-z0-9][a-z0-9-]*$/；= 文件夹名；运行时目录与设置键的命名空间 */
  id: string
  /** 展示名 */
  name: string
  /** semver 形态字符串（安装管道按 comparePluginVersions 做防降级比较） */
  version: string
  /** 入口 ESM 相对路径（必须在插件目录内；禁止绝对路径与 `..`） */
  entry: string
  description?: string
}

/**
 * 插件联网代理的 URL 判据（契约 v1.1）：**只许 https**。主进程在代理前调用；
 * 纯函数便于单测——这条是安全判据，不能散落在 handler 里。
 */
export function assertFetchableUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) {
    throw new Error('插件网络请求的 URL 非法')
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`插件网络请求的 URL 非法：${raw.slice(0, 64)}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`插件网络请求只允许 https（收到 ${parsed.protocol}）`)
  }
  return parsed.toString()
}

/** 插件保险库的键名判据（插件 id 已在 manifest 校验过；这里是密钥的二级名） */
export function assertSecretName(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(raw)) {
    throw new Error('密钥名非法（要求 /^[A-Za-z0-9-]{1,64}$/）')
  }
  return raw
}

export type PluginManifestResult =
  | { ok: true; manifest: PluginManifest }
  | { ok: false; error: string }

/** 阅读上下文快照：`ctx.reader.snapshot()` 返回"此刻在读什么"（请求发出前拉取，保证新鲜） */
export interface PluginReaderSnapshot {
  editionId: string
  title: string
  format: string
  chapterCount: number
  /** 目录（label 可能是印刷页码等非真实位置；真实位置 = chapterDocIndex——契约要求把这点告知模型） */
  toc: Array<{ label: string; chapterDocIndex: number }>
  location: { chapterDocIndex: number; chapterTitle?: string; visibleText: string }
}

/** 当前选区快照：`ctx.reader.getSelection()` 返回"用户此刻划选了什么"（无非塌陷选区 = null） */
export interface PluginSelectionSnapshot {
  /** 选区原文（quote.exact） */
  exact: string
  /** 选区所在渲染节号（章；PDF = 页码） */
  chapterIndex: number
}

/** 阅读上下文句柄（宿主实现；插件经 mount 的 ctx.reader 拿到） */
export interface PluginReaderContext {
  snapshot(): PluginReaderSnapshot
  /**
   * 当前正文选区（拉取式，同 snapshot 口径——调用瞬间解算）。
   * 无非塌陷选区返回 null；换章/文档销毁瞬间引擎解算可能抛，宿主按"无选区"兜底不外抛。
   */
  getSelection(): Promise<PluginSelectionSnapshot | null>
  /**
   * 订阅选区变化（推式，与 getSelection 的拉取式互补）：选区手势（mouseup/keyup）即发——
   * 非塌陷选区发快照、塌陷发 null。返回退订函数（调用方须挂 `ctx.signal` 自清）；
   * 宿主已兜底插件回调的异常（回调抛错不影响宿主）。
   */
  onSelectionChanged(cb: (selection: PluginSelectionSnapshot | null) => void): () => void
  /** 溯源：按引文重锚并跳回（弱锚点，落点章级尽力——同笔记面板路径） */
  jumpToQuote(exact: string, chapterIndex?: number): Promise<void>
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/

function str(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0
}

/** 校验 manifest。判据：字段齐、id 合法、entry 是目录内的相对 .mjs 路径（禁绝对路径与 `..`）。 */
export function validatePluginManifest(raw: unknown): PluginManifestResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'manifest 必须是 JSON 对象' }
  }
  const o = raw as Record<string, unknown>
  if (!str(o['id']) || typeof o['id'] !== 'string' || !ID_RE.test(o['id'])) {
    return { ok: false, error: 'id 缺失或非法（要求 /^[a-z0-9][a-z0-9-]*$/）' }
  }
  if (!str(o['name'])) return { ok: false, error: 'name 缺失' }
  if (!str(o['version'])) return { ok: false, error: 'version 缺失' }
  if (!str(o['entry'])) return { ok: false, error: 'entry 缺失' }
  const entry = (o['entry'] as string).replaceAll('\\', '/')
  if (entry.startsWith('/') || /^[A-Za-z]:/.test(entry)) {
    return { ok: false, error: 'entry 必须是相对路径' }
  }
  if (entry.split('/').includes('..')) {
    return { ok: false, error: 'entry 不得包含 ..（越界）' }
  }
  if (!entry.endsWith('.mjs')) {
    return { ok: false, error: 'entry 必须是 .mjs（ESM 入口）' }
  }
  const description = o['description']
  const manifest: PluginManifest = {
    id: o['id'],
    name: (o['name'] as string).slice(0, 64),
    version: (o['version'] as string).slice(0, 32),
    entry,
    ...(str(description) ? { description: description.slice(0, 200) } : {})
  }
  return { ok: true, manifest }
}

/**
 * 插件版本比较（semver 形态字符串的宽松数值序）：逐段数值比、段数不足按 0 补、非数字段按 0
 * （manifest 校验只查非空不查 semver 合法，这里必须容错）。返回 -1/0/1 = a 先于/等于/后于 b。
 * 安装管道的防降级判据（PLUGINS.md §4）——安全判据收纯函数，不散落在 handler 里。
 */
export function comparePluginVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split('.').map((s) => Number.parseInt(s, 10) || 0)
  const pb = b.split('.').map((s) => Number.parseInt(s, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x < y) return -1
    if (x > y) return 1
  }
  return 0
}
