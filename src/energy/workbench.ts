import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { getPlatformHome } from "../platform/account.js";
import { energyHeadingText, energyOutlineEntries } from "../../web/energy-outline.js";
import { OfficeProductDatabase } from "./office-product-database.js";
import { calculateOfficeFields, officeTemplate } from "./template.js";
import { heatingCostItems, monitorCostItems, usesBudgetInvestmentEstimate } from "./office-formulas.js";
import { exportEnergyProposal, rasterizeEnergyPdf } from "./documents.js";
import { extractEnergySource, extractEnergySourceContent, type EnergySourceContent } from "./sourceDocuments.js";
import { locateAuditReportSections, readAuditPdfMarkdown, type AuditReportSection } from "./audit-report-input.js";
import { calculateEnergyFinance, energyFinanceInputIds, getFinanceProposalInputs } from "./finance.js";
import { parseFinanceNumber } from "./finance-math.js";
import { exportEnergyFinance, financeReviewFields } from "./finance-export.js";
import { isLightingOptimizationToolRequest, isMonitoringPlatformToolRequest, isRainwaterToolRequest, isSolarPvToolRequest, isTransformerEfficiencyToolRequest, isWaterSavingToolRequest, officeChatMode, officeChatScope,
  LIGHTING_OPTIMIZATION_TOOL_REQUEST, MONITORING_PLATFORM_TOOL_REQUEST, RAINWATER_TOOL_REQUEST, SOLAR_PV_TOOL_REQUEST, TRANSFORMER_EFFICIENCY_TOOL_REQUEST, WATER_SAVING_TOOL_REQUEST } from "./office-chat-intent.js";
import { officeChatParagraphText, validateOfficeChatEdit } from "./office-chat-edits.js";
import { generateOfficeReport } from "./office-report.js";
import { OfficeReportComposition, type OfficeReportCompositionRequest } from "./office-report-composition.js";
import { EnergyError } from "./energy-error.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import { officePvPlacements, pvMountType } from "./office-pv.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { evaluateOfficeAgentWorkflow } from "./office-agent-workflow.js";
import { approveOfficeDatabaseBaseline, buildOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { OfficeProjectExecution } from "./office-project-execution.js";
import { annualBillUsageAliases, defaultLightingInstallationUnitCost, lightingRows, noMeteringPoint } from "./office-fields.js";
import { isOfficeSurveySearchRequest, searchOfficeSurvey } from "./office-survey-search.js";
import { OfficeLibrary, officeLibraryId, type OfficeLibraryHit } from "./office-library.js";
import { extractOfficeLibraryDocument } from "./office-library-extract.js";
import { OfficeSurveyStaging, type StagedOfficeSurvey } from "./office-survey-staging.js";
import { currentOfficeFieldId, migrateOfficeDraft, officeEditHash, OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "./office-draft-migration.js";
import { getEnergyOutlineAnchorIds, validateEnergyOutline } from "./outline.js";
import { energyNumbers, extractLabeledFacts, extractModelSurvey, extractOfficeSurveyFacts, graphicExhibit, normalizeEnergyValue, proposalAgentResult, readEnergyImage, stripSurveyInstructions, surveyNotesFromText, tableFromSelection, transcribeEnergyAudio, type EnergyAsk, type EnergyFact } from "./agent.js";
import { calculateRainwater, defaultRainwaterInputs, reviewRainwaterInputs, type RainwaterInputs } from "./rainwater.js";
import { rainwaterSurveyFirstFlushDefault } from "./rainwater-survey-defaults.js";
import { MissingRainfallCoverageError, RainfallDatabase } from "./rainfall-database.js";
import { downloadHistoricalRainfall } from "./rainfall-download.js";
import { projectRainfallLocality } from "./rainfall-locality.js";
import { rainfallCityKey } from "./rainwater-data.js";
import { calculateWaterSaving, defaultWaterSavingInputs, previewWaterSaving, reviewWaterSavingInputs, type WaterSavingDraftInputs } from "./water-saving.js";
import { calculateLightingOptimization, previewLightingOptimization, reviewLightingOptimizationInputs, type LightingOptimizationInputs, type LightingOptimizationResult } from "./lighting-optimization.js";
import { calculateMonitoringPlatform, monitoringMeterRows, reviewMonitoringPlatformInputs, type MonitoringPlatformInputs, type MonitoringPlatformResult } from "./monitoring-platform.js";
import { calculateSolarPv, reviewSolarPvInputs, solarPvInputFields, type SolarPvInputs, type SolarPvResult } from "./solar-pv.js";
import { calculateTransformerEfficiency, reviewTransformerEfficiencyInputs, transformerEfficiencyInputFields, type TransformerEfficiencyInputs, type TransformerEfficiencyResult } from "./transformer-efficiency.js";
import type { EnergyChatProgress, EnergyImage, EnergyImportProgress, EnergyLightingOptimizationOperation, EnergyMessageLink, EnergyMonitoringPlatformOperation, EnergyOption, EnergyParagraph, EnergyParagraphEdit, EnergyParagraphPart, EnergyRainwaterOperation, EnergySnapshot, EnergySolarPvOperation, EnergySource, EnergyState, EnergyTransformerEfficiencyOperation, EnergyWaterSavingOperation, OfficeChatMode, ReviewedEnergyMeasurement } from "./types.js";

const MAX_UPLOAD = 16 * 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
export const ENERGY_REQUEST_LIMIT = Math.ceil(MAX_UPLOAD / 3) * 4 + 1024 * 1024;
export const ENERGY_DRAFT_LIMIT = 1024 * 1024;
export const ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS = 10 * 60 * 1000;
export const ENERGY_IMPORT_REQUEST_TIMEOUT_MS = ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS + 120_000;
const sourceLimit = 60;
const surveyEvidenceLimit = 60_000;
const surveyModelChunkSize = 17_000;
const auditReportName = /(?:能源|能耗|用能)审计|节能诊断|energy[ _-]*audit/iu;
const calculationWorkerId = randomUUID();
const exhibitLimit = 160;
const imageMime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" } as const;
const audioMime: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".mp4": "audio/mp4", ".webm": "audio/webm", ".ogg": "audio/ogg", ".flac": "audio/flac" };
const documentMime: Record<string, string> = { ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".doc": "application/msword", ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };

type Body = Record<string, unknown>;
type SourceUpload = { name: string; mimeType: string; bytes: Buffer; extension: string; kind: EnergySource["kind"] };
type ImportModel = { label: string; local: boolean; timeoutMs: number; ask: (signal: AbortSignal) => EnergyAsk };
type Context = { ask?: EnergyAsk; importModel?: ImportModel; model?: string; surveySearch?: typeof searchOfficeSurvey; signal: AbortSignal; assertCurrent: () => Promise<void> };
export type ProjectRainfallOffer = { locality: string; token: string };
type ImportProgressUpdate = (progress: Partial<Omit<EnergyImportProgress, "updatedAt" | "startedAt">>) => void;
type ChatProgressUpdate = (progress: Partial<Omit<EnergyChatProgress, "mode" | "updatedAt" | "startedAt">>) => void;
const progressId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;

export { EnergyError } from "./energy-error.js";

const fieldById = new Map(officeTemplate.fields.map(field => [field.id, field]));
const importFields = officeTemplate.fields.filter(field => field.classification === "input");

function surveyModelChunks(text: string, heading?: string) {
  const chunks: { text: string; heading?: string }[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + surveyModelChunkSize);
    if (heading && end < text.length) {
      const lineEnd = text.lastIndexOf("\n", end);
      if (lineEnd > start + surveyModelChunkSize / 2) end = lineEnd + 1;
    }
    chunks.push({ text: text.slice(Math.max(0, start - 400), end), heading });
    start = end;
  }
  return chunks;
}

function boundAuditSections(sections: AuditReportSection[]) {
  const budget = Math.max(0, Math.floor((surveyEvidenceLimit - 2 * sections.length) / sections.length));
  let remaining = sections.reduce((total, { markdown }) => total + Math.max(0, budget - markdown.length), 0);
  return sections.map(section => {
    const additional = Math.min(remaining, Math.max(0, section.markdown.length - budget));
    remaining -= additional;
    return { ...section, markdown: section.markdown.slice(0, budget + additional) };
  });
}
const surveyWritableFields = new Map(officeSurveyFields.map(field => [field.id, field]));
const surveyInputIds = new Set([...surveyWritableFields.keys(), ...annualBillUsageAliases.keys()]);
const paragraphs = officeTemplate.blocks.flatMap(block => block.kind === "paragraph" ? [block] : block.rows.flat(2));
const paragraphById = new Map(paragraphs.map(paragraph => [paragraph.id, paragraph]));
const financeFields = new Map([...energyFinanceInputIds].map(id => [id, true]));
const publicFormulaIds = ["baselineYearUsed", "baselineElectricity", "baselineWater", "baselineHeat", "baselineElectricityCost",
  "baselineWaterCost", "historyElectricityKwhAverage", "historyWaterM3Average", "solarAnnualElectricityUsedKwh"];

function retiredProjectMode(): never {
  throw new EnergyError("按项目生成方案已停用。", 410, "ENERGY_PROJECT_RETIRED");
}

export function publicEnergySnapshot(snapshot: EnergySnapshot): Omit<EnergySnapshot, "finance"> {
  const { template, state, surveyFields, surveySources, chatMode, rainwater, waterSaving, lightingOptimization, monitoringPlatform, solarPv, transformerEfficiency } = snapshot;
  const messages = state.messages.filter(message => {
    if (message.administratorOnly !== undefined) return !message.administratorOnly;
    if (message.role === "user") return message.text === RAINWATER_TOOL_REQUEST || message.text === WATER_SAVING_TOOL_REQUEST
      || message.text === LIGHTING_OPTIMIZATION_TOOL_REQUEST || message.text === MONITORING_PLATFORM_TOOL_REQUEST || message.text === SOLAR_PV_TOOL_REQUEST
      || message.text === TRANSFORMER_EFFICIENCY_TOOL_REQUEST || message.text.startsWith("导入调研资料：");
    return /^(?:雨水回用测算结果：|节水改造比选完成，|已采用「|已填入 \d+ 项。|这些资料已导入。)/u.test(message.text);
  });
  const values = surveyValues(state.values);
  const survey = evaluateSurvey(values);
  const publicFields = template.fields.filter(field => surveyWritableFields.has(field.id) || Object.hasOwn(survey.calculations, field.id));
  return {
    template: { title: template.title, fields: publicFields, blocks: [] },
    state: {
      revision: state.revision, values, edits: {}, exhibits: [], messages, conflicts: state.conflicts.filter(item => surveyInputIds.has(item.field)),
      sources: state.sources, savedAt: null, surveySavedAt: state.surveySavedAt,
    },
    ...survey, products: [], surveyFields, surveySources, chatMode, rainwater, waterSaving, lightingOptimization, monitoringPlatform, solarPv, transformerEfficiency,
  };
}

function surveyValues(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).filter(([id]) => surveyInputIds.has(id)));
}

function checkedText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw new EnergyError(`${label}无效。`);
  return value.trim();
}

function checkedMap(value: unknown, keys: ReadonlyMap<string, unknown>, label: string, max: number): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new EnergyError(`${label}格式无效。`);
  const entries = Object.entries(value);
  if (entries.some(([key, item]) => !keys.has(key) || typeof item !== "string" || item.length > max || item.includes("\0"))) throw new EnergyError(`${label}包含无效字段。`);
  return Object.fromEntries(entries);
}

