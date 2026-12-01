/* @test-asset
{
  "id": "client.unit.plugin-manifest",
  "kind": "regression",
  "target": [
    "client/src/shared/plugin.ts"
  ],
  "proves": "插件清单字段、版本及路径校验",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * 插件 manifest 校验的单测（纯函数；契约 = client/plugins/plugins.md v2）。
 * 判据：字段齐、id 合法、contract = 2（断代口）、capabilities 在闭集内、entry/styles 是
 * 目录内相对路径；坏 manifest 一律拒绝（主进程据此跳过并进日志，不静默）。
 */
import { describe, expect, it } from 'vitest'
import {
  comparePluginVersions,
  capabilityForNamespace,
  hasCapability,
  PLUGIN_CONTRACT_VERSION,
  validatePluginManifest
} from '@shared/plugin'

const GOOD = {
  id: 'clock',
  name: '時鐘',
  version: '0.2.0',
  contract: PLUGIN_CONTRACT_VERSION,
  capabilities: [],
  entry: 'main.mjs',
  description: '阅读器右欄的纯文字时钟。'
}

describe('validatePluginManifest（v2）', () => {
  it('合法 manifest 通过并回填规范化形状', () => {
    const res = validatePluginManifest(GOOD)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.manifest.id).toBe('clock')
      expect(res.manifest.entry).toBe('main.mjs')
      expect(res.manifest.contract).toBe(PLUGIN_CONTRACT_VERSION)
      expect(res.manifest.capabilities).toEqual([])
    }
  })

  it('v1 manifest（无 contract）拒绝——断代口，错误信息可行动', () => {
    const v1 = { id: 'clock', name: '時鐘', version: '0.1.0', entry: 'main.mjs' }
    const res = validatePluginManifest(v1)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('断代')
    expect(validatePluginManifest({ ...GOOD, contract: 1 }).ok).toBe(false)
    expect(validatePluginManifest({ ...GOOD, contract: 3 }).ok).toBe(false)
    expect(validatePluginManifest({ ...GOOD, contract: '2' }).ok).toBe(false)
  })

  it('capabilities 闭集：未知能力拒绝；已知能力通过', () => {
    expect(validatePluginManifest({ ...GOOD, capabilities: ['net', 'reader'] }).ok).toBe(true)
    const res = validatePluginManifest({ ...GOOD, capabilities: ['fs'] })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('未知能力')
    expect(validatePluginManifest({ ...GOOD, capabilities: 'net' }).ok).toBe(false)
  })

  it('styles 可选；坏 styles（绝对 / .. / 非 css）拒绝', () => {
    expect(validatePluginManifest({ ...GOOD, styles: 'styles.css' }).ok).toBe(true)
    expect(validatePluginManifest({ ...GOOD, styles: 'sub/x.css' }).ok).toBe(true)
    for (const styles of ['/x.css', 'C:\\x.css', '../x.css', 'styles.js', '']) {
      expect(validatePluginManifest({ ...GOOD, styles }).ok).toBe(false)
    }
  })

  it('非对象 / 数组 / null 拒绝', () => {
    expect(validatePluginManifest(null).ok).toBe(false)
    expect(validatePluginManifest(42).ok).toBe(false)
    expect(validatePluginManifest('x').ok).toBe(false)
    expect(validatePluginManifest([]).ok).toBe(false)
  })

  it('缺字段拒绝', () => {
    const { id: _i, ...noId } = GOOD
    const { name: _n, ...noName } = GOOD
    const { version: _v, ...noVersion } = GOOD
    const { entry: _e, ...noEntry } = GOOD
    const { capabilities: _c, ...noCaps } = GOOD
    expect(validatePluginManifest(noId).ok).toBe(false)
    expect(validatePluginManifest(noName).ok).toBe(false)
    expect(validatePluginManifest(noVersion).ok).toBe(false)
    expect(validatePluginManifest(noEntry).ok).toBe(false)
    expect(validatePluginManifest(noCaps).ok).toBe(false)
  })

  it('坏 id 拒绝（大写 / 空格 / 下划线 / 空串）', () => {
    for (const id of ['Clock', 'has space', 'has_underscore', '', ' Clock']) {
      expect(validatePluginManifest({ ...GOOD, id }).ok).toBe(false)
    }
  })

  it('越界 entry 拒绝（绝对路径 / .. / 非 mjs）', () => {
    for (const entry of ['/etc/passwd.mjs', 'C:\\evil\\main.mjs', '../outside.mjs', 'a/../../b.mjs', 'main.js']) {
      expect(validatePluginManifest({ ...GOOD, entry }).ok).toBe(false)
    }
  })

  it('entry 反斜杠归一为正斜杠', () => {
    const res = validatePluginManifest({ ...GOOD, entry: 'sub\\main.mjs' })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.manifest.entry).toBe('sub/main.mjs')
  })

  it('额外字段被忽略、description 缺省合法', () => {
    const { description: _d, ...noDesc } = GOOD
    const res = validatePluginManifest({ ...noDesc, extra: 'ignored' })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.manifest.description).toBeUndefined()
  })

  it('comparePluginVersions：宽松数值序（安装管道的防降级判据）', () => {
    expect(comparePluginVersions('1.0.0', '1.0.0')).toBe(0)
    expect(comparePluginVersions('1.0.0', '1.0.1')).toBe(-1)
    expect(comparePluginVersions('0.2.0', '0.1.9')).toBe(1)
    // 段数不足按 0 补；非数字段按 0（manifest 校验不查 semver 合法，这里必须容错）
    expect(comparePluginVersions('1.0', '1.0.0')).toBe(0)
    expect(comparePluginVersions('2.0', '1.9.9')).toBe(1)
    expect(comparePluginVersions('1.a.0', '1.0.0')).toBe(0)
  })
})

describe('能力判据（broker 的安全判据，纯函数可单测）', () => {
  it('hasCapability：清单含即授予', () => {
    const m = { capabilities: ['net', 'notes.read'] }
    expect(hasCapability(m, 'net')).toBe(true)
    expect(hasCapability(m, 'notes.read')).toBe(true)
    expect(hasCapability(m, 'reader')).toBe(false)
    expect(hasCapability({ capabilities: undefined as unknown as string[] }, 'net')).toBe(false)
  })

  it('capabilityForNamespace：调用面 → 必需能力；log 免能力；未知面拒绝', () => {
    expect(capabilityForNamespace('net')).toBe('net')
    expect(capabilityForNamespace('storage')).toBe('storage')
    expect(capabilityForNamespace('secrets')).toBe('secrets')
    expect(capabilityForNamespace('reader')).toBe('reader')
    expect(capabilityForNamespace('notes')).toBe('notes.read')
    expect(capabilityForNamespace('docs')).toBe('docs.read')
    expect(capabilityForNamespace('log')).toBe(null)
    expect(capabilityForNamespace('fs')).toBeUndefined()
    expect(capabilityForNamespace('')).toBeUndefined()
  })
})
