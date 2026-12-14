import { energyToolFailure } from "./energy-tool-result.js";
import type { LightingOptimizationResult } from "../energy/lighting-optimization.js";
import type { Tool } from "./Tool.js";
import { parseEnergyWorkbenchRequest, type EnergyWorkbenchRequest, type EnergyWorkbenchResponse } from "./energyWorkbenchRequest.js";

export type LightingOptimizationToolRequest = EnergyWorkbenchRequest;
export type LightingOptimizationToolResponse = EnergyWorkbenchResponse<LightingOptimizationResult>;

let availableInWorkbench = false;

export function enableLightingOptimizationTool(): void {
  availableInWorkbench = true;
}

export const lightingOptimizationTool: Tool = {
  name: "LightingOptimization",
  description: "打开照明系统优化工具的参数卡或读取已确认结果。用户要求打开、重开或切换到照明参数卡，或者要求测算照明改造功率、节电量、投资或比选组合时，用 prepare 在当前对话打开卡片。用户在卡片确认改造范围的基准电量或运行时间、灯具和报价后执行。各灯型优先用已填写的运行时间。填入年节电目标时比选满足目标的最低投资组合，留空时测算给定方案。只在用户要求读取已确认的结果时用 read_result。省略 taskId 使用当前对话关联的任务。对于一般公式或方法问题直接解释。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["prepare", "read_result"], description: "打开参数卡用 prepare（默认）。读取已确认结果用 read_result。" },
      taskId: { type: "string", description: "已有合同能源任务编号。已关联任务的对话可省略。" },
    },
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isEnabled: () => availableInWorkbench,
  isReadOnly: () => false,
  async call(input, context) {
    if (!context.runLightingOptimizationWorkbench) return { content: "请在交互式 CCAGENT 对话中打开照明系统优化工具。", isError: true };
    const request = parseEnergyWorkbenchRequest(input);
    if (!request) {
      return { content: "请使用 prepare 打开参数卡，或使用 read_result 读取关联任务或指定任务的结果。", isError: true };
    }
    try {
      return { content: JSON.stringify(await context.runLightingOptimizationWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "暂时无法打开照明系统优化工具，请重试。", error);
    }
  },
};
