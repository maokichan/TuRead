# 决策：插件系统 v2——沙箱信任模型 + 能力网关 + 贡献点体系

Status: implemented

> 取代 [implemented/process/2026-11-05-plugin-spec](../process/2026-11-05-plugin-spec.md) 的信任模型条款
> （「官方独占 = 不防恶意只防误用」→ **防恶意**）；分发形态（手动安装 / GitHub Release /
> 无自动更新）只继承、不取代
> [implemented/product/2026-11-10-plugin-lifecycle](../product/2026-11-10-plugin-lifecycle.md)。
> 现状权威 = [`client/plugins/plugins.md`](../../../../client/plugins/plugins.md)（v2 重写）。

## Problem

插件 v1 是被首个官方插件（「問」）推着走的补丁集：契约被迫增补三次（选区拉取、选区推送、
流式网络），复盘登记了七项结构性短板（唯一待办清单「插件系统结构与管理调整」条）。
信任模型 v1 明文是「不防恶意只防误用」，同源装载（Blob URL 动态 import 进宿主渲染窗口）下
的攻击面经代码核实：任意插件可直调全部 IPC 通道——读任意插件密钥**明文**（归属参数自报、
宿主只验格式）、读写任意插件私有数据、读全部用户笔记与 vault 文档，与联网通道组合成完整
外泄链；mount 内抛错可击穿渲染窗口。本次用户三裁定把它们从「已知边界」变为「设计前提」：
**恶意行为纳入设计前提**、**宿主自带能力（文档/笔记）同等向插件开放**、
**「問」= AI 共读 + AI 解析注释同一插件**。

## Decision

四个机制 + 断代（全部落地，用户裁定：断代；`notes.read` 范围 = **当前加载书籍**的笔记，
换书后调用即取新书笔记、对话跨书持久是插件自己的事）：

1. **沙箱信任模型**：每贡献点一个 sandbox iframe（`allow-scripts`，opaque origin）——
   拿不到 `window.turead` / 父窗口 / localStorage，v1 攻击面由构造消灭。宿主信关（broker，
   `renderer/plugins/broker.ts`）唯一通道：帧 token + `event.source` 双验身份；密钥与私有
   存储归属恒取宿主分配值；能力门按 manifest 强制；错误边界 = 帧级（mount 抛错/崩溃只死
   本帧）；模块图随帧销毁真逐出（重载/禁用不再驻留内存）。插件代码经
   `turead-plugin://` 协议装载（主进程围栏 + 静态类型白名单）；帧内桥 shim = 宿主可信代码
   （`main/pluginBridge.ts` 字符串源，协议 `__host__/bridge.mjs` 送达）。
2. **能力网关**：manifest v2 增 `contract: 2` 与 `capabilities`（闭集）；安装管道校验、
   设置页明示授权面；v2 首发 `net`（含流式）/ `storage` / `secrets` / `reader` /
   `notes.read`（**当前书**只读）/ `docs.read`（vault 只读）；扩展律 = 声明命名空间 +
   broker 路由 + 单测，不再是契约重签；写侧留位不开放（写用户资产是产品决定）。
3. **贡献点体系**：`api.register(type, descriptor)` 泛化注册；v2 首发 `panel`（右欄卡片页格，
   `hideWhenInRoom` 让位语义不变）；`panel.companion` / `docs.slot` / `command` /
   `annot.insight` / `tts.engine` 登记不实现（卡片页 = 贡献点未来落位为 DIRECTION §3 既定）。
4. **生命周期补全**：契约**断代**（v1 拒载，官方件随批迁移：時鐘 v0.2.0 零能力沙箱验收件、
   問 v0.5.0 五能力）；升级 = zip 覆盖不变；store 补**按前缀删键**原语
   （`store:delete-settings-by-prefix`，卸载密文残留 v1 偏差补齐）；设置页逐插件「重新載入」。
5. **「問」的落位**：吸收「AI 解析注释」为同一插件——`notes.read` 已授予，解析注释最小
   闭环（面板内呈现）随下一批接入；宿主注释界面内嵌呈现 = `annot.insight` 未来贡献点。

## Alternatives considered

- **utilityProcess / 隐藏 BrowserWindow 隔离**：输在——UI 要嵌进卡片页，跨进程几何/滚动/z 序
  协同复杂且重；iframe 同进程足够隔离（威胁模型防的是插件代码越权，不是内核漏洞利用）。
- **Electron isolated world（同树不同 JS 世界）**：输在——contextBridge 无按 world 暴露的
  一等 API；DOM 同树 = 恶意插件可探测宿主结构；错误边界仍缺。
- **维持同源 + 通道白名单收口**：输在——拦不住归属参数伪造（v1 密钥跨件读取是构造性漏洞）；
  错误边界、样式通道、热载三短板一并无解。不满足「防恶意」裁定。
- **运行时逐次授权弹窗**：输在——打断研读主流程（方向条款：工具是客人）；安装时明示 +
  设置页可见已给知情面。
- **双轨兼容运行时（v1 blob + v2 沙箱并存）**：输在——两套装载/两套错误处理长期维护；
  生态仅两官方件，断代干净且动作小（用户裁定断代）。代价：既存第三方 v1 件失效，官方独占
  阶段接受，设置页报错给迁移指引。
- **贡献点声明式 manifest**：输在——注册合法性需要宿主语境（页签冲突、能力核对），命令式
  register + 宿主校验是 v1 已验证的可测路径。

## Consequences

换来的：恶意前提下的真实隔离（v1 攻击面表全消）；新宿主能力开放不再重签契约；样式通道归
插件（.plugin-ai-* / .plugin-clock 从宿主 styles.css 原样搬入各插件 styles.css，宿主只注入
token 闭集与 .text-action 公共层）；错误边界、真热载、多文件插件顺带到位；卸载密文可清。
付出的：桥协议一层（流式分片 scoped reqId 认领、选区推流、token 推送都过 postMessage——
問侧 rAF 批量落字保留，桥层不逐分片 DOM 写）；断代伤既存第三方 v1 件（生态官方独占阶段
接受）；`panel.companion` 与「阅读器内部权重模型」待办互锁（宽度档位待那批同裁，动工前
先回该条对齐）；`plugins:read-entry` IPC 通道随协议退役。验收 = npm test 220 全绿
（manifest v2 / 能力映射 / 桥源形态 / readPluginFile 围栏 / v1 断代拒载）+ typecheck 0 错；
真机链路（沙箱帧装载 / 問 全功能 / 主題 token 推送）待用户验收。
