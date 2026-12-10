/* @test-asset
{
  "id": "probe.library",
  "kind": "regression",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/core",
    "client/src/shared/probes.json"
  ],
  "proves": "Checks single library, multiple memberships, missing-book search, fingerprint recovery and note read models through actual IPC and SQLite.",
  "excludes": "Does not prove source-dialog gestures, file-picker interaction, layout or visual design; organization migration is covered separately.",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "probe-library",
  "review": "When the targeted interaction, legacy probe logic or reading engine changes.",
  "exit": "When the relevant requirement retires or a verified replacement covers the still-valid risks."
}
*/
import type { ServiceContainer } from '@core/container'
import { extToFormat } from '@core/domain/format'
import { anchorStrengthOf } from '@core/domain/anchor'
import type { Note } from '@core/domain/types'
import type { FeatureHost } from '../features/types'

let autoRan = false

export function runLibraryProbe(container: ServiceContainer, host: FeatureHost): void {
  if (!window.turead.development || autoRan) return
  autoRan = true

  void (async () => {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const ok = (msg: string): void => console.log(`[TUREAD-TEST-OK][library] ${msg}`)
    let failed = false
    const assert = (cond: boolean, what: string): void => {
      console.error(`[probe] ${cond ? 'PASS' : 'FAIL'} ${what}`)
      if (!cond) failed = true
    }
    /**
     * 某库的收录数（v0.4.0 的"书单"口径）：`books.listAll()` 是**全部被收录的 edition**（跨库去重），
     * 不能回答"这个库里有几本"；`listItemsAtLevel` 只给一层。故整库计数走 `holdings`。
     */
    const holdingCount = async (libraryId: string): Promise<number> =>
      (await container.store.listHoldings(libraryId)).length
    try {
      const devBook = window.turead.devBook
      if (!devBook) throw new Error('library 探针需要 TUREAD_DEV_BOOK 指向任意电子书')

      // ① 默认库：先导入 devBook（含库注册表读取，验证默认库可用）
      const base = await container.store.listLibraries()
      assert(base.libraries.length === 1, `初始只有默认库（${base.libraries.length} 个）`)
      const buffer = await container.picker.readFile(devBook)
      const first = await container.books.importBook(
        buffer,
        devBook.split(/[\\/]/).pop() ?? devBook,
        extToFormat(devBook),
        devBook,
        base.currentId
      )
      const before = await holdingCount(base.currentId)
      assert(before > 0, `默认库收录非空（实际 ${before}，迁移链路验证）`)

      const a = await container.store.createContainer({ libraryId:base.currentId, parentId:null, name:'探針甲' })
      const b = await container.store.createContainer({ libraryId:base.currentId, parentId:null, name:'探針乙' })
      await container.store.addContainerBook(first.edition.id,base.currentId,a.id)
      await container.store.addContainerBook(first.edition.id,base.currentId,b.id)
      assert((await container.store.listItemsAtLevel({libraryId:base.currentId,containerId:a.id})).length===1,'同書在書箱甲')
      assert((await container.store.listItemsAtLevel({libraryId:base.currentId,containerId:b.id})).length===1,'同書在書箱乙')
      await container.store.removeContainerBook(a.id,first.edition.id)
      assert((await container.store.listItemsAtLevel({libraryId:base.currentId,containerId:b.id})).length===1,'移除甲引用不影響乙')
      await container.store.setBookFileMissing(devBook,true)
      assert((await container.store.searchHoldings(base.currentId,first.edition.metadata.title)).length>0,'缺失書仍可檢索')
      assert((await container.store.listItemsAtLevel({libraryId:base.currentId,scope:'missing'})).length>0,'無可用文件視圖保留條目')
      await container.books.restoreFile(buffer,devBook,first.edition.id)
      assert((await container.books.get(first.edition.id))?.fileUnavailable===false,'重新定位恢復原書')
      await container.store.removeContainer(a.id)
      await container.store.removeContainer(b.id)
      const final = await container.store.listLibraries()
      assert(final.libraries.length===1,'全程只有一個個人書庫')

      // ⑥ 笔记/划线全链路（2026-09-14 阶段 2）：渲染层 → IPC → 主进程 → SQLite → 读回。
      //    重点验**锚点落库往返**（Fragment 逐字节 + excerpt/prefix 投影不脱节）与**重锚一致性**，
      //    这两处错了表现为"高亮跳到别处"，肉眼极难定位，故钉在探针里。
      //    ⚠ v0.4.0：笔记挂 **edition**（`Note.editionId`），不再挂"某库里的书"——
      //    故这里从**收录**取 editionId（收录关系是库内的，内容身份是全局的）。
      const noteHolding = (await container.store.listHoldings(base.currentId))[0]
      if (!noteHolding) throw new Error('默认库没有收录，笔记链路断言无法进行')
      const noteEditionId = noteHolding.editionId
      const mkNote = (
        chapter: number,
        progression: number,
        exact: string,
        frag: string | null
      ): Note => ({
        id: crypto.randomUUID(),
        editionId: noteEditionId,
        kind: 'highlight',
        anchor: {
          norm: {
            chapterIndex: chapter,
            progression,
            quote: { exact, prefix: '前文', suffix: '後文' }
          },
          fragment: frag ? { engine: 'kookit-rangy', key: frag } : null
        },
        color: 'yellow',
        body: '',
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
      const n1 = mkNote(0, 0.1, '第一章的划线原文', '{"start":1,"end":9}')
      const n2 = mkNote(2, 0.5, '第三章的划线原文', '{"start":20,"end":30}')
      const nWeak = mkNote(1, 0.9, '弱锚点原文（无引擎载荷）', null)
      await container.store.addNote(n1)
      await container.store.addNote(n2)
      await container.store.addNote(nWeak)
      const allNotes = await container.store.listNotes(noteEditionId)
      assert(allNotes.length === 3, `笔记落库 3 条（实际 ${allNotes.length}）`)
      assert(
        allNotes.map((n) => n.anchor.norm.chapterIndex).join(',') === '0,1,2',
        `listNotes 按阅读序（章序）返回：${allNotes.map((n) => n.anchor.norm.chapterIndex).join(',')}`
      )
      const onlyCh0 = await container.store.listNotes(noteEditionId, 0)
      assert(
        onlyCh0.length === 1 && onlyCh0[0].id === n1.id,
        `按章过滤只取该节（实际 ${onlyCh0.length}）`
      )
      const r1 = allNotes.find((n) => n.id === n1.id)!
      assert(anchorStrengthOf(r1.anchor) === 'strong', 'Fragment 往返后仍是强锚点')
      assert(
        r1.anchor.fragment?.key === '{"start":1,"end":9}',
        'anchor_key 往返逐字节一致（引号/花括号未被转义破坏）'
      )
      assert(r1.anchor.norm.quote.exact === '第一章的划线原文', 'excerpt 列装回 quote.exact')
      assert(r1.anchor.norm.quote.prefix === '前文', 'anchor_hint 的 prefix 装回')
      const rWeak = allNotes.find((n) => n.id === nWeak.id)!
      assert(anchorStrengthOf(rWeak.anchor) === 'weak', '无载荷笔记降级为弱锚点（不抛错）')
      assert(rWeak.anchor.norm.quote.exact !== '', '弱锚点仍保留原文（供 remeasure）')

      // ⑥b 更新：批注正文/颜色 + updatedAt 由存储层统一盖戳
      const beforeUpdate = r1.updatedAt
      await wait(5)
      await container.store.updateNote(n1.id, { body: '我的批注', color: 'red' })
      const r1b = (await container.store.listNotes(noteEditionId, 0))[0]
      assert(r1b.body === '我的批注', '批注正文可更新（kookit 侧须按字符串传，不再被丢）')
      assert(r1b.color === 'red', '颜色可更新（存语义名，非 hex）')
      assert(r1b.updatedAt > beforeUpdate, 'updatedAt 由存储层自动盖戳')

      // ⑥e 读模型（跨书管理，v0.4.2）：body 判据 / 子串 / 通配符转义 / 同口径计数 / 库作用域 / 分页
      // ⚠ 关键一条：n1 的 `kind` 仍是 'highlight'，但它**有 body** —— 用户 2026-09-16 定：
      //   "画完线后补 body，那这就是批注，很显然"。所以它必须被算作**批注**：
      //   判据是 `body` 是否为空，**不是 `kind`**。
      const allCross = await container.store.listAllNotes({ editionId: noteEditionId })
      assert(allCross.length === 3, `跨书读模型取到 3 条（实际 ${allCross.length}）`)
      assert(allCross[0].note.id === n1.id, '默认排序 = updated 倒序（刚改过的那条在最前）')
      assert(
        allCross[0].editionTitle !== '' && String(allCross[0].editionFormat).length > 0,
        '展示投影齐备（书名 + 格式）'
      )
      const annotated = await container.store.listAllNotes({ editionId: noteEditionId, hasBody: true })
      assert(
        annotated.length === 1 &&
          annotated[0].note.id === n1.id &&
          annotated[0].note.kind === 'highlight',
        `「批注」判据是 body 而非 kind（kind=highlight 但补过 body 的必须算批注；实际 ${annotated.length} 条）`
      )
      const plainCount = await container.store.countAllNotes({
        editionId: noteEditionId,
        hasBody: false
      })
      assert(plainCount === 2, `「划线」= body 为空（实际 ${plainCount} 条）`)
      const byExcerpt = await container.store.listAllNotes({ editionId: noteEditionId, text: '第三章' })
      assert(byExcerpt.length === 1 && byExcerpt[0].note.id === n2.id, '关键词命中摘录')
      const byBody = await container.store.listAllNotes({ editionId: noteEditionId, text: '批注' })
      assert(byBody.length === 1 && byBody[0].note.id === n1.id, '关键词也命中批注正文（不只摘录）')
      const wildcard = await container.store.countAllNotes({ editionId: noteEditionId, text: '%' })
      assert(wildcard === 0, `LIKE 通配符已转义（搜 "%" 不该匹配一切；实际 ${wildcard} 条）`)
      assert(
        (await container.store.countAllNotes({ editionId: noteEditionId })) === allCross.length,
        '计数与列表同口径一致'
      )
      const page1 = await container.store.listAllNotes({ editionId: noteEditionId, limit: 2 })
      const page2 = await container.store.listAllNotes({
        editionId: noteEditionId,
        limit: 2,
        offset: 2
      })
      assert(
        page1.length === 2 && page2.length === 1,
        `分页 limit=2 → 2 + 1（实际 ${page1.length} + ${page2.length}）`
      )
      // 库作用域：笔记挂 edition、**不挂库** → "某库的笔记"是**查询口径**（经 holdings 的 EXISTS）
      assert(
        (await container.store.countAllNotes({ libraryId: 'no-such-library' })) === 0,
        '不存在的库作用域 → 0 条（EXISTS 过滤生效）'
      )
      const libNames = allCross[0].libraryNames
      assert(libNames.length > 0, `展示投影含收录库名（实际 ${libNames.join('/')}）`)
      const libsNow = await container.store.listLibraries()
      const ownerLib = libsNow.libraries.find((l) => l.name === libNames[0])!
      const scoped = await container.store.countAllNotes({
        libraryId: ownerLib.id,
        editionId: noteEditionId
      })
      assert(scoped === 3, `按"收录了该 edition 的库"筛选 = 3 条（库=${ownerLib.name}，实际 ${scoped}）`)
      console.log(
        `[probe:library] 笔记读模型 OK：body 判据（kind=highlight 也按批注算）/ 子串（含批注正文）/ 通配符转义 / ` +
          `同口径计数 / 分页 / 库作用域（经 holdings，收录库=${libNames.join('/')}）`
      )

      // ⑥c 重锚：chapter_index/anchor_key/anchor_hint + excerpt **必须一起**改（投影不脱节）
      await container.store.updateNote(n1.id, {
        anchor: {
          norm: {
            chapterIndex: 1,
            progression: 0.25,
            quote: { exact: '重锚後的原文', prefix: '新前', suffix: '新後' }
          },
          fragment: { engine: 'kookit-rangy', key: '{"start":99,"end":120}' }
        }
      })
      const re = (await container.store.listNotes(noteEditionId, 1)).find((n) => n.id === n1.id)!
      assert(re.anchor.norm.chapterIndex === 1, '重锚后章节列已更新')
      assert(re.anchor.fragment?.key === '{"start":99,"end":120}', '重锚后 anchor_key 已更新')
      assert(re.anchor.norm.quote.exact === '重锚後的原文', '重锚后 excerpt 同步（投影不脱节）')
      assert(re.anchor.norm.quote.prefix === '新前', '重锚后 anchor_hint 同步')
      assert(
        (await container.store.listNotes(noteEditionId, 0)).length === 0,
        '旧章已无该笔记（无残影）'
      )

      // ⑥d 删除 + 清理
      await container.store.removeNote(n2.id)
      assert((await container.store.listNotes(noteEditionId)).length === 2, '删除后剩 2 条')
      await container.store.removeNote(nWeak.id)
      await container.store.removeNote(n1.id)
      assert((await container.store.listNotes(noteEditionId)).length === 0, '笔记断言清理干净')

      if (failed) throw new Error('存在 FAIL 断言')
      ok('單書庫、多重書箱引用、缺失檢索、原身份恢復與筆記 IPC 往返通過')
      host.pushLog(`library 探针通过：${final.libraries.length} 个书库`)
    } catch (err) {
      console.log(`[TUREAD-TEST-FAIL][library] ${(err as Error).message}`)
    }
  })()
}
