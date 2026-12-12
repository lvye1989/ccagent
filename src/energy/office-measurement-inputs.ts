import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { monitorCostItems, usesBudgetInvestmentEstimate } from "./office-formulas.js";
import { parseFinanceNumber } from "./finance-math.js";
import { LIGHTING_OPTIMIZATION_TOOL_REQUEST, MONITORING_PLATFORM_TOOL_REQUEST, SOLAR_PV_TOOL_REQUEST, TRANSFORMER_EFFICIENCY_TOOL_REQUEST } from "./office-chat-intent.js";
import { EnergyError } from "./energy-error.js";
import { officePvPlacements, pvMountType } from "./office-pv.js";
import { defaultLightingInstallationUnitCost, lightingRows, noMeteringPoint } from "./office-fields.js";
import { defaultRainwaterInputs, reviewRainwaterInputs, type RainwaterInputs } from "./rainwater.js";
import { rainwaterProjectAssumptionFields } from "./rainwater-tier-economics.js";
import { rainwaterSurveyFirstFlushDefault } from "./rainwater-survey-defaults.js";
import { projectRainfallLocality } from "./rainfall-locality.js";
import { defaultWaterSavingInputs, previewWaterSaving, reviewWaterSavingInputs, type WaterSavingDraftInputs } from "./water-saving.js";
import { calculateLightingOptimization, previewLightingOptimization, reviewLightingOptimizationInputs, type LightingOptimizationInputs, type LightingOptimizationResult } from "./lighting-optimization.js";
import { calculateMonitoringPlatform, monitoringMeterRows, reviewMonitoringPlatformInputs, type MonitoringPlatformInputs, type MonitoringPlatformResult } from "./monitoring-platform.js";
import { calculateSolarPv, reviewSolarPvInputs, solarPvInputFields, type SolarPvInputs, type SolarPvResult } from "./solar-pv.js";
import { calculateTransformerEfficiency, reviewTransformerEfficiencyInputs, transformerEfficiencyInputFields, type TransformerEfficiencyInputs, type TransformerEfficiencyResult } from "./transformer-efficiency.js";
import type { EnergyLightingOptimizationOperation, EnergyMonitoringPlatformOperation, EnergyRainwaterOperation, EnergySnapshot, EnergySolarPvOperation, EnergyState, EnergyTransformerEfficiencyOperation, EnergyWaterSavingOperation, ReviewedEnergyMeasurement } from "./types.js";
import { fieldById, type Body } from "./office-workbench-input.js";

const connectedRoofDefaultSource = "暂估：屋面投影面积的三分之一";
const connectedRoofConflict = "资料冲突 · 请核对实际接入面积";

export type OfficeMeasurementData = Pick<EnergySnapshot, "state" | "surveySources" | "projectDefaults" | "calculations" | "linkedValues">
  & { excludedInputIds?: ReadonlySet<string>; projectOnly?: boolean };

function inputNumber(data: OfficeMeasurementData, id: string, max = Infinity) {
  const value = parseFinanceNumber(data.state.values[id], fieldById.get(id)?.unit);
  return Number.isFinite(value) && value >= 0 && value <= max ? value : undefined;
}

function inputSource(data: OfficeMeasurementData, id: string, label = fieldById.get(id)?.label ?? "调研参数") {
  const source = data.surveySources[id];
  return source ? `当前项目 · ${label}（${source}）` : `当前项目 · ${label}`;
}

function referenceSource(data: OfficeMeasurementData, id: string) {
  const reference = data.projectDefaults[id];
  return reference ? `${reference.sources?.[0]?.label ?? "方案默认值"} · ${reference.description}` : "工具默认 · 请核对";
}

function calculatedSource(data: OfficeMeasurementData, calculationId: string, fallback: string, inputId?: string) {
  const source = data.surveySources[calculationId] ?? (inputId ? data.surveySources[inputId] : undefined);
  return source ? `${fallback}（${source}）` : fallback;
}

export function previousEnergyMeasurement<Result>(operation?: { id: string; result?: Result; previousResult?: { operationId: string; result: Result } }) {
  return operation?.result ? { operationId: operation.id, result: operation.result } : operation?.previousResult;
}

