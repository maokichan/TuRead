/**
 * dev 调试桥单测 —— 判据：门控（仅开发态挂载）+ 动作编排复用真实管线
 * （openBook 走 ImportQueue 事件、setTheme 落库 appearance.theme + data-theme）。
 * window/document 全部 stub（node 环境单测）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { debugBridgeGate, mountDebugBridge, type TureadDevBridge } from './debugBridge'

/** tsconfig.test 不含 renderer env.d.ts 的 Window 增补 —— 测试内显式收窄 */
type WinWithDev = { tureadDev?: TureadDevBridge }
const w = (): WinWithDev => window as unknown as WinWithDev
import type { ServiceContainer } from '@core/container'
import type { FeatureHost } from '../features/types'

/** window / document 的可编程 stub */
let devBook: string | undefined
let devProbe: string | undefined
const rootAttrs: Record<string, string> = {}
let patched: Array<{ key: string; value: unknown }> = []

vi.stubGlobal('window', {
  turead: {
    get devBook() {
      return devBook
    },
    get devProbe() {
      return devProbe
    }
  },
  matchMedia: () => ({ matches: false }),
  setTimeout,
  clearTimeout
})
vi.stubGlobal('document', {
  documentElement: {
    getAttribute: (n: string) => rootAttrs[n] ?? null,
    setAttribute: (n: string, v: string) => {
      rootAttrs[n] = v
    },
    classList: { add: () => {}, remove: () => {} },
    style: { setProperty: () => {} }
  }
})

afterEach(() => {
  delete (window as unknown as { tureadDev?: unknown }).tureadDev
  devBook = undefined
  devProbe = undefined
  for (const k of Object.keys(rootAttrs)) delete rootAttrs[k]
  patched = []
})

/** 最小假 container：只实现调试桥动作用到的方法 */
function fakeContainer(overrides: Partial<Record<string, unknown>> = {}): ServiceContainer {
  const handlers = new Map<string, Array<(a?: unknown, b?: unknown) => void>>()
  const calls: string[] = []
  const fire = (ev: string, a?: unknown, b?: unknown): void => {
    for (const fn of handlers.get(ev) ?? []) fn(a, b)
  }
  const base = {
    store: {
      listLibraries: async () => ({ currentId: 'lib-1', libraries: [] }),
      patchSetting: async (key: string, value: unknown) => {
        patched.push({ key, value })
      },
      getSetting: async () => ({})
    },
    imports: {
      on: (ev: string, fn: (a?: unknown, b?: unknown) => void) => {
        const arr = handlers.get(ev) ?? []
        arr.push(fn)
        handlers.set(ev, arr)
        return () => {}
      },
      enqueue: (paths: string[]) => {
        setTimeout(() => {
          fire('imported', { id: 'ed-1', title: 't' }, false)
          fire('done')
        }, 0)
      }
    },
    render: {
      getOpenBook: () => null,
      getPosition: () => ({ chapterDocIndex: 0, chapterHref: '', scrollHeight: 0 }),
      getChapter: () => [],
      applyTheme: async () => {
        calls.push('applyTheme')
      }
    }
  }
  ;(base as unknown as { calls: string[] }).calls = calls
  return Object.assign(base, overrides) as unknown as ServiceContainer
}

const fakeHost = {
  openReader: vi.fn(),
  closeReader: vi.fn()
} as unknown as FeatureHost

describe('debugBridgeGate（门控）', () => {
  it('devBook / devProbe 任一在场 = 开发态', () => {
    devBook = 'x.epub'
    expect(debugBridgeGate()).toBe(true)
    devBook = undefined
    devProbe = 'note'
    expect(debugBridgeGate()).toBe(true)
  })
  it('两者皆无 = 非开发态（打包产物永不挂载）', () => {
    expect(debugBridgeGate()).toBe(false)
  })
})

describe('mountDebugBridge（挂载与动作编排）', () => {
  it('非开发态不挂载', () => {
    mountDebugBridge(fakeContainer(), fakeHost)
    expect(w().tureadDev).toBeUndefined()
  })
  it('开发态挂载：container 全量引用一致，幂等不重挂', () => {
    devBook = 'x.epub'
    const c = fakeContainer()
    mountDebugBridge(c, fakeHost)
    expect(w().tureadDev?.container).toBe(c)
    const again = w().tureadDev
    mountDebugBridge(c, fakeHost)
    expect(w().tureadDev).toBe(again)
  })
  it('openBook 走真实队列（imported/done 事件收口）→ 返回 editionId', async () => {
    devBook = 'x.epub'
    const calls: string[] = []
    mountDebugBridge(fakeContainer(), fakeHost)
    const id = await w().tureadDev!.openBook('book.epub')
    expect(id).toBe('ed-1')
    expect(calls).toEqual([])
  })
  it('openReader/closeReader 走 host 真实路径', () => {
    devProbe = 'note'
    mountDebugBridge(fakeContainer(), fakeHost)
    w().tureadDev!.openReader('ed-9')
    expect(fakeHost.openReader).toHaveBeenCalledWith('ed-9')
    w().tureadDev!.closeReader()
    expect(fakeHost.closeReader).toHaveBeenCalled()
  })
  it('setTheme 走真实管线：落库 appearance.theme（tone/mode）+ data-theme 应用', async () => {
    devBook = 'x.epub'
    mountDebugBridge(fakeContainer(), fakeHost)
    await w().tureadDev!.setTheme('sepia-light')
    expect(patched).toEqual([{ key: 'appearance', value: { theme: { tone: 'parchment', mode: 'light' } } }])
    expect(rootAttrs['data-theme']).toBe('sepia-light')
    expect((window.tureadDev!.container as unknown as { calls: string[] }).calls).toContain('applyTheme')
  })
  it('getReaderState 同步取适配器权威值', () => {
    devProbe = 'note'
    mountDebugBridge(fakeContainer(), fakeHost)
    const s = w().tureadDev!.getReaderState()
    expect(s.bookId).toBeNull()
    expect(s.theme).toBe('')
    expect(s.chapterCount).toBe(0)
  })
})
