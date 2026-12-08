/* @test-asset
{
  "id": "client.unit.reader-css",
  "kind": "regression",
  "target": [
    "client/src/core/adapters/render/readerCss.ts"
  ],
  "proves": "受控样式令牌输入下正文 CSS 字符串生成",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * buildReaderCss 单测 —— 注入口径的判据钉子：
 * ① 四主题都注入底色+文字色（2026-11-19 用户改判原「浅色不注入」裁决）
 * ② 浅色接管范围 = 底色+文字色 两项，深色补偿四项（a/code,pre/img/table）不进浅色
 * ③ selection 恒注入；padding 恒注入；排版缺省不注入
 * DOM 依赖（getComputedStyle）用可编程 stub —— token 值即测试输入。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildReaderCss } from './readerCss'

const vars: Record<string, string> = {}

vi.stubGlobal('document', { documentElement: {} })
vi.stubGlobal('getComputedStyle', () => ({
  getPropertyValue: (name: string) => vars[name] ?? ''
}))

afterEach(() => {
  for (const k of Object.keys(vars)) delete vars[k]
  vi.restoreAllMocks()
})

/** 填一套完整 token（缺省项不填 = 测兜底路径） */
function setTokens(t: Partial<Record<string, string>>): void {
  const full = {
    '--page-pad-x': '44px',
    '--selection-bg': 'rgba(1, 2, 3, 0.1)',
    '--page-bg': '#e7e9eb',
    '--page-text': '#1b1d1f',
    ...t
  }
  for (const [k, v] of Object.entries(full)) vars[k] = v
}

describe('buildReaderCss（正文注入 CSS 拼装）', () => {
  it('正文与宿主共用明暗过渡时长，避免 iframe 内瞬间切色', () => {
    setTokens({ '--dur-theme': '1000ms' })
    const css = buildReaderCss('light', null)
    expect(css).toContain('background-color 1000ms ease-in-out')
    expect(css).toContain('-webkit-text-fill-color 1000ms ease-in-out')
  })
  it('浅色：注入底色+文字色，深色补偿四项不进浅色', () => {
    setTokens({ '--page-bg': '#ffffff', '--page-text': '#1b1d1f' })
    const css = buildReaderCss('light', null)
    expect(css).toContain('background-color:#ffffff!important')
    expect(css).toContain('color:#1b1d1f!important')
    expect(css).toContain('-webkit-text-fill-color:#1b1d1f!important')
    expect(css).not.toContain('a{text-decoration')
    expect(css).not.toContain('code,pre')
    expect(css).not.toContain('img{opacity')
    expect(css).not.toContain('table{border-color')
  })

  it('深色：底色+文字色 + 深色补偿四项全部注入', () => {
    setTokens({ '--page-bg': '#141619', '--page-text': '#d8dbe0' })
    const css = buildReaderCss('dark', null)
    expect(css).toContain('background-color:#141619!important')
    expect(css).toContain('a{text-decoration:underline!important;}')
    expect(css).toContain('code,pre{background-color:transparent!important;}')
    expect(css).toContain('img{opacity:0.85;}')
    expect(css).toContain('table{border-color:currentColor!important;}')
  })

  it('羊皮纸·深按深色判定（补偿四项在）', () => {
    setTokens({ '--page-bg': '#221c14', '--page-text': '#e6dcc9' })
    const css = buildReaderCss('sepia-dark', null)
    expect(css).toContain('background-color:#221c14!important')
    expect(css).toContain('img{opacity:0.85;}')
  })

  it('selection 与 padding 恒注入（与主题无关）', () => {
    setTokens({})
    const light = buildReaderCss('light', null)
    const dark = buildReaderCss('dark', null)
    expect(light).toContain('::selection{background:rgba(1, 2, 3, 0.1)!important;}')
    expect(dark).toContain('::selection{background:rgba(1, 2, 3, 0.1)!important;}')
    expect(light).toContain('body{padding-inline:44px!important;}')
  })

  it('token 缺失走兜底值（兜底 = 深色纸/墨）', () => {
    for (const k of Object.keys(vars)) delete vars[k]
    vars['--selection-bg'] = 'x'
    const css = buildReaderCss('light', null)
    expect(css).toContain('background-color:#141619!important')
    expect(css).toContain('color:#d8dbe0!important')
  })

  it('排版：有值才注入、缺省不注入', () => {
    setTokens({})
    const none = buildReaderCss('light', null)
    expect(none).not.toContain('font-size')
    const withType = buildReaderCss('light', { fontSize: 17, lineHeight: 1.75, paragraphSpacing: 8 })
    expect(withType).toContain('font-size:17px!important')
    expect(withType).toContain('line-height:1.75!important')
    expect(withType).toContain('margin-bottom:8px!important')
  })
})
