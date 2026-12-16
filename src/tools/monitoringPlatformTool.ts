import { energyToolFailure } from "./energy-tool-result.js";
import type { MonitoringPlatformResult } from "../energy/monitoring-platform.js";
import type { Tool } from "./Tool.js";
import { parseEnergyWorkbenchRequest, type EnergyWorkbenchRequest, type EnergyWorkbenchResponse } from "./energyWorkbenchRequest.js";

export type MonitoringPlatformToolRequest = EnergyWorkbenchRequest;
export type MonitoringPlatformToolResponse = EnergyWorkbenchResponse<MonitoringPlatformResult>;

let availableInWorkbench = false;

export function enableMonitoringPlatformTool(): void {
  availableInWorkbench = true;
}

export const monitoringPlatformTool: Tool = {
  name: "MonitoringPlatform",
  description: "打开能源监测平台系统参数卡或读取已确认结果。用户要求测算能源监测平台的计量配备率、点位缺口或投资时，用 prepare 打开参数卡。计量应装数和已装数、实配设备和线路工程量、含税报价或核定总价由用户填写并确认。只在用户要求读取已确认结果时用 read_result。省略 taskId 使用当前对话关联的任务。一般公式或方法问题直接解释。",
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
    if (!context.runMonitoringPlatformWorkbench) {
      return { content: "请在交互式 CCAGENT 对话中打开能源监测平台系统参数卡。", isError: true };
    }
    const request = parseEnergyWorkbenchRequest(input);
    if (!request) {
      return { content: "请使用 prepare 打开参数卡，或使用 read_result 读取关联任务或指定任务的结果。", isError: true };
    }
    try {
      return { content: JSON.stringify(await context.runMonitoringPlatformWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "暂时无法打开能源监测平台系统参数卡，请重试。", error);
    }
  },
};
