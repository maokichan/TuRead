# 阅读器（reader）—— feature 参照

> 本页 = 阅读域的**架构锚点与实现细节**；交互裁决（阅读页零控件、全局禁选、卡片页形态、
> 目录内嵌等）的权威在功能总纲阅读器节；接口形状 = [`contracts/ports.md`](../contracts/ports.md)；
> 视觉细则 = [`style/components-reader.md`](../style/components-reader.md)（一律以它为准）；kookit 逆向 = 渲染引擎逆向/渲染接口。

## 1. 架构锚点

| 层 | 归属 |
|---|---|
| Feature 组件 | [`src/renderer/src/features/ReaderFeature/`](../../src/renderer/src/features/ReaderFeature)：`index.tsx`（编排 + 键鼠意图 + JSX）+ 域钩子 `useReaderParams`（参数态与应用）、`useReaderOpening`（开书/关书与位置持久化）、`useReaderNotes`（笔记/划线全生命周期）、`useRoomFollow`（跟随三道闸门）、`useReaderFullscreen`（沉浸全屏）、`usePdfLayoutSync`（PDF 环境同步：resize → 续帧重开；主题 → 原位换色）+ `pdfContinuityOverlay.ts`（缩放续帧置顶层）+ `useReaderStatus`（顶栏位置发布）+ `readSessionRecorder.ts` / `readingClock.ts`（会话时长与实时累计，统计数据面归 [notes](notes.md) 域 ReadingStats）；域内组件 `ReaderRail`/`ReaderControls`/`TocPanel`/`iframeBridge`/`readerFollow`(+test) |
| usecases | 无独立 usecase——`render` 端口即用例 |
| [ports](../contracts/ports.md) | `render`（IRenderService：open/renderTo/翻页/goToChapter/goToPosition/applyTheme/applyTypography）；房间侧消费 render 的位置事件（解耦，互不 import） |
| adapters | `render/kookitRenderAdapter`（有状态编排）+ 纯模块 `render/kookitAnchor.ts`（选区→锚点原语/按搜索重锚）、`render/kookitNote.ts`（Note→引擎载荷）、`render/readerCss.ts`（注入 CSS 拼装）；`render/kookitLoader`、`render/pdfjsSetup`、`render/charset`（TXT 编码） |
| domain | `core/domain/location.ts`（三级角色 key/hint/display；与 room/library 共享）、`theme.ts`（与 [settings](settings.md) 共享）、`input.ts` 阅读段绑定 |
| 缝合件 | 右欄卡片页槽位宿主 = `ReaderRail`（插件格也挂此处）；`roomSession.ts` 共享投影（聊天页）；`readerCardBus`/`chromeSearchBus` 登记面 |

## 2. 实现细节

**布局几何**：外层全屏「桌」（桌色 = 底板本色，用户定平压底板）+ 内层居中定宽「纸」（`--read-width` =
语义选择按正文实际字号、目标行长与内边距计算，填满跟随窗口；`--page-w` = min(纸宽, 视口可用宽)，不为未呼出的两侧工具永久让位，
目录先收缩、再退让）；实际字号经渲染端口读取，尚未就绪时使用基准值并在 rendered 后校正。设置页维护 readerLayout 目标行长，
通过共享通知即时更新，语义选择归 readerSettings。旧像素纸宽仅用于升级时选择接近的语义档。纸 1px `--page-edge` 边、`--page-pad-x` 内边距；宿主容器 `#page-area` 就是纸
（kookit 硬契约，`clientWidth` 决定排版宽度，见渲染引擎逆向 §5）；桌容器把滚轮转发给列（鼠标停两侧
留白也能滚；PDF 缩放超宽时纸容器横向滚动，`deltaX` 显式转发）。滚动条 2px 静息几乎不可见；
短章节（kookit 余量 +300px 内）整条隐藏。

