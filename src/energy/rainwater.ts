import { calculateRainwaterTierEconomics, reviewRainwaterTierAssumptions,
  type RainwaterTierAssumptions, type RainwaterTierEconomics } from "./rainwater-tier-economics.js";

export type RainwaterMode = "sample" | "known" | "simulated";

export interface RainwaterInputs {
  mode: RainwaterMode;
  city: string;
  baselineM3: number;
  targetRatePct: number;
  unitCost: number;
  maxUnits: number;
  equipmentName?: string;
  unitAnnualM3?: number;
  roofProjectedM2?: number;
  connectedRoofM2?: number;
  runoffCoefficient?: number;
  firstFlushM3?: number;
  tankM3?: number;
  dailyDemandM3?: number;
  pumpM3PerDay?: number;
  dailyRainCsv?: string;
  tierAssumptions?: RainwaterTierAssumptions;
}

export interface RainwaterRainfall {
  days: { date: string; mm: number }[];
  label: string;
  location: string;
  years: number[];
  sourceUrl?: string;
  datasetId?: string;
}

interface RainwaterItem {
  label: string;
  quantity: number;
  unit: string;
  unitCost: number;
  subtotal: number;
}

interface RainwaterYear {
  year: number;
  reuseM3: number;
  overflowM3: number;
  unmetDemandM3: number;
}

export interface RainwaterTierResult extends RainwaterTierEconomics {
  id: string;
  units: number;
  eligible: boolean;
  meetsTarget: boolean;
  selected: boolean;
  investment: number;
  annualWaterSavingM3: number;
  sourceIds: string[];
}

export interface RainwaterResult {
  status: "feasible" | "unattainable";
  mode: RainwaterMode;
  city: string;
  baselineM3: number;
  targetRatePct: number;
  targetM3: number;
  units: number;
  annualReuseM3: number;
  savingRatePct: number;
  unitCost: number;
  investment: number;
  maxAnnualReuseM3: number;
  shortfallM3: number;
  items: RainwaterItem[];
  rainfall?: Omit<RainwaterRainfall, "days">;
  annualBreakdown?: RainwaterYear[];
  tiers?: RainwaterTierResult[];
}

const huixianPresetSourceId = "RAINWATER-HUIXIAN-PRESET-V1";
const huixianTiers = [
  { units: 0, reuse: 0 },
  { units: 11, reuse: 76.595475 },
  { units: 16, reuse: 121.49185 },
  { units: 22, reuse: 137.11555 },
] as const;

// The default unit price and preset yields use the Hui County screening estimate.
// The hydraulic defaults are explicitly editable illustrative parameters.
export const defaultRainwaterInputs: Readonly<RainwaterInputs> = {
  mode: "sample",
  city: "辉县市",
  baselineM3: 4025,
  targetRatePct: 3,
  unitCost: 3334,
  maxUnits: 22,
  roofProjectedM2: 550,
  runoffCoefficient: 0.8,
  firstFlushM3: 0.1,
  tankM3: 1,
  dailyDemandM3: 0.5,
};

export class RainwaterInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RainwaterInputError";
  }
}

function blanks(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && !value.trim());
}

function quantity(value: unknown, label: string): number {
  const numeric = typeof value === "string" ? Number(value.trim().normalize("NFKC")) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric) || numeric < 0) {
    throw new RainwaterInputError(`${label}须填写有限的非负数。`);
  }
  return numeric === 0 ? 0 : numeric;
}

