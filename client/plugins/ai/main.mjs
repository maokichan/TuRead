// 問 —— AI 共读插件（契约 = client/plugins/PLUGINS.md；功能 = TODO「插件系统与 AI 共读」组）。
//
// v0.5.0（插件系统 v2 沙箱迁移，决策笔记 2026-11-12-plugin-system-v2）：manifest 升
//   contract 2 + 能力声明 [net, storage, secrets, reader, notes.read]；**样式通道归插件**——
//   .plugin-ai-* 层从宿主 styles.css 原样搬入本插件 styles.css（token 与 .text-action 公共层
//   由宿主注入帧内，随主题推送）；运行容器从宿主同源改为沙箱 iframe（api 经宿主信关，
//   能力门强制——插件代码视角零变化：activate(api) / mount(el, ctx) 形状不变）。
//
// v0.6.0（AI 解析注释最小闭环，用户裁定并入問）：头部「解析本書筆記」——api.notes.list
//   （notes.read，当前书）→ 【筆記】结构化信封（序号/章号/『原文』/批註，条数与字段截断护上下文）
//   → 流式解析落当前会话（对话跨书持久=换书不换对话；笔记上下文随发送时的书）。发送主链路
//   sendMessage 抽出共用（composer 与解析同一条流式/持久化路径）；系统提示声明【筆記】区块。
//
// v0.4.1：流式渲染节流（rAF 批量落字）+ 引用键上移竖排 + chip 瘦身。
// v0.4.0（用户定三件）：① **流式传输 + 思维链显示**——api.net.stream（契约 v1.1 增补）走
//   OpenAI 兼容 SSE，delta.reasoning_content 进可折叠「思考過程」块（流式期展开、正文开始
//   收起，重放按已存折叠），delta.content 增量落字；宿主过旧无 stream 退非流式（体验降级
//   不炸）。② **消息语义对齐 Copilot**——用户 = 气泡、助手 = 直排；去掉用户名抬头，时间戳
//   在每条**末尾**。③ **回复字体 = 阅读正文字体**——正文在 kookit iframe 内不受宿主
//   --font-ui（源流明體，美观取向）影响，消息文字 font-family:initial 回到同一 UA 默认栈。
//
// v0.3.0：布局根因（宿主面板格 flex:1）+ 渲染循环重写（增量追加/贴底才跟随）+ 跳转出处账。
// v0.2.0（用户实锤 v0.1.x 面板不可用后的整体重做，设计参照 VSCode Copilot 侧栏手感 + LLM 对话
// 界面通行模式：会话历史列表 / composer 恒在底部 / 空态给能力提示与启动器）：
// - **多会话**：sessions 持久化（标题 = 首条用户消息截断；上限 30 条按更新时间裁），
//   「新對話」不再清空当前——旧会话自动进历史，**历史浮层**可切换/删除（本会话高亮）；
//   旧版单会话键 `conversation` 自动迁移为首个会话。
// v0.1.3：引用自动附着（Copilot 手感）——ctx.reader.onSelectionChanged 推式订阅，
//   塌陷不清 chip，新选区替换旧引用；「引用」图标键保留（覆盖先划选后开面板）。
// v0.1.2：提示词工程——用户消息结构化信封（【引用】/【用戶說】分离）、系统提示声明能力与格式。
// v0.1.0：能对话 + 上下文注入（书目两段式 + 每次请求附位置标注）+『』回引跳转。
//
// 纪律：零自创视觉语汇——颜色字号全部走本插件 styles.css（token 注入），代码里不写样式。

const DEFAULT_ENDPOINT = 'https://api.openai.com/v1'
const DEFAULT_MODEL = 'gpt-4o-mini'
const MAX_HISTORY = 400 // 单会话消息条数上限（超出丢最旧，防 storage 无限膨胀）
const MAX_SESSIONS = 30 // 会话条数上限（按 updatedAt 裁最旧）
const MAX_TOC_LINES = 300
const QUOTE_MAX = 1500 // 引用原文截断（护上下文）
const NOTES_MAX = 80 // 解析筆記的条数上限（防 storage 无界膨胀拖垮上下文）
const NOTE_EXCERPT_MAX = 200 // 单条划线原文截断
const NOTE_BODY_MAX = 600 // 单条批注正文截断
const TITLE_MAX = 18 // 会话标题 = 首条用户消息截断

/** 空会话的启动器（书打开时；NN/g"让用户知道能问什么"——点击填入输入框，不自动发送） */
const STARTERS = ['這一章在講什麼？', '用簡單的話解釋當前讀到的內容']

