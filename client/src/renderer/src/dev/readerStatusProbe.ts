/* @test-asset
{"id":"probe.reader-status","kind":"regression","target":["client/src/renderer/src/components/ReaderStatusBanner.tsx","client/src/renderer/src/features/ReaderFeature/useReaderStatus.ts","client/src/renderer/src/features/readerStatusBus.ts"],"proves":"隔离应用中实际开书、跳转、关闭与重开后，顶栏展示当前书与位置，累计时长接入且无串书残留，动画、边缘渐隐模糊有计算样式","excludes":"不截图，不验证实际观感、可信鼠标或长时计时；计时规则由单测验证","lifecycle":"permanent","trigger":"related","runner":"probe-reader-status","review":"状态横幅、定位或时长接线变化时","exit":"横幅退役或同等真实链路检查替代时"}
*/
import type { ServiceContainer } from '@core/container'
import type { FeatureHost } from '../features/types'
import { extToFormat, basename } from '@core/domain/format'
import { readerStatusBus } from '../features/readerStatusBus'

export function runReaderStatusProbe(container: ServiceContainer, host: FeatureHost): void {
  void (async () => {
    const deadline = Date.now() + 60000
    const until = async (condition: () => boolean, label: string): Promise<void> => {
      const end = Math.min(deadline, Date.now() + 12000)
      while (!condition()) {
        if (Date.now() >= end) throw new Error(`等待超时：${label}`)
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
    }
    const require = (value: unknown, label: string): void => { if (!value) throw new Error(label) }
    try {
      console.log('[reader-status] 预算：开书、跳转、关闭、重开、关闭共5次动作；单步12s，总计60s；不截图')
      const path = window.turead.devBook
      if (!path) throw new Error('需要隔离样书')
      const { currentId } = await container.store.listLibraries()
      const { edition } = await container.books.importBook(await container.picker.readFile(path), basename(path), extToFormat(path), path, currentId)
      const saved = await container.store.getReadingState(edition.id)
      host.openReader(edition.id)
      const banner = (): HTMLElement | null => document.querySelector('.reader-status-banner')
      await until(() => Boolean(banner() && readerStatusBus.getState()?.totalReadMs !== null && !readerStatusBus.getState()?.position.includes('定位')), '真实位置与累计时长')
      require(banner()?.dataset.editionId === edition.id, '顶栏必须对应当前书')
      require(banner()?.getAttribute('aria-label')?.includes('累計'), '时长文案应接入')
      const style = getComputedStyle(banner()!)
      const edge = getComputedStyle(banner()!, '::before')
      const track = getComputedStyle(banner()!.querySelector('.reader-status-banner__track')!)
      const bounds = banner()!.getBoundingClientRect()
      const searchBounds = document.querySelector('[aria-label="全局搜索"]')!.getBoundingClientRect()
      require(Math.abs(bounds.left + bounds.width / 2 - document.documentElement.clientWidth / 2) <= 1, '横幅必须相对整个窗口居中')
      require(bounds.left >= searchBounds.right + 8, '横幅不能遮挡搜索框')
      require(style.maskImage.includes('linear-gradient') && edge.backdropFilter.includes('blur'), '边缘应有渐隐与模糊')
      require(track.animationName === 'marquee-x' || window.matchMedia('(prefers-reduced-motion: reduce)').matches, '轨道应滚动或遵循减动态设置')
      require(Math.abs(readerStatusBus.getState()!.totalReadMs! - Math.floor((saved?.totalReadMs ?? 0) / 60000) * 60000) < 60000, '累计基线应来自本书')
      const original = readerStatusBus.getState()!.position
      await container.render.goToChapter(2)
      await until(() => Boolean(readerStatusBus.getState()?.position !== original && banner()?.getAttribute('aria-label')?.includes(readerStatusBus.getState()!.position)), '跳转后顶栏跟随')
      const changed = readerStatusBus.getState()!.position
      console.log(`[reader-status] ${original} → ${changed}; width=${banner()!.clientWidth}; center=${bounds.left + bounds.width / 2}/${document.documentElement.clientWidth / 2}; duration=${track.animationDuration}; color=${style.color}; animation=${track.animationName}; fade=${style.maskImage}; blur=${edge.backdropFilter}`)
      host.closeReader()
      await until(() => !banner() && readerStatusBus.getState() === null, '关闭清理')
      host.openReader(edition.id)
      await until(() => Boolean(banner() && readerStatusBus.getState()?.editionId === edition.id && readerStatusBus.getState()?.totalReadMs !== null), '重开恢复本书状态')
      host.closeReader()
      await until(() => !banner(), '最终退出')
      console.log('[TUREAD-TEST-OK] reader-status：真实开书、位置更新、时长基线、关闭重开与滚动渐隐模糊样式通过')
    } catch (error) {
      console.error(`[TUREAD-TEST-FAIL] reader-status ${String(error)}`)
    }
  })()
}
