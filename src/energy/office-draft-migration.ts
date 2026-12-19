import { createHash } from "node:crypto";
import { getEnergyOutlineAnchorIds } from "./outline.js";
import { financeMonetaryInputUnits } from "./finance.js";
import { parseCashFlowSeries, parseFinanceNumber } from "./finance-math.js";
import type { OfficeAgentReview } from "./office-agent-workflow.js";
import type { OfficeDatabaseBaselineVersion } from "./office-database-baseline.js";
import type { StagedOfficeSurvey } from "./office-survey-staging.js";
import { annualBillUsageAliases, officeFields } from "./office-fields.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import {
  currentOfficeProposalAnchor, officeBaselineNoteFields, officeBenchmarkDeductionFields, officeBenchmarkDeductionText, officeCoalNoteFields,
  officeAnnualCostParts, officeRainDesignCostParts, officeCooperationParagraphs, officeCooperationReferences, officeWaterTargetTableCells, retiredOfficeProposalParagraphs,
  reviseEffectForecastNote, reviseOfficeCoalNote, reviseOfficeProposalText, reviseRainDesignForecastText, reviseWaterHeatingEffectsNote,
  transformerUnitBasisParts, transformerTableNoteParts,
} from "./office-proposal-revision.js";
import type { EnergyConflict, EnergyParagraphEdit, EnergyParagraphPart, EnergyState, EnergyTemplate } from "./types.js";

const previousProposalLayoutVersion = 5;
const objectivesRevisionVersion = 6;
const coalNoteRevisionVersion = 7;
const effectsRevisionVersion = 8;
const cooperationRevisionVersion = 10;
const waterTargetTableRevisionVersion = 13;
const solarInvestmentLinkRevisionVersion = 14;
const waterPerPersonDeclineRevisionVersion = 15;
const rainInvestmentLinkRevisionVersion = 16;
const rainInvestmentSummaryRevisionVersion = 17;
const investmentEffectLinksRevisionVersion = 18;
const solarYieldNarrativeRevisionVersion = 20;
const heatingForecastNarrativeRevisionVersion = 21;
const transformerRouteNarrativeRevisionVersion = 22;
const transformerSummaryRevisionVersion = 24;
const tableWaterDesignRevisionVersion = 25;
const realizableSavingRevisionVersion = 26;
const rainPaybackRevisionVersion = 27;
const proposalEffectsForecastRevisionVersion = 29;
const solarEstimationRevisionVersion = 32;
const lightingInvestmentRevisionVersion = 33;
const monitorInvestmentRevisionVersion = 35;
const solarSizingInputsRevisionVersion = 36;
const solarPlacementRevisionVersion = 38;
export const OFFICE_DRAFT_TEMPLATE_VERSION = 39;

const revisedSolarCapacityLinks: Readonly<Record<string, string>> = {
  p204: "solarCapacityKw", p206: "solarCapacityKw", p266: "solarDcCapacity", "t14-r2-c1-p0": "solarCapacityKw",
};

function linkSolarSizingInputs(edit: EnergyParagraphEdit): EnergyParagraphEdit {
  let changed = false;
  const linked = (typeof edit === "string" ? [edit] : edit).flatMap(part => {
    if (typeof part !== "string") return [part];
    const parts: EnergyParagraphPart[] = [];
    let cursor = 0;
    for (const match of part.matchAll(/(目标白天用电覆盖率(?:按|取|为|设为)\s*)78(?=\s*[%％])|(白天用电占比(?:按|取|为|设为)\s*)70(?=\s*[%％])/gu)) {
      changed = true;
      const prefix = match[1] ?? match[2];
      parts.push(part.slice(cursor, match.index + prefix.length),
        { field: match[1] ? "solarTargetDaytimeCoveragePct" : "solarDaytimeLoadPct" });
      cursor = match.index + match[0].length;
    }
    parts.push(part.slice(cursor));
    return parts;
  });
  return changed ? linked : edit;
}

function updateSavedSolarSizingInputs(edits: EnergyState["edits"], hashes: Record<string, string>) {
  const existing = edits.p206;
  if (existing === undefined) return;
  const linked = linkSolarSizingInputs(existing);
  if (linked === existing) return;
  edits.p206 = linked;
  if (hashes.p206 === officeEditHash(existing)) hashes.p206 = officeEditHash(linked);
}

function migrateSolarPlacements(stored: StoredEnergy): StoredEnergy {
  const { state, retiredTemplateData } = stored;
  const edits = { ...state.edits };
  const hashes = { ...stored.reportParagraphHashes };
  const archivedEdits = { ...retiredTemplateData?.edits };
  for (const id of ["t14-r2-c2-p0", "t15-r2-c6-p0"]) {
    if (edits[id] === undefined) continue;
    archivedEdits[id] ??= edits[id];
    delete edits[id];
    delete hashes[id];
  }
  const oldYield = edits.p206;
  if (oldYield !== undefined) {
    const contents = (typeof oldYield === "string" ? [oldYield] : oldYield)
      .map(part => typeof part === "string" ? part : `\0${part.field}\0`).join("");
    const revised = contents
      .replace("，两者与年均用电量相乘得到目标年自用电量，再除以年等效满发小时", "，两者与年均用电量相乘得到目标年自用电量。未分场地填写装机容量时，再除以年等效满发小时")
      .replace("的乘积，估算装机容量为", "的乘积。分场地填写时，按各处容量汇总。估算装机容量为")
      .replace(/（屋顶默认[\d.]+元\/Wp，地面默认[\d.]+元\/Wp），装机容量乘以综合单价再除以10，/u, "。各铺设方式分别计价后汇总，")
      .replaceAll("\0solarInvestmentEstimateWan\0", "\0solarInvestmentUsedWan\0")
      .replace(/(光伏投资估算为)\s*[\d,.，]+(?=\s*万元)/u, "$1\x00solarInvestmentUsedWan\x00");
    if (revised !== contents) {
      archivedEdits.p206 ??= oldYield;
      const linked = revised.split(/(\x00\w+\x00)/u).filter(Boolean)
        .map(part => part.startsWith("\0") ? { field: part.slice(1, -1) } : part);
      edits.p206 = linked;
      if (hashes.p206 === officeEditHash(oldYield)) hashes.p206 = officeEditHash(linked);
    }
  }
  return {
    ...stored,
    state: { ...state, edits },
    ...(stored.reportParagraphHashes ? { reportParagraphHashes: hashes } : {}),
    ...(Object.keys(archivedEdits).length ? { retiredTemplateData: {
      values: {}, conflicts: [], provenance: {}, ...retiredTemplateData, edits: archivedEdits,
    } } : {}),
  };
}

const legacyHuixianTransformerDescriptions: Record<string, string> = {
  transformerRetrofitScope: "组织部供电的1台S9-100/10-0.4油浸式配电变压器，本次同容量替换本体。",
  transformerSurvey: "院区4台总容量为1045 kVA。更换对象是组织部单台100 kVA旧设备。原损耗是否计入基准购电量待核。",
  transformerLossSource: "原方案引用能源审计报告测算，负载率采用70%，年运行采用8760 h。现有计量范围和代表性实测数据待核。",
  transformerNewModel: "S20-M-100/10 型能效二级油浸式配电变压器",
};

