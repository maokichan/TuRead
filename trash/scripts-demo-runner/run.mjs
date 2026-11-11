/**
 * demo/run.mjs —— README 动图编排器（场景脚本 × CDP 截帧 × GIF 合成）。
 *
 * 用法：`node scripts/demo/run.mjs [--only s1|s2|s3] [--out <dir>] [--keep]`
 * 产物：`scripts/demo/out/<scene>.gif`（发版时手动跑一遍 → 上传 GitHub Release asset，
 * README 外链；仓库零体积——口径见 TODO「README 效果动图」）。
 *
 * 管线：生成自制样书（sample-book.mjs）→ 起独立 userData 的 dev 实例（TUREAD_DEV_PROBE=demo
 * 预置笔记 + TUREAD_DEV_CDP 调试口 + TUREAD_DEV_KEEPALIVE=1 保活）→ CDP 驱动真实 UI
 * （Input 域走真鼠标：悬停/点击；编排走宿主总线）→ 定时 Page.captureScreenshot（≈9fps）
 * → gifenc 合成（pngjs 解 RGBA）。信任级 = 不信任·待收编（见 scripts/README.md）。
 */
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSampleBook } from './sample-book.mjs'

const require = createRequire(import.meta.url)
const { GIFEncoder, quantize, applyPalette } = require('gifenc')
const { PNG } = require('pngjs')

// ————— 参数 —————
const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null
const keep = args.includes('--keep')
const outDir = resolve(argOf('out', join(fileURLToPath(import.meta.url), '..', 'out')))
const PORT = 9229
const FPS = 9 // GIF 上限 15fps 的安全档；delay = 1000/FPS

const clientRoot = resolve(fileURLToPath(import.meta.url), '..', '..', '..')
const tempRoot = mkdtempSync(join(tmpdir(), 'turead-demo-'))
const userData = join(tempRoot, 'userdata')
const bookPath = join(tempRoot, 'demo-book.epub') // ASCII 路径（中文路径经 env 会坑，见 ui-shot README）
mkdirSync(userData, { recursive: true })
mkdirSync(outDir, { recursive: true })
buildSampleBook(bookPath)

// ————— CDP 客户端（同 ui-shot/cdp-shot 的连接方式）—————
let ws = null
let seq = 0
const pending = new Map()
const call = (method, params = {}) =>
  new Promise((resolveP, rejectP) => {
    const id = ++seq
    pending.set(id, (m) => (m.error ? rejectP(new Error(m.error.message)) : resolveP(m.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function connectCdp(port, timeoutMs = 150000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((t) => t.type === 'page' && !/devtools|style-gallery/.test(t.url))
      if (page) {
        await new Promise((resolveP, rejectP) => {
          ws = new (require('ws'))(page.webSocketDebuggerUrl, { perMessageDeflate: false })
          ws.on('open', resolveP)
          ws.on('error', rejectP)
        })
        ws.on('message', (raw) => {
          const m = JSON.parse(raw)
          if (m.id && pending.has(m.id)) {
            pending.get(m.id)(m)
            pending.delete(m.id)
          }
        })
        await call('Runtime.enable')
        await call('Page.enable')
        return
      }
    } catch {
      /* 实例还没起：vite 冷启动要编译，轮询到超时为止 */
    }
    await wait(1000)
  }
  throw new Error(`CDP ${port} 等待超时`)
}

/** 页面内求值（awaitPromise：可直接 await 宿主总线的异步调用） */
const evalJs = async (expression) => {
  const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  }
  return r.result?.value
}

/** 等表达式为真（编排的主同步手段） */
const waitFor = async (expression, timeoutMs = 20000, every = 250) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await evalJs(expression)) return
    await wait(every)
  }
  throw new Error(`等待超时：${expression}`)
}

/** 元素中心坐标（CSS px = Input 域坐标系） */
const rectOf = async (js) => {
  const r = await evalJs(
    `(() => { const el = ${js}; if (!el) return null; const b = el.getBoundingClientRect();
     return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`
  )
  if (!r) throw new Error(`元素不在场：${js}`)
  return r
}

