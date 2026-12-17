import { energyToolFailure } from "./energy-tool-result.js";
import type { Tool } from "./Tool.js";
import type { OfficeReportCompositionRequest } from "../energy/office-report-composition.js";
import { officeReportVariantLimit, resolveOfficeReportVariants, type OfficeReportVariantRequest } from "../energy/office-report-variants.js";
import { ReportPreflightError } from "../energy/report-checklist.js";

export type EnergyReportComposeRequest = OfficeReportCompositionRequest;

let availableInWorkbench = false;

export function enableEnergyReportComposeTool(): void {
  availableInWorkbench = true;
}

const allowedInputs = {
  inspect: ["operation", "section", "offset"],
  anchors: ["operation", "reportId", "factIds"],
  set_fields: ["operation", "fields"],
  preflight: ["operation", "fields", "buildingType"],
  compose: ["operation", "fields", "buildingType", "variants", "mode", "formats", "studyFingerprint", "narrative"],
} as const;
const invalidRequest = "请使用 inspect 查看章节、set_fields 更新字段、preflight 检查交付条件、compose 出稿或 anchors 读取报告事实锚点。";

export const energyReportComposeTool: Tool = {
  name: "EnergyReportCompose",
  description: "合同能源报告编排工具。inspect 查看模板章节、字段、建筑类型和已编排的报告。set_fields 保存经确认的调研参数。preflight 返回交付前核验清单。compose 生成 Word 或汇报 PPT，可用 variants 按同一事实源并行输出托管版、效益分享版、简版、完整版、净现值或减碳导向版。按项目资料起草问题分析等叙事段落时启用 narrative。正式交付指定 mode=formal。核对已导出的报告数据时，使用 anchors 和返回的报告编号读取事实锚点。按关键词核对已归档的 Word 正文时，用 EnergyProjectContext 的 projects 集合查找正文出处。工作区内的 Word 可通过 WordToPdf 和 PdfToMarkdown 提取正文。已有公式在生成时联动计算，请勿将计算值写入待输入字段。用户要求签认调研数据时，使用 EnergySurveyReview 发起核验卡片。",
  inputSchema: {
    type: "object",
    properties: {
      operation: { type: "string", enum: Object.keys(allowedInputs) },
      section: { type: "string", description: "inspect 时可指定章节编号或标题。" },
      offset: { type: "integer", minimum: 0, description: "inspect 分页使用返回的 nextOffset。" },
      reportId: { type: "string", format: "uuid", description: "anchors 时指定历史报告编号，缺省时查看当前报告。" },
      factIds: { type: "array", minItems: 1, maxItems: 25, uniqueItems: true, items: { type: "string", pattern: "^[\\w.:-]{1,120}$" },
        description: "anchors 时指定要解释的事实字段编号。" },
      buildingType: { type: "string", maxLength: 80, description: "compose 或 preflight 时选择 inspect 返回的建筑类型 ID。" },
      mode: { type: "string", enum: ["draft", "formal"], description: "compose 的交付模式。formal 在交付检查通过后导出。" },
      studyFingerprint: { type: "string", pattern: "^[a-f0-9]{64}$", description: "compose 时使用已完成的同一审计比选结果，填写其指纹。" },
      narrative: { type: "boolean", description: "compose 时按核实的项目资料并行起草问题分析等叙事段落。" },
      formats: { type: "array", minItems: 1, maxItems: 2, uniqueItems: true, items: { type: "string", enum: ["docx", "pptx"] },
        description: "compose 的导出格式，省略时输出 Word。" },
      variants: { type: "array", minItems: 1, maxItems: officeReportVariantLimit, description: "compose 的并行版本。组合须唯一。",
        items: { type: "object", additionalProperties: false, required: ["contractType"], properties: {
          contractType: { type: "string", enum: ["entrusted", "shared"] },
          detail: { type: "string", enum: ["concise", "full"], default: "full" },
          focus: { type: "string", enum: ["balanced", "npv", "carbon"], default: "balanced" },
        } },
      },
      fields: { type: "array", maxItems: 60, description: "待输入字段的新值。账单统计期 statisticsPeriod 填完整年度数，也可填写 2023—2025年。缺少依据的字段可省略或填待核，此类值将跳过，已确认的值会保留。compose 可同时应用本次输入。",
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
    const { operation, section, offset, fields, reportId, factIds, buildingType, variants, mode, formats, studyFingerprint, narrative } = input;
    const allowed: readonly string[] | undefined = typeof operation === "string" && Object.hasOwn(allowedInputs, operation)
      ? allowedInputs[operation as keyof typeof allowedInputs] : undefined;
    if (!allowed || Object.keys(input).some(key => !allowed.includes(key)) ||
      section !== undefined && (typeof section !== "string" || !section.trim() || section.length > 80) ||
      offset !== undefined && (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000) ||
      reportId !== undefined && (typeof reportId !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(reportId)) ||
      factIds !== undefined && (!Array.isArray(factIds) || factIds.length < 1 || factIds.length > 25 ||
        factIds.some(id => typeof id !== "string" || !/^[\w.:-]{1,120}$/u.test(id)) || new Set(factIds).size !== factIds.length) ||
      buildingType !== undefined && (typeof buildingType !== "string" || !buildingType.trim() || buildingType.length > 80 || /[\u0000-\u001f]/u.test(buildingType)) ||
      mode !== undefined && mode !== "draft" && mode !== "formal" ||
      studyFingerprint !== undefined && (typeof studyFingerprint !== "string" || !/^[a-f\d]{64}$/u.test(studyFingerprint)) ||
      narrative !== undefined && typeof narrative !== "boolean" ||
      formats !== undefined && (!Array.isArray(formats) || formats.length < 1 || formats.length > 2 ||
        formats.some(format => format !== "docx" && format !== "pptx") || new Set(formats).size !== formats.length) ||
      operation === "set_fields" && (!Array.isArray(fields) || !fields.length) ||
      fields !== undefined && (!Array.isArray(fields) || fields.length > 60 || fields.some(field =>
        !field || typeof field !== "object" || Object.keys(field).some(key => key !== "id" && key !== "value") ||
        typeof field.id !== "string" || !/^[\w.-]{1,80}$/u.test(field.id) ||
        typeof field.value !== "string" || field.value.length > 3000 || field.value.includes("\0")))) {
      return { content: invalidRequest, isError: true };
    }
    try {
      const edits = fields as { id: string; value: string }[] | undefined;
      const pack = typeof buildingType === "string" ? buildingType.trim() : undefined;
      let request: EnergyReportComposeRequest;
      switch (operation) {
        case "inspect": request = { operation, section: typeof section === "string" ? section.trim() : undefined, offset }; break;
        case "anchors": request = { operation, reportId, factIds }; break;
        case "set_fields": request = { operation, fields: edits }; break;
        case "preflight": request = { operation, fields: edits, buildingType: pack }; break;
        case "compose":
          resolveOfficeReportVariants(variants);
          request = { operation, fields: edits, buildingType: pack, variants: variants as OfficeReportVariantRequest[] | undefined,
            mode, formats, studyFingerprint, narrative };
          break;
        default: return { content: invalidRequest, isError: true };
      }
      const result = await context.composeEnergyReport(request, context.abortSignal);
      return { content: JSON.stringify(result) };
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      if (error instanceof ReportPreflightError) {
        return { content: JSON.stringify({ code: error.code, error: error.message, ...error.validation }), isError: true };
      }
      return energyToolFailure(error instanceof Error ? error.message : "合同能源报告编排暂时不可用。", error);
    }
  },
};
