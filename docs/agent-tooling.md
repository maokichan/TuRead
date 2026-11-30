# agent-tooling.md —— 本地 agent 工具链

> **职能**：本仓本地开发工具链（当前只有 Serena）的配置事实、用法与交接边界。
> 与产品能力无关、不进产品构建；agent 与本机开发者共用。Serena 相关事实以本文为唯一落点。

## 一、Serena 是什么

Serena（`serena-agent`，Python 包）是跑在本机的 **MCP 服务器**，不是编辑器插件。它把
**语言服务器（LSP）的语义能力**（gopls / tsserver）包装成一套 MCP 工具供 agent 调用：

| 能力 | 相对 grep + read 的差别 |
|---|---|
| 符号总览与按名查找 | 返回结构（类/函数/方法/常量）与签名、文档，不必整文件读入 |
| 跨文件引用 / 实现查询 | 只回真实调用点与实现，不回注释、字符串里的同名文本 |
| 按符号编辑 | 以符号边界替换/插入/改名，不整文件重写，改不坏上下文 |
| 静态诊断 | 直接取 LSP 诊断，不必先跑一次构建 |
| 记忆 | 跨会话知识落在仓内的 `.serena/` 目录，随仓库走 |

MCP（Model Context Protocol）是 agent 与外部工具的通用协议；serena 以 **stdio** 子进程方式被客户端拉起。

## 二、本仓现状

- [`.serena/`](.serena) —— Serena 的项目配置与记忆目录。[`project.yml`](.serena/project.yml) 随仓提交，
  语言服务器为本仓实际用到的 `typescript` + `go`（client 侧 TS、server 侧 Go）；
  `cache/` 与 `project.local.yml` 由 [`.serena/.gitignore`](.serena/.gitignore) 排除。
- 运行器为 `uv`（`pip install uv` 提供 `uvx`），serena 版本钉在 `serena-agent==2.1.0`（PyPI 稳定版）。
- 本仓 `.vscode/` 被 gitignore：本机的 `.vscode/mcp.json` 用绝对 `--project` 指向本仓、不入库；
  新机器按 §三 模板自建（字段含义相同）。

## 三、怎么接上（MCP 没有自动发现）

MCP 客户端之间不共享注册表：VS Code、opencode、Claude Code 各读自己的配置文件，
**装了几个客户端就要各自登记一次**，不存在「装好服务器全家自动认领」。登记粒度是客户端而不是仓库——
配置里不写死仓库路径（`--project-from-cwd`）时，一份配置即可服务本机所有仓。

VS Code 模板（写入 `.vscode/mcp.json`，以仓根为 cwd）：

```json
{
  "servers": {
    "serena": {
      "type": "stdio",
      "command": "uvx",
      "args": ["--from", "serena-agent==2.1.0", "serena", "start-mcp-server",
               "--context", "ide-assistant", "--agent-interface", "tools",
               "--project-from-cwd", "--open-web-dashboard", "false"]
    }
  }
}
```

- `--project-from-cwd`：向上找 `.serena/project.yml` 或 `.git` 激活项目。客户端不以仓根为 cwd 时，
  改用 `--project <仓库根>`（本地配置写绝对路径即可，该文件不入库）。
- `--agent-interface tools`：暴露 22 个独立工具；缺省走 REPL，只给一个 `serena_repl` 工具。
- `--context ide-assistant`：屏蔽 Serena 自带的文件读写/搜索/跑命令工具，避免与客户端能力重复。
- `--open-web-dashboard false`：不自动弹面板；要看调用日志与统计就改 `true`，或手动打开
  `http://127.0.0.1:24282/dashboard/`。

其他客户端（未登记，命令供接手时使用）：

```powershell
# opencode：写入项目配置，加 --global 写入用户级
opencode mcp add serena -- uvx --from serena-agent==2.1.0 serena start-mcp-server --context ide-assistant --agent-interface tools --project-from-cwd --open-web-dashboard false

# Claude Code：Serena 自带 setup，或手写 .mcp.json 的 mcpServers
uvx --from serena-agent==2.1.0 serena setup claude-code
```

## 四、常用工作流

1. `get_symbols_overview` 先看单文件结构，再决定读哪些符号。
2. `find_symbol` 取签名与文档（`include_info` 附带类型与注释）。
3. 动契约或公共函数前，`find_referencing_symbols` / `find_implementations` 摸调用面与实现面。
4. 改动用 `replace_symbol_body` / `insert_after_symbol` / `insert_before_symbol` / `rename_symbol`；
   批量文本替换才用 `replace_content` / `replace_in_files`（后者先 dry-run）。
5. 改完用 `get_diagnostics_for_file` 取 LSP 诊断，省一次全量构建。
6. 跨会话结论（构建约定、踩坑）用 `write_memory` 落到 `.serena/` 记忆目录，下次会话 `read_memory` 取回。

## 五、成本与排障

- **冷启动**：首个符号查询要等语言服务器起来（gopls 约十几秒）；`serena project index` 可预建索引摊掉。
- **内存**：每个客户端各拉一套语言服务器进程；多客户端同时用可改单实例
  `--transport streamable-http --port 8000`，各客户端只写一行 URL。
- **激活不到项目**：工具报 `No language servers available` 即项目未激活，检查 cwd 或 `--project`。
- **升级**：改配置里的版本号即可，无其他迁移步骤。

## 六、交接边界

本仓只验证过 VS Code（符号总览、跨文件引用、诊断均实测可用）。其余 harness（opencode / Claude Code /
Codex 等）的登记与兼容性由接手的开发 agent 负责：命令模板见 §三，验证口径以能跑通
`get_symbols_overview` + `find_referencing_symbols` 为准。