export function activate(api) {
  let sessions = [] // [{ id, title, messages, updatedAt }]；updatedAt 降序
  let activeId = null
  let usageTokens = 0
  let configured = false
  let pending = false

  const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`

  /** 当前会话（loadState 保证必有） */
  const session = () => sessions.find((s) => s.id === activeId) ?? sessions[0]
  /** 持久化（全量写：sessions 有界、activeSession 指针） */
  const persist = () => {
    void api.storage.set('sessions', sessions.slice(0, MAX_SESSIONS))
    void api.storage.set('activeSession', activeId)
  }
  /** 触碰会话（更新时间置顶 + 裁最旧，活动会话豁免） */
  const touch = (s) => {
    s.updatedAt = Date.now()
    sessions.sort((a, b) => b.updatedAt - a.updatedAt)
    if (sessions.length > MAX_SESSIONS) {
      const keep = new Set([activeId])
      sessions = sessions.filter((x, i) => i < MAX_SESSIONS || keep.has(x.id))
    }
  }

  api.register('panel', {
    id: 'chat',
    label: '問',
    title: 'AI 共讀',
    hideWhenInRoom: true, // 进房间时让位给房间聊天（用户定的互斥）
    mount(el, ctx) {
      let quote = null // 待发送的选区引用（{exact, chapterIndex}）；随消息发出即清——引用不进输入框
      // 被拒的选区签名：手动移除 / 已消费后，同一段选区不再被自动附着
      //（书里的选区往往还活着，正文里任何一次 mouseup 都会把手势重放一遍——没有这道闸，
      //  "取消引用"根本取消不掉，chip 会原地复活）
      let dismissed = null
      // 已引用原文的出处账：key = 折叠后的『』串，值 = {chapter 已知章号, raw 未折叠原文}。
      // 点引文跳回时用 raw 做全书搜索（折叠串匹配不到跨段引文）、带已知章号兜底落点
      const quoteChapters = new Map()

      const loadState = async () => {
        const [endpoint, model, rawSessions, rawActive, usage, legacy] = await Promise.all([
          api.storage.get('endpoint', DEFAULT_ENDPOINT),
          api.storage.get('model', DEFAULT_MODEL),
          api.storage.get('sessions', []),
          api.storage.get('activeSession', null),
          api.storage.get('usageTokens', 0),
          api.storage.get('conversation', null) // v0.1.x 单会话键：迁一次即退役
        ])
        usageTokens = Number(usage) || 0
        let list = Array.isArray(rawSessions)
          ? rawSessions.filter((s) => s && typeof s.id === 'string' && Array.isArray(s.messages))
          : []
        if (list.length === 0 && Array.isArray(legacy) && legacy.length > 0) {
          list = [
            {
              id: uid(),
              title: '舊對話',
              messages: legacy.slice(-MAX_HISTORY),
              updatedAt: Date.now()
            }
          ]
          void api.storage.set('conversation', null)
        }
        sessions = list
        activeId =
          typeof rawActive === 'string' && sessions.some((s) => s.id === rawActive)
            ? rawActive
            : (sessions[0]?.id ?? null)
        if (!activeId) {
          sessions.unshift({ id: uid(), title: '新對話', messages: [], updatedAt: Date.now() })
          activeId = sessions[0].id
        }
        try {
          await api.secrets.get('api-key')
          configured = true
        } catch {
          configured = false // 未设置密钥 → 首屏即配置表单
        }
        return { endpoint, model }
      }

      // ————— DOM 小工具（不引依赖；样式全在宿主 styles.css）—————
      const h = (tag, className, text) => {
        const node = document.createElement(tag)
        if (className) node.className = className
        if (text !== undefined) node.textContent = text
        return node
      }
      /** 图标（14px 线稿，同窗控的 svg stroke 家族；d = path data，可多条） */
      const icon = (size, ...ds) => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
        svg.setAttribute('width', String(size))
        svg.setAttribute('height', String(size))
        svg.setAttribute('viewBox', '0 0 14 14')
        svg.setAttribute('aria-hidden', 'true')
        for (const d of ds) {
          const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
          p.setAttribute('d', d)
          p.setAttribute('fill', 'none')
          p.setAttribute('stroke', 'currentColor')
          p.setAttribute('stroke-width', '1.2')
          svg.appendChild(p)
        }
        return svg
      }
      const ICONS = {
        history: ['M7 2.2a4.8 4.8 0 1 1-4.8 4.8', 'M7 4.4v2.8l2 1.4', 'M2.2 7 1 5.6m1.2 1.4L3.5 5.8'],
        plus: ['M7 2.5v9', 'M2.5 7h9'],
        settings: ['M2.2 4.6h9.6', 'M2.2 9.4h9.6'],
        send: ['M7 11.2V3', 'M3.6 6.4 7 3l3.4 3.4'],
        quote: ['M5.5 2.5H3a.5.5 0 0 0-.5.5v3a.5.5 0 0 0 .5.5h2.5v-4Z', 'M11.5 7.5H9a.5.5 0 0 0-.5.5v3a.5.5 0 0 0 .5.5h2.5v-4Z'],
        close: ['M3.2 3.2l7.6 7.6', 'M10.8 3.2 3.2 10.8'],
        notes: ['M3.5 3.5h7', 'M3.5 7h7', 'M3.5 10.5h4.5']
      }

      const render = async () => {
        const state = await loadState()
        el.textContent = ''
        view = state.configured || configured ? renderChat(el, ctx, state) : renderSetup(el, state)
      }
      let view = null

      // ————— 配置表单（未配置 key 时首屏即此；功能性表单，输入类属 §5.2 例外①）—————
      const renderSetup = (root, state) => {
        const form = h('div', 'plugin-ai__form')
        form.appendChild(h('div', 'plugin-ai__hint', '接入 OpenAI 兼容接口（密钥经系统级加密保存，不会明文落盘）。'))

        const mkInput = (labelText, value, type, placeholder) => {
          const row = h('label', 'plugin-ai__field')
          row.appendChild(h('span', 'plugin-ai__label', labelText))
          const input = document.createElement('input')
          input.className = 'plugin-ai__input'
          input.type = type
          input.value = value
          if (placeholder) input.placeholder = placeholder
          row.appendChild(input)
          form.appendChild(row)
          return input
        }
        const endpointInput = mkInput('接口地址', state.endpoint, 'text', DEFAULT_ENDPOINT)
        const modelInput = mkInput('模型', state.model, 'text', DEFAULT_MODEL)
        const keyInput = mkInput('API 密鑰', '', 'password', configured ? '（已保存，留空 = 不改）' : '')

        const err = h('div', 'plugin-ai__err')
        const save = h('button', 'text-action text-action--primary', '保存並開始')
        save.addEventListener('click', async () => {
          err.textContent = ''
          const endpoint = endpointInput.value.trim()
          const model = modelInput.value.trim()
          const key = keyInput.value
          if (!/^https:\/\//.test(endpoint)) {
            err.textContent = '接口地址必須是 https://'
            return
          }
          if (!model) {
            err.textContent = '請填模型名'
            return
          }
          try {
            if (key) await api.secrets.set('api-key', key)
            else await api.secrets.get('api-key') // 留空 = 沿用已存的
            await api.storage.set('endpoint', endpoint)
            await api.storage.set('model', model)
            configured = true
            await render()
          } catch (e) {
            err.textContent = e.message
          }
        })
        form.appendChild(save)
        form.appendChild(err)

        // 已配置过 → 顶部给一个「返回對話」
        if (session().messages.length > 0 || configured) {
          const back = h('button', 'text-action', '返回對話')
          back.addEventListener('click', () => {
            configured = true
            void render()
          })
          form.appendChild(back)
        }
        root.appendChild(form)
        return { kind: 'setup' }
      }

      // ————— 對話視圖 —————
      const renderChat = (root, ctxRef, state) => {
        const s0 = session()
        const wrap = h('div', 'plugin-ai')

        // — 头部：会话标题 + 图标动作（歷史 / 新對話 / 設置）—
        const head = h('div', 'plugin-ai__head')
        const title = h('div', 'plugin-ai__title', s0.title || '新對話')
        const syncTitle = () => {
          const s = session()
          title.textContent = s.title || '新對話'
          // 计数不占版面（状态行只留给"正在思考"）：悬停标题可见——诚实但不打扰
          title.title = `${s.messages.length} 條 · 累計 ${usageTokens} tokens`
        }
        const iconBtn = (label, glyph) => {
          const b = h('button', 'plugin-ai__icon-btn')
          b.type = 'button'
          b.title = label
          b.setAttribute('aria-label', label)
          b.appendChild(glyph)
          return b
        }
        const histBtn = iconBtn('歷史對話', icon(14, ...ICONS.history))
        const newBtn = iconBtn('新對話', icon(14, ...ICONS.plus))
        const cfgBtn = iconBtn('設置', icon(14, ...ICONS.settings))
        head.appendChild(title)
        head.appendChild(histBtn)
        head.appendChild(newBtn)
        // 解析筆記（AI 解析注释最小闭环；notes.read 能力已授予才出现——能力裁剪的帧内 api 面）
        if (typeof api.notes?.list === 'function') {
          const notesBtn = iconBtn('解析本書筆記', icon(14, ...ICONS.notes))
          notesBtn.addEventListener('click', () => void analyzeNotes())
          head.appendChild(notesBtn)
        }
        head.appendChild(cfgBtn)

        // — 消息列：flex:1 占满；空会话时 composer 钉底（不顶起）—
        const log = h('div', 'plugin-ai__log')
        const meta = h('div', 'plugin-ai__meta')
        meta.style.display = 'none' // 状态行只在有话可说时出现（思考中/瞬时提示）——平时 composer 触底
        const textarea = document.createElement('textarea')
        textarea.className = 'plugin-ai__composer-input'
        textarea.placeholder = '問點什麼…'
        // 高度交给 CSS field-sizing（同批注输入栏技术：两行起、五行封顶转滚动），不做 JS 量高——
        // 量高循环正是"chip 与输入框尺寸互相牵连"观感的根源
        const composer = h('div', 'plugin-ai__composer')
        const send = h('button', 'plugin-ai__send')
        send.type = 'button'
        send.title = '送出（Enter）'
        send.setAttribute('aria-label', '送出')
        send.appendChild(icon(13, ...ICONS.send))
        const quoteBtn = iconBtn('引用選區', icon(14, ...ICONS.quote))

        // — 滚动权归读者：只有本就贴底时才自动跟随（用户上翻了不拽回）—
        const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 48
        const stick = () => {
          log.scrollTop = log.scrollHeight
        }

        // — 思维链块（可折叠，v0.4.0）：流式期展开（"思考中…"），正文开始后收起；重放按已存折叠 —
        const makeThink = (initial) => {
          const wrap = h('div', 'plugin-ai__think-wrap')
          const toggle = h('button', 'plugin-ai__think-toggle', '思考過程')
          toggle.type = 'button'
          const block = h('div', 'plugin-ai__think')
          block.textContent = initial ?? ''
          let open = false
          const sync = () => {
            block.style.display = open ? '' : 'none'
            toggle.textContent = open ? '收起思考' : '思考過程'
          }
          toggle.addEventListener('click', () => {
            open = !open
            sync()
          })
          sync()
          wrap.appendChild(toggle)
          wrap.appendChild(block)
          return {
            wrap,
            block,
            startStreaming: () => {
              open = true
              toggle.textContent = '思考中…'
              block.style.display = ''
            },
            fold: () => {
              open = false
              sync()
            }
          }
        }

        // — 行渲染（Copilot 语义，用户定）：用户 = 气泡、助手 = 直排；**无用户名抬头**，
        //   时间戳在每条末尾；引文行（『…』）可点跳回 —
        const appendRow = (role, text, at, reasoning) => {
          const row = h('div', 'plugin-ai__row')
          if (role === 'assistant' && reasoning) row.appendChild(makeThink(reasoning).wrap)
          const body = h('div', role === 'user' ? 'plugin-ai__bubble' : 'plugin-ai__text')
          appendBody(body, text, true) // 两侧的『』引文行都可点跳回
          row.appendChild(body)
          row.appendChild(h('div', 'plugin-ai__stamp', formatTime(at)))
          log.appendChild(row)
          if (nearBottom()) stick()
          return row
        }

        // 正文：按行渲染；『…』包裹的行 = 溯源引用（可点）。纯文本（不渲染 Markdown）。
        // 跳转三事：优先查**已引用过的原文**（未折叠原文 + 已知章号——折叠串搜不到跨段引文，
        // 且带章号搜不准也落在正确章节）；查不到才退"当前章 + 全书搜索"
        const jumpQuote = (key) => {
          if (!ctxRef.reader) {
            api.log('當前沒有打開的書，無法跳回原文')
            return
          }
          const known = quoteChapters.get(key)
          const snap = ctxRef.reader.snapshot()
          ctxRef.reader.jumpToQuote(
            known ? known.raw : key,
            known ? known.chapter : snap && snap.location.chapterDocIndex
          )
        }

        const appendBody = (body, text, clickable) => {
          body.textContent = ''
          for (const line of String(text).split('\n')) {
            const m = clickable && /^『.+』$/.test(line.trim())
            if (m) {
              const q = h('span', 'ai-quote', line)
              const key = line.trim().slice(1, -1)
              q.setAttribute('data-quote', key)
              q.addEventListener('click', () => jumpQuote(key))
              body.appendChild(q)
            } else {
              body.appendChild(h('div', null, line))
            }
          }
        }

        // 流式收尾：正文已增量写完——只把『…』整行**换装**成可点引文，不做整段重建
        //（长回答的全量 reflow 正是"送出后卡手"的另一半来源）
        const finalizeBody = (bodyEl, full) => {
          const lines = full.split('\n')
          const kids = bodyEl.children
          for (let i = 0; i < kids.length && i < lines.length; i++) {
            const t = lines[i].trim()
            if (!/^『.+』$/.test(t)) continue
            const span = h('span', 'ai-quote', lines[i])
            span.setAttribute('data-quote', t.slice(1, -1))
            span.addEventListener('click', () => jumpQuote(span.getAttribute('data-quote')))
            kids[i].replaceChildren(span)
          }
        }


        // 状态行：只在有话可说时现身（思考中 / 瞬时提示），平时隐藏——composer 恒触底
        let flashTimer = null
        const flash = (text) => {
          meta.textContent = text
          meta.style.display = ''
          window.clearTimeout(flashTimer)
          flashTimer = window.setTimeout(() => {
            if (!pending) meta.style.display = 'none'
          }, 1800)
        }
        const metaText = () => {
          send.disabled = pending // 思考中 = 发送键禁用（状态行同报）
          if (pending) {
            meta.textContent = '正在思考…'
            meta.style.display = ''
          } else {
            meta.style.display = 'none'
          }
        }

        // — 发送主链路（composer 与「解析筆記」共用）：落消息 → 流式回答 → 持久化 —
        const sendMessage = async (display, wire, titleSeed) => {
          const at = Date.now()
          // 发送时刻的会话（若期间切走，回答落回提问时的会话——对象捕获，不随 activeId 漂移）
          const s = session()
          // 展示与线格式**双层**：content 给人看（引文行可点），wire 给模型（结构化信封）——
          // 会话重放给 API 时按 wire 还原结构，模型不会把引文/筆記当用户的话
          s.messages.push({ role: 'user', content: display, ...(wire ? { wire } : {}), at })
          // 会话标题 = 首条用户消息截断（新對話占位一旦有实内容即替换）
          if (s.title === '新對話' || s.title === '') {
            s.title = (titleSeed || display).slice(0, TITLE_MAX) || '新對話'
            syncTitle()
          }
          touch(s)
          log.querySelector('.plugin-ai__empty')?.remove() // 启动器是一次性的：开口即让位
          appendRow('user', display, at)
          persist()
          pending = true
          metaText()

          // 助手行（流式挂载，v0.4.0）：思维链块按需出现、正文增量落字、时间戳在流末尾补
          const row = h('div', 'plugin-ai__row')
          const body = h('div', 'plugin-ai__text')
          let think = null
          log.appendChild(row)
          try {
            const snap = ctxRef.reader ? ctxRef.reader.snapshot() : null
            // 渲染节流（卡手修复）：分片按 rAF 批量落字——每帧一次写入 + 一次滚动判读；
            // 逐分片直写会以每秒几十次的频率触发重排（textContent 写 + nearBottom 布局读）。
            // fold 只在内容首片做一次。
            let pendingThink = ''
            let pendingText = ''
            let contentStarted = false
            let rafId = 0
            const flushStream = () => {
              rafId = 0
              if (pendingThink && think) {
                think.block.textContent += pendingThink
                pendingThink = ''
              }
              if (pendingText) {
                let last = body.lastElementChild
                if (!last) {
                  last = h('div')
                  body.appendChild(last)
                }
                const parts = pendingText.split('\n')
                for (let i = 0; i < parts.length; i++) {
                  if (i > 0) {
                    last = h('div')
                    body.appendChild(last)
                  }
                  last.textContent += parts[i]
                }
                pendingText = ''
              }
              if (nearBottom()) stick()
            }
            const schedule = () => {
              if (!rafId) rafId = window.requestAnimationFrame(flushStream)
            }
            const { answer, reasoning } = await complete(display, snap, s, {
              onReasoning: (piece) => {
                if (!think) {
                  think = makeThink('')
                  row.insertBefore(think.wrap, body)
                }
                think.startStreaming()
                pendingThink += piece
                schedule()
              },
              onDelta: (piece) => {
                if (!contentStarted) {
                  contentStarted = true
                  if (think) think.fold() // 正文开始 = 收起思维链（Copilot 语义）
                }
                pendingText += piece
                schedule()
              }
            })
            if (rafId) {
              window.cancelAnimationFrame(rafId)
              rafId = 0
            }
            flushStream()
            finalizeBody(body, answer) // 只把『…』整行换装成可点引文——不做整段重建
            row.appendChild(h('div', 'plugin-ai__stamp', formatTime(Date.now())))
            s.messages.push({
              role: 'assistant',
              content: answer,
              ...(reasoning ? { reasoning } : {}),
              at: Date.now()
            })
            s.messages = s.messages.slice(-MAX_HISTORY)
            touch(s)
            persist()
          } catch (e) {
            row.appendChild(h('div', 'plugin-ai__stamp', formatTime(Date.now())))
            const errRow = appendRow('assistant', `（出錯：${e.message}）`, Date.now())
            errRow.classList.add('ai-row--err')
            api.log(`請求失敗：${e.message}`)
          } finally {
            pending = false
            metaText()
          }
        }

        // composer 发送：引用 chip 组装进信封后走主链路（引用不进输入框）
        const doSend = async () => {
          const text = textarea.value.trim()
          if ((!text && !quote) || pending) return
          textarea.value = ''
          const display = quote ? `『${quote.exact}』\n${text}` : text
          const wire = quote
            ? `【引用】\n第 ${quote.chapterIndex + 1} 章（chapterDocIndex=${quote.chapterIndex}）『${quote.exact}』${
                text ? `\n\n【用戶說】\n${text}` : ''
              }`
            : null
          const consumed = quote
          // 引用已消费：同一段选区不再自动附着（书里的选区可能还活着，mouseup 会重放）
          dismissed = quote ? quote.exact : null
          quote = null
          renderQuoteBar()
          await sendMessage(display, wire, text || consumed.exact)
        }

        // 解析筆記（AI 解析注释最小闭环，notes.read）：本书笔记 → 【筆記】信封 → 流式解析。
        // 对话落当前会话（经 api.storage 跨书持久——换书不换对话，用户裁定）；
        // 笔记上下文随发送时打开的书走（换书后再点 = 解析新书笔记）。
        const analyzeNotes = async () => {
          if (pending || !api.notes?.list) return
          let res
          try {
            res = await api.notes.list()
          } catch (e) {
            flash(e.message || '讀取筆記失敗')
            return
          }
          const notes = Array.isArray(res.notes) ? res.notes : []
          if (notes.length === 0) {
            flash('本書還沒有筆記——先在正文劃幾筆再來解析')
            return
          }
          const rows = notes.slice(0, NOTES_MAX).map((n, i) => {
            const ex = String(n.excerpt || '').trim().slice(0, NOTE_EXCERPT_MAX)
            const body = String(n.body || '').trim().slice(0, NOTE_BODY_MAX)
            const head = `${i + 1}. 第 ${(n.chapterIndex ?? 0) + 1} 章${ex ? `『${ex}』` : ''}`
            return body ? `${head}批註：${body}` : head
          })
          const wire =
            `【筆記】（本書共 ${notes.length} 條，已列 ${rows.length} 條）\n${rows.join('\n')}\n\n` +
            `【用戶說】請解析上面這些筆記：它們共同在關注什麼、彼此的關聯、以及我可能忽略了什麼。`
          void sendMessage(`解析本書筆記（${rows.length} 條）`, wire, '解析筆記')
        }

        // OpenAI 兼容 chat/completions（**流式 + 思维链**，v0.4.0）：SSE 按 \n 切行，
        // delta.reasoning_content → 思维链块、delta.content → 增量落字；usage 取末块
        //（stream_options.include_usage）。宿主过旧无 net.stream → 退非流式（体验降级不炸）。
        const complete = async (userText, snap, s, handlers) => {
          const endpoint = (await api.storage.get('endpoint', DEFAULT_ENDPOINT)).replace(/\/+$/, '')
          const model = await api.storage.get('model', DEFAULT_MODEL)
          const key = await api.secrets.get('api-key')
          const messages = [
            { role: 'system', content: systemPrompt(snap) },
            // 线格式优先：带 wire 的消息按结构化信封重放；老消息（无 wire）按原文。
            // 读**发送时刻的会话**（s），不是当前活跃会话——期间切走也发对历史
            ...s.messages.map((m) => ({ role: m.role, content: m.wire ?? m.content })),
            { role: 'system', content: locationLine(snap) }
          ]
          const base = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }
          }
          if (typeof api.net?.stream === 'function') {
            let buf = ''
            let answer = ''
            let reasoning = ''
            const handleChunk = (text) => {
              buf += text
              let idx
              while ((idx = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, idx).trim()
                buf = buf.slice(idx + 1)
                if (!line.startsWith('data:')) continue
                const data = line.slice(5).trim()
                if (!data || data === '[DONE]') continue
                try {
                  const j = JSON.parse(data)
                  const delta = j.choices?.[0]?.delta ?? {}
                  if (delta.reasoning_content) {
                    reasoning += delta.reasoning_content
                    handlers.onReasoning(delta.reasoning_content)
                  }
                  if (delta.content) {
                    answer += delta.content
                    handlers.onDelta(delta.content)
                  }
                  if (j.usage?.total_tokens) {
                    usageTokens += j.usage.total_tokens
                    void api.storage.set('usageTokens', usageTokens)
                  }
                } catch { /* 坏行忽略（SSE 按行切，JSON 不全=分片边界外） */ }
              }
            }
            const head = await api.net.stream(
              `${endpoint}/chat/completions`,
              { ...base, body: JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true } }) },
              handleChunk
            )
            if (!head.ok) throw new Error(`接口 ${head.status}：${(answer || '流式响应失败').slice(0, 200)}`)
            if (!answer) throw new Error('接口没有返回回答')
            return { answer, reasoning }
          }
          const res = await api.net.fetch(`${endpoint}/chat/completions`, {
            ...base,
            body: JSON.stringify({ model, messages })
          })
          if (!res.ok) {
            let detail = res.body.slice(0, 200)
            try {
              detail = JSON.parse(res.body).error?.message ?? detail
            } catch { /* 保持原文 */ }
            throw new Error(`接口 ${res.status}：${detail}`)
          }
          const data = JSON.parse(res.body)
          const answer = data.choices?.[0]?.message?.content
          if (!answer) throw new Error('接口没有返回回答')
          if (data.usage?.total_tokens) {
            usageTokens += data.usage.total_tokens
            void api.storage.set('usageTokens', usageTokens)
          }
          return { answer, reasoning: '' }
        }

        // — 底部：引用 chip → 状态行 → composer（composer 恒触底，Copilot 手感）—
        const foot = h('div', 'plugin-ai__foot')
        const quoteBar = h('div', 'plugin-ai__quote-bar')
        quoteBar.style.display = 'none'
        const renderQuoteBar = () => {
          quoteBar.textContent = ''
          if (!quote) {
            quoteBar.style.display = 'none'
            return
          }
          quoteBar.style.display = ''
          // chip = 出处行 + 原文（多行钳制到 3 行，不再单行省略号挤爆）
          // chip = 原文本体 + 移除键（用户定：出处行"引用 · 第N章"是占地方的废话，删——
          // 章号信息在跳转时由出处账内部使用，不必展示）
          const brief = quote.exact.length > 240 ? `${quote.exact.slice(0, 240)}…` : quote.exact
          quoteBar.appendChild(h('span', 'plugin-ai__quote-text', brief))
          const remove = iconBtn('移除引用', icon(8, ...ICONS.close))
          remove.addEventListener('click', () => {
            // 手动移除 = 拒绝这段选区：书里的选区往往还活着，记住签名防 mouseup 重放复活 chip
            dismissed = quote ? quote.exact : null
            quote = null
            renderQuoteBar()
          })
          quoteBar.appendChild(remove)
        }
        // 附着（归一化共用）：换行折叠成空格（『』单行语汇），原文另存（跳回搜索用）；
        // 超长截断护上下文。auto = 推式自动附着（受 dismissed 拒签约束）；手动引用不受限
        const attachQuote = (sel, auto) => {
          const raw = String(sel.exact).trim()
          let exact = raw.replace(/\s+/g, ' ')
          if (exact.length > QUOTE_MAX) exact = `${exact.slice(0, QUOTE_MAX)}…（截斷）`
          if (auto && dismissed === exact) return
          dismissed = null
          quote = { exact, chapterIndex: sel.chapterIndex }
          quoteChapters.set(exact, { chapter: sel.chapterIndex, raw: raw.slice(0, QUOTE_MAX * 2) })
          renderQuoteBar()
        }
        quoteBtn.addEventListener('click', () => {
          if (!ctxRef.reader || typeof ctxRef.reader.getSelection !== 'function') {
            api.log('當前沒有打開的書，無法引用選區')
            return
          }
          void Promise.resolve(ctxRef.reader.getSelection()).then((sel) => {
            if (!sel || !sel.exact) {
              flash('當前沒有選區——先在正文划選一段文字')
              return
            }
            attachQuote(sel, false)
            textarea.focus()
          })
        })

        const composerSubmit = () => void doSend()
        send.addEventListener('click', composerSubmit)
        textarea.addEventListener('keydown', (e) => {
          if (e.isComposing) return // IME 组合中的 Enter = 确认候选词（审计 B-5 同款守卫）
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            composerSubmit()
          }
        })
        // 引用键置于发送键上方（用户定，竖排右栏）。手动引用补两个自动附着盖不住的场景：
        // 面板打开**之前**就划好的选区（自动附着只认挂载后的手势）、被拒签后想重新引用同段
        const composerCol = h('div', 'plugin-ai__actions-col')
        composerCol.appendChild(quoteBtn)
        composerCol.appendChild(send)
        composer.appendChild(textarea)
        composer.appendChild(composerCol)

        foot.appendChild(quoteBar)
        foot.appendChild(meta)
        foot.appendChild(composer)

        // — 头部动作 —
        cfgBtn.addEventListener('click', () => {
          el.textContent = ''
          renderSetup(el, state)
        })
        newBtn.addEventListener('click', () => {
          if (pending) return
          const cur = session()
          // 当前已是空会话 = 不再叠新（避免空壳堆积）；否则新建，旧的自然进历史
          if (cur.messages.length === 0) return
          const fresh = { id: uid(), title: '新對話', messages: [], updatedAt: Date.now() }
          sessions.unshift(fresh)
          activeId = fresh.id
          persist()
          void render()
        })

        // — 历史浮层（面板内覆盖层；入场 @starting-style，收场更快）—
        let overlay = null
        const closeHistory = () => {
          if (!overlay) return
          const dying = overlay
          overlay = null
          dying.setAttribute('data-closing', 'true')
          window.setTimeout(() => dying.remove(), 100)
        }
        const openHistory = () => {
          if (overlay || pending) return
          overlay = h('div', 'plugin-ai__history')
          const histHead = h('div', 'plugin-ai__hist-head')
          histHead.appendChild(h('div', 'plugin-ai__hist-caption', '歷史對話'))
          const closeBtn = iconBtn('返回', icon(12, ...ICONS.close))
          closeBtn.addEventListener('click', closeHistory)
          histHead.appendChild(closeBtn)
          const list = h('div', 'plugin-ai__hist-list')
          for (const s of sessions) {
            const row = h('button', 'plugin-ai__hist-row')
            row.type = 'button'
            row.setAttribute('data-active', s.id === activeId ? 'true' : 'false')
            row.appendChild(h('span', 'plugin-ai__hist-title', s.title || '新對話'))
            row.appendChild(h('span', 'plugin-ai__hist-time', formatDay(s.updatedAt)))
            const del = iconBtn('刪除', icon(10, ...ICONS.close))
            del.classList.add('plugin-ai__hist-del')
            del.addEventListener('click', (e) => {
              e.stopPropagation()
              sessions = sessions.filter((x) => x.id !== s.id)
              if (activeId === s.id) {
                activeId = sessions[0]?.id ?? null
                if (!activeId) {
                  sessions.unshift({ id: uid(), title: '新對話', messages: [], updatedAt: Date.now() })
                  activeId = sessions[0].id
                }
              }
              persist()
              overlay.remove()
              overlay = null
              openHistory() // 重画列表（activeId 可能已变）
            })
            row.appendChild(del)
            row.addEventListener('click', () => {
              activeId = s.id
              persist()
              void render()
            })
            list.appendChild(row)
          }
          overlay.appendChild(histHead)
          overlay.appendChild(list)
          wrap.appendChild(overlay)
        }
        histBtn.addEventListener('click', openHistory)

        wrap.appendChild(head)
        wrap.appendChild(log)
        wrap.appendChild(foot)
        root.appendChild(wrap)

        // 回放当前会话（跨书籍持久）；空会话 = 居中提示 + 启动器，composer 仍在底部
        if (s0.messages.length === 0) {
          const empty = h('div', 'plugin-ai__empty')
          empty.appendChild(h('div', 'plugin-ai__empty-title', snapLine(ctxRef)))
          if (ctxRef.reader) {
            for (const t of STARTERS) {
              const st = h('button', 'plugin-ai__starter', t)
              st.type = 'button'
              st.addEventListener('click', () => {
                textarea.value = t
                textarea.focus()
              })
              empty.appendChild(st)
            }
          }
          log.appendChild(empty)
        } else {
          for (const m of s0.messages) appendRow(m.role, m.content, m.at, m.reasoning)
        }
        metaText()

        // 选区自动附着（推式订阅）：面板开着时在正文划选 → chip 自动挂上；
        // 塌陷（null）不清 chip——引用驻留到用户移除或被新选区替换。退订挂 ctx.signal 自清。
        if (ctxRef.reader && typeof ctxRef.reader.onSelectionChanged === 'function') {
          const off = ctxRef.reader.onSelectionChanged((sel) => {
            if (sel && sel.exact) attachQuote(sel, true)
          })
          ctx.signal.addEventListener('abort', off, { once: true })
        }
        return { kind: 'chat' }
      }

      // ————— 上下文注入（两段式）—————
      const systemPrompt = (snap) => {
        const lines = [
          '你是用户的共读助手：陪用户读一本书、讨论内容、解释概念、提供别的观点。',
          '回答规则：用纯文本（不要用 Markdown 标记，如 **、#、`），用空行分段；',
          '引用书中原文时，单独成行并用『』包裹整段引文——用户点击它会跳回原文位置。',
          '你可用的能力只有上面这一条引用机制，没有别的工具；不知道的事就说不知道，不要编造书里的内容。',
          '用户消息格式：【引用】区块 = 用户从书中划选的原文（每行形如 第N章（chapterDocIndex=N）『原文』）；',
          '【筆記】区块 = 解析请求附带的本书用户笔记清单（每行形如 序号. 第N章『原文』批註：正文，无批注 = 纯划线）——请基于它做解析；',
          '【用戶說】区块 = 用户的话；',
          '只有【引用】 = 请就这段原文发表讨论；只有【用戶說】或两者皆无 = 普通对话。不要把引用的原文当成用户自己写的话。'
        ]
        if (snap) {
          lines.push(`当前书：《${snap.title}》（${snap.format}，共 ${snap.chapterCount} 章）。`)
          if (snap.toc.length > 0) {
            const rows = snap.toc
              .slice(0, MAX_TOC_LINES)
              .map((r) => `${r.chapterDocIndex}=${r.label}`)
              .join('；')
            lines.push(`目录（真实位置 chapterDocIndex=章标题）：${rows}${snap.toc.length > MAX_TOC_LINES ? '；…（其余略）' : ''}。`)
          }
          lines.push(
            '注意：纸书页码/目录里出现的页码是印刷页码，与 chapterDocIndex 不是一回事；' +
              '提到位置时用章节标题或 chapterDocIndex。用户没有提到位置时，以「当前阅读位置」为准。'
          )
        } else {
          lines.push('当前没有打开的书：只做通用对话，不要假装知道书的内容。')
        }
        return lines.join('\n')
      }

      const locationLine = (snap) => {
        if (!snap) return '【當前閱讀位置】（未打開書）'
        const loc = snap.location
        const where = `第 ${loc.chapterDocIndex + 1}/${snap.chapterCount} 章${
          loc.chapterTitle ? `「${loc.chapterTitle}」` : ''
        }（chapterDocIndex=${loc.chapterDocIndex}）`
        return `【當前閱讀位置】${where}，當前讀到：「${loc.visibleText || '（本章開頭）'}」`
      }

      const snapLine = (ctxRef) =>
        ctxRef.reader ? '問問這本書裡的事，或任何想討論的。' : '當前沒有打開的書——仍是通用對話。'

      const formatTime = (ms) => {
        const d = new Date(ms)
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      }
      const formatDay = (ms) => {
        const d = new Date(ms)
        return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${formatTime(ms)}`
      }

      void render()
      // 卸载/收起/禁用：ctx.signal abort → 流式订阅与瞬时计时器自清；DOM 随宿主清空
    }
  })
  api.log('插件「問」已載入')
}
