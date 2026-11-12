/**
 * 插件帧桥 shim（宿主可信代码）—— 在沙箱 iframe 内运行，是插件与宿主 broker 之间**唯一的
 * 通道**。经 `turead-plugin://__host__/bridge.mjs` 由主进程协议送达（本文件即其源，字符串
 * 常量——改这里 = 改帧内行为，dev 需重启）。契约 = `client/plugins/PLUGINS.md`（v2）。
 *
 * 流程：模块加载 → postMessage 'hello'（带 token——宿主按 token+event.source 双验身份）→
 * 收 'init'（能力清单 + 主题 token）→ 按**能力裁剪**装配 api 面 → import 入口 →
 * activate(api) → 'boot-ok' / 'boot-error'。此后：'call' 进来（能力门在 broker 侧强制，
 * 帧内 api 面按能力裁剪——两面共同构成"未授予 = 不存在"）；'result' / 'event' 回去；
 * 'mount' 触发描述符挂载；'dispose' 触发清理。
 *
 * ⚠ 代码形态约束：本文件是字符串常量——**不能出现反引号与 ${**（会被宿主模板字面量吞掉；
 * 单测有断言钉住这条）。
 */
export const PLUGIN_BRIDGE_SOURCE = String.raw`
'use strict'
var qs = new URLSearchParams(location.search)
var TOKEN = qs.get('token') || ''
var ENTRY = qs.get('entry') || ''
var caps = new Set()
var callSeq = 0
var pending = new Map()   // callId -> {resolve, reject}
var chunks = new Map()    // reqId -> onChunk（net.stream 的分片转发）
var panelDescriptors = new Map() // panel id -> descriptor（mount 用）
var cleanups = []
var disposed = false
var bootDone = false
var selCb = null
var signal = null

function post(msg) {
  try {
    var envelope = { token: TOKEN }
    for (var k in msg) envelope[k] = msg[k]
    parent.postMessage(envelope, '*')
  } catch (e) { /* 父窗口不可达 = 帧已孤立，静默 */ }
}

function call(ns, method, args) {
  if (disposed) return Promise.reject(new Error('面板已卸载'))
  var id = ++callSeq
  return new Promise(function (resolve, reject) {
    pending.set(id, { resolve: resolve, reject: reject })
    post({ type: 'call', id: id, ns: ns, method: method, args: args === undefined ? {} : args })
  })
}

// ————— api 面（基座恒在；能力命名空间在 init 后按授权装配——未授予 = 不存在）—————
var api = {
  /** 贡献点注册（v2 唯一 UI 注册语义；描述符只送形状，mount 函数留在帧内） */
  register: function (type, descriptor) {
    if (!descriptor || typeof descriptor !== 'object') return
    if (type === 'panel') panelDescriptors.set(descriptor.id, descriptor)
    post({
      type: 'register',
      regType: type,
      descriptor: {
        id: descriptor.id,
        label: descriptor.label,
        title: descriptor.title,
        hideWhenInRoom: descriptor.hideWhenInRoom === true
      }
    })
  },
  /** v1 兼容别名（panel 语法糖） */
  registerPanel: function (descriptor) { api.register('panel', descriptor) },
  log: function (line) { void call('log', 'log', { line: String(line) }) }
}

/** init 后按能力装配命名空间（activate 尚未运行——插件拿到的面从第一刻就是裁剪过的） */
function attachCapabilityApis() {
  if (caps.has('net')) {
    api.net = {
      fetch: function (url, init) { return call('net', 'fetch', { url: url, init: init }) },
      stream: function (url, init, onChunk) {
        var reqId = 'r' + (++callSeq)
        chunks.set(reqId, typeof onChunk === 'function' ? onChunk : null)
        return call('net', 'stream', { url: url, init: init, reqId: reqId }).then(
          function (head) { chunks.delete(reqId); return head },
          function (err) { chunks.delete(reqId); throw err }
        )
      }
    }
  }
  if (caps.has('secrets')) {
    api.secrets = {
      set: function (name, value) { return call('secrets', 'set', { name: name, value: value }) },
      get: function (name) { return call('secrets', 'get', { name: name }) },
      delete: function (name) { return call('secrets', 'delete', { name: name }) }
    }
  }
  if (caps.has('storage')) {
    api.storage = {
      get: function (key, fallback) { return call('storage', 'get', { key: key, fallback: fallback }) },
      set: function (key, value) { return call('storage', 'set', { key: key, value: value }) }
    }
  }
  if (caps.has('notes.read')) {
    api.notes = {
      /** 本书笔记（当前加载书籍；换书后调用即取新书笔记——范围契约 = notes.read） */
      list: function () { return call('notes', 'list') }
    }
  }
  if (caps.has('docs.read')) {
    api.docs = {
      list: function () { return call('docs', 'list') },
      read: function (name) { return call('docs', 'read', { name: name }) }
    }
  }
}

/** 阅读上下文（mount 的 ctx.reader；能力授予才存在，无书时调用面在 broker 侧报"没打开书"） */
function makeReader() {
  return {
    snapshot: function () { return call('reader', 'snapshot') },
    getSelection: function () { return call('reader', 'getSelection') },
    onSelectionChanged: function (cb) {
      // 推式订阅；退订函数**同步返回**（v1 契约口径——插件挂 ctx.signal 自清）
      selCb = typeof cb === 'function' ? cb : null
      void call('reader', 'subscribeSelection')
      return function () {
        if (selCb) { selCb = null; void call('reader', 'unsubscribeSelection') }
      }
    },
    jumpToQuote: function (exact, chapterIndex) {
      return call('reader', 'jumpToQuote', { exact: exact, chapterIndex: chapterIndex })
    }
  }
}

function applyCss(css) {
  var el = document.getElementById('__plugin_tokens')
  if (!el) {
    el = document.createElement('style')
    el.id = '__plugin_tokens'
    document.head.appendChild(el)
  }
  el.textContent = String(css || '')
}

function runMount(panelId, readerAvailable) {
  var d = panelDescriptors.get(panelId)
  if (!d || typeof d.mount !== 'function') {
    post({ type: 'error-log', message: '面板 ' + String(panelId) + ' 无有效 mount（注册缺失）' })
    return
  }
  var controller = new AbortController()
  signal = controller.signal
  var ctx = {
    signal: controller.signal,
    reader: caps.has('reader') && readerAvailable ? makeReader() : null
  }
  try {
    var cleanup = d.mount(document.getElementById('root'), ctx)
    if (typeof cleanup === 'function') cleanups.push(cleanup)
  } catch (e) {
    // mount 抛错只死本帧（沙箱错误边界）——上报可见，宿主窗口不连坐
    post({ type: 'error-log', message: 'mount 抛错：' + String((e && e.message) || e) })
  }
}

function runDispose() {
  disposed = true
  for (var i = 0; i < cleanups.length; i++) {
    try { cleanups[i]() } catch (e) { /* 清理函数异常不阻断其余清理 */ }
  }
  cleanups = []
  if (signal) signal.abort()
}

async function boot() {
  try {
    var mod = await import(ENTRY)
    if (typeof mod.activate !== 'function') throw new Error('入口缺少 activate(api) 导出')
    await mod.activate(api)
    post({ type: 'boot-ok' })
  } catch (e) {
    post({ type: 'boot-error', message: String((e && e.message) || e) })
  }
}

window.addEventListener('message', function (ev) {
  var d = ev.data
  if (!d || typeof d !== 'object' || d.token !== TOKEN) return
  if (d.type === 'init' && !bootDone) {
    bootDone = true
    caps = new Set(Array.isArray(d.capabilities) ? d.capabilities : [])
    applyCss(d.css)
    attachCapabilityApis()
    void boot()
    return
  }
  if (d.type === 'tokens') { applyCss(d.css); return }
  if (d.type === 'result') {
    var p = pending.get(d.id)
    if (!p) return
    pending.delete(d.id)
    if (d.ok === true) p.resolve(d.value)
    else p.reject(new Error(String(d.error || '宿主调用失败')))
    return
  }
  if (d.type === 'event') {
    if (d.event === 'net-chunk' && chunks.has(d.reqId)) {
      var fn = chunks.get(d.reqId)
      if (fn) { try { fn(d.text || '') } catch (e) { /* 分片丢弃，不切流 */ } }
      return
    }
    if (d.event === 'selection' && selCb) {
      try { selCb(d.payload === undefined ? null : d.payload) } catch (e) { /* 回调异常不击穿帧 */ }
      return
    }
    return
  }
  if (d.type === 'mount') { runMount(d.panelId, d.readerAvailable === true); return }
  if (d.type === 'dispose') { runDispose(); return }
})

window.addEventListener('error', function (ev) {
  post({ type: 'error-log', message: String((ev && ev.message) || '帧内异常') })
})
window.addEventListener('unhandledrejection', function (ev) {
  var r = ev && ev.reason
  post({ type: 'error-log', message: '未处理的 Promise 拒绝：' + String((r && r.message) || r) })
})

post({ type: 'hello' })
`