**iframe 事件桥**（`components/iframeBridge.ts`）：kookit 正文渲染在 iframe 独立 document，
焦点进书页后键盘/滚轮到不了宿主 window——F11/Esc 失灵的根因。桥对同源 iframe 文档挂同一套监听
（MutationObserver 追踪懒加载章节），按键只看当前界面不看焦点；输入类目标让位。

**分页滚轮翻页**：接管范围 = 整个阅读器区（含左右点击翻页带——带压在纸面上方，挂纸上会漏；
目录/参数面板内部让位）；平滑滚轮短窗累积 + 过阈值翻页 + 冷却窗防连翻；scroll 模式不拦
（iframe 内原生滚动自管）。

**PDF 纸宽**：`readerSettings.pdfWidth` 保存整页／适中／适宽三档。档位文字在底层，细线与竖推子叠压其上；横向拖动时推子非线性地滞留当前档周边，推过门槛才换档，回推有保持区；松手应用吸附档，未过门槛回原档，取消恢复原档；亦支持键盘选档。
整页端点按已渲染页面的高宽比、窗口高度及单双页布局重算；旧百分比仅用于迁移。
内部 `pdfZoom` 换算宿主宽度；分页引擎的 `pdfZoomFactor` 从目标宽与整页端点派生，避免重复缩放或被高度限制钳住。
续帧覆盖层与正文共用实时 CSS 水平几何，卡片动画中也不退回纸容器左缘。
**位置恢复链路**：`changeParams`／尺寸观察点调用 `captureScrollAnchor`，close 保留
页内位移；`renderTo` 按 lastLocation 定位，页级不符时按章号兜底，再由 `restoreInPageOffset` 回放位移。
PDF 页级校正使用实际页容器；真实目录可能只列部分页面，目录项数量不得充当总页数或截断跳转目标。
该链路的存在不保证恢复正确；页内恢复的暂缓边界与排查入口见 [问题文档](../../../docs/pdf-position-recovery.md)，
其他待修缺陷归待办，页级与页内分别按测试口径验证。参数分组 =
`core/domain/readerCapability.ts`（PDF：紙寬/佈局/烘焙；重排文字类：紙寬/字號/行距/段距/
內邊距/佈局；漫画（CB*）：紙寬/內邊距/佈局——依据 kookit 渲染实现，不凭扩展名编造）。

**PDF 环境同步**：窗口或缩放引起的宽度变化仍经防抖与续帧重开；切主题不重开书。
适配器按弱引用保留已加载画布的原始像素，主题变化时从原始像素重新烘焙，避免重复反色。
共同颜色进度驱动外壳令牌、文字正文变量及 PDF 旧页快照的透明度；透明画布先补原纸色，
嵌套文档坐标转换为宿主坐标，保证中间页的快照确实位于当前视口。真实输入可立即取消快照，
不阻塞翻页与导航；缩放和烘焙模式改动仍按原路径处理。

**翻页绑定**：`←/→`、`Space`（分页）、`PgUp/PgDn` + 鼠标点击左右 1/4 区域（仅分页模式）+ 侧键
（XButton1/2 = 上/下页，仅阅读态）。

**主题注入**：正文页色 = `IRenderService.applyTheme`（kookit `setStyle` 注入口，一次注入全书生效；
四主题都注入底色+文字色，浅色接管范围 = 底色+文字色两项，书自带的彩色元素保留）；
排版（字号/行距/段距）= `applyTypography` 注入（kookit `KookitConfig` 无字体字段，vendor 内
`StyleHelper` 无调用点——注入是唯一通路，[contracts/ports.md](../contracts/ports.md)）；`data-theme` 不会自动跟上 iframe，
阅读中切主题必须同步调 `applyTheme`。

**卡片页几何**（实现面）：scrim 容器 = flex 行，阅读卡 flex-1 与槽位并排；`--page-w` 锚定视口、
`.reader-stage` 位移补偿 `--slot-w`×½（纸全程静止）；卡片内容经 portal 送进槽位，数据/状态仍归
ReaderFeature。召唤登记：`features/readerCardBus.ts` 登记页族清单，命令面板据此给「呼出X」。

