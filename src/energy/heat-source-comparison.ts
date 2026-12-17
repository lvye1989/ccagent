import { z } from "zod";
import { netPresentValue } from "./finance-math.js";

const amount = z.number().nonnegative().max(1e12);
const temperature = z.number().min(-100).max(100);
const costs = { investment: amount.optional(), annualOperatingCost: amount.optional() };
const bin = z.strictObject({
  temperatureC: temperature, hours: z.number().positive().max(8784),
  averageLoadKw: amount, peakLoadKw: amount.optional(),
}).refine(b => b.peakLoadKw === undefined || b.peakLoadKw >= b.averageLoadKw,
  { path: ["peakLoadKw"], message: "峰值热负荷不能低于平均热负荷。" });
const point = z.strictObject({ temperatureC: temperature, capacityKw: amount, cop: z.number().positive().max(100) });
const distinct = (values: number[]) => new Set(values).size === values.length;

export const heatSourceComparisonSchema = z.strictObject({
  basis: z.string().trim().min(1).max(1000).optional(),
  bins: z.array(bin).min(1).max(500)
    .refine(b => b.some(v => v.averageLoadKw > 0), "至少一档平均热负荷须大于零。")
    .refine(b => b.reduce((sum,v) => sum + v.hours, 0) <= 8784 + 1e-8, "各档时长合计不得超过全年时数。"),
  existing: z.strictObject({
    kind: z.enum(["gas", "purchased"]), boilerCapacityKw: amount.optional(),
    pricePerGj: amount.optional(), annualFixedCost: amount.optional(), carbonKgPerGj: amount.optional(),
  }),
  electricity: z.strictObject({
    pricePerKwh: amount.optional(), carbonKgPerKwh: amount.optional(), availableKw: amount.optional(),
  }).optional(),
  gas: z.strictObject({
    heatingValueMjPerM3: z.number().positive().max(1e6).optional(), efficiencyPct: z.number().positive().max(100).optional(),
    pricePerM3: amount.optional(), carbonKgPerM3: amount.optional(),
  }).optional(),
  commonAuxKw: amount.optional(), boilerAuxKw: amount.optional(),
  control: z.strictObject({
    sameServiceConfirmed: z.boolean(), savingPct: z.number().nonnegative().lt(100), ...costs,
  }).optional(),
  hybrid: z.strictObject({
    switchTemperaturesC: z.array(temperature).min(1).max(40).refine(distinct, "切换温度不能重复。"),
    boilerCapacityKw: amount.optional(), sourceModificationConfirmed: z.boolean().optional(),
    fullBackupRequired: z.boolean().optional(), purchasedHeatContractExitConfirmed: z.boolean().optional(),
    heatPump: z.array(point).min(1).max(100)
      .refine(points => distinct(points.map(p => p.temperatureC)), "热泵性能曲线的温度点不能重复。"),
    ...costs,
  }).optional(),
  finance: z.strictObject({
    analysisYears: z.number().int().min(1).max(40), discountRatePct: z.number().gt(-100).max(1000),
  }).optional(),
});

export type HeatSourceComparisonInput = z.infer<typeof heatSourceComparisonSchema>;
type Point = z.infer<typeof point>;
type Kind = "existing" | "control" | "hybrid";
type Value = number | null;
type Feasibility = "feasible" | "pending" | "infeasible";
type Quantities = {
  heatGj: Value; boilerHeatGj: Value; heatPumpHeatGj: Value; purchasedHeatGj: Value;
  gasM3: Value; heatPumpKwh: Value; boilerHours: Value; electricityKwh: Value;
  requiredElectricalKw: Value; requiredBoilerKw: Value;
};
type Dispatch = Quantities & {
  kind: Kind; feasibility: Feasibility; issues: string[]; missing: string[];
};
const unknown: Quantities = {
  heatGj: null, boilerHeatGj: null, heatPumpHeatGj: null, purchasedHeatGj: null, gasM3: null,
  heatPumpKwh: null, boilerHours: null, electricityKwh: null, requiredElectricalKw: null, requiredBoilerKw: null,
};
function finite(n: number): number {
  if (!Number.isFinite(n)) throw new RangeError("热源测算超出数值范围，请核对单位与参数。");
  return n;
}
function product(q: Value, rate: number | undefined): Value {
  if (q === 0) return 0;
  return q === null || rate === undefined ? null : finite(q * rate);
}
function sum(...values: Value[]): Value {
  return values.every((v): v is number => v !== null) ? finite(values.reduce((s,v) => s+v, 0)) : null;
}
function difference(a: Value, b: Value): Value { return a === null || b === null ? null : finite(a-b); }

