# docs/ —— 项目级文档（agent 子树入口）

> 本目录放**项目级与跨域职能文档**：方向、标志、顶层架构、验证与文档维护。client 域细节在 [`client/docs/`](../client/docs)
> （域入口 [`client/AGENTS.md`](../client/AGENTS.md)，文档群分工在 [`client/docs/AGENTS.md`](../client/docs/AGENTS.md)），server 域在 [`server/docs/`](../server/docs)。
> 全局入口在仓库根 `AGENTS.md`；本文件只放导航；全项目维护准则见文档维护页。

## 本目录文档（读序）

1. [`testing.md`](testing.md) —— **测试流程唯一文档**：资产声明、调度与生命周期、结果边界及例外维护；
   涉及测试设计、相关实现复核、升级或真实反馈时加载。
2. [`direction.md`](direction.md) —— 产品方向（批次的先验）。**条款改动须用户明示**。
3. [`architecture.md`](architecture.md) —— 顶层架构（三端关系、数据流；刻意保持轻）。
4. [documentation.md](documentation.md) —— 全项目文档维护、命名、引用与对表规则。
5. [pdf-position-recovery.md](pdf-position-recovery.md) —— PDF 页内位置恢复问题：暂缓边界、复现、源码定位与完成条件。
6. [agent-tooling.md](agent-tooling.md) —— Serena 接入参数与 HTTP 待定事项；通用使用要求归会话入口。
7. [brand.md](brand.md) —— 标志的造型、取舍与资产落点。

[`prototypes/`](prototypes) = 交互原型（**不进产品构建**；本地静态服务器打开，ESM 不走 file://）：
`toc-final-home.html` = 内嵌目录 + 权重模型样张（批1.20）。
