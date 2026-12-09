/* @test-asset
{
  "id": "ops.comment-metrics-tests",
  "kind": "governance",
  "target": [
    "ops/comments/metrics.mjs"
  ],
  "proves": "验证注释语法识别、逐行计数、单行限额与占比边界",
  "excludes": "只验证所属机制，不证明产品体验或全部测试覆盖充分",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "governance-unit",
  "review": "对应机制、接口或结果约定变化时",
  "exit": "被保留同等故障检测能力的检查替代时"
}
*/
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { measureComments, commentLineViolations, commentRatioExceeded } from './metrics.mjs'

test('注释统计不把字符串、正则、模板正文和 JSX 文本当成注释', () => {
  const text = [
    '/** 局部原因 */',
    'const url = "https://example.test/*fake*/";',
    'const pattern = /[/*]/;',
    'const raw = `//fake ${1 /* 真 */} /*fake*/`;',
    'const node = <div>/*文字*/{/* 实 */}</div>;'
  ].join('\n')
  const result = measureComments('fixture.tsx', text)
  assert.equal(result.blocks.length, 3)
  assert.equal(result.characters, 6)
})

test('注释物理行去重，装饰空行保留，字数按非空白 Unicode 字符', () => {
  const inline = measureComments('fixture.ts', '/* 甲 */ const n = 1; // 乙\n')
  assert.equal(inline.commentLines, 1)
  assert.deepEqual(inline.lineCharacters, [{ line: 1, characters: 2, categories: { explanation: 2 } }])
  assert.equal(inline.maxLineCharacters, 2)
  const result = measureComments('fixture.ts', '/**\r\n * 甲😀\r\n *\r\n */\r\n')
  assert.equal(result.commentLines, 4)
  assert.equal(result.sourceLines, 4)
  assert.equal(result.characters, 2)
  assert.deepEqual(result.lineCharacters.map((row) => row.characters), [0, 2, 0, 0])
  assert.equal(result.lineCharacters.reduce((sum, row) => sum + row.characters, 0), result.characters)
})

test('说明、资产声明、编译指令与许可证分开统计', () => {
  const result = measureComments('fixture.ts', ['/* @test-asset {} */', '// @ts-ignore', '/* SPDX-License-Identifier: MIT */', '// 局部原因'].join('\n'))
  for (const category of ['explanation', 'declaration', 'directive', 'license']) assert.equal(result.categories[category].blocks, 1)
})

test('Go 原始字符串和 SQL 字符串及标识符不产生伪注释', () => {
  const go = measureComments('fixture.go', ['package fixture', 'var a = `/*fake*/`', 'var b = "//fake"', "var c = '/' // 真", '/* 实 */'].join('\n'))
  assert.equal(go.characters, 2)
  const sql = measureComments('fixture.sql', "SELECT 'a--fake', [column--fake], `/*fake*/`; /* 真 */")
  assert.equal(sql.characters, 1)
})

test('HTML 区分属性、原始文本及脚本样式语法，CSS URL 不产生伪注释', () => {
  const css = measureComments('fixture.css', 'a { content: "/*fake*/"; background: url("data:x,)/' + '*fake*/"); } /* 甲 */')
  assert.equal(css.characters, 1)
  const html = measureComments('fixture.html', '<div data-text="<!--fake-->"></div><!--甲--><textarea><!--fake--></textarea><script>const a = "<!--fake-->"; //乙\n</script><style>/*丙*/a{content:"/*fake*/"}</style>')
  assert.equal(html.characters, 3)
  assert.equal(html.blocks.length, 3)
})

test('语法解析失败不能伪装成没有注释', () => {
  assert.throws(() => measureComments('broken.ts', 'const = ;'))
})

test('单行注释 300 字允许、301 字拒绝，不设累计字数上限', () => {
  assert.equal(commentLineViolations(measureComments('fixture.ts', '// ' + '字'.repeat(300))).length, 0)
  assert.equal(commentLineViolations(measureComments('fixture.ts', '// ' + '字'.repeat(301))).length, 1)
  const longFile = measureComments('fixture.ts', Array.from({ length: 100 }, () => '// ' + '字'.repeat(300)).join('\n'))
  assert.equal(longFile.characters, 30000)
  assert.equal(commentLineViolations(longFile).length, 0)
})

test('全仓注释行占比 10% 允许，超过 10% 拒绝', () => {
  assert.equal(commentRatioExceeded({ sourceLines: 100, commentLines: 10 }), false)
  assert.equal(commentRatioExceeded({ sourceLines: 100, commentLines: 11 }), true)
  assert.equal(commentRatioExceeded({ sourceLines: 1000, commentLines: 100, characters: 30000 }), false)
})

test('测试资产声明豁免长度和占比，不能用声明行稀释普通注释', () => {
  const declaration = '/* @test-asset\n' + JSON.stringify({ proves: '字'.repeat(400) }) + '\n*/\n'
  const result = measureComments('fixture.ts', declaration + 'const n = 1\n')
  assert.equal(result.categories.declaration.lines, 3)
  assert.equal(result.maxLineCharacters > 300, true)
  assert.equal(commentLineViolations(result).length, 0)
  assert.equal(result.enforced.sourceLines, 1)
  assert.equal(result.enforced.commentLines, 0)
  assert.equal(commentRatioExceeded(result), false)
  const ordinary = measureComments('fixture.ts', declaration + '// 原因\nconst n = 1\n')
  assert.equal(ordinary.enforced.sourceLines, 2)
  assert.equal(ordinary.enforced.commentLines, 1)
  assert.equal(commentRatioExceeded(ordinary), true)
})

test('同行声明与普通注释分别计量，同行代码仍计入分母', () => {
  const text = '/* @test-asset ' + JSON.stringify({ proves: '字'.repeat(400) }) + ' */'
  const result = measureComments('fixture.ts', text + ' const n = 1; // 原因\n')
  assert.equal(result.enforced.sourceLines, 1)
  assert.equal(result.enforced.commentLines, 1)
  assert.equal(result.enforced.characters, 2)
  assert.equal(commentLineViolations(result).length, 0)
  const long = measureComments('fixture.ts', text + ' // ' + '字'.repeat(301))
  assert.equal(commentLineViolations(long)[0].characters, 301)
})

test('提及声明标记或无效 JSON 不会获得声明豁免', () => {
  for (const body of ['说明 @test-asset {}', '@test-asset invalid']) {
    const result = measureComments('fixture.ts', '/* ' + body + ' */')
    assert.equal(result.categories.declaration.blocks, 0)
    assert.equal(result.enforced.commentLines, 1)
  }
})
