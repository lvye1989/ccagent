import { calculateOfficeFields } from "./template.js";
import { heatingCostItems, huixianHeatingWorkbookBasis, monitorCostItems } from "./office-formulas.js";
import { calculateEnergyFinance, getFinanceProposalInputs } from "./finance.js";
import { parseFinanceNumber } from "./finance-math.js";
import { financeReviewFields } from "./finance-export.js";
import { LIGHTING_OPTIMIZATION_TOOL_REQUEST, MONITORING_PLATFORM_TOOL_REQUEST, RAINWATER_TOOL_REQUEST, SOLAR_PV_TOOL_REQUEST, TRANSFORMER_EFFICIENCY_TOOL_REQUEST, WATER_SAVING_TOOL_REQUEST } from "./office-chat-intent.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import { officePvPlacements } from "./office-pv.js";
import { derivedSurveyFieldIds, derivedSurveyValues } from "./office-survey-form.js";
import type { EnergySnapshot } from "./types.js";
import { surveyValues, surveyWritableFields, surveyInputIds, publicFormulaIds, fieldById } from "./office-workbench-input.js";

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

function heatingEstimateInputs(basis: string | undefined): string[] {
  const amount = ["heatingInvestmentBasis", "heatingInvestment"];
  const details = [...heatingCostItems.flat(), "heatingIntegrationCost"];
  switch (basis?.trim()) {
    case "按总额计列": return amount;
    case "按明细估算": return ["heatingInvestmentBasis", ...details];
    case huixianHeatingWorkbookBasis: return ["heatingInvestmentBasis", ...details,
      "heatingOtherMeasuresBaseCost", "solarBudgetTotal", "contingencyPct"];
    default: return [...amount, ...details];
  }
}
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

export function evaluateSurvey(values: Record<string, string>, dependencies?: Map<string, Set<string>>) {
  const { withDefaults, defaultedInputs, projectDefaults } = withProjectDefaults(values);
  const results = calculateOfficeFields(withDefaults, dependencies, defaultedInputs);
  const calculations = Object.fromEntries(publicFormulaIds.flatMap(id => results[id] ? [[id, results[id]]] : []));
  const linkedValues = Object.fromEntries([...defaultedInputs].map(id => [id, withDefaults[id]!]));
  return { calculations, linkedValues, projectDefaults, surveyDerivedFieldIds: derivedSurveyFieldIds(withDefaults, results),
    surveyDerivedValues: derivedSurveyValues(withDefaults, results) };
}

export function evaluateEnergy(values: Record<string, string>, financeValues: Record<string, string> = {}, dependencies?: Map<string, Set<string>>,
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
  const heatingInputs = heatingEstimateInputs(resolved.heatingInvestmentBasis);
  for (const id of ["heatingInvestmentUsed", "heatingInvestmentUsedWan"]) calculations[id]!.adjustableInputs = heatingInputs;
  // Surface derived zeros without storing them as separately verified deductions.
  if (!resolved.heatingElectricityKwh?.trim() && calculations.baselineElectricity?.value === 0) linkedValues.heatingElectricityKwh = "0";
  if (!resolved.heatingGasM3?.trim() && parseFinanceNumber(resolved.gasM3, "m³") === 0) linkedValues.heatingGasM3 = "0";
  return {
    calculations, finance, linkedValues, projectDefaults,
    surveyDerivedFieldIds: derivedSurveyFieldIds(effective, preliminary),
    surveyDerivedValues: derivedSurveyValues(effective, preliminary),
  };
}

export function financeReportNote(finance: ReturnType<typeof calculateEnergyFinance>): string {
  const reviewNote = financeReviewFields(finance).length ? "依赖未核定参数的结果标为【待核】。" : "";
  return `已同步生成 ${finance.sections.length} 张投资运营测算表。${reviewNote}保存后随报告导出。`;
}
