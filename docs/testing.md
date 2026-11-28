# 测试与验证口径（TESTING）

> **职能文档**：回归与验证的全部口径在此，不到验证环节不加载。专项细节不夺位——各专项
> `README` 是其领域权威（见下声明）；本页只做总口径、判据要点与指路。

## 环境事实（跑不起来的先看这里）

- **沙箱**：`npm test` / `npm run dev` / 任何探针经 esbuild 管道 stdio 或 Electron Mojo 命名管道 →
  受限沙箱下**必然 EPERM/FATAL，需放宽沙箱**；dev 启动必须脱离沙箱——沙箱化启动会损坏 GPU
  路径（WebGL 探测失败静默回落）。
- **`TUREAD_USER_DATA`**：探针/自检一律 `<工作区内独立目录的绝对路径>` 隔离（相对路径主进程
  拒载），**别碰真实书库**；`TUREAD_USER_DATA` 要落在工作区内。
- **调试桥 `window.tureadDev`**：开发态（`TUREAD_DEV_BOOK`/`TUREAD_DEV_PROBE` 任一在场）自动
  挂载——`container` 全量（ports/usecases）+ `openBook`（走真实导入队列）`/openReader/setTheme`/
  `getReaderState/getLogs`；控制台/CDP 断言的正式入口（调试即调既有 API，不开新面）；打包产物
  永不挂载。实现 = [`client/src/renderer/src/dev/debugBridge.ts`](../client/src/renderer/src/dev/debugBridge.ts)。
- **Electron ABI**：better-sqlite3 是 electron-v130 ABI，系统 Node `require` 会 `ERR_DLOPEN_FAILED`
  → 碰原生模块的临时脚本用 `[client/node_modules/electron/dist/electron.exe](../client/node_modules/electron/dist/electron.exe) <脚本.cjs>` 跑；
  Windows 下 Electron 的 stdout 抓不到 → **结果写文件再读**（统一日志落地后，生产诊断走
  `<userData>/logs/app.jsonl`，见 `@shared/log`）；脚本末尾 `app.quit()` 的 FATAL 噪音不影响结论。
- 换 Electron 大版本后 `npm run rebuild:sqlite`。

## 单元与静态

- **`npm test`** = 纯逻辑单测（vitest 秒级、无需书）：anchor/location 语义、`compareNoteOrder`、
  `readerFollow`、`noteLayout`、`protocol`、分层守卫（`layering.test.ts`）、迁移/双队列、
  RoomSession、插件三件、日志轮转。
- **`npm run typecheck:all`** = 四个 tsconfig（node / web / test / **preview**）。
  ⚠ **preview 覆盖样式样张——改数据层或组件 props 后必跑**（「样张整页黑屏」就是漏跑它）；
  ⚠ [`tsconfig.test.json`](../client/tsconfig.test.json) 不设 `jsx` → 纯 `.ts` 不能 import `.tsx` 的类型（数据形状住纯模块里）。
- 渲染层视觉守卫：`styleGrammar.test.ts`（transition 走 `--dur-*`、z-index 档位、字号白名单），
  随 `npm test` 跑。

## 渲染链路（真窗口探针，均需沙箱放宽 + 隔离 userData）

| 探针 | 触发 | 断言口径 |
|---|---|---|
| 渲染自检 | `TUREAD_DEV_BOOK=<书>` | 导入→打开→渲染→位置；`[TUREAD-TEST-OK/FAIL]` 驱动退出码 |
| [library](../client/docs/features/library.md) | `TUREAD_DEV_PROBE=library`（需 `TUREAD_DEV_BOOK`） | 多库/書箱/收录/edition 复用读模型 |
| note | `TUREAD_DEV_PROBE=note` | 选择→锚点→高亮→跳转→删除全链路 ①–⑥ |
| link | `TUREAD_DEV_PROBE=link`（需 `TUREAD_DEV_BOOK` 指向**脚注样书**，构造器 [`client/test_docs/build-footnote-repro.mjs`](../client/test_docs/build-footnote-repro.mjs)） | 书内链接三分支不导航 iframe：同文件锚点原地滚 / 跨文件脚注跳章定锚 / 外链发 `link-external`（Issue #2 白屏回归） |
| pdf-note | `TUREAD_DEV_PROBE=pdf-note`（需 `TUREAD_DEV_BOOK` 指向 PDF） | PDF 笔记全链路：选区→context-menu anchor→kookit-pdf-rect 载荷→回显/删除；几何框選（合成拖曳→geom-captured→落库→回显） |
| pdf-bake | `TUREAD_DEV_PROBE=pdf-bake` + `TUREAD_DEV_BOOK=<PDF>`（样书 = `sample-pdf.mjs` 产物） | 烘焙断言：保留色彩档深纸落位 / 僅亮度无彩色（通道极差）/ 深底页判向；canvas 像素直读（三跳 DOM） |
| pdf-flash | `TUREAD_DEV_PROBE=pdf-flash` + `TUREAD_DEV_BOOK=<多页 PDF>`（样书 = `sample-pdf.mjs` 产物，`textPages: 12`；40+ 页大书会让跳转看门狗撞上预渲染链合法时长，勿用） | 目录跳转闪白（R3）：四主题 × 两烘焙 × 新远页（含 N−4 卸载舞步）／缓存回跳／快速连跳——**事件级仪器**在可见翻转的微任务当场读像素（深色主题可见帧亮度必须 < 0.6；**未观测到目标帧即 FAIL**）+ 页 iframe 背景钉纸色（about:blank 封口；背景 missing 也 FAIL） |
| [room](../client/docs/features/room.md) | `TUREAD_DEV_PROBE=room` | **唯一要真 server**：token/建房/标定/聊天/历史 16 断言；负向断言留 `net:send` 报错日志是预期的 |
| paged-interact / pdfWidth | `TUREAD_DEV_PROBE=…` | 事实行探针（无产品断言，看数字） |
| room-peer | `TUREAD_DEV_PROBE=room-peer` + `TUREAD_DEV_KEEPALIVE=1`（第二实例配**独立** `TUREAD_USER_DATA`） | 双开联调驻留型（独立 member token）；单实例锁按 userData 界定——共用 userData 的第二实例会被锁直接退出 |