function lightingOptimizationStart(snapshot: OfficeMeasurementData): EnergyLightingOptimizationOperation {
  const { values } = snapshot.state;
  const sources: Record<string, string> = {};
  const groups: EnergyLightingOptimizationOperation["inputs"]["groups"] = lightingRows.flatMap((defaultName, index) => {
    const id = `lamp${index + 1}`;
    const count = inputNumber(snapshot, `${id}Count`, 1_000_000_000);
    if (count === 0 || !["Name", "Count", "BeforeW", "AfterW", "UnitCost", "Hours"].some(key => values[id + key]?.trim())) return [];
    const name = values[`${id}Name`]?.trim();
    const group: EnergyLightingOptimizationOperation["inputs"]["groups"][number] = { id, name: name || defaultName, candidates: [] };
    const groupSource = `groups.${id}`;
    sources[`${groupSource}.name`] = name ? inputSource(snapshot, `${id}Name`) : "方案灯型目录 · 请核对";
    if (count !== undefined && Number.isSafeInteger(count)) {
      group.count = count;
      sources[`${groupSource}.count`] = inputSource(snapshot, `${id}Count`);
    }
    for (const [key, suffix] of [["beforeW", "BeforeW"], ["annualHours", "Hours"]] as const) {
      const field = id + suffix;
      const amount = inputNumber(snapshot, field, key === "annualHours" ? 366 * 24 : Infinity);
      if (amount === undefined || (key === "beforeW" && amount === 0)) continue;
      group[key] = amount;
      sources[`${groupSource}.${key}`] = inputSource(snapshot, field);
    }
    const afterW = inputNumber(snapshot, `${id}AfterW`);
    const unitCost = inputNumber(snapshot, `${id}UnitCost`);
    if ((afterW !== undefined && afterW > 0) || unitCost !== undefined) {
      const candidateId = `${id}-proposal`;
      const candidateSource = `candidates.${candidateId}`;
      const candidate: typeof group.candidates[number] = { id: candidateId, name: "方案拟选灯具" };
      if (afterW !== undefined && afterW > 0) {
        candidate.afterW = afterW;
        sources[`${candidateSource}.afterW`] = inputSource(snapshot, `${id}AfterW`);
      }
      if (unitCost !== undefined) {
        candidate.unitCost = unitCost;
        sources[`${candidateSource}.unitCost`] = inputSource(snapshot, `${id}UnitCost`);
      }
      if (group.count !== undefined) {
        candidate.quantity = group.count;
        sources[`${candidateSource}.quantity`] = inputSource(snapshot, `${id}Count`);
      }
      group.candidates.push(candidate);
    }
    return [group];
  });
  const baseline = snapshot.calculations.lightingRetrofitElectricityKwh?.value;
  const electricityPrice = snapshot.calculations.basisElectricityPrice?.value;
  const projectInstallation = inputNumber(snapshot, "lightingInstallationUnitCost");
  const inputs: EnergyLightingOptimizationOperation["inputs"] = { groups };
  if (projectInstallation !== undefined) {
    inputs.installationUnitCost = projectInstallation;
    sources.installationUnitCost = inputSource(snapshot, "lightingInstallationUnitCost");
  } else if (!snapshot.excludedInputIds?.has("lightingInstallationUnitCost") && !values.lightingInstallationUnitCost?.trim()) {
    inputs.installationUnitCost = defaultLightingInstallationUnitCost;
    sources.installationUnitCost = referenceSource(snapshot, "lightingInstallationUnitCost");
  }
  const fallbackHours = inputNumber(snapshot, "lightingHours", 366 * 24);
  if (fallbackHours !== undefined) {
    inputs.fallbackHours = fallbackHours;
    sources.fallbackHours = inputSource(snapshot, "lightingHours");
  }
  if (groups.length) sources.groups = "当前项目 · 方案灯具清单，请核对计量范围和照明条件";
  if (typeof baseline === "number" && baseline >= 0) {
    inputs.baselineKwh = baseline;
    sources.baselineKwh = calculatedSource(snapshot, "lightingRetrofitElectricityKwh", "当前项目 · 改造范围照明基准电量，请核对计量范围",
      values.lightingRetrofitBaselineKwh?.trim() ? "lightingRetrofitBaselineKwh" : "lightingKwh");
  }
  if (typeof electricityPrice === "number" && electricityPrice >= 0) {
    inputs.electricityPrice = electricityPrice;
    sources.electricityPrice = calculatedSource(snapshot, "basisElectricityPrice", "当前项目 · 测算电价", "electricityPrice");
  }
  const previousResult = previousEnergyMeasurement(snapshot.state.lightingOptimization);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

function monitoringPlatformStart(snapshot: OfficeMeasurementData): EnergyMonitoringPlatformOperation {
  const sources: Record<string, string> = {};
  const value = (id: string) => snapshot.excludedInputIds?.has(id) ? "" :
    snapshot.state.values[id]?.trim() || snapshot.linkedValues[id]?.trim() || "";
  const source = (id: string) => snapshot.state.values[id]?.trim() ? inputSource(snapshot, id)
    : snapshot.projectDefaults[id] ? referenceSource(snapshot, id) : calculatedSource(snapshot, id, "当前项目 · 测算联动");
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
    if (target !== undefined) sources[`meterRows.${id}.target`] = source(`${id}Target`);
    if (installed !== undefined) sources[`meterRows.${id}.installed`] = source(`${id}Installed`);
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
        if (quantity !== undefined) sources[`investment.items.${id}.quantity`] = source(id);
        if (unitCost !== undefined) sources[`investment.items.${id}.unitCost`] = source(priceId);
        return { id, ...(quantity !== undefined && { quantity }), ...(unitCost !== undefined && { unitCost }) };
      }),
    },
  };
  for (const [key, field, provided] of [
    ["existingMeters.electric", "electricMeterCount", existingElectric], ["existingMeters.water", "waterMeterCount", existingWater],
    ["existingMeters.heat", "heatMeterCount", existingHeat], ["connectedMeters.electric", "monitorElectricMeters", connectedElectric],
    ["connectedMeters.water", "monitorWaterMeters", connectedWater], ["investment.total", "monitorInvestment", investmentTotal],
  ] as const) {
    if (provided !== undefined) sources[key] = source(field);
  }
  if (meters.some(row => row.target !== undefined || row.installed !== undefined)) sources.meterRows = "当前项目 · 计量点位表";
  if (Object.keys(inputs.existingMeters).length) sources.existingMeters = "当前项目 · 已核定的表计总数";
  if (Object.keys(inputs.connectedMeters).length) sources.connectedMeters = "当前项目 · 平台接入点位";
  const hasItemizedInputs = inputs.investment.items.some(item => item.quantity !== undefined || item.unitCost !== undefined);
  if (useDirect) sources["investment.mode"] = source("monitorInvestment");
  else if (hasItemizedInputs) sources["investment.mode"] = "当前项目 · 工程量清单";
  if (monitorCostItems.some(([, priceId]) => value(priceId) && !snapshot.state.values[priceId]?.trim() && snapshot.projectDefaults[priceId])) {
    sources.investment = "当前项目 · 工程量与项目参考单价，请核对报价";
  } else if (investmentTotal !== undefined || hasItemizedInputs) {
    sources.investment = "当前项目 · 投资或工程量清单";
  }
  const previousResult = previousEnergyMeasurement(snapshot.state.monitoringPlatform);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