const tableHeatingEffectLinks = new Map<string, Record<string, string>>([
  ["t15-r5-c2-p0", { tableHeatingSavedGj: "heatingSavedGj", proposalHeatingSavedGj: "heatingSavedGj" }],
  ["t15-r5-c4-p0", { heatingSavingCoal: "tableHeatingSavingCoal", proposalHeatingSavingCoal: "tableHeatingSavingCoal" }],
  ["t15-r5-c5-p0", { heatingSavingCarbon: "tableHeatingSavingCarbon", proposalHeatingSavingCarbon: "tableHeatingSavingCarbon" }],
]);

const proposalEffectLinks: Record<string, string> = {
  annualHeatSaving: "proposalAnnualHeatSaving", annualCoalSaving: "proposalAnnualCoalSaving", annualCarbonSaving: "proposalAnnualCarbonSaving",
  retrofitHeat: "proposalRetrofitHeat", heatSavingsPct: "proposalHeatSavingsPct", energySavingsPct: "proposalEnergySavingsPct",
  carbonSavingsPct: "proposalCarbonSavingsPct", actualOrProjectedRetrofitCoal: "proposalRetrofitCoal",
  retrofitCarbon: "proposalRetrofitCarbon", retrofitEnergyIntensity: "proposalRetrofitEnergyIntensity",
  retrofitCarbonIntensity: "proposalRetrofitCarbonIntensity", retrofitEnergyIntensitySavingsPct: "proposalRetrofitEnergyIntensitySavingsPct",
  carbonIntensitySavingsPct: "proposalCarbonIntensitySavingsPct",
};

const investmentEffectLinks = new Map<string, Record<string, string>>([
  ["p250", { transformerInvestment: "transformerInvestmentUsed" }],
  ["p269", { heatingInvestment: "heatingInvestmentUsed" }],
  ["p271", proposalEffectLinks],
  ["t15-r5-c6-p0", { heatingInvestment: "heatingInvestmentUsed" }],
  ["t15-r6-c6-p0", { transformerInvestment: "transformerInvestmentUsed" }],
  ["t15-r7-c2-p0", { otherSavingsHeatGj: "otherSavingsHeatGjUsed" }],
  ["t15-r7-c3-p0", { otherSavingsWaterM3: "otherSavingsWaterM3Used" }],
  ["t15-r7-c6-p0", { otherInvestment: "otherInvestmentUsed" }],
  ["t15-r8-c2-p0", { annualHeatSaving: "proposalAnnualHeatSaving" }],
  ["t15-r8-c4-p0", { annualCoalSaving: "proposalAnnualCoalSaving" }],
  ["t15-r8-c5-p0", { annualCarbonSaving: "proposalAnnualCarbonSaving" }],
]);
const monitorInvestmentParagraphs = new Set(["p226", "p268", "t14-r4-c2-p0", "t15-r4-c6-p0"]);

const rainDesignForecastLinks: Record<string, string> = {
  waterInvestment: "waterInvestmentUsed",
  rainSavedWater: "proposalTargetWaterSaving",
  waterSavingsPct: "proposalWaterTargetPct",
};

export function officeEditHash(edit: EnergyParagraphEdit) {
  return createHash("sha256").update(JSON.stringify(edit)).digest("hex");
}

type DraftArchive = {
  values: Record<string, string>;
  edits: Record<string, EnergyParagraphEdit>;
  conflicts: EnergyConflict[];
  provenance: Record<string, string>;
};

export type StoredEnergy = {
  measureReviews?: import("./measure-diagnosis.js").DiagnosisRecord[];
  measureEstimates?: import("./measure-learning.js").Estimate[];
  measureOutcomes?: import("./measure-learning.js").Outcome[];
  feedbackLog?: import("./office-feedback-log.js").FeedbackJournal;
  rsiCards?: import("./office-rsi-journal.js").RsiJournal;
  rsiAuditLinks?: Record<string, number>;
  parameterLearning?: import("./office-parameter-learning.js").LearningEvent[];
  pendingFeedback?: import("./office-feedback-log.js").PendingFeedback;
  agentSessions?: { standard?: string; project?: string };
  agentReview?: OfficeAgentReview;
  measurementBases?: Partial<Record<import("./office-tool-routing.js").OfficeToolId, { operationId: string; fingerprint: string; projectOnly: boolean; routeRunId?: string }>>;
  databaseBaselines?: OfficeDatabaseBaselineVersion[];
  project?: unknown;
  state: EnergyState;
  evidence: Record<string, string>;
  surveyBatches?: Record<string, string>;
  surveyDocuments?: Record<string, StagedOfficeSurvey>;
  surveyFieldSelections?: Record<string, import("./types.js").EnergyOption>;
  provenance: Record<string, string>;
  templateVersion?: number;
  retiredTemplateData?: DraftArchive;
  reportParagraphHashes?: Record<string, string>;
  reportNarrativeSignatures?: Record<string, string>;
  reportNarrativeChecks?: { generatedAt: string; checks: import("./office-report.js").OfficeReportNarrativeCheck[] }[];
};

const measureFields = ["lighting", "solar", "water", "monitor", "heating", "transformer"];
const oldMonetaryIds = new Set([
  ...measureFields.map(name => `${name}Investment`), "otherInvestment", ...financeMonetaryInputUnits.keys(),
  "companyInvestment", "heatRealizableSavingWan", "otherHeatRealizableSavingWan",
  "annualIncrementalOpexWan", "historyElectricityCostAverage", "historyWaterCostAverage",
  "baselineElectricityCostWan", "baselineWaterCostWan", "basisHeatCostWan", "gasolineCostWan", "baselineGasolineCostWan",
  "repairAverageWan", "repair2Wan", "repair3Wan", "salaryAnnualWan", "serviceAnnualStaffCost", "serviceHeatCost",
  "serviceHeatCostUsed", "serviceSubtotal", "serviceRiskCost", "serviceFee", "lightingEquipmentCostWan", "rainWaterValueWan",
  "transformerSavingCostWan", "investmentSubtotal", "contingencyCost", "totalInvestment", "proposalInvestmentSubtotal",
  "proposalContingencyCost", "proposalTotalInvestment", "annualProjectSaving", "netPresentValue",
  ...["lighting", "solar", "water", "heating", "transformer", "other"].flatMap(name => [`${name}IncrementalOpexWan`, `${name}NetSavingWan`]),
  ...Array.from({ length: 3 }, (_, index) => ["Electricity", "Water", "Heat", "Gasoline"].map(name => `history${name}Cost${index + 1}`)).flat(),
]);
const usageAliases = new Map<string, { target: string; unit: string; preferSource?: boolean }>();
for (const [id, target] of annualBillUsageAliases) {
  usageAliases.set(id, { target, unit: officeFields.get(id)!.unit!, preferSource: true });
}
for (let year = 1; year <= 3; year++) {
  usageAliases.set(`historySalaryWan${year}`, { target: `historySalary${year}`, unit: "万元" });
  usageAliases.set(`historyRepairWan${year}`, { target: `historyRepair${year}`, unit: "万元" });
}
for (let lamp = 1; lamp <= 5; lamp++) usageAliases.set(`lamp${lamp}CostWan`, { target: `lamp${lamp}Cost`, unit: "万元" });
const legacyFields = new Map<string, string>([
  ["acType", "coolingType"],
  ["t6-r1-c5-p0-f0", "heatQuantityBasis"],
  ["t16-r6-c1-p0-f0", "trialRunDays"],
  ["p275-f0", "workNoticeDays"],
  // The old renderer shared one value across the whole paragraph. Its field was labeled for ordinary faults.
  ["p279-f0", "normalFaultResponseHours"],
]);
measureFields.forEach((name, index) => {
  const row = index + 1;
  legacyFields.set(`p${145 + index}-f0`, `${name}MeasureName`);
  legacyFields.set(`t4-r${row}-c3-p0-f0`, `electricitySplitSource${row}`);
  legacyFields.set(`t16-r${row}-c2-p0-f0`, `schedule${row}Weeks`);
});

