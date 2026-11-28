# 插件（PLUGINS v2）——信任模型 / 开发标准 / 能力网关 / 生命周期

> 归属：**[client/plugins/](client/plugins) 子树**——插件开发的一切在本目录与本文（只开发插件的 agent 读到
> 这里即可开工）。v2 沙箱模型（决策笔记
> [.agents/notes/implemented/arch/2026-11-12-plugin-system-v2.md](../../.agents/notes/implemented/arch/2026-11-12-plugin-system-v2.md)）
> 取代 v1「官方独占 = 不防恶意只防误用」；分发形态（手动安装 / GitHub Release / 无自动更新）继承
> [2026-11-10-plugin-lifecycle](../../.agents/notes/implemented/product/2026-11-10-plugin-lifecycle.md) 不变。
> 形状权威 = [`src/shared/plugin.ts`](../src/shared/plugin.ts)（manifest / 能力闭集 / 校验判据）；
> 宿主实现 = [`src/renderer/src/plugins/broker.ts`](../src/renderer/src/plugins/broker.ts)（信关）+
> [`src/main/plugins.ts`](../src/main/plugins.ts)（扫描/安装/协议文件服务）+
> [`src/main/pluginBridge.ts`](../src/main/pluginBridge.ts)（帧内桥 shim 源）；
> 功能裁决 = [`client/docs/interactions.md`](../docs/interactions.md)（§5/§13）；视觉 = [`client/docs/style.md`](../docs/style.md) §5.8。

## 1. 信任模型 v2：沙箱隔离（防恶意）

**每个插件贡献点 = 一个 sandbox iframe**（`sandbox="allow-scripts"`，无 allow-same-origin →
opaque origin）：拿不到 `window.turead`、拿不到父窗口、拿不到 localStorage——插件与宿主之间
**唯一通道 = 宿主信关（broker）**。插件代码经主进程围栏的自定义协议
`turead-plugin://<id>/<file>` 装载（`PluginManager.readPluginFile`：只认扫描结果 + 路径围栏 +
静态类型白名单）；插件文档由宿主构造（srcdoc + CSP：`script-src turead-plugin:`、
**`connect-src 'none'`**——联网唯一通道是桥）。

| 判据 | 强制点 | 强制强度 |
|---|---|---|
| 入口不越界 | 协议只从扫描结果按 id 供件，路径围栏拒 `..`/绝对路径/未登记类型 | 强（主进程） |
| 身份不伪造 | 每帧宿主分配 token；入站消息 `event.source` + token 双验；密钥/存储归属**恒取宿主分配值**（v1「调用方自报归属」漏洞的修补点） | 强（broker） |
| 能力门 | manifest `capabilities` 声明（闭集）；未授予的 API 面**不存在**，越权调用拒绝并进日志 | 强（broker + 安装时明示授权） |
| 网络只许 https | `assertFetchableUrl`（20MB / fetch 120s / stream 10min 上限），主进程代理前拦截 | 强 |
| 密钥 | `assertSecretName`；safeStorage 落库即密文；明文只在取用瞬间回到插件帧 | 强 |
| CSP | `script-src turead-plugin:`；`connect-src 'none'`（网络不开口） | 强 |
| 错误边界 | mount 抛错 / 帧内崩溃只死本帧（「插件已崩潰」可重载），宿主窗口不连坐 | 强（构造） |
| 内存逐出 | 模块图随帧销毁——重载/禁用真逐出，不再驻留到窗口重开 | 强（构造） |

**第三方立场**：契约开放不变——照本文与 [src/shared/plugin.ts](../src/shared/plugin.ts) 形状做出的插件走同一 zip
安装管道；但 v2 起隔离是**真实的**：第三方插件只能拿到它声明的能力，宿主不再假设它善意。

## 2. 开发标准

- **一个插件 = 一个文件夹**：`client/plugins/<id>/`，`id` 与文件夹名一致（`/^[a-z0-9][a-z0-9-]*$/`，
  = 运行时目录名与设置键命名空间）。**多文件可用**（相对 import 经协议解析）。
