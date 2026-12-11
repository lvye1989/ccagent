import type { SolarPvResult } from "../energy/solar-pv.js";
import type { Tool } from "./Tool.js";
import { parseEnergyWorkbenchRequest, type EnergyWorkbenchRequest, type EnergyWorkbenchResponse } from "./energyWorkbenchRequest.js";

export type DistributedPhotovoltaicToolRequest = EnergyWorkbenchRequest;
export type DistributedPhotovoltaicToolResponse = EnergyWorkbenchResponse<SolarPvResult>;

let availableInWorkbench = false;

export function enableDistributedPhotovoltaicTool(): void {
  availableInWorkbench = true;
}

export const distributedPhotovoltaicTool: Tool = {
  name: "DistributedPhotovoltaic",
  description: "打开分布式光伏测算参数卡，或读取已确认的项目测算。用户要求测算屋顶、地面或建筑墙面光伏的装机、投资、发电或自用电量，或要求打开、重开、切换到光伏参数卡时，使用 prepare。卡片复用方案第3.2节公式，支持单种或组合铺设，也可按年均用电量初估单一方式的装机。项目数据和报价由用户在卡片中核对并确认。用户仅查询已确认结果时使用 read_result。省略 taskId 使用当前对话关联的任务。一般公式说明可直接回答。",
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
    if (!context.runDistributedPhotovoltaicWorkbench) {
      return { content: "请在交互式 CCAGENT 对话中打开分布式光伏测算参数卡。", isError: true };
    }
    const request = parseEnergyWorkbenchRequest(input);
    if (!request) {
      return { content: "请使用 prepare 打开参数卡，或使用 read_result 读取关联任务或指定任务的结果。", isError: true };
    }
    try {
      return { content: JSON.stringify(await context.runDistributedPhotovoltaicWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return { content: error instanceof Error ? error.message : "暂时无法执行分布式光伏测算，请重试。", isError: true };
    }
  },
};
