/* @test-asset
{
  "id": "client.unit.render-open-cache",
  "kind": "regression",
  "target": [
    "client/src/core/adapters/render/renderOpenCache.ts"
  ],
  "proves": "开书缓存的 LRU、淘汰、失效与销毁回调",
  "excludes": "不挂载 React，不验证实际布局、绘制、交互链路或完整应用",
  "lifecycle": "permanent",
  "trigger": "commit",
  "runner": "client-unit",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * 开书缓存单测（纯类，无 kookit / 无 IO）：LRU 次序、容量淘汰触发销毁回调、
 * 显式失效、同键覆盖、销毁抛错不阻断淘汰。
 */
import { describe, expect, it, vi } from 'vitest'
import { RenderOpenCache, type RenderOpenCacheEntry } from './renderOpenCache'

type FakeRender = { id: number }

function entry(id: number): RenderOpenCacheEntry<FakeRender> {
  return { render: { id }, buffer: new ArrayBuffer(8) }
}

describe('RenderOpenCache', () => {
  it('命中返回条目并触摸，未命中返回 null', () => {
    const cache = new RenderOpenCache<FakeRender>(2)
    cache.put('a', entry(1))
    expect(cache.get('a')?.render.id).toBe(1)
    expect(cache.get('missing')).toBeNull()
  })

  it('超容淘汰最久未使用条目并触发销毁回调', () => {
    const onDestroy = vi.fn()
    const cache = new RenderOpenCache<FakeRender>(2, onDestroy)
    cache.put('a', entry(1))
    cache.put('b', entry(2))
    cache.put('c', entry(3)) // 淘汰 a（最旧）
    expect(cache.get('a')).toBeNull()
    expect(cache.get('b')?.render.id).toBe(2)
    expect(cache.get('c')?.render.id).toBe(3)
    expect(onDestroy).toHaveBeenCalledTimes(1)
    expect(onDestroy.mock.calls[0][0].render.id).toBe(1)
  })

  it('get 触摸改变淘汰次序', () => {
    const cache = new RenderOpenCache<FakeRender>(2)
    cache.put('a', entry(1))
    cache.put('b', entry(2))
    cache.get('a') // a 变为最近使用 → 淘汰 b
    cache.put('c', entry(3))
    expect(cache.get('a')?.render.id).toBe(1)
    expect(cache.get('b')).toBeNull()
    expect(cache.get('c')?.render.id).toBe(3)
  })

  it('同键覆盖旧条目并销毁旧值', () => {
    const onDestroy = vi.fn()
    const cache = new RenderOpenCache<FakeRender>(2, onDestroy)
    cache.put('a', entry(1))
    const fresh = entry(9)
    cache.put('a', fresh)
    expect(cache.get('a')).toBe(fresh)
    expect(onDestroy).toHaveBeenCalledTimes(1)
    expect(onDestroy.mock.calls[0][0].render.id).toBe(1)
  })

  it('invalidate 删除条目并触发销毁；键不存在 no-op', () => {
    const onDestroy = vi.fn()
    const cache = new RenderOpenCache<FakeRender>(2, onDestroy)
    cache.put('a', entry(1))
    cache.invalidate('a')
    expect(cache.get('a')).toBeNull()
    expect(onDestroy).toHaveBeenCalledTimes(1)
    cache.invalidate('ghost')
    expect(onDestroy).toHaveBeenCalledTimes(1)
  })

  it('销毁回调抛错不阻断淘汰', () => {
    const cache = new RenderOpenCache<FakeRender>(1, () => {
      throw new Error('destroy failed')
    })
    cache.put('a', entry(1))
    cache.put('b', entry(2)) // 淘汰 a：销毁抛错也必须完成淘汰
    expect(cache.get('a')).toBeNull()
    expect(cache.get('b')?.render.id).toBe(2)
  })
})