- **manifest（`plugin.json`）**：`id` / `name` / `version`（semver 形态；`comparePluginVersions`
  防降级）/ **`contract: 2`**（断代口：宿主只装 contract = 2，v1 拒载——升级契约 = 断代 +
  官方件随批迁移） / **`capabilities`**（能力名数组，闭集 = `PLUGIN_CAPABILITIES`） /
  `entry`（目录内相对 `.mjs`，禁绝对路径与 `..`） / `styles?`（插件自有 `.css`，随帧自动装载） /
  `description?`。校验 = `validatePluginManifest`（纯函数，单测钉住）；坏件拒绝并进日志、
  跳过不中断其余插件。
- **打包与安装（zip，唯一产品获取管道）**：一插件一 zip；`plugin.json` 在 zip 根或唯一顶层
  文件夹内（文件夹名 = manifest.id）。**显式声明**：① zip ≤ 50MB、解压后 ≤ 100MB；② 版本比较 =
  同版本拒、低版本拒（防降级）、高版本覆盖 = 升级；③ 已装 manifest 损坏按 0.0.0 → 允许覆盖；
  ④ 原子落位（临时目录 → 入口实物校验 → 换名，失败清暂存）。**更新检查不存在**（用户裁定）——
  升级 = 下载新 zip 重新导入；**能力清单变更 = 随新 zip 生效**（授权面以新 manifest 为准）。
- **入口导出 `activate(api)`**（缺 = 激活失败，可见不静默）；**注册在 activate 内同步完成**
  （boot-ok 前注册必已送达——异步注册不挂载）。`mount(el, ctx)` 在**沙箱帧内**被宿主经桥驱动：
  `el` = 帧内 `#root`，`ctx = { signal, reader? }`；返回清理函数；定时器与订阅挂 `ctx.signal`
  自清。激活是一次性的（注册收集完激活帧即销毁）——面板帧按需另起，**同入口各帧独立**，
  跨帧状态走 `api.storage`。
- **样式**：v2 起样式通道归插件——`styles.css` 住在插件目录（帧内自动 `<link>`），颜色/字号/
  圆角/动效**只准引用宿主注入的 token**（随主题推送）与公共层（`.text-action` 族）；不写死色值
  （[风格规范](../docs/style.md) §5.8 红线同样约束插件）。
- **日志**：`api.log` 进内存 logStore（探针 selfCheck 读尾部）+ 同步 console；不落盘。
- **测试**：`pluginManifest.test.ts` / `pluginCapabilities.test.ts`（含桥源形态断言）/
  `pluginManager.test.ts`；插件自身逻辑写成可测纯函数。

## 3. 能力网关（宿主能力的系统性开放口）

**开放新宿主能力 = 三件事**：`PLUGIN_CAPABILITIES` 声明命名空间 + broker 路由分支 + 单测——
不再是契约重签。**写侧留位不开放**（`notes.write` / `docs.write` 等：写用户资产是产品决定，
首用例出现时随批裁决）。

| 能力 | api 面 | 后端 | 范围判据 |
|---|---|---|---|
| `net` | `api.net.fetch(url, init)`；`api.net.stream(url, init, onChunk)`（resolve 于流末） | 主进程 https 代理 | 全网（https-only） |
| `storage` | `api.storage.get/set`（patch 原子合并） | settings 表 `plugin:<id>` | 本件私有（broker 强制归属） |
| `secrets` | `api.secrets.set/get/delete` | safeStorage 密文键 | 本件私有 |
| `reader` | `ctx.reader.snapshot / getSelection / onSelectionChanged / jumpToQuote` | ReaderFeature 适配 | 当前打开的书（换书即换注册；`getSelection` 无书 = null，`snapshot`/`jumpToQuote` 无书 = 报错） |
| `notes.read` | `api.notes.list()` → `{ editionId, title, notes: PluginNoteView[] }`（只读投影：id/kind/color/body/excerpt/chapterIndex/时间戳） | store 笔记读模型 | **当前加载书籍**的笔记（用户裁定范围；换书后调用即取新书笔记——对话跨书持久是插件自己的事） |
| `docs.read` | `api.docs.list() / read(name)` | vault 通道（只读） | 全部文档（vault 主进程白名单） |

