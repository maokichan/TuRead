/**
 * ui-shot/dom.mjs —— CDP DOM 真相查询（PrintWindow 抓到陈旧帧时的兜底手段）。
 * 用法：TUREAD_DEV_CDP=9223 起 dev 后，`node scripts/ui-shot/dom.mjs 9223 '<js 表达式>'`
 * 表达式在主窗口页面里 eval，结果 JSON 打到 stdout（Electron stdout 抓不到 → 走 Node）。
 *
 * 已知坑（与 cdp-shot.mjs 同款）：target 选择须精确匹配主窗口 URL（first-match 会选中
 * 隐藏的 TuRead Parse 窗口）；ws 必须带 error/超时处理（否则握手卡住 = 进程无限挂起）。
 * evaluate 不依赖合成器出帧 → 无需 bringToFront。
 */
import { createRequire } from 'node:module'

const port = process.argv[2] ?? '9223'
const expr = process.argv[3] ?? 'document.title'

const MAIN_URL = 'http://localhost:5173/'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page =
  list.find((t) => t.type === 'page' && t.url === MAIN_URL) ??
  list.find((t) => t.type === 'page' && !/devtools|style-gallery|parse\.html/.test(t.url))
if (!page) {
  console.error('no page target; targets =', list.map((t) => `${t.type}:${t.url}`).join(' | '))
  process.exit(1)
}

const require = createRequire(import.meta.url)
const WebSocket = require('ws')
const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false })

const send = (id, method, params) => ws.send(JSON.stringify({ id, method, params }))
const once = (id) =>
  new Promise((resolve, reject) => {
    const onMsg = (raw) => {
      const m = JSON.parse(raw)
      if (m.id === id) {
        ws.off('message', onMsg)
        if (m.error) reject(new Error(m.error.message))
        else resolve(m.result)
      }
    }
    ws.on('message', onMsg)
  })

ws.on('open', () => {
  send(1, 'Runtime.enable', {})
  send(2, 'Runtime.evaluate', {
    expression: expr,
    returnByValue: true,
    awaitPromise: true
  })
  once(2)
    .then((r) => {
      console.log(JSON.stringify(r.result?.value ?? r, null, 2))
      ws.close()
      process.exit(0)
    })
    .catch((e) => {
      console.error('eval failed:', e.message)
      process.exit(1)
    })
})
ws.on('error', (e) => {
  console.error('ws error:', e.message ?? String(e))
  process.exit(1)
})
// 握手/响应卡住的防护（总超时）
setTimeout(() => {
  console.error('dom.mjs 总超时（30s）——目标无响应，检查实例是否存活/连接被占用')
  process.exit(2)
}, 30000)
