import { getEnergyOutlineAnchorIds } from "./outline.js";
import { financeMonetaryInputUnits } from "./finance.js";
import { parseCashFlowSeries, parseFinanceNumber } from "./finance-math.js";
import type { EnergyConflict, EnergyParagraphEdit, EnergyState, EnergyTemplate } from "./types.js";

export const OFFICE_DRAFT_TEMPLATE_VERSION = 3;

type DraftArchive = {
  values: Record<string, string>;
  edits: Record<string, EnergyParagraphEdit>;
  conflicts: EnergyConflict[];
  provenance: Record<string, string>;
};

export type StoredEnergy = {
  state: EnergyState;
  evidence: Record<string, string>;
  surveyBatches?: Record<string, string>;
  provenance: Record<string, string>;
  templateVersion?: number;
  retiredTemplateData?: DraftArchive;
  reportParagraphHashes?: Record<string, string>;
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
for (let year = 1; year <= 3; year++) {
  usageAliases.set(`historyElectricity${year}`, { target: `historyElectricityKwh${year}`, unit: "万kWh", preferSource: true });
  usageAliases.set(`historyWater${year}`, { target: `historyWaterM3${year}`, unit: "万m³", preferSource: true });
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
      const revised = item.after === null ? null : revisedAnchor(item.after);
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

export function migrateOfficeDraft(stored: StoredEnergy, template: EnergyTemplate): StoredEnergy {
  const version = stored.templateVersion ?? 1;
  if (version >= OFFICE_DRAFT_TEMPLATE_VERSION) return stored;
  const revised = version < 2 ? migrateRevisedOutline(stored, template) : stored;
  const { state } = revised;
  const retired = revised.retiredTemplateData;
  const archived: DraftArchive = {
    values: { ...retired?.values }, edits: { ...retired?.edits }, conflicts: [...retired?.conflicts ?? []], provenance: { ...retired?.provenance },
  };
  const units = new Map(template.fields.map(field => [field.id, field.unit]));
  const values = Object.fromEntries(Object.entries(state.values).map(([id, value]) => [id, reviseMoney(id, value, units.get(id))]));
  const provenance = { ...revised.provenance };
  for (const [id, { target, unit, preferSource }] of usageAliases) {
    const value = values[id];
    if (value === undefined) continue;
    const amount = parseFinanceNumber(value, unit);
    const chosen = Number.isFinite(amount) && (preferSource || !Number.isFinite(parseFinanceNumber(values[target], units.get(target))));
    const discarded = chosen ? target : id;
    if (values[discarded] !== undefined) archived.values[discarded] = values[discarded];
    if (provenance[discarded] !== undefined) archived.provenance[discarded] = provenance[discarded];
    if (chosen) {
      values[target] = numberText(amount * 10000);
      if (provenance[id]) provenance[target] = provenance[id];
      else delete provenance[target];
    }
    delete values[id];
    delete provenance[id];
  }
  const conflicts = state.conflicts.map(conflict => {
    const { field } = conflict;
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
  const financeValues = state.financeValues && Object.fromEntries(Object.entries(state.financeValues)
    .map(([id, value]) => [id, reviseMoney(id, value, financeMonetaryInputUnits.get(id))]));
  return {
    ...revised, templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION,
    // Tabs opened under the old unit contract must reload before writing money fields.
    state: { ...state, revision: state.revision + 1, values, conflicts, ...(financeValues ? { financeValues } : {}) },
    provenance,
    ...(Object.values(archived).some(items => Object.keys(items).length) ? { retiredTemplateData: archived } : {}),
  };
}
