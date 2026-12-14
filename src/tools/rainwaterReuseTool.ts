import { energyToolFailure } from "./energy-tool-result.js";
import type { RainwaterResult } from "../energy/rainwater.js";
import type { Tool } from "./Tool.js";
import { parseEnergyWorkbenchRequest, type EnergyWorkbenchRequest, type EnergyWorkbenchResponse } from "./energyWorkbenchRequest.js";

export type RainwaterToolRequest = EnergyWorkbenchRequest;
export type RainwaterToolResponse = EnergyWorkbenchResponse<RainwaterResult>;

let availableInWorkbench = false;

export function enableRainwaterReuseTool(): void {
  availableInWorkbench = true;
}

export const rainwaterReuseTool: Tool = {
  name: "RainwaterReuse",
  description: "打开雨水回收回用参数卡、发起测算或读取已确认结果。用户自然表达要打开、重开或切换到雨水回用卡片（例如‘雨水回收工具’‘我想看看雨水收集要填哪些现场参数’），或要测算回用量、设备和投资时，使用 prepare 在当前对话打开一张新卡。已有卡片也可以重新打开。默认省略 taskId，使用当前对话关联的任务。仅在用户要求读取已确认的测算结果时使用 read_result。对于一般说明性问题直接回答。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["prepare", "read_result"], description: "打开、重开、切换参数卡用 prepare（默认）。只读取已确认测算结果时用 read_result。" },
      taskId: { type: "string", description: "已有合同能源任务编号。已关联任务的对话可省略。" },
    },
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isEnabled: () => availableInWorkbench,
  isReadOnly: () => false,
  async call(input, context) {
    if (!context.runRainwaterWorkbench) return { content: "请在交互式 CCAGENT 对话中打开雨水回用参数卡。", isError: true };
    const request = parseEnergyWorkbenchRequest(input);
    if (!request) {
      return { content: "请使用 prepare 打开参数卡，或使用 read_result 读取关联任务或指定任务的结果。", isError: true };
    }
    try {
      return { content: JSON.stringify(await context.runRainwaterWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "暂时无法打开雨水回用工作台，请重试。", error);
    }
  },
};
