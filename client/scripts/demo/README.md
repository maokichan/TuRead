# demo —— 动图备料（样书生成器 + 场景状态预置探针）

> ⚠ **路线变更（用户裁）**：脚本截帧 → GIF 的编排器路线**已否决**（产物卡顿严重、
> 无封面观感差——截帧路线本质给不了录屏的流畅度），编排器已移 trash/（scripts-demo-runner）。
> **现行口径 = 先录屏、后转 GIF**（人工录屏，工具自选）。本目录保留两件**录屏备料**：
>
> - [sample-book.mjs](sample-book.mjs)——自制样书生成器（三章原创繁體中文 + SVG 封面 + nav
>   目录，几 KB；录屏用书，无版权包袱）。node 直跑：先 import 再 `buildSampleBook(<绝对路径>)`。
> - 状态预置探针 = [demoProbe.ts](../../src/renderer/src/dev/demoProbe.ts)（`TUREAD_DEV_PROBE=demo`
>   + `TUREAD_DEV_BOOK` + `TUREAD_DEV_KEEPALIVE=1`）：样书走真实导入队列入库、开进阅读器、
>   预置 3 条笔记（两色划线 + 一条批注）后停在界面——录屏直接开拍，不用手工备状态。
>
> 信任级 = 不信任·待收编（判据见上级目录的脚本清单页）。
