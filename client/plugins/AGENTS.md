# [client/plugins/](client/plugins) —— 官方插件开发（agent 子树入口）

> 插件开发**不是源程序侧**：插件运行在沙箱 iframe 的宿主 `API` 上（不进 ServiceContainer、
> 不碰六边形内核；与宿主唯一通道 = broker 信关），本子树自持全部规范与工作区事实——只开发
> 插件的 agent 读到这里即可开工，无需进入 [client/docs](../docs) 的主程序文档群（除非任务
> 触及宿主侧）。全局红线在仓库根 `AGENTS.md`；提交过门控链（pre-commit 三守卫自动跑）。

## 本子树地图

- [`PLUGINS.md`](PLUGINS.md) —— **规范权威（v2 沙箱模型）**：信任模型、开发标准、能力网关、
  贡献点体系、生命周期、数据落点。先读它，读完即可写插件；宿主实现细节 =
  [`src/renderer/src/plugins/broker.ts`](../src/renderer/src/plugins/broker.ts)（信关）+
  [`src/main/plugins.ts`](../src/main/plugins.ts)（扫描/安装/协议）+
  [`src/main/pluginBridge.ts`](../src/main/pluginBridge.ts)（帧内桥 shim 源；改它需重启 dev）。
- [`README.md`](README.md) —— 工作区事实：现有插件清单（時鐘 = 沙箱验收件、問 = 全能力参照实现）。
- `<id>/plugin.json` + 入口 ESM + 可选 `styles.css` —— 一个插件一个文件夹；dev 启动时主进程把
  工作区**覆盖同步**进运行时目录（`syncFrom` 豁免，政策住装配点 `main/index.ts`；
  `<userData>/plugins/`，运行时目录不进仓库）。v2 断代：manifest 必带 `contract: 2` 与
  `capabilities`（v1 件拒载）。

## 增量红线（插件域）

- **manifest 校验不静默**：坏字段/坏 id/越界 entry/未知能力一律拒绝并进日志；`id` = 文件夹名；
  `contract: 2` 必带（断代口）。
- **能力声明即授权面**：只声明真正需要的——未授予的 API 面在帧内**不存在**，越权调用进日志；
  写侧能力（`notes.write` 等）留位不开放，首用例随批裁决。
- **注册在 activate 内同步完成**（boot-ok 前必已送达，异步注册不挂载）；`mount` 返回清理函数；
  定时器与订阅挂 `ctx.signal` 自清。
- **渲染权在宿主**：插件只拿帧内 `#root`；样式走本插件 `styles.css`，颜色/字号/圆角/动效
  **只准引用宿主注入的 token 与 `.text-action` 公共层**，不写死色值（[STYLE](../docs/STYLE.md)
  §5.8 红线同样约束插件）。
- **联网只走 `api.net`（https-only，主进程代理）**；密钥只走 `api.secrets`（落库即密文）；
  私有数据只走 `api.storage`；笔记/文档只读走 `api.notes` / `api.docs`——不碰文件系统、
  不打宿主 IPC 的主意（沙箱帧物理够不着，试了也白试）。
- **所有插件可卸载；获取 = 手动安装**（用户裁定：无任何自动补齐，官方件经 GitHub Release
  分发 zip 走设置页导入；dev 侧豁免 = 装配点 `!app.isPackaged` 时 `syncFrom` 覆盖同步）；
  禁用 ≠ 卸载；设置页有逐插件「重新載入」（帧销毁 = 模块图逐出）。
- kookit 子模块红线（禁 commit/push）与本子树无关但全局生效（见根 `AGENTS.md`）。

## 验证与发版

- `npm test`（manifest/能力/桥源形态/PluginManager 单测随全仓跑；插件自身逻辑写成可测纯函数）。
- 实机验证 = dev 启动后设置页「插件」注册表（能力授权面一行可见）+ 右欄卡片页页签；
  帧内错误/越权调用进 logStore（探针态经统一日志落盘）。
- 打包**不随**插件（安装包零插件；分发 = GitHub Release zip 走设置页手动安装，配方与滚版本 =
  [`client/docs/BUILD.md`](../docs/BUILD.md)）。

## 宿主侧牵连时的读序（按需，不属于本子树日常）

manifest/api 形状变更 → [`src/shared/plugin.ts`](../src/shared/plugin.ts) +
[`client/docs/CONTRACTS.md`](../docs/CONTRACTS.md)（总纲）；数据落点 →
[`client/docs/DATA_MODEL.md`](../docs/DATA_MODEL.md) §1；卡片页插槽 →
[`client/docs/features/reader.md`](../docs/features/reader.md)；设置页注册表 →
[`client/docs/features/settings.md`](../docs/features/settings.md)。
