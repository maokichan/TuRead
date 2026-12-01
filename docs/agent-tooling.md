# Serena 接入简记

通用使用要求归会话入口。本页暂存接入参数与尚未定案的 HTTP 方案。

## 当前接入

Codex 使用用户级 stdio MCP，固定 `serena-agent==2.1.0`，采用 `codex` 上下文与独立工具接口：

```powershell
uvx --offline --from serena-agent==2.1.0 serena start-mcp-server --context codex --agent-interface tools --project-from-cwd --open-web-dashboard false --enable-gui-log-window false
```

- 用户配置中的可执行路径与 `UV_CACHE_DIR` 取本机实际值；离线启动需已有对应版本缓存。
- 项目语言与工作区由 [Serena 配置](../.serena/project.yml) 声明；[客户端编辑器入口](../client/tsconfig.json) 引用已有四套检查配置，保证跨文件索引覆盖。
- VS Code 与 Codex 已验证符号及真实跨文件引用；其他客户端尚未验收。升级后须重新验证。

## HTTP 待定事项

- `start-mcp-server --transport streamable-http` 仍是 MCP，客户端连接 `/mcp`；同实例共享激活项目状态。
- `start-project-server` 提供独立 HTTP 项目查询，按请求加载已注册项目，使用 Bearer 鉴权；不依赖 MCP 握手。
- `query_project` 仅执行已激活的只读工具；本机全局接口为 REPL，已通过 `call_facade_method` 验证 TypeScript／Go 符号与真实跨文件引用。该接口返回 Python 序列化结果，配套客户端负责解码。
- 查询能力已验证，是否替换现有接入、服务如何常驻及客户端使用范围仍待决定；当前 MCP 配置保持不变。

接口依据见固定版本的 [Project Server 实现](https://github.com/oraios/serena/blob/v2.1.0/src/serena/project_server.py)。
