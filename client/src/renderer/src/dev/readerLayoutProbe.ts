/* @test-asset
{"id":"probe.reader-layout","kind":"regression","target":["client/src/renderer/src/features/ReaderFeature","client/src/renderer/src/components/TocPanel.tsx","client/src/renderer/src/components/ReaderControls.tsx"],"proves":"隔离应用中通过参数按钮与合成键盘操作，检查目录呼出、收窄、焦点、恢复、卡片开合和 PDF 续帧坐标","excludes":"不含截图、可信原生输入、所有书籍格式及暂缓的 PDF 页内恢复","lifecycle":"permanent","trigger":"related","runner":"probe-reader-layout","review":"目录、纸宽、焦点或续帧变化时","exit":"这些交互退役或被同等真实链路检查替代时"}
*/
import type { ServiceContainer } from '@core/container'
import { extToFormat } from '@core/domain/format'
import type { FeatureHost } from '../features/types'

let started = false
const sectionForced = (stage: HTMLElement): boolean => Boolean(stage.closest<HTMLElement>('.reader-section')?.dataset.tocForced)

export function runReaderLayoutProbe(container: ServiceContainer, host: FeatureHost): void {
  if (started || !window.turead.development) return
  started = true
  void (async () => {
    const deadline = Date.now() + 90000
    const until = async (condition: () => boolean, label: string, timeout = 12000): Promise<void> => {
      const end = Math.min(deadline, Date.now() + timeout)
      while (!condition()) {
        if (Date.now() >= end) throw new Error(`等待超时：${label}`)
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
    }
    const require = (value: unknown, message: string): void => { if (!value) throw new Error(message) }
    const key = (value: string): void => {
      console.log(`[reader-layout] key=${value} focus=${document.activeElement?.tagName}`)
      ;(document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
    }
    const release = (value: string): void => {
      ;(document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keyup', { key: value, bubbles: true }))
    }
    const click = (label: string, field?: string): void => {
      const button = Array.from(document.querySelectorAll<HTMLButtonElement>('.reader-controls button')).find((item) => item.textContent?.trim() === label && (!field || item.closest('section')?.textContent?.trim().startsWith(field)))
      if (!button) throw new Error(`找不到参数按钮：${label}`)
      button.click()
    }
    let frame = 0, samples = 0, badFrame = ''
    const sample = (): void => {
      const stage = document.getElementById('page-area')
      const overlay = document.querySelector<HTMLElement>('.pdf-continuity-overlay:not([data-dismissing])')
      if (stage && overlay) {
        samples++
        const canvas = overlay.querySelector('canvas')
        const stageBox = stage.getBoundingClientRect()
        if (canvas && stage.closest<HTMLElement>('.reader-section')?.dataset.readerMode !== 'double') {
          const box = canvas.getBoundingClientRect()
          if (Math.abs(box.left + box.width / 2 - stageBox.left - stageBox.width / 2) > 3 && !badFrame) {
            badFrame = `PDF 续帧位图中心偏离正文中心 ${JSON.stringify({ stage: [stageBox.left, stageBox.width], canvas: [box.left, box.width], mode: stage.closest<HTMLElement>('.reader-section')?.dataset.readerMode, base: overlay.dataset.contentWidth, forced: sectionForced(stage), plane: overlay.firstElementChild?.getAttribute('style') })}`
            console.error(`[reader-layout] ${badFrame}`)
          }
        }
        if (Math.abs(stage.getBoundingClientRect().left - overlay.getBoundingClientRect().left) > 2 && !badFrame) {
          badFrame = `PDF 续帧未跟随正文左边界 ${JSON.stringify({ stage: stage.getBoundingClientRect().left, overlay: overlay.getBoundingClientRect().left, paper: stage.parentElement?.getBoundingClientRect().left, forced: sectionForced(stage), inline: overlay.style.left })}`
          console.error(`[reader-layout] ${badFrame}`)
        }
      }
      frame = requestAnimationFrame(sample)
    }
    try {
      console.log('[reader-layout] 预算：最多 24 次按钮／键盘动作；单步 12s，总计 90s；终态退出，不截图')
      const path = window.turead.devBook
      if (!path) throw new Error('需要隔离样书')
      const format = extToFormat(path)
      const { currentId } = await container.store.listLibraries()
      const { edition } = await container.books.importBook(await container.picker.readFile(path), path.split(/[\\/]/).pop()!, format, path, currentId)
      host.openReader(edition.id)
      await until(() => Boolean(document.querySelector('#page-area iframe') && container.render.getChapter().length), '书与真实目录')
      const stage = document.getElementById('page-area')!
      const section = stage.closest<HTMLElement>('.reader-section')!
      await until(() => section.clientWidth > 0, '阅读器可见')
      await until(() => Boolean(section.querySelector('.card-corner')), '阅读器组件就绪')
      stage.focus({ preventScroll: true })
      await new Promise((resolve) => setTimeout(resolve, 100))
      key('p')
      await until(() => Boolean(document.querySelector('.reader-controls button')), '参数页')
      frame = requestAnimationFrame(sample)
      click(format === 'PDF' ? '適寬' : '填滿')
      key('`')
      await until(() => !document.querySelector('.rail-card'), '收卡')
      const originalWidth = stage.getBoundingClientRect().width
      key('F6')
      await until(() => Boolean(document.activeElement?.closest('.toc-list')), '目录焦点')
      require(section.dataset.tocForced === 'true', '满宽呼出应临时让出目录空间')
      require(stage.getBoundingClientRect().width < originalWidth - 50, '正文必须实际收窄')
      require(stage.getBoundingClientRect().width <= stage.parentElement!.clientWidth + 2, '正文不能横向撑出剩余视口')
      const first = document.activeElement
      key('ArrowDown')
      require(document.activeElement !== first, '方向键应移动目录焦点')
      release('F6')
      await until(() => document.activeElement === stage && !section.dataset.tocForced, '返回正文焦点与宽度')
      require(Math.abs(stage.getBoundingClientRect().width - originalWidth) <= 2, '退出目录应恢复原宽度')
      key('t')
      await until(() => Boolean(section.dataset.tocForced), '按住 t 临时呼出')
      window.dispatchEvent(new Event('blur'))
      await until(() => !section.dataset.tocForced && !document.querySelector('.toc-row'), '失焦立即结束目录暂态')
      key('p')
      await until(() => Boolean(document.querySelector('.reader-controls button')), '再次呼出参数')
      click(format === 'PDF' ? '整頁' : '標準', '紙寬')
      if (format === 'PDF') {
        await until(() => stage.clientWidth < originalWidth - 30, '整页端点')
        const narrow = stage.clientWidth
        click('適中')
        await until(() => stage.clientWidth > narrow + 5 && stage.clientWidth < originalWidth - 5, '中间宽度')
        await until(() => samples > 0, '续帧样本')
        const canvasWidth = (): number => {
          const doc = stage.querySelector('iframe')?.contentDocument
          return doc?.querySelector<HTMLIFrameElement>('iframe[id^="pdf-iframe-"]')?.contentDocument?.querySelector('canvas:not(.fabric)')?.getBoundingClientRect().width ?? 0
        }
        const settle = async (): Promise<void> => {
          await new Promise((resolve) => setTimeout(resolve, 800))
          await until(() => !section.dataset.readerOpening && canvasWidth() > 0, 'PDF 实际画布落定')
        }
        const slider = document.querySelector<HTMLElement>('[role="slider"][aria-label="紙寬"]')
        require(slider, '纸宽档位应提供键盘滑动条语义')
        const pageBeforeKeys = container.render.getPosition().chapterDocIndex
        slider!.focus()
        for (const [action, expected] of [['Home', '0'], ['ArrowRight', '1'], ['ArrowLeft', '0'], ['End', '2']]) {
          key(action)
          await settle()
          require(slider!.getAttribute('aria-valuenow') === expected, `纸宽按键 ${action} 应选择档位 ${expected}`)
          require(container.render.getPosition().chapterDocIndex === pageBeforeKeys, '档位方向键不能泄漏成正文翻页')
        }
        for (const mode of ['單頁', '雙頁']) {
          click(mode)
          await settle()
          click('整頁', '紙寬')
          await settle()
          const whole = canvasWidth()
          click('適寬', '紙寬')
          await settle()
          require(canvasWidth() > whole + 10, `${mode}适宽必须实际放大页面，不能被整页高度限制钳住：${whole} → ${canvasWidth()}`)
          console.log(`[reader-layout] ${mode} 实际页宽 ${whole} → ${canvasWidth()}`)
        }
        require(!badFrame, badFrame)
      } else {
        key('`')
        await until(() => !document.querySelector('.rail-card'), '标准纸宽收卡')
        const gutter = stage.getBoundingClientRect().left - section.getBoundingClientRect().left - 8
        require(gutter >= 160, '样书窗口须能在标准纸宽容纳目录')
        key('p')
        await until(() => Boolean(document.querySelector('.rail-card')), '标准纸宽开卡')
        await new Promise((resolve) => setTimeout(resolve, 500))
        require(Boolean(document.querySelector('.toc-row:not(:disabled)')), '开卡不能收走未遮挡的目录')
        require(Math.abs((stage.getBoundingClientRect().left - section.getBoundingClientRect().left - 8) - gutter) <= 2, '开卡不应改变正文左边界')
      }
      console.log(`[TUREAD-TEST-OK] reader-layout ${format}：目录收窄、焦点与恢复通过；续帧样本=${samples}`)
    } catch (error) {
      console.error(`[TUREAD-TEST-FAIL] reader-layout ${String(error)}`)
    } finally {
      cancelAnimationFrame(frame)
    }
  })()
}
