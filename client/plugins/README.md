# [client/plugins/](client/plugins) —— 插件开发工作区

> 规范的权威 = [`plugins.md`](plugins.md)（信任模型 / 开发标准 / 能力网关 / 贡献点 / 生命周期，
> 本目录自持）；接口形状 = [`../src/shared/plugin.ts`](../src/shared/plugin.ts)；视觉 =
> [`../docs/style.md`](../docs/style.md) §5.8。
> 本目录 = 工作区事实：插件源码住这里。**产品获取 = 手动安装**（官方插件经 GitHub Release 分发
> zip、设置页「安裝插件…」导入——不随包、无自动补齐，用户裁定）；**dev 豁免** =
> 非打包启动时本目录被覆盖同步进 `<userData>/plugins/`（改完源码重启 dev 即生效，见
> [plugins.md](plugins.md) §4）。**v2 断代**：manifest 必带 `contract: 2` + `capabilities`
> （v1 件拒载；官方件已随批迁移）。

## 现有插件

| 插件 | 能力 | 说明 |
|---|---|---|
| [`clock/`](clock) | —（零能力） | 時鐘 v0.2.0——右欄「時鐘」格，纯文字走时。**插件系统的第一个验证插件**：验收发现/校验/激活/占格/启停全链路；v2 起兼**沙箱验收件**（零能力插件在沙箱帧内的全链路） |
| [`ai/`](ai) | `net` `storage` `secrets` `reader` `notes.read` | 問 v0.6.0——AI 共读助手：右欄「問」格（`hideWhenInRoom`，进房让位聊天）。带当前位置与全书目录对话，流式输出 + 思维链折叠（`net.stream`）；划选自动挂引用 chip、引用『…』可点跳回；「解析本書筆記」= AI 解析注释最小闭环（本书笔记 → 【筆記】信封 → 流式解析落会话，换书不换对话）；OpenAI 兼容接口、key 走 safeStorage 保险库；多会话历史。**全能力参照实现** |

新插件 = 本目录加一个文件夹（布局与标准见 [plugins.md](plugins.md) §2；发布 = 打 zip 走安装
管道或随 GitHub Release）；启停/重载/卸载语义见 [plugins.md](plugins.md) §4。
