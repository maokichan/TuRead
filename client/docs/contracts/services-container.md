# 契约 · 应用服务（用例层）与服务装配

> 形状权威 = `src/core/usecases/*.ts`；装配 = [`src/core/container.ts`](../../src/core/container.ts)（ServiceContainer 形状 1:1）。本页 = 编排语义与装配纪律（why、应然、边界）。
> 事件机制与 TypedEmitter 见[ports.md](ports.md)；协议词汇 = [`src/core/domain/protocol.ts`](../../src/core/domain/protocol.ts)。

## IRoomSession —— 房间会话（同步业务逻辑本体）

编排 = `INetService` + `IRenderService` + `IBookIdentityService`。**状态转发而非操作转发**：只同步 BookLocation 与聊天，翻页/滚动操作不转发；IRoomSession 不自己翻页（翻页是 UI 的事，跟随模式开关也在 UI）。

- **joinRoom 编排**：按房间建连（`net.openRoom`，握手带 `room`+nick——服务器要求）→ 上报指纹（`book: null` = **无书成员**，服务器本就支持 `fingerprint: null`：允许加入并返回 edition 供下载；位置比较的格式键从 join-ack 的 edition 扩展名推）→ 等 join-ack（超时归 `server-error`，不挂死；**并发 join 单槽 + 代次**：旧的那次在每个 await 恢复点自检、立即作废为 `superseded`——不是服务器的失败，UI 应静默处理）→ 成功后预载聊天历史（chat-history）。`lastLocation` 由调用方给（阅读状态在 ReadingState）。
- **位置上报**：翻页由内部监听 render.location-changed 自动广播；手动 `emitLocation` 与自动路径**同一节流出口、同一归属校验**。上报前校验「打开的书 ≡ 房间的书」（指纹口径 = `identity.verify`；渲染未打开书时不上报）。节流窗口等常量见 [`src/core/usecases/RoomSession.ts`](../../src/core/usecases/RoomSession.ts)（广播节流是 **client 职责**）。
- **远端位置派生**：server 不单独下发 room.location，而是广播 `room.presence` **全量成员快照**（含每人位置）→ 以 join-ack members 为基线、逐次 presence diff，位置变化才 emit location-updated；位置先过 `normalizeLocation`、比较走 `sameLocation`（定位系统纪律，不自行解释字段）。
- **订阅生命周期**：net 订阅属构造期、随实例存活；joinRoom 期只挂 render.location-changed，leaveRoom 只解绑 join 期订阅 → 离开后可重新 join。leaveRoom 同时断开房间连接——**聊天的生命周期归属于房间**（离开即断开，历史留在服务器、随房间级联清理）。
- **断线重连**：适配器按房间自动重连（握手地址不变），但服务器侧成员/订阅是瞬态的 → 用例层在 `connected` 且已入房时**重发 room.join**，随后按最后一条 id 增量补拉聊天（不重发的后果 = 「在房间里却不是成员」的幽灵）。`failed` = 重连耗尽：会话**自动复位**（自动 leaveRoom + system-message 告知）——消费方不必也不应再对半死态的会话做操作。
- **聊天合并**：广播（WS，**含发送者** = server 权威回执）与历史（REST 追加日志，加入 = 最近一页全量；重连 = `after=<最后一条 id>` 增量）来源不同，同一 id 会两头来 → 消费者一律走 `protocol.mergeChatMessages`（按 id 去重、升序）。
- **补书链路**：`downloadBookCopy`（服务器 `localCopy=1` 时可用；404 = 副本未上传）→ 调用方落盘（`picker.saveBookCopy`）→ 导入（`books.importBook`）→ 打开。
- `createRoom` 协议固定 `content-hash-v1`（edition 内容指纹，server 只登记不重算）；`uploadBookCopy` 幂等去重（分发源）。
- 形状（RoomSessionEvents / RoomState / JoinResult / SystemMessage）= [`src/core/usecases/RoomSession.ts`](../../src/core/usecases/RoomSession.ts) 与 [`src/core/domain/types.ts`](../../src/core/domain/types.ts)；失败 reason 词汇与归一判据 = [`src/core/domain/protocol.ts`](../../src/core/domain/protocol.ts)。

