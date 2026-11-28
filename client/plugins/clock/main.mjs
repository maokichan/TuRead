// 時鐘 —— 插件系统的第一个验证插件（契约 = client/plugins/plugins.md，v2 沙箱模型）。
// 验收链 = 发现 → manifest 校验 → 激活 → 注册右欄格 → 沙箱面板帧挂载 → 启停（用户定的最小验证件）；
// v2 起兼**沙箱验收件**：零能力插件（capabilities: []）在帧内激活/挂载/走时的全链路。
// 形态 = 用户定：纯文字走时；**零自创视觉语汇**——颜色与字号都走本插件 styles.css（token 注入），
// 插件代码里不写任何样式。宿主保证：卸载/禁用时清理函数会被调用（帧销毁 = 模块图逐出）。
export function activate(api) {
  api.register('panel', {
    id: 'clock',
    label: '時鐘',
    title: '時鐘',
    mount(el) {
      el.className = 'plugin-clock'
      const render = () => {
        const now = new Date()
        const hh = String(now.getHours()).padStart(2, '0')
        const mm = String(now.getMinutes()).padStart(2, '0')
        el.textContent = `${hh}:${mm}`
      }
      render()
      const timer = window.setInterval(render, 1000)
      return () => window.clearInterval(timer)
    }
  })
  api.log('插件「時鐘」已啟用')
}
