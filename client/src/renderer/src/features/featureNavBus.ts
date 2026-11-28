/**
 * 功能域导航总线**工厂**（R4 跳转历史随批通用化）：三个域（书库/笔记/阅读）的后退/前进
 * 总线是同一个形状——域内持有历史栈的组件 register 处理器 + update 可用性，
 * ChromeControls 按激活域分流调用。此前 library/notes 各自手写一份模块单例，
 * 阅读域接入（R4）会成第三份拷贝 → 收敛为一个工厂，三个域各持一份**独立实例**
 * （ independence 是纪律：总线不能漏到非激活域，否则是在暗处导航；域间互不覆盖）。
 */

export interface FeatureNavState {
  canBack: boolean
  canForward: boolean
}

export type FeatureNavHandler = { back: () => void; forward: () => void }

export interface FeatureNavBus {
  /** 域组件挂载时注册处理器（重复注册覆盖旧的） */
  register(h: FeatureNavHandler, s: FeatureNavState): void
  /** 历史栈变化时更新可用性（ChromeControls 据此禁用按钮） */
  update(s: FeatureNavState): void
  unregister(): void
  back(): void
  forward(): void
  getState(): FeatureNavState
  subscribe(fn: () => void): () => void
}

const IDLE: FeatureNavState = { canBack: false, canForward: false }

export function createFeatureNavBus(): FeatureNavBus {
  let handler: FeatureNavHandler | null = null
  let state: FeatureNavState = IDLE
  const subs = new Set<() => void>()
  const emit = (): void => {
    subs.forEach((f) => f())
  }
  return {
    register(h, s): void {
      handler = h
      state = s
      emit()
    },
    update(s): void {
      state = s
      emit()
    },
    unregister(): void {
      handler = null
      state = IDLE
      emit()
    },
    back(): void {
      handler?.back()
    },
    forward(): void {
      handler?.forward()
    },
    getState(): FeatureNavState {
      return state
    },
    subscribe(fn: () => void): () => void {
      subs.add(fn)
      return () => {
        subs.delete(fn)
      }
    }
  }
}
