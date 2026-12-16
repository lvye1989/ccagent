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

在具备[正式签名配置](signed-desktop-releases.md)的 Windows x64 发布机，从干净的 `power_rule` 检出运行 `npm run desktop:dist:energy`。命令核对 `origin/power_rule` 的实际提交，运行完整发布回归，再核对一次源码身份，随后在 `output/desktop/release` 生成签名安装包与清单。

客户机验收覆盖首次启动、登录、打开任务、参数确认、正式 Word/XLSX 下载及重装后记录恢复。交付时以已核对的安装包 SHA-256 和签名发布者为准。