function solarPvStart(snapshot: OfficeMeasurementData): EnergySolarPvOperation {
  const inputs: SolarPvInputs = {};
  const sources: Record<string, string> = {};
  const survey = snapshot.state.values;
  for (const key of solarPvInputFields) {
    if (snapshot.excludedInputIds?.has(key)) continue;
    const supplied = survey[key]?.trim();
    const fallback = snapshot.projectDefaults[key];
    const value = supplied || fallback?.value;
    if (!value) continue;
    try {
      Object.assign(inputs, reviewSolarPvInputs({ [key]: value }));
      sources[key] = supplied ? inputSource(snapshot, key) : referenceSource(snapshot, key);
    } catch {
      sources[key] = "调研值待核，请核对参数和单位。";
    }
  }
  if (!survey.solarAnnualElectricityKwh?.trim() && !snapshot.excludedInputIds?.has("solarAnnualElectricityKwh")) {
    const annual = snapshot.calculations.solarAnnualElectricityUsedKwh?.value;
    if (typeof annual === "number") {
      inputs.solarAnnualElectricityKwh = String(annual);
      sources.solarAnnualElectricityKwh = calculatedSource(snapshot, "solarAnnualElectricityUsedKwh", "当前项目 · 三年平均年用电量");
    }
  }
  if (!survey.solarMountType?.trim() && !snapshot.excludedInputIds?.has("solarMountType") && !officePvPlacements.some(site => inputs[site.capacityField])) {
    const description = [survey.solarMeasureName, survey.solarRoofSetup].filter(Boolean).join(" ");
    const inferred = description ? pvMountType(description) : undefined;
    if (inferred) {
      inputs.solarMountType = inferred;
      sources.solarMountType = "当前项目 · 铺设场地说明，请复核";
    }
  }
  const previousResult = previousEnergyMeasurement(snapshot.state.solarPv);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

function transformerEfficiencyStart(snapshot: OfficeMeasurementData): EnergyTransformerEfficiencyOperation {
  const inputs: TransformerEfficiencyInputs = {};
  const sources: Record<string, string> = {};
  const survey = snapshot.state.values;
  for (const key of transformerEfficiencyInputFields) {
    if (snapshot.excludedInputIds?.has(key)) continue;
    const supplied = survey[key]?.trim();
    if (supplied) {
      try {
        Object.assign(inputs, reviewTransformerEfficiencyInputs({ [key]: supplied }));
        sources[key] = inputSource(snapshot, key);
      } catch {
        sources[key] = "调研值待核，请核对参数和单位。";
      }
      continue;
    }
    if (key === "electricityPrice") {
      const price = snapshot.calculations.basisElectricityPrice?.value;
      if (typeof price === "number" && price >= 0) {
        inputs[key] = String(price);
        sources[key] = calculatedSource(snapshot, "basisElectricityPrice", "当前项目 · 账单折算测算电价");
        continue;
      }
    }
    const fallback = snapshot.projectDefaults[key];
    if (!fallback || fallback.requiresVerification || key === "transformerActualKva" || key === "transformerLoadPct"
      || key === "transformerInvestment" || (key === "transformerInBaseline" && fallback.value !== "待核")) continue;
    inputs[key] = fallback.value;
    sources[key] = referenceSource(snapshot, key);
  }
  const previousResult = previousEnergyMeasurement(snapshot.state.transformerEfficiency);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, ...(previousResult && { previousResult }) };
}

