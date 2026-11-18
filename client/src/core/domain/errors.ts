/**
 * 错误二分（用户立项「错误二分与弹窗通道」）——领域层对失败的定性。
 *
 * 判据：**领域说得出名字的结果** = 业务错误（BizError）——带人话 userMessage、必达用户；
 * 说不出名字的（IO/断言/第三方库抛的）= 程序错误——fileLog 全量带堆栈，用户只见兜底话术。
 * UI 层对任何 catch 统一经 `bizMessage` 分流：业务错误进弹窗（bizDialogBus），程序错误兜底。
 * 领域层零依赖纪律不变（本文件无任何 import）。
 */
export class BizError extends Error {
  /** 给用户看的人话（弹窗正文；堆栈与内部细节不走这里） */
  readonly userMessage: string
  constructor(userMessage: string) {
    super(userMessage)
    this.name = 'BizError'
    this.userMessage = userMessage
  }
}

export function isBizError(e: unknown): e is BizError {
  return e instanceof BizError
}

/** UI 分流的统一出口：业务错误给人话；程序错误给兜底话术（细节走日志，不弹给用户） */
export function bizMessage(e: unknown): string {
  return e instanceof BizError ? e.userMessage : '出了點問題，這次操作沒能完成'
}
