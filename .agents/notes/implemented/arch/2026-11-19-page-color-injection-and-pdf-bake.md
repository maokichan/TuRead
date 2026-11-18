# 决策：文字书页色四主题注入 + PDF 烘焙四主题推广 + 仅亮度模式

Status: implemented

## Problem

页色与底板在浅色主题下多段色差（用户截图像素对账：`[书内容暖米 #ece4d9][kookit 白边距 #ffffff][桌 #e7e9eb=--bg]`）。
根因 = 原裁决「浅色不注入、保留书自有外观」留下的空档：`--page-bg/--page-text` token 四主题都定义了，
但注入只在深色发生，浅色页色任由 kookit 默认（白 body）与书自带 CSS 决定。同因不同面：PDF 烘焙
只有纯色·深一套数学（vendor `bakeDarkModePixels`，色保反色），`isSelfDarkCanvas` 深底跳过造成
「部分烘培部分不烘培」；羊皮纸·深无 profile（待办记「暖调偏移待用户定」）。

## Decision

- **文字书页色四主题注入**（用户改判原裁决）：`buildReaderCss` 颜色块四主题恒注入
  `body,html` 底色+文字色。浅色接管范围 = **底色+文字色两项**；深色补偿四项（链接下划线/
  代码底色透明/图片降透明/表格边框）保持仅深色。
- **PDF 烘焙政策收进适配器**（[`pdfBake.ts`](../../../../client/src/core/adapters/render/pdfBake.ts)）：
  kookit config 对 PDF 恒 `isDarkMode:'no'`（内建烘焙唯一门控被关闭、成死代码），适配器在
  rendered 钩子逐页烘焙；二色 = 宿主 token；模式随 `RenderOptions.bakeMode` 下发
  （缓存命中重开 = 适配器自持状态，不经 mutateRenderConfig）。
- **profile 矩阵**：保留色彩 = 纯色·浅恒等 / 羊皮纸·浅双色调 / 两套深色同用反色数学
  （invert→hue-rotate→contrast 逐行移植 vendor；羊皮·深沿用，暖调偏移作废）；
  僅亮度 = 全主题统一（逐像素 Rec.709 亮度落 纸↔墨 轴 + **整页判向**，判据移植
  `isSelfDarkCanvas`），**无跳过**——深底扫描页不再保留原色。
- **开关**：阅读参数面板 PDF 条件行（配置住使用处政策），`readerSettings.pdfBakeMode`，
  默认保留色彩，改 = 走重开闭环。

## Alternatives considered

- **页桌同色**（纸 = 底板）：抹掉纸/桌层级语义（DIRECTION §2「全屏的是桌，正文是居中的纸」）——输。
- **浅色完全同深色口径**（img/a/code/table 补偿照搬）：浅色下书籍彩色外观被压最平——输（用户裁接管最小集）。
- **羊皮·深暖调偏移**：逐主题调参验收成本高、无已验收观感——输（沿用反色，用户裁定）。
- **纯映射不判向**：黑底扫描页整体变浅底、反差极大——输（整页判向，用户裁定）。
- **深底页跳过保留原样**：= 现状行为，正是用户诉求要消灭的「部分烘培部分不烘培」——输。
- **烘焙继续住 vendor**：子模块禁提交，政策无法演进（四主题/模式开关都做不了）——输。
- **仅亮度默认开**：深色 PDF 立即变灰度观感，升级零变化原则——输（默认保留色彩，用户裁定）。

## Consequences

- 书自带的暖底/深底在浅色下被主题页色覆盖（接管代价，换页/底板一致观感）。
- 僅亮度下图表/彩色插图失去色相（用户明示「不保留色彩，只保留亮度」）。
- kookit 内建烘焙成死代码：升级敏感区（§5 #16 `isDarkMode` 构造期捕获）对 PDF 的烘焙语义
  不再生效——升级后内建数学变化不影响本侧像素结果。
- PDF 烘焙走 rendered 钩子 = 每页一次 getImageData/putImageData（与内建同开销）；
  续帧快照/外部 rendered 监听拿到的已是烘焙后像素（烘焙先于事件下游消费）。
