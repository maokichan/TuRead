/* @test-asset
{
  "id": "client.unit.plugin-capabilities",
  "kind": "regression",
  "target": [
    "client/src/shared/plugin.ts",
    "client/src/main/pluginBridge.ts"
  ],
  "proves": "插件权限闭集和能力代理的规则",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * 插件通用能力的安全判据单测：联网代理只许 https、密钥名形状、调用面→能力映射、
 * 桥 shim 源的形态约束。这些是**安全判据**——散在 handler 里没有失败即红的断言，
 * 迟早被"顺手放宽"。
 */
import { describe, expect, it } from 'vitest'
import { assertFetchableUrl, assertSecretName } from '@shared/plugin'
import { PLUGIN_BRIDGE_SOURCE } from '../main/pluginBridge'

describe('assertFetchableUrl（插件联网代理）', () => {
  it('https 放行并归一化', () => {
    expect(assertFetchableUrl('https://api.example.com/v1/chat')).toBe('https://api.example.com/v1/chat')
  })

  it('http / 其他协议 / 相对串 / 非串 / 超长 一律拒绝', () => {
    expect(() => assertFetchableUrl('http://api.example.com')).toThrow(/https/)
    expect(() => assertFetchableUrl('file:///c:/windows/win.ini')).toThrow(/https/)
    expect(() => assertFetchableUrl('ftp://x')).toThrow(/https/)
    expect(() => assertFetchableUrl('api.example.com')).toThrow()
    expect(() => assertFetchableUrl('')).toThrow()
    expect(() => assertFetchableUrl(42)).toThrow()
    expect(() => assertFetchableUrl(`https://x.com/${'a'.repeat(2100)}`)).toThrow()
  })
})

describe('assertSecretName（保险库键名）', () => {
  it('字母数字连字符放行', () => {
    expect(assertSecretName('api-key')).toBe('api-key')
    expect(assertSecretName('Key1')).toBe('Key1')
  })

  it('空串 / 空白 / 点 / 下划线 / 超长 拒绝', () => {
    for (const bad of ['', 'a b', 'a.b', 'a_b', 'x'.repeat(65)]) {
      expect(() => assertSecretName(bad)).toThrow()
    }
    expect(() => assertSecretName(null)).toThrow()
  })
})

describe('PLUGIN_BRIDGE_SOURCE（帧内桥 shim，宿主可信代码）', () => {
  it('源是字符串常量里的 JS——不得含反引号与 ${（会被宿主模板字面量吞掉）', () => {
    expect(PLUGIN_BRIDGE_SOURCE.includes('`')).toBe(false)
    expect(PLUGIN_BRIDGE_SOURCE.includes('${')).toBe(false)
  })

  it('协议词汇完备（握手/结果/事件/挂载/清理/流式/选区一个不少）', () => {
    for (const word of [
      'hello', 'init', 'result', 'event', 'mount', 'dispose',
      'boot-ok', 'boot-error', 'error-log',
      'net-chunk', 'selection', 'subscribeSelection', 'unsubscribeSelection',
      'onSelectionChanged', 'jumpToQuote', 'snapshot'
    ]) {
      expect(PLUGIN_BRIDGE_SOURCE).toContain(word)
    }
  })
})