export type ReviewedTool<Draft extends object, Input extends Draft, Result, Preview> = {
  title: string;
  command: string;
  errorPrefix: string;
  id: import("./office-chat-intent.js").OfficeToolId;
  revisionField: string;
  get: (state: EnergyState) => ReviewedEnergyMeasurement<Draft, Result, Preview> | undefined;
  set: (state: EnergyState, operation: ReviewedEnergyMeasurement<Draft, Result, Preview>) => void;
  start: (snapshot: OfficeMeasurementData) => ReviewedEnergyMeasurement<Draft, Result, Preview>;
  review: (value: unknown) => Input;
  preview: (inputs: Input) => Preview;
  calculate: (inputs: Input, signal: AbortSignal) => Result | Promise<Result>;
};

export const lightingOptimizationTool: ReviewedTool<EnergyLightingOptimizationOperation["inputs"], LightingOptimizationInputs,
  LightingOptimizationResult, ReturnType<typeof previewLightingOptimization>> = {
  title: "照明系统优化", command: LIGHTING_OPTIMIZATION_TOOL_REQUEST,
  id: "lighting-optimization", errorPrefix: "ENERGY_LIGHTING_OPTIMIZATION", revisionField: "lightingOptimizationRevision",
  get: state => state.lightingOptimization, set: (state, operation) => { state.lightingOptimization = operation; },
  start: lightingOptimizationStart, review: reviewLightingOptimizationInputs,
  preview: previewLightingOptimization, calculate: calculateLightingOptimization,
};

