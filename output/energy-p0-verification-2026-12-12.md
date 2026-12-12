# 合同能源管理 Agent P0 验证报告

2026 年 12 月 12 日 · 排期基线 `power_rule@b6e4a11`

本机类型检查和能源套件已通过。经批准，三项修复已推送至独立验证分支 `codex/energy-p0-ci`，提交为 `70be4fb`。该提交的 Cloud 作业已通过类型检查、数据库迁移、数据库测试和构建，Windows 桌面作业也已通过。Core 作业在 QueryEngine 通过后，停在 Jev 请求取消测试。[验证分支 CI](https://github.com/lvye1989/ccagent/actions/runs/48852781832)

| 本机检查 | 结果 |
| --- | --- |
| `npm run build` | 通过 |
| `npm run typecheck` | 通过 |
| `npm run test:energy` | 222 项测试全部通过，Word 导出、界面和 HTTP 端到端检查通过 |
| `npm run test:queryengine` | 23 组命令快照及任务临时目录检查通过 |
| `npm --prefix cloud run typecheck` | 通过 |
| `cloud` 的 `node scripts/test-ci.mjs offline` | 46 项全部通过 |

基线的 Cloud CI 缺少根项目依赖，类型检查无法解析 `@anthropic-ai/sdk`，数据库迁移和构建未运行。Core CI 的 QueryEngine 快照仍记录 50 项工具，实际注册了 63 项。[基线 CI 记录](https://github.com/lvye1989/ccagent/actions/runs/48844825350)

独立验证分支包含 Cloud 根依赖安装、QueryEngine 快照更新，以及节水卡片在没有历史测算时省略 `previousResult` 的修复。本机能源套件另用了保留在隔离工作树的光伏测试断言调整，将估算结果核对到分，金额为 117,886.36 元。[验证分支提交](https://github.com/lvye1989/ccagent/commit/70be4fb013bdcdaca4713446fa63e3dd67eab308)

Jev 测试此前在模拟请求发出前就发出取消信号，却要求已有一次请求。隔离工作树中的测试会等待模拟请求开始，继续验证只发一次请求并以 `aborted` 结束。`npm run test:computer-use` 专项复测通过。[Core 作业日志](https://github.com/lvye1989/ccagent/actions/runs/48852781832/job/150222418271)

完整本机发布验证两次在官方服务关联的并发用例返回 503。隔离诊断捕获到 `ELOCKED`，锁等待约 3.17 秒。该夹具单独重跑 10 项全过，首轮远端作业也通过了该夹具。P0 整体验收仍待 Core CI 通过。

[差距清单与排期原文](https://docs.google.com/document/d/1uh4S6p9LYl2qdK6n7sdLqn0KTtn--h7O/edit)
