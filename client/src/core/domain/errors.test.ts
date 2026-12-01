/* @test-asset
{
  "id": "client.unit.errors",
  "kind": "regression",
  "target": [
    "client/src/core/domain/errors.ts"
  ],
  "proves": "业务错误识别与消息分流函数",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * 错误二分单测 —— 判据纯逻辑：BizError 是业务错误、其余是程序错误、bizMessage 分流。
 * （单测验判据、探针验链路——弹窗链路由 dev 探针与真机负责。）
 */
import { describe, expect, it } from 'vitest'
import { BizError, bizMessage, isBizError } from './errors'

describe('错误二分（BizError / bizMessage）', () => {
  it('业务错误带人话，isBizError 识别，bizMessage 原样给用户', () => {
    const e = new BizError('文件被挪走了，重新导入可认回')
    expect(isBizError(e)).toBe(true)
    expect(e.name).toBe('BizError')
    expect(bizMessage(e)).toBe('文件被挪走了，重新导入可认回')
  })

  it('程序错误走兜底话术（堆栈不进弹窗）', () => {
    expect(isBizError(new Error('ENOENT: no such file'))).toBe(false)
    expect(bizMessage(new Error('ENOENT: no such file'))).toBe('出了點問題，這次操作沒能完成')
  })

  it('非 Error 值（字符串/null）也兜底，不炸 UI', () => {
    expect(isBizError('boom')).toBe(false)
    expect(bizMessage('boom')).toBe('出了點問題，這次操作沒能完成')
    expect(bizMessage(null)).toBe('出了點問題，這次操作沒能完成')
  })
})
