# 决策：插件系统 v2——沙箱信任模型 + 能力网关 + 贡献点体系

Status: proposed

> 取代 [implemented/process/2026-11-05-plugin-spec](../../implemented/process/2026-11-05-plugin-spec.md) 的信任模型条款
> （「官方独占 = 不防恶意只防误用」，本篇升级为**防恶意**）；分发形态（手动安装 / GitHub Release /
> 无自动更新）不取**代、只继承** [implemented/product/2026-11-10-plugin-lifecycle](../../implemented/product/2026-11-10-plugin-lifecycle.md)。
> 落地后回写权威：[`client/plugins/PLUGINS.md`](../../../../client/plugins/PLUGINS.md)。

## Problem

插件 v1 是被首个官方插件（「問」v0.1.0→v0.4.1）推着走的补丁集：契约被迫增补三次（选区拉取、
选区推送、流式网络），复盘登记了七项结构性短板（唯一待办清单「插件系统结构与管理调整」条）。
信任模型 v1 明文是「不防恶意只防误用」，在此前提下有一批**真实攻击面**，本次用户三裁定把它们
从「已知边界」变为「设计前提」：

1. **恶意行为纳入设计前提**（信任模型升级）；
2. **宿主自带能力（文档 vault / 笔记）同等向插件开放**（系统性开放，不再按需开洞）;
3. **「問」= AI 共读 + AI 解析注释同一插件**（問要读笔记数据面）。

v1 同源装载（Blob URL 动态 import 进宿主渲染窗口）下的攻击面盘点（代码核实）：

| 攻击 | 路径 | 强制现状 |
|---|---|---|
| 读任意插件密钥**明文** | 直调 `plugins:secret-get`——`assertSecretOwner` 只验格式不验归属，`pluginId` 由调用方自报 | 无强制 |
| 读/写任意插件私有数据 | 直调 `store:get-setting` / `patch-setting`，键 = `plugin:<别的id>` | 无强制 |
| 读全部用户笔记 | 直调 `store:list-notes` / `list-all-notes` | 无强制 |
| 读全部用户文档（vault .md） | 直调 `vault:read`（文件名白名单在 main，但任意 vault 文件可读） | 无强制 |
| 数据外带 | 上两项 + `plugins:net-fetch` 组合 = 完整外泄链 | 无强制 |
| 击穿渲染窗口 | mount 内抛错无错误边界 | 无强制 |

结论：安全边界必须从「主进程通道级校验」上移到「**进程级隔离 + 能力级授权**」——同源前提下
通道白名单再密也拦不住调用方伪造归属参数。

## Proposal

四个机制 + 一个兼容裁定。总原则：**渲染权在宿主不变、插件不进六边形内核不变、手动安装不变**。

### ① 沙箱信任模型（机制基座）

- **每贡献点实例 = 一个沙箱 iframe**（`sandbox="allow-scripts"`，无 `allow-same-origin` →
  opaque origin）：拿不到 `window.turead`、拿不到父窗口、拿不到 localStorage——v1 的整张
  攻击面表由构造消灭，不再逐通道设防。
- **装载 = 宿主构造的 srcdoc 文档**（bootstrap 属宿主可信代码）：内含 postMessage 桥 shim +
  CSP（`script-src turead-plugin:`、`connect-src 'none'`）+ 插件入口的 module import。
  插件代码经新自定义协议 `turead-plugin://<id>/<file>` 装载（主进程 handler，路径围栏 =
  只从运行时目录供静态文件，同 `readEntry` 信任边界；顺带解锁多文件插件，单文件 .mjs 约束退役）。
- **broker（宿主页内）**：唯一信关。校验 `event.source` == 注册的 iframe；信封携带 broker
  分配的 pluginId（不信 iframe 自报——v1 密钥漏洞的根源）；按能力表分发到宿主服务面
  （net/secrets 走主进程，notes/docs/storage 走 ServiceContainer 端口）。
