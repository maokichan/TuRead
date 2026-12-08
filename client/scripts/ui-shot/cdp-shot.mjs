/* @test-asset
{
  "id": "diagnostic.cdp",
  "kind": "diagnostic",
  "target": [
    "client/src/main/index.ts"
  ],
  "proves": "人工许可后的单次截图取证；精确匹配目标，命令及总时限有界，结束断开连接",
  "excludes": "禁止远程 DOM 表达式及任意脚本；截图不提供自动业务验收；不会关闭用户已有应用",
  "lifecycle": "permanent",
  "trigger": "manual",
  "runner": "cdp-shot",
  "review": "视觉许可、目标选择、连接预算或退出机制变化时",
  "exit": "被同等许可及资源退出约束的人工取证工具替代时"
}
*/
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { requireVisualApproval } from '../../../ops/testing/access.mjs'

// Example: <port> <out.png> --visual-approval <existing human permission reference>
const args = process.argv.slice(2)
const approval = requireVisualApproval(args)
const [port, output] = args
if (!/^\d+$/.test(port ?? '') || !output?.endsWith('.png') || args.includes('--dom') || args[2] !== '--visual-approval' || args.length !== 4) {
  throw new Error('只接受 <port> <out.png> --visual-approval <许可来源与范围>；DOM 查询与任意脚本入口已关闭')
}
const WebSocket = createRequire(import.meta.url)('ws')
const pending = new Map()
let ws, sequence = 0
const controller = new AbortController()
const fail = (error) => {
  controller.abort(error)
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error) }
  pending.clear()
  ws?.terminate()
}
const deadline = setTimeout(() => fail(new Error('CDP 总时限 30s 已到')), 30000)
const call = (method, params = {}) => new Promise((resolve, reject) => {
  if (controller.signal.aborted) { reject(controller.signal.reason); return }
  const id = ++sequence
  const timer = setTimeout(() => {
    pending.delete(id)
    const error = new Error(`${method} 超过单步时限 5s`)
    reject(error); fail(error)
  }, 5000)
  pending.set(id, { resolve, reject, timer })
  ws.send(JSON.stringify({ id, method, params }), (error) => { if (error) fail(error) })
})
try {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
  if (!response.ok) throw new Error(`CDP discovery HTTP ${response.status}`)
  const targets = await response.json()
  const matches = targets.filter((target) => target.type === 'page' && target.url === 'http://localhost:5173/')
  if (matches.length !== 1) throw new Error('必须唯一命中已知主窗口；不回退到任意 page，不重试连接')
  const address = new URL(matches[0].webSocketDebuggerUrl)
  if (!['127.0.0.1', 'localhost'].includes(address.hostname) || address.port !== port) throw new Error('拒绝连接其他主机或端口')
  controller.signal.throwIfAborted()
  ws = new WebSocket(address, { perMessageDeflate: false, handshakeTimeout: 5000 })
  ws.on('error', fail)
  ws.on('close', () => fail(new Error('CDP connection closed')))
  ws.on('message', (raw) => {
    try {
      const message = JSON.parse(raw)
      const item = pending.get(message.id)
      if (!item) return
      clearTimeout(item.timer); pending.delete(message.id)
      if (message.error) item.reject(new Error(message.error.message))
      else item.resolve(message.result)
    } catch (error) { fail(error) }
  })
  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
  })
  await call('Page.bringToFront')
  const shot = await call('Page.captureScreenshot', { format: 'png' })
  await writeFile(output, Buffer.from(shot.data, 'base64'))
  await writeFile(`${output}.approval.json`, JSON.stringify({ reference: approval, target: matches[0].url, commands: 2, limitMs: 30000 }))
  console.log(JSON.stringify({ outcome: 'diagnostic', status: 'completed', artifact: output, visualApproval: approval }))
} catch (error) {
  console.error(String(error)); process.exitCode = 2
} finally {
  clearTimeout(deadline)
  fail(new Error('CDP session finished'))
}