- **贡献点体系**：注册语义 = `api.register(type, descriptor)`（`registerPanel` = panel 别名）。
  v2 首发 = `panel`（右欄卡片页格；`hideWhenInRoom` 进房让位）。**登记不实现**的未来类型：
  `panel.companion`（伴读面板，宽度档位——与「阅读器内部权重模型」待办互锁，动工前合并对齐）、
  `docs.slot`、`command`、`annot.insight`、`tts.engine`。
- **主题 token**：broker 读宿主 computed style 的 token 闭集（`PLUGIN_TOKENS`）注入帧内
  `:root`，主题切换即推送——插件观感随主题，无需自管。
- **协议与 IPC 清单**：`turead-plugin://`（主进程围栏供件）+ `plugins:list` / `install-zip` /
  `uninstall` / `net-fetch{,-stream}` / `net-fetch-chunk` / `secret-{set,get,delete}` +
  `store:delete-settings-by-prefix`（卸载清密文）。**渲染层不传路径**；v1 的 `plugins:read-entry`
  通道已随协议退役。
- ⚠ **激活帧 vs 面板帧**：装载 = 激活帧（隐藏，收注册）→ 面板格打开 = 面板帧（同入口、
  只认本格注册、宿主发 mount）。两帧各自独立——同插件两帧的模块状态不共享。

## 4. 生命周期

- **获取 = 手动安装（用户裁定，决策笔记 [implemented/product/2026-11-10-plugin-lifecycle](../../.agents/notes/implemented/product/2026-11-10-plugin-lifecycle.md)；无任何自动补齐）**：官方插件经 GitHub Release 分发
  zip（[build.md](../docs/build.md) 滚版本步骤），设置页「安裝插件…」导入；新装机零插件。
  **dev 豁免**：`!app.isPackaged` 时工作区覆盖同步进运行时目录（改完源码重启 dev 即生效；
  单向覆盖不删多余；打包路径物理触达不到同步）。打包**不带**插件。
- **装载（现实现）**：主进程扫描 + manifest 校验（坏件跳过不连坐；**v1 manifest 在校验口
  拒载**，错误信息可行动）→ 渲染层按启用清单起激活帧收注册 → 注册表交右欄卡片页；
  面板格打开时面板帧按需装载。失败件在设置页标「加載失敗」，其余不受牵连。
- **启停 / 重载（现实现）**：启用态落 settings `plugins.enabled`（缺省启用）；切换任意插件 =
  全量重载；**逐插件「重新載入」**在设置页（帧销毁 = 模块图逐出，v1 的重启级热载退役）。
- **卸载（现实现）**：语义 = 文件 + 数据一并移除；禁用 ≠ 卸载。`plugins:uninstall({ id })`：
  目录围栏 → 删 `<userData>/plugins/<id>/` → 渲染层清 `plugin:<id>`（写 null）+
  **`plugin-secret:<id>:*` 按前缀删键**（v2 新原语，v1「密文清不掉」偏差已补齐）→ 重跑
  loadPlugins。卸载是宿主权力，不经插件同意。
- **运行时目录** = `<userData>/plugins/<id>/`（随数据目录整体迁移）；**开发工作区** =
  [`client/plugins/`](client/plugins)。

## 5. 数据落点（卸载清理清单的依据）

| 数据 | 落点 | 卸载时 |
|---|---|---|
| 插件代码 | `<userData>/plugins/<id>/` | 删目录 |
| 私有键值 | settings 表 `plugin:<id>` 键 | 写 null 清值（键壳残留——store 无单键删除原语，如实） |
| 密钥 | settings 表 `plugin-secret:<id>:*`（safeStorage 密文） | **按前缀删键**（v2 起可清） |
| 对话历史等业务数据 | 插件自管，物理上在上述键内 | 随键清 |