export function currentOfficeFieldId(id: string): string {
  return legacyFields.get(id) ?? id;
}

function revisedAnchor(id: string): string | undefined {
  const paragraph = /^p(\d+)$/.exec(id);
  if (paragraph) {
    const index = Number(paragraph[1]);
    // The revised project overview splits two paragraphs, shifting subsequent positions.
    return `p${index + (index >= 101 ? 4 : index >= 97 ? 1 : 0)}`;
  }
  const cell = /^(t\d+)-r(\d+)(-c\d+-p\d+)$/.exec(id);
  if (!cell) return id;
  const [, table, row, suffix] = cell;
  const index = Number(row);
  if (table === "t7" && index === 3) return undefined;
  const shifted = (table === "t12" && index >= 4) || ((table === "t14" || table === "t15") && index >= 7);
  return shifted ? `${table}-r${index + 1}${suffix}` : id;
}

function remapRecord<T>(
  values: Record<string, T>,
  target: (key: string) => string | undefined,
  archived: Record<string, T>,
): Record<string, T> {
  const active: [string, T][] = [];
  for (const [key, value] of Object.entries(values)) {
    const revised = target(key);
    if (revised === undefined) {
      archived[key] = value;
    } else {
      active.push([revised, value]);
    }
  }
  return Object.fromEntries(active);
}

function migrateRevisedOutline(stored: StoredEnergy, template: EnergyTemplate): StoredEnergy {
  const { state } = stored;
  const blocks = new Set(template.blocks.map(block => block.id));
  const headings = new Set(template.blocks.filter(block => block.kind === "paragraph" && /^h[1-3]$/.test(block.style)).map(block => block.id));
  const knownFields = new Set([...template.fields.map(field => field.id), ...usageAliases.keys()]);
  const field = (id: string) => {
    const revised = currentOfficeFieldId(id);
    if (!knownFields.has(revised) || (revised !== id && Object.hasOwn(state.values, revised))) return undefined;
    return revised;
  };
  const anchors = getEnergyOutlineAnchorIds(template, state.outline);
  const paragraph = (id: string) => {
    const revised = revisedAnchor(id);
    return revised && !/^t\d+$/.test(revised) && anchors.has(revised) ? revised : undefined;
  };
  const archived: DraftArchive = { values: {}, edits: {}, conflicts: [], provenance: {} };
  const customIds = new Set((state.outline?.added ?? []).map(item => item.id));
  const outline = state.outline && {
    added: state.outline.added.map(item => {
      const id = item.after === null ? undefined : revisedAnchor(item.after);
      const revised = id && currentOfficeProposalAnchor(id);
      return { ...item, after: revised && (blocks.has(revised) || customIds.has(revised)) ? revised : null };
    }),
    removed: state.outline.removed.flatMap(id => {
      const revised = revisedAnchor(id);
      return revised && (headings.has(revised) || customIds.has(revised)) ? [revised] : [];
    }),
  };
  const values = remapRecord(state.values, field, archived.values);
  const edits = remapRecord(state.edits, paragraph, archived.edits);
  const provenance = remapRecord(stored.provenance, field, archived.provenance);
  const conflicts = state.conflicts.flatMap(conflict => {
    const revised = field(conflict.field);
    if (revised) return [{ ...conflict, field: revised }];
    archived.conflicts.push(conflict);
    return [];
  });
  const exhibits = state.exhibits.map(exhibit => ({
    ...exhibit,
    // A removed operations subtotal row can still carry an attachment. Keep it after the enclosing table.
    after: revisedAnchor(exhibit.after) ?? "t7",
  }));

  return {
    ...stored,
    templateVersion: 2,
    state: { ...state, values, edits, conflicts, exhibits, ...(outline ? { outline } : {}) },
    provenance,
    ...(Object.values(archived).some(items => Object.keys(items).length) ? { retiredTemplateData: archived } : {}),
  };
}

const numberText = (value: number) => String(Number(value.toPrecision(15)));

function priorMoneyUnit(current: string | undefined): string {
  return current && /^元(?:\/|$)/u.test(current) ? `万${current}` : current || "万元";
}

function reviseMoney(id: string, value: string, unit?: string): string {
  if (id === "annualCashFlows") {
    const flows = parseCashFlowSeries(value, "万元");
    return flows.length && flows.every(Number.isFinite) ? flows.map(amount => numberText(amount * 10000)).join(", ") : value;
  }
  if (!oldMonetaryIds.has(id)) return value;
  const amount = parseFinanceNumber(value, priorMoneyUnit(unit));
  return Number.isFinite(amount) ? numberText(amount * 10000) : value;
}

