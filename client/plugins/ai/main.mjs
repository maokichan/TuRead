// 問 —— AI 共读插件 v0.1.0（契约 = client/docs/CONTRACTS.md §9 + v1.1；功能 = TODO「插件系统与 AI 共读」组）。
// v0.1.1：引用選區——ctx.reader.getSelection()（拉取式），正文划选一键进输入框（『』语汇，与
// 模型输出引文同款——用户发出后模型自然把它当"正在讨论的原文"，回引仍可点跳回）。
// v0.1.2：提示词工程 + 交互重构——① 用户消息改**结构化信封**：【引用】区块（第N章『原文』）
//   与【用戶說】区块分离，模型不再把引文当用户的话；系统提示声明可用能力（『』回引可跳转）
//   与消息格式约定。② 引用不进输入框（可编辑文本会被误改/误发）：选区挂载条（可移除），
//   发出时才组装信封；展示文本与线格式双层存储（重放给 API 保持结构）。③ 输入框自动长高。
// v0.1.3：引用自动附着（Copilot 手感，用户定）——ctx.reader.onSelectionChanged（推式订阅）：
//   面板开着时在正文划选 → 引用 chip 自动挂在输入框上方（无须点按钮）；塌陷不清 chip，
//   新选区替换旧引用；「引用選區」按钮保留（覆盖"先划选后开面板"的场景）。
//
// v0.1.0 范围（用户定）：只做「能对话 + 上下文注入」——没有工具循环（harness 随搜索器进）。
// - 上下文两段式：新建对话灌书目（标题/格式/章数/目录对照）；每次请求附当前位置标注（拉取式快照）；
// - 溯源：约定模型把引文单独成行包『』，渲染成可点 → ctx.reader.jumpToQuote（弱锚点，章级尽力）；
// - 联网走 api.net.fetch（https 代理）；key 走 api.secrets（safeStorage，落库是密文）；
// - 非流式获取 + **打字机呈现**（用户定：拿全响应后逐字蹦），「正在思考」状态行兜住首字等待；
// - 会话跨书籍（storage 持久化单线程 + 新對話按钮）；界面复用宿主的 .chat-row / .chat-composer 语汇。
//
// 纪律：零自创视觉语汇——颜色字号全部走宿主 styles.css（含本插件的 .plugin-ai-* 公共层），代码里不写样式。

const DEFAULT_ENDPOINT = 'https://api.openai.com/v1'
const DEFAULT_MODEL = 'gpt-4o-mini'
const MAX_HISTORY = 400 // 条；超出丢最旧的（含截断说明，防止 storage 无限膨胀）
const MAX_TOC_LINES = 300

