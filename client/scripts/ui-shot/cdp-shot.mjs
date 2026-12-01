/* @test-asset
{
  "id": "diagnostic.cdp",
  "kind": "diagnostic",
  "target": [
    "client/src/main/index.ts"
  ],
  "proves": "对指定主窗口执行 CDP 取证和可选表达式",
  "excludes": "取证工具不自带业务断言；需要既有 CDP 端口，可能将窗口置前",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "cdp-shot",
  "review": "对应要求、被测接口、执行环境或替身契约变化时",
  "exit": "对应要求取消、对象退役或被可靠检查替代时"
}
*/
/**
 * ui-shot/cdp-shot.mjs —— CDP 直接截图与 DOM 查询（PrintWindow 等桌面抓取已退役）。
 * 用法：
 * - 截图：`node scripts/ui-shot/cdp-shot.mjs <port> <out.png> [preJs]`
 * - DOM 查询：`node scripts/ui-shot/cdp-shot.mjs <port> --dom <js 表达式>`（打印 JSON，不拉前台）
 *
 * 已知坑（都踩过，见 scripts/README.md 本条目）：
 * - **target 选择**：first-match 会选中隐藏的离屏解析窗口（TuRead Parse，parse.html）——
 *   必须精确匹配主窗口 URL（dev = http://localhost:5173/）。
 * - **captureScreenshot 需要合成器出帧**：后台/被遮挡窗口会无限干等——截图模式先 `Page.bringToFront`
 *   再截（或启动带 `TUREAD_DEV_OFFSCREEN=1`）；`--dom` 模式无需合成器出帧。
 * - **ws 必须带 error/close/总超时**，否则握手卡住 = 进程无限挂起。
 * - 截图像素 = 物理像素（×devicePixelRatio，如 1.25），与 CSS 坐标是**两套空间**。
 */
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'

const port = process.argv[2] ?? '9223'
const domMode = process.argv[3] === '--dom'
const domExpr = domMode ? (process.argv[4] ?? 'document.title') : null
const out = domMode ? null : (process.argv[3] ?? 'cdp-shot.png')
const preJs = domMode ? null : process.argv[4]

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
let seq = 0
const pending = new Map()
ws.on('message', (raw) => {
  const m = JSON.parse(raw)
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
  }
})
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })

ws.on('open', async () => {
  try {
    await call('Runtime.enable')
    if (domMode) {
      const r = await call('Runtime.evaluate', { expression: domExpr, returnByValue: true, awaitPromise: true })
      if (r.exceptionDetails) {
        console.error('dom exception:', JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
        process.exit(1)
      }
      console.log(JSON.stringify(r.result?.value ?? r, null, 2))
      ws.close()
      process.exit(0)
    }
    if (preJs) {
      const r = await call('Runtime.evaluate', { expression: preJs, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) console.error('pre-js exception:', JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
    }
    await new Promise((r) => setTimeout(r, 400))
    // 后台/被遮挡窗口合成器不出帧 → captureScreenshot 无限干等；先拉前台再截
    await call('Page.bringToFront', {})
    await new Promise((r) => setTimeout(r, 400))
    const shot = await call('Page.captureScreenshot', { format: 'png' })
    writeFileSync(out, Buffer.from(shot.data, 'base64'))
    console.log(`saved ${out}`)
    ws.close()
    process.exit(0)
  } catch (e) {
    console.error('failed:', e.message)
    process.exit(1)
  }
})
ws.on('error', (e) => {
  console.error('ws error:', e.message ?? String(e))
  process.exit(1)
})
// 握手/响应卡住的防护（总超时；此前无超时 = 进程无限挂起）
setTimeout(() => {
  console.error('cdp-shot 总超时（30s）——目标无响应，检查实例是否存活/连接被占用')
  process.exit(2)
}, 30000)