function migrateOfficeDraftInputs(stored: StoredEnergy, template: EnergyTemplate): StoredEnergy {
  const version = stored.templateVersion ?? 1;
  if (version >= 4) return stored;
  const revised = version < 2 ? migrateRevisedOutline(stored, template) : stored;
  const { state } = revised;
  const reviseUnits = version < 3;
  const oldCapacity = state.values.transformerCapacity;
  const knownTotal = officeProjectInputDefaults(state.values).transformerTotalCapacity?.value;
  const moveTotalCapacity = Boolean(knownTotal && !state.values.transformerTotalCapacity?.trim()
    && parseFinanceNumber(oldCapacity, "kVA") === Number(knownTotal)
    && !state.conflicts.some(conflict => conflict.field === "transformerCapacity" || conflict.field === "transformerTotalCapacity"));
  const capacityEdits: Record<string, EnergyParagraphEdit> = {};
  const reportParagraphHashes = { ...revised.reportParagraphHashes };
  for (const id of ["p99", "p145", "t0-r8-c1-p0"]) {
    const edit = state.edits[id];
    if (!Array.isArray(edit) || !edit.some(part => typeof part !== "string" && part.field === "transformerCapacity")) continue;
    const updated = edit.map(part => typeof part !== "string" && part.field === "transformerCapacity"
      ? { field: "transformerTotalCapacity" } : part);
    capacityEdits[id] = updated;
    if (reportParagraphHashes[id] === officeEditHash(edit)) reportParagraphHashes[id] = officeEditHash(updated);
  }
  if (!reviseUnits && !moveTotalCapacity && !Object.keys(capacityEdits).length && !Object.keys(state.values).some(id => annualBillUsageAliases.has(id))
    && !state.conflicts.some(conflict => annualBillUsageAliases.has(conflict.field))) {
    return { ...revised, templateVersion: 4 };
  }
  const retired = revised.retiredTemplateData;
  const archived: DraftArchive = {
    values: { ...retired?.values }, edits: { ...retired?.edits }, conflicts: [...retired?.conflicts ?? []], provenance: { ...retired?.provenance },
  };
  const units = new Map(template.fields.map(field => [field.id, field.unit]));
  const values = Object.fromEntries(Object.entries(state.values).map(([id, value]) => [id, reviseUnits ? reviseMoney(id, value, units.get(id)) : value]));
  const provenance = { ...revised.provenance };
  if (moveTotalCapacity && oldCapacity) {
    values.transformerTotalCapacity = oldCapacity;
    delete values.transformerCapacity;
    if (provenance.transformerCapacity) provenance.transformerTotalCapacity = provenance.transformerCapacity;
    delete provenance.transformerCapacity;
  }
  for (const [id, { target, unit, preferSource }] of usageAliases) {
    if (!reviseUnits && !annualBillUsageAliases.has(id)) continue;
    const value = values[id];
    if (value === undefined) continue;
    const amount = parseFinanceNumber(value, unit);
    const chosen = Number.isFinite(amount) && (reviseUnits && preferSource || !Number.isFinite(parseFinanceNumber(values[target], units.get(target))));
    const discarded = chosen ? target : id;
    if (values[discarded] !== undefined) archived.values[discarded] = values[discarded];
    if (provenance[discarded] !== undefined) archived.provenance[discarded] = provenance[discarded];
    if (chosen) {
      if (!reviseUnits) {
        archived.values[id] = value;
        if (provenance[id]) archived.provenance[id] = provenance[id];
      }
      values[target] = numberText(amount * 10000);
      if (provenance[id]) provenance[target] = provenance[id];
      else delete provenance[target];
    }
    delete values[id];
    delete provenance[id];
  }
  const conflicts = state.conflicts.map(conflict => {
    const { field } = conflict;
    if (!reviseUnits && !annualBillUsageAliases.has(field)) return conflict;
    const alias = usageAliases.get(field);
    const normalize = (value: string) => {
      if (!alias) return reviseMoney(field, value, units.get(field));
      const amount = parseFinanceNumber(value, alias.unit);
      return Number.isFinite(amount) ? numberText(amount * 10000) : value;
    };
    return {
      ...conflict, field: alias?.target ?? field,
      options: conflict.options.map(option => ({ ...option, value: normalize(option.value) })),
      ...(conflict.resolved === undefined ? {} : { resolved: normalize(conflict.resolved) }),
    };
  });
  const financeValues = reviseUnits && state.financeValues ? Object.fromEntries(Object.entries(state.financeValues)
    .map(([id, value]) => [id, reviseMoney(id, value, financeMonetaryInputUnits.get(id))])) : state.financeValues;
  return {
    ...revised, templateVersion: 4,
    // An old tab must reload before writing amounts using the previous unit fields.
    state: { ...state, revision: state.revision + 1, values, conflicts, edits: { ...state.edits, ...capacityEdits },
      ...(financeValues ? { financeValues } : {}) },
    provenance,
    ...(revised.reportParagraphHashes ? { reportParagraphHashes } : {}),
    ...(Object.values(archived).some(items => Object.keys(items).length) ? { retiredTemplateData: archived } : {}),
  };
}

const proposalFieldMarker = /\x00(\d+)\x00/gu;
const retiredProposalFields = new Map<string, ReadonlySet<string>>([
  ["p114", new Set(["coalFactorSource"])],
  ["p125", new Set(["perPersonWater"])],
  ["p143", new Set(["greenWaterM3"])],
  ["p145", new Set(["transformerCount", "transformerTotalCapacity"])],
  ["p147", new Set(["energyPolicy", "policyOtherBaselineYear", "targetYear", "policyEnergyIntensityTargetPct", "policyCarbonIntensityTargetPct"])],
  ["p155", new Set(["waterSavingsPct"])],
]);

function supersededEffectsText(edit: EnergyParagraphEdit): boolean {
  const text = (Array.isArray(edit) ? edit.filter(part => typeof part === "string").join("") : edit).replace(/\s+/gu, "");
  return /^预计改造后[，,]年外购电量减少约.*主要指标见表1[-－—]9。$/u.test(text)
    || /^以(?:\d{4})?年为比较基准。照明改造与光伏自用预计合计减少外购电.*分项依据见第3\.8节[，,]指标见表1[-－—]9。$/u.test(text);
}

function reviseProposalEdit(id: string, edit: EnergyParagraphEdit, values: EnergyState["values"]): EnergyParagraphEdit {
  if (["t0-r8-c1-p0", "t14-r6-c1-p0", "p211", "p215", "p217", "p246", "p250"].includes(id)) return edit;
  const coalNote = id === "p114";
  if (id === "p155" && typeof edit === "string") return edit;
  if (typeof edit === "string" && !coalNote) return reviseOfficeProposalText(id, edit);
  const retired = retiredProposalFields.get(id);
  const editParts = Array.isArray(edit) ? edit : [edit];
  const markerAt = (index: number) => `\0${index}\0`;
  // NUL is excluded from editor input, so literal field-like text stays intact.
  const original = editParts.map((part, index) => typeof part === "string" ? part : markerAt(index)).join("");
  const revised = coalNote
    ? reviseOfficeCoalNote(original, markerAt(editParts.length), markerAt(editParts.length + 1))
    : id === "p155" ? original : reviseOfficeProposalText(id, original);
  if (revised === original && !editParts.some(part => typeof part !== "string" && retired?.has(part.field))) return edit;
  const referencedParts = coalNote ? [...editParts, ...officeCoalNoteFields.map(field => ({ field }))] : editParts;

  const parts: EnergyParagraphPart[] = [];
  let offset = 0;
  let text = "";
  for (const marker of revised.matchAll(proposalFieldMarker)) {
    const part = referencedParts[Number(marker[1])] as { field: string };
    text += revised.slice(offset, marker.index);
    offset = marker.index + marker[0].length;
    if (retired?.has(part.field)) {
      // Keep custom prose that used to reference a field outside the shortened paragraph.
      text += part.field === "perPersonWater" ? "" : values[part.field]?.trim() || "待核";
      continue;
    }
    if (text) parts.push(text);
    parts.push(part);
    text = "";
  }
  text += revised.slice(offset);
  if (text) parts.push(text);
  return parts;
}

function reviseBenchmarkDeductionEdit(edit: EnergyParagraphEdit): EnergyParagraphEdit {
  if (!Array.isArray(edit)) return edit;
  const index = edit.findIndex(part => typeof part !== "string" && part.field === "heatingSupplementCoal");
  if (index === -1) return edit;
  const preceding = edit[index - 1];
  const following = edit[index + 1];
  const oldIntro = /[，。](?:其中)?电力和燃气中需另行扣除的供暖折标量为$/u;
  const oldUnit = /^\s*tce。/u;
  if (typeof preceding !== "string" || typeof following !== "string" || !oldIntro.test(preceding) || !oldUnit.test(following)) {
    return edit.map((part, position) => position === index ? { field: "heatingDeductionCoal" } : part);
  }
  const slot = (position: number) => `\0${position}\0`;
  const clause = officeBenchmarkDeductionText(slot(0), slot(1), slot(2));
  const text = preceding.replace(oldIntro, "。") + clause + following.replace(oldUnit, "");
  const parts = text.split(proposalFieldMarker).map((part, position) =>
    position % 2 === 0 ? part : { field: officeBenchmarkDeductionFields[Number(part)]! });
  return [...edit.slice(0, index - 1), ...parts, ...edit.slice(index + 2)];
}

