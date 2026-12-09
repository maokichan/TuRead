/**
 * useKeyIntents —— 键盘意图层的 React 接线（window 级按键 → 意图 → 处理函数）。
 *
 * 用法（功能组件内一行替代手写 keydown）：
 *   useKeyIntents('reader', {
 *     'reader.back': () => controlsOpen ? setControlsOpen(false) : host.closeReader(),
 *     'reader.nextPage': () => void pageTurn('next'),
 *     ...
 *   })
 *
 * 设计：
 * - 绑定表 = `DEFAULT_BINDINGS`（domain/input.ts，纯数据）；处理函数用 **ref 装载**，
 *   组件每次渲染更新引用，监听器本身不重挂（state 闭包永远新鲜，不存在过期闭包）。
 * - 只在表命中的意图上 preventDefault——没绑定的键一律放行（浏览器默认行为不受影响）。
 * - `enabled` 用于按键只在特定子状态生效的场景（如表单聚焦时让位）。
 * - **iframe 桥（2026-09-13）**：kookit 正文渲染在 iframe 里，焦点进书页后按键落在 iframe
 *   document 上，到不了宿主 window——对同源 iframe 文档挂同一套监听（`iframeBridge.ts`）。
 *   按键因此**只看当前界面、不看焦点**（用户定：实现无状态）；输入类目标（表单/搜索框）让位。
 */
import { useEffect, useRef } from 'react'
import {
  DEFAULT_BINDINGS,
  normalizeKey,
  resolveIntent,
  type FeatureScope,
  type IntentId
} from '@core/domain/input'
import { bridgeIframeDocuments } from './iframeBridge'
import { createHeldKeys } from './heldKeys'

export type IntentHandlers = Partial<Record<IntentId, () => void>>

export function useKeyIntents(
  scope: FeatureScope,
  handlers: IntentHandlers,
  enabled = true,
  releases: IntentHandlers = {}
): void {
  const ref = useRef(handlers)
  ref.current = handlers
  const releasesRef = useRef(releases)
  releasesRef.current = releases

  useEffect(() => {
    if (!enabled) return
    const held = createHeldKeys((intent) => releasesRef.current[intent]?.())
    const physicalKey = (event: KeyboardEvent): string => event.code || event.key.toLowerCase()
    const onUp = (event: KeyboardEvent): void => held.lift(physicalKey(event))
    const clearHeld = (): void => held.clear()
    const onVisibility = (): void => { if (document.hidden) clearHeld() }
    const onKey = (e: KeyboardEvent): void => {
      // 输入类目标让位：表单/搜索框里**无修饰键**的按键与 Esc 不触发意图
      // （Esc 清空等元素级语义自管）。⚠ 组合键（ctrl/alt/shift）放行 —— 组合键不产出文本，
      // 且命令面板这类全局工具必须能在输入框聚焦时呼出（对齐 VSCode）。
      const t = e.target as HTMLElement | null
      const inText =
        !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
      if (inText && !e.ctrlKey && !e.altKey && !e.shiftKey) return
      const key = normalizeKey(e)
      if (!key) return
      const intent = resolveIntent(DEFAULT_BINDINGS, scope, key)
      if (!intent) return
      const handler = ref.current[intent]
      if (handler) {
        e.preventDefault()
        if (releasesRef.current[intent] && (e.repeat || !held.press(physicalKey(e), intent))) return
        handler()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('blur', clearHeld)
    document.addEventListener('visibilitychange', onVisibility)
    const offBridge = bridgeIframeDocuments((doc) => {
      doc.addEventListener('keydown', onKey)
      doc.addEventListener('keyup', onUp, true)
      return () => { doc.removeEventListener('keydown', onKey); doc.removeEventListener('keyup', onUp, true) }
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('blur', clearHeld)
      document.removeEventListener('visibilitychange', onVisibility)
      offBridge()
      clearHeld()
    }
  }, [scope, enabled])
}