**跟随当前位置**：判据 = `components/readerFollow.ts` 纯函数（+单测），打开/换书瞬时落位、跨章平滑
跟随；位置只到章（kookit 不给章内进度）。点正文高亮 = 卡片页切「筆記」定位（只读）。

**跳转历史**：每本书独立、会话级线性后退/前进 = `readerJumpHistory.ts`（纯类
+ 单测；模块登记表随关标签销毁，AppShell 关标签/关其他标签路径调 `disposeReaderJumpHistory`）。
只记**主动跳转**——目录（`jumpChapter`）/ 笔记（`onNoteJump`）/ AI 引文（`ctx.reader.jumpToQuote`）/
书内链接（适配器 `link-navigated` 起跑哨事件，位移前同步派发）——统一走 `navigateTo`：捕获跳转源 →
执行 → 等落位（location-changed + 120ms）→ `commit(源, 到达点)`（**同位判据 = 域层 PDF 页序回退
chapterDocIndex**——kookit scroll 模式 page 恒 0；失败/无位移提交**不截断**前进分支；回放失败
`cancelReplay` 拨回指针）。普通滚动/翻页、自动恢复、参数重开、房间跟随不经过 navigateTo；重放持旗标
不再入栈。底面后退/前进按激活域分流：阅读域 = `readerNavBus`（`featureNavBus` 工厂实例，与书库/
笔记域总线互不覆盖）；阅读域鼠标侧键仍是翻页。目录退让只按正文实际左边界判定，不以卡片收窄后的容器宽推算。按住 `t`／`F6` 临时呼出并聚焦目录；
满宽呼出临时收窄正文，为目录建立可读空间。目录内 ↑/↓、Home/End 只移焦点，Enter 跳转；
松键立即恢复原宽度、显示状态与焦点；Esc、失焦、切域亦取消，无延迟卸载。正文优先、目录次之；普通开卡不影响仍有实际留白的目录。此生命周期由共享阅读器处理，覆盖重排类及 PDF。

**退出阅读器时序**：`Esc` 分流先退全屏再关当前标签（邻位激活/最后回书库）；功能域切换保留窗口全屏。
进入时自动全屏仅在进入阅读器时读取当前设置并请求开启；真实全屏状态由 main 在 `enter/leave-full-screen` 广播，
渲染层只订阅跟随。

## 3. 验证路径

阅读状态由阅读域发布到顶栏总线；当前位置跟随渲染事件，累计时长来自既有会话投影与实时段。失焦、隐藏和离开阅读域暂停，小于十秒的段仍不落库，展示刷新不增加心跳写库。状态文案与边缘滚动样式归交互及外壳规范。

[状态探针](../../src/renderer/src/dev/readerStatusProbe.ts) 检查真实开书、位置更新、累计时长接线、关闭重开以及滚动／渐隐／模糊的计算样式；不代表视觉或长时计时验收。位置、计时与跨书状态分别有单测。

`dev/selfCheck.ts`（TUREAD_DEV_BOOK 无头渲染自检：导入→打开→渲染→位置，退出码经 main）·
壳层转场、双卡、全屏与主题等原 DOM 回归入口已退役，相关场景待按行为迁移为探针日志验收 · `dev/pdfWidthProbe.ts`（PDF 纸宽事实探针）·
`dev/pdfBakeProbe.ts`（烘焙）/ `dev/pdfFlashProbe.ts`（跳转事件与像素采样，不保证所有转场帧；流程见
[测试规范](../../../docs/testing.md)）· `dev/noteProbe.ts` 渲染半链 ·
单测 `readerFollow.test.ts` / `readerJumpHistory.test.ts` · [阅读布局探针](../../src/renderer/src/dev/readerLayoutProbe.ts) 检查目录焦点、宽度恢复与 PDF 续帧；合成输入与有限帧采样不代表全部原生交互或视觉验收。样张：ReaderRail/批注输入栏段落。
