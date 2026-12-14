import type { EnergyFinance } from "./finance.js";
import type { RainwaterInputs, RainwaterResult } from "./rainwater.js";
import type { WaterSavingDraftInputs, WaterSavingInputs, WaterSavingPreview, WaterSavingResult } from "./water-saving.js";
import type { LightingCandidate, LightingGroup, LightingOptimizationInputs, LightingOptimizationResult, previewLightingOptimization } from "./lighting-optimization.js";
import type { MonitoringPlatformInputs, MonitoringPlatformResult } from "./monitoring-platform.js";
import type { SolarPvInputs, SolarPvResult } from "./solar-pv.js";
import type { TransformerEfficiencyInputs, TransformerEfficiencyResult } from "./transformer-efficiency.js";

export type EnergyField = {
  id: string;
  label: string;
  unit?: string;
  inputMode?: "numeric" | "decimal";
  placeholder?: string;
  aliases?: string[];
  classification?: "input" | "calculated";
  automatic?: true;
  emptyDisplay?: "0";
  missingInputDisplay?: "待输入";
  pendingDisplay?: "【待核】";
};
export type EnergyParagraphPart = string | { field: string };
export type EnergyParagraphEdit = string | EnergyParagraphPart[];
export type EnergyParagraph = {
  id: string;
  kind: "paragraph";
  style: "title" | "h1" | "h2" | "h3" | "p" | "caption" | "note";
  parts: EnergyParagraphPart[];
  fixedText?: true;
  inputFallbacks?: Readonly<Record<string, string>>;
  optionalLinkedFields?: readonly string[];
  formulas?: string[];
};
export type EnergyTable = {
  id: string;
  kind: "table";
  rows: EnergyParagraph[][][];
  cellSpans?: [columns: number, rows: number][][];
};
export type EnergyTemplate = { title: string; fields: EnergyField[]; blocks: (EnergyParagraph | EnergyTable)[] };
export type EnergyCalculationIssue = { message: string; fields: string[] };
export type EnergyCalculationInput = { field: string; label: string };
export type EnergyCalculation = {
  label: string;
  unit: string;
  expression: string;
  value: number | null;
  missing: string[];
  displayValue?: string;
  estimate?: number;
  estimateBasis?: string;
  issues?: EnergyCalculationIssue[];
  directInput?: EnergyCalculationInput;
  adjustableInputs?: string[];
};
export type EnergyCalculations = Record<string, EnergyCalculation>;

type ExhibitPlacement = { id: string; after: string; title: string };
export type EnergyImage = ExhibitPlacement & { kind: "image"; assetId: string; mimeType: "image/png" | "image/jpeg" };
export type EnergyGraphic = ExhibitPlacement & { kind: "table" | "chart"; columns: string[]; rows: string[][]; columnWeights?: number[] };
export type EnergyExhibit = EnergyImage | EnergyGraphic;
export const energyProductCategories = ["lighting", "water-saving", "rainwater", "solar-pv", "monitoring", "heating", "transformer"] as const;
export type EnergyProductCategory = typeof energyProductCategories[number];
export type EnergyProductPriceReference = {
  price: string;
  unit: string;
  pricingBasis: string;
  quotes: { label: string; url: string }[];
  userAdjusted?: boolean;
};
export type EnergyProduct = {
  id: string;
  type: string;
  category?: EnergyProductCategory;
  referenceOnly?: boolean;
  image: string;
  parameters: { label: string; value: string }[];
  marketReference?: EnergyProductPriceReference;
  usage: string;
  source: string;
};
export type EnergySource = { id: string; name: string; kind: "document" | "image" | "audio"; status: "processed" | "failed"; detail?: string; archivedToLibrary?: true;
  supersededBy?: string; revisionFamily?: string };
export type EnergyImportProgress = {
  totalFiles: number;
  fileIndex: number;
  fileName: string;
  completedFiles: number;
  filled: number;
  phase: "reading" | "model" | "applying" | "completed" | "failed";
  model?: string;
  modelLocal?: boolean;
  modelTimeoutMs?: number;
  chunksDone?: number;
  chunksTotal?: number;
  startedAt: string;
  updatedAt: string;
};
export type EnergyOption = { value: string; source: string; sourceId?: string; evidence?: import("./survey-evidence-metadata.js").SurveyFactEvidence };
export type EnergyConflict = { id: string; field: string; label: string; options: EnergyOption[]; resolved?: string;
  adjudication?: { at: string; rule: "higher_source_priority" | "newer_record" | "manual"; sourceIds: string[] };
  firstDisposition?: { at: string; kind: "manual_queue" | "automatic" };
  reviewReason?: Extract<import("./office-survey-conflict.js").SurveyConflictDecision, { status: "manual" }>["reason"] };