export function reviewRainwaterInputs(raw: unknown, options?: { requireProjectInputs?: boolean }): RainwaterInputs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RainwaterInputError("请提供雨水回用测算参数。");
  }
  const entry = raw as Record<string, unknown>;
  const mode = entry.mode ?? defaultRainwaterInputs.mode;
  if (mode !== "sample" && mode !== "known" && mode !== "simulated") {
    throw new RainwaterInputError("请选择有效的雨水回用测算方式。");
  }
  const sampleFallback = !options?.requireProjectInputs || mode === "sample";
  const parameter = (key: keyof RainwaterInputs) =>
    blanks(entry[key]) && sampleFallback ? defaultRainwaterInputs[key] : entry[key];
  const city = parameter("city");
  if (typeof city !== "string" || !city.trim() || city.trim().length > 120) {
    throw new RainwaterInputError("请填写有效的项目城市或区县。");
  }
  if (mode === "sample" && !/^(?:河南省?)?(?:新乡市?)?辉县市?$/u.test(city.normalize("NFKC").replace(/\s+/gu, ""))) {
    throw new RainwaterInputError("辉县示例对应辉县市。其他项目地点可按日降雨模拟，或输入已核定的单套年回用量。");
  }

  const baselineM3 = quantity(parameter("baselineM3"), "年基准用水量");
  const targetRatePct = quantity(parameter("targetRatePct"), "目标节水率");
  const unitCost = quantity(parameter("unitCost"), "设备单价");
  const maxUnits = quantity(parameter("maxUnits"), "最大可安装数量");
  if (baselineM3 <= 0) throw new RainwaterInputError("年基准用水量须大于 0。");
  if (targetRatePct > 100) throw new RainwaterInputError("目标节水率须在 0% 到 100% 之间。");
  if (!Number.isSafeInteger(maxUnits)) throw new RainwaterInputError("最大可安装数量须为非负整数。");
  const largestReviewedCount = mode === "sample" ? Math.max(maxUnits, huixianTiers.at(-1)!.units) : maxUnits;
  if (!Number.isFinite(unitCost * largestReviewedCount)) throw new RainwaterInputError("请核对设备单价及数量。");

  const inputs: RainwaterInputs = {
    mode, city: mode === "sample" ? defaultRainwaterInputs.city : city.trim(),
    baselineM3, targetRatePct, unitCost, maxUnits,
  };
  if (!blanks(entry.equipmentName)) {
    if (typeof entry.equipmentName !== "string" || entry.equipmentName.trim().length > 100) {
      throw new RainwaterInputError("设备型号或名称须为不超过 100 字的文本。");
    }
    inputs.equipmentName = entry.equipmentName.trim();
  }
  const unitAnnualM3 = blanks(entry.unitAnnualM3) ? undefined : quantity(entry.unitAnnualM3, "单套年有效回用量");
  if (unitAnnualM3 !== undefined) inputs.unitAnnualM3 = unitAnnualM3;
  if (mode === "known" && unitAnnualM3 === undefined) {
    throw new RainwaterInputError("请填写本项目已核定的单套年有效回用量。");
  }

  const connectedOverride = !blanks(entry.connectedRoofM2);
  const roofProjectedM2 = blanks(entry.roofProjectedM2)
    ? (sampleFallback && mode === "simulated" && !connectedOverride ? defaultRainwaterInputs.roofProjectedM2 : undefined)
    : quantity(entry.roofProjectedM2, "屋面投影面积");
  const connectedRoofM2 = connectedOverride
    ? quantity(entry.connectedRoofM2, "接入水箱的落水管所服务的屋面面积")
    : roofProjectedM2 === undefined ? undefined : roofProjectedM2 / 3;
  if (roofProjectedM2 !== undefined) inputs.roofProjectedM2 = roofProjectedM2;
  if (connectedRoofM2 !== undefined) inputs.connectedRoofM2 = connectedRoofM2;
  if (mode === "simulated" && connectedRoofM2 === undefined) {
    throw new RainwaterInputError("请填写实际接入的汇水屋面面积或屋面投影面积。");
  }
  if (roofProjectedM2 !== undefined && connectedRoofM2 !== undefined && connectedRoofM2 > roofProjectedM2) {
    throw new RainwaterInputError("接入水箱的落水管所服务的屋面面积不能大于屋面投影面积。");
  }

  for (const [key, label, required] of [
    ["runoffCoefficient", "径流系数", true],
    ["firstFlushM3", "有雨日弃流量", true],
    ["tankM3", "单套水箱有效容积", true],
    ["dailyDemandM3", "日可替代用水需求", true],
    ["pumpM3PerDay", "日供水能力"],
  ] as const) {
    const value = blanks(entry[key]) ? (mode === "simulated" && sampleFallback ? defaultRainwaterInputs[key] : undefined) : entry[key];
    if (value !== undefined || mode === "simulated" && required) inputs[key] = quantity(value, label);
  }
  if (inputs.runoffCoefficient !== undefined && inputs.runoffCoefficient > 1) {
    throw new RainwaterInputError("径流系数须在 0 到 1 之间。");
  }
  if (mode === "simulated" && (inputs.tankM3 === 0 || !Number.isFinite(inputs.tankM3! * maxUnits))) {
    throw new RainwaterInputError("单套水箱有效容积须大于 0，请核对容积及数量。");
  }
  if (!blanks(entry.dailyRainCsv)) {
    if (typeof entry.dailyRainCsv !== "string") throw new RainwaterInputError("请提交逐日降雨 CSV 文本。");
    inputs.dailyRainCsv = entry.dailyRainCsv;
  }
  try {
    const assumptions = reviewRainwaterTierAssumptions(entry.tierAssumptions);
    if (assumptions) inputs.tierAssumptions = assumptions;
  } catch (error) {
    throw new RainwaterInputError(error instanceof Error ? error.message : "雨水分档测算参数无效。");
  }
  return inputs;
}

function money(value: number): number {
  const cents = value * 100;
  return cents < Number.MAX_SAFE_INTEGER ? Math.round(cents + cents * Number.EPSILON) / 100 : value;
}

