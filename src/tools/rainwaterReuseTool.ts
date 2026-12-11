import type { RainwaterResult } from "../energy/rainwater.js";
import type { Tool } from "./Tool.js";

export type RainwaterToolRequest = { operation: "prepare" } | { operation: "read_result"; taskId?: string };
export type RainwaterToolResponse =
  | { status: "awaiting_confirmation"; taskId: string; message: string }
  | { status: "completed"; taskId: string; result: RainwaterResult }
  | { status: "cancelled" | "not_started"; taskId: string; message: string };

let availableInWorkbench = false;

export function enableRainwaterReuseTool(): void {
  availableInWorkbench = true;
}

export const rainwaterReuseTool: Tool = {
  name: "RainwaterReuse",
  description: "发起或读取合同能源管理的雨水回收回用测算。用户要估算雨水回用量、集水面积、设备数量、投资或目标缺口时，调用 prepare 打开雨水回用参数卡。用户在卡片中复核并确认后，调用 read_result 读取计算结果。在合同能源任务对话中，工具使用当前任务。解答一般问题时可直接回复。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["prepare", "read_result"], description: "默认为 prepare。读取已确认结果时选 read_result。" },
      taskId: { type: "string", description: "读取结果时使用工具返回的合同能源任务编号。已关联任务的对话可省略。" },
    },
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isEnabled: () => availableInWorkbench,
  isReadOnly: () => false,
  async call(input, context) {
    if (!context.runRainwaterWorkbench) return { content: "请在交互式 CCAGENT 对话中打开雨水回用参数卡。", isError: true };
    const operation = input.operation ?? "prepare";
    const taskId = input.taskId;
    let request: RainwaterToolRequest;
    if (operation === "prepare" && Object.keys(input).every(key => key === "operation")) {
      request = { operation };
    } else if (operation === "read_result" && (taskId === undefined || taskId === "default" ||
      typeof taskId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(taskId)) &&
      Object.keys(input).every(key => key === "operation" || key === "taskId")) {
      request = taskId === undefined ? { operation } : { operation, taskId };
    } else {
      return { content: "请使用 prepare 打开参数卡，或使用 read_result 读取关联任务或指定任务的结果。", isError: true };
    }
    try {
      return { content: JSON.stringify(await context.runRainwaterWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return { content: error instanceof Error ? error.message : "暂时无法打开雨水回用工作台，请重试。", isError: true };
    }
  },
};
