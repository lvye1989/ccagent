import { energyToolFailure } from "./energy-tool-result.js";
import type { evaluateOfficeAgentWorkflow } from "../energy/office-agent-workflow.js";
import type { Tool } from "./Tool.js";

export type EnergySurveyReviewRequest = { operation: "inspect" | "request_review" };
export type EnergySurveyReviewWorkflow = ReturnType<typeof evaluateOfficeAgentWorkflow>["workflow"];

let availableInWorkbench = false;

export function enableEnergySurveyReviewTool(): void {
  availableInWorkbench = true;
}

export const energySurveyReviewTool: Tool = {
  name: "EnergySurveyReview",
  description: "核验当前合同能源任务的调研基础数据。查看签认状态、缺项或冲突时用 inspect。用户要求核验或签认时用 request_review，在当前对话发起核验卡片，由用户核对数据并提交。仅在工具返回签认成功时告知用户已签认。遇到缺项或冲突时说明对应的调研字段。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["inspect", "request_review"], default: "inspect" },
    },
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isEnabled: () => availableInWorkbench,
  isReadOnly: () => true,
  isConcurrencySafe: input => input?.operation !== "request_review",
  async call(input, context) {
    const { operation = "inspect" } = input;
    if (Object.keys(input).some(key => key !== "operation") || operation !== "inspect" && operation !== "request_review") {
      return { content: "请使用 inspect 查看核验状态，或使用 request_review 向用户发起签认。", isError: true };
    }
    if (!context.runEnergySurveyReview) {
      return { content: "请在合同能源管理模块的当前任务对话中核验调研数据。", isError: true };
    }
    try {
      const result = await context.runEnergySurveyReview({ operation }, context.abortSignal);
      return { content: JSON.stringify(result) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "调研数据暂时无法核验。", error);
    }
  },
};
