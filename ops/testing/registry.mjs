import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { posix, resolve } from 'node:path'

export const CONFIG_PATH = 'ops/testing.json'
export const SOURCE_RE = /\.(?:[cm]?[jt]sx?|go|ps1|html)$/i
export const TEXT_INPUT_RE = /\.(?:[cm]?[jt]sx?|go|ps1|html|css|json|ya?ml|toml|md)$/i
const ID_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
const clean = (value) => typeof value === 'string' && value.trim().length > 0
export const validPath = (value) => clean(value) && !value.includes('\\') && !value.startsWith('/') && !/^[A-Za-z]:/.test(value) && posix.normalize(value) === value && !value.split('/').includes('..')

export function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true })
}

export function snapshot(root, staged = false) {
  const listed = git(root, ['ls-files', '--cached', '-z']).split('\0').filter(Boolean)
  if (!staged) listed.push(...git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean))
  const files = new Set([...new Set(listed)].filter((file) => !file.startsWith('trash/') && !file.startsWith('kookit/') && (staged || existsSync(resolve(root, file)))))
  const cache = new Map(), bytes = new Map()
  const readBytes = (file) => {
    if (!files.has(file)) throw new Error(`快照中不存在 ${file}`)
    if (!bytes.has(file)) bytes.set(file, staged ? execFileSync('git', ['-C', root, 'show', `:${file}`], { maxBuffer: 128 * 1024 * 1024, windowsHide: true }) : readFileSync(resolve(root, file)))
    return bytes.get(file)
  }
  const read = (file) => {
    if (!files.has(file)) throw new Error(`快照中不存在 ${file}`)
    if (!cache.has(file)) cache.set(file, readBytes(file).toString('utf8'))
    return cache.get(file)
  }
  return { root, staged, files, read, readBytes, has: (path) => files.has(path) || [...files].some((file) => file.startsWith(`${path}/`)) }
}