超时用 `TUREAD_DEV_TIMEOUT_MS` 放宽；样书首章纯图片扉页时探针自动逐章找正文。探针只留生命周期
边界与日志通道（用户裁：自主点击不可靠，CDP 终审不投入）。

## 阅读器与映射书库回归

下列是已裁定的验收要求，不表示现有探针已经覆盖；执行时按缺口补断言，结果必须来自当前运行。
交互语义归功能总纲，视觉几何归阅读器细则；不要保留被新裁决取代的固定档位／永久让位断言。

| 范围 | 必须验证的行为 |
|---|---|
| 自由纸宽／PDF 缩放 | 小字 PDF 超出现有最大档仍可放大；超宽两端可达；适宽／适页与自定义切换有效；EPUB 重排正常；连续调节最终值正确、重开有节制 |
| 格式参数与状态 | EPUB／PDF 互切仅显示有效项；各自参数重启恢复；参数变化保持当前页与合理页内落点；工具卡开合不暗改缩放；超宽时批注输入框仍完整可操作 |
| 目录跳转闪白 | 四主题 × 两烘焙模式，覆盖新远页／缓存页／快速连跳／回跳；稳态像素正确之外，提供过渡帧或可靠逐帧判据证明未显示白色中间态 |
| 跳转历史 | 目录／笔记／AI 引文／已有书内链接均可往返；源位置准确；同位去重、分支截断、失败／过期不入栈、标签隔离、功能域分流均正确 |
| 映射状态 | 隔离夹具覆盖新增、删除、根内改名移动、移出移回、整子目录移动、根离线、局部失败／截断、快速切库；同内容笔记与进度不丢，重启后新路径可打开；单库缺失不损坏另一库的有效收录 |
| 连动回归 | PDF 框选／划线／记号笔在缩放后仍对齐；翻页／滚轮／选区与横向查看不冲突；反复开关书与切标签无空白或旧任务覆盖 |

按需扩展既有 pdf-bake、pdfWidth、pdf-note、note、link、library 探针及相关纯逻辑测试。
闪白须在首次可见帧附近观测，渲染结束后的单张截图不能证明过渡无闪白；失败与取消也须能收尾。
扫描性能测量区分目录遍历、文件读取、指纹与解析，比较未变化库的重复扫描，不凭体感宣称优化。
真实样书只读；文件改名／移动／删除均在生成夹具上进行，路径与 userData 隔离按环境事实执行。

### PDF 位置保持的复验方法

- 用样书生成器创建至少十页 PDF，隔离 userData 打开；按参数面板或调试桥 `setReaderParams` 调参，不直接改 CSS 冒充用户操作。
- **页内落点**：滚动到中间页并下移约 500px，再将缩放从 100% 改到 200%；按当前页容器测量相对位移，验证仍在同一内容区域，不能只比较页码。
- **页级恢复**：跳到非首页后，在 scroll／single／double 间切换；核对实际可见页与 `getPosition()`，双页允许当前页落在同一跨页组合，不能回到封面。
- 分别覆盖连续调参、工具卡开合、窗口尺寸变化与重开；观测必须等渲染落定。字段已落盘、续帧层仍显示旧画面或最终页码相同，均不足以证明恢复正确。
- 页内与页级是独立判据；页内问题的暂缓范围见 [问题文档](pdf-position-recovery.md)，不能将相邻缺陷一并视为暂缓。现有 PDF 尺寸事实行不替代位置恢复断言。

## 样张与蜂群

- **样式样张**：`npm run style`（:5199）+ 无头机检 `smoke.cjs`（判据与量法坑的**权威** =
[style-gallery README](../client/scripts/style-gallery/README.md)；[样式验收](../client/docs/style/acceptance.md) §8.0 是视觉验收口径）。
  ⚠ **探针的假数字/假绿比 FAIL 更危险**：`--scale` 自检计时环境；受控组件必须自持 state；
  模板字符串不写反引号（改完 `node --check`）。
- **蜂群**：`npm run swarm`（纯 Node，退出码即结论）——A1 全员到齐 / A2 位置不含发送者 /
  A3 聊天回执含发送者 / A4 离房不残留 / A5 无意外错误；覆盖边界 = 同步逻辑/协议/传输。
  判据权威 =[swarm README](../client/scripts/swarm/README.md)（每房上限 20，别超）。

## server 侧

`go test ./...`（白盒在源码旁）+ [`server/test/e2e/`](../server/test/e2e)（黑盒走 HTTP/WS）；e2e 洪泛
`TestE2EFloodNoDrop` 本机既有不稳（非回归，登记 TODO）。

## 发行版冒烟（打包之后才做）

独立 userData 起 [`release/win-unpacked/TuRead.exe`](../client/release/win-unpacked/TuRead.exe) → 应落盘 `config.json` + `store.db` +
`covers/<editionId>.jpg`。打包配方与红线 = [`client/docs/build.md`](../client/docs/build.md)。