// A single point is explicitly a fixed-performance scenario. A multi-point curve never extrapolates.
function performanceAt(points: Point[], t: number) {
  if (points.length === 1) return points[0];
  const i = points.findIndex(p => p.temperatureC >= t);
  if (i < 0) return;
  const hi = points[i];
  if (hi.temperatureC === t) return hi;
  if (i === 0) return;
  const lo = points[i-1], w = (t - lo.temperatureC) / (hi.temperatureC - lo.temperatureC);
  return { capacityKw: lo.capacityKw + w * (hi.capacityKw - lo.capacityKw), cop: lo.cop + w * (hi.cop - lo.cop) };
}

function dispatch(input: HeatSourceComparisonInput, kind: Kind, switchC: number | null): Dispatch {
  const hybrid = kind === "hybrid" ? input.hybrid : undefined;
  const control = kind === "control" ? input.control : undefined;
  const purchased = !hybrid && input.existing.kind === "purchased";
  const issues: string[] = [], missing: string[] = [];
  const pending = (message: string) => { if (!missing.includes(message)) missing.push(message); };
  const unresolved = (): Dispatch => ({ kind, ...unknown, feasibility: "pending", issues, missing });
  if (control && !control.sameServiceConfirmed) {
    pending("相同供暖范围、时长和室温条件的确认");
    return unresolved();
  }
  if (hybrid) {
    if (hybrid.sourceModificationConfirmed !== true) pending("改造热源及接入条件确认");
    if (hybrid.fullBackupRequired === undefined) pending("是否要求锅炉全负荷备用");
  }
  const curve = [...(hybrid?.heatPump ?? [])].sort((a,b) => a.temperatureC - b.temperatureC);
  const capacity = hybrid ? hybrid.boilerCapacityKw : input.existing.boilerCapacityKw;
  let boilerKwh = 0, boilerHours = 0, pumpHeat = 0, pumpKwh = 0, heat = 0, hours = 0;
  let requiredBoiler = 0, requiredPower = 0, completePeak = true;
  let needBoilerAux = false;
  // Average load drives consumption. Peaks are checked separately and never inferred from the mean.
  for (const b of input.bins) {
    const average = b.averageLoadKw * (1 - (control?.savingPct ?? 0) / 100);
    const active = switchC !== null && b.temperatureC >= switchC;
    const point = active ? performanceAt(curve, b.temperatureC) : undefined;
    if (active && !point && (b.peakLoadKw ?? average) > 0) {
      pending("缺少室外 " + b.temperatureC + "℃ 对应的热泵容量和 COP，禁止外推");
      return unresolved();
    }
    const hp = Math.min(average, point?.capacityKw ?? 0);
    const gas = purchased ? 0 : average - hp;
    heat += average * b.hours;
    if (average > 0) hours += b.hours;
    pumpHeat += hp * b.hours;
    if (point) pumpKwh += hp * b.hours / point.cop;
    boilerKwh += gas * b.hours;
    if (gas > 0) boilerHours += b.hours;
    if (b.peakLoadKw === undefined) completePeak = false;
    // The mean is a lower bound for detecting a definite shortfall, never a design peak.
    const load = b.peakLoadKw ?? b.averageLoadKw;
    if (load <= 0) continue;
    const hpAtLoad = Math.min(load, point?.capacityKw ?? 0);
    const boilerAtLoad = purchased ? 0 : load - hpAtLoad;
    const backup = hybrid?.fullBackupRequired ? load : 0;
    requiredBoiler = Math.max(requiredBoiler, boilerAtLoad, backup);
    if (boilerAtLoad > 0 || backup > 0) needBoilerAux = true;
    const normalPower = (point ? hpAtLoad / point.cop : 0) + (boilerAtLoad > 0 ? input.boilerAuxKw ?? 0 : 0);
    const backupPower = backup > 0 ? input.boilerAuxKw ?? 0 : 0;
    requiredPower = Math.max(requiredPower, (input.commonAuxKw ?? 0) + Math.max(normalPower, backupPower));
  }
  if (!completePeak) pending("各温度档实测或核定的峰值热负荷");
  if (requiredBoiler > 0 && capacity === undefined) pending("可用锅炉供热容量");
  if (requiredBoiler > 0 && capacity !== undefined && requiredBoiler > capacity + 1e-8) {
    issues.push("锅炉供热容量不足以覆盖运行负荷或约定备用负荷。");
  }
  if (input.commonAuxKw === undefined) pending("共用辅机功率");
  if (needBoilerAux && input.boilerAuxKw === undefined) pending("锅炉专用辅机功率");
  const available = input.electricity?.availableKw;
  if (available === undefined && (requiredPower > 0 || input.commonAuxKw === undefined ||
    (needBoilerAux && input.boilerAuxKw === undefined))) pending("含辅机在内的可用电力容量");
  if (available !== undefined && requiredPower > available + 1e-8) issues.push("所需电功率超过可用电力容量。");
  const feasibility = issues.length ? "infeasible" : missing.length ? "pending" : "feasible";
  const knownPower = completePeak && input.commonAuxKw !== undefined && (!needBoilerAux || input.boilerAuxKw !== undefined);
  const fuel = input.gas;
  const fuelData = fuel?.heatingValueMjPerM3 && fuel.efficiencyPct ? fuel.heatingValueMjPerM3 * fuel.efficiencyPct / 100 : null;
  if (boilerKwh > 0 && !fuelData) pending("燃气热值及锅炉效率");
  const gasM3 = !boilerKwh ? 0 : !fuelData ? null : finite(boilerKwh * 3.6 / fuelData);
  return {
    kind, issues, missing, feasibility, heatGj: heat * .0036,
    boilerHeatGj: boilerKwh * .0036, heatPumpHeatGj: pumpHeat * .0036, purchasedHeatGj: purchased ? heat * .0036 : 0,
    gasM3, heatPumpKwh: finite(pumpKwh), boilerHours,
    electricityKwh: sum(product(hours,input.commonAuxKw), product(boilerHours,input.boilerAuxKw), pumpKwh),
    requiredBoilerKw: purchased ? 0 : completePeak && (!hybrid || hybrid.fullBackupRequired !== undefined) ? requiredBoiler : null,
    requiredElectricalKw: knownPower && (!hybrid || hybrid.fullBackupRequired !== undefined) ? requiredPower : null,
  };
}

