# demo —— README 动图编排器（场景脚本 × CDP 截帧 × GIF 合成）

> 产物供根 README 展示：GIF 走 **GitHub Release asset**（随版本 tag 手动上传），
> README 外链——仓库零体积（口径见唯一待办清单「README 效果动图」条）。
> 信任级 = **不信任·待收编**（判据与登记见上级目录的脚本清单页，本条已在其表中）。

## 用法

```bash
node run.mjs                # 全部四片
node run.mjs --only s2      # 单片（s1=聚焦舞台 / s2=沉浸式阅读 / s3=书籍笔记轴 / s4=主题切换）
node run.mjs --out <dir> --keep   # 指定产物目录；--keep 留临时 userData 排障
```

每片：起一个**独立 userData** 的 dev 实例（`TUREAD_DEV_PROBE=demo` 预置样书与 3 条笔记、
`TUREAD_DEV_CDP=9229` 调试口、`TUREAD_DEV_OFFSCREEN=1` 屏外拍摄、`TUREAD_DEV_KEEPALIVE=1`
保活）→ CDP 驱动真实 UI（Input 域真鼠标悬停/点击 + 宿主总线编排）→ 定时
`Page.captureScreenshot`（≈9fps）→ `gifenc` 合成。产物 = out 下四片 GIF + 各自末帧 PNG
（编排器自验收用），**gitignore——发版时上传 Release、根 README 改外链**。

## 依赖与前提

- devDeps：`ws`（CDP WebSocket）、`fflate`（样书打包）、`gifenc` + `pngjs`（GIF 合成）——均纯 JS。
- 样书 = [sample-book.mjs](sample-book.mjs) 生成的自制 EPUB（三章原创繁體中文，几 KB，无版权
  包袱）；**ASCII 临时路径**（中文路径经环境变量传入会被编码坑掉，见 ui-shot 清单的已知坑）。
- 场景状态预置 = [demoProbe.ts](../../src/renderer/src/dev/demoProbe.ts)（`TUREAD_DEV_PROBE=demo`；
  样书走**真实导入队列**——直连导入会绕过书库网格的刷新事件；合成选区走 `getSelectionAnchor`
  全链路——锚点是引擎真货，笔记落库 `store.addNote`）。
- 屏外拍摄 = `TUREAD_DEV_OFFSCREEN` 门控（装配点在 main/index.ts：关遮蔽节流 + 显示即挪窗
  屏外）——Windows 无建虚拟桌面的公开 API，屏外窗口是不干扰桌面的等价物；CDP Input 是页内
  合成事件，不碰真实光标。
- 发版上传：out 下 GIF → Release assets → 根 README 改外链。脚本可随时重跑重录，产物可再生。