export function activate(api) {
  let conversation = []
  let usageTokens = 0
  let configured = false
  let pending = false

  api.registerPanel({
    id: 'chat',
    label: '問',
    title: 'AI 共讀',
    hideWhenInRoom: true, // 进房间时让位给房间聊天（用户定的互斥）
    mount(el, ctx) {
      let view = null // 当前渲染根（setup / chat 两态）
      let quote = null // 待发送的选区引用（{exact, chapterIndex}）；随消息发出即清——引用不进输入框

      const loadState = async () => {
        const [endpoint, model, convo, usage] = await Promise.all([
          api.storage.get('endpoint', DEFAULT_ENDPOINT),
          api.storage.get('model', DEFAULT_MODEL),
          api.storage.get('conversation', []),
          api.storage.get('usageTokens', 0)
        ])
        usageTokens = Number(usage) || 0
        conversation = Array.isArray(convo) ? convo.slice(-MAX_HISTORY) : []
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

      const render = async () => {
        const state = await loadState()
        el.textContent = ''
        view = state.configured || configured ? renderChat(el, ctx, state) : renderSetup(el, state)
      }

      // ————— 配置表单（未配置 key 时首屏即此；「設置」按钮也从这里进）—————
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
        const keyInput = mkInput('API 密鑰', '', 'password', state.configured || configured ? '（已保存，留空 = 不改）' : '')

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
        if (conversation.length > 0 || configured) {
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
        const wrap = h('div', 'plugin-ai')

        const log = h('div', 'plugin-ai__log')
        const meta = h('div', 'plugin-ai__meta')
        const textarea = document.createElement('textarea')
        textarea.className = 'chat-composer__input'
        textarea.rows = 1
        // 自动长高：1 行起，随内容长到 ~5 行封顶（引文挂载条承担"多行内容"，输入框只装用户的话）
        const grow = () => {
          textarea.style.height = 'auto'
          textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`
        }
        textarea.addEventListener('input', grow)
        const composer = h('div', 'chat-composer')
        const send = h('button', 'text-action text-action--primary', '送出')
        const quoteBtn = h('button', 'text-action', '引用選區')

        // — 行渲染：role → 抬头（你 / 問）；引文行（『…』）渲染成可点 → 跳回原文 —
        const appendRow = (role, text, at) => {
          const row = h('div', 'chat-row')
          const head = h('div', 'chat-row__head')
          head.appendChild(h('span', 'chat-row__nick', role === 'user' ? '你' : '問'))
          head.appendChild(h('span', 'chat-row__time', formatTime(at)))
          row.appendChild(head)
          const body = h('div', 'chat-row__text')
          appendBody(body, text, role === 'user') // 用户消息里的『』引文行同样可点跳回
          row.appendChild(body)
          log.appendChild(row)
          log.scrollTop = log.scrollHeight
          return body
        }

        // 正文：按行渲染；『…』包裹的行 = 溯源引用（可点）。纯文本（v0.1.0 不渲染 Markdown）
        const appendBody = (body, text, clickable) => {
          body.textContent = ''
          for (const line of String(text).split('\n')) {
            const m = clickable && /^『.+』$/.test(line.trim())
            if (m) {
              const quote = h('span', 'ai-quote', line)
              quote.setAttribute('data-quote', line.trim().slice(1, -1))
              quote.addEventListener('click', () => {
                const snap = ctxRef.reader && ctxRef.reader.snapshot()
                ctxRef.reader
                  ? ctxRef.reader.jumpToQuote(quote.getAttribute('data-quote'), snap && snap.location.chapterDocIndex)
                  : api.log('當前沒有打開的書，無法跳回原文')
              })
              body.appendChild(quote)
            } else {
              body.appendChild(h('div', null, line))
            }
          }
        }

        // 打字机呈现（用户定的玩笑转正）：响应已拿全，前端逐字蹦。pending 中断 = 立即补完
        const typeOut = (body, full) =>
          new Promise((resolveType) => {
            let i = 0
            const timer = window.setInterval(() => {
              i = Math.min(full.length, i + 4)
              appendBody(body, full.slice(0, i), false)
              log.scrollTop = log.scrollHeight
              if (i >= full.length) {
                window.clearInterval(timer)
                appendBody(body, full, true) // 完整渲染一次（引文此时才可点）
                resolveType()
              }
            }, 12)
            ctx.signal.addEventListener('abort', () => {
              window.clearInterval(timer)
              appendBody(body, full, true)
              resolveType()
            }, { once: true })
          })

        const metaText = () => {
          meta.textContent = pending
            ? '正在思考…'
            : `會話 ${conversation.length} 條 · 累計 ${usageTokens} tokens`
        }

        // — 发送：上下文两段式注入 + OpenAI 兼容 chat/completions（非流式） —
        const doSend = async () => {
          const text = textarea.value.trim()
          if ((!text && !quote) || pending) return
          textarea.value = ''
          grow()
          const at = Date.now()
          // 展示与线格式**双层**：content 给人看（引文行可点），wire 给模型（结构化信封，见下）——
          // 会话重放给 API 时按 wire 还原结构，模型不会把引文当用户的话
          const display = quote ? `『${quote.exact}』\n${text}` : text
          const wire = quote
            ? `【引用】\n第 ${quote.chapterIndex + 1} 章（chapterDocIndex=${quote.chapterIndex}）『${quote.exact}』${
                text ? `\n\n【用戶說】\n${text}` : ''
              }`
            : null
          conversation.push({ role: 'user', content: display, ...(wire ? { wire } : {}), at })
          appendRow('user', display, at)
          quote = null
          renderQuoteBar()
          pending = true
          metaText()
          try {
            const snap = ctxRef.reader ? ctxRef.reader.snapshot() : null
            const answer = await complete(text, snap)
            const row = appendRow('assistant', '', at)
            await typeOut(row, answer)
            conversation.push({ role: 'assistant', content: answer, at: Date.now() })
            conversation = conversation.slice(-MAX_HISTORY)
            await api.storage.set('conversation', conversation)
          } catch (e) {
            const row = appendRow('assistant', `（出錯：${e.message}）`, Date.now())
            row.parentElement.classList.add('ai-row--err')
            api.log(`請求失敗：${e.message}`)
          } finally {
            pending = false
            metaText()
          }
        }

        const complete = async (userText, snap) => {
          const endpoint = (await api.storage.get('endpoint', DEFAULT_ENDPOINT)).replace(/\/+$/, '')
          const model = await api.storage.get('model', DEFAULT_MODEL)
          const key = await api.secrets.get('api-key')
          const messages = [
            { role: 'system', content: systemPrompt(snap) },
            // 线格式优先：带 wire 的消息按结构化信封重放；老消息（无 wire）按原文
            ...conversation.map((m) => ({ role: m.role, content: m.wire ?? m.content })),
            { role: 'system', content: locationLine(snap) }
          ]
          const res = await api.net.fetch(`${endpoint}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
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
            await api.storage.set('usageTokens', usageTokens)
          }
          return answer
        }

        // 顶部两枚文字动作：新對話 / 設置
        const actions = h('div', 'plugin-ai__actions')
        const newChat = h('button', 'text-action', '新對話')
        newChat.addEventListener('click', async () => {
          if (conversation.length > 0 && !window.confirm('開新對話會清空當前會話記錄，確定？')) return
          conversation = []
          await api.storage.set('conversation', conversation)
          log.textContent = ''
          metaText()
        })
        const settings = h('button', 'text-action', '設置')
        settings.addEventListener('click', () => {
          el.textContent = ''
          renderSetup(el, state)
        })
        actions.appendChild(newChat)
        actions.appendChild(settings)

        const composerSubmit = () => void doSend()
        send.addEventListener('click', composerSubmit)
        // — 引用挂载条（chip）：选区引用挂在输入框上方（可移除），发出时才组装进消息信封 —
        const quoteBar = h('div', 'plugin-ai__quote-bar')
        quoteBar.style.display = 'none'
        const renderQuoteBar = () => {
          quoteBar.textContent = ''
          if (!quote) {
            quoteBar.style.display = 'none'
            return
          }
          quoteBar.style.display = ''
          const brief = quote.exact.length > 48 ? `${quote.exact.slice(0, 48)}…` : quote.exact
          quoteBar.appendChild(h('span', null, `引用：第 ${quote.chapterIndex + 1} 章『${brief}』`))
          const remove = h('button', 'text-action', '移除')
          remove.addEventListener('click', () => {
            quote = null
            renderQuoteBar()
          })
          quoteBar.appendChild(remove)
        }
        // 附着（归一化共用）：换行折叠成空格（『』单行语汇 + 重锚按相似度匹配，折叠不影响跳回）；
        // 超长截断护上下文
        const attachQuote = (sel) => {
          let exact = String(sel.exact).trim().replace(/\s+/g, ' ')
          if (exact.length > 1500) exact = `${exact.slice(0, 1500)}…（截斷）`
          quote = { exact, chapterIndex: sel.chapterIndex }
          renderQuoteBar()
        }
        quoteBtn.addEventListener('click', () => {
          if (!ctxRef.reader || typeof ctxRef.reader.getSelection !== 'function') {
            api.log('當前沒有打開的書，無法引用選區')
            return
          }
          void Promise.resolve(ctxRef.reader.getSelection()).then((sel) => {
            if (!sel || !sel.exact) {
              meta.textContent = '當前沒有選區——先在正文划選一段文字'
              window.setTimeout(() => {
                if (!pending) metaText()
              }, 1800)
              return
            }
            attachQuote(sel)
            textarea.focus()
          })
        })
        textarea.addEventListener('keydown', (e) => {
          if (e.isComposing) return // IME 组合中的 Enter = 确认候选词（审计 B-5 同款守卫）
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            composerSubmit()
          }
        })
        composer.appendChild(textarea)
        composer.appendChild(quoteBtn)
        composer.appendChild(send)

        wrap.appendChild(actions)
        wrap.appendChild(log)
        wrap.appendChild(meta)
        wrap.appendChild(quoteBar)
        wrap.appendChild(composer)

        // 选区自动附着（推式订阅，契约 v1.1 增补）：面板开着时在正文划选 → chip 自动挂上；
        // 塌陷（null）不清 chip——引用驻留到用户移除或被新选区替换。退订挂 ctx.signal 自清。
        if (ctxRef.reader && typeof ctxRef.reader.onSelectionChanged === 'function') {
          const off = ctxRef.reader.onSelectionChanged((sel) => {
            if (sel && sel.exact) attachQuote(sel)
          })
          ctx.signal.addEventListener('abort', off, { once: true })
        }
        root.appendChild(wrap)

        // 回放历史会话（跨书籍持久）
        if (conversation.length === 0) {
          log.appendChild(h('div', 'toc-list__empty', snapLine(ctxRef)))
        } else {
          for (const m of conversation) appendRow(m.role, m.content, m.at)
        }
        metaText()
        return { kind: 'chat' }
      }

      // ————— 上下文注入（两段式）—————
      const systemPrompt = (snap) => {
        const lines = [
          '你是用户的共读助手：陪用户读一本书、讨论内容、解释概念、提供别的观点。',
          '回答规则：用纯文本（不要用 Markdown 标记，如 **、#、`），用空行分段；',
          '引用书中原文时，单独成行并用『』包裹整段引文——用户点击它会跳回原文位置。',
          '你可用的能力只有上面这一条引用机制，没有别的工具；不知道的事就说不知道，不要编造书里的内容。',
          '用户消息格式：【引用】区块 = 用户从书中划选的原文（每行形如 第N章（chapterDocIndex=N）『原文』），【用戶說】区块 = 用户的话；',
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

      void render()
      // 卸载/收起/禁用：ctx.signal abort → 打字机计时器自清（见 typeOut）；DOM 随宿主清空
    }
  })
  api.log('插件「問」已載入')
}