- **崩溃自愈**：iframe 内抛错/崩溃 = 该面板「插件已崩潰，重新載入」，宿主窗口不连坐
  （短板⑥）；**模块图随 iframe 销毁真正可逐出** → 逐插件重载不再重启窗口（短板⑦）。
- **样式通道**：插件文档自带完整 CSS 自由；宿主经 bootstrap 注入设计 token（CSS 变量）与
  可选公共层，视觉语汇仍归 STYLE §5.8 约束（短板④）。

### ② 能力网关（capability gateway）——宿主能力的系统性开放

- manifest v2 增两字段：`contract: 2`（宿主支持的主版本）与 `capabilities: string[]`。
  安装对话框**明示能力清单**（授权发生在安装时，不逐次弹窗打断研读——VS Code 同款）；
  设置页详情可见。未声明的能力 = 该 API 面在插件侧**不存在** + 越权调用拒绝并进日志。
- 能力命名空间（v2 首发）：

| 能力 | 内容 | 授予面 |
|---|---|---|
| `net` | https 代理 fetch / stream（含**二进制响应分支**——地图/图源前置于它） | 主进程代理，校验与上限同 v1 |
| `storage` | 私有键值（本件命名空间，broker 强制归属） | settings 表 `plugin:<id>` |
| `secrets` | safeStorage 保险库（broker 强制归属——v1 漏洞修补点） | settings 表密文键 |
| `reader` | snapshot / getSelection / onSelectionChanged / jumpToQuote（v1 全量） | ReaderFeature 适配 |
| `notes.read` | 笔记**只读**：本书笔记 + 跨书读模型（listAllNotes/NoteQuery） | store 笔记读模型 |
| `docs.read` | vault 文档**只读**：list / read | vault 通道 |

- **扩展律**：新宿主能力开放 = 声明命名空间 + broker 路由 + 单测三件事，不再是契约重签
  （七项短板的「每步撞宿主」从机制上封口）。**写侧留位不开放**（`notes.write` / `docs.write`
  等首用例出现时随批裁决——用户资产，写权限是产品决定不是技术决定）。
- 能力清单校验进 `validatePluginManifest`：未知命名空间拒绝**不静默**。

### ③ 贡献点体系（contribution points）

- 注册语义泛化：`api.register(type, descriptor)`，类型注册表宿主持有（每类型 = 描述符校验 +
  宿主装载器）；无效注册忽略并进日志（v1 纪律沿用）。manifest 不声明 UI（命令式注册 +
  宿主语境校验，v1 先例沿用）。
- v2 首发两类型：
  - `panel`——右欄卡片页格（v1 现有，转 iframe 装载；`hideWhenInRoom` 语义不变）；
  - `panel.companion`——**伴读面板**：宽度档位（归宿主的 `--rail-panel-w` 体系，与
    「阅读器内部权重模型」待办的对齐点：权重模型落地前只给档位不给连续拖拽）。
- 登记不实现的未来类型（占位即防特权通道复辟）：`docs.slot`（文档区扩展格）、`command`
  （命令面板条目）、`annot.insight`（宿主注释界面内嵌呈现——AI 解析注释的终极形态）、
  `tts.engine`（朗读引擎）。卡片页 = 贡献点的未来落位是用户既定方向条款（DIRECTION §3）。

### ④ 生命周期补全

- **契约断代**（用户待裁，见 Alternatives）：`contract` 主版本 > 宿主支持 = 拒载，设置页
  给可行动报错；時鐘/問 随批迁移 v2。
- 升级路径 = zip 覆盖（已实现）不变；**能力清单变更 = 必须重装确认**（升级 zip 的能力表
  与已授权表不一致时，安装对话框重新明示——授权跟着新清单走）。
- 卸载密钥残留：store 补**按前缀删键**原语（`plugin-secret:<id>:*` 可清），唯一待办清单
  相应收敛。
- dev 豁免（syncFrom 覆盖同步）不变；设置页增**逐插件重载**入口（沙箱使它成为廉价操作）。

