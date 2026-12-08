/* @test-asset
{
  "id": "probe.room-peer",
  "kind": "diagnostic",
  "target": [
    "client/src/renderer/src/AppShell.tsx",
    "client/src/core",
    "client/src/shared/probes.json"
  ],
  "proves": "Creates a resident real-server peer and reports readiness; does not prove full multiplayer UI behavior.",
  "excludes": "Legacy scenario only: does not prove all rendering states, real user gestures, visual design or absence of unobserved transition frames.",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "probe-room-peer",
  "review": "When the targeted interaction, legacy probe logic or reading engine changes.",
  "exit": "When the relevant requirement retires or a verified replacement covers the still-valid risks."
}
*/
import type { ServiceContainer } from '@core/container'
import { extToFormat, basename } from '@core/domain/format'
import type { BookRecord, ChatMessage, RoomMember } from '@core/domain/types'
import { beginRoomSession } from '../features/roomSession'
import type { FeatureHost } from '../features/types'

let autoRan = false
const DEFAULT_SERVER = 'http://127.0.0.1:8080'
const DEFAULT_NICK = 'bob'

export function runRoomPeer(container: ServiceContainer, host: FeatureHost): void {
  if (!window.turead.development || autoRan) return
  autoRan = true

  const say = (line: string): void => console.error(`[peer] ${line}`)
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  void (async () => {
    try {
      const serverUrl = window.turead.devServer || DEFAULT_SERVER
      const accessToken = window.turead.devAccess ?? ''
      const nick = (window.turead.devNick || DEFAULT_NICK).trim()
      const devBook = window.turead.devBook

      // ① 会话（成员 token 由 TUREAD_DEV_MEMBER_TOKEN 指定，见 wsNetAdapter）
      await container.net.connect({ serverUrl, accessToken, nickName: nick })
      const myId = await container.net.getMemberId()
      say(`已連上 ${serverUrl}，成員 token=${myId} 昵稱=${nick}`)

      // ② 定房间：显式给 → 用它；否则取大厅里**最新创建**的一间
      const wanted = (window.turead.devRoom ?? '').trim().toLowerCase()
      let roomId = wanted
      if (!roomId) {
        const rooms = await container.room.listRooms()
        if (rooms.length === 0) throw new Error('大厅为空：请先在第一个 client 里建/进一间房')
        const newest = [...rooms].sort((a, b) => b.createdAt - a.createdAt)[0]
        roomId = newest.roomId
        say(`未指定房號 → 取大廳最新一間 ${roomId}（${newest.title || '—'}，${newest.memberCount} 人在內）`)
      }

      // ③ 本地书（可选）：导入后用**同一份文件**标定；没有/不匹配 → 退化为"无书成员"
      let book: BookRecord | null = null
      if (devBook) {
        try {
          const { currentId: libraryId } = await container.store.listLibraries()
          const buffer = await container.picker.readFile(devBook)
          const imported = await container.books.importBook(
            buffer,
            basename(devBook),
            extToFormat(devBook),
            devBook,
            libraryId
          )
          book = imported.edition
          say(`已導入本地書《${book.metadata.title}》（指紋 ${book.fingerprint.hash.slice(0, 8)}…）`)
        } catch (err) {
          say(`導入失敗（將以無書成員加入）：${(err as Error).message}`)
        }
      } else {
        say('未給 TUREAD_DEV_BOOK → 以**無書成員**加入（伺服器允許，見 api.md「room.join」）')
      }

      // ④ 进房（标定）；书不匹配时按服务端的"无书成员"路径重试
      let joined = await container.room.joinRoom(roomId, book, null)
      if (!joined.ok && joined.reason === 'book-mismatch' && book) {
        say(`書不匹配（本地指紋與房間 edition 不同）→ 以無書成員重試`)
        book = null
        joined = await container.room.joinRoom(roomId, book, null)
      }
      if (!joined.ok) throw new Error(`加入失敗：${joined.reason}`)
      const room = joined.room
      say(
        `已進房 ${room.roomId}：成員 ${room.members.length} 人 —— ` +
          room.members.map((m) => `${m.nickName}${m.isMe ? '(我)' : ''}`).join('、')
      )

      // ⑤ 共享会话态 + 打开阅读器：右抽屉出现「聊天」格（本轮功能的可见形态）
      beginRoomSession({
        roomId: room.roomId,
        editionId: book ? book.id : (room.bookId ?? ''),
        bookTitle: book?.metadata.title ?? `${room.roomId} 房間`
      })
      if (book) host.openReader(book.id)
      else host.navigate('room')

      // ⑥ 驻留：把房间事件打到日志（主进程会转发 error 级 → 我能读到），并对别人的消息自动应答
      let replies = 0
      container.room.on('presence-updated', (members: RoomMember[]) => {
        say(
          `成員快照（${members.length}）：` +
            members
              .map((m) => {
                const loc = m.location
                return `${m.nickName}${m.isMe ? '(我)' : ''}${loc ? `@第${Number(loc.chapterDocIndex) + 1}章 ${Math.round((loc.percentage ?? 0) * 100)}%` : '@無位置'}`
              })
              .join('、')
        )
      })
      container.room.on('location-updated', (loc, from) => {
        say(`位置：${from.nickName} → 第${Number(loc.chapterDocIndex) + 1}章 ${Math.round((loc.percentage ?? 0) * 100)}%`)
      })
      container.room.on('chat-message', (msg: ChatMessage) => {
        const mine = msg.member === myId
        say(`聊天${mine ? '(我)' : ''} ${msg.nick}：${msg.text}`)
        if (mine) return
        replies += 1
        void container.room
          .sendChat(`（${nick} 自動應答 #${replies}）收到：${msg.text.slice(0, 16)}`)
          .catch((err) => say(`應答失敗：${(err as Error).message}`))
      })
      container.room.on('system-message', (m) => say(`系統消息[${m.type}]：${m.text}`))

      await container.room.sendChat(`（${nick} 已進房 · 第二個 client${book ? '' : '（無書）'}）`)
      console.error(
        `[TUREAD-TEST-OK][room-peer] 第二個 client 已就位：room=${room.roomId} nick=${nick} ` +
          `book=${book ? book.metadata.title : '(無書成員)'} —— 之後持續駐留（keepalive）`
      )
    } catch (err) {
      console.error(`[TUREAD-TEST-FAIL] room-peer 失敗：${(err as Error).message}`)
    }
  })()
}