function reviseEffectForecastEdit(id: string, edit: EnergyParagraphEdit): EnergyParagraphEdit {
  if (id === "p157") {
    const baselineNote = /仅按原方案列示的电、热、汽油三项及费用折算供热量，初算基准年综合能耗约[\d,.]+ *tce、碳排放约[\d,.]+ *tCO₂。供热实测基线和燃气统计范围待核，综合基准值及相应强度均待核。/u;
    const parts: EnergyParagraphPart[] = [];
    let changed = false;
    for (const part of Array.isArray(edit) ? edit : [edit]) {
      if (typeof part !== "string") { parts.push(part); continue; }
      const text = reviseEffectForecastNote(part);
      const matched = baselineNote.exec(text);
      if (!matched) {
        parts.push(text);
        changed ||= text !== part;
      } else {
        const [coal, carbon] = officeBaselineNoteFields;
        parts.push(text.slice(0, matched.index) + "按当前统计的能源用量和系数计算，基准年综合能耗为", { field: coal },
          " tce、碳排放为", { field: carbon }, " tCO₂。供热实测基线和燃气统计范围依据计量台账核定。" + text.slice(matched.index + matched[0].length));
        changed = true;
      }
    }
    return changed ? parts : edit;
  }
  if (!Array.isArray(edit)) return edit;
  if (id === "t8-r3-c2-p0" && edit.length === 2 && typeof edit[0] !== "string" && edit[0]?.field === "baselineHeat"
    && edit[1] === "（费用折算，待实测）") return [edit[0], "（优先采用实测热量）"];
  if (id === "t8-r3-c3-p0" && edit.length === 3 && edit[0] === "待核（初算" && edit[2] === "）"
    && typeof edit[1] !== "string" && edit[1]?.field === "retrofitHeat") return [{ field: "proposalRetrofitHeat" }];
  if (id !== "p155" && id !== "p271" && !/^t8-r[3-7]-c[34]-p0$|^t15-r8-c[245]-p0$/u.test(id)) return edit;
  if (!edit.some(part => typeof part !== "string" && Object.hasOwn(proposalEffectLinks, part.field))) return edit;
  return edit.map(part => typeof part !== "string" && Object.hasOwn(proposalEffectLinks, part.field)
    ? { ...part, field: proposalEffectLinks[part.field]! } : part);
}

// Insert the shared model and per-unit links into saved reports while keeping site findings and their citations.
function reviseTransformerScopeEdit(id: string, edit: EnergyParagraphEdit, reconciledSiteCapacity: boolean): EnergyParagraphEdit {
  if (!Array.isArray(edit)) return edit;
  const has = (field: string) => edit.some(part => typeof part !== "string" && part.field === field);
  if (id === "p99" && has("transformerTotalCapacity")) {
    return edit.map(part => {
      if (typeof part !== "string") return part;
      const site = part.replace("。供配电系统配置", "。院区供配电系统配置");
      return reconciledSiteCapacity ? site.replace("kVA，容量待核。主要用能系统为", "kVA。主要用能系统为") : site;
    });
  }
  if (has("transformerOldModel")) return edit;
  if (id === "p246" && has("transformerRetrofitScope")) {
    return [...edit.map(part => typeof part === "string" ? part.replace("拟更换设备为", "改造范围为") : part), ...transformerUnitBasisParts];
  }
  if (id === "p264" && has("baselineYearUsed") && edit.some(part => typeof part === "string" && part.includes("变压器"))) {
    return [...edit, ...transformerTableNoteParts];
  }
  const scope: EnergyParagraphPart[] = ["本项将", { field: "transformerOldModel" }, "更换为", { field: "transformerNewModel" },
    "，共", { field: "transformerRetrofitCount" }, "台。"];
  if (id === "p250" && has("transformerInvestmentUsed")) return [...scope, ...edit];
  if (id === "t14-r6-c1-p0" && has("transformerNewModel")) return ["原型号", { field: "transformerOldModel" }, "，拟选", ...edit];
  if (["p270", "p252", "p248"].includes(id) && has("transformerAuditSavingKwh")) {
    const updated = edit.flatMap(part => typeof part !== "string" && part.field === "transformerAuditSavingKwh"
      ? [{ ...part }, "kWh（单台），按更换台数合计", { field: "transformerAuditTotalSavingKwh" }] : [part]);
    return id === "p252" ? updated : [...scope, ...updated];
  }
  return edit;
}

function reviseAnnualCostNote(parts: EnergyParagraphPart[], version: number): EnergyParagraphPart[] {
  // NUL cannot occur in editor text. This keeps text and links together when a saved edit merged adjacent runs.
  const encode = (runs: EnergyParagraphPart[]) => runs.map(run => typeof run === "string" ? run : `\0${run.field}\0`).join("");
  let text = encode(parts);
  if (text.includes("\0rainDesignSavingCost\0")) return parts;
  const legacyAmount = (field: string) => `(?:\0${field}\0|【待核】|[\\d,.]+)`;
  const previousSummary = new RegExp(
    "按可兑现的年度费用口径测算，节约电费" + legacyAmount("annualElectricitySavingCost") +
    "元、节约水费" + legacyAmount("annualWaterSavingCost") + "元、节约热费" + legacyAmount("annualHeatSavingCost") +
    "元。扣除改造新增运维费用" + legacyAmount("annualIncrementalOpexUsed") +
    "元/年，核定年净节约费用为" + legacyAmount("annualRealizableNetSaving") + "元/年。", "u");
  if (previousSummary.test(text)) {
    text = text.replace(previousSummary, encode(officeAnnualCostParts).trimStart());
  } else if (/\x00(?:annualWaterSavingCost|annualIncrementalOpexUsed|annualRealizableNetSaving)\x00/u.test(text)) {
    // Keep wording and citations in manually edited summaries while retiring their old fee links.
    text = text.replace("按可兑现的年度费用口径测算", "按年度费用测算")
      .replace(/、节约水费\x00annualWaterSavingCost\x00元/u, "")
      .replace(/扣除改造新增运维费用\x00annualIncrementalOpexUsed\x00元\/年，?/u, "")
      .replace(/核定年净节约费用为\x00annualRealizableNetSaving\x00元\/年。?/u, "")
      .replaceAll("\0annualWaterSavingCost\0", "\0rainDesignSavingCost\0")
      .replace(/\x00(?:annualIncrementalOpexUsed|annualRealizableNetSaving)\x00(?:元\/年)?/gu, "见投资运营测算表");
    text += "\n\n" + encode(officeRainDesignCostParts);
  } else {
    return [...parts, ...(version < realizableSavingRevisionVersion ? officeAnnualCostParts : ["\n\n", ...officeRainDesignCostParts])];
  }
  return text.split(/(\x00\w+\x00)/u).filter(Boolean).map(run => run.startsWith("\0") ? { field: run.slice(1, -1) } : run);
}

