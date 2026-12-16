import { energyToolFailure } from "./energy-tool-result.js";
import type { CompletionRequest } from "../energy/office-survey-completion.js";
import type { Tool } from "./Tool.js";

let enabled = false;
export function enableEnergySurveyCompleteTool() { enabled = true; }

export const energySurveyCompleteTool: Tool = {
  name: "EnergySurveyComplete",
  description: "调研报告智能补全工具。用户要求从数据库、数据检索或能源审计报告补齐调研字段时调用。自动检索当前任务已启用资料、核验单位和年份、展示复核卡，只将用户选定的空白输入项写入调研报告并联动公式。手填值和自动计算值受保护。仅明确指定 source 为通用系数参数库或 CF- 开头的系数编号时，可逐项确认以参考值替代默认值。不传字段值。取消后不要重试。仅 updated 表示写入成功。",
  inputSchema: { type: "object", additionalProperties: false, properties: {
    source: { type: "string", description: "用户明确指定的完整资料名称、通用系数参数库、系数编号或文件编号，未指定则省略。" },
    fieldIds: { type: "array", items: { type: "string" }, description: "仅当用户限制范围时传调研字段编号，省略则检查全部空白项。" },
  } },
  decisionPolicy: "local",
  isEnabled: () => enabled,
  isReadOnly: () => false,
  isConcurrencySafe: () => false,
  async call(input, context) {
    if (!context.completeEnergySurvey) return { isError: true, content: "请打开合同能源管理的任务对话再补全调研报告。" };
    try {
      return { content: JSON.stringify(await context.completeEnergySurvey(input as CompletionRequest, context.abortSignal)) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return energyToolFailure(error instanceof Error ? error.message : "调研报告补全失败。", error);
    }
  },
};
