# 标志（BRAND）

> **职能文档**：TuRead 标志的造型、取舍与素材落点；不承担渲染层 UI 的视觉规则
> （[风格基线](../client/docs/style.md) §1 保持无 logo）。

![TuRead 标志（浅色）](brand/turead-mark.svg#gh-light-mode-only) ![TuRead 标志（深色）](brand/turead-mark-inverse.svg#gh-dark-mode-only)

TuRead（共阅）的标志是两排书脊。前层五本实心，后层四本淡一档，宽窄高矮不齐；
每层各有一条底线，后层整体向右上退开，从前面书脊的缝里露出。
取的是在书架之间看进去的那一眼，不是打开的书、书签、卡片或字母。

## 设计上的几件事

- **两层**：不加第三层，不做中心透视，也不做上下对齐——纵深只靠前/后明度与错位。
- **后层不复制前层**：书数、宽窄与节奏都另取一组，才像"下一排书"，而不是重复的条码。
- **缝要窄**：层间留 0.5（64 网格）。1.5 的白边曾像楼群之间的天光；收到 0.5 才回到书与书。
- **克制**：不画卡片轮廓、V 签尾、读者圆点。对面有没有人交给想象，不把它做成必选图形。
- **单色透明**：用 `currentColor`，后层 42% 不透明度。系统图标另垫深底，README 用墨色/反白两版。

## 资产

- 标：[墨色 SVG](brand/turead-mark.svg) · [反白 SVG](brand/turead-mark-inverse.svg)
- 发行物：[Windows 图标](../client/build/icon.ico)；源为 [深底图标 SVG](brand/turead-app-icon.svg)
- 被放弃的方向与原因：[标志决策](../.agents/notes/implemented/product/2026-12-18-turead-mark.md)
