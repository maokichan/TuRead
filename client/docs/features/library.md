# 书库（library）—— feature 参照

本页维护实现落点与验证边界；产品规则归交互裁决，持久化口径归数据建模，接口形状归契约。

## 实现落点

| 层 | 归属 |
|---|---|
| 界面编排 | [LibraryFeature](../../src/renderer/src/features/LibraryFeature/index.tsx)，导航历史、后台队列、分类操作与检索分别由域内钩子维护 |
| 书卡与呈现 | [BookRow](../../src/renderer/src/components/BookRow.tsx)、[BookTile](../../src/renderer/src/components/BookTile.tsx)、[LibraryToolbar](../../src/renderer/src/components/LibraryToolbar.tsx)，沿用聚焦舞台与窗口化 |
| 来源与恢复 | [来源管理](../../src/renderer/src/components/SourceManagerDialog.tsx)、[文件恢复](../../src/renderer/src/components/BookRecoveryDialog.tsx) 共用具名、圈定与恢复焦点的弹窗骨架 |
| 用例 | [BookService](../../src/core/usecases/BookService.ts) 编排身份、收录与文件位置；[ScanService](../../src/core/usecases/ScanService.ts) 区分发现和找回 |
| 存储 | [SqliteStore](../../src/main/store/sqliteStore.ts) 与 [组织迁移](../../src/main/store/singleLibraryMigration.ts) |
| 跨域入口 | [命令与恢复请求](../../src/renderer/src/features/libraryCommands.ts)；阅读器失效文件回到书库恢复流程 |

## 单一集合、多种入口

全部书包含所有收录，书箱保存多重成员引用；未分类与无可用文件是内置过滤。来源视图按已知文件位置浏览目录。全库检索跨组织入口并保留缺失条目；清词返回当前视图。

书卡通过可用性投影显示「無可用文件」，仍可选中、进入聚焦舞台、分类及恢复。打开前在主进程检查已知位置，存在其他副本时回退；来源离线不将其下每个文件确认为缺失。阅读标签和笔记跳转也使用同一恢复入口。

拖书入箱与菜单的加入动作幂等增加引用；从当前箱移除只删当前引用。箱子本身仍是单亲树，防环与有子箱拒删继续由存储强制。全部书根层不提供含义模糊的拖书移出操作。

## 来源与扫描

来源管理独立于导入。保存来源不自动扫；显式「掃描加入」可发现新书，「掃描找回」及临时目录找回只匹配已收录电子版。取消目录选择保留原值，操作使用提交锁与就地结果；失败不会被报告为成功。

扫描按文件位置保存 stat 快照，只对健康且未变化的位置跳过整文件读取。找回与缺失后恢复重新核对内容身份。对账保留 coveredDirs / subdirsSeen 完整性判据，来源离线更新来源状态，不批量标记文件缺失。自动激活与回焦点节流十秒，同来源同模式合并，不同模式串行。

可用性只更新受影响电子版；重复状态不写入，大来源分批重算，来源文件关系具有索引。记录历史位置缺失不作内容替换证据；只有验证可用的新内容占据同一路径时才使其他版本的该位置失效。

移除来源停止跟踪并解除文件位置上的来源引用；文件和书籍收录都保留。取消书籍收录记录扫描排除项，自动发现或找回不会复活；用户显式导入可以再次收录。

## 迁移与验证

组织升级先备份原数据库，再事务合并收录。旧库转为迁移书箱，旧箱树及多个成员引用保留；映射根独立为来源，所有旧位置保留。电子版、笔记和阅读记录不重写身份。完成标识防止重启重复迁移或恢复已取消收录的条目。

[扫描与组织检查](../../src/core/usecases/ScanService.test.ts) 使用真实 SQLite 语句、临时目录和实际指纹适配器，覆盖迁移／回滚／幂等、多重成员、多位置、完整性、找回边界及节流；Node 驱动的事务适配不能证明 Electron ABI 或启动备份。

[应用日志探针](../../src/renderer/src/dev/libraryProbe.ts) 走真实 Electron IPC 与原生 SQLite，验证单书库、成员关系、缺失检索、原身份恢复及笔记读写。它不模拟系统文件选择器或弹窗键盘，不证明视觉；界面试用仍需人工复核。独立启动备份检查必须使用隔离数据，不接触真实书库。

封面仍由异步串行队列提取，并保留永久失败负缓存；导入沿用串行、进度与取消。列表／网格、封面缓存、虚拟窗口及层级后退前进继续复用原机制。
