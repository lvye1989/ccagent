import { EnergyError, RetryableEnergyError } from "../energy/energy-error.js";
import type { ToolResult } from "./Tool.js";
import { ToolExecutionError } from "./tool-execution.js";

const failureCause = Symbol("energy tool failure");
type FailedResult = ToolResult & { [failureCause]?: unknown };

// Carry typed failures to the governed entry point without changing legacy output.
export function energyToolFailure(content: string, cause: unknown): ToolResult {
  const result: FailedResult = { content, isError: true };
  Object.defineProperty(result, failureCause, { value: cause });
  return result;
}

const inputProblems: Record<string, string> = {
  ENERGY_TOOL_TASK_REQUIRED: "项目选择已取消。本次没有打开参数卡。",
  ENERGY_DATABASE_TASK: "请在对应的合同能源任务中查看项目资料。",
  ENERGY_USE_PROPOSAL_EDITOR: "请打开编辑方案查看正式方案章节。",
  ENERGY_WORKFLOW_CONFLICT: "请先处理调研资料中的冲突，再确认基础数据。",
  ENERGY_RAINFALL_QUERY: "请核对降水数据编号和查询范围。",
  ENERGY_RAINFALL_NOT_FOUND: "请从目录选择已有降水数据。",
  ENERGY_PROJECT_RETIRED: "请在标准方案对应的合同能源任务中调用工具。",
};

export function throwEnergyToolFailure(result: ToolResult, unavailableMessage: string): never {
  const cause = (result as FailedResult)[failureCause];
  if (cause instanceof EnergyError) {
    if (["ENERGY_TOOL_OUTPUT", "ENERGY_TOOL_OUTPUT_INVALID"].includes(cause.code)) throw new ToolExecutionError("OUTPUT_INVALID", undefined, { cause });
    if (cause.code === "ENERGY_TOOL_TIMEOUT") throw new ToolExecutionError("TIMEOUT", undefined, { cause });
    if (cause instanceof RetryableEnergyError || cause.code === "ENERGY_TOOL_EXTERNAL_UNAVAILABLE") {
      throw new ToolExecutionError("EXTERNAL_UNAVAILABLE", undefined, { cause, retryable: cause instanceof RetryableEnergyError });
    }
    const message = Object.hasOwn(inputProblems, cause.code) ? inputProblems[cause.code] : undefined;
    if (message || cause.status < 500) {
      throw new ToolExecutionError("INVALID_INPUT", message ?? cause.message, { cause });
    }
    if (["ENERGY_ADMIN_UNAVAILABLE", "ENERGY_SOLVER_BUSY", "ENERGY_SOLVER_FAILED"].includes(cause.code)) {
      throw new ToolExecutionError("EXTERNAL_UNAVAILABLE", undefined, { cause, retryable: true });
    }
    if (cause.code === "ENERGY_SOLVER_TIMEOUT") throw new ToolExecutionError("TIMEOUT", undefined, { cause });
    throw new ToolExecutionError("INTERNAL", undefined, { cause });
  }
  if (cause instanceof RangeError) throw new ToolExecutionError("INVALID_INPUT", unavailableMessage, { cause });
  if (cause !== undefined) throw cause;
  throw new ToolExecutionError("INVALID_INPUT", unavailableMessage);
}
