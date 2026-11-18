# 决策：dev 调试桥（window.tureadDev）

Status: implemented

## Problem

渲染层的正式 API 面（`ServiceContainer`，ports/usecases）只住在 React 闭包里
（AppShell useMemo，无任何全局挂载）——控制台/CDP 够不到。调试真实链路（烘焙是否生效、
主题是否落位、书为什么没打开）只能：CDP 刨 DOM 树、坐标盲点击、直改 SQLite、翻 fileLog。
一次 PDF 烘焙调试里，"打开某本书 + 切主题 + 断言画布像素"三件小事全靠手工绕。

## Decision

- 开发态（`TUREAD_DEV_BOOK`/`TUREAD_DEV_PROBE` 任一在场）自动挂 `window.tureadDev`：
  `container` 全量引用 + 常用动作（`openBook` 走真实 ImportQueue / `openReader`/`closeReader`
  走 host / `setTheme` 走 patchSetting + applyDataThemeResolved / `getReaderState` / `getLogs`）。
- **调试即调既有 API，不开新面**：桥是"挂出来"，不是新造一层；所有动作复用用户路径
  （导入走队列——网格刷新事件照发，调试结论与用户所见一致）。
- 实现于 [`client/src/renderer/src/dev/debugBridge.ts`](../../../../client/src/renderer/src/dev/debugBridge.ts)
  （类型面独立 = [`debugBridgeTypes.ts`](../../../../client/src/renderer/src/dev/debugBridgeTypes.ts)，
  env.d.ts 的 Window 增补引用类型模块避免声明循环）。

## Alternatives considered

- **精选白名单**（只挂少数方法）：面小但每次调试都要往白名单加方法再热载——输（container 全量）。
- **打包产物也可挂**（localStorage 显式开关）：供发行版断言级验证，但可被控制台调 container，
  安全面扩大——输（待「打包产物跑自检不自退」条另立机制）。
- **用 import.meta.env.DEV 门控**：core 侧 tsconfig 无 vite/client 类型的既定避开口径
  （kookitRenderAdapter perfLog 先例）——输（沿用 devBook/devProbe 的被动 argv 门控）。
- **继续 CDP 刨 DOM**：能跑但每一步都是脆的（DPI 坐标两套空间、target 选错、树结构漂移即断）——输。

## Consequences

- 开发态的页面上下文可调全 container（安全面 = 与探针同级的开发态信任；打包产物零增量）。
- 探针/自检/新测试例可以直接用桥编排（不再手搓 DOM 路径）——`pdfBakeProbe` 首个消费者。
- 调试动作与用户路径同源（队列/管线复用），调试结论不会与真实行为分叉。