## IBookService —— 书架 + 导入

- **导入**：按指纹复用或新建电子版、加入唯一书库收录、登记文件位置；重新导入不清空分类或阅读数据。显式导入可以重新收录此前主动移除的书，来源自动扫描不能复活它。
- **恢复**：restoreFile 先核对指纹与当前收录，匹配才登记新位置；指定电子版而不匹配时抛业务错误且零写入。get 在主进程检查已知位置并选择可用副本；来源离线不确认其下文件缺失。
- `remove` 只删收录：真实文件、笔记与阅读状态都不动（不变量③）。
- `getLastRead`：优先最近阅读，无阅读记录回退最近入库（排序口径收敛在存储层的一条查询里）。
- 编排对象 = `IBookIdentityService`（指纹+元数据）与 `ILibraryStore`（持久化）；OCR 提 ISBN 是**可插拔步骤**（候选 `IOcrService`，v1 未定，见唯一待办清单）。

## IImportQueue —— 批量导入编排

- **为什么是用例**：串行、进度、取消、失败逐条上报属于**编排**，不是 UI 展示——此前写在 LibraryFeature 里，与同构的 CoverQueue 位置不一致（UI 应是 driving adapter）。编排链：`IBookPicker.readFile` → `IBookService.importBook`；`extToFormat` 随之从 UI 层移到 [`src/core/domain/format.ts`](../../src/core/domain/format.ts)（领域词汇映射，用例可依赖）。
- 语义：同一路径只入队一次；运行中可继续入队；**同一批次只进一个库**（enqueue 时给定）；cancel 只取消剩余（正在处理的那本跑完）；失败逐条带「哪本、为什么」（与扫描对账的 failures 同口径）。

## ICoverQueue —— 封面提取

- **为什么异步 + 队列**：封面提取要读整个文件 + 解析（大 PDF 可达秒级），导入时同步做会把「选完文件」变成「卡住不动」。串行（一次一本，避免 N 个大文件同时进内存）+ 可取消 + 单本失败不影响其余（事件上报）。
- 失败只对「确认无内嵌封面」（`NoCoverError`）落 `coverFailed` **负缓存**（不随启动重试，否则书库一大「存量补封面」每次启动重解析一遍；瞬态失败——解析窗崩溃/超时——不落，下次自然重试）；队列元素 = **edition id**（封面由内容决定，是 edition 级数据，与库无关）；已有 coverPath / 已负缓存的跳过。

## IScanService —— 来源对账与文件找回

- scanSource 的 discover 模式允许收录新书，recover 模式及 recoverDirectory 只恢复仍被收录的内容。来源与临时找回目录均有明确范围。
- 完整性由 coveredDirs / subdirsSeen 表达；完整枚举未列出文件或祖先才可确认缺失。根离线更新来源状态，不批量标记文件缺失；局部失败与截断只影响可证明范围。
- 文件位置分别记录 stat 快照；健康且未变化的发现扫描跳过整文件重读。缺失文件恢复与找回扫描重新核对身份，不以相同 stat 代替指纹。
- 同来源同模式单飞，不同模式串行；自动激活／回焦点节流，手动扫描不受节流限制。不做常驻文件监听。
- 返回新增、复用、恢复、位置缺失及失败明细与覆盖范围。取消收录、调整分类和移除来源不删除源文件或阅读资产。

## ServiceContainer —— 装配纪律

- 形状 = [`src/core/container.ts`](../../src/core/container.ts)（能力服务六件 + 应用服务五件）。**构造函数注入**依赖：`RoomSession(net, render, identity)`、`BookService(identity, store)`、`CoverQueue(metadata, thumbnailer, store)`、`ImportQueue(readFile, books)`、`ScanService`（复用 picker 的列目录 + 读文件能力）。
- **UI 只依赖 ServiceContainer**：不直接 import kookit / better-sqlite3 / WebSocket 实现。适配器目录约定：`src/core/adapters/{render,net,storage,identity,picker,clipboard,image}`。
- `IMetadataExtractor` / `IImageThumbnailer` 参与装配（CoverQueue 的依赖）但**不暴露在容器上**——没有 UI 消费方；后续有（如插件要解析）再议。
