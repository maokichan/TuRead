# AGENTS.md —— agent 会话入口

> 本文件 = agent 的**强制注入上下文**（渐进式披露）：只放指针、红线与命令速查，
> 细节一律指向权威文档、不在这里复读 —— 读什么、读多少，按下面的顺序按需加载。

## 项目一句话

**多人房间共读阅读器**：几个人进同一房间共读一本书，实时同步彼此的阅读位置与聊天。
渲染/解析复用 [kookit](https://github.com/koodo-reader/kookit)（AGPL-3.0，git submodule）；
同步服务器用 Go。当前 **client v0.2.10 / server v0.2.2**（本地阅读 + 房间同步端到端可用）。

## 阅读顺序（按需加载，不要一次全读）

> **子树入口**：进入 [`docs/`](docs)、[`client/`](client) 或 [`ops/`](ops/AGENTS.md)（仓库门控：守卫链 / 路径红线 /
> 跟踪声明）工作前，先读该子树自己的 `AGENTS.md`（只放该域的地图与增量红线，全局内容不重复）。

1. [`todo.md`](todo.md) —— 实施待办；暂缓的 PDF 页内落点单独见 [问题文档](docs/pdf-position-recovery.md)，不在待办重复登记
   新建／迭代测试、修改相关实现、升级依赖、调查假绿或退役资产时，先加载 [测试维护 skill](.agents/skills/turead-testing-maintain/SKILL.md)。
2. [`docs/direction.md`](docs/direction.md) —— 产品方向（批次的先验；条款改动须用户明示）
3. [`client/docs/contracts.md`](client/docs/contracts.md) —— 契约（领域类型 / 定位系统 §2 / 锚点 / [ports](client/docs/contracts/ports.md)）；插件归 [`plugins.md`](client/plugins/plugins.md)
4. [`client/docs/data-model.md`](client/docs/data-model.md) —— 数据建模（全局 SQLite 单库）
5. [`client/docs/architecture.md`](client/docs/architecture.md) —— client 六边形架构
6. [`client/docs/kookit.md`](client/docs/kookit.md) + [`render-interface.md`](client/docs/render-interface.md) —— 渲染引擎逆向与接口
7. [`client/docs/interactions.md`](client/docs/interactions.md) —— UI 功能组件设计（功能划分 + 交互语义）
8. [`client/docs/style.md`](client/docs/style.md) —— **渲染层风格基线（渲染层开发先读）**
9. server 的 [架构](server/docs/architecture.md)、[协议](server/docs/api.md)、[运维](server/docs/operations.md)
10. [`docs/testing.md`](docs/testing.md) —— **测试流程唯一文档**：资产声明 / 调度与生命周期 / 能力边界 / 例外维护
11. [`client/docs/build.md`](client/docs/build.md) —— **打包与发版（职能文档）**：滚版本清单 / 配方 / 发行物缺件

## 红线（违反 = 事故）

- **kookit 子模块内禁止 `git commit` / `git push`**（其上游仓库的 CLAUDE 规则）
- **查源码先接语义工具**：使用 Serena，遵循下方「语义工具」；未接入时先诊断配置。
- 依赖方向：UI → usecases → [ports](client/docs/contracts/ports.md) ← adapters；**领域层零依赖**
- **渲染层开发先读 [`client/docs/style.md`](client/docs/style.md)**：新组件不得自创视觉语汇
- UI 不直接 import kookit / better-sqlite3 / WebSocket 实现（只走 ServiceContainer）
- 引入新依赖**先核许可证与 AGPL-3.0 兼容性**
- **用户要求发版时，自动构建打包（`npm run dist`）**；仅滚版本号不等于发版。
  用户明确把打包交给其他 agent 时，遵循该分工；推送与远端 Release 仍按用户指示执行。
- 通用开发纪律（提交/版本分工、文档维护、删除即移入 [`trash/`](trash)）见 `generate-swe` skill
- **提交过门控链**：文档、卫生、测试资产及快速回归按 [治理入口](ops/AGENTS.md) 执行；报错按修法处理，agent 不用 `--no-verify`
- **路径一律仓库相对**：命令示例从仓库根运行；指代仓库根写 `<仓库根>` 占位；引用仓库外文件属越权（repoGuard 拦）
- **影响项目的决定写决策笔记**：[`.agents/notes/`](.agents/notes) 生命周期（机制见其 [README](.agents/notes/README.md)）；写新笔记前先查旧笔记（supersession）
- **装依赖先问人**：加依赖先提 proposed 决策笔记（写清用途与替代方案）征得同意，再按声明落地

## 语义工具

- 先调用 `initial_instructions`，必要时 `activate_project`；优先查符号总览，再按需读取符号与跨文件引用，确认改动面后修改并取诊断。
- 使用用户级接入配置，按工作目录识别项目；从多项目父目录启动时显式激活目标，避免把全局配置绑定到单个仓库。
- 接入验收须实际取得符号与真实调用方，配置读取或工具出现不足以证明可用。
- HTTP 接入尚未定案，当前接入参数和方案边界暂存 [Serena 接入简记](docs/agent-tooling.md)。

## 文档可写性（待实现）

- **不读代码也要能写文档**：行数与单行宽度上限、引用形态、绝对路径口径、豁免边界，须由文档纪律正文给全，
  不以「读守卫实现」为前置；只有描述当前行为的事实才核对源码与实况。
- 现状：解析细节仍以 [守卫实现](ops/AGENTS.md) 为准，尚未进纪律正文。完成条件见 [待办](todo.md) 的治理条目。

## 常用命令

### 跑起来（[README](README.md) 也有一份；打包见红线）

```bash
cd client
npm install
npm run dev            # 开发模式（Electron + 热更新）
```

### 验证工具链（口径与判据 = [`docs/testing.md`](docs/testing.md)）

```bash
node ops/scripts/testGuard.mjs list --json  # 生成资产及归属清单
node ops/scripts/testRun.mjs quick         # 稳定快速回归；真实场景按需执行
```

### 仓库门控（pre-commit 自动跑；链与口径见 [`ops/AGENTS.md`](ops/AGENTS.md)）

```bash
git config core.hooksPath .githooks       # clone 后一次性激活（hooks 配置不随仓库传播）
node ops/scripts/docGuard.mjs --report    # 文档体检：行数 / 行长 / 上限 / 占用率
node ops/scripts/repoGuard.mjs --report   # 卫生体检：绝对路径 / 密钥
node ops/scripts/docIndex.mjs check       # 跟踪声明与链接方向全量校验
```

### 真实渲染与诊断

CDP 与截图只按明确场景被动触发；视觉验收须有本次人工许可。CDP 只模拟动作，验收由应用主动探针和结构化日志裁定；许可、超时与退出条件见下述流程。
按 [测试流程](docs/testing.md) 选择运行器并隔离数据；程序注释说明实际驱动、断言及盲区。
展示页、事实采集完成或最终单张截图不能越界代表完整应用验收。

## 版本与提交

- 两端版本独立滚动，tag 带端名前缀：`client-v0.2.x` / `server-v0.2.x`
- **一次交付 = 一次提交**；版本滚动与 push 由用户定节奏；滚版本同步清单与配方 = [`client/docs/build.md`](client/docs/build.md)
- ⚠ 未获指示的改动并入当前版本（"已提交但版本未滚"合法，此时不打 tag）