function checkedEdits(value: unknown, outline: EnergyState["outline"], paragraphs = paragraphById): EnergyState["edits"] {
  function invalid(): never { throw new EnergyError("段落编辑格式无效，或包含不属于该段落的数据字段。", 400, "ENERGY_EDIT"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const custom = new Set(outline?.added.map(heading => heading.id));
  return Object.fromEntries(Object.entries(value).map(([id, edit]): [string, EnergyParagraphEdit] => {
    const paragraph = paragraphs.get(id);
    if (paragraph?.fixedText || !paragraph && !custom.has(id)) invalid();
    if (typeof edit === "string") {
      if (edit.length > 6000 || edit.includes("\0")) invalid();
      return [id, edit];
    }
    if (!paragraph || /^h[1-3]$/.test(paragraph.style) || !Array.isArray(edit) || edit.length > 6000) invalid();
    const allowed = new Map<string, number>();
    for (const part of paragraph.parts) {
      if (typeof part !== "string") allowed.set(part.field, (allowed.get(part.field) ?? 0) + 1);
    }
    // Existing project notes can include formula links absent from the blank template.
    for (const field of paragraph.optionalLinkedFields ?? []) {
      if (!allowed.has(field)) allowed.set(field, 1);
    }
    let length = 0;
    const parts: EnergyParagraphPart[] = [];
    for (const part of edit) {
      if (typeof part === "string") {
        length += part.length;
        if (length > 6000 || part.includes("\0")) invalid();
        if (!part) continue;
        const last = parts.at(-1);
        if (typeof last === "string") parts[parts.length - 1] = last + part;
        else parts.push(part);
        continue;
      }
      if (!part || typeof part !== "object" || Array.isArray(part) || Object.keys(part).length !== 1 || typeof part.field !== "string") invalid();
      const remaining = allowed.get(part.field) ?? 0;
      if (!remaining) invalid();
      allowed.set(part.field, remaining - 1);
      parts.push({ field: part.field });
    }
    return [id, parts];
  }));
}

function validateProposalInputs(values: Record<string, string>, previous: Record<string, string>) {
  for (const [id, value] of Object.entries(values)) {
    const field = fieldById.get(id);
    if (field?.classification === "calculated" && value !== previous[id]) {
      throw new EnergyError(`「${field.label}」是自动计算项，请修改该项所需的输入数据。`, 400, "ENERGY_CALCULATED_FIELD");
    }
  }
}

function anchor(state: EnergyState, value: unknown): string {
  if (typeof value !== "string" || !getEnergyOutlineAnchorIds(officeTemplate, state.outline).has(value)) throw new EnergyError("请选择方案中的插入位置。");
  return value;
}

function differentValues(a: Record<string, string>, b: Record<string, string>): boolean {
  return Object.keys(a).length !== Object.keys(b).length || Object.entries(a).some(([id, text]) => text !== b[id]);
}

const transformerSummaryInputs = ["transformerOldModel", "transformerNewModel", "transformerCapacity",
  "transformerLoadPct", "transformerActualKva", "transformerInBaseline"];
const defaultFormulaInputs = {
  benchmarkTimeCorrectionFactor: ["benchmarkAnnualUseHours"],
  correctedEnergyIntensity: ["benchmarkAnnualUseHours"],
  solarMaxDcAcRatio: ["solarHorizontalIrradiation", "solarStorageMode"],
  solarDcAcRatioCheck: ["solarHorizontalIrradiation", "solarStorageMode"],
  heatingSavedGj: ["heatingTargetPct", "heatingEquivalentHeatPrice"],
  heatingSavingCost: ["heatRealizableSavingWan"],
  heatingPayback: ["heatRealizableSavingWan"],
  monitorInvestmentUsed: monitorCostItems.map(([, price]) => price),
  annualElectricitySavingWan: transformerSummaryInputs,
  proposalEnergySavingsPct: transformerSummaryInputs,
  proposalCarbonSavingsPct: transformerSummaryInputs,
  transformerLoadCalculatedPct: ["transformerActualKva", "transformerCapacity"],
  transformerLoadUsedPct: ["transformerActualKva", "transformerCapacity", "transformerLoadPct"],
  transformerRouteSavingKwh: ["transformerRefLoadPct", "transformerHours", "transformerRetrofitCount"],
  transformerAuditSavingCost: ["transformerAuditSavingKwh", "transformerAuditElectricityPrice"],
};

const heatingEstimateInputs = ["heatingInvestmentBasis", ...heatingCostItems.flat(), "heatingIntegrationCost",
  "heatingOtherMeasuresBaseCost", "solarBudgetTotal", "contingencyPct"];
const solarSiteCapacityInputs = officePvPlacements.map(site => site.capacityField);
const solarSitePriceInputs = officePvPlacements.map(site => site.priceField);
const solarCapacityInputs = ["solarAnnualElectricityKwh", "solarDaytimeLoadPct", "solarTargetDaytimeCoveragePct",
  "solarEquivalentHours", "solarSelfUsePct", ...solarSiteCapacityInputs];
const solarPlacementInputs = ["solarMountType", ...solarSiteCapacityInputs];
const solarInvestmentInputs = [...solarCapacityInputs, "solarMountType", ...solarSitePriceInputs];
const solarFormulaInputs = {
  solarAnnualElectricityUsedKwh: ["solarAnnualElectricityKwh"],
  solarCapacityKw: solarCapacityInputs,
  solarGenerationCapacity: solarCapacityInputs,
  solarPanelCount: [...solarCapacityInputs, "solarPanelWp"],
  solarGenerationKwh: solarCapacityInputs,
  solarGenerationWan: solarCapacityInputs,
  solarSelfUseKwh: solarCapacityInputs,
  solarSelfUseWan: solarCapacityInputs,
  solarMountTypeUsed: solarPlacementInputs,
  solarComprehensiveUnitCost: [...solarPlacementInputs, ...solarSitePriceInputs],
  solarInvestmentEstimateWan: solarInvestmentInputs,
  solarInvestmentEstimate: solarInvestmentInputs,
  solarInvestmentUsed: solarInvestmentInputs,
  solarInvestmentUsedWan: solarInvestmentInputs,
  ...Object.fromEntries(officePvPlacements.flatMap(site => [
    [`solar${site.suffix}CapacityUsedKw`, [...solarCapacityInputs, "solarMountType"]],
    [`solar${site.suffix}UnitCostUsed`, [...solarPlacementInputs, site.priceField]],
    [`solar${site.suffix}Investment`, [...solarCapacityInputs, "solarMountType", site.priceField]],
  ])),
};

function withProjectDefaults(values: Record<string, string>) {
  const projectDefaults = officeProjectInputDefaults(values);
  const withDefaults = { ...values };
  const defaultedInputs = new Set<string>();
  for (const [id, entry] of Object.entries(projectDefaults)) {
    if (!withDefaults[id]?.trim()) {
      withDefaults[id] = entry.value;
      defaultedInputs.add(id);
    }
  }
  return { withDefaults, defaultedInputs, projectDefaults };
}

function evaluateSurvey(values: Record<string, string>, dependencies?: Map<string, Set<string>>) {
  const { withDefaults, defaultedInputs, projectDefaults } = withProjectDefaults(values);
  const results = calculateOfficeFields(withDefaults, dependencies, defaultedInputs);
  const calculations = Object.fromEntries(publicFormulaIds.flatMap(id => results[id] ? [[id, results[id]]] : []));
  const linkedValues = Object.fromEntries([...defaultedInputs].map(id => [id, withDefaults[id]!]));
  return { calculations, linkedValues, projectDefaults };
}

function evaluateEnergy(values: Record<string, string>, financeValues: Record<string, string> = {}, dependencies?: Map<string, Set<string>>,
  useWorkbookDefaults = true) {
  const { withDefaults, defaultedInputs, projectDefaults } = withProjectDefaults(values);
  const effective = getFinanceProposalInputs(withDefaults, financeValues, useWorkbookDefaults);
  const preliminary = calculateOfficeFields(effective, dependencies, defaultedInputs);
  const finance = calculateEnergyFinance(withDefaults, preliminary, financeValues, useWorkbookDefaults);
  const resolved = { ...effective, ...finance.proposalValues };
  const linkedValues = Object.fromEntries(Object.entries(resolved).filter(([id, value]) => fieldById.has(id) && values[id] !== value));
  const calculations = Object.keys(finance.proposalValues).length ? calculateOfficeFields(resolved, dependencies, defaultedInputs) : preliminary;
  for (const [id, inputs] of Object.entries(solarFormulaInputs)) calculations[id]!.adjustableInputs = inputs;
  for (const id of ["lightingInvestmentUsed", "lightingInstallationCostUsed", "lightingInstallationUnitCostUsed"]) {
    calculations[id]!.adjustableInputs = ["lightingInstallationUnitCost"];
  }
  calculations.proposalTargetWaterSaving.adjustableInputs = ["waterTargetPct", "waterM3"];
  calculations.rainDesignSavingCost.adjustableInputs = ["waterTargetPct", "waterM3", "waterPrice"];
  calculations.rainDesignPayback.adjustableInputs = ["waterTargetPct", "waterM3", "waterPrice", "waterInvestment"];
  calculations.transformerVerifiedLoadPct.adjustableInputs = ["transformerLoadPct", "transformerActualKva", "transformerCapacity"];
  calculations.transformerBaselineBoundaryReview.adjustableInputs = ["transformerInBaseline"];
  calculations.transformerBasisSavingKwh.adjustableInputs = ["transformerLoadPct", "transformerActualKva", "transformerCapacity", "transformerInBaseline"];
  // Keep the heat-price editor available when the estimate no longer has any missing parameters.
  if (projectDefaults.heatingEquivalentHeatPrice && calculations.heatFromInvoice?.value != null) {
    calculations.heatFromInvoice.directInput = { field: "heatingEquivalentHeatPrice", label: fieldById.get("heatingEquivalentHeatPrice")!.label };
  }
  for (const [id, fields] of Object.entries(defaultFormulaInputs)) {
    const adjustableInputs = fields.filter(field => Object.hasOwn(projectDefaults, field));
    if (adjustableInputs.length && calculations[id]) calculations[id].adjustableInputs = adjustableInputs;
  }
  for (const id of ["tableHeatingSavingCoal", "tableHeatingSavingCarbon"]) {
    const metric = calculations[id];
    if (metric?.displayValue && metric.value == null) metric.adjustableInputs = ["measuredBaselineHeatGj"];
  }
  if (calculations.proposalHeatingSavedGj?.missing.includes("measuredBaselineHeatGj")) {
    const heating = calculations.heatingSavedGj!;
    heating.adjustableInputs = [...(heating.adjustableInputs ?? []), "measuredBaselineHeatGj"];
  }
  if (projectDefaults.heatingInvestmentBasis) {
    const inputs = resolved.heatingInvestmentBasis?.trim() === "按总额计列"
      ? ["heatingInvestmentBasis", "heatingInvestment"] : heatingEstimateInputs;
    for (const id of ["heatingInvestmentUsed", "heatingInvestmentUsedWan"]) calculations[id]!.adjustableInputs = inputs;
  }
  // Surface derived zeros without storing them as separately verified deductions.
  if (!resolved.heatingElectricityKwh?.trim() && calculations.baselineElectricity?.value === 0) linkedValues.heatingElectricityKwh = "0";
  if (!resolved.heatingGasM3?.trim() && parseFinanceNumber(resolved.gasM3, "m³") === 0) linkedValues.heatingGasM3 = "0";
  return { calculations, finance, linkedValues, projectDefaults };
}

function financeReportNote(finance: ReturnType<typeof calculateEnergyFinance>): string {
  const reviewNote = financeReviewFields(finance).length ? "依赖未核定参数的结果标为【待核】。" : "";
  return `已同步生成 ${finance.sections.length} 张投资运营测算表。${reviewNote}保存后随报告导出。`;
}

function equivalent(a: string, b: string): boolean {
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  return normalize(a) === normalize(b) || (!Number.isNaN(Number(a)) && Number(a) === Number(b));
}

function checkedUploads(value: unknown, picturesOnly: boolean): SourceUpload[] {
  if (!Array.isArray(value) || !value.length || value.length > 10) throw new EnergyError("每次请选择 1 至 10 个文件。");
  let size = 0;
  return value.map(file => {
    const name = checkedText(file?.name, "文件名", 200);
    if (/[\\/\u0000-\u001f]/.test(name) || name === "." || name === "..") throw new EnergyError("文件名无效。");
    const extension = path.extname(name).toLowerCase();
    const image = imageMime[extension as keyof typeof imageMime];
    const audio = Object.hasOwn(audioMime, extension) ? audioMime[extension] : undefined;
    const document = Object.hasOwn(documentMime, extension) ? documentMime[extension] : undefined;
    const mimeType = image || (picturesOnly ? undefined : audio || document);
    if (!mimeType) throw new EnergyError(`不支持的文件类型：${name}`);
    const data = file?.data;
    if (typeof data !== "string" || !data || data.length > ENERGY_REQUEST_LIMIT || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new EnergyError("上传文件编码无效。");
    const bytes = Buffer.from(data, "base64");
    size += bytes.length;
    if (size > MAX_UPLOAD || (image && bytes.length > MAX_IMAGE)) throw new EnergyError("单批文件最多 16 MB，每张图片最多 8 MB。");
    if (image && !(image === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)) throw new EnergyError(`${name} 的实际图片格式与扩展名不一致。`);
    return { name, extension, mimeType, bytes, kind: image ? "image" : audio ? "audio" : "document" };
  });
}

function appendMessage(state: EnergyState, role: "user" | "assistant", text: string, links?: EnergyMessageLink[], administratorOnly = false): void {
  state.messages.push({ id: randomUUID(), role, text, ...(links?.length ? { links } : {}), administratorOnly });
  state.messages = state.messages.slice(-100);
}

const connectedRoofDefaultSource = "暂估：屋面投影面积的三分之一";

function previousEnergyMeasurement<Result>(operation?: { id: string; result?: Result; previousResult?: { operationId: string; result: Result } }) {
  return operation?.result ? { operationId: operation.id, result: operation.result } : operation?.previousResult;
}

function lightingOptimizationStart(snapshot: EnergySnapshot): EnergyLightingOptimizationOperation {
  const { values } = snapshot.state;
  const sources: Record<string, string> = {};
  const lightingHours = (id: string): number | undefined => {
    const hours = parseFinanceNumber(values[id], "h");
    return hours >= 0 && hours <= 366 * 24 ? hours : undefined;
  };
  const groups = lightingRows.flatMap((defaultName, index) => {
    const id = `lamp${index + 1}`;
    const count = parseFinanceNumber(values[`${id}Count`], "盏/支");
    const beforeW = parseFinanceNumber(values[`${id}BeforeW`], "W");
    if (!Number.isSafeInteger(count) || count <= 0 || !Number.isFinite(beforeW) || beforeW <= 0) return [];
    const afterW = parseFinanceNumber(values[`${id}AfterW`], "W");
    const unitCost = parseFinanceNumber(values[`${id}UnitCost`], "元");
    const candidates = Number.isFinite(afterW) && afterW > 0 && Number.isFinite(unitCost) && unitCost >= 0
      ? [{ id: `${id}-proposal`, name: "方案拟选灯具", afterW, unitCost, quantity: count }] : [];
    const annualHours = lightingHours(`${id}Hours`);
    if (annualHours !== undefined) sources[`groups.${id}.annualHours`] = "当前项目 · 该灯型年运行时长";
    return [{ id, name: values[`${id}Name`]?.trim() || defaultName, count, beforeW, candidates,
      ...(annualHours !== undefined && { annualHours }) }];
  });
  const baseline = snapshot.calculations.lightingRetrofitElectricityKwh?.value;
  const electricityPrice = snapshot.calculations.basisElectricityPrice?.value;
  const projectInstallation = parseFinanceNumber(values.lightingInstallationUnitCost, "元/盏");
  const hasInstallation = Number.isFinite(projectInstallation) && projectInstallation >= 0;
  const inputs: EnergyLightingOptimizationOperation["inputs"] = {
    groups, installationUnitCost: hasInstallation ? projectInstallation : defaultLightingInstallationUnitCost,
  };
  sources.installationUnitCost = hasInstallation ? "当前项目 · 安装及配套费用" : "工具默认";
  const fallbackHours = lightingHours("lightingHours");
  if (fallbackHours !== undefined) {
    inputs.fallbackHours = fallbackHours;
    sources.fallbackHours = "当前项目 · 改造范围确认的年等效运行时长";
  }
  if (groups.length) sources.groups = "当前项目 · 方案灯具清单，请核对计量范围和照明条件";
  if (groups.length && typeof baseline === "number" && baseline >= 0) {
    inputs.baselineKwh = baseline;
    sources.baselineKwh = "当前项目 · 改造范围照明基准电量，请核对计量范围";
  }
  if (typeof electricityPrice === "number" && electricityPrice >= 0) {
    inputs.electricityPrice = electricityPrice;
    sources.electricityPrice = "当前项目 · 测算电价";
  }
  const previousResult = previousEnergyMeasurement(snapshot.lightingOptimization);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

function monitoringPlatformStart(snapshot: EnergySnapshot): EnergyMonitoringPlatformOperation {
  const value = (id: string) => snapshot.state.values[id]?.trim() || snapshot.linkedValues[id]?.trim() || "";
  const amount = (id: string): number | undefined => {
    const number = parseFinanceNumber(value(id), fieldById.get(id)?.unit);
    return Number.isFinite(number) && number >= 0 ? number : undefined;
  };
  const count = (id: string): number | undefined => {
    const number = amount(id);
    return Number.isSafeInteger(number) ? number : undefined;
  };
  const meterCount = (id: string): number | "na" | undefined => noMeteringPoint(value(id)) ? "na" : count(id);
  const meters = monitoringMeterRows.map(({ id }) => {
    const target = meterCount(`${id}Target`);
    const installed = meterCount(`${id}Installed`);
    return { id, ...(target !== undefined && { target }), ...(installed !== undefined && { installed }) };
  });
  const existingElectric = meterCount("electricMeterCount");
  const existingWater = meterCount("waterMeterCount");
  const existingHeat = meterCount("heatMeterCount");
  const connectedElectric = count("monitorElectricMeters");
  const connectedWater = count("monitorWaterMeters");
  const investmentTotal = amount("monitorInvestment");
  const useDirect = investmentTotal !== undefined && !usesBudgetInvestmentEstimate("monitorInvestment", id => Boolean(value(id)));
  const inputs: MonitoringPlatformInputs = {
    meterRows: meters,
    existingMeters: {
      ...(existingElectric !== undefined && { electric: existingElectric }), ...(existingWater !== undefined && { water: existingWater }),
      ...(existingHeat !== undefined && { heat: existingHeat }),
    },
    connectedMeters: {
      ...(connectedElectric !== undefined && { electric: connectedElectric }), ...(connectedWater !== undefined && { water: connectedWater }),
    },
    investment: {
      mode: useDirect ? "direct" : "itemized",
      ...(investmentTotal !== undefined && { total: investmentTotal }),
      items: monitorCostItems.map(([id, priceId]) => {
        const quantity = id === "monitorCable" ? amount(id) : count(id);
        const unitCost = amount(priceId);
        return { id, ...(quantity !== undefined && { quantity }), ...(unitCost !== undefined && { unitCost }) };
      }),
    },
  };
  const sources: Record<string, string> = {};
  if (meters.some(row => row.target !== undefined || row.installed !== undefined)) sources.meterRows = "当前项目 · 计量点位表";
  if (Object.keys(inputs.existingMeters).length) sources.existingMeters = "当前项目 · 已核定的表计总数";
  if (Object.keys(inputs.connectedMeters).length) sources.connectedMeters = "当前项目 · 平台接入点位";
  if (monitorCostItems.some(([, priceId]) => value(priceId) && !snapshot.state.values[priceId]?.trim() && snapshot.projectDefaults[priceId])) {
    sources.investment = "当前项目 · 工程量与项目参考单价，请核对报价";
  } else if (investmentTotal !== undefined || inputs.investment.items.some(item => item.quantity !== undefined || item.unitCost !== undefined)) {
    sources.investment = "当前项目 · 投资或工程量清单";
  }
  const previousResult = previousEnergyMeasurement(snapshot.monitoringPlatform);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

function solarPvStart(snapshot: EnergySnapshot): EnergySolarPvOperation {
  const inputs: SolarPvInputs = {};
  const sources: Record<string, string> = {};
  const survey = surveyValues(snapshot.state.values);
  for (const key of solarPvInputFields) {
    const supplied = survey[key]?.trim();
    const fallback = snapshot.projectDefaults[key];
    const value = supplied || fallback?.value;
    if (!value) continue;
    inputs[key] = value;
    sources[key] = supplied ? "当前项目 · 调研参数" : "方案默认值 · 请复核";
  }
  if (!inputs.solarAnnualElectricityKwh) {
    const annual = evaluateSurvey(survey).calculations.solarAnnualElectricityUsedKwh?.value;
    if (typeof annual === "number") {
      inputs.solarAnnualElectricityKwh = String(annual);
      sources.solarAnnualElectricityKwh = "当前项目 · 三年平均年用电量";
    }
  }
  if (!inputs.solarMountType && !officePvPlacements.some(site => inputs[site.capacityField])) {
    const description = [survey.solarMeasureName, survey.solarRoofSetup].filter(Boolean).join(" ");
    const inferred = description ? pvMountType(description) : undefined;
    if (inferred) {
      inputs.solarMountType = inferred;
      sources.solarMountType = "当前项目 · 铺设场地说明，请复核";
    }
  }
  const previousResult = previousEnergyMeasurement(snapshot.solarPv);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

function transformerEfficiencyStart(snapshot: EnergySnapshot): EnergyTransformerEfficiencyOperation {
  const inputs: TransformerEfficiencyInputs = {};
  const sources: Record<string, string> = {};
  const survey = surveyValues(snapshot.state.values);
  for (const key of transformerEfficiencyInputFields) {
    const supplied = survey[key]?.trim();
    if (supplied) {
      inputs[key] = supplied;
      sources[key] = "当前项目 · 调研参数";
      continue;
    }
    const fallback = snapshot.projectDefaults[key];
    if (!fallback || fallback.requiresVerification || key === "transformerActualKva" || key === "transformerLoadPct"
      || key === "transformerInvestment" || (key === "transformerInBaseline" && fallback.value !== "待核")) continue;
    inputs[key] = fallback.value;
    sources[key] = "方案默认值 · 请复核";
  }
  const previousResult = previousEnergyMeasurement(snapshot.transformerEfficiency);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

type ReviewedTool<Draft extends object, Input extends Draft, Result, Preview> = {
  title: string;
  command: string;
  errorPrefix: string;
  revisionField: string;
  get: (state: EnergyState) => ReviewedEnergyMeasurement<Draft, Result, Preview> | undefined;
  set: (state: EnergyState, operation: ReviewedEnergyMeasurement<Draft, Result, Preview>) => void;
  start: (snapshot: EnergySnapshot) => ReviewedEnergyMeasurement<Draft, Result, Preview>;
  review: (value: unknown) => Input;
  preview: (inputs: Input) => Preview;
  calculate: (inputs: Input, signal: AbortSignal) => Result | Promise<Result>;
};

const lightingOptimizationTool: ReviewedTool<EnergyLightingOptimizationOperation["inputs"], LightingOptimizationInputs,
  LightingOptimizationResult, ReturnType<typeof previewLightingOptimization>> = {
  title: "照明系统优化", command: LIGHTING_OPTIMIZATION_TOOL_REQUEST,
  errorPrefix: "ENERGY_LIGHTING_OPTIMIZATION", revisionField: "lightingOptimizationRevision",
  get: state => state.lightingOptimization, set: (state, operation) => { state.lightingOptimization = operation; },
  start: lightingOptimizationStart, review: reviewLightingOptimizationInputs,
  preview: previewLightingOptimization, calculate: calculateLightingOptimization,
};

const monitoringPlatformTool: ReviewedTool<MonitoringPlatformInputs, MonitoringPlatformInputs,
  MonitoringPlatformResult, MonitoringPlatformResult> = {
  title: "能源监测平台系统", command: MONITORING_PLATFORM_TOOL_REQUEST,
  errorPrefix: "ENERGY_MONITORING_PLATFORM", revisionField: "monitoringPlatformRevision",
  get: state => state.monitoringPlatform, set: (state, operation) => { state.monitoringPlatform = operation; },
  start: monitoringPlatformStart, review: reviewMonitoringPlatformInputs,
  preview: calculateMonitoringPlatform, calculate: calculateMonitoringPlatform,
};

const solarPvTool: ReviewedTool<SolarPvInputs, SolarPvInputs, SolarPvResult, SolarPvResult> = {
  title: "分布式光伏测算", command: SOLAR_PV_TOOL_REQUEST,
  errorPrefix: "ENERGY_SOLAR_PV", revisionField: "solarPvRevision",
  get: state => state.solarPv, set: (state, operation) => { state.solarPv = operation; },
  start: solarPvStart, review: reviewSolarPvInputs,
  preview: calculateSolarPv, calculate: calculateSolarPv,
};

const transformerEfficiencyTool: ReviewedTool<TransformerEfficiencyInputs, TransformerEfficiencyInputs,
  TransformerEfficiencyResult, TransformerEfficiencyResult> = {
  title: "变压器能效提升测算", command: TRANSFORMER_EFFICIENCY_TOOL_REQUEST,
  errorPrefix: "ENERGY_TRANSFORMER_EFFICIENCY", revisionField: "transformerEfficiencyRevision",
  get: state => state.transformerEfficiency, set: (state, operation) => { state.transformerEfficiency = operation; },
  start: transformerEfficiencyStart, review: reviewTransformerEfficiencyInputs,
  preview: calculateTransformerEfficiency, calculate: calculateTransformerEfficiency,
};

const rainwaterSurveyParameters = {
  roofProjectedM2: "rainRoofProjectedM2", connectedRoofM2: "rainConnectedRoofM2",
  runoffCoefficient: "rainRunoffCoefficient", firstFlushM3: "rainFirstFlushM3", tankM3: "rainTankEffectiveM3",
  dailyDemandM3: "rainDailyDemandM3", pumpM3PerDay: "rainPumpM3PerDay", unitAnnualM3: "rainUnitAnnualM3",
  unitCost: "rainUnitCost", maxUnits: "rainMaxUnits",
} as const;

function rainwaterStart(snapshot: EnergySnapshot): EnergyRainwaterOperation {
  const { values } = snapshot.state;
  const baseline = snapshot.calculations.baselineWater?.value;
  const target = parseFinanceNumber(values.waterTargetPct || snapshot.linkedValues.waterTargetPct, "%");
  const { projectAddress, projectName } = values;
  const city = projectRainfallLocality(projectAddress, projectName) ?? projectAddress?.trim();
  const projectInputsRequired = Boolean(projectName?.trim() || city || typeof baseline === "number" ||
    Number.isFinite(target) || values.rainCatchmentRoofType?.trim() ||
    Object.values(rainwaterSurveyParameters).some(id => values[id]?.trim()));
  const knownPerUnit = parseFinanceNumber(values.rainUnitAnnualM3, "m³/年");
  const inputs: EnergyRainwaterOperation["inputs"] = projectInputsRequired
    ? { mode: knownPerUnit >= 0 ? "known" : "simulated" } : { ...defaultRainwaterInputs };
  const sources: Record<string, string> = Object.fromEntries(Object.keys(inputs)
    .map(key => [key, projectInputsRequired ? "当前项目参数" : "辉县示例"]));
  if (typeof baseline === "number" && baseline > 0) {
    inputs.baselineM3 = baseline;
    sources.baselineM3 = "当前项目 · 基准年用水量";
  }
  if (target >= 0 && target <= 100) {
    inputs.targetRatePct = target;
    sources.targetRatePct = "当前项目 · 目标节水率";
  }
  if (city) {
    inputs.city = city;
    sources.city = "当前项目 · 项目地址";
  }
  for (const [key, id] of Object.entries(rainwaterSurveyParameters) as
    Array<[keyof typeof rainwaterSurveyParameters, string]>) {
    const source = snapshot.projectDefaults[id];
    const isDefault = !values[id]?.trim() && Boolean(source);
    const field = fieldById.get(id)!;
    const amount = parseFinanceNumber(isDefault ? source!.value : values[id], field.unit);
    if (!Number.isFinite(amount)) continue;
    inputs[key] = amount;
    sources[key] = isDefault
      ? `${source!.sources?.[0]?.label ?? "初算依据"} · ${source!.description}`
      : snapshot.surveySources[id] || `项目调研 · ${field.label}`;
  }
  if (inputs.roofProjectedM2 !== undefined && inputs.connectedRoofM2 === undefined) {
    sources.connectedRoofM2 = connectedRoofDefaultSource;
  }
  const waterPrice = snapshot.calculations.basisWaterPrice?.value;
  const analysisYears = parseFinanceNumber(snapshot.state.values.contractYears, "年");
  const discountRatePct = parseFinanceNumber(snapshot.state.values.discountPct, "%");
  const assumptions: NonNullable<RainwaterInputs["tierAssumptions"]> = {};
  if (typeof waterPrice === "number" && waterPrice >= 0) {
    assumptions.waterPrice = waterPrice;
    sources["tierAssumptions.waterPrice"] = "当前项目 · 测算水价";
  }
  if (Number.isInteger(analysisYears) && analysisYears >= 1 && analysisYears <= 40) {
    assumptions.analysisYears = analysisYears;
    sources["tierAssumptions.analysisYears"] = "当前项目 · 合同运营期";
  }
  if (Number.isFinite(discountRatePct) && discountRatePct >= -99.99) {
    assumptions.discountRatePct = discountRatePct;
    sources["tierAssumptions.discountRatePct"] = "当前项目 · 指定折现率";
  }
  if (Object.keys(assumptions).length) inputs.tierAssumptions = assumptions;
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, projectInputsRequired,
    previousResult: previousEnergyMeasurement(snapshot.rainwater) };
}

function reviewRainwaterOperation(operation: EnergyRainwaterOperation, value: unknown, values: Record<string, string>): EnergyRainwaterOperation {
  if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
    throw new EnergyError("请填写有效的雨水回用参数。", 400, "ENERGY_RAINWATER_INPUT");
  }
  const supplied = value as Partial<RainwaterInputs> | undefined;
  const raw = { ...(supplied ?? operation.inputs) };
  const surveyedConnectedRoof = parseFinanceNumber(values.rainConnectedRoofM2, "㎡");
  const previousFirstFlush = rainwaterSurveyFirstFlushDefault(surveyedConnectedRoof, values.rainFirstFlushM3);
  const usesDefaultFlush = raw.firstFlushM3 == null || operation.sources.firstFlushM3 !== "本次输入" &&
    previousFirstFlush && String(raw.firstFlushM3) === previousFirstFlush.value;
  const firstFlush = raw.mode === "simulated" && operation.projectInputsRequired && usesDefaultFlush
    ? rainwaterSurveyFirstFlushDefault(Number(raw.connectedRoofM2)) : undefined;
  if (firstFlush) raw.firstFlushM3 = Number(firstFlush.value);
  else if (usesDefaultFlush && previousFirstFlush && supplied) delete raw.firstFlushM3;
  let inputs: RainwaterInputs;
  try { inputs = reviewRainwaterInputs(raw, { requireProjectInputs: operation.projectInputsRequired }); }
  catch (error) {
    throw new EnergyError(error instanceof Error ? error.message : "雨水回用参数无效。", 400, "ENERGY_RAINWATER_INPUT");
  }
  const sources = Object.fromEntries(Object.entries(inputs).map(([key, entry]) => [
    key, supplied && entry !== operation.inputs[key as keyof RainwaterInputs]
      ? "本次输入" : operation.sources[key] ?? "本次输入",
  ]));
  for (const [key, value] of Object.entries(inputs.tierAssumptions ?? {})) {
    const sourceKey = `tierAssumptions.${key}`;
    const previous = operation.inputs.tierAssumptions?.[key as keyof NonNullable<RainwaterInputs["tierAssumptions"]>];
    sources[sourceKey] = isDeepStrictEqual(previous, value) ? operation.sources[sourceKey] ?? "本次输入" : "本次输入";
  }
  if (inputs.connectedRoofM2 !== undefined) {
    const entered: unknown = raw.connectedRoofM2;
    if (entered == null || typeof entered === "string" && !entered.trim()) sources.connectedRoofM2 = connectedRoofDefaultSource;
  }
  if (firstFlush) sources.firstFlushM3 = `${firstFlush.sources?.[0]?.label ?? "初算依据"} · ${firstFlush.description}`;
  return { ...operation, inputs, sources, status: "review", revision: operation.revision + 1 };
}

const waterSavingDefaultSource = "辉县项目概算默认值";
const waterSavingLeakSource = "待核实，本次按 0 处试算";
const waterSavingProjectNumbers = {
  targetRatePct: "waterSavingTargetRatePct",
  fixedCost: "waterSavingFixedCost",
  contingencyRatePct: "waterSavingContingencyRatePct",
} as const;
const waterSavingFaucetNumbers = {
  maxUnits: "waterSavingFaucetCount",
  beforeLpm: "waterSavingFaucetBeforeLpm",
  afterLpm: "waterSavingFaucetAfterLpm",
  minutesPerDay: "waterSavingFaucetMinutesPerDay",
  daysPerYear: "waterSavingFaucetDaysPerYear",
  unitCost: "waterSavingFaucetUnitCost",
} as const;

function waterSavingSurveyNumber(snapshot: EnergySnapshot, field: string): number | undefined {
  const value = parseFinanceNumber(snapshot.state.values[field], fieldById.get(field)?.unit);
  if (Number.isFinite(value) && value >= 0) return value;
}

function waterSavingSurveySource(snapshot: EnergySnapshot, field: string): string {
  const source = snapshot.surveySources[field];
  return `当前项目 · ${fieldById.get(field)?.label ?? "调研值"}${source ? `（${source}）` : ""}`;
}

function prefillWaterSavingFaucet(snapshot: EnergySnapshot, sources: Record<string, string>): WaterSavingDraftInputs["faucets"][number] {
  const specification = snapshot.state.values.waterSavingFaucetSpecification?.trim();
  const row: WaterSavingDraftInputs["faucets"][number] = { id: "survey-faucet", name: specification || "调研水嘴组" };
  const sourceKey = `faucets.${row.id}`;
  sources[sourceKey] = "当前项目 · 节水器具调研";
  if (specification) sources[`${sourceKey}.name`] = waterSavingSurveySource(snapshot, "waterSavingFaucetSpecification");
  for (const [key, field] of Object.entries(waterSavingFaucetNumbers) as [keyof typeof waterSavingFaucetNumbers, string][]) {
    const value = waterSavingSurveyNumber(snapshot, field);
    if (value === undefined) continue;
    row[key] = value;
    sources[`${sourceKey}.${key}`] = waterSavingSurveySource(snapshot, field);
  }

  const reference = snapshot.projectDefaults.waterSavingFaucetAfterLpm;
  if (row.afterLpm === undefined && reference) {
    const proposedFlow = Number(reference.value);
    const afterSource = `${sourceKey}.afterLpm`;
    if (row.beforeLpm === undefined || proposedFlow <= row.beforeLpm) {
      row.afterLpm = proposedFlow;
      sources[afterSource] = `${reference.sources?.[0]?.label ?? "初算依据"} · 待核。${reference.description}`;
    } else {
      sources[afterSource] = "标准等级上限高于已填改造前流量，请按拟选产品实测或检测值填写。";
    }
  }
  return row;
}

function waterSavingStart(snapshot: EnergySnapshot): EnergyWaterSavingOperation {
  const defaults = reviewWaterSavingInputs(defaultWaterSavingInputs);
  const values = snapshot.state.values;
  const baseline = snapshot.calculations.baselineWater?.value;
  const year = snapshot.calculations.baselineYearUsed?.value;
  const scope = values.waterSavingMeterScope?.trim();
  const hasFaucetSurvey = Boolean(values.waterSavingFaucetSpecification?.trim()) ||
    Object.values(waterSavingFaucetNumbers).some(field => values[field]?.trim());
  const hasProjectSurvey = Boolean(values.projectName?.trim() || values.baselineYear?.trim() || scope || hasFaucetSurvey) ||
    baseline != null || year != null || Object.values(waterSavingProjectNumbers).some(field => values[field]?.trim());
  const sources: Record<string, string> = hasProjectSurvey
    ? {} : Object.fromEntries(Object.keys(defaults).map(key => [key, waterSavingDefaultSource]));
  const inputs: WaterSavingDraftInputs = hasProjectSurvey ? {
    toiletEnabled: false, faucetEnabled: hasFaucetSurvey, leakEnabled: false,
    toilets: [], faucets: hasFaucetSurvey ? [prefillWaterSavingFaucet(snapshot, sources)] : [], leaks: [], detectionAreas: [],
  } : structuredClone(defaults);
  sources.leaks = sources.leakEnabled = waterSavingLeakSource;

  if (typeof baseline === "number" && baseline > 0) {
    inputs.baselineM3 = baseline;
    sources.baselineM3 = "当前项目 · 基准年用水量";
  }
  if (scope) {
    inputs.meterScope = scope;
    sources.meterScope = waterSavingSurveySource(snapshot, "waterSavingMeterScope");
  }
  if (typeof year === "number" && Number.isInteger(year) && year >= 1000 && year <= 9999) {
    inputs.baselineYear = year;
    sources.baselineYear = waterSavingSurveySource(snapshot, values.baselineYear?.trim() ? "baselineYear" : "historyYear3");
  }
  for (const [key, field] of Object.entries(waterSavingProjectNumbers) as [keyof typeof waterSavingProjectNumbers, string][]) {
    const value = waterSavingSurveyNumber(snapshot, field);
    if (value === undefined) continue;
    inputs[key] = value;
    sources[key] = waterSavingSurveySource(snapshot, field);
  }
  const previousResult = previousEnergyMeasurement(snapshot.waterSaving);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, defaults, sources, ...(previousResult && { previousResult }) };
}

function reviewWaterSavingOperation(operation: EnergyWaterSavingOperation, body: Body): EnergyWaterSavingOperation {
  try {
    const restoreDefaults = body.useDefaults === true;
    const prior = restoreDefaults ? operation.defaults : operation.inputs;
    const inputs = reviewWaterSavingInputs(body.inputs === undefined ? prior : body.inputs);
    const sources: Record<string, string> = {};
    const identifySource = (key: string, fallback: string) => restoreDefaults ? waterSavingDefaultSource : operation.sources[key] ?? fallback;
    for (const key of Object.keys(inputs) as (keyof typeof inputs)[]) {
      sources[key] = isDeepStrictEqual(inputs[key], prior[key]) ? identifySource(key, "本次填写") : "本次填写";
    }
    for (const group of ["toilets", "faucets", "leaks", "detectionAreas"] as const) {
      const priorRows = new Map(prior[group].map(row => [row.id, row]));
      for (const row of inputs[group]) {
        const rowKey = `${group}.${row.id}`;
        const oldRow = priorRows.get(row.id);
        sources[rowKey] = oldRow ? identifySource(rowKey, operation.sources[group] ?? "本次填写") : "本次填写";
        const oldFields = new Map(Object.entries(oldRow ?? {}));
        for (const [field, value] of Object.entries(row)) {
          const fieldKey = `${rowKey}.${field}`;
          sources[fieldKey] = isDeepStrictEqual(value, oldFields.get(field)) ? identifySource(fieldKey, sources[rowKey]!) : "本次填写";
        }
      }
    }
    if (!inputs.leakEnabled && inputs.leaks.length === 0) sources.leaks = sources.leakEnabled = waterSavingLeakSource;
    return { ...operation, inputs, sources, preview: previewWaterSaving(inputs), status: "review", revision: operation.revision + 1 };
  } catch (error) {
    throw new EnergyError(error instanceof Error ? error.message : "节水改造参数无效。", 400, "ENERGY_WATER_SAVING_INPUT");
  }
}

function paragraphText(paragraph: EnergyParagraph, state: EnergyState): string {
  const edit = state.edits[paragraph.id];
  if (typeof edit === "string") return edit;
  return (edit ?? paragraph.parts).map(part => typeof part === "string" ? part
    : state.values[part.field] || `【${fieldById.get(part.field)?.label || part.field}】`).join("");
}

function proposalDocuments(state: EnergyState, survey: Readonly<Record<string, StagedOfficeSurvey>>) {
  return state.sources.filter(source => source.status === "processed").slice(-8).reverse()
    .flatMap(source => survey[source.id]?.notes.length ? [{ name: source.name, text: survey[source.id]!.notes.join("\n").slice(0, 4500) }] : []);
}

function factsAtLibrarySection(text: string) {
  const labelKey = (label: string) => label.normalize("NFKC").replace(/\s/gu, "");
  const surveyRows = text.split(/\r?\n/u).filter(line => {
    const columns = line.split("\t");
    const field = columns.length === 5 ? fieldById.get(columns[4]!) : undefined;
    return field?.classification === "input" && labelKey(columns[0]!) === labelKey(field.label);
  });
  return [...extractLabeledFacts(text, importFields), ...extractOfficeSurveyFacts(surveyRows.join("\n"), importFields).facts];
}

function archiveCitation({ documentId, name, locator, page, text }: OfficeLibraryHit) {
  return { documentId, name, locator, page, quote: text.trim().slice(0, 1000) };
}

function energyWorkspaceFolder(accountHome: string, workspace: string, taskId?: string) {
  const normalized = process.platform === "win32" ? path.resolve(workspace).toLowerCase() : path.resolve(workspace);
  const scope = taskId ? normalized + "\0" + taskId : normalized;
  // Keep task directories the same depth as legacy drafts for Windows temp file paths.
  return path.join(accountHome, "energy-proposals", createHash("sha256").update(scope).digest("hex"));
}

type OfficeEnergyTask = { id: string; title: string };
type OfficeEnergyCatalog = { tasks: OfficeEnergyTask[]; deleting: string[] };

const legacyOfficeTask = { id: "default", title: "原有任务" };

function officeTaskId(value: unknown): value is string {
  return typeof value === "string" && (value === legacyOfficeTask.id || progressId.test(value));
}

function taskNotFound() {
  return new EnergyError("未找到该合同能源任务。", 404, "ENERGY_TASK_NOT_FOUND");
}

function taskBusy() {
  return new EnergyError("请等待该合同能源任务处理完成后再试。", 409, "ENERGY_BUSY");
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function officeDataPath(directory: string, name: string) {
  const target = path.join(directory, name);
  const info = await lstat(target).catch(error => {
    if (!isMissing(error)) throw error;
  });
  if (!info) return;
  const resolved = await realpath(target);
  if (info.isSymbolicLink() || path.relative(await realpath(directory), resolved) !== name) {
    throw new EnergyError("合同能源数据目录无效。", 500, "ENERGY_STORAGE");
  }
  return resolved;
}

async function removeOfficePath(directory: string, name: string, recursive: boolean) {
  const target = await officeDataPath(directory, name);
  if (target) await rm(target, { recursive, force: true, maxRetries: 3, retryDelay: 100 });
}

export class OfficeEnergyTasks {
  private readonly catalog: string;
  private readonly workbenches = new Map<string, EnergyWorkbench>();
  private readonly inUse = new Map<string, number>();
  private readonly deleting = new Set<string>();

  constructor(private readonly accountHome: string, private readonly workspace: string, private readonly webRoot: string) {
    this.catalog = path.join(energyWorkspaceFolder(accountHome, workspace), "tasks.json");
  }

  private async read(): Promise<OfficeEnergyCatalog> {
    try {
      const data = JSON.parse(await readFile(this.catalog, "utf8")) as Partial<OfficeEnergyCatalog> | OfficeEnergyTask[];
      const tasks = Array.isArray(data) ? [legacyOfficeTask, ...data] : data?.tasks;
      const deleting = Array.isArray(data) ? [] : data?.deleting;
      if (!Array.isArray(tasks) || !Array.isArray(deleting)
        || tasks.some(task => !task || !officeTaskId(task.id) || typeof task.title !== "string")
        || deleting.some(id => !officeTaskId(id))
        || new Set([...tasks.map(task => task.id), ...deleting]).size !== tasks.length + deleting.length) {
        throw new Error("Invalid project task catalog");
      }
      return { tasks, deleting };
    } catch (error) {
      if (isMissing(error)) return { tasks: [legacyOfficeTask], deleting: [] };
      throw new EnergyError("无法读取合同能源任务列表。", 500, "ENERGY_STORAGE");
    }
  }

  async list() {
    const { tasks, deleting } = await this.read();
    // A previous process may have stopped after committing a deletion but before removing its files.
    for (const id of deleting) {
      if (this.deleting.has(id)) continue;
      await this.taskTransaction(id, async () => {
        if ((await this.read()).deleting.includes(id)) await this.finishDeletion(id);
      }).catch(() => { /* Keep the deletion pending for a later retry. */ });
    }
    return { tasks: deleting.length ? (await this.read()).tasks : tasks };
  }

  async create(assertCurrent: () => Promise<void>, signal: AbortSignal, setup?: {
    title: string;
    initialize: (workbench: EnergyWorkbench) => Promise<void>;
  }) {
    return withFileTransaction(this.catalog, async () => {
      const catalog = await this.read();
      await assertCurrent();
      signal.throwIfAborted();
      const titles = new Set(catalog.tasks.map(task => task.title));
      const title = setup?.title ?? "任务";
      let number = 1;
      while (titles.has(`${title} ${number}`)) number++;
      const task = { id: randomUUID(), title: `${title} ${number}` };
      if (setup) {
        await setup.initialize(new EnergyWorkbench(this.accountHome, this.workspace, this.webRoot, task.id));
        await assertCurrent();
        signal.throwIfAborted();
      }
      catalog.tasks.push(task);
      await writeJsonAtomically(this.catalog, catalog);
      return { taskId: task.id, tasks: catalog.tasks };
    });
  }

  async rename(id: string, value: unknown, assertCurrent: () => Promise<void>, signal: AbortSignal) {
    if (!officeTaskId(id)) throw new EnergyError("合同能源任务编号无效。");
    if (typeof value !== "string" || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f]/u.test(value)) {
      throw new EnergyError("请输入 1 至 80 个字符的任务名称。");
    }
    return withFileTransaction(this.catalog, async () => {
      const catalog = await this.read();
      const task = catalog.tasks.find(item => item.id === id);
      if (!task) throw taskNotFound();
      await assertCurrent();
      signal.throwIfAborted();
      task.title = value.trim();
      await writeJsonAtomically(this.catalog, catalog);
      return { tasks: catalog.tasks };
    });
  }

  async delete(id: string, assertCurrent: () => Promise<void>, signal: AbortSignal, authorizeProtected?: () => Promise<void>) {
    if (!officeTaskId(id)) throw new EnergyError("合同能源任务编号无效。");
    if (this.inUse.has(id) || this.deleting.has(id)) throw taskBusy();
    this.deleting.add(id);
    try {
      const before = await this.read();
      if (!before.tasks.some(task => task.id === id) && !before.deleting.includes(id)) throw taskNotFound();
      return await this.taskTransaction(id, async () => {
        await withFileTransaction(this.catalog, async () => {
          const catalog = await this.read();
          await assertCurrent();
          signal.throwIfAborted();
          if (catalog.deleting.includes(id)) return;
          const index = catalog.tasks.findIndex(task => task.id === id);
          if (index < 0) throw taskNotFound();
          if (authorizeProtected && await new EnergyWorkbench(this.accountHome, this.workspace, this.webRoot,
            id === legacyOfficeTask.id ? undefined : id).hasProtectedContent()) {
            await authorizeProtected();
            signal.throwIfAborted();
          }
          catalog.tasks.splice(index, 1);
          catalog.deleting.push(id);
          await writeJsonAtomically(this.catalog, catalog);
        });
        return { tasks: await this.finishDeletion(id) };
      });
    } finally {
      this.deleting.delete(id);
    }
  }

  private async finishDeletion(id: string) {
    this.workbenches.delete(id);
    const folder = energyWorkspaceFolder(this.accountHome, this.workspace, id === legacyOfficeTask.id ? undefined : id);
    try {
      const root = await officeDataPath(this.accountHome, "energy-proposals");
      if (root && id === legacyOfficeTask.id) {
        // The legacy draft shares its directory with the current task catalog.
        const owned = await officeDataPath(root, path.basename(folder));
        const draftFiles = /^office\.json(?:\.transaction(?:\.lock)?|\.[a-f0-9-]{36}\.tmp)?$/u;
        const directories = new Set(["images", "survey-staging", "project-library", "report-composition", "schemes", "mv", "office.json.transaction.lock"]);
        if (owned) for (const name of await readdir(owned)) {
          if (draftFiles.test(name) || directories.has(name)) await removeOfficePath(owned, name, directories.has(name));
        }
      } else if (root) {
        await removeOfficePath(root, path.basename(folder), true);
      }
    } catch (error) {
      console.warn("合同能源任务文件未能全部清理。", error);
      throw new EnergyError("任务文件暂未全部清理，请重试。", 500, "ENERGY_STORAGE");
    }
    return withFileTransaction(this.catalog, async () => {
      const catalog = await this.read();
      catalog.deleting = catalog.deleting.filter(taskId => taskId !== id);
      await writeJsonAtomically(this.catalog, catalog);
      return catalog.tasks;
    });
  }

  // A task's request lease sits outside its data directory so another worker cannot recreate it during deletion.
  private async taskTransaction<T>(id: string, run: () => Promise<T>): Promise<T> {
    const directory = path.dirname(this.catalog);
    const root = await officeDataPath(this.accountHome, "energy-proposals");
    if (root) await officeDataPath(root, path.basename(directory));
    try {
      return await withFileTransaction(path.join(directory, `task-${id}`), run);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ELOCKED") throw taskBusy();
      throw error;
    }
  }

  async use<T>(taskId: string | null, write: boolean, run: (workbench: EnergyWorkbench) => Promise<T>): Promise<T> {
    const id = taskId ?? legacyOfficeTask.id;
    if (!officeTaskId(id)) throw new EnergyError("合同能源任务编号无效。");
    if (this.deleting.has(id)) throw taskBusy();
    this.inUse.set(id, (this.inUse.get(id) ?? 0) + 1);
    try {
      const assertExists = async () => {
        if (!(await this.read()).tasks.some(task => task.id === id)) throw taskNotFound();
      };
      const access = async () => {
        await assertExists();
        const workbench = this.workbenches.get(id) ?? new EnergyWorkbench(this.accountHome, this.workspace, this.webRoot, id === legacyOfficeTask.id ? undefined : id);
        this.workbenches.set(id, workbench);
        return run(workbench);
      };
      if (!write) return await access();
      // Check again after the lease is acquired in case another process deleted the task.
      await assertExists();
      return await this.taskTransaction(id, access);
    } finally {
      const remaining = this.inUse.get(id)! - 1;
      if (remaining) this.inUse.set(id, remaining);
      else this.inUse.delete(id);
    }
  }
}

export class EnergyWorkbench {
  private readonly folder: string;
  private readonly file: string;
  private readonly surveyStaging: OfficeSurveyStaging;
  private readonly library: OfficeLibrary;
  private readonly proposalArchive: OfficeLibrary;
  private readonly reportComposition: OfficeReportComposition;
  readonly products: OfficeProductDatabase;
  readonly rainfall: RainfallDatabase;
  readonly execution: OfficeProjectExecution;
  private latestImport?: { id: string; progress: EnergyImportProgress };
  private latestChat?: { id: string; progress: EnergyChatProgress };

  constructor(accountHome: string, private readonly workspace: string, private readonly webRoot: string, taskId?: string) {
    if (taskId !== undefined && !progressId.test(taskId)) throw new EnergyError("合同能源任务编号无效。");
    this.folder = energyWorkspaceFolder(accountHome, workspace, taskId);
    this.file = path.join(this.folder, "office.json");
    this.execution = new OfficeProjectExecution(this.folder, workspace, () => this.databaseBaseline());
    this.surveyStaging = new OfficeSurveyStaging(path.join(this.folder, "survey-staging"));
    this.library = new OfficeLibrary(path.join(this.folder, "project-library"));
    this.proposalArchive = new OfficeLibrary(path.join(this.folder, "project-library", "administrator-reports"));
    const database = path.join(energyWorkspaceFolder(accountHome, workspace), "database");
    this.products = new OfficeProductDatabase(path.join(database, "products.json"));
    this.rainfall = new RainfallDatabase(path.join(database, "rainfall.json"), workspace);
    const templateKey = path.basename(energyWorkspaceFolder(accountHome, workspace));
    this.reportComposition = new OfficeReportComposition(path.join(this.folder, "report-composition"),
      path.join(getPlatformHome(), "energy-report-templates", `${templateKey}.json`),
      path.join(webRoot, "energy", "office-template.docx"),
      (values, dependencies) => evaluateEnergy(values, {}, dependencies, false));
  }

  importProgress(id: string | null): EnergyImportProgress | null {
    return id && this.latestImport?.id === id ? this.latestImport.progress : null;
  }

  chatProgress(id: string | null): EnergyChatProgress | null {
    return id && this.latestChat?.id === id ? this.latestChat.progress : null;
  }

  private startImport(id: unknown, files: SourceUpload[]): ImportProgressUpdate {
    if (id === undefined) return () => {};
    if (typeof id !== "string" || !progressId.test(id)) throw new EnergyError("调研资料导入编号无效。");
    const now = new Date().toISOString();
    const job = { id, progress: { totalFiles: files.length, fileIndex: 1, fileName: files[0]!.name,
      completedFiles: 0, filled: 0, phase: "reading", startedAt: now, updatedAt: now } satisfies EnergyImportProgress };
    this.latestImport = job;
    return update => { Object.assign(job.progress, update, { updatedAt: new Date().toISOString() }); };
  }

  private startChat(id: unknown, mode: OfficeChatMode): ChatProgressUpdate | undefined {
    if (id === undefined) return undefined;
    if (typeof id !== "string" || !progressId.test(id)) throw new EnergyError("方案处理编号无效。");
    const now = new Date().toISOString();
    const job = { id, progress: { mode, phase: "preparing", startedAt: now, updatedAt: now } satisfies EnergyChatProgress };
    this.latestChat = job;
    return update => { Object.assign(job.progress, update, { updatedAt: new Date().toISOString() }); };
  }

  private async read(): Promise<StoredEnergy> {
    try { return migrateOfficeDraft(JSON.parse(await readFile(this.file, "utf8")) as StoredEnergy, officeTemplate); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new EnergyError("方案草稿无法读取，请检查账户目录。", 500, "ENERGY_STORAGE");
      return {
        templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION,
        state: { revision: 0, values: {}, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null },
        evidence: {}, provenance: {},
      };
    }
  }

  private async snapshot({ state, provenance }: StoredEnergy): Promise<EnergySnapshot> {
    const { rainwater, waterSaving, lightingOptimization, monitoringPlatform, solarPv, transformerEfficiency, ...publicState } = state;
    return { template: officeTemplate, state: publicState, ...(rainwater ? { rainwater } : {}), ...(waterSaving ? { waterSaving } : {}),
      ...(lightingOptimization && { lightingOptimization }),
      ...(monitoringPlatform && { monitoringPlatform }),
      ...(solarPv && { solarPv }),
      ...(transformerEfficiency && { transformerEfficiency }),
      ...evaluateEnergy(state.values, state.financeValues), products: (await this.products.list()).items, surveyFields: officeSurveyFields,
      surveySources: Object.fromEntries(importFields.flatMap(({ id }) => state.values[id] && provenance[id] ? [[id, provenance[id]]] : [])) };
  }

  async view(projectMode = false): Promise<EnergySnapshot> {
    if (projectMode) retiredProjectMode();
    return this.snapshot(await this.read());
  }

  private workflowState({ state, provenance, agentReview }: StoredEnergy) {
    return evaluateOfficeAgentWorkflow(state.revision, surveyValues(state.values), provenance,
      state.conflicts.filter(conflict => surveyInputIds.has(conflict.field)), agentReview);
  }

  async agentWorkflow() {
    return this.workflowState(await this.read()).workflow;
  }

  private baselineInput({ state, provenance, databaseBaselines }: StoredEnergy) {
    return { revision: state.revision, values: surveyValues(state.values), provenance,
      conflicts: state.conflicts.filter(conflict => surveyInputIds.has(conflict.field)), versions: databaseBaselines };
  }

  async databaseBaseline() {
    return buildOfficeDatabaseBaseline(this.baselineInput(await this.read()));
  }

  private projectRainfallTarget({ state }: StoredEnergy): ProjectRainfallOffer | undefined {
    const { projectAddress, projectName } = state.values;
    if (state.conflicts.some(conflict => conflict.resolved === undefined && (conflict.field === "projectAddress"
      || conflict.field === "projectName" && !projectAddress?.trim()))) return;
    const locality = projectRainfallLocality(projectAddress, projectName);
    if (!locality) return;
    return { locality, token: createHash("sha256").update(this.folder + "\0" + locality).digest("hex") };
  }

  async projectRainfallOffer(signal: AbortSignal): Promise<ProjectRainfallOffer | null> {
    const offer = this.projectRainfallTarget(await this.read());
    if (!offer) return null;
    try {
      await this.rainfall.read({ city: offer.locality, exactLocation: true }, signal);
      return null;
    } catch (error) {
      if (!(error instanceof MissingRainfallCoverageError)) throw error;
      return offer;
    }
  }

  async acquireProjectRainfall(offerToken: string, ctx: Pick<Context, "signal" | "assertCurrent">,
    download = downloadHistoricalRainfall) {
    const activeOffer = async () => {
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const target = this.projectRainfallTarget(await this.read());
      if (!target || target.token !== offerToken) {
        throw new EnergyError("项目地点已更新，请重新核对后再下载降水数据。", 409, "ENERGY_RAINFALL_LOCATION_CHANGED");
      }
      return target;
    };
    const { locality } = await activeOffer();
    const lookup = () => this.rainfall.read({ city: locality, exactLocation: true }, ctx.signal);
    const profile = await lookup().catch(async error => {
      if (!(error instanceof MissingRainfallCoverageError)) throw error;
      const data = await download(locality, ctx.signal);
      if (![data.city, ...data.aliases].some(name => rainfallCityKey(name) === rainfallCityKey(locality))) {
        throw new EnergyError("下载结果的地点与本次核对的地点不符。", 502, "ENERGY_RAINFALL_SOURCE");
      }
      await this.rainfall.upload(data, { signal: ctx.signal, assertCurrent: async () => { await activeOffer(); } });
      return lookup();
    });
    return { status: "loaded" as const, locality, datasetId: profile.datasetId, years: profile.years,
      label: profile.label, sourceUrl: profile.sourceUrl,
      message: `已从降水数据库加载「${locality}」的逐日降水数据（${profile.years[0]}–${profile.years.at(-1)} 年）。来源：${profile.label}。` };
  }

  async confirmDatabaseBaseline(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const input = this.baselineInput(stored);
      const version = approveOfficeDatabaseBaseline(input, body);
      if (version !== stored.databaseBaselines?.at(-1)) {
        (stored.databaseBaselines ??= []).push(version);
        stored.state.revision++;
        await writeJsonAtomically(this.file, stored);
      }
      return buildOfficeDatabaseBaseline(this.baselineInput(stored));
    });
  }

  async confirmAgentWorkflow(body: Body, ctx: Pick<Context, "signal" | "assertCurrent">) {
    if (Object.keys(body).some(key => key !== "revision" && key !== "reviewer")) {
      throw new EnergyError("核验请求包含无效字段。");
    }
    const reviewer = checkedText(body.reviewer, "核验人姓名", 80);
    if (/[\u0000-\u001f\u007f]/u.test(reviewer)) throw new EnergyError("核验人姓名无效。");
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { fingerprint, workflow } = this.workflowState(stored);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (workflow.status === "verified" && stored.agentReview?.reviewer === reviewer
        && stored.agentReview.inputRevision === body.revision) return workflow;
      this.checkRevision(body.revision, stored.state.revision);
      if (workflow.status === "verified") return workflow;
      if (workflow.status === "resolve-conflicts") {
        throw new EnergyError("请先处理调研资料中的冲突，再确认基础数据。", 409, "ENERGY_WORKFLOW_CONFLICT");
      }
      if (workflow.status === "needs-data") {
        const fields = workflow.fields.filter(field => field.issue).map(field => field.label);
        throw new EnergyError(`请先补齐或修正调研字段：${fields.join("、")}。`, 409, "ENERGY_WORKFLOW_DATA");
      }
      const reviewedAt = new Date().toISOString();
      stored.agentReview = { reviewer, reviewedAt, inputRevision: stored.state.revision, fingerprint, fields: workflow.fields };
      stored.state.revision++;
      await writeJsonAtomically(this.file, stored);
      return { ...workflow, revision: stored.state.revision, status: "verified" as const, review: { reviewer, reviewedAt } };
    });
  }

  async composeReport(request: OfficeReportCompositionRequest, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const { state } = await this.read();
    const result = await this.reportComposition.run(request, state.values, ctx);
    if (result.status !== "completed") return result;
    const completed = await this.reportComposition.export(result.id, ctx.signal);
    const archived = await this.archiveGeneratedReport(this.library, completed, state.values.projectName, ctx);
    return { ...result, projectDocumentId: archived.id };
  }

  private async archiveGeneratedReport(library: OfficeLibrary, file: { bytes: Uint8Array; name: string; mimeType: string },
    projectName: string | undefined, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const existing = await library.get(officeLibraryId(file.bytes));
    if (existing) return existing;
    const project = projectName?.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").trim().slice(0, 90);
    const name = project && !file.name.startsWith(project) ? `${project}-${file.name}` : file.name;
    const original = { name, bytes: Buffer.from(file.bytes), extension: ".docx", mimeType: file.mimeType };
    const content = await extractOfficeLibraryDocument(original, ctx.signal);
    await ctx.assertCurrent();
    return library.add({ ...original, ...content }, ctx.signal);
  }

  private async migrateProjectReports(ctx: Pick<Context, "signal" | "assertCurrent">) {
    const marker = path.join(this.folder, "project-library", "reports-migration.json");
    const migrated = () => lstat(marker).then(() => true, error => {
      if (isMissing(error)) return false;
      throw error;
    });
    if (await migrated()) return;
    const previous = await this.reportComposition.outputIds();
    if (!previous.length) return;
    await withFileTransaction(marker, async () => {
      if (await migrated()) return;
      const { state } = await this.read();
      for (const id of previous) {
        const file = await this.reportComposition.export(id, ctx.signal);
        await this.archiveGeneratedReport(this.library, file, state.values.projectName, ctx);
      }
      await writeJsonAtomically(marker, { version: 1 });
    });
  }

  exportComposedReport(id: string, signal: AbortSignal) {
    return this.reportComposition.export(id, signal);
  }

  async publishReportTemplate(expectedRevision: unknown, ctx: Pick<Context, "signal" | "assertCurrent">) {
    return withFileTransaction(this.file, async () => {
      const source = await this.read();
      this.checkRevision(expectedRevision, source.state.revision);
      if (!source.state.savedAt) throw new EnergyError("请先确认保存当前方案，再发布报告模板。", 409, "ENERGY_NOT_SAVED");
      return this.reportComposition.publish(source, ctx);
    });
  }

  async hasProtectedContent(): Promise<boolean> {
    const { state } = await this.read();
    return Boolean(state.savedAt || Object.keys(state.edits).length || state.exhibits.length ||
      Object.keys(state.financeValues ?? {}).length || state.outline?.added.length || state.outline?.removed.length ||
      state.reportEvidence?.length);
  }

  async agentSessionId(projectMode: boolean, connect?: (existing: string | null) => Promise<string>): Promise<string | null> {
    if (projectMode) retiredProjectMode();
    const sessionId = (stored: StoredEnergy) => {
      const id = stored.agentSessions?.standard;
      return typeof id === "string" && progressId.test(id) ? id : null;
    };
    if (!connect) return sessionId(await this.read());
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const existing = sessionId(stored);
      const id = await connect(existing);
      if (id !== existing) {
        stored.agentSessions = { ...stored.agentSessions, standard: id };
        await writeJsonAtomically(this.file, stored);
      }
      return id;
    });
  }

  async agentContext(projectMode: boolean, { section, query }: { section?: string; query?: string }, allowProposal = true) {
    if (section && !allowProposal) throw new EnergyError("仅管理员可以查看编辑方案中的章节。", 403, "ENERGY_ADMIN_REQUIRED");
    if (projectMode) retiredProjectMode();
    const stored = await this.read();
    const snapshot = await this.snapshot(stored);
    const { template, state, calculations, linkedValues, surveySources, projectDefaults } = allowProposal ? snapshot : publicEnergySnapshot(snapshot);
    const entries = energyOutlineEntries(template.blocks, state.outline, state.edits).filter(entry => !entry.removed);
    const chapters = entries.flatMap(entry => entry.heading ? [energyHeadingText(entry.heading)] : []);
    const found = section ? entries.findIndex(entry => entry.heading &&
      [entry.heading.number, entry.heading.title, energyHeadingText(entry.heading)].includes(section)) : -1;
    const level = found >= 0 ? entries[found]!.heading!.level : 0;
    const end = found >= 0 ? entries.findIndex((entry, index) => index > found && entry.heading && entry.heading.level <= level) : -1;
    const paragraphs = found >= 0 ? entries.slice(found, end === -1 ? undefined : end).flatMap(({ block }) =>
      block.kind === "paragraph" ? [block] : block.rows.flat(2)) : [];
    const terms = query?.normalize("NFKC").toLowerCase().split(/[,，、\s]+/u).filter(Boolean) ?? [];
    const values = { ...state.values, ...linkedValues };
    const metric = (id: string) => calculations[id]?.displayValue ?? calculations[id]?.value ?? calculations[id]?.estimate ?? null;
    const matches = template.fields.filter(field => terms.length
      ? terms.every(term => [field.id, field.label, ...(field.aliases ?? [])].join(" ").normalize("NFKC").toLowerCase().includes(term))
      : ["projectName", "projectAddress", "buildingArea", "baselineYearUsed", "solarAnnualElectricityUsedKwh"].includes(field.id));
    const fields = matches.slice(0, 36).map(({ id, label, unit }) => {
      const calc = calculations[id];
      const reference = !state.values[id]?.trim() ? projectDefaults[id] : undefined;
      return { id, label, unit, value: calc ? metric(id) : values[id]?.slice(0, 320) ?? null,
        basis: calc?.value == null ? calc?.estimateBasis : undefined,
        source: surveySources[id] ?? (reference ? "项目默认值" : undefined),
        ...(reference && { defaultBasis: reference.description, sources: reference.sources,
          requiresVerification: reference.requiresVerification }) };
    });
    const rendered = paragraphs.map(paragraph => officeChatParagraphText(paragraph, state.edits[paragraph.id])
      .replace(/\{\{field:([\w.-]+)\}\}/gu, (_, id: string) => String(calculations[id] ? metric(id) ?? "待核" : values[id] ?? "待输入")));
    const text = rendered.join("\n");
    const sources = query ? (await this.library.search(query, { limit: 5, enabledOnly: true })).map(archiveCitation) : [];
    const workflow = this.workflowState(stored).workflow;
    return { title: values.projectName || template.title, chapters, fields, sources,
      surveyVerification: { status: workflow.status,
        fieldsToCheck: workflow.fields.filter(field => field.issue).map(({ label, issue }) => ({ label, issue })),
        conflicts: workflow.conflicts.map(conflict => conflict.label),
        confirmation: "需要人工签认时，在当前对话中调用调研数据核验工具。" },
      ...(section && { section: found >= 0 ? energyHeadingText(entries[found]!.heading!) : section,
        text: text.slice(0, 9000), truncated: text.length > 9000, found: found >= 0 }) };
  }

  async syncToken(): Promise<string> {
    try {
      const file = await lstat(this.file, { bigint: true });
      return `${calculationWorkerId}:${file.ino}:${file.mtimeNs}:${file.size}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return calculationWorkerId;
      throw error;
    }
  }

  async libraryList() {
    return { items: await this.library.list() };
  }

  async databaseProjects(ctx: Pick<Context, "signal" | "assertCurrent">, administrator = false) {
    await this.migrateProjectReports(ctx);
    const { items } = await this.libraryList();
    if (administrator) items.push(...await this.proposalArchive.list());
    return { items: items.sort((a, b) => b.addedAt.localeCompare(a.addedAt) || a.name.localeCompare(b.name)) };
  }

  private async structuredSurvey(stored: StoredEnergy, id: string): Promise<StagedOfficeSurvey | undefined> {
    const saved = stored.surveyDocuments?.[id];
    if (saved) return saved;
    const batch = stored.surveyBatches?.[id];
    if (batch) return this.surveyStaging.readStructured(batch, id);
    const legacy = stored.evidence[id];
    if (legacy) return { facts: extractLabeledFacts(legacy, importFields), notes: surveyNotesFromText(legacy) };
  }

  async databaseSurveySources(query = "", limit = sourceLimit) {
    const stored = await this.read();
    const terms = query.normalize("NFKC").toLowerCase().split(/[\s,，、]+/u).filter(Boolean);
    const matches = (text: string) => terms.every(term => text.normalize("NFKC").toLowerCase().includes(term));
    const items = [];
    for (const source of stored.state.sources.slice().reverse()) {
      const data = stored.surveyDocuments?.[source.id] ??
        (source.status === "processed" ? await this.structuredSurvey(stored, source.id) : undefined);
      const wholeSource = matches(source.name);
      const facts = (data?.facts ?? []).flatMap(fact => {
        const field = currentOfficeFieldId(fact.field);
        if (!surveyInputIds.has(field)) return [];
        const { label, unit } = fieldById.get(field) ?? { label: field, unit: undefined };
        if (!wholeSource && !matches(`${source.name}\n${field}\n${label}\n${fact.value}\n${fact.reference ?? ""}`)) return [];
        return [{ ...fact, field, label, unit }];
      });
      const notes = (data?.notes ?? []).filter(note => wholeSource || matches(note));
      if (wholeSource || facts.length || notes.length) {
        items.push({ ...source, facts: terms.length ? facts.slice(0, 30) : facts, notes });
        if (items.length >= limit) break;
      }
    }
    return { items };
  }

  async librarySearch(query: string, administrator = false, enabledOnly = false) {
    const text = checkedText(query, "检索词", 300);
    const options = { limit: 24, enabledOnly };
    const hits = await this.library.search(text, options);
    if (administrator) hits.push(...await this.proposalArchive.search(text, options));
    return { results: hits.slice(0, 24).map(hit => ({ ...hit, text: hit.text.slice(0, 800) })) };
  }

  async libraryAsset(id: string, kind: string, administrator = false) {
    if (kind !== "original" && kind !== "markdown") throw new EnergyError("请选择原件或 Markdown。");
    const file = await this.library.asset(id, kind) ?? (administrator ? await this.proposalArchive.asset(id, kind) : undefined);
    if (!file) throw new EnergyError("项目库资料不存在。", 404);
    return file;
  }

  async libraryRemove(id: unknown, ctx: Context, administrator = false) {
    const key = checkedText(id, "资料编号", 64);
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    if (!await this.library.delete(key) && !(administrator && await this.proposalArchive.delete(key))) throw new EnergyError("项目库资料不存在。", 404);
    return administrator ? this.databaseProjects(ctx, true) : this.libraryList();
  }

  async libraryToggle(body: Body, ctx: Context, administrator = false) {
    const id = checkedText(body.id, "资料编号", 64);
    if (typeof body.enabled !== "boolean") throw new EnergyError("请选择是否启用该资料。");
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    if (!await this.library.setEnabled(id, body.enabled) && !(administrator && await this.proposalArchive.setEnabled(id, body.enabled))) {
      throw new EnergyError("项目库资料不存在。", 404);
    }
    return administrator ? this.databaseProjects(ctx, true) : this.libraryList();
  }

  private async archiveLibraryFile(file: SourceUpload, ctx: Context) {
    const existing = await this.library.get(officeLibraryId(file.bytes));
    if (existing?.sectionCount && !existing.warnings?.length) return existing;
    const result = await extractOfficeLibraryDocument(file, ctx.signal, {
      ocr: async (pages, signal, extension = ".png") => {
        const text: string[] = [];
        for (const page of pages) {
          signal.throwIfAborted();
          text.push(await readEnergyImage(page, extension, this.workspace, signal));
        }
        return text;
      },
    });
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    return this.library.add({ ...file, ...result, matchFields: text => [...new Set(factsAtLibrarySection(text).map(fact => fact.field))] }, ctx.signal);
  }

  async libraryAdd(body: Body, ctx: Context) {
    const files = checkedUploads(body.files, false);
    const errors: { name: string; detail: string }[] = [];
    for (const file of files) {
      try { await this.archiveLibraryFile(file, ctx); }
      catch (error) {
        ctx.signal.throwIfAborted();
        if (typeof (error as { status?: unknown })?.status === "number") throw error;
        errors.push({ name: file.name, detail: error instanceof Error ? error.message.slice(0, 220) : "资料归档失败。" });
      }
    }
    return { ...await this.libraryList(), errors };
  }

  async libraryGraph(body: Body, projectMode = false, allowProposal = true) {
    if (projectMode) retiredProjectMode();
    const id = checkedText(body.formulaId, "公式编号", 80);
    const { state, provenance } = await this.read();
    const values = !allowProposal ? surveyValues(state.values)
      : body.values === undefined ? state.values : checkedMap(body.values, fieldById, "字段", 3000);
    const finance = allowProposal && body.financeValues !== undefined ? checkedMap(body.financeValues, financeFields, "测算参数", 3000) : state.financeValues;
    if (allowProposal) validateProposalInputs(values, state.values);
    const dependencies = new Map<string, Set<string>>();
    const { calculations, linkedValues, projectDefaults } = allowProposal ? evaluateEnergy(values, finance, dependencies) : evaluateSurvey(values, dependencies);
    const formula = calculations[id];
    if (!formula || !dependencies.has(id)) throw new EnergyError("未找到该公式。", 404);
    const parameters = new Map<string, string[]>();
    function visit(node: string, via: string[], active: ReadonlySet<string>) {
      if (active.has(node)) return;
      const inputs = dependencies.get(node);
      if (inputs) {
        for (const input of inputs) visit(input, node === id ? via : [...via, calculations[node]?.label ?? fieldById.get(node)?.label ?? node], new Set([...active, node]));
      } else if (fieldById.get(node)?.classification === "input" && !parameters.has(node)) parameters.set(node, via);
    }
    visit(id, [], new Set());
    const keys = [...parameters.keys()];
    const legacyBillKeys = [...annualBillUsageAliases].flatMap(([old, current]) => parameters.has(current) ? [old] : []);
    const hits = await this.library.fieldSources([...keys, ...legacyBillKeys], 120);
    const facts = hits.map(hit => ({ hit, facts: factsAtLibrarySection(hit.text) }));
    return { formula: { id, ...formula }, parameters: keys.map(key => {
      const field = fieldById.get(key)!;
      const value = linkedValues[key] ?? values[key] ?? "";
      const sources = value ? facts.filter(({ facts }) => facts.some(fact => fact.field === key && equivalent(fact.value, value)))
        .slice(0, 4).map(({ hit }) => ({ ...hit, text: hit.text.slice(0, 600) })) : [];
      return { id: key, label: field.label, unit: field.unit, value, via: parameters.get(key),
        provenance: projectDefaults[key] && !values[key]?.trim() ? "默认值" : values[key] === state.values[key] ? provenance[key] : undefined, sources };
    }) };
  }

  async calculate(body: Body, projectMode = false) {
    if (projectMode) retiredProjectMode();
    const values = checkedMap(body.values, fieldById, "字段", 3000);
    if (Object.keys(values).some(id => fieldById.get(id)?.classification === "calculated")) {
      validateProposalInputs(values, (await this.read()).state.values);
    }
    const financeValues = body.financeValues === undefined ? {} : checkedMap(body.financeValues, financeFields, "测算参数", 3000);
    return evaluateEnergy(values, financeValues);
  }

  calculateSurvey(body: Body) {
    const values = checkedMap(body.values, surveyWritableFields, "调研字段", 3000);
    return evaluateSurvey(values);
  }

  private setValues(stored: StoredEnergy, values: Record<string, string>): void {
    const { state, provenance } = stored;
    validateProposalInputs(values, state.values);
    for (const key of new Set([...Object.keys(values), ...Object.keys(state.values)])) {
      if (values[key] === state.values[key]) continue;
      state.savedAt = null;
      if (values[key]?.trim()) provenance[key] = "手动填写";
      else delete provenance[key];
    }
    state.values = values;
  }

  private draftInput(stored: StoredEnergy, body: Body): void {
    const { state } = stored;
    if (body.outline !== undefined) {
      const outline = validateEnergyOutline(body.outline, officeTemplate);
      if (JSON.stringify(outline) !== JSON.stringify(state.outline ?? { added: [], removed: [] })) state.savedAt = null;
      state.outline = outline;
    }
    if (body.financeValues !== undefined) {
      const inputs = checkedMap(body.financeValues, financeFields, "测算参数", 3000);
      if (differentValues(inputs, state.financeValues ?? {})) state.savedAt = null;
      state.financeValues = inputs;
    }
    if (body.values !== undefined) this.setValues(stored, checkedMap(body.values, fieldById, "字段", 3000));
    if (body.edits !== undefined) {
      const edits = checkedEdits(body.edits, state.outline);
      if (Object.keys(edits).length !== Object.keys(state.edits).length ||
          Object.entries(edits).some(([id, edit]) => JSON.stringify(edit) !== JSON.stringify(state.edits[id]))) state.savedAt = null;
      state.edits = edits;
    }
    if (body.imageCaptions !== undefined) {
      const ids = new Map(state.exhibits.filter(item => item.kind === "image").map(item => [item.id, true]));
      const captions = checkedMap(body.imageCaptions, ids, "图签", 250);
      for (const exhibit of state.exhibits) {
        const caption = captions[exhibit.id]?.trim();
        if (caption && caption !== exhibit.title) {
          exhibit.title = caption;
          state.savedAt = null;
        }
      }
    }
  }

  private checkRevision(value: unknown, current: number): void {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value !== current) throw new EnergyError("方案已在其他页面更新，请加载最新版本后重试。", 409, "ENERGY_REVISION");
  }

  private async rainwater(action: string, body: Body, ctx: Context): Promise<EnergySnapshot> {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { state } = stored;
      const snapshot = () => this.snapshot(stored);
      const previous = state.rainwater;
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (action === "chat" || body.op === "start") {
        this.checkRevision(body.revision, state.revision);
        if (previous?.result) {
          const result = previous.result;
          appendMessage(state, "assistant", result.status === "feasible"
            ? `雨水回用测算结果：${result.city}，预计年回用 ${result.annualReuseM3.toFixed(2)} m³，设备 ${result.units} 套，投资 ${result.investment.toFixed(2)} 元。`
            : `雨水回用测算结果：${result.city}，最高年回用 ${result.maxAnnualReuseM3.toFixed(2)} m³，距目标还差 ${result.shortfallM3.toFixed(2)} m³。`);
        }
        appendMessage(state, "user", action === "chat" ? checkedText(body.message, "对话内容", 8000) : RAINWATER_TOOL_REQUEST);
        state.rainwater = rainwaterStart(await snapshot());
      } else {
        const revision = body.rainwaterRevision ?? body.revision;
        if (previous?.status === "done" && body.op === "confirm" && body.id === previous.id && revision === previous.revision - 1) {
          return { ...await snapshot(), chatMode: "query" };
        }
        if (!previous || body.id !== previous.id || revision !== previous.revision) {
          throw new EnergyError("雨水回用参数卡已更新，请打开当前任务中的最新卡片。", 409, "ENERGY_RAINWATER_REVISION");
        }
        if (previous.status !== "choose" && previous.status !== "review") {
          throw new EnergyError("该次雨水回用测算已结束，请重新发起。", 409, "ENERGY_RAINWATER_CLOSED");
        }
        if (body.op === "review") {
          state.rainwater = reviewRainwaterOperation(previous, body.inputs, state.values);
        } else if (body.op === "edit" && previous.status === "review") {
          state.rainwater = { ...previous, status: "choose", revision: previous.revision + 1 };
        } else if (body.op === "cancel") {
          state.rainwater = { ...previous, status: "cancelled", revision: previous.revision + 1 };
        } else if (body.op === "confirm" && previous.status === "review" && body.inputs === undefined) {
          try {
            const inputs = reviewRainwaterInputs(previous.inputs, { requireProjectInputs: previous.projectInputsRequired });
            const locality = projectRainfallLocality(inputs.city);
            const rainfall = inputs.mode === "simulated" ? await this.rainfall.read({ ...inputs,
              ...(locality && { city: locality, exactLocation: true }) }, ctx.signal) : undefined;
            const result = calculateRainwater(inputs, rainfall);
            state.rainwater = { ...previous, status: "done", revision: previous.revision + 1, result };
          } catch (error) {
            ctx.signal.throwIfAborted();
            throw new EnergyError(error instanceof Error ? error.message : "雨水回用测算失败。", 400, "ENERGY_RAINWATER_CALCULATION");
          }
        } else throw new EnergyError("请先在卡片中复核参数，再确认执行测算。", 400, "ENERGY_RAINWATER_CONFIRM");
      }
      ctx.signal.throwIfAborted();
      await ctx.assertCurrent();
      state.revision++;
      await writeJsonAtomically(this.file, stored);
      return { ...await snapshot(), chatMode: "query" };
    });
  }

  private async waterSaving(action: string, body: Body, ctx: Context): Promise<EnergySnapshot> {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { state } = stored;
      const snapshot = () => this.snapshot(stored);
      const previous = state.waterSaving;
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (action === "chat" || body.op === "start") {
        this.checkRevision(body.revision, state.revision);
        if (previous?.result) {
          const result = previous.result;
          appendMessage(state, "assistant", result.status === "optimal"
            ? `节水改造比选完成，预计年节水 ${result.annualSavingM3.toFixed(2)} m³，最低投资 ${result.investment.toFixed(2)} 元。`
            : `节水改造比选完成，最高年节水 ${result.annualSavingM3.toFixed(2)} m³，距目标还差 ${result.shortfallM3.toFixed(2)} m³。`);
        }
        appendMessage(state, "user", action === "chat" ? checkedText(body.message, "对话内容", 8000) : WATER_SAVING_TOOL_REQUEST);
        state.waterSaving = waterSavingStart(await snapshot());
      } else {
        const revision = body.waterSavingRevision;
        const confirmed = body.op === "confirm" && body.inputs === undefined && body.useDefaults === undefined;
        if (previous?.status === "done" && confirmed && body.id === previous.id && revision === previous.revision - 1) {
          return { ...await snapshot(), chatMode: "query" };
        }
        if (!previous || body.id !== previous.id || revision !== previous.revision) {
          throw new EnergyError("节水改造参数卡已更新，请打开当前任务中的最新卡片。", 409, "ENERGY_WATER_SAVING_REVISION");
        }
        const { result: _result, preview: _preview, ...parameters } = previous;
        if (body.op === "restart" && (previous.status === "done" || previous.status === "cancelled")) {
          const previousResult = previousEnergyMeasurement(previous);
          state.waterSaving = { ...parameters, status: "choose", revision: previous.revision + 1, ...(previousResult && { previousResult }) };
        } else if (previous.status !== "choose" && previous.status !== "review") {
          throw new EnergyError("该次节水改造比选已结束，请重新发起。", 409, "ENERGY_WATER_SAVING_CLOSED");
        } else if (body.op === "review") {
          state.waterSaving = reviewWaterSavingOperation(previous, body);
        } else if (body.op === "edit" && previous.status === "review") {
          state.waterSaving = { ...parameters, status: "choose", revision: previous.revision + 1 };
        } else if (body.op === "cancel") {
          state.waterSaving = { ...parameters, status: "cancelled", revision: previous.revision + 1 };
        } else if (confirmed && previous.status === "review") {
          try {
            const result = await calculateWaterSaving(reviewWaterSavingInputs(previous.inputs), ctx.signal);
            state.waterSaving = { ...previous, status: "done", revision: previous.revision + 1, result };
          } catch (error) {
            ctx.signal.throwIfAborted();
            throw new EnergyError(error instanceof Error ? error.message : "节水改造比选失败。", 500, "ENERGY_WATER_SAVING_CALCULATION");
          }
        } else throw new EnergyError("请先在卡片中复核参数，再点击确认并求解。", 400, "ENERGY_WATER_SAVING_CONFIRM");
      }
      ctx.signal.throwIfAborted();
      await ctx.assertCurrent();
      state.revision++;
      await writeJsonAtomically(this.file, stored);
      return { ...await snapshot(), chatMode: "query" };
    });
  }

  private async runReviewedMeasurement<Draft extends object, Input extends Draft, Result, Preview>(
    action: string, body: Body, ctx: Context, tool: ReviewedTool<Draft, Input, Result, Preview>,
  ): Promise<EnergySnapshot> {
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const { state } = stored;
      const previous = tool.get(state);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (action === "chat" || body.op === "start") {
        this.checkRevision(body.revision, state.revision);
        const message = action === "chat" ? checkedText(body.message, "对话内容", 8000) : tool.command;
        appendMessage(state, "user", message);
        tool.set(state, tool.start(await this.snapshot(stored)));
      } else {
        const revision = body[tool.revisionField];
        const confirmed = body.op === "confirm" && body.inputs === undefined;
        if (previous?.status === "done" && confirmed && body.id === previous.id && revision === previous.revision - 1) {
          return { ...await this.snapshot(stored), chatMode: "query" };
        }
        if (!previous || previous.id !== body.id || previous.revision !== revision) {
          throw new EnergyError(`${tool.title}参数卡已更新，请打开当前任务中的最新卡片。`, 409, `${tool.errorPrefix}_REVISION`);
        }
        const { result: _result, preview: _preview, ...parameters } = previous;
        const next = { ...parameters, revision: previous.revision + 1 };
        if (body.op === "restart" && (previous.status === "done" || previous.status === "cancelled")) {
          const previousResult = previousEnergyMeasurement(previous);
          tool.set(state, { ...next, status: "choose", ...(previousResult && { previousResult }) });
        } else if (previous.status !== "choose" && previous.status !== "review") {
          throw new EnergyError(`该次${tool.title}已结束，请重新发起。`, 409, `${tool.errorPrefix}_CLOSED`);
        } else if (body.op === "review") {
          try {
            const inputs = tool.review(body.inputs);
            const sources = Object.fromEntries(Object.entries(inputs).map(([key, val]) => [
              key, isDeepStrictEqual(val, previous.inputs[key as keyof Draft]) ? previous.sources[key] ?? "本次输入" : "本次输入",
            ]));
            tool.set(state, { ...next, inputs, sources, status: "review", preview: tool.preview(inputs) });
          } catch (error) {
            throw new EnergyError(error instanceof Error ? error.message : `${tool.title}参数无效。`, 400, `${tool.errorPrefix}_INPUT`);
          }
        } else if (body.op === "edit" && previous.status === "review") {
          tool.set(state, { ...next, status: "choose" });
        } else if (body.op === "cancel") {
          tool.set(state, { ...next, status: "cancelled" });
        } else if (confirmed && previous.status === "review") {
          try {
            const inputs = tool.review(previous.inputs);
            const result = await tool.calculate(inputs, ctx.signal);
            tool.set(state, { ...next, inputs, status: "done", result });
          } catch (error) {
            ctx.signal.throwIfAborted();
            throw new EnergyError(error instanceof Error ? error.message : `${tool.title}测算失败。`, 500, `${tool.errorPrefix}_CALCULATION`);
          }
        } else throw new EnergyError(`请先复核${tool.title}参数，再确认测算。`, 400, `${tool.errorPrefix}_CONFIRM`);
      }
      ctx.signal.throwIfAborted();
      await ctx.assertCurrent();
      state.revision++;
      await writeJsonAtomically(this.file, stored);
      return { ...await this.snapshot(stored), chatMode: "query" };
    });
  }

  async mutate(action: string, body: Body, ctx: Context, projectMode = false): Promise<EnergySnapshot> {
    if (projectMode || action === "project-plan" || action === "project-generate" || action === "chat" && body.quick !== undefined) retiredProjectMode();
    if (action === "water-saving" || action === "chat" && isWaterSavingToolRequest(body.message)) {
      return this.waterSaving(action, body, ctx);
    }
    if (action === "rainwater" || action === "chat" && isRainwaterToolRequest(body.message)) {
      return this.rainwater(action, body, ctx);
    }
    if (action === "lighting-optimization" || action === "chat" && isLightingOptimizationToolRequest(body.message)) {
      return this.runReviewedMeasurement(action, body, ctx, lightingOptimizationTool);
    }
    if (action === "monitoring-platform" || action === "chat" && isMonitoringPlatformToolRequest(body.message)) {
      return this.runReviewedMeasurement(action, body, ctx, monitoringPlatformTool);
    }
    if (action === "solar-pv" || action === "chat" && isSolarPvToolRequest(body.message)) {
      return this.runReviewedMeasurement(action, body, ctx, solarPvTool);
    }
    if (action === "transformer-efficiency" || action === "chat" && isTransformerEfficiencyToolRequest(body.message)) {
      return this.runReviewedMeasurement(action, body, ctx, transformerEfficiencyTool);
    }
    const stored = await this.read();
    const { state } = stored;
    this.checkRevision(body.revision, state.revision);
    const message = action === "chat" ? checkedText(body.message, "对话内容", 8000) : "";
    const requestedMode = message ? officeChatMode(message) : undefined;
    const online = message && isOfficeSurveySearchRequest(message);
    const chatMode = online && requestedMode !== "report" ? "survey-search" : requestedMode;
    const fillFromSearch = /补齐|补全|补填|填入|填写|回填|写入|更新|补充到/u.test(message);
    const queryOnly = /(?:只|仅)(?:需|做)?(?:联网|上网)?(?:查|搜索|查询|看)|只读|(?:不要|无需|先别|不用)(?:修改|补齐|补全|填写|填入|回填)/u.test(message);
    const readOnly = chatMode === "query" || chatMode === "survey-search" && (!fillFromSearch || queryOnly);
    const working = readOnly ? structuredClone(stored) : stored;
    const previousValues = state.surveySavedAt ? { ...state.values } : undefined;
    if (action === "survey-save" && body.values !== undefined) {
      const values = checkedMap(body.values, surveyWritableFields, "调研字段", 3000);
      const retained = Object.fromEntries(Object.entries(state.values).filter(([id]) => !surveyInputIds.has(id)));
      this.setValues(working, { ...retained, ...values });
    } else if (action !== "survey-save" && action !== "survey-clear") {
      this.draftInput(working, body);
    }
    const staged = new Map<string, Buffer>();
    const files = action === "import" ? checkedUploads(body.files, false) : undefined;
    const progress = files ? this.startImport(body.importId, files) : undefined;
    const chatProgress = chatMode ? this.startChat(body.chatId, chatMode) : undefined;
    const previousBatches = new Set(Object.values(stored.surveyBatches ?? {}));
    let batch: string | undefined;
    let committed = false;
    try {
      switch (action) {
        case "save": if (body.confirm === true) state.savedAt = new Date().toISOString(); break;
        case "survey-save": state.surveySavedAt = new Date().toISOString(); break;
        case "survey-clear": {
          for (const id of surveyInputIds) {
            if (Object.hasOwn(state.values, id)) state.savedAt = null;
            delete state.values[id];
            delete stored.provenance[id];
          }
          state.conflicts = state.conflicts.filter(conflict => !surveyInputIds.has(conflict.field));
          delete state.surveySavedAt;
          break;
        }
        case "import": {
          batch = await this.surveyStaging.begin();
          await this.import(stored, files!, batch, ctx, progress!, body.archiveToLibrary === true);
          break;
        }
        case "media": {
          const after = anchor(state, body.after);
          for (const file of checkedUploads(body.files, true)) state.exhibits.push(this.image(after, path.parse(file.name).name, file.mimeType as EnergyImage["mimeType"], file.bytes, staged));
          state.savedAt = null;
          break;
        }
        case "visualize": await this.visualize(state, body, ctx); break;
        case "chat": {
          const after = typeof body.after === "string" ? body.after : undefined;
          if (chatMode === "survey-search") {
            const lookup = await this.lookupSurvey(working, message, ctx, chatProgress, !readOnly);
            appendMessage(state, "user", message);
            appendMessage(state, "assistant", lookup.reply, lookup.links);
            break;
          }
          const lookup = online ? await this.lookupSurvey(working, message, ctx, chatProgress, fillFromSearch && !queryOnly) : undefined;
          const reply = await this.chat(working, message, chatMode!, after, ctx, staged, chatProgress);
          appendMessage(state, "user", message, undefined, true);
          appendMessage(state, "assistant", lookup ? `${reply}\n\n${lookup.reply}` : reply, lookup?.links, true);
          break;
        }
        case "product": await this.addProduct(state, anchor(state, body.after), body.productId, staged); break;
        case "resolve": this.resolve(stored, body); break;
        case "remove-exhibit": {
          const id = checkedText(body.id, "插入内容", 80);
          state.exhibits = state.exhibits.filter(item => item.id !== id);
          state.savedAt = null;
          break;
        }
        default: throw new EnergyError("未知的方案操作。", 404);
      }
      if (action !== "survey-save" && previousValues && differentValues(previousValues, state.values)) delete state.surveySavedAt;
      if (state.exhibits.length > exhibitLimit) throw new EnergyError("方案的图片和图表数量已达上限。请移除不需要的内容后重试。");
      progress?.({ phase: "applying" });
      chatProgress?.({ phase: "applying" });
      ctx.signal.throwIfAborted();
      await withFileTransaction(this.file, async () => {
        this.checkRevision(body.revision, (await this.read()).state.revision);
        await ctx.assertCurrent();
        ctx.signal.throwIfAborted();
        await this.writeImages(staged);
        ctx.signal.throwIfAborted();
        if (chatMode === "report") {
          const file = await this.proposalDocument(state, "docx", ctx.signal);
          await this.archiveGeneratedReport(this.proposalArchive, { ...file, name: file.filename }, state.values.projectName, ctx);
        }
        state.revision++;
        await writeJsonAtomically(this.file, stored);
      });
      committed = true;
      progress?.({ phase: "completed" });
      const snapshot = await this.snapshot(stored);
      return chatMode ? { ...snapshot, chatMode: readOnly ? "query" : chatMode } : snapshot;
    } finally {
      if (!committed) progress?.({ phase: "failed" });
      const retained = new Set(Object.values(stored.surveyBatches ?? {}));
      const obsolete = committed ? [...previousBatches, ...(batch ? [batch] : [])].filter(id => !retained.has(id)) : batch ? [batch] : [];
      await Promise.all(obsolete.map(id => this.surveyStaging.remove(id).catch(() => {
        console.warn("未能清理办公楼调研资料的临时批次目录。");
      })));
      chatProgress?.({ phase: committed ? "completed" : "failed" });
    }
  }

  private async writeImages(staged: Map<string, Buffer>): Promise<void> {
    if (!staged.size) return;
    await mkdir(path.join(this.folder, "images"), { recursive: true, mode: 0o700 });
    for (const [id, bytes] of staged) {
      await writeFile(this.imagePath(id), bytes, { mode: 0o600, flag: "wx" }).catch(async error => {
        if (error.code !== "EEXIST" || !(await readFile(this.imagePath(id))).equals(bytes)) throw error;
      });
    }
  }

  private imagePath(id: string): string {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new EnergyError("图片不存在。", 404);
    return path.join(this.folder, "images", id);
  }

  private image(after: string, title: string, mimeType: EnergyImage["mimeType"], bytes: Buffer, staged: Map<string, Buffer>): EnergyImage {
    const assetId = createHash("sha256").update(bytes).digest("hex");
    staged.set(assetId, bytes);
    return { id: randomUUID(), after, title, kind: "image", mimeType, assetId };
  }

  private async addProduct(state: EnergyState, after: string, productId: unknown, staged: Map<string, Buffer>): Promise<void> {
    const product = (await this.products.list()).items.find(item => item.id === productId);
    if (!product) throw new EnergyError("请从产品库选择产品。");
    if (product.image) {
      const bytes = await readFile(path.join(this.webRoot, product.image.slice(1)));
      state.exhibits.push(this.image(after, `${product.id} ${product.type}（类型示意）`, "image/jpeg", bytes, staged));
    }
    const market = product.marketReference;
    const marketRows = market ? [[market.userAdjusted ? "用户调整单价" : "推荐参考单价", `${market.price} ${market.unit}`],
      ["报价口径", market.pricingBasis], ...market.quotes.map(({ label, url }) => ["报价依据", `${label} ${url}`])] : [];
    state.exhibits.push({
      id: randomUUID(), after, kind: "table", title: `${product.id} ${product.type}`,
      columns: ["参数", "规格"], rows: [...product.parameters.map(item => [item.label, item.value]), ["适用范围", product.usage],
        ...(product.referenceOnly ? [["采用口径", "选型或估价参考，须按项目确认"]] : []), ...marketRows, ["来源", product.source]],
    });
    state.savedAt = null;
  }

  async imageAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const filename = this.imagePath(id);
    const { state } = await this.read();
    const match = state.exhibits.find((figure): figure is EnergyImage => figure.kind === "image" && figure.assetId === id);
    if (!match) throw new EnergyError("图片不存在。", 404);
    return { bytes: await readFile(filename), mimeType: match.mimeType };
  }

  async export(format: string, signal: AbortSignal, subject: "proposal" | "finance" = "proposal", projectMode = false) {
    if (projectMode) retiredProjectMode();
    if (format !== "doc" && format !== "docx" && format !== "pdf") throw new EnergyError("请选择 Word 或 PDF 格式。");
    const { state } = await this.read();
    if (!state.savedAt) throw new EnergyError("请先确认保存当前内容。", 409, "ENERGY_NOT_SAVED");
    if (subject === "finance") {
      const { finance } = evaluateEnergy(state.values, state.financeValues);
      return exportEnergyFinance(finance, { projectName: state.values.projectName, format, signal });
    }
    return this.proposalDocument(state, format, signal);
  }

  private proposalDocument(state: EnergyState, format: "doc" | "docx" | "pdf", signal: AbortSignal) {
    const { calculations, finance, linkedValues } = evaluateEnergy(state.values, state.financeValues);
    const templatePath = path.join(this.webRoot, "energy", "office-template.docx");
    const loadImage = (id: string) => readFile(this.imagePath(id));
    return exportEnergyProposal({ templatePath, template: officeTemplate,
      state: { ...state, values: { ...state.values, ...linkedValues } }, calculations, finance, loadImage, signal }, format);
  }

  private async extract(file: SourceUpload, signal: AbortSignal): Promise<EnergySourceContent> {
    if (file.kind === "audio") return { text: await transcribeEnergyAudio(file, signal) };
    if (file.kind === "image") return { text: await readEnergyImage(file.bytes, file.extension === ".png" ? ".png" : ".jpg", this.workspace, signal) };
    if (file.extension !== ".pdf") return extractEnergySourceContent(file, signal);
    const readText = async () => {
      const text = await extractEnergySource(file, signal).catch(() => "");
      signal.throwIfAborted();
      return text;
    };
    const plain = auditReportName.test(file.name) ? undefined : await readText();
    if (plain && plain.trim().length > 40 && !auditReportName.test(plain.slice(0, 4_500)) && !locateAuditReportSections(plain).length) {
      return { text: plain };
    }
    const markdown = await readAuditPdfMarkdown(file.bytes, signal);
    if (markdown) return { text: markdown };
    const text = plain ?? await readText();
    if (text.trim().length > 40) return { text };
    const pages = await rasterizeEnergyPdf(file.bytes, signal);
    const result = [];
    for (const [index, page] of pages.entries()) result.push(`第 ${index + 1} 页\n${await readEnergyImage(page, ".png", this.workspace, signal)}`);
    return { text: result.join("\n\n") };
  }

  private recordFacts(stored: StoredEnergy, facts: EnergyFact[], filename: string): number {
    const { state, provenance } = stored;
    let applied = 0;
    for (const { field: input, value, reference } of facts) {
      const source = reference ? `${filename}（${reference}）` : filename;
      const field = currentOfficeFieldId(input);
      const existing = state.values[field]?.trim();
      if (!existing) {
        state.values[field] = value;
        provenance[field] = source;
        state.savedAt = null;
        applied++;
        continue;
      }
      if (equivalent(existing, value)) continue;
      const conflict = state.conflicts.find(item => item.field === field && item.resolved === undefined);
      const option: EnergyOption = { value, source };
      if (conflict) {
        if (!conflict.options.some(item => equivalent(item.value, value)) && conflict.options.length < 10) conflict.options.push(option);
      } else if (state.conflicts.length < 250 && !state.conflicts.some(item => item.field === field && equivalent(item.resolved ?? "", existing) && item.options.some(item => equivalent(item.value, value)))) {
        state.conflicts.push({ id: randomUUID(), field, label: fieldById.get(field)?.label || field, options: [{ value: existing, source: provenance[field] || "当前方案" }, option] });
      }
    }
    return applied;
  }

  private resolve(stored: StoredEnergy, body: Body): void {
    const { state, provenance } = stored;
    const conflict = state.conflicts.find(item => item.id === body.conflictId && item.resolved === undefined);
    const option = conflict?.options.find(item => item.value === body.value);
    if (!conflict || !option) throw new EnergyError("这条资料冲突已处理或选项无效。", 409);
    conflict.resolved = option.value;
    state.values[conflict.field] = option.value;
    provenance[conflict.field] = option.source;
    state.savedAt = null;
    appendMessage(state, "assistant", `已采用「${conflict.label}」：${option.value}。`);
  }

  private async import(stored: StoredEnergy, files: SourceUpload[], batch: string, ctx: Context, progress: ImportProgressUpdate, archive: boolean): Promise<void> {
    const { state } = stored;
    const surveyBatches = stored.surveyBatches ??= {};
    const surveyDocuments = stored.surveyDocuments ??= {};
    if (state.sources.length + files.length > sourceLimit) throw new EnergyError("当前方案可保留最多 60 份调研资料。");
    appendMessage(state, "user", `导入调研资料：${files.map(file => file.name).join("、")}`);
    let filled = 0;
    let modelBudget: AbortSignal | undefined;
    let ask = ctx.ask;
    const outcomes: EnergySource[] = [];
    const archiveMessages: string[] = [];
    for (const [index, file] of files.entries()) {
      ctx.signal.throwIfAborted();
      progress({ phase: "reading", fileIndex: index + 1, fileName: file.name, completedFiles: index,
        model: undefined, modelLocal: undefined, modelTimeoutMs: undefined, chunksDone: undefined, chunksTotal: undefined });
      const id = createHash("sha256").update(file.bytes).digest("hex");
      let archivedToLibrary = false;
      if (archive) {
        try {
          const item = await this.archiveLibraryFile(file, ctx);
          archivedToLibrary = true;
          archiveMessages.push(`${file.name}已加入项目库。${item.warnings?.length ? ` ${item.warnings.join(" ")}` : ""}`);
        } catch (error) {
          ctx.signal.throwIfAborted();
          if (typeof (error as { status?: unknown })?.status === "number") throw error;
          archiveMessages.push(`${file.name}暂未归档，调研提取继续进行。`);
        }
      }
      const prior = state.sources.find(item => item.id === id);
      const cached = prior?.status === "processed" && !prior.detail ? await this.structuredSurvey(stored, id) : undefined;
      if (prior && cached) {
        surveyDocuments[id] = cached;
        if (!surveyBatches[id]) {
          await this.surveyStaging.writeStructured(batch, id, cached);
          surveyBatches[id] = batch;
        }
        if (archivedToLibrary) prior.archivedToLibrary = true;
        else if (!archive && prior.archivedToLibrary && !await this.library.get(id)) delete prior.archivedToLibrary;
        const missing = cached.facts.filter(fact => !state.values[currentOfficeFieldId(fact.field)]?.trim());
        filled += this.recordFacts(stored, missing, prior.name);
        progress({ completedFiles: index + 1, filled });
        continue;
      }
      const source: EnergySource = { id, name: file.name, kind: file.kind, status: "processed", ...(archivedToLibrary ? { archivedToLibrary: true } : {}) };
      try {
        const { text: extracted, officeSurveyText } = await this.extract(file, ctx.signal);
        const officeSurvey = officeSurveyText !== undefined;
        const text = officeSurveyText ?? stripSurveyInstructions(extracted).trim();
        if (!text) throw new EnergyError("未找到已填写的调研内容，请填写后重新上传。");
        const auditSections = !officeSurvey && (file.extension === ".pdf" || file.extension === ".md")
          ? locateAuditReportSections(text, { knownAudit: auditReportName.test(file.name) }) : [];
        const boundedAudit = auditSections.length ? boundAuditSections(auditSections) : [];
        const auditText = boundedAudit.map(section => section.markdown).join("\n\n");
        await this.surveyStaging.writeText(batch, id, officeSurvey ? text : auditText || text.slice(0, surveyEvidenceLimit));
        const bounded = await this.surveyStaging.readText(batch, id);
        const { facts, skipped = 0 } = officeSurvey ? extractOfficeSurveyFacts(bounded, importFields)
          : { facts: auditSections.length ? [] : extractLabeledFacts(bounded, importFields) };
        const notes: string[] = [];
        const details: string[] = [];
        const model = ctx.importModel;
        if (!officeSurvey && model && !modelBudget) {
          modelBudget = AbortSignal.timeout(model.timeoutMs);
          ask = model.ask(AbortSignal.any([ctx.signal, modelBudget]));
        }
        const chunks = boundedAudit.length ? boundedAudit.flatMap(section => surveyModelChunks(section.markdown, section.heading))
          : !officeSurvey && ask ? surveyModelChunks(bounded) : [];
        let completedChunks = 0;
        if (officeSurvey) {
          if (!facts.length) throw new EnergyError("未找到可回填的字段，请核对表中的数据项、填写值和单位。旧版表格还需核对字段编号。");
          if (skipped) details.push(`已跳过 ${skipped} 条无法匹配字段或核对值和单位的记录。`);
        } else if (ask) {
          const chunksTotal = chunks.length;
          for (const chunk of chunks) {
            if (modelBudget?.aborted) break;
            progress({ phase: "model", model: model?.label, modelLocal: model?.local, modelTimeoutMs: model?.timeoutMs,
              chunksDone: completedChunks, chunksTotal });
            try {
              const result = await extractModelSurvey(ask, chunk.text, importFields, chunk.heading);
              facts.push(...result.facts);
              notes.push(...result.notes);
              progress({ chunksDone: ++completedChunks });
            } catch {
              ctx.signal.throwIfAborted();
              if (!modelBudget?.aborted) details.push("部分内容未完成模型提取，已保留可识别的资料。");
              break;
            }
          }
          if (modelBudget?.aborted) details.push("模型提取超时，已保留可识别的资料。");
        }
        if (boundedAudit.length) {
          for (const chunk of chunks.slice(completedChunks)) facts.push(...extractLabeledFacts(chunk.text, importFields, chunk.heading));
          if (ask && completedChunks === chunks.length && !facts.length) details.push("模型未提取到带可核验原文的审计字段。");
          if (boundedAudit.some((section, index) => section.markdown.length < auditSections[index]!.markdown.length)) {
            details.push("审计报告的部分章节超过提取字数上限，可将这些章节单独上传。");
          }
        } else if (text.length > bounded.length) details.push("已处理前 60,000 字。其余内容可分段上传。");
        if (!officeSurvey && !ask && !facts.length) details.push("未找到已填写的标准字段，可配置主模型后重新提取。");
        ctx.signal.throwIfAborted();
        const data = { facts: [...new Map(facts.map(fact => [JSON.stringify(fact), fact])).values()],
          notes: officeSurvey ? [] : [...new Set(notes.length ? notes : surveyNotesFromText(bounded))].slice(0, 48) };
        await this.surveyStaging.writeStructured(batch, id, data);
        surveyDocuments[id] = data;
        surveyBatches[id] = batch;
        delete stored.evidence[id];
        filled += this.recordFacts(stored, facts, file.name);
        if (details.length) source.detail = details.join(" ");
      } catch (error) {
        ctx.signal.throwIfAborted();
        source.status = "failed";
        source.detail = error instanceof EnergyError || (error instanceof Error && /^(?:音频|语音|未读取|No Qwen|PDF|Word|文字|文档)/.test(error.message)) ? (error as Error).message.slice(0, 250) : "文件暂时无法提取，请检查辅助服务或文件格式。";
      }
      outcomes.push(source);
      state.sources = [...state.sources.filter(item => item.id !== id), source];
      progress({ completedFiles: index + 1, filled });
    }
    const conflicts = state.conflicts.filter(item => item.resolved === undefined).length;
    const details = outcomes.filter(item => item.detail).map(item => `${item.name}：${item.detail}`);
    appendMessage(state, "assistant", [outcomes.length || filled ? `已填入 ${filled} 项。${conflicts ? `有 ${conflicts} 项资料存在不同记录，请选择采用值。` : ""}` : "这些资料已导入。", ...details, ...archiveMessages].join("\n"));
  }

  private async loadSurvey(stored: StoredEnergy, excluded: ReadonlySet<string> = new Set()): Promise<Record<string, StagedOfficeSurvey>> {
    return Object.fromEntries((await Promise.all(stored.state.sources.filter(source => source.status === "processed" && !excluded.has(source.id)).map(async ({ id }) => {
      const batch = stored.surveyBatches?.[id];
      if (batch) {
        const data = await this.surveyStaging.readStructured(batch, id);
        if (data) return [id, data] as const;
        throw new EnergyError("调研资料未找到，请重新上传对应文件。", 409, "ENERGY_SURVEY_MISSING");
      }
      const legacy = stored.evidence[id];
      if (legacy) return [id, { facts: extractLabeledFacts(legacy, importFields), notes: surveyNotesFromText(legacy) }] as const;
    }))).flatMap(item => item ? [item] : []));
  }

  private async visualize(state: EnergyState, body: Body, ctx: Context): Promise<void> {
    const kind = body.kind;
    if (kind !== "table" && kind !== "chart") throw new EnergyError("请选择表格或图表。");
    const after = anchor(state, body.after);
    const selection = checkedText(body.selection, "选区文字", 12_000);
    const instruction = typeof body.instruction === "string" ? body.instruction.trim().slice(0, 1000) : "";
    const direct = !instruction ? tableFromSelection(selection) : undefined;
    const result = direct ?? await this.askRequired(ctx)(
      "把选区整理为图表数据，输出 {title,columns,rows}。行列值用字符串，第一列是项目名称。绘图时其他列是纯数字，单位放在列标题。保留原数字，空缺或矛盾不要补造，不足时返回空行。",
      { kind, selection, instruction },
    );
    state.exhibits.push(graphicExhibit(kind, after, result, selection));
    state.savedAt = null;
  }

  private askRequired(ctx: Context): EnergyAsk {
    if (!ctx.ask) throw new EnergyError("请先在 CCAGENT 设置中配置可用的主模型。", 400, "ENERGY_MODEL_REQUIRED");
    return ctx.ask;
  }

  private async lookupSurvey(stored: StoredEnergy, question: string, ctx: Context, progress: ChatProgressUpdate | undefined, apply: boolean) {
    const ask = this.askRequired(ctx);
    progress?.({ phase: "searching" });
    try {
      const lookup = await (ctx.surveySearch ?? searchOfficeSurvey)({ values: stored.state.values, question, ask, model: ctx.model, signal: ctx.signal });
      const links = [...new Map(lookup.sources.map(source => [source.url, { url: source.url, title: source.title }])).values()];
      if (!apply) {
        const results = lookup.sources.map(source => `${source.label}：${source.value}`).join("\n");
        return { reply: results ? `找到以下公开资料供核对：\n${results}` : lookup.reply, links };
      }
      for (const source of lookup.sources) {
        if (!Object.hasOwn(lookup.values, source.field) || stored.state.values[source.field]?.trim()) continue;
        const field = fieldById.get(source.field);
        if (field?.classification !== "input") continue;
        const value = normalizeEnergyValue(lookup.values[source.field]!, field);
        if (value === undefined) continue;
        stored.state.values[source.field] = value;
        stored.provenance[source.field] = `联网核对 · ${source.title} · ${source.url}`;
        stored.state.savedAt = null;
      }
      return { reply: lookup.reply, links };
    } catch (error) {
      ctx.signal.throwIfAborted();
      return { reply: "联网核对暂未完成，相关字段保留待核。可稍后重试或填写原始资料。", links: [] };
    }
  }

  private async chat(stored: StoredEnergy, message: string, mode: OfficeChatMode, selected: string | undefined, ctx: Context, staged: Map<string, Buffer>, progress?: ChatProgressUpdate): Promise<string> {
    const { state, provenance } = stored;
    const ask = this.askRequired(ctx);
    const { calculations, finance, linkedValues, projectDefaults } = evaluateEnergy(state.values, state.financeValues);
    const libraryItems = await this.library.list();
    const disabled = new Set(libraryItems.filter(item => !item.enabled).map(item => item.id));
    const knownArchives = new Set(libraryItems.map(item => item.id));
    for (const source of state.sources) if (source.archivedToLibrary && !knownArchives.has(source.id)) disabled.add(source.id);
    if (mode === "report") {
      const searchable = libraryItems.some(item => item.enabled && item.sectionCount > 0);
      const availableArchives = new Set(libraryItems.filter(item => item.enabled).map(item => item.id));
      if (!searchable && !state.sources.some(source => source.status === "processed") && !importFields.some(field => state.values[field.id]?.trim())) {
        throw new EnergyError("请先填写调研报告或上传本项目的调研资料，再生成报告。", 400, "ENERGY_REPORT_SOURCES");
      }
      const hashes = Object.fromEntries(Object.entries(stored.reportParagraphHashes ?? {}).filter(([id, hash]) =>
        state.edits[id] !== undefined && officeEditHash(state.edits[id]) === hash));
      const regenerate = new Set(Object.keys(hashes));
      const resetChapters = new Set((state.reportEvidence ?? []).filter(chapter =>
        chapter.sources.some(source => !availableArchives.has(source.documentId))).map(chapter => chapter.chapterId));
      const survey = await this.loadSurvey(stored, disabled);
      const defaultedFields = new Set(Object.keys(projectDefaults).filter(id => !state.values[id]?.trim()));
      const result = await generateOfficeReport({ request: message, state, survey, calculations, linkedValues, defaultedFields, regenerate, resetChapters, ask, signal: ctx.signal,
        searchLibrary: searchable ? async terms => (await this.library.search(terms, { limit: 6, enabledOnly: true })).map(archiveCitation) : undefined,
        onProgress: details => progress?.({ phase: "model", ...details }) })
        .catch((error: unknown) => {
          ctx.signal.throwIfAborted();
          throw new EnergyError(error instanceof Error ? error.message : "整稿生成失败，请重试。", 400, "ENERGY_REPORT_GENERATION");
        });
      if (Object.keys(result.edits).length || result.reset.length) {
        for (const id of result.reset) { delete state.edits[id]; delete hashes[id]; }
        Object.assign(state.edits, result.edits);
        state.savedAt = null;
      }
      if (JSON.stringify(result.evidence) !== JSON.stringify(state.reportEvidence ?? [])) {
        state.reportEvidence = result.evidence;
        state.savedAt = null;
      }
      stored.reportParagraphHashes = { ...hashes, ...Object.fromEntries(Object.entries(result.edits).map(([id, edit]) => [id, officeEditHash(edit)])) };
      for (const id of new Set([...Object.keys(survey), ...disabled])) {
        if (survey[id]) (stored.surveyDocuments ??= {})[id] = survey[id]!;
        if (stored.surveyBatches) delete stored.surveyBatches[id];
        delete stored.evidence[id];
      }
      return `${result.reply}\n\n${financeReportNote(finance)}`;
    }
    const documents = proposalDocuments(state, await this.loadSurvey(stored, disabled));
    const values = { ...state.values, ...linkedValues };
    for (const [id, result] of Object.entries(calculations)) {
      delete values[id];
      const shown = result.displayValue ?? (result.value !== null ? String(result.value) : undefined);
      if (shown !== undefined) values[id] = shown;
    }
    const scope = officeChatScope(officeTemplate, state, message, selected);
    const calcEntries = Object.entries(calculations);
    const context = { request: message, selected, recent: state.messages.slice(-8), documents };
    if (mode === "query") {
      progress?.({ phase: "model" });
      const answer = await ask(
        "你是办公楼合同能源管理只读查询助手。结合当前模板、参数和调研资料回答问题，输出 {reply}。说明核算依据、公式、当前结果与缺少的输入，缺少依据时说明待核。仅回答问题。",
        { ...context, paragraphs: (scope?.title ? scope.paragraphs : []).map(paragraph => ({ id: paragraph.id, text: paragraphText(paragraph, { ...state, values }) })),
          fields: importFields.map(field => [field.id, field.label, field.unit, values[field.id]]), calculations: calcEntries },
      );
      return proposalAgentResult.pick({ reply: true }).parse(answer).reply;
    }
    if (!scope) throw new EnergyError("未定位到要修改的内容，请指定章节、表格，或先在侧栏选中段落。", 400, "ENERGY_CHAT_SCOPE");
    const allowedFields = scope.title ? new Set(scope.paragraphs.flatMap(paragraph => paragraph.parts.flatMap(part => typeof part === "string" ? []
      : [part.field, ...(calculations[part.field]?.missing ?? [])]))) : undefined;
    const writableFields = importFields.filter(field => !allowedFields || allowedFields.has(field.id));
    const paragraphTargets = new Map(scope.paragraphs.map(paragraph => [paragraph.id, paragraph]));
    const draft = scope.paragraphs.map(paragraph => ({ id: paragraph.id, text: officeChatParagraphText(paragraph, state.edits[paragraph.id]) }));
    const catalog = (await this.products.list()).items.map(({ id, type, parameters, usage, category, source, referenceOnly, marketReference }) =>
      ({ id, type, parameters, usage, category, source, referenceOnly, marketReference }));
    progress?.({ phase: "model" });
    const response = proposalAgentResult.parse(await ask(
      "你是办公楼合同能源管理方案助手。仅修改本次请求明确指定的内容。输出 {reply,fields:[{id,value}],paragraphs:[{id,text}],products:[{after,productId}],graphics:[{after,kind,title,columns,rows}]}。资料须可核验，缺项列为待核。优先填现有输入字段，自动计算通过输入值联动。修改段落时原样保留每个 {{field:字段ID}} 及其原有顺序，相关结果由模块显示，避免写死数字。只返回实际有修改的段落、字段和插图。产品仅用库 ID，按报告的现场条件筛选并保留来源。参考条目只用于选型或估价，投资须有项目确认报价。图表使用已有数字。",
      { ...context, scope: { title: scope.title, selected }, fields: writableFields.map(field => [field.id, field.label, field.unit, values[field.id]]), paragraphs: draft,
        calculations: calcEntries.filter(([, value]) => value.value !== null), products: catalog }, 6500,
    ));
    const calculatedValues = Object.values(calculations).flatMap(result => result.value === null ? [] : [result.value]);
    const graphicEvidence = [message, ...Object.values(values), ...documents.map(document => document.text), ...calculatedValues, ...draft.map(item => item.text)].join("\n");
    const numericEvidence = energyNumbers(graphicEvidence);
    const outOfScope = () => new EnergyError("模型返回的修改超出了指定范围，请明确要修改的章节或字段后重试。", 400, "ENERGY_CHAT_SCOPE");
    const fields = response.fields.map(field => {
      const definition = fieldById.get(currentOfficeFieldId(field.id));
      if (!definition) throw new EnergyError("模型返回了无法定位的方案字段，请重试。");
      if (definition.classification === "calculated") throw new EnergyError(`「${definition.label}」是自动计算项，请提供其输入数据。`, 400, "ENERGY_CALCULATED_FIELD");
      if (allowedFields && !allowedFields.has(definition.id)) throw outOfScope();
      const value = field.value ? normalizeEnergyValue(field.value, definition) : "";
      if (value === undefined || (definition.unit && value && [...energyNumbers(value)].some(number => !numericEvidence.has(number)))) throw new EnergyError(`「${definition.label}」缺少可核验数值，请在对话或资料中提供。`);
      return { id: definition.id, value };
    });
    const edits = response.paragraphs.map(({ id, text }) => {
      const paragraph = paragraphTargets.get(id);
      if (!paragraph) throw outOfScope();
      try { return [id, validateOfficeChatEdit(paragraph, state.edits[id], text)] as const; }
      catch (error) { throw new EnergyError((error as Error).message, 400, "ENERGY_EDIT"); }
    });
    if ([...response.graphics, ...response.products].some(item => !scope.anchors.has(item.after))) throw outOfScope();
    const graphics = response.graphics.map(graphic => graphicExhibit(graphic.kind, graphic.after, graphic, graphicEvidence));
    for (const product of response.products) await this.addProduct(state, product.after, product.productId, staged);
    if (response.fields.length || response.paragraphs.length || graphics.length) state.savedAt = null;
    for (const field of fields) {
      state.values[field.id] = field.value;
      provenance[field.id] = "对话修改";
    }
    for (const [id, edit] of edits) state.edits[id] = edit;
    state.exhibits.push(...graphics);
    return response.reply;
  }
}
