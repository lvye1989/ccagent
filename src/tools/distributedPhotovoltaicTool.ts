import { pvInvestmentByArea, type PvAreaInvestment } from "../energy/office-pv.js";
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
  description: "打开分布式光伏测算参数卡，或读取已确认的项目测算。用户要求测算屋顶、地面或建筑墙面光伏的装机、投资、发电或自用电量，或要求打开、重开、切换到光伏参数卡时，使用 prepare。卡片复用方案第3.2节公式，支持单种或组合铺设，也可按年均用电量初估单一方式的装机。项目数据和报价由用户在卡片中核对并确认。用户仅查询已确认结果时使用 read_result。用户只给出面积、要求按面积估算装机容量和投资额时，使用 estimate_by_area 并填写 areaM2（可附 mountType、usableRatio、unitCostYuanPerW），直接返回估算结果，不打开参数卡。省略 taskId 使用当前对话关联的任务。一般公式说明可直接回答。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["prepare", "read_result", "estimate_by_area"], description: "打开参数卡用 prepare（默认）。读取已确认结果用 read_result。按面积估算装机与投资用 estimate_by_area。" },
      areaM2: { type: "number", description: "estimate_by_area 必填：可利用总面积（㎡），屋顶、地面或墙面面积。" },
      mountType: { type: "string", enum: ["屋顶", "地面", "建筑墙面"], description: "estimate_by_area 铺设方式，缺省屋顶。" },
      usableRatio: { type: "number", description: "estimate_by_area 可铺装面积占比（0–1），缺省屋顶 0.65、地面 0.5、墙面 0.85。" },
      unitCostYuanPerW: { type: "number", description: "estimate_by_area 综合单价（元/W），缺省屋顶 1.9、地面 2.7；建筑墙面必须填写。" },
      taskId: { type: "string", description: "已有合同能源任务编号。已关联任务的对话可省略。" },
    },
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isEnabled: () => availableInWorkbench,
  isReadOnly: () => false,
  async call(input, context) {
    if (input.operation === "estimate_by_area") {
      const estimate = estimatePvByArea(input);
      return estimate
        ? { content: JSON.stringify(estimate) }
        : { content: "请填写有效的面积（areaM2，㎡）；建筑墙面还需填写综合单价 unitCostYuanPerW（元/W）。", isError: true };
    }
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

function estimatePvByArea(input: Record<string, unknown>): PvAreaInvestment | undefined {
  const allowed = new Set(["operation", "areaM2", "mountType", "usableRatio", "unitCostYuanPerW"]);
  if (Object.keys(input).some(key => !allowed.has(key))) return;
  const { areaM2, mountType, usableRatio, unitCostYuanPerW } = input;
  if (typeof areaM2 !== "number" || !Number.isFinite(areaM2) || areaM2 <= 0) return;
  if (mountType !== undefined && mountType !== "屋顶" && mountType !== "地面" && mountType !== "建筑墙面") return;
  if (usableRatio !== undefined && (typeof usableRatio !== "number" || !(usableRatio > 0 && usableRatio <= 1))) return;
  if (unitCostYuanPerW !== undefined && (typeof unitCostYuanPerW !== "number" || !(unitCostYuanPerW > 0))) return;
  const estimate = pvInvestmentByArea({ areaM2, mountType, usableRatio, unitCostYuanPerW });
  return Number.isFinite(estimate.investmentYuan) ? estimate : undefined;
}
