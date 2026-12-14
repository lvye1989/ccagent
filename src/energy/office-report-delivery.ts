import { readFile } from "node:fs/promises";
import path from "node:path";
import { energyReportComposeTool } from "../tools/energyReportComposeTool.js";
import { withFileTransaction } from "../utils/fileTransaction.js";
import { exportEnergyProposal } from "./documents.js";
import { EnergyError } from "./energy-error.js";
import { exportEnergyFinance } from "./finance-export.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { OfficeLibrary } from "./office-library.js";
import type { OfficeProjectLibrary } from "./office-project-library.js";
import { evaluateAuditedProposal, requireConsistentProposal } from "./office-proposal-audit.js";
import { unavailableReportSources } from "./office-proposal-editor.js";
import { evaluateEnergy } from "./office-proposal-evaluation.js";
import { buildOfficeReportAnchorPack } from "./office-report-anchors.js";
import type { OfficeReportComposition, OfficeReportCompositionRequest } from "./office-report-composition.js";
import { effectiveOfficeReportBuilding, officeReportBuildingChecks, officeReportCalculationInputs, officeReportEdition,
  officeReportTemplateForBuilding } from "./office-report-variants.js";
import type { OfficeStudy } from "./office-study.js";
import type { OfficeSurveyImport } from "./office-survey-import.js";
import { checkRevision, retiredProjectMode, type Context } from "./office-workbench-input.js";
import { buildReportChecklist, enforceReportValidation, validateNamedReportTables, type ReportChecklistQuality, type ReportReviewCheck } from "./report-checklist.js";

type DeliveryServices = {
  file: string;
  webRoot: string;
  read: () => Promise<StoredEnergy>;
  imagePath: (id: string) => string;
  study: OfficeStudy;
  library: OfficeLibrary;
  survey: OfficeSurveyImport;
  projectLibrary: OfficeProjectLibrary;
  reportComposition: OfficeReportComposition;
  declaredBuildingType?: string;
};

export class OfficeReportDelivery {
  constructor(private readonly services: DeliveryServices) {}

  async composeReport(request: OfficeReportCompositionRequest, ctx: Pick<Context, "signal" | "assertCurrent" | "ask">) {
    const stored = await this.services.read();
    const study = request.operation === "compose" && request.studyFingerprint
      ? await this.reportStudy(request.studyFingerprint) : undefined;
    const assertCurrent = async () => {
      await ctx.assertCurrent();
      if (study && !await this.services.study.read(study.fingerprint)) throw new EnergyError("当前比选版本已失效。", 409);
    };
    const reportContext = { ...ctx, assertCurrent };
    const project = !study ? { stored, loadSurvey: async () => {
      if (!stored.state.sources.some(source => source.status === "processed")) return {};
      const excluded = unavailableReportSources(stored.state.sources, await this.services.library.list());
      return this.services.survey.loadSurvey(stored, excluded);
    } } : undefined;
    const result = await this.services.reportComposition.run(request, stored.state.values, reportContext, study, project);
    const archive = async <T extends { id: string; artifacts: { format: string }[] }>(report: T) => {
      if (!report.artifacts.some(artifact => artifact.format === "docx")) return { ...report, projectDocumentId: undefined };
      const completed = await this.services.reportComposition.export(report.id, ctx.signal);
      const archived = await this.services.projectLibrary.archiveGeneratedReport(this.services.library, completed, study?.input.projectName ?? stored.state.values.projectName, reportContext);
      return { ...report, projectDocumentId: archived.id };
    };
    if (result.status === "completed") return archive(result);
    if (result.status === "variants_completed") return { ...result, reports: await Promise.all(result.reports.map(archive)) };
    return result;
  }

  private async reportStudy(fingerprint: string) {
    if (!/^[0-9a-f]{64}$/u.test(fingerprint)) throw new EnergyError("请先选择审计比选版本。", 400);
    const study = await this.services.study.read(fingerprint);
    if (!study?.audit || study.status !== "draft") throw new EnergyError("请先完成当前任务的审计报告比选。", 409);
    return study;
  }

  async composeStudyReport(fingerprint: string, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const result = await this.composeReport({ operation: "compose", studyFingerprint: fingerprint }, ctx);
    if (result.status !== "completed") throw new EnergyError("报告编排未返回有效结果。", 502);
    return { ...result, fingerprint, tool: energyReportComposeTool.name };
  }

  exportComposedReport(id: string, signal: AbortSignal, format?: string) {
    return this.services.reportComposition.export(id, signal, format);
  }