/** 真鼠标路径：move → down → up（悬停显影这些视觉只有真实事件才有） */
const mouse = async (x, y, { click = false, dbl = false } = {}) => {
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
  await wait(120)
  if (!click) return
  const press = (type, n) =>
    call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: n })
  await press('mousePressed', 1)
  await wait(60)
  await press('mouseReleased', 1)
  if (dbl) {
    await wait(120)
    await press('mousePressed', 2)
    await wait(60)
    await press('mouseReleased', 2)
  }
}

const clickAt = (x, y, dbl = false) => mouse(x, y, { click: true, dbl })
const clickEl = async (js, dbl = false) => {
  const r = await rectOf(js)
  await clickAt(r.x, r.y, dbl)
}
const hoverEl = async (js) => {
  const r = await rectOf(js)
  await mouse(r.x, r.y)
}
const pressKey = async (key, code) => {
  await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: 0 })
  await wait(40)
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: 0 })
}
/** 带修饰键的按键（palette：Ctrl+Shift+P → modifiers = Ctrl(2)|Shift(8)） */
const pressKeyWithMods = async (key, code, modifiers) => {
  await call('Input.dispatchKeyEvent', {
    type: 'rawKeyDown', key, code, modifiers, windowsVirtualKeyCode: 0
  })
  await wait(40)
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: 0 })
}

// ————— 截帧 + 合成 —————
let frames = []
let recording = false
async function recordLoop() {
  while (recording) {
    try {
      const shot = await call('Page.captureScreenshot', { format: 'png' })
      frames.push({ png: Buffer.from(shot.data, 'base64'), at: Date.now() })
    } catch (err) {
      console.warn('[demo] 截帧失败（跳过）：', err.message)
    }
    await wait(Math.round(1000 / FPS))
  }
}
const startRecording = () => {
  frames = []
  recording = true
  void recordLoop()
}
const stopRecording = () => {
  recording = false
  if (frames.length === 0) throw new Error('录制 0 帧（ws/compositor 异常——查 [app] 日志）')
  return frames
}

function encodeGif(frameList, outFile) {
  if (frameList.length === 0) throw new Error('没有帧可编码')
  // 帧方差校验（屏外节流哨兵）：只抓"compositor 全停"（所有帧雷同）。场景首尾的合法
  // 静读段会产生大量相同帧（3 唯一/18 帧的笔记轴是正常片）——不判比例，只判全同。
  const uniq = new Set(frameList.map((f) => f.png.toString('base64').slice(-256)))
  if (uniq.size < 2) {
    throw new Error(`帧方差过低（唯一 ${uniq.size}/${frameList.length}）——compositor 没出帧（尸帧）`)
  }
  const enc = GIFEncoder()
  let prev = frameList[0].at
  for (const f of frameList) {
    const delay = Math.max(40, Math.min(400, f.at - prev))
    prev = f.at
    const png = PNG.sync.read(f.png)
    const data = new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength)
    const palette = quantize(data, 128)
    const index = applyPalette(data, palette)
    enc.writeFrame(index, png.width, png.height, { palette, delay })
  }
  enc.finish()
  writeFileSync(outFile, enc.bytes())
  const kb = Math.round(enc.bytes().length / 1024)
  console.log(`[demo] ${outFile}（${frameList.length} 帧 / 唯一 ${uniq.size} / ${kb} KB）`)
}

// ————— 场景就绪判定 —————
// ⚠ 功能组件常驻挂载 + display:none：隐藏域的虚拟列表/网格不渲染条目——
// 「瓦片/卡片在场」必须发生在**该功能被真实激活之后**（先点导航再等待）
const READY_LIB = `Boolean(document.querySelector('[data-book-id]'))`
const READY_READER = `Boolean(document.getElementById('page-area')?.offsetParent)`

