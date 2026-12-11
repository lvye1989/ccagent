import type { Tool } from "./Tool.js";
import type { WaterSavingResult } from "../energy/water-saving.js";

export type WaterSavingToolRequest = { operation: "prepare" } | { operation: "read_result"; taskId?: string };
export type WaterSavingToolResponse =
  | { status: "awaiting_confirmation"; taskId: string; message: string }
  | { status: "completed"; taskId: string; result: WaterSavingResult }
  | { status: "cancelled" | "not_started"; taskId: string; message: string };

let availableInWorkbench = false;

export function enableWaterSavingRetrofitTool(): void {
  availableInWorkbench = true;
}

export const waterSavingRetrofitTool: Tool = {
  name: "WaterSavingRetrofit",
  description: "发起或读取节水改造投资比选。用户要求比较冲厕、检漏或水嘴改造以达到节水目标、求最低投资时，调用 prepare 打开节水改造参数卡，引导用户在合同能源工作台核对并确认参数。用户确认后，使用 read_result 读取实际工程量、节水量、投资或缺口。在合同能源任务对话中，工具使用当前任务。解释工具功能时直接回答。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["prepare", "read_result"], description: "默认为 prepare。读取工作台结果时选 read_result。" },
      taskId: { type: "string", description: "读取结果时使用工具返回的合同能源任务编号。已关联任务的对话可省略。" },
    },
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isEnabled: () => availableInWorkbench,
  isReadOnly: () => false,
  async call(input, context) {
    if (!context.runWaterSavingWorkbench) return { content: "请在交互式 CCAGENT 对话中打开节水改造参数卡。", isError: true };
    const operation = input.operation ?? "prepare";
    const taskId = input.taskId;
    let request: WaterSavingToolRequest;
    if (operation === "prepare" && taskId === undefined && Object.keys(input).every(key => key === "operation")) {
      request = { operation };
    } else if (operation === "read_result" && (taskId === undefined || taskId === "default" ||
      typeof taskId === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(taskId)) &&
      Object.keys(input).every(key => key === "operation" || key === "taskId")) {
      request = taskId === undefined ? { operation } : { operation, taskId };
    } else {
      return { content: "请使用 prepare 打开参数卡，或使用 read_result 读取关联任务或指定任务的结果。", isError: true };
    }
    try {
      return { content: JSON.stringify(await context.runWaterSavingWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return { content: error instanceof Error ? error.message : "暂时无法打开节水改造工作台，请重试。", isError: true };
    }
  },
};
