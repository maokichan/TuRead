/**
 * 阅读参数登记面（readerCardBus 同款模块单例）：把 ReaderFeature 的 changeParams
 * （真实管线 = 应用 + 落库 + 重开编排）暴露给调试桥（debugBridge 的 setReaderParams）。
 * 仅开发态消费（调试即调既有 API，不开新面）；无注册时调用返回 false。
 */

export type ReaderParamsPatch = Record<string, unknown>

let applier: ((patch: ReaderParamsPatch) => void) | null = null

export const readerParamsBus = {
  /** ReaderFeature 挂载时注册（重复注册覆盖旧的） */
  register(fn: (patch: ReaderParamsPatch) => void): void {
    applier = fn
  },
  unregister(): void {
    applier = null
  },
  /** 经真实 changeParams 应用一个参数补丁；未注册 = false（调用方给人话） */
  apply(patch: ReaderParamsPatch): boolean {
    if (!applier) return false
    applier(patch)
    return true
  }
}