const sceneFocusStage = async () => {
  // 聚焦舞台：功能组件常驻挂载 + display:none → 隐藏时虚拟网格渲染 0 个瓦片，
  // 必须先真点「書」导航把书库**激活**，瓦片才进 DOM。悬停 → 单击详情 → 舞台浮起
  // → 点雕塑卡进阅读（雕塑卡 aria-label 在落定后才出现 = 天然就绪标记）
  await clickEl(`document.querySelector('button.feature-nav[aria-label="书架"]')`)
  await waitFor(READY_LIB, 10000)
  await wait(600)
  startRecording()
  await hoverEl(`document.querySelector('[data-book-id]')`)
  await wait(700)
  await clickEl(`document.querySelector('[data-book-id]')`)
  await waitFor(`Boolean(document.querySelector('button[aria-label^="打開《"]'))`, 8000)
  await wait(1600)
  await clickEl(`document.querySelector('button[aria-label^="打開《"]')`)
  await waitFor(READY_READER, 8000).catch(() => {})
  await wait(1000)
  return stopRecording()
}

const sceneImmersiveReading = async () => {
  // 沉浸式阅读：正文静读 → 「卡」呼出卡片页 → 页签切到筆記再回參數 → Esc 收回
  await waitFor(READY_READER)
  await wait(1500)
  startRecording()
  await wait(900)
  await hoverEl(`document.querySelector('.card-corner')`)
  await wait(500)
  await clickEl(`document.querySelector('.card-corner')`)
  await waitFor(`Boolean(document.querySelector('.rail-card'))`, 8000)
  await wait(1100)
  const tab = (label) =>
    `Array.from(document.querySelectorAll('.rail-tabs__tab')).find(b => b.textContent.includes('${label}'))`
  await clickEl(tab('筆記'))
  await wait(1300)
  await clickEl(tab('參數'))
  await wait(1000)
  // 收卡片用「`」（卡片页总开关）——**不能用 Esc**：单标签下 Esc = 关标签回书库（退出阅读）
  await pressKey('`', 'Backquote')
  await waitFor(`!document.querySelector('.rail-card')`, 8000).catch(() => {})
  await wait(900)
  return stopRecording()
}

const sceneNotesAxis = async () => {
  // 书籍笔记轴：直接点「筆記」导航（隐藏态没有卡片流）→ 卡片流 → 点首卡进轴视图
  //（书封 + 该书全部笔记落轴；轴侧栏的封面 img = 全场唯一 aside，作就绪标记）
  await clickEl(`document.querySelector('button.feature-nav[aria-label="筆記"]')`)
  await waitFor(`Boolean(document.querySelector('.note-flow__item'))`, 15000)
  await wait(800)
  startRecording()
  await hoverEl(`document.querySelector('.note-flow__item')`)
  await wait(600)
  await clickEl(`document.querySelector('.note-flow__item')`)
  // 轴视图无稳定轻量标记（样式全是 tailwind 原子类）——按固定过渡时长收帧，
  // 转换全程入镜；点没点对看 GIF 即知（产物可再生，不为验收写一次性别针）
  await wait(2600)
  return stopRecording()
}

const sceneThemeSwitch = async () => {
  // 主题状态切换：回阅读器（点标签条上开着的书）→ 命令面板（Ctrl+Shift+P）→ 四主题轮切
  await clickEl(`document.querySelector('.tag-cell')`)
  await waitFor(READY_READER)
  await wait(800)
  startRecording()
  const pickTheme = async (label, expectTheme) => {
    await pressKeyWithMods('p', 'KeyP', 10) // Ctrl(2)+Shift(8)
    // ⚠ 搜索必须限定在 .command-palette 内：设置页也有「羊皮紙」取向按钮（隐藏域仍在
    //   DOM 且序靠前），全页 .find 会抓到 display:none 的它——点了不报错也不切主题
    await waitFor(
      `Boolean([...document.querySelectorAll('.command-palette button')].some(b => b.textContent.includes('${label}')))`,
      6000
    )
    // 面板项用 el.click()（React onClick 不挑可信事件）——比坐标点击稳（列表重排不脆）
    await evalJs(`[...document.querySelectorAll('.command-palette button')].find(b => b.textContent.includes('${label}')).click()`)
    await waitFor(`document.documentElement.getAttribute('data-theme') === '${expectTheme}'`, 6000)
    await wait(900)
  }
  await pickTheme('羊皮紙', 'sepia-light')
  await pickTheme('純色', 'dark')
  await pickTheme('羊皮紙·深', 'sepia-dark')
  await pickTheme('純色·淺', 'light')
  await wait(600)
  return stopRecording()
}

