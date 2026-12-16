import { requiredReportFacts } from "./energy-required-fields.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { buildOfficeInputCompleteness, type OfficeFallbackErrorSummary } from "./office-input-completeness.js";
import { evaluateEnergy } from "./office-proposal-evaluation.js";
import { officeTemplate } from "./template.js";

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