const retiredRainProposalFields = new Set(["rainBuildings", "rainUnitsPerBuilding", "rainBaseUnitCost", "rainOtherMeasuresBaseCost"]);

function reviseSavedRainwaterEdit(id: string, edit: EnergyParagraphEdit, values: EnergyState["values"]): EnergyParagraphEdit {
  const original = (typeof edit === "string" ? [edit] : edit).map(part => typeof part === "string" ? part : `\0${part.field}\0`).join("");
  let revised = original.replace(/(?:可兑现|预计)?年节约水费(?=\s*\x00annualRealizableWaterSavingCost\x00)/gu, "预计年节约水费")
    .replaceAll("\0annualRealizableWaterSavingCost\0", "\0annualWaterSavingCost\0");
  if (id === "p211") {
    revised = revised.replace("依据现有回用设施和实测用水记录，核定可由雨水替代的自来水用途及用量\0rainReplaceableDemandM3\0。",
      "结合现有回用设施和用水记录，确定适宜采用雨水回用的用途。");
  }
  if (id === "p215") {
    revised = revised.replace("按\0rainBuildings\0栋建筑每栋楼下设置\0rainUnitsPerBuilding\0套、\0rainTankVolume\0m³ 室外耐候 PE 回收桶估算，",
      "本项目拟配置\0rainTotalUnits\0套室外耐候 PE 回收桶，单套公称容积\0rainTankVolume\0m³，");
  }
  if (id === "p217") {
    revised = revised.replace("基准年用水量取表1-3同范围数据。按基准年用水量×目标节水率、有效雨水回用量、可替代自来水需求三者的较小值，",
      "基准年用水量取表1-3同范围数据，乘以设计节水率后，")
      .replace("有效回用量依据\0rainSavingsSource\0核定。", "")
      .replace("年节约水费（元）＝核定替代水量（m³）×适用水价（元/m³）。", "预计年节约水费按设计节水量乘以测算水价计算。")
      .replace(/(?:雨水回收桶\x00rainTotalUnits\x00套，)?预计投资\x00rainInvestmentEstimateWan\x00。/gu,
        "雨水回收投资\0waterInvestmentUsed\0元。");
  }
  revised = revised.replace(/\x00(\w+)\x00/gu, (token, field: string) =>
    retiredRainProposalFields.has(field) ? values[field]?.trim() || "待核" : token);
  if (revised === original) return edit;
  return typeof edit === "string" ? revised : revised.split(/(\x00\w+\x00)/u).filter(Boolean)
    .map(part => part.startsWith("\0") ? { field: part.slice(1, -1) } : part);
}

function migrateRainwaterScheme(stored: StoredEnergy): StoredEnergy {
  const { state } = stored;
  const previous = stored.retiredTemplateData;
  const archived: DraftArchive = {
    values: { ...previous?.values }, edits: { ...previous?.edits }, conflicts: [...previous?.conflicts ?? []],
    provenance: { ...previous?.provenance },
  };
  const retain = (id: string) => retiredRainProposalFields.has(id) ? undefined : id;
  const values = remapRecord(state.values, retain, archived.values);
  const provenance = remapRecord(stored.provenance, retain, archived.provenance);
  const conflicts = state.conflicts.filter(conflict => {
    if (retain(conflict.field)) return true;
    archived.conflicts.push(conflict);
    return false;
  });
  const edits = { ...state.edits };
  const hashes = { ...stored.reportParagraphHashes };
  for (const [id, edit] of Object.entries(edits)) {
    const updated = reviseSavedRainwaterEdit(id, edit, archived.values);
    if (updated === edit) continue;
    archived.edits[id] ??= edit;
    edits[id] = updated;
    if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
  }
  return {
    ...stored,
    state: { ...state, values, edits, conflicts },
    provenance,
    ...(stored.reportParagraphHashes ? { reportParagraphHashes: hashes } : {}),
    ...(Object.values(archived).some(items => Object.keys(items).length) ? { retiredTemplateData: archived } : {}),
  };
}

const retiredTransformerInvestmentFields = new Set(["transformerBaseUnitCost", "transformerOtherMeasuresBaseCost"]);
const transformerInvestmentCells = new Set(["t14-r6-c2-p0", "t15-r6-c6-p0"]);

export function currentTransformerInvestmentEdit(id: string, edit: EnergyParagraphEdit): EnergyParagraphEdit | undefined {
  if (transformerInvestmentCells.has(id)) return;
  const parts = typeof edit === "string" ? [edit] : edit;
  const original = parts.map(part => typeof part === "string" ? part : `\0${part.field}\0`).join("");
  let revised = original;
  if (id === "p250") {
    revised = revised
      .replace(/单台购置、运输、安装和试验调试基础费用预计为[^。\n]+元\s*[\/／]\s*台。\s*按项目预算分摊，本项投资预计为\s*(?:\x00(?:transformerInvestmentUsed|transformerInvestment)\x00|【[^】]+】|[\d,.，]+)\s*元。/u,
        "变压器改造投资按核定含税总额计列，金额为\0transformerInvestmentUsed\0元。")
      .replace(/购置、运输、安装和试验调试费用预计为\s*(?:\x00(?:transformerInvestmentUsed|transformerInvestment)\x00|【[^】]*】|[\d,.，]+)\s*元。/u,
        "变压器改造投资按核定含税总额计列，金额为\0transformerInvestmentUsed\0元。");
  }
  if (id === "p250" || id === "p270") revised = revised.replaceAll("\0transformerInvestment\0", "\0transformerInvestmentUsed\0");
  revised = revised.replace(/\x00(\w+)\x00/gu, (marker, field: string) =>
    retiredTransformerInvestmentFields.has(field) ? "待核" : marker);
  if (revised === original) return edit;
  return revised.split(/(\x00\w+\x00)/u).filter(Boolean)
    .map(part => part.startsWith("\0") ? { field: part.slice(1, -1) } : part);
}

function migrateTransformerInvestment(stored: StoredEnergy): StoredEnergy {
  const { state, retiredTemplateData } = stored;
  const archived: DraftArchive = {
    values: { ...retiredTemplateData?.values }, edits: { ...retiredTemplateData?.edits },
    conflicts: [...retiredTemplateData?.conflicts ?? []], provenance: { ...retiredTemplateData?.provenance },
  };
  const retain = (id: string) => retiredTransformerInvestmentFields.has(id) ? undefined : id;
  const values = remapRecord(state.values, retain, archived.values);
  const provenance = remapRecord(stored.provenance, retain, archived.provenance);
  const conflicts = state.conflicts.filter(conflict => {
    if (retain(conflict.field)) return true;
    archived.conflicts.push(conflict);
    return false;
  });
  const edits = { ...state.edits };
  const hashes = { ...stored.reportParagraphHashes };
  for (const [id, edit] of Object.entries(edits)) {
    const revised = currentTransformerInvestmentEdit(id, edit);
    if (revised === edit) continue;
    archived.edits[id] ??= edit;
    if (revised === undefined) {
      delete edits[id];
      delete hashes[id];
    } else {
      edits[id] = revised;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(revised);
    }
  }
  return {
    ...stored, state: { ...state, values, conflicts, edits }, provenance,
    ...(stored.reportParagraphHashes ? { reportParagraphHashes: hashes } : {}),
    ...(Object.values(archived).some(items => Object.keys(items).length) ? { retiredTemplateData: archived } : {}),
  };
}

