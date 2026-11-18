/// <reference types="vite/client" />
import type { TureadBridge } from '../../shared/ipc'
import type { TureadDevBridge } from './dev/debugBridgeTypes'

declare global {
  interface Window {
    /** preload 注入的主进程桥（见 src/preload/index.ts） */
    turead: TureadBridge
    /** dev 调试桥（仅开发态挂载，见 src/renderer/src/dev/debugBridge.ts；未挂载 = undefined） */
    tureadDev?: TureadDevBridge
  }
}

export {}