export const monitoringPlatformTool: ReviewedTool<MonitoringPlatformInputs, MonitoringPlatformInputs,
  MonitoringPlatformResult, MonitoringPlatformResult> = {
  title: "能源监测平台系统", command: MONITORING_PLATFORM_TOOL_REQUEST,
  id: "monitoring-platform", errorPrefix: "ENERGY_MONITORING_PLATFORM", revisionField: "monitoringPlatformRevision",
  get: state => state.monitoringPlatform, set: (state, operation) => { state.monitoringPlatform = operation; },
  start: monitoringPlatformStart, review: reviewMonitoringPlatformInputs,
  preview: calculateMonitoringPlatform, calculate: calculateMonitoringPlatform,
};

export const solarPvTool: ReviewedTool<SolarPvInputs, SolarPvInputs, SolarPvResult, SolarPvResult> = {
  title: "分布式光伏测算", command: SOLAR_PV_TOOL_REQUEST,
  id: "solar-pv", errorPrefix: "ENERGY_SOLAR_PV", revisionField: "solarPvRevision",
  get: state => state.solarPv, set: (state, operation) => { state.solarPv = operation; },
  start: solarPvStart, review: reviewSolarPvInputs,
  preview: calculateSolarPv, calculate: calculateSolarPv,
};

