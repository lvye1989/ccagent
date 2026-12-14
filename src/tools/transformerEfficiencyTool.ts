import { energyToolFailure } from "./energy-tool-result.js";
import { EnergyError } from "../energy/energy-error.js";
import { officeFields } from "../energy/office-fields.js";
import { runOfficeToolCalculation, validateOfficeToolNumbers } from "../energy/office-tool-runtime.js";
import { calculateTransformerEfficiency, reviewTransformerEfficiencyInputs, transformerEfficiencyInputFields,
  type TransformerEfficiencyResult } from "../energy/transformer-efficiency.js";
import type { Tool } from "./Tool.js";
import { parseEnergyWorkbenchRequest, type EnergyWorkbenchRequest, type EnergyWorkbenchResponse } from "./energyWorkbenchRequest.js";

export type TransformerEfficiencyToolRequest = EnergyWorkbenchRequest;
export type TransformerEfficiencyToolResponse = EnergyWorkbenchResponse<TransformerEfficiencyResult>;

const inputProperties = Object.fromEntries(transformerEfficiencyInputFields.map(id => {
  const field = officeFields.get(id)!;
  const description = `${field.label}${field.unit ? `（${field.unit}）` : ""}`;
  if (id === "transformerInBaseline") return [id, { type: "string", enum: ["是", "否", "待核"], description }];
  if (id === "transformerOldModel" || id === "transformerNewModel") return [id, { type: "string", description }];
  return [id, { anyOf: [{ type: "number" }, { type: "string" }], description }];
}));

export const transformerEfficiencyTool: Tool = {
  name: "TransformerEfficiency",
  description: "使用合同能源管理第3.6节公式测算变压器能效提升。在合同能源任务对话中用 prepare 打开或重开已填项目数据的参数卡，由用户复核并确认测算。独立试算可用 calculate，将用户明确提供的值放在 inputs，允许缺项并返回待核。分别返回能源审计口径、参考负载复算及按核定负载和购电计量边界纳入汇总的损耗、节电、标煤和碳排放结果。各口径应分别报告。变压器投资只取核定总额。读取用户已确认的历史测算用 read_result。prepare 和 read_result 可省略 taskId 以使用关联任务。一般公式说明可直接回答。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["prepare", "calculate", "read_result"], description: "打开参数卡用 prepare（默认），直接试算用 calculate，读取已确认的测算用 read_result。" },
      taskId: { type: "string", description: "已有合同能源任务编号，仅用于打开参数卡或读取结果。" },
      inputs: { type: "object", properties: inputProperties, additionalProperties: false,
        description: "直接试算的已核定或明确提供的输入。省略缺项，勿将审计负载率作为实测负载率。" },
    },
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isReadOnly: () => false,
  isEnabled: () => true,
  async call(input, context) {
    context.abortSignal?.throwIfAborted();
    if (input.operation === "calculate") {
      if (context.hasEnergyTask?.()) {
        return { content: "请用 prepare 打开当前项目的变压器参数卡，用户核对并确认后执行测算。", isError: true };
      }
      const values = input.inputs;
      if (Object.keys(input).some(key => key !== "operation" && key !== "inputs") ||
          !values || typeof values !== "object" || Array.isArray(values)) {
        return { content: "直接试算请在 inputs 中提供变压器测算参数。", isError: true };
      }
      try {
        const reported = Object.fromEntries(Object.entries(values).map(([key, value]) =>
          [key, typeof value === "number" && key !== "transformerOldModel" && key !== "transformerNewModel" ? String(value) : value]));
        const parameters = reviewTransformerEfficiencyInputs(reported);
        const result = await runOfficeToolCalculation(() => {
          const output = calculateTransformerEfficiency(parameters);
          validateOfficeToolNumbers(output);
          return output;
        }, { signal: context.abortSignal, metricTool: "transformer-efficiency" });
        return { content: JSON.stringify(result) };
      } catch (error) {
        context.abortSignal?.throwIfAborted();
        if (error instanceof EnergyError && error.code.startsWith("ENERGY_TOOL_")) {
          return energyToolFailure(`${error.message}（${error.code}）`, error);
        }
        return energyToolFailure(error instanceof Error ? error.message : "请核对变压器测算参数。", error);
      }
    }
    const request = parseEnergyWorkbenchRequest(input);
    if (!request) return { content: "请使用 prepare 打开参数卡、calculate 直接试算，或 read_result 读取已确认的测算。", isError: true };
    if (!context.runTransformerEfficiencyWorkbench) return { content: "请在交互式 CCAGENT 对话中打开或读取变压器测算参数卡。", isError: true };
    try {
      return { content: JSON.stringify(await context.runTransformerEfficiencyWorkbench(request, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "暂时无法执行变压器能效提升测算，请重试。", error);
    }
  },
};