function meets(actual: number, target: number): boolean {
  return actual >= target || target - actual <= Math.max(Math.abs(actual), Math.abs(target)) * Number.EPSILON * 8;
}

function result(inputs: RainwaterInputs, targetM3: number, units: number, reuse: number, maximum: number, rainfallSourceId?: string): RainwaterResult {
  const investment = money(units * inputs.unitCost);
  const meetsTarget = meets(reuse, targetM3);
  const assumptions = inputs.mode === "sample" ? undefined : inputs.tierAssumptions;
  const tiers: RainwaterTierResult[] = [];
  if (assumptions) {
    const economics = calculateRainwaterTierEconomics(units, investment, reuse, assumptions);
    const sourceIds = [...new Set([...(assumptions.sourceIds ?? []), ...(rainfallSourceId ? [rainfallSourceId] : [])])];
    tiers.push({
      ...economics, id: `rainwater-${inputs.mode}-${units}`, units, eligible: true, selected: true, meetsTarget,
      investment, annualWaterSavingM3: reuse, sourceIds,
      missing: units > 0 && !assumptions.sourceIds?.length ? [...economics.missing, "测算参数来源编号"] : economics.missing,
    });
  }
  return {
    status: meetsTarget ? "feasible" : "unattainable",
    mode: inputs.mode,
    city: inputs.city,
    baselineM3: inputs.baselineM3,
    targetRatePct: inputs.targetRatePct,
    targetM3,
    units,
    annualReuseM3: reuse,
    savingRatePct: reuse / inputs.baselineM3 * 100,
    unitCost: inputs.unitCost,
    investment,
    maxAnnualReuseM3: maximum,
    shortfallM3: meetsTarget ? 0 : targetM3 - reuse,
    items: units ? [{
      label: inputs.equipmentName ?? "雨水回用设备",
      quantity: units,
      unit: inputs.mode === "sample" ? "桶" : "套",
      unitCost: inputs.unitCost,
      subtotal: investment,
    }] : [],
    ...(tiers.length && { tiers }),
  };
}

function knownResult(inputs: RainwaterInputs, target: number): RainwaterResult {
  const perUnit = inputs.unitAnnualM3!;
  const maximum = Math.min(inputs.baselineM3, perUnit * inputs.maxUnits);
  if (!maximum) return result(inputs, target, 0, 0, 0);
  const achievable = Math.min(target, maximum);
  const floor = Math.min(inputs.maxUnits, Math.floor(achievable / perUnit));
  const units = meets(floor * perUnit, achievable) ? floor : floor + 1;
  return result(inputs, target, units, Math.min(inputs.baselineM3, perUnit * units), maximum);
}

function sampleResult(inputs: RainwaterInputs, target: number): RainwaterResult {
  const candidates = huixianTiers.map(({ units, reuse }) => ({
    units, reuse: Math.min(inputs.baselineM3, reuse), eligible: units <= inputs.maxUnits,
  }));
  const selectable = candidates.filter(option => option.eligible);
  const maximum = Math.max(...selectable.map(option => option.reuse));
  const achievable = Math.min(target, maximum);
  const selected = selectable.find(option => meets(option.reuse, achievable))!;
  const references = inputs.tierAssumptions?.sourceIds ?? [];
  const hasAssumptionSource = references.some(id => id !== huixianPresetSourceId);
  const tiers = candidates.map(option => {
    const { units, reuse, eligible } = option;
    const investment = money(units * inputs.unitCost);
    const economics = calculateRainwaterTierEconomics(units, investment, reuse, inputs.tierAssumptions);
    const sourceIds = units === 0 ? [huixianPresetSourceId] : [...new Set([huixianPresetSourceId, ...references])];
    return {
      ...economics, id: `rainwater-huixian-${units}`, units, eligible, selected: option === selected,
      meetsTarget: meets(reuse, target), investment, annualWaterSavingM3: reuse, sourceIds,
      missing: units > 0 && !hasAssumptionSource
        ? [...economics.missing, "测算参数来源编号"] : economics.missing,
    };
  });
  return { ...result(inputs, target, selected.units, selected.reuse, maximum), tiers };
}

const DAY_MS = 86_400_000;

function rainfallSteps(inputs: RainwaterInputs, days: RainwaterRainfall["days"]) {
  let previous: number | undefined;
  return days.map(({ date, mm }) => {
    const timestamp = Date.parse(date);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date ||
        (previous !== undefined && timestamp <= previous)) {
      throw new RainwaterInputError("逐日降雨日期须有效、按日期排列且没有重复。");
    }
    const carry = previous !== undefined && timestamp - previous === DAY_MS;
    previous = timestamp;
    const inflow = quantity(mm, "逐日降雨量") / 1000 * (inputs.connectedRoofM2 ?? 0) * inputs.runoffCoefficient!;
    if (!Number.isFinite(inflow)) throw new RainwaterInputError("请核对屋面面积和降雨量。");
    return { year: Number(date.slice(0, 4)), carry, inflow: Math.max(0, inflow - inputs.firstFlushM3!) };
  });
}