export const transformerEfficiencyTool: ReviewedTool<TransformerEfficiencyInputs, TransformerEfficiencyInputs,
  TransformerEfficiencyResult, TransformerEfficiencyResult> = {
  title: "变压器能效提升测算", command: TRANSFORMER_EFFICIENCY_TOOL_REQUEST,
  id: "transformer-efficiency", errorPrefix: "ENERGY_TRANSFORMER_EFFICIENCY", revisionField: "transformerEfficiencyRevision",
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

export function rainwaterStart(snapshot: OfficeMeasurementData): EnergyRainwaterOperation {
  const { values } = snapshot.state;
  const baseline = snapshot.calculations.baselineWater?.value;
  const target = snapshot.excludedInputIds?.has("waterTargetPct") ? NaN
    : parseFinanceNumber(values.waterTargetPct || snapshot.linkedValues.waterTargetPct, "%");
  const { projectAddress, projectName } = values;
  const city = snapshot.excludedInputIds?.has("projectAddress") ? undefined
    : projectRainfallLocality(projectAddress, projectName) ?? projectAddress?.trim();
  const projectInputsRequired = Boolean(snapshot.projectOnly || projectName?.trim() || city || typeof baseline === "number" ||
    Number.isFinite(target) || values.rainCatchmentRoofType?.trim() ||
    rainwaterProjectAssumptionFields.some(([, id]) => values[id]?.trim()) ||
    Object.values(rainwaterSurveyParameters).some(id => values[id]?.trim()));
  const knownPerUnit = inputNumber(snapshot, "rainUnitAnnualM3");
  const inputs: EnergyRainwaterOperation["inputs"] = projectInputsRequired
    ? { mode: knownPerUnit !== undefined ? "known" : "simulated" } : { ...defaultRainwaterInputs };
  const sources: Record<string, string> = Object.fromEntries(Object.keys(inputs)
    .map(key => [key, projectInputsRequired ? "当前项目参数" : "辉县示例"]));
  if (typeof baseline === "number" && baseline > 0) {
    inputs.baselineM3 = baseline;
    sources.baselineM3 = calculatedSource(snapshot, "baselineWater", "当前项目 · 基准年用水量", "waterM3");
  }
  if (target >= 0 && target <= 100) {
    inputs.targetRatePct = target;
    sources.targetRatePct = values.waterTargetPct?.trim() ? inputSource(snapshot, "waterTargetPct") : referenceSource(snapshot, "waterTargetPct");
  }
  if (city) {
    inputs.city = city;
    sources.city = inputSource(snapshot, projectAddress?.trim() ? "projectAddress" : "projectName");
  }
  for (const [key, id] of Object.entries(rainwaterSurveyParameters) as
    Array<[keyof typeof rainwaterSurveyParameters, string]>) {
    if (snapshot.excludedInputIds?.has(id)) continue;
    const source = snapshot.projectDefaults[id];
    const isDefault = !values[id]?.trim() && Boolean(source);
    const field = fieldById.get(id)!;
    const amount = parseFinanceNumber(isDefault ? source!.value : values[id], field.unit);
    if (!Number.isFinite(amount) || amount < 0 || key === "runoffCoefficient" && amount > 1
      || key === "maxUnits" && !Number.isSafeInteger(amount)) continue;
    inputs[key] = amount;
    sources[key] = isDefault
      ? `${source!.sources?.[0]?.label ?? "初算依据"} · ${source!.description}`
      : snapshot.surveySources[id] || `项目调研 · ${field.label}`;
  }
  if (snapshot.excludedInputIds?.has("rainConnectedRoofM2")) {
    sources.connectedRoofM2 = connectedRoofConflict;
  } else if (inputs.roofProjectedM2 !== undefined && inputs.connectedRoofM2 === undefined) {
    sources.connectedRoofM2 = connectedRoofDefaultSource;
  }
  const waterPrice = snapshot.calculations.basisWaterPrice?.value;
  const analysisYears = parseFinanceNumber(snapshot.state.values.contractYears, "年");
  const discountRatePct = parseFinanceNumber(snapshot.state.values.discountPct, "%");
  const assumptions: NonNullable<RainwaterInputs["tierAssumptions"]> = {};
  if (typeof waterPrice === "number" && waterPrice >= 0) {
    assumptions.waterPrice = waterPrice;
    sources["tierAssumptions.waterPrice"] = calculatedSource(snapshot, "basisWaterPrice", "当前项目 · 测算水价", "waterPrice");
  }
  if (Number.isInteger(analysisYears) && analysisYears >= 1 && analysisYears <= 40) {
    assumptions.analysisYears = analysisYears;
    sources["tierAssumptions.analysisYears"] = inputSource(snapshot, "contractYears");
  }
  if (Number.isFinite(discountRatePct) && discountRatePct >= -99.99) {
    assumptions.discountRatePct = discountRatePct;
    sources["tierAssumptions.discountRatePct"] = inputSource(snapshot, "discountPct");
  }
  for (const [key, id, allowsNegative] of rainwaterProjectAssumptionFields) {
    const field = fieldById.get(id)!;
    const amount = parseFinanceNumber(values[id], field.unit);
    if (!Number.isFinite(amount) || !allowsNegative && amount < 0) continue;
    assumptions[key] = amount;
    sources[`tierAssumptions.${key}`] = snapshot.surveySources[id] || `项目调研 · ${field.label}`;
  }
  if (Object.keys(assumptions).length) inputs.tierAssumptions = assumptions;
  return { id: randomUUID(), revision: 0, status: "choose", inputs, sources, projectInputsRequired,
    previousResult: previousEnergyMeasurement(snapshot.state.rainwater) };
}

export function reviewRainwaterOperation(operation: EnergyRainwaterOperation, value: unknown, values: Record<string, string>,
  excludedInputIds?: ReadonlySet<string>): EnergyRainwaterOperation {
  if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
    throw new EnergyError("请填写有效的雨水回用参数。", 400, "ENERGY_RAINWATER_INPUT");
  }
  const supplied = value as Partial<RainwaterInputs> | undefined;
  const raw = { ...(supplied ?? operation.inputs) };
  const connectedRoofExcluded = excludedInputIds?.has("rainConnectedRoofM2") || operation.sources.connectedRoofM2 === connectedRoofConflict;
  const firstFlushExcluded = excludedInputIds?.has("rainFirstFlushM3");
  if (raw.mode === "simulated" && connectedRoofExcluded
    && !String(raw.connectedRoofM2 ?? "").trim()) {
    throw new EnergyError("实际接入面积的资料存在冲突，请核对并填写本次使用的面积。", 400, "ENERGY_RAINWATER_INPUT");
  }
  if (raw.mode === "simulated" && firstFlushExcluded && !String(raw.firstFlushM3 ?? "").trim()) {
    throw new EnergyError("有雨日弃流量的资料存在冲突，请核对并填写本次使用的弃流量。", 400, "ENERGY_RAINWATER_INPUT");
  }
  const surveyedConnectedRoof = connectedRoofExcluded ? NaN : parseFinanceNumber(values.rainConnectedRoofM2, "㎡");
  const previousFirstFlush = firstFlushExcluded ? undefined : rainwaterSurveyFirstFlushDefault(surveyedConnectedRoof, values.rainFirstFlushM3);
  const usesDefaultFlush = !firstFlushExcluded && (raw.firstFlushM3 == null || operation.sources.firstFlushM3 !== "本次输入" &&
    previousFirstFlush && String(raw.firstFlushM3) === previousFirstFlush.value);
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
    key, inputs.mode === "sample" && supplied && !Object.hasOwn(supplied, key) ? "辉县示例"
      : supplied && entry !== operation.inputs[key as keyof RainwaterInputs]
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

function prefillWaterSavingFaucet(snapshot: OfficeMeasurementData, sources: Record<string, string>): WaterSavingDraftInputs["faucets"][number] {
  const specification = snapshot.state.values.waterSavingFaucetSpecification?.trim();
  const row: WaterSavingDraftInputs["faucets"][number] = { id: "survey-faucet", name: specification || "调研水嘴组" };
  const sourceKey = `faucets.${row.id}`;
  sources[sourceKey] = "当前项目 · 节水器具调研";
  if (specification) sources[`${sourceKey}.name`] = inputSource(snapshot, "waterSavingFaucetSpecification");
  for (const [key, field] of Object.entries(waterSavingFaucetNumbers) as [keyof typeof waterSavingFaucetNumbers, string][]) {
    const value = inputNumber(snapshot, field, key === "minutesPerDay" ? 1440 : key === "daysPerYear" ? 366 : Infinity);
    if (value === undefined || key === "maxUnits" && !Number.isSafeInteger(value)) continue;
    row[key] = value;
    sources[`${sourceKey}.${key}`] = inputSource(snapshot, field);
  }

  const reference = snapshot.projectDefaults.waterSavingFaucetAfterLpm;
  if (!snapshot.state.values.waterSavingFaucetAfterLpm?.trim() && !snapshot.excludedInputIds?.has("waterSavingFaucetAfterLpm") && reference) {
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

export function waterSavingStart(snapshot: OfficeMeasurementData): EnergyWaterSavingOperation {
  const defaults = reviewWaterSavingInputs(defaultWaterSavingInputs);
  const values = snapshot.state.values;
  const baseline = snapshot.calculations.baselineWater?.value;
  const year = snapshot.calculations.baselineYearUsed?.value;
  const scope = values.waterSavingMeterScope?.trim();
  const hasFaucetSurvey = Boolean(values.waterSavingFaucetSpecification?.trim()) ||
    Object.values(waterSavingFaucetNumbers).some(field => values[field]?.trim());
  const hasProjectSurvey = Boolean(snapshot.projectOnly || values.projectName?.trim() || values.projectAddress?.trim() || values.baselineYear?.trim() || scope || hasFaucetSurvey) ||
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
    sources.baselineM3 = calculatedSource(snapshot, "baselineWater", "当前项目 · 基准年用水量", "waterM3");
  }
  if (scope) {
    inputs.meterScope = scope;
    sources.meterScope = inputSource(snapshot, "waterSavingMeterScope");
  }
  if (typeof year === "number" && Number.isInteger(year) && year >= 1000 && year <= 9999) {
    inputs.baselineYear = year;
    sources.baselineYear = calculatedSource(snapshot, "baselineYearUsed", "当前项目 · 基准年",
      values.baselineYear?.trim() ? "baselineYear" : "historyYear3");
  }
  for (const [key, field] of Object.entries(waterSavingProjectNumbers) as [keyof typeof waterSavingProjectNumbers, string][]) {
    const value = inputNumber(snapshot, field, key === "fixedCost" ? Infinity : 100);
    if (value === undefined) continue;
    inputs[key] = value;
    sources[key] = inputSource(snapshot, field);
  }
  const previousResult = previousEnergyMeasurement(snapshot.state.waterSaving);
  return { id: randomUUID(), revision: 0, status: "choose", inputs, defaults, sources, ...(previousResult && { previousResult }) };
}

export function reviewWaterSavingOperation(operation: EnergyWaterSavingOperation, body: Body): EnergyWaterSavingOperation {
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
