import { parseArgs } from "node:util";
import { getPlatformHome } from "../platform/account.js";
import { getCCAgentHome } from "../utils/paths.js";
import { createOfficeWorkspaceBackup, restoreOfficeWorkspaceBackup, verifyOfficeWorkspaceBackup } from "./office-workspace-backup.js";

const help = `合同能源工作区备份

  ccagent energy-backup create --workspace PATH --account-id ID --backup NEW_DIR
    [--platform-home PATH] [--audit-home PATH]
  ccagent energy-backup verify --backup DIR [--manifest-sha256 HASH]
  ccagent energy-backup restore --workspace ORIGINAL_PATH --account-id ID --backup DIR --destination NEW_DIR
    [--manifest-sha256 HASH]

请先退出 CCAGENT，再创建一致的备份。恢复产物位于 NEW_DIR/snapshot，
其中 home 用作新的本机数据目录，inputs 可用于核对和恢复原工作区资料。
`;

export async function runOfficeWorkspaceBackupCommand(args: string[], io = { out: process.stdout, error: process.stderr }) {
  const [command, ...flags] = args;
  if (!command || command === "--help" || command === "-h" || flags.includes("--help")) {
    io.out.write(help);
    return 0;
  }
  try {
    const { values } = parseArgs({ args: flags, options: {
      workspace: { type: "string" }, "account-id": { type: "string" }, backup: { type: "string" }, destination: { type: "string" },
      "platform-home": { type: "string" }, "audit-home": { type: "string" }, "manifest-sha256": { type: "string" },
    } });
    const required = (name: keyof typeof values) => {
      const option = values[name];
      if (!option?.trim()) throw new Error(`请填写 --${name}。`);
      return option;
    };
    const allowed = command === "create" ? ["workspace", "account-id", "backup", "platform-home", "audit-home"]
      : command === "verify" ? ["backup", "manifest-sha256"]
        : command === "restore" ? ["workspace", "account-id", "backup", "destination", "manifest-sha256"] : [];
    if (!allowed.length || Object.keys(values).some(key => !allowed.includes(key))) throw new Error("请使用 create、verify 或 restore 对应的参数。");
    const backup = required("backup");
    const expectedDigest = values["manifest-sha256"]?.trim().toLowerCase();
    const result = command === "verify" ? await verifyOfficeWorkspaceBackup(backup, expectedDigest)
      : command === "create" ? await createOfficeWorkspaceBackup({ backup, workspace: required("workspace"), accountId: required("account-id"),
        platformHome: values["platform-home"] ?? getPlatformHome(), auditHome: values["audit-home"] ?? getCCAgentHome() })
        : await restoreOfficeWorkspaceBackup({ backup, expectedDigest, workspace: required("workspace"),
          accountId: required("account-id"), destination: required("destination") });
    io.out.write(JSON.stringify(result, null, 2) + "\n");
    return 0;
  } catch (error) {
    io.error.write((error instanceof Error ? error.message : "合同能源备份操作失败。") + "\n");
    return 1;
  }
}