export function parseDeclaration(text, path) {
  const markers = [...text.slice(0, 12000).matchAll(/^[ \t]*(?:\/\*|<#)\s*@test-asset\b/gm)]
  if (markers.length === 0) return null
  if (markers.length !== 1) throw new Error(`${path}: @test-asset 只能声明一次`)
  const marker = markers[0]
  const remainder = text.slice(marker.index + marker[0].length)
  const close = remainder.search(/\*\/|#>/)
  if (close < 0) throw new Error(`${path}: 声明注释未闭合`)
  try { return JSON.parse(remainder.slice(0, close).replace(/^\s*\* ?/gm, '').trim()) }
  catch (error) { throw new Error(`${path}: 声明不是有效 JSON: ${error.message}`) }
}

export function fingerprint(view, inputs, exclude = []) {
  const matches = [...view.files].filter((file) => inputs.some((input) => file === input || file.startsWith(`${input}/`)) && !exclude.includes(file)).sort()
  const hash = createHash('sha256')
  for (const file of matches) hash.update(file).update('\0').update(TEXT_INPUT_RE.test(file) ? view.read(file).replace(/\r\n/g, '\n') : view.readBytes ? view.readBytes(file) : Buffer.from(view.read(file))).update('\0')
  return { sha256: hash.digest('hex'), files: matches.length, format: 'normalized-text+binary-v1' }
}

export function isCandidate(file, config) {
  if (!SOURCE_RE.test(file)) return false
  if (config.discovery.exclude.some((prefix) => file === prefix || file.startsWith(`${prefix}/`))) return false
  return /(?:\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?|_test\.go)$/.test(file)
    || config.discovery.programRoots.some((prefix) => file.startsWith(`${prefix}/`))
}

export function relevantToQuick(file) {
  return /^client\/(?:src|scripts)\//.test(file) || /^ops\/(?:scripts\/|comments\/|testing(?:\/|\.json$))/.test(file) || /^client\/(?:package(?:-lock)?\.json|.*config.*)$/.test(file)
}

export function quickMismatch(root) {
  // These are also the source roots recorded by the scheduler. An index report
  // must not describe bytes different from the worktree actually being run.
  const watched = ['client', 'server', 'ops', '.githooks']
  return [git(root, ['diff', '--name-only', '--', ...watched]).trim(), git(root, ['ls-files', '--others', '--exclude-standard', '--', ...watched]).trim()].filter(Boolean).join('\n')
}

export function inspect(view, { reviews = true } = {}) {
  const errors = [], warnings = [], assets = []
  let config
  try { config = JSON.parse(view.read(CONFIG_PATH)) } catch (error) { return { errors: [error.message], warnings, assets, config: null } }
  if (config.version !== 1 || !config.runners || !Array.isArray(config.support) || !Array.isArray(config.nonTests) || !Array.isArray(config.discovery?.programRoots) || !Array.isArray(config.discovery?.exclude)) return { errors: ['ops/testing.json: 配置结构无效'], warnings, assets, config }
  const ids = new Map(), paths = new Map(), helpers = new Map(), excluded = new Map()
  for (const file of view.files) {
    if (!SOURCE_RE.test(file) || file.startsWith('trash/')) continue
    let declaration
    try { declaration = parseDeclaration(view.read(file), file) } catch (error) { errors.push(error.message); continue }
    if (!declaration) continue
    const asset = { ...declaration, path: file }
    assets.push(asset); paths.set(file, asset)
    if (!ID_RE.test(asset.id ?? '')) errors.push(`${file}: id 无效`)
    else if (ids.has(asset.id)) errors.push(`${file}: id 重复 ${asset.id}`)
    else ids.set(asset.id, asset)
    if (!['regression', 'diagnostic', 'fixture', 'governance'].includes(asset.kind)) errors.push(`${file}: kind 无效`)
    for (const field of ['proves', 'excludes', 'review', 'exit', 'runner']) if (!clean(asset[field])) errors.push(`${file}: 缺少 ${field}`)
    if (!['permanent', 'temporary'].includes(asset.lifecycle)) errors.push(`${file}: lifecycle 无效`)
    if (!['commit', 'related', 'manual'].includes(asset.trigger)) errors.push(`${file}: trigger 无效`)
    if (!Array.isArray(asset.target) || asset.target.length === 0) errors.push(`${file}: target 必须是非空路径数组`)
    else for (const target of asset.target) if (!validPath(target) || !view.has(target)) errors.push(`${file}: target 不存在或越界 ${target}`)
    if (!config.runners[asset.runner]) errors.push(`${file}: runner 不存在 ${asset.runner}`)
    if (asset.trigger === 'commit' && ![...(config.quick ?? []), ...(config.hookRunners ?? [])].includes(asset.runner)) errors.push(`${file}: 声明 commit 但 runner 未进入 hookRunners 或 quick`)
    if (asset.lifecycle === 'temporary' && (!clean(asset.task) || config.tasks?.[asset.task]?.status !== 'active')) errors.push(`${file}: 临时资产必须关联配置中 status=active 的任务；任务关闭前转正或归档`)
  }
  for (const [id, runner] of Object.entries(config.runners)) {
    if (!ID_RE.test(id)) errors.push(`runner id 无效 ${id}`)
    if (!validPath(runner.cwd) && runner.cwd !== '.') errors.push(`${id}: cwd 必须是仓库相对目录`)
    else if (runner.cwd !== '.' && !view.has(runner.cwd)) errors.push(`${id}: cwd 不存在 ${runner.cwd}`)
    if (!Array.isArray(runner.command) || !runner.command.length || runner.command.some((arg) => !clean(arg))) { errors.push(`${id}: command 必须是非空字符串数组`); continue }
    if (!['assertion', 'diagnostic'].includes(runner.outcome)) errors.push(`${id}: outcome 无效`)
    if (runner.access !== undefined && !['human-visual', 'blocked'].includes(runner.access)) errors.push(`${id}: access 无效`)
    if (runner.access && (runner.outcome !== 'diagnostic' || [...(config.quick ?? []), ...(config.hookRunners ?? [])].includes(id))) errors.push(`${id}: 受限入口只能是按需诊断，不能进入快速集合或提交调度`)
    if (runner.command.includes('--visual-approval')) errors.push(`${id}: 禁止在固定命令中预填人工视觉许可`)
    if (!['exit', 'vitest', 'go', 'probe', 'probe-json', 'node'].includes(runner.protocol)) errors.push(`${id}: protocol 无效`)
    if (['vitest', 'go', 'node'].includes(runner.protocol) && runner.outcome !== 'assertion') errors.push(`${id}: 用例协议只能声明 assertion，诊断完成另用 exit/probe`)
    if (!Number.isInteger(runner.timeoutMs) || runner.timeoutMs < 100 || runner.timeoutMs > 900000) errors.push(`${id}: timeoutMs 不在有效范围`)
    for (const arg of runner.command) {
      if (arg.startsWith('-') || !/[/\\]|\.(?:mjs|cjs|js|ts|json|html)$/.test(arg) || arg === './...') continue
      if (arg.startsWith('/') || /^[A-Za-z]:/.test(arg) || arg.includes('\\')) { errors.push(`${id}: command 路径必须使用仓库相对路径 ${arg}`); continue }
      const candidate = posix.normalize(posix.join(runner.cwd, arg.replace(/\/\.\.\.$/, '')))
      // Dependencies are not versioned snapshot files. Their availability is an
      // execution prerequisite, while the package manifests remain fingerprinted.
      const dependency = candidate.startsWith(`${runner.cwd === '.' ? '' : `${runner.cwd}/`}node_modules/`)
      if (!validPath(candidate) || (!dependency && !view.has(candidate))) errors.push(`${id}: command 引用不存在或越界 ${arg}`)
    }
    if (runner.knownIssues?.length) warnings.push(`${id}: 已知限制 ${runner.knownIssues.join('；')}`)
  }
  for (const [id, task] of Object.entries(config.tasks ?? {})) if (!ID_RE.test(id) || !['active', 'closed'].includes(task.status) || !clean(task.reason)) errors.push(`临时任务声明无效 ${id}`)
  for (const item of config.support) {
    if (!validPath(item.path) || !view.files.has(item.path)) errors.push(`辅助资产不存在或越界 ${item.path}`)
    if (helpers.has(item.path) || paths.has(item.path)) errors.push(`资产角色重复 ${item.path}`)
    helpers.set(item.path, item)
    if (!clean(item.reason) || !Array.isArray(item.serves) || !item.serves.length) errors.push(`${item.path}: 辅助资产须说明 reason 和 serves`)
    else for (const id of item.serves) if (!ids.has(id)) errors.push(`${item.path}: serves 指向不存在的测试 ${id}`)
  }
  for (const item of config.nonTests) {
    if (!validPath(item.path) || !view.files.has(item.path) || !clean(item.reason)) errors.push(`非测试例外无效 ${item.path}`)
    if (excluded.has(item.path) || helpers.has(item.path) || paths.has(item.path)) errors.push(`资产角色重复 ${item.path}`)
    excluded.set(item.path, item)
  }
  for (const file of view.files) if (isCandidate(file, config) && !paths.has(file) && !helpers.has(file) && !excluded.has(file)) errors.push(`${file}: 测试／诊断范围内文件未声明能力或辅助归属`)
  if (!assets.length) errors.push('未发现任何测试资产，拒绝空扫描通过')
  for (const id of config.quick ?? []) if (!config.runners[id] || config.runners[id].outcome !== 'assertion') errors.push(`quick 必须引用断言 runner: ${id}`)
  for (const id of config.hookRunners ?? []) if (!config.runners[id] || config.runners[id].outcome !== 'assertion') errors.push(`hookRunners 必须引用断言 runner: ${id}`)
  if (reviews) for (const rule of config.reviews ?? []) {
    if (!clean(rule.id) || !ids.has(rule.asset) || !Array.isArray(rule.inputs) || !rule.inputs.length || !validPath(rule.evidence)) { errors.push(`复核规则无效 ${rule.id}`); continue }
    for (const input of rule.inputs) if (!validPath(input) || !view.has(input)) errors.push(`${rule.id}: 复核输入不存在 ${input}`)
    try {
      const evidence = JSON.parse(view.read(rule.evidence))
      const actual = fingerprint(view, rule.inputs, [rule.evidence])
      if (evidence.id !== rule.id || evidence.sha256 !== actual.sha256 || evidence.files !== actual.files || evidence.format !== actual.format || !clean(evidence.note)) errors.push(`${rule.id}: 复核证据未对应当前输入快照；运行 testGuard review ${rule.id} --note <复核说明>，完成语义复核后暂存记录`)
    } catch { errors.push(`${rule.id}: 缺少有效复核记录 ${rule.evidence}`) }
  }
  return { errors, warnings, assets: assets.sort((a, b) => a.id.localeCompare(b.id)), config, support: [...helpers.values()] }
}