### ⑤ 「問」的落位（裁定 #1/#3 的首个载荷）

問 吸收「AI 解析注释」：接 `notes.read`（当前书笔记为最小范围；全库级待裁），在**問面板内**
呈现解析结果（宿主注释界面内嵌 = `annot.insight` 未来贡献点，不随 v2 实现）。
時鐘 = 沙箱迁移的验收件（零能力插件：无 net/无 reader 也能活）。

## Alternatives considered

- **utilityProcess / 隐藏 BrowserWindow 隔离**：输在——UI 要嵌进卡片页，跨进程几何/滚动/
  z 序协同复杂且重；iframe 同进程足够隔离（威胁模型里没有内核漏洞利用，防的是插件代码越权）。
- **Electron isolated world（同树不同 JS 世界）**：输在——contextBridge 无按 world 暴露的
  一等 API；DOM 同树 = 恶意插件可探测宿主结构与注入面；错误边界仍缺。
- **维持同源 + 通道白名单收口**：输在——拦不住归属参数伪造（密钥漏洞是构造性的，不是实现
  疏忽）；错误边界、样式通道、热载三短板一并无解。不满足裁定 #1。
- **运行时逐次授权弹窗**：输在——打断研读主流程（方向条款 §1：工具是客人）；安装时明示 +
  设置页可见已给知情面。
- **双轨兼容运行时（v1 blob + v2 沙箱并存）**：输在——两套装载/两套错误处理长期维护；
  生态现仅两官方件，断代干净且动作小。断代的代价（第三方 v1 件失效）在官方独占阶段接受。
- **贡献点声明式 manifest**：输在——注册合法性需要宿主语境（页签冲突、能力核对），命令式
  `register` + 宿主校验是 v1 已验证的可测路径。

## Acceptance criteria

1. **沙箱事实可测**：插件 iframe 无 `window.turead`、无法访问父窗口与 localStorage；
   CSP 拒直连网络。恶意插件模拟集（伪造归属读他件密钥 / 直调桥 / 读未授能力数据 / mount 抛错）
   全部失败且进日志——以单测钉住。
2. **能力门可测**：未授予能力的调用被 broker 拒；安装对话框与设置页展示能力清单；
   `contract`/`capabilities` 校验进 manifest 单测。
3. **两官方件 v2 等价迁移**：時鐘（零能力）与問（net+storage+secrets+reader）全功能等价，
   含流式 + 选区推拉 + 引用跳回；問 接 `notes.read` 出「AI 解析注释」最小闭环（面板内呈现）。
4. **崩溃与热载**：逐插件重载不重启窗口；面板崩溃自愈不击穿宿主。
5. **文档与测试同步**：[PLUGINS.md](../../../../client/plugins/PLUGINS.md) 重写（§1 信任模型 / 能力清单 / 贡献点类型表 / 多文件打包）；
   manifest v2 / broker / 贡献点注册表单测随批。
6. **卸载干净**：`plugin-secret:<id>:*` 随卸载清除（store 前缀删键）。

## Risks

- **桥协议工程量**：流式分片路由、选区推流、面板几何同步都要过 postMessage——协议设计先于
  编码，样张先行；net.stream 的 reqId 认领机制平移进 broker。
- **opaque origin 断同源设施**：localStorage / 同源 fetch 不可用，插件自持状态必须走
  `api.storage`（契约明示；两官方件已合规，第三方迁移须知）。
- **流式性能**：多一跳（主进程→宿主 broker→iframe）；問侧 rAF 批量落字已在，桥层不做逐分片
  DOM 写即可，风险低但要实测长回答手感。
- **断代伤第三方**：既存第三方 v1 件（若有）失效——官方独占阶段接受；设置页报错给迁移指引
  （指向 [PLUGINS.md](../../../../client/plugins/PLUGINS.md) 新版）。
- **companion 面板与权重模型互锁**：宽度档位的判据与「阅读器内部权重模型」待办同裁——
  动工前合并对齐（该待办已明文「动工前先回本条对齐」）。
