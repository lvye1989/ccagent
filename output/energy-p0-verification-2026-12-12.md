# 合同能源管理 Agent P0 验证报告

2026 年 12 月 12 日 · 排期基线 `power_rule@b6e4a11`

**P0 远端验证通过。** `power_rule@7d4736e` 的 Core 发布验证、Cloud 和 Windows 桌面三个作业均已通过。[整体验证](https://github.com/lvye1989/ccagent/actions/runs/48962778406) · [Core 作业](https://github.com/lvye1989/ccagent/actions/runs/48962778406/job/150595582959)

旧版 `5130b46` 的 Core 失败出现在 `test:queryengine`。`/context` 的工具定义快照预期 45,856 tokens，实际为 46,838。后续提交 `7d4736e` 按当时的工具定义更新了快照，同一发布验证通过。[旧版失败日志](https://github.com/lvye1989/ccagent/actions/runs/48949888499/job/150554335447#step:5:1) · [修复提交](https://github.com/lvye1989/ccagent/commit/7d4736e9d577de993def50ea0d54f702e5a229ec)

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

Jev 测试此前在模拟请求发出前就发出取消信号，却要求已有一次请求。提交 `148cb59` 让测试等待模拟请求开始，继续验证只发一次请求并以 `aborted` 结束。`npm run test:computer-use` 专项复测通过。[早期 Core 作业日志](https://github.com/lvye1989/ccagent/actions/runs/48852781832/job/150222418271) · [取消测试修复](https://github.com/lvye1989/ccagent/commit/148cb59867861e33a8c5a79724fe1e66b4b641a2)

完整本机发布验证两次在官方服务关联的并发用例返回 503。隔离诊断捕获到 `ELOCKED`，锁等待约 3.17 秒。该夹具单独重跑 10 项全过，首轮远端作业也通过了该夹具。

[差距清单与排期原文](https://docs.google.com/document/d/1uh4S6p9LYl2qdK6n7sdLqn0KTtn--h7O/edit)