type Energy = { electricityKwh: Value; gasM3: Value; purchasedHeatGj: Value };
function compare(input: HeatSourceComparisonInput, base: Dispatch, current: Dispatch, switchC: number | null) {
  const { electricity, gas, existing, finance } = input;
  const { kind, missing, issues } = current;
  const original = kind === "existing";
  const changedSource = kind === "hybrid" && existing.kind === "purchased";
  const fixedFeeRemoved = changedSource && input.hybrid?.purchasedHeatContractExitConfirmed === true;
  const options = kind === "control" ? input.control : input.hybrid;
  const investment = original ? 0 : options?.investment ?? null;
  const annualOperatingCost = original ? 0 : options?.annualOperatingCost ?? null;
  const fixed = existing.kind === "purchased" ? existing.annualFixedCost ?? null : 0;
  const needed = (label: string) => { if (!missing.includes(label)) missing.push(label); };
  const valued = (q: Value, price: number | undefined, label: string) => {
    if (q !== 0 && q !== null && price === undefined) needed(label);
    return product(q, price);
  };
  const money = (v: Energy, fixedFee: Value) => {
    if (fixedFee === null) needed("外购热力固定年费，明确无固定费时填零");
    return {
      electric: valued(v.electricityKwh, electricity?.pricePerKwh, "电价"),
      gas: valued(v.gasM3, gas?.pricePerM3, "燃气价格"),
      purchased: sum(valued(v.purchasedHeatGj, existing.pricePerGj, "外购热力计量单价，纯固定收费时填零"), fixedFee),
    };
  };
  const carbon = (v: Energy) => product(sum(
    valued(v.gasM3, gas?.carbonKgPerM3, "燃气排放因子"),
    valued(v.purchasedHeatGj, existing.carbonKgPerGj, "外购热力排放因子"),
    valued(v.electricityKwh, electricity?.carbonKgPerKwh, "电力排放因子"),
  ), .001);
  if (changedSource && !fixedFeeRemoved && fixed !== 0) {
    issues.push("未确认原供热合同解除，保留原固定年费，不计退费收益。");
  }
  const fees = money(current, fixedFeeRemoved ? 0 : fixed);
  const annualEnergyCost = sum(fees.purchased, fees.gas, fees.electric);
  const annualCost = sum(annualEnergyCost, annualOperatingCost);
  // Compute changes by carrier so an unknown shared pump load or unchanged fixed charge can cancel.
  const saved: Energy = {
    gasM3: difference(base.gasM3, current.gasM3),
    purchasedHeatGj: difference(base.purchasedHeatGj, current.purchasedHeatGj),
    electricityKwh: sum(difference(base.heatPumpKwh, current.heatPumpKwh),
      product(difference(base.boilerHours, current.boilerHours), input.boilerAuxKw)),
  };
  if (saved.electricityKwh === null && base.boilerHours !== null && current.boilerHours !== null) needed("锅炉专用辅机功率");
  if (saved.gasM3 === null && base.gasM3 === null) needed("现状燃气热值及锅炉效率");
  const delta = money(saved, fixedFeeRemoved ? fixed : 0);
  const carbonTons = carbon(current);
  const comparable = base.feasibility !== "infeasible" && current.feasibility !== "infeasible" && current.heatGj !== null;
  const grossAnnualSaving = original ? 0 : comparable ? sum(delta.electric, delta.gas, delta.purchased) : null;
  const annualSaving = difference(grossAnnualSaving, annualOperatingCost);
  const carbonSavingTons = original ? 0 : comparable ? carbon(saved) : null;
  if (investment === null) needed("新增投资");
  if (annualOperatingCost === null) needed("新增年运维费，确认无新增时填零");
  if (!finance && !original) needed("分析年限和折现率");
  if (!original && !comparable) issues.push(base.feasibility === "infeasible"
    ? "现状设备无法满足给定负荷，须先核实基准后再计算增量收益。"
    : "该情景不能作为同等供热服务的节省依据。");
  if (!input.basis) needed("测算资料来源或情景假设");
  const pv = annualSaving === null || !finance ? null
    : finite(netPresentValue(0, Array.from({ length: finance.analysisYears }, () => annualSaving), finance.discountRatePct / 100));
  const npv = original ? 0 : difference(pv, investment);
  const paybackYears = investment !== null && annualSaving !== null && annualSaving > 0
    ? finite(investment / annualSaving) : null;
  if (finance && paybackYears !== null && paybackYears > finance.analysisYears) {
    issues.push("静态回收期超过输入的财务分析期。");
  }
  if (annualSaving !== null && annualSaving <= 0 && investment !== null && investment > 0) {
    issues.push("年净节省非正，新增投资无法靠节省费用收回。");
  }
  // Only report positive roots in the intended direction. Marginal cost thresholds exclude initial investment.
  const positiveRoot = (numerator: Value, denominator: Value) =>
    comparable && numerator !== null && denominator !== null && numerator > 0 && denominator > 0
      ? finite(numerator / denominator) : null;
  const breakEvenElectricityPricePerKwh = positiveRoot(
    difference(sum(delta.gas, delta.purchased), annualOperatingCost), product(saved.electricityKwh, -1));
  const breakEvenGasPricePerM3 = positiveRoot(
    difference(annualOperatingCost, sum(delta.electric, delta.purchased)), saved.gasM3);
  const pumpOutputKwh = product(current.heatPumpHeatGj, 1 / .0036);
  const effectiveHeatPumpCop = current.heatPumpKwh && pumpOutputKwh ? finite(pumpOutputKwh / current.heatPumpKwh) : null;
  const boilerAuxSaving = product(difference(base.boilerHours, current.boilerHours), input.boilerAuxKw);
  const breakEvenHeatPumpCop = positiveRoot(product(pumpOutputKwh, electricity?.pricePerKwh),
    difference(sum(delta.gas, delta.purchased, product(boilerAuxSaving, electricity?.pricePerKwh)), annualOperatingCost));
  const id = kind === "hybrid" ? "hybrid-" + switchC : kind;
  const name = original ? (existing.kind === "gas" ? "现状燃气锅炉" : "现状外购热力")
    : kind === "control" ? "既有热源控制优化" : "热泵与锅炉联供（" + switchC + "℃切换）";
  return {
    ...current, saved, delta, id, name, switchTemperatureC: switchC, investment, annualOperatingCost,
    annualEnergyCost, annualCost, grossAnnualSaving, annualSaving, npv, paybackYears, carbonTons, carbonSavingTons,
    breakEvenElectricityPricePerKwh, breakEvenGasPricePerM3, effectiveHeatPumpCop, breakEvenHeatPumpCop,
    breakEvenInvestment: pv !== null && pv > 0 ? pv : null,
  };
}