function waterBalance(inputs: RainwaterInputs, days: ReturnType<typeof rainfallSteps>, units: number): RainwaterYear[] {
  const capacity = units * inputs.tankM3!;
  const demand = inputs.dailyDemandM3!;
  const deliverable = Math.min(demand, inputs.pumpM3PerDay ?? Infinity);
  const years: RainwaterYear[] = [];
  let stock = 0;
  let annual: RainwaterYear | undefined;
  for (const day of days) {
    if (!day.carry) stock = 0;
    if (annual?.year !== day.year) {
      annual = { year: day.year, reuseM3: 0, overflowM3: 0, unmetDemandM3: 0 };
      years.push(annual);
    }
    const available = stock + day.inflow;
    const retained = Math.min(capacity, available);
    const delivered = Math.min(retained, deliverable, Math.max(0, inputs.baselineM3 - annual.reuseM3));
    annual.overflowM3 += available - retained;
    annual.reuseM3 += delivered;
    annual.unmetDemandM3 += demand - delivered;
    stock = retained - delivered;
  }
  return years;
}

function simulatedResult(inputs: RainwaterInputs, target: number, rainfall: RainwaterRainfall, fixedUnits?: number): RainwaterResult {
  if (!rainfall.days.length) throw new RainwaterInputError("请导入项目逐日降雨或安装相应地区的降雨数据包。");
  const days = rainfallSteps(inputs, rainfall.days);
  const evaluate = (units: number) => {
    const annual = waterBalance(inputs, days, units);
    const average = annual.reduce((sum, row) => sum + row.reuseM3 / annual.length, 0);
    return { annual, average };
  };
  const largest = evaluate(inputs.maxUnits);
  const achievable = Math.min(target, largest.average);
  let lower = fixedUnits ?? 0;
  let upper = fixedUnits ?? inputs.maxUnits;
  // Roof, demand and pump are fixed. Increasing the number of equal-volume
  // tanks cannot reduce usable water, so find the first sufficient count.
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    if (meets(evaluate(middle).average, achievable)) upper = middle;
    else lower = middle + 1;
  }
  const selected = lower === inputs.maxUnits ? largest : evaluate(lower);
  return {
    ...result(inputs, target, lower, selected.average, largest.average, rainfall.datasetId),
    annualBreakdown: selected.annual,
    rainfall: { label: rainfall.label, location: rainfall.location, years: selected.annual.map(entry => entry.year),
      ...(rainfall.sourceUrl ? { sourceUrl: rainfall.sourceUrl } : {}),
      ...(rainfall.datasetId ? { datasetId: rainfall.datasetId } : {}) },
  };
}

export function calculateRainwater(confirmed: RainwaterInputs, rainfall?: RainwaterRainfall, fixedUnits?: number): RainwaterResult {
  const inputs = reviewRainwaterInputs(confirmed);
  const target = inputs.baselineM3 / 100 * inputs.targetRatePct;
  if (fixedUnits !== undefined) {
    if (!Number.isSafeInteger(fixedUnits) || fixedUnits < 0 || fixedUnits > inputs.maxUnits) {
      throw new RainwaterInputError("分档设备数量须为安装上限内的非负整数。");
    }
    if (inputs.mode === "known") {
      const reuse = Math.min(inputs.baselineM3, inputs.unitAnnualM3! * fixedUnits);
      return result(inputs, target, fixedUnits, reuse, Math.min(inputs.baselineM3, inputs.unitAnnualM3! * inputs.maxUnits));
    }
    if (inputs.mode === "sample") {
      const sample = sampleResult(inputs, target);
      const selected = sample.tiers?.find(tier => tier.units === fixedUnits && tier.eligible);
      if (!selected) throw new RainwaterInputError("辉县示例仅支持 0、11、16、22 桶的预设档位。");
      return { ...result(inputs, target, fixedUnits, selected.annualWaterSavingM3, sample.maxAnnualReuseM3),
        tiers: sample.tiers?.map(tier => ({ ...tier, selected: tier === selected })) };
    }
    if (!rainfall?.days.length) throw new RainwaterInputError("请提供与项目地点对应的逐日降雨数据。");
    return simulatedResult(inputs, target, rainfall, fixedUnits);
  }
  if (inputs.mode === "sample") return sampleResult(inputs, target);
  if (inputs.mode === "known") return knownResult(inputs, target);
  if (!rainfall) throw new RainwaterInputError("请提供与项目地点对应的逐日降雨数据。");
  return simulatedResult(inputs, target, rainfall);
}