export type EnergyMessageLink = { url: string; title: string };
export type EnergyMessage = { id: string; role: "user" | "assistant"; text: string; links?: EnergyMessageLink[]; administratorOnly?: boolean };
export type CompletedEnergyMeasurement<Result> = { operationId: string; result: Result };
export type EnergyRainwaterOperation = {
  id: string;
  revision: number;
  status: "choose" | "review" | "done" | "cancelled";
  inputs: Partial<RainwaterInputs> & Pick<RainwaterInputs, "mode">;
  projectInputsRequired?: boolean;
  sources: Record<string, string>;
  result?: RainwaterResult;
  previousResult?: CompletedEnergyMeasurement<RainwaterResult>;
};
export type EnergyWaterSavingOperation = {
  id: string;
  revision: number;
  status: "choose" | "review" | "done" | "cancelled";
  inputs: WaterSavingDraftInputs;
  defaults: WaterSavingInputs;
  sources: Record<string, string>;
  preview?: WaterSavingPreview;
  result?: WaterSavingResult;
  previousResult?: CompletedEnergyMeasurement<WaterSavingResult>;
};
export type ReviewedEnergyMeasurement<Draft, Result, Preview> = {
  id: string;
  revision: number;
  status: "choose" | "review" | "done" | "cancelled";
  inputs: Draft;
  sources: Record<string, string>;
  preview?: Preview;
  result?: Result;
  previousResult?: CompletedEnergyMeasurement<Result>;
};
type LightingCandidateDraft = Pick<LightingCandidate, "id" | "name"> & Partial<LightingCandidate>;
type LightingGroupDraft = Pick<LightingGroup, "id" | "name"> & Partial<Omit<LightingGroup, "candidates">>
  & { candidates: LightingCandidateDraft[] };
export type EnergyLightingOptimizationOperation = ReviewedEnergyMeasurement<
  Partial<Omit<LightingOptimizationInputs, "groups">> & { groups: LightingGroupDraft[] },
  LightingOptimizationResult, ReturnType<typeof previewLightingOptimization>
>;
export type EnergyMonitoringPlatformOperation = ReviewedEnergyMeasurement<
  MonitoringPlatformInputs, MonitoringPlatformResult, MonitoringPlatformResult
>;
export type EnergySolarPvOperation = ReviewedEnergyMeasurement<SolarPvInputs, SolarPvResult, SolarPvResult>;
export type EnergyTransformerEfficiencyOperation = ReviewedEnergyMeasurement<
  TransformerEfficiencyInputs, TransformerEfficiencyResult, TransformerEfficiencyResult
>;
export type EnergyReportCitation = { documentId: string; name: string; locator: string; page?: number; quote: string; marker?: string; kind?: "survey" | "archive";
  evidenceId?: string; grade?: import("./survey-evidence-metadata.js").SurveyEvidenceGrade; estimatedSource?: true };
export type EnergyReportEvidence = { chapterId: string; title: string; sources: EnergyReportCitation[] };
export type OfficeChatMode = "report" | "edit" | "query" | "survey-search";
export type EnergyChatProgress = {
  mode: OfficeChatMode;
  phase: "preparing" | "searching" | "model" | "applying" | "completed" | "failed";
  totalChapters?: number;
  completedChapters?: number;
  activeChapters?: string[];
  retryingChapters?: string[];
  startedAt: string;
  updatedAt: string;
};
export type EnergyOutline = {
  added: { id: string; after: string | null; level: 1 | 2 | 3; title: string }[];
  removed: string[];
};
export type EnergyState = {
  revision: number;
  values: Record<string, string>;
  edits: Record<string, EnergyParagraphEdit>;
  exhibits: EnergyExhibit[];
  messages: EnergyMessage[];
  conflicts: EnergyConflict[];
  sources: EnergySource[];
  savedAt: string | null;
  surveySavedAt?: string;
  reportEvidence?: EnergyReportEvidence[];
  outline?: EnergyOutline;
  financeValues?: Record<string, string>;
  rainwater?: EnergyRainwaterOperation;
  waterSaving?: EnergyWaterSavingOperation;
  lightingOptimization?: EnergyLightingOptimizationOperation;
  monitoringPlatform?: EnergyMonitoringPlatformOperation;
  solarPv?: EnergySolarPvOperation;
  transformerEfficiency?: EnergyTransformerEfficiencyOperation;
};
export type EnergyProjectInputDefault = {
  value: string;
  description: string;
  sources?: { label: string; url: string }[];
  requiresVerification?: true;
};
export type EnergySnapshot = {
  audit?: import("./office-proposal-audit.js").ProposalAudit;
  template: EnergyTemplate;
  state: EnergyState;
  calculations: EnergyCalculations;
  products: EnergyProduct[];
  finance: EnergyFinance;
  linkedValues: Record<string, string>;
  projectDefaults: Record<string, EnergyProjectInputDefault>;
  surveyFields: readonly { id: string; label: string; unit?: string; group: string; subgroup?: string; description: string; archiveOnly?: true }[];
  surveyDerivedFieldIds?: string[];
  surveyDerivedValues?: Record<string, string>;
  surveySources: Record<string, string>;
  chatMode?: OfficeChatMode;
  rainwater?: EnergyRainwaterOperation;
  waterSaving?: EnergyWaterSavingOperation;
  lightingOptimization?: EnergyLightingOptimizationOperation;
  monitoringPlatform?: EnergyMonitoringPlatformOperation;
  solarPv?: EnergySolarPvOperation;
  transformerEfficiency?: EnergyTransformerEfficiencyOperation;
};
