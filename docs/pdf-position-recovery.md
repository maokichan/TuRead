# PDF 页内位置恢复

状态：暂缓，待用户恢复实施安排。根因尚未确认。

## 问题与范围

PDF 的 scroll 模式在页面中部阅读时，缩放后可能回到该页顶部，丢失正在阅读的内容位置。
目标是缩放、窗口尺寸变化或同书重开后，仍保留同一页的同一内容区域；仅页码相同不代表恢复成功。

本文只跟踪页内落点恢复。切换布局回到封面、全宽目录文字不可见、映射库缺失判定属于其他待修问题，
不因本问题暂缓而一并停止。

## 复现

1. 按 [测试环境要求](testing.md) 使用绝对路径的独立 userData，打开至少十页的 PDF；
   可用 [PDF 样书生成器](../client/scripts/demo/sample-pdf.mjs) 创建夹具，真实书籍只读。
2. 选择 scroll 模式及 100% 缩放，进入中间页，再向下滚动约 500px。
3. 通过参数面板将缩放改为 200%，等待重开与渲染落定。
4. 比较缩放前后实际可见内容：问题表现为落点回到该页顶部。
   同时测量页内相对坐标，避免把续帧层或正确的页码误认为正确落点。

## 源码定位

| 入口 | 关注点 |
|---|---|
| [阅读器参数编排](../client/src/renderer/src/features/ReaderFeature/index.tsx) | `changeParams` 在缩放引起几何变化前调用 `captureScrollAnchor` |
| [参数应用](../client/src/renderer/src/features/ReaderFeature/useReaderParams.ts) | `applyParams` 改变 PDF 舞台宽度的 CSS 变量 |
| [尺寸同步](../client/src/renderer/src/features/ReaderFeature/usePdfLayoutSync.ts) | ResizeObserver 在宽度变化后再次捕获位置，并调度防抖重开 |
| [渲染适配器](../client/src/core/adapters/render/kookitRenderAdapter.ts) | `captureScrollAnchor`、`pendingInPageOffset`、close、`renderTo`、`restoreInPageOffset` 的捕获与回放链路 |
| [打开与持久化](../client/src/renderer/src/features/ReaderFeature/useReaderOpening.ts) | `flushLastLocation`、ReadingState 与重开时的初始定位；用于区分页级恢复和页内恢复 |

现有实现已尝试保存相对于当前页容器的位移和舞台宽度，再按宽度比回放。
这些入口说明已有机制，不构成恢复正确的证据，也不应在接手时重新假定功能尚未实现。

## 待验证的机制

- 几何变化前的捕获是否被 ResizeObserver 的再次捕获覆盖，两次采用的坐标基准是否一致。
- `renderedChapter`、页容器顶部与舞台滚动位置在捕获时是否指向同一页、同一渲染状态。
- 重开初始定位与页内回放的先后顺序，是否存在后续滚动或延迟定位再次覆盖回放结果。

以上是排查方向，尚不能作为根因结论。恢复实施时先用复现验证，再决定修改位置。

## 待裁决的契约与边界缺口

- **「同书重开」的作用域与持久化口径**：[渲染适配器](../client/src/core/adapters/render/kookitRenderAdapter.ts) 当前的 `pendingInPageOffset` 仅在单次会话内存中保留，回放一次后清空，代码注释口径为跨会话恢复到页首；[存储实现](../client/src/main/store/sqliteStore.ts) 的 `reading_state` 表仅落盘 `BookLocation`，而 [契约总纲](../client/docs/contracts.md) 约定 `BookLocation`（同时用于房间同步）不新增字段。恢复实施前须明确「同书重开」是否包含关书或重启后经 `ReadingState` 恢复；若包含，须先裁定页内坐标的存储落点与协议边界。
- **修改边界与定量判据**：若复现定位的根因落在 `kookit` 内部而非宿主编排或适配器层，改动子模块并重打 vendor 前须先行确认；现行 [PDF 纸宽探针](../client/src/renderer/src/dev/pdfWidthProbe.ts) 对页内位移只做了宽松比值范围校验，实施验收前需补齐明确的缩放无关坐标容差口径。

## 完成条件

- 100%→200% 及反向缩放后仍在同一页的同一内容区域，按缩放无关的页内坐标判断。
- 连续调参以最终值与正确落点收敛；窗口 resize、工具卡开合和同书重开不造成意外位移。
- 页级位置与页内位置分别验证；切布局回封面的修复不能代替本问题验收。
- 不引入旧任务覆盖当前书、重复重开或空白页面回归。

具体量法与回归矩阵归 [PDF 位置保持复验方法](testing.md)，实现事实归 [阅读器域参照](../client/docs/features/reader.md)。
