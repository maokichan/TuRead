/**
 * dev-only 探针：**README 动图场景的状态预置**（`TUREAD_DEV_PROBE=demo`）。
 *
 * 做三件事后**留在界面**（配 `TUREAD_DEV_KEEPALIVE=1`——动图编排器还要用真实窗口截帧）：
 * ① 用 `TUREAD_DEV_BOOK` 的样书走真实导入链路 → 打开阅读器；
 * ② 在书里预置 3 条笔记（两色划线 + 一条带正文的批注；锚点用**合成选区**走
 *    `getSelectionAnchor` 全链路——与 noteProbe 同款机制，保证锚点是引擎真货）；
 * ③ 打 `[TUREAD-TEST-OK]` 标记（编排器以此对齐时序；KEEPALIVE 下不会自退）。
 *
 * 场景消费方 = [client/scripts/demo/run.mjs](../../../scripts/demo/run.mjs)（聚焦舞台 /
 * 沉浸式阅读 / 书籍笔记轴三片）。归属：开发工具，不是产品代码（同 selfCheck 纪律）。
 */
import type { ServiceContainer } from '@core/container'
import type { Note, TextAnchor } from '@core/domain/types'
import type { FeatureHost } from '../features/types'

let autoRan = false

export function runDemoProbe(container: ServiceContainer, host: FeatureHost): void {
  if (window.turead.devProbe !== 'demo' || autoRan) return
  autoRan = true

  void (async () => {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    try {
      const devBook = window.turead.devBook
      if (!devBook) throw new Error('demo 探针需要 TUREAD_DEV_BOOK 指向样书')
      // 走**真实导入队列**（同拖拽导入路径）——书库网格的刷新挂在队列完成事件上，
      // 直连 importBook 会绕过它（网格空到一片：首跑实锤）
      const { currentId: libraryId } = await container.store.listLibraries()
      const done = new Promise<void>((resolveP) => container.imports.on('done', () => resolveP()))
      container.imports.enqueue([devBook], libraryId)
      await done
      const level = await container.store.listItemsAtLevel({ libraryId, containerId: null })
      const edition = level[0]?.edition
      if (!edition) throw new Error('队列导入完成后书库仍为空')
      host.openReader(edition.id)

      const stage = (): HTMLElement | null => document.getElementById('page-area')
      const iframe = (): HTMLIFrameElement | null =>
        (stage()?.querySelector('iframe') as HTMLIFrameElement | null) ?? null
      const liveDoc = (): Document => {
        const dd = iframe()?.contentDocument ?? null
        if (!dd?.body) throw new Error('正文 iframe 未就绪')
        return dd
      }

      // 等阅读器可见 + 正文就绪（与 noteProbe 同款等待策略）
      let visible = false
      for (let i = 0; i < 24 && !visible; i++) {
        visible = Boolean(stage()?.offsetParent)
        if (!visible && i > 0 && i % 4 === 0) host.openReader(edition.id)
        await wait(250)
      }
      if (!visible) throw new Error('阅读器面板不可见')
      const deadline = Date.now() + 30000
      while (!iframe()?.contentDocument?.body && Date.now() < deadline) await wait(200)
      liveDoc()
      await wait(1500)

      /** 最长文本节点上造一段合成选区（同 noteProbe；prefix/suffix 都有内容） */
      const pickSelectableRange = (doc: Document): { range: Range; text: string } | null => {
        if (!doc.body) return null
        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
        let best: Text | null = null
        let bestLen = 0
        let node: Node | null = walker.nextNode()
        while (node) {
          const t = node as Text
          const len = (t.data ?? '').trim().length
          if (len > bestLen) {
            bestLen = len
            best = t
          }
          node = walker.nextNode()
        }
        if (!best) return null
        const raw = best.data
        const head = raw.search(/\S/)
        if (head < 0) return null
        const from = head + 3
        const to = Math.min(raw.length - 3, from + 40)
        if (to - from < 8) return null
        const range = doc.createRange()
        range.setStart(best, from)
        range.setEnd(best, to)
        return { range, text: range.toString() }
      }

      /** 在指定章造一条真锚点笔记并落库 + 引擎回显（kind 是载体类型；批注 = highlight 带 body） */
      const seedNote = async (
        chapter: number,
        color: Note['color'],
        body: string
      ): Promise<void> => {
        await container.render.goToChapter(chapter)
        await wait(1200)
        let picked = pickSelectableRange(liveDoc())
        if (!picked) {
          // 该章无可选正文 → 向后逐章找（样书不该发生，兜底同 noteProbe）
          const idxs = container.render
            .getChapter()
            .map((c) => c.chapterDocIndex)
            .filter((i): i is number => typeof i === 'number')
          for (const idx of idxs.filter((i) => i > chapter).slice(0, 6)) {
            await container.render.goToChapter(idx)
            await wait(1000)
            picked = pickSelectableRange(liveDoc())
            if (picked) break
          }
        }
        if (!picked) throw new Error(`章 ${chapter} 找不到可选正文`)
        const doc = liveDoc()
        const sel = doc.getSelection()
        if (!sel) throw new Error('书文档不支持 getSelection')
        sel.removeAllRanges()
        sel.addRange(picked.range)
        await wait(150)
        const anchor: TextAnchor | null = await container.render.getSelectionAnchor()
        if (!anchor) throw new Error(`章 ${chapter} 取锚点失败`)
        const now = Date.now()
        const note: Note = {
          id: crypto.randomUUID(),
          editionId: edition.id,
          kind: 'highlight',
          anchor,
          color,
          body,
          createdAt: now,
          updatedAt: now
        }
        await container.store.addNote(note)
        await container.render.createNote(note)
      }

      // 三条：两色划线（章 0/1）+ 一条带正文的批注（章 2；判据 = body 非空）——轴视图与卡片流都有料
      await seedNote(0, 'yellow', '')
      await seedNote(1, 'green', '')
      await seedNote(2, 'red', '這一段把「紙的紋理」寫成了主角——紙不是容器，是內容本身。')

      // 收尾：回第一章（阅读场景从书首起拍），标记完成（KEEPALIVE 下 app 不退）
      await container.render.goToChapter(0)
      await wait(800)
      console.log(`[TUREAD-TEST-OK] demo-seeded notes=3 book=${edition.metadata.title}`)
    } catch (err) {
      console.error(`[TUREAD-TEST-FAIL] demo 探针失败：${(err as Error).message}`)
    }
  })()
}
