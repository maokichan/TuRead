# 界面诊断工具

本目录提供连接已启动 `dev` 实例的 CDP 诊断入口 [`cdp-shot.mjs`](cdp-shot.mjs)，支持主窗口截图与 `--dom <expr>` DOM/状态查询。它提供证据采集能力，不自动产生业务验收结论。

测试流程、开发调试、数据隔离与结果解释统一见 [测试文档](../../../docs/testing.md)。自动化真机交互与几何回归由 [`shellRegression.mjs`](../testing/shellRegression.mjs) 承担。