const sectionWaterDesignLinks: Record<string, string> = {
  annualWaterSaving: "proposalTargetAnnualWaterSaving", retrofitWater: "proposalTotalRetrofitWater",
  waterSavingsPct: "proposalTotalWaterSavingsPct", retrofitWaterPerPerson: "proposalTotalRetrofitWaterPerPerson",
};

export function migrateOfficeDraft(stored: StoredEnergy, template: EnergyTemplate): StoredEnergy {
  const version = stored.templateVersion ?? 1;
  if (version >= OFFICE_DRAFT_TEMPLATE_VERSION) return stored;
  if (version >= monitorInvestmentRevisionVersion) {
    const state = stored.state;
    const edits = { ...state.edits };
    const hashes = { ...stored.reportParagraphHashes };
    if (version < solarSizingInputsRevisionVersion) updateSavedSolarSizingInputs(edits, hashes);
    const migrated = {
      ...stored, templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION, state: { ...state, edits, revision: state.revision + 1 },
      ...(stored.reportParagraphHashes ? { reportParagraphHashes: hashes } : {}),
    };
    const rainMigrated = version < 37 ? migrateRainwaterScheme(migrated) : migrated;
    return migrateTransformerInvestment(version < solarPlacementRevisionVersion ? migrateSolarPlacements(rainMigrated) : rainMigrated);
  }
  const migratePreviousLayout = version < previousProposalLayoutVersion;
  const migrateCooperation = version < cooperationRevisionVersion;
  const revised = migrateOfficeDraftInputs(stored, template);
  const { state } = revised;
  const edits = { ...state.edits };
  const hashes = { ...revised.reportParagraphHashes };
  const archivedEdits: DraftArchive["edits"] = {};
  const fixedCells = new Map(template.blocks.flatMap(block => block.kind === "table" ? block.rows.flat(2) : [])
    .filter(paragraph => paragraph.fixedText).map(paragraph => [paragraph.id, paragraph]));
  const restoredTableInputs: Record<string, string> = {};
  for (const [id, edit] of Object.entries(edits)) {
    const fixedCell = fixedCells.get(id);
    if (fixedCell) {
      const [part] = fixedCell.parts;
      const field = typeof part === "object" && fixedCell.parts.length === 1
        ? template.fields.find(field => field.id === part.field && field.inputMode) : undefined;
      const literal = typeof edit === "string" ? edit.trim() : edit.every(part => typeof part === "string") ? edit.join("").trim() : "";
      if (field && !state.values[field.id]?.trim()) {
        const value = parseFinanceNumber(literal, field.unit);
        if (value >= 0 && (field.inputMode !== "numeric" || Number.isSafeInteger(value))) {
          restoredTableInputs[field.id] = String(value);
        }
      }
      archivedEdits[id] = edit;
      delete edits[id];
      delete hashes[id];
      continue;
    }
    const obsoleteSolarNarrative = id === "p206" && version < solarEstimationRevisionVersion && hashes[id] === officeEditHash(edit) &&
      (typeof edit === "string" ? [edit] : edit).some(part => typeof part === "string" &&
        /装机容量以院区白天可消纳负荷为边界确定|光伏(?:基础投资|预算分摊)|屋顶分布式光伏总投资额/u.test(part));
    const obsoleteLightingNarrative = id === "p193" && version < lightingInvestmentRevisionVersion &&
      (typeof edit === "string" ? [edit] : edit).some(part => typeof part === "string" ? part.includes("没有已确认总报价")
        : part.field === "lightingInstallationCost" || part.field === "lightingInvestment");
    const oldMonitorInvestment = version < monitorInvestmentRevisionVersion && monitorInvestmentParagraphs.has(id);
    const obsoleteMonitorNarrative = oldMonitorInvestment && hashes[id] === officeEditHash(edit) &&
      (id === "p226" || typeof edit === "string" || !edit.some(part => typeof part !== "string" && part.field === "monitorInvestmentUsed"));
    if ((id === "p206" && version < solarYieldNarrativeRevisionVersion) || obsoleteSolarNarrative || obsoleteLightingNarrative || obsoleteMonitorNarrative ||
        (id === "p241" && version < heatingForecastNarrativeRevisionVersion) ||
        (id === "p248" && version < transformerRouteNarrativeRevisionVersion) ||
        (version < transformerSummaryRevisionVersion && (id === "p252" || id === "p270" || /^t15-r6-c[1457]-p0$/u.test(id))) ||
        (version < tableWaterDesignRevisionVersion && /^t15-r[38]-c3-p0$/u.test(id)) ||
        (id === "t15-r3-c7-p0" && (version < rainPaybackRevisionVersion || Array.isArray(edit)
          && edit.some(part => typeof part !== "string" && part.field === "waterPayback")))) {
      archivedEdits[id] = edit;
      delete edits[id];
      delete hashes[id];
      continue;
    }
    const solarCapacityLink = version < solarEstimationRevisionVersion ? revisedSolarCapacityLinks[id] : undefined;
    if (solarCapacityLink && Array.isArray(edit) && edit.some(part => typeof part !== "string" && part.field === "solarGenerationCapacity")) {
      const updated = edit.map(part => typeof part !== "string" && part.field === "solarGenerationCapacity" ? { field: solarCapacityLink } : part);
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
      continue;
    }
    const lightingInvestmentLinks: Record<string, string> | undefined = version < lightingInvestmentRevisionVersion && /^(?:p265|t14-r1-c2-p0|t15-r1-c6-p0)$/u.test(id)
      ? { lightingInvestment: "lightingInvestmentUsed" } : undefined;
    const monitorInvestmentLinks: Record<string, string> | undefined = oldMonitorInvestment
      ? { monitorInvestment: "monitorInvestmentUsed" } : undefined;
    const effectLinks = lightingInvestmentLinks ?? monitorInvestmentLinks ?? tableHeatingEffectLinks.get(id)
      ?? (version < investmentEffectLinksRevisionVersion ? investmentEffectLinks.get(id) : undefined);
    if (effectLinks && Array.isArray(edit) && edit.some(part => typeof part !== "string" && Object.hasOwn(effectLinks, part.field))) {
      const updated = edit.map(part => typeof part !== "string" && Object.hasOwn(effectLinks, part.field)
        ? { field: effectLinks[part.field]! } : part);
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
      continue;
    }
    if (id === "p264") {
      const parts = (Array.isArray(edit) ? edit : [edit]).map(part => typeof part === "string" ? reviseWaterHeatingEffectsNote(part) : part);
      const updated = reviseAnnualCostNote(parts, version);
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
      continue;
    }
    const reviseWaterDecline = version < waterPerPersonDeclineRevisionVersion && id === "t8-r8-c4-p0";
    if (reviseWaterDecline && Array.isArray(edit) && edit.some(part => typeof part !== "string" && part.field === "waterPerPersonSavingsPct")) {
      const updated = edit.map(part => typeof part !== "string" && part.field === "waterPerPersonSavingsPct"
        ? { field: "proposalWaterPerPersonSavingsPct" } : part);
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
      continue;
    }
    if (version < rainInvestmentLinkRevisionVersion && id === "p217" && Array.isArray(edit)) {
      const updated = edit.map((part, index) => {
        if (typeof part !== "string") return part.field === "waterInvestment" ? { field: "rainInvestmentEstimateWan" } : part;
        const previous = edit[index - 1];
        return previous && typeof previous !== "string" && previous.field === "waterInvestment" ? part.replace(/^\s*元/u, "") : part;
      });
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
      continue;
    }
    if (id === "p267" && Array.isArray(edit)) {
      const updated = edit.map(part => {
        if (typeof part === "string") return reviseRainDesignForecastText(part);
        return Object.hasOwn(rainDesignForecastLinks, part.field) ? { field: rainDesignForecastLinks[part.field]! } : part;
      });
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
      continue;
    }
    const solarField = version < solarInvestmentLinkRevisionVersion && (id === "p266" || id === "t15-r2-c6-p0") ? "solarInvestmentUsed"
      : undefined;
    const rainSummary = version < rainInvestmentSummaryRevisionVersion && id === "t15-r3-c6-p0";
    const previousInvestment = rainSummary ? "waterInvestment" : "solarInvestment";
    const linkedInvestment = rainSummary ? "waterInvestmentUsed" : solarField;
    if (linkedInvestment && Array.isArray(edit) && edit.some(part => typeof part !== "string" && part.field === previousInvestment)) {
      const updated = edit.map(part => typeof part !== "string" && part.field === previousInvestment ? { field: linkedInvestment } : part);
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
      continue;
    }
    if (reviseWaterDecline || (migrateCooperation && (officeCooperationParagraphs.has(id) || id.startsWith("t11-r"))) ||
        (version < waterTargetTableRevisionVersion && officeWaterTargetTableCells.has(id))) {
      archivedEdits[id] = edit;
      delete edits[id];
      delete hashes[id];
      continue;
    }
    if (id === "p163") {
      const text = Array.isArray(edit) ? edit.filter(part => typeof part === "string").join("") : edit;
      if (/^按适用标准确定电力、供热、燃料及交通用能的计入范围。.*如需修正，列明条文、系数和修正值。$/su.test(text)) {
        delete edits[id];
        delete hashes[id];
      } else {
        const updated = reviseBenchmarkDeductionEdit(edit);
        if (updated !== edit) {
          edits[id] = updated;
          if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
        }
      }
      continue;
    }
    if (id === "p155" && version >= effectsRevisionVersion) continue;
    if (id === "p155" && (supersededEffectsText(edit) || hashes[id] === officeEditHash(edit))) {
      delete edits[id];
      delete hashes[id];
      continue;
    }
    if (!migratePreviousLayout && id !== "p155" && !(migrateCooperation && officeCooperationReferences.has(id)) && !(version < coalNoteRevisionVersion && id === "p114")
      && !(version < objectivesRevisionVersion && id === "p147")) continue;
    const updated = reviseProposalEdit(id, edit, state.values);
    if (updated === edit) continue;
    edits[id] = updated;
    if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
  }
  for (const id of retiredOfficeProposalParagraphs) {
    delete edits[id];
    delete hashes[id];
  }
  updateSavedSolarSizingInputs(edits, hashes);
  if (version < proposalEffectsForecastRevisionVersion) {
    for (const [id, edit] of Object.entries(edits)) {
      const updated = reviseEffectForecastEdit(id, edit);
      if (updated === edit) continue;
      edits[id] = updated;
      if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
    }
  }
  const summary = edits.p271;
  if (Array.isArray(summary)) {
    const updated = summary.map(part => typeof part !== "string" && Object.hasOwn(sectionWaterDesignLinks, part.field)
      ? { field: sectionWaterDesignLinks[part.field]! } : part);
    edits.p271 = updated;
    if (hashes.p271 === officeEditHash(summary)) hashes.p271 = officeEditHash(updated);
  }
  const siteCapacity = officeProjectInputDefaults(state.values).transformerTotalCapacity?.value;
  const reconciledSiteCapacity = Boolean(siteCapacity && Number(siteCapacity) === parseFinanceNumber(state.values.transformerTotalCapacity, "kVA")
    && !state.conflicts.some(conflict => conflict.field === "transformerTotalCapacity" && conflict.resolved === undefined));
  for (const [id, edit] of Object.entries(edits)) {
    const updated = reviseTransformerScopeEdit(id, edit, reconciledSiteCapacity);
    if (updated === edit) continue;
    edits[id] = updated;
    if (hashes[id] === officeEditHash(edit)) hashes[id] = officeEditHash(updated);
  }
  const exhibits = state.exhibits.map(exhibit => ({ ...exhibit, after: currentOfficeProposalAnchor(exhibit.after) }));
  const outline = state.outline && {
    added: state.outline.added.map(item => item.after ? { ...item, after: currentOfficeProposalAnchor(item.after) } : item),
    removed: state.outline.removed.filter(id => !retiredOfficeProposalParagraphs.has(id)),
  };
  const archive = revised.retiredTemplateData;
  const archived: DraftArchive = {
    values: { ...archive?.values }, edits: { ...archive?.edits, ...archivedEdits },
    conflicts: [...archive?.conflicts ?? []], provenance: { ...archive?.provenance },
  };
  const knownFields = new Set(template.fields.map(field => field.id));
  const activeField = (id: string) => knownFields.has(id) ? id : undefined;
  const values = { ...remapRecord(state.values, activeField, archived.values), ...restoredTableInputs };
  const provenance = remapRecord(revised.provenance, activeField, archived.provenance);
  if (officeProjectInputDefaults(values).transformerOldModel) {
    for (const [id, legacy] of Object.entries(legacyHuixianTransformerDescriptions)) {
      if (values[id] !== legacy || provenance[id] !== "测试合同能源管理项目调研模板.docx"
        || state.conflicts.some(conflict => conflict.field === id)) continue;
      archived.values[id] = legacy;
      archived.provenance[id] = provenance[id];
      delete values[id];
      delete provenance[id];
    }
  }
  const conflicts = state.conflicts.filter(conflict => {
    if (knownFields.has(conflict.field)) return true;
    archived.conflicts.push(conflict);
    return false;
  });
  return migrateTransformerInvestment(migrateSolarPlacements(migrateRainwaterScheme({
    ...revised,
    templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION,
    // Refresh old editor tabs before they can save with the previous paragraph fields.
    state: { ...state, revision: Math.max(state.revision, stored.state.revision + 1), edits, exhibits, values, conflicts,
      ...(outline ? { outline } : {}) },
    provenance,
    ...(revised.reportParagraphHashes ? { reportParagraphHashes: hashes } : {}),
    ...(Object.values(archived).some(items => Object.keys(items).length) ? { retiredTemplateData: archived } : {}),
  })));
}
