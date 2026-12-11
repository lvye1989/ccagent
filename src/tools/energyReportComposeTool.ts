import type { Tool } from "./Tool.js";
import type { OfficeReportCompositionRequest } from "../energy/office-report-composition.js";

export type EnergyReportComposeRequest = OfficeReportCompositionRequest;

let availableInWorkbench = false;

export function enableEnergyReportComposeTool(): void {
  availableInWorkbench = true;
}

export const energyReportComposeTool: Tool = {
  name: "EnergyReportCompose",
  description: "合同能源报告编排工具。用户希望按调研资料生成或更新合同能源报告时调用。inspect 读取最新报告模板的章节、待输入字段和当前值，可用 section 和 offset 缩小范围。按资料核对字段 ID 和单位，使用 set_fields 保存经确认的填写内容，再用 compose 生成可下载的 Word。已有公式在生成时联动计算，请勿将计算值写入待输入字段。需要用户在不同方案或数据口径间选择时，可调用 AskUserQuestion 在当前对话提供选项。资料缺失时向用户询问或保留待输入。用户要求签认调研数据时，使用 EnergySurveyReview 发起核验卡片。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["inspect", "set_fields", "compose"] },
      section: { type: "string", description: "inspect 时可指定章节编号或标题。" },
      offset: { type: "integer", minimum: 0, description: "inspect 分页使用返回的 nextOffset。" },
      fields: { type: "array", maxItems: 60, description: "待输入字段的新值。compose 可同时应用本次输入。",
        items: { type: "object", required: ["id", "value"], properties: { id: { type: "string" }, value: { type: "string" } },
          additionalProperties: false } },
    },
    required: ["operation"],
    additionalProperties: false,
  },
  decisionPolicy: "local",
  isEnabled: () => availableInWorkbench,
  isReadOnly: () => false,
  async call(input, context) {
    if (!context.composeEnergyReport) return { content: "请在合同能源管理模块的任务对话中调用合同能源报告编排工具。", isError: true };
    const { operation, section, offset, fields } = input;
    const allowed = operation === "inspect" ? ["operation", "section", "offset"]
      : operation === "compose" || operation === "set_fields" ? ["operation", "fields"] : [];
    if (!allowed.length || Object.keys(input).some(key => !allowed.includes(key)) ||
      section !== undefined && (typeof section !== "string" || !section.trim() || section.length > 80) ||
      offset !== undefined && (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000) ||
      operation === "set_fields" && (!Array.isArray(fields) || !fields.length) ||
      fields !== undefined && (!Array.isArray(fields) || fields.length > 60 || fields.some(field =>
        !field || typeof field !== "object" || Object.keys(field).some(key => key !== "id" && key !== "value") ||
        typeof field.id !== "string" || !/^[\w.-]{1,80}$/u.test(field.id) ||
        typeof field.value !== "string" || field.value.length > 3000 || field.value.includes("\0")))) {
      return { content: "请使用 inspect 查看章节和待输入字段、set_fields 更新字段，或 compose 生成 Word。", isError: true };
    }
    try {
      const request: EnergyReportComposeRequest = operation === "inspect" ? { operation,
        ...(typeof section === "string" && { section: section.trim() }),
        ...(typeof offset === "number" && { offset }),
      } : { operation: operation === "set_fields" ? operation : "compose", fields: fields as { id: string; value: string }[] | undefined };
      const result = await context.composeEnergyReport(request, context.abortSignal);
      return { content: JSON.stringify(result) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      return { content: error instanceof Error ? error.message : "合同能源报告编排暂时不可用。", isError: true };
    }
  },
};
