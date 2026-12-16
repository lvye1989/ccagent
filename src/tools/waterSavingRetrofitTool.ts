import { energyToolFailure } from "./energy-tool-result.js";
import type { Tool } from "./Tool.js";
import type { WaterSavingResult } from "../energy/water-saving.js";
import { parseEnergyWorkbenchRequest, type EnergyWorkbenchRequest, type EnergyWorkbenchResponse } from "./energyWorkbenchRequest.js";

export type WaterSavingToolRequest = EnergyWorkbenchRequest;
export type WaterSavingToolResponse = EnergyWorkbenchResponse<WaterSavingResult>;

let availableInWorkbench = false;

export function enableWaterSavingRetrofitTool(): void {
  availableInWorkbench = true;
}

export const waterSavingRetrofitTool: Tool = {
  name: "WaterSavingRetrofit",
  description: "打开节水改造投资比选参数卡、发起测算或读取已确认结果。用户自然表达要打开、重开或切换到节水卡片（例如‘换成节水改造比选’‘我想比较一下冲厕、检漏和水嘴改造’），或要测算节水量、工程量和投资时，使用 prepare 在当前对话打开一张新卡。已有卡片也可以重新打开。默认省略 taskId，使用当前对话关联的任务。仅在用户要求读取已确认的测算结果时使用 read_result。对于一般说明性问题直接回答。",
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
    if (!context.runWaterSavingWorkbench) return { content: "请在交互式 CCAGENT 对话中打开节水改造参数卡。", isError: true };
    const request = parseEnergyWorkbenchRequest(input);
    if (!request) {
      return { content: "请使用 prepare 打开参数卡，或使用 read_result 读取关联任务或指定任务的结果。", isError: true };
    }
    try {
      return { content: JSON.stringify(await context.runWaterSavingWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "暂时无法打开节水改造工作台，请重试。", error);
    }
  },
};
