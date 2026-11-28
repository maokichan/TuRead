/**
 * 插件 manifest 契约与校验（纯函数，零依赖）—— 契约 = `client/plugins/plugins.md`。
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
  /** 契约主版本（v2 断代：宿主只装 contract === 2 的插件，v1 拒载——决策笔记 2026-11-12-plugin-system-v2） */
  contract: number
  /** 能力清单（闭集；安装时明示授权、运行时 broker 强制——未授予的 API 面不存在） */
  capabilities: string[]
  /** 入口 ESM 相对路径（必须在插件目录内；禁止绝对路径与 `..`） */
  entry: string
  /** 插件自有样式表相对路径（可选；沙箱帧内插件文档自带 CSS 自由——宿主只注入 token 与公共层） */
  styles?: string
  description?: string
}

/** 契约主版本（宿主支持 N = 只装 contract === N；升级契约 = 断代，随批迁移官方插件） */
export const PLUGIN_CONTRACT_VERSION = 2

/**
 * v2 能力命名空间（**闭集**；开放新能力 = 此处声明 + broker 路由 + 单测，不再是契约重签）。
 * 写侧（notes.write / docs.write 等）留位不开放——写用户资产是产品决定，首用例出现时随批裁决。
 */
export const PLUGIN_CAPABILITIES = [
  'net', // https 代理 fetch / stream（含二进制响应分支；主进程校验与上限）
  'storage', // 私有键值（settings 表 plugin:<id>；broker 强制归属）
  'secrets', // safeStorage 保险库（broker 强制归属——v1「调用方自报归属」漏洞的修补点）
  'reader', // 阅读上下文：snapshot / getSelection / onSelectionChanged / jumpToQuote
  'notes.read', // 本书笔记只读（当前加载书籍；用户 2026-11-12 裁定的授权范围）
  'docs.read' // vault 文档只读（list / read；写须显式授权，暂不开放）
] as const

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number]

/** 能力判据：清单里是否授予了某能力（纯函数，设置页与 broker 共用） */
export function hasCapability(manifest: Pick<PluginManifest, 'capabilities'>, cap: PluginCapability): boolean {
  return Array.isArray(manifest.capabilities) && manifest.capabilities.includes(cap)
}

/**
 * 调用面 → 必需能力的映射（broker 路由的安全判据，纯函数可单测）。
 * 返回 null = 该调用面不需要能力（log）。未知 ns 返回 undefined = 拒绝。
 */
export function capabilityForNamespace(ns: string): PluginCapability | null | undefined {
  switch (ns) {
    case 'net':
      return 'net'
    case 'storage':
      return 'storage'
    case 'secrets':
      return 'secrets'
    case 'reader':
      return 'reader'
    case 'notes':
      return 'notes.read'
    case 'docs':
      return 'docs.read'
    case 'log':
      return null
    default:
      return undefined
  }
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

/**
 * 本书笔记视图（`notes.read` 能力 `api.notes.list()` 的返回项）——领域 Note 的**只读投影**：
 * 只暴露插件有理由看到的字段；锚点只给 excerpt（划线原文快照）与章号，不给引擎载荷
 * （fragment 是引擎私钥，插件不需要也不该拿）。
 */
export interface PluginNoteView {
  id: string
  kind: 'highlight' | 'bookmark' | 'ink'
  /** 语义色名（缺省 = 无色）；插件不得假设具体色值 */
  color?: string
  /** 批注正文（原生 Markdown；空串 = 纯划线） */
  body: string
  /** 划线原文（锚点 quote.exact 的投影；bookmark/ink = 空串） */
  excerpt: string
  /** 所在渲染节号（章；PDF = 页码） */
  chapterIndex: number
  createdAt: number
  updatedAt: number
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

/** 校验 manifest。判据：字段齐、id 合法、contract = 2、capabilities 在闭集内、
 * entry/styles 是目录内的相对路径（禁绝对路径与 `..`）。v1 插件（无 contract）在此拒绝——断代口。 */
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
  if (o['contract'] !== PLUGIN_CONTRACT_VERSION) {
    return {
      ok: false,
      error: `contract 缺失或不是 ${PLUGIN_CONTRACT_VERSION}（v1 插件已断代拒载——请到发布页更新插件）`
    }
  }
  if (!Array.isArray(o['capabilities'])) return { ok: false, error: 'capabilities 缺失（须为能力名数组）' }
  const caps: string[] = []
  for (const c of o['capabilities']) {
    if (typeof c !== 'string' || !(PLUGIN_CAPABILITIES as readonly string[]).includes(c)) {
      return { ok: false, error: `capabilities 含未知能力：${String(c).slice(0, 40)}` }
    }
    caps.push(c)
  }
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
  let styles: string | undefined
  if (o['styles'] !== undefined) {
    if (!str(o['styles'])) return { ok: false, error: 'styles 须为非空相对路径' }
    styles = (o['styles'] as string).replaceAll('\\', '/')
    if (styles.startsWith('/') || /^[A-Za-z]:/.test(styles)) {
      return { ok: false, error: 'styles 必须是相对路径' }
    }
    if (styles.split('/').includes('..')) {
      return { ok: false, error: 'styles 不得包含 ..（越界）' }
    }
    if (!styles.endsWith('.css')) {
      return { ok: false, error: 'styles 必须是 .css' }
    }
  }
  const description = o['description']
  const manifest: PluginManifest = {
    id: o['id'],
    name: (o['name'] as string).slice(0, 64),
    version: (o['version'] as string).slice(0, 32),
    contract: PLUGIN_CONTRACT_VERSION,
    capabilities: caps,
    entry,
    ...(styles ? { styles } : {}),
    ...(str(description) ? { description: description.slice(0, 200) } : {})
  }
  return { ok: true, manifest }
}

/**
 * 插件版本比较（semver 形态字符串的宽松数值序）：逐段数值比、段数不足按 0 补、非数字段按 0
 * （manifest 校验只查非空不查 semver 合法，这里必须容错）。返回 -1/0/1 = a 先于/等于/后于 b。
 * 安装管道的防降级判据（plugins.md §4）——安全判据收纯函数，不散落在 handler 里。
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
