# 合同能源客户交付

## 交付范围

| 决策 | 已确认路线 |
| --- | --- |
| 发布版本 | 直接从 `origin/power_rule` 上通过发布验证的提交生成 |
| 项目资料 | 客户侧持久化磁盘，按账户、工作区及任务隔离并备份 |
| 使用渠道 | 签名 Windows 安装包，客户在本机访问 |

当前合同能源工作进程绑定 `127.0.0.1` 并检查请求的 Host。现有云端服务提供账户接口。客户访问验收需覆盖实际工作进程和选定的访问通道。

## 磁盘备份和恢复

退出 CCAGENT 后，对原账户和选定工作区创建一致性备份。备份按任务包含调研、签认、测算、资料、报告及实施核验，并包含该工作区的共享报告模板、审计数据和项目资料目录。

```powershell
ccagent energy-backup create --workspace 'D:\项目' --account-id '<账户 ID>' --backup 'E:\新备份目录'
ccagent energy-backup verify --backup 'E:\新备份目录' --manifest-sha256 '<创建时返回的 SHA-256>'
ccagent energy-backup restore --workspace 'D:\项目' --account-id '<账户 ID>' --backup 'E:\新备份目录' --destination 'D:\新恢复目录' --manifest-sha256 '<创建时返回的 SHA-256>'
```

仅装有桌面端时，可用安装目录下 `resources\backend\runtime\node.exe` 执行 `resources\backend\dist\ccagent.js energy-backup`。创建时可用 `--platform-home` 和 `--audit-home` 指定自定义数据目录。把创建时返回的清单摘要随备份记录保存。

恢复生成隔离目录。将回执的 `home` 同时设为临时启动进程的 `CCAGENT_HOME` 和 `CCAGENT_PLATFORM_HOME`，核对 `projectInputs` 中的原始资料，再以原工作区绝对路径和原账户启动。

在隔离客户机上恢复一份已完成的项目，核对签认基线指纹、比选结果指纹、报告下载和 M&V 记录。升级时用同一项目验证安装前后的数据一致性。

## 安装交付

使用 GitHub Actions 时，由发布负责人将 `energy-windows-v<package.json 版本>` 标签推到当前 `origin/power_rule` 提交。该标签触发 Windows x64 发布作业。流水线先核对标签、版本和分支提交，再用该提交跑完整发布回归。进入签名环境后，作业在签名前再次核对分支和标签。签名安装包与清单会上传为 `signed-windows-release`。

首次使用前，为 `energy-windows-v*` 设置标签规则，将创建权限限于发布负责人，并限制移动或删除已经使用的标签。为 `windows-release` 环境配置正式签名、限制允许的发布标签，并在仓库方案支持时设置审批人。签名配置和权限要求见 [Windows 发布说明](signed-desktop-releases.md)。

也可以在具备正式签名配置的 Windows x64 发布机，从干净的 `power_rule` 检出运行 `npm run desktop:dist:energy`。命令在完整发布回归前后分别核对 `origin/power_rule`，随后在 `output/desktop/release` 生成签名安装包与清单。

客户机验收覆盖首次启动、登录、打开任务、参数确认、正式 Word/XLSX 下载及重装后记录恢复。交付时以已核对的安装包 SHA-256 和签名发布者为准。

## 客户结果回流与复核验收

管理员先在对应项目任务进入「编辑方案」，再从「组合与方案审定」选择「导入历史客户答复」。上传最多 100 条记录组成的 JSON 数组，先校验再导入。每条提供原比选 `id`、工程师签认后的 `fingerprint`、当时呈交的 `candidateId`、客户是否接受 `accepted`、带时区的实际答复时间 `observedAt` 和可追溯的客户证据编号 `sourceRef`。客户明确选了另一方案时可补 `selectedCandidateId`。从同一任务的签认比选档案核对版本和候选编号。原始决策概率由应用从归档方案读取。历史记录缺少明确客户答复时，保留待核状态。

在同一页面打开「校准验收」，按技术筛选或财务复算查看各后端与模型的独立项目数、训练和留出样本数、Brier 分数及可靠性曲线。留出项目达到门槛且验证通过后，系统才按校准结果判断是否自动推荐。通过「历史诊断案例」检索以原始证据签认的问题及同一版审定方案的结算实测。节约量采用整套审定方案口径。

在「项目数据包与基线核定」打开「调研冲突复核统计」，查看本账户和工作区的当前待复核量和首次进入人工复核的记录。降幅以保留且记录了首次处理方式的同一批冲突为分母，复用没有自动裁决时均需入队的基线。起初已入队的冲突即使后来自动结案，仍计入人工入队。保留口径和样本期一致的项目记录，再用真实样本验收 50% 目标。