  async publishReportTemplate(expectedRevision: unknown, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return withFileTransaction(this.services.file, async () => {
      const source = await this.services.read();
      checkRevision(expectedRevision, source.state.revision);
      if (!source.state.savedAt) throw new EnergyError("请先确认保存当前方案，再发布报告模板。", 409, "ENERGY_NOT_SAVED");
      return this.services.reportComposition.publish(source, ctx);
    });
  }

  async export(format: string, signal: AbortSignal, subject: "proposal" | "finance" = "proposal", projectMode = false, quality?: ReportChecklistQuality) {
    if (projectMode) retiredProjectMode();
    if (format !== "doc" && format !== "docx" && format !== "pdf") throw new EnergyError("请选择 Word 或 PDF 格式。");
    const stored = await this.services.read();
    const { state } = stored;
    if (!state.savedAt) throw new EnergyError("请先确认保存当前内容。", 409, "ENERGY_NOT_SAVED");
    if (subject === "finance") {
      const { finance } = evaluateEnergy(state.values, state.financeValues);
      if (quality) {
        const checks: ReportReviewCheck[] = finance.conflicts.map(conflict => ({ code: "TOTAL_MISMATCH", itemId: conflict.id, location: conflict.label,
          message: "财务输入与方案口径不一致。" }));
        for (const group of finance.groups) for (const field of group.fields) if (field.error) {
          checks.push({ code: "FIELD_TYPE", itemId: field.id, location: field.label, message: field.error });
        }
        for (const metric of finance.metrics) if (metric.value === null && ["totalInvestment", "projectNpv", "equityNpv"].includes(metric.id)) {
          checks.push({ code: "FIELD_REQUIRED", itemId: metric.id, location: metric.label, message: "缺少正式财务出件必备结果。" });
        }
        if (!state.values.projectName?.trim()) checks.push({ code: "FIELD_REQUIRED", itemId: "projectName", location: "项目名称", message: "必填字段「项目名称」未填写。" });
        const tables = finance.sections.map(section => ({ name: section.id, columns: ["指标", "单位", ...section.columns],
          rows: section.rows.map(row => [row.label, row.unit, ...row.values]) }));
        const core = ["investment", "full-investment", "equity"].map(name => ({ name }));
        enforceReportValidation(validateNamedReportTables(tables, core, checks), quality, "export");
      }
      return exportEnergyFinance(finance, { projectName: state.values.projectName, format, signal });
    }
    return this.proposalDocument(stored, format, signal, quality);
  }

  async archiveProposal(stored: StoredEnergy, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const file = await this.proposalDocument(stored, "docx", ctx.signal);
    const { projectLibrary } = this.services;
    await projectLibrary.archiveGeneratedReport(projectLibrary.proposalArchive, { ...file, name: file.filename }, stored.state.values.projectName, ctx);
  }

  private proposalDocument({ state, provenance, surveyFieldSelections: selections }: StoredEnergy, format: "doc" | "docx" | "pdf", signal: AbortSignal, quality?: ReportChecklistQuality) {
    // Archived evidence is published only through the reviewed chapter citations.
    // A disabled or deleted file must not reappear through draft provenance.
    const archived = state.sources.filter(source => source.archivedToLibrary);
    const printable = Object.fromEntries(Object.entries(provenance).map(([key, label]) => {
      const file = archived.find(item => label === item.name || label.startsWith(item.name + "（"));
      return [key, file ? "调研抽取 · 资料编号 " + file.id.slice(0, 12) : label];
    }));
    const building = effectiveOfficeReportBuilding(undefined, this.services.declaredBuildingType, state.values.facilityUse);
    const template = officeReportTemplateForBuilding(building);
    const inputs = officeReportCalculationInputs(state.values, building);
    const { calculations, finance, linkedValues, projectDefaults, audit } = evaluateAuditedProposal(inputs, state.financeValues, printable);
    const anchors = building && buildOfficeReportAnchorPack({ values: state.values, calculations, linkedValues, provenance, selections,
      conflicts: state.conflicts, sources: state.sources, defaultedFields: new Set(Object.keys(projectDefaults).filter(id => !inputs[id]?.trim())) });
    const edition = officeReportEdition({ ...state, values: { ...state.values, ...linkedValues } }, undefined, building, { anchors });
    if (quality !== "formal") requireConsistentProposal(audit);
    const templatePath = path.join(this.services.webRoot, "energy", "office-template.docx");
    const loadImage = (id: string) => readFile(this.services.imagePath(id));
    return exportEnergyProposal({ templatePath, template, audit,
      preflight: quality ? { quality, projectDefaults, inputValues: state.values,
        checklist: buildReportChecklist(officeReportTemplateForBuilding(building, true)), checks: officeReportBuildingChecks(state.values, building) } : undefined,
      state: edition, calculations, finance, loadImage, signal }, format);
  }
}