const SCENES = {
  s1: ['focus-stage', sceneFocusStage],
  s2: ['immersive-reading', sceneImmersiveReading],
  s3: ['notes-axis', sceneNotesAxis],
  s4: ['theme-switch', sceneThemeSwitch]
}

// ————— 实例生命周期 —————
let electronShell = null
async function launchApp() {
  electronShell = spawn('npm', ['run', 'dev'], {
    cwd: clientRoot,
    env: {
      ...process.env,
      TUREAD_USER_DATA: userData, // 独立 userData（⚠ 绝对路径，见 ui-shot README 已知坑）
      TUREAD_DEV_BOOK: bookPath,
      TUREAD_DEV_PROBE: 'demo',
      TUREAD_DEV_CDP: String(PORT),
      TUREAD_DEV_OFFSCREEN: '1', // 屏外拍摄（main 门控：挪窗 + 关遮蔽节流）——桌面零打扰
      TUREAD_DEV_KEEPALIVE: '1'
    },
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  electronShell.stdout.on('data', (d) => {
    const s = String(d)
    if (/TUREAD-TEST|error|Error/i.test(s)) process.stdout.write(`[app] ${s}`)
  })
  electronShell.stderr.on('data', (d) => process.stderr.write(`[app] ${d}`))
  await connectCdp(PORT)
  await waitFor(`Boolean(window.turead)`, 60000)
}

async function killApp() {
  if (!electronShell) return
  if (process.platform === 'win32') {
    // npm(shell) 的子进程树一并终止（electron + vite）
    await new Promise((r) => {
      const t = spawn('taskkill', ['/pid', String(electronShell.pid), '/T', '/F'], { shell: true })
      t.on('exit', r)
      t.on('error', r)
    })
  } else {
    electronShell.kill('SIGTERM')
  }
  electronShell = null
  await wait(800)
}

// ————— 主流程 —————
const run = async () => {
  const picked = only ? [only] : Object.keys(SCENES)
  for (const key of picked) {
    if (!SCENES[key]) throw new Error(`未知场景：${key}（可选 s1|s2|s3）`)
  }
  console.log(`[demo] 样书：${bookPath}\n[demo] userData：${userData}`)
  await launchApp()

  // demo 探针完成标记（KEEPALIVE 下 app 不退；标记本身即"种子就绪"信号）
  let seeded = false
  electronShell.stdout.on('data', (d) => {
    if (String(d).includes('demo-seeded')) seeded = true
  })
  const seedDeadline = Date.now() + 90000
  while (!seeded && Date.now() < seedDeadline) await wait(500)
  if (!seeded) throw new Error('demo 探针 90s 未完成（看 [app] 输出定位）')
  await wait(1000)

  for (const key of picked) {
    const [name, fn] = SCENES[key]
    console.log(`[demo] 场景 ${key} → ${name}`)
    const list = await fn()
    encodeGif(list, join(outDir, `${name}.gif`))
    // 末帧 PNG：编排器自己留证（内容对不对，看图即知）
    writeFileSync(join(outDir, `${name}-last.png`), list[list.length - 1].png)
    await wait(500)
  }
  await killApp()
  if (!keep) {
    try {
      rmSync(tempRoot, { recursive: true, force: true })
    } catch { /* Windows 句柄延迟：留给 --keep 场景手工清 */ }
  }
  console.log('[demo] 完成')
  process.exit(0)
}

run().catch(async (err) => {
  console.error('[demo] 失败：', err.message)
  await killApp().catch(() => {})
  process.exit(1)
})
