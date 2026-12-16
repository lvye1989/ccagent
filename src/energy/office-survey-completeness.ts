import { requiredReportFacts } from "./energy-required-fields.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { buildOfficeInputCompleteness, type OfficeFallbackErrorSummary, type OfficeInputCompleteness } from "./office-input-completeness.js";
import { evaluateEnergy } from "./office-proposal-evaluation.js";
import { officeTemplate } from "./template.js";
import { surveyWritableFields } from "./office-workbench-input.js";

const reportFields = new Set<string>(requiredReportFacts.proposal);
const surveyedOutcomes = {
  lighting: ["lightingSavingKwh", "lightingInvestmentUsed"],
  solar: ["solarGenerationKwh", "solarCapacityKw", "solarInvestmentUsed"],
  rainwater: ["rainDesignSavingCost", "proposalTargetWaterSaving"],
  heating: ["proposalHeatingSavedGj", "heatingInvestmentUsed"],
  transformer: ["transformerBasisSavingKwh", "transformerInvestmentUsed"],
} as const;

export function surveyInputCompleteness(stored: StoredEnergy, fallbackErrors?: Readonly<Record<string, OfficeFallbackErrorSummary>>) {
  const { state, provenance } = stored;
  const dependencies = new Map<string, Set<string>>();
  const { linkedValues, projectDefaults, calculations } = evaluateEnergy(state.values, state.financeValues, dependencies, false);
  const provisionalEvidence = new Set(Object.entries(stored.surveyFieldSelections ?? {}).flatMap(([id, item]) =>
    state.values[id] === item.value && provenance[id] === item.source &&
      (item.evidence?.grade === "model_inference" || item.evidence?.sourceKind === "estimate" ||
        item.evidence?.sourceClassification?.kind === "estimate") ? [id] : []));
  const shared = { values: state.values, linkedValues, defaults: projectDefaults, calculations, dependencies, fields: officeTemplate.fields,
    conflicts: state.conflicts, provisionalEvidence, fallbackErrors };
  const report = buildOfficeInputCompleteness({ ...shared, calculationIds: [...reportFields], requiredReportFields: reportFields });
  const measurements = Object.fromEntries(Object.entries(surveyedOutcomes).map(([id, calculationIds]) =>
    [id, buildOfficeInputCompleteness({ ...shared, calculationIds })]));
  return { report, measurements };
}

type Field = OfficeInputCompleteness["fields"][number];
type ReadinessField = Pick<Field, "id" | "label" | "unit" | "status" | "fallback"> & { uses: string[] };
const statusOrder: Record<Field["status"], number> = {
  conflicted: 5, missing: 4, needs_review: 3, defaulted: 2, linked: 1, supplied: 0,
};

/** Public survey inputs only. Report and measurement outcomes expose their readiness, never editable finance data. */
export function surveyReadiness(revision: number, { report, measurements }: ReturnType<typeof surveyInputCompleteness>) {
  const groups = Object.entries({ report, ...measurements });
  const fields = new Map<string, ReadinessField>();
  for (const [use, completeness] of groups) {
    for (const { id, status, fallback } of completeness.fields) {
      const definition = surveyWritableFields.get(id);
      if (!definition || status === "supplied" || status === "linked") continue;
      const previous = fields.get(id);
      const { label, unit } = definition;
      if (!previous || statusOrder[status] > statusOrder[previous.status]) {
        fields.set(id, { id, label, unit, status, uses: [...(previous?.uses ?? []), use],
          ...(status === "defaulted" && fallback && { fallback }) });
      } else previous.uses.push(use);
    }
  }
  return { revision, outcomes: groups.map(([id, { status }]) => ({ id, status })),
    fields: [...fields.values()].sort((a, b) => statusOrder[b.status] - statusOrder[a.status] || a.label.localeCompare(b.label, "zh-CN")) };
}