function bestByObjective(rows: ReturnType<typeof compare>[], hasBasis: boolean) {
  const best = (metric: "npv" | "annualCost" | "carbonTons") => {
    if (!hasBasis || rows[0].feasibility !== "feasible" || rows[0][metric] === null) return [];
    const known = rows.flatMap(row => {
      const value = row[metric];
      return row.feasibility === "feasible" && value !== null ? [{ id: row.id, value }] : [];
    });
    if (known.length < 2) return [];
    const optimum = (metric === "npv" ? Math.max : Math.min)(...known.map(r => r.value));
    const tolerance = Math.max(metric === "carbonTons" ? 1e-9 : 1e-6, Math.abs(optimum) * 1e-12);
    return known.filter(r => Math.abs(r.value - optimum) <= tolerance).map(r => r.id);
  };
  return { npv: best("npv"), annualCost: best("annualCost"), carbon: best("carbonTons") };
}

export function calculateHeatSourceComparison(value: unknown) {
  const input = heatSourceComparisonSchema.parse(value);
  const base = dispatch(input, "existing", null);
  const scenarios = [compare(input, base, base, null)];
  if (input.control) scenarios.push(compare(input, base, dispatch(input, "control", null), null));
  for (const t of input.hybrid?.switchTemperaturesC ?? []) {
    scenarios.push(compare(input, base, dispatch(input, "hybrid", t), t));
  }
  const assumptions = [
    "按同一采暖季各档平均负荷估算能耗，峰值仅用于容量校核。未提供峰值时，不以平均值代替。",
    "共用辅机在有负荷时运行，锅炉专用辅机在该档平均负荷需锅炉供热时运行。共同用量在差额中抵消。",
    "年净节省为能源费差额减新增年运维。现状作为增量基准，未计税费、融资或残值。",
    "净现值采用期初增量投资和等额年末净节省，静态回收期未截断。临界投资对应净现值为零。",
    "平衡电价、气价和热泵 COP 按供热分配不变、年净节省为零求正值。工程条件待核时仅供试算。",
    "各目标仅比较工程条件满足且该指标已知的情景，含现状。缺少资料来源或可比情景不足两个时不排序。",
  ];
  if (input.control) assumptions.push("控制优化仅按确认的同等服务节热率计算，不降低设计峰值。");
  if (input.hybrid) {
    assumptions.push("室外温度达到切换点时优先用热泵，不足由锅炉补充。低于切换点时全用锅炉。");
    assumptions.push(input.hybrid.heatPump.length === 1 ? "单个性能点按固定供热容量和 COP 估算，需复核其他温度下的性能。"
      : "热泵性能点之间按温度线性插值，不对曲线外温度外推。");
    if (input.existing.kind === "purchased") assumptions.push(input.hybrid.purchasedHeatContractExitConfirmed
      ? "联供按确认的原供热合同退出条件，扣除外购计量费及固定年费。"
      : "联供替代外购热量，未确认原供热合同解除时固定年费照付。");
  }
  return {
    draft: true as const, basis: input.basis ?? null, assumptions, scenarios,
    bestByObjective: bestByObjective(scenarios, Boolean(input.basis)),
    hours: input.bins.reduce((s,b) => s+b.hours, 0),
  };
}
export type HeatSourceComparisonResult = ReturnType<typeof calculateHeatSourceComparison>;
