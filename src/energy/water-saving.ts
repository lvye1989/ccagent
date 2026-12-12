import type { LegacyHighsSolution } from "highs";
import { solveHighs } from "./highs.js";

export type WaterSavingCategory = "toilet" | "faucet" | "leak";

interface Measure {
  id: string;
  name: string;
  exclusiveGroup?: string;
}

interface ToiletMeasure extends Measure {
  method: "valve" | "fixture";
  maxUnits: number;
  beforeL: number;
  afterL: number;
  usesPerDay: number;
  daysPerYear: number;
  unitCost: number;
  stockGroup?: string;
  stockLimit?: number;
}

interface FaucetMeasure extends Measure {
  maxUnits: number;
  beforeLpm: number;
  afterLpm: number;
  minutesPerDay: number;
  daysPerYear: number;
  unitCost: number;
}

interface LeakMeasure extends Measure {
  beforeLpm?: number;
  afterLpm?: number;
  reductionLpm: number;
  hoursPerDay: number;
  daysPerYear: number;
  repairCost: number;
  pipeLengthM: number;
  pipeUnitCost: number;
  detectionAreaId?: string;
}

interface DetectionArea {
  id: string;
  name: string;
  fixedCost: number;
}

export interface WaterSavingInputs {
  baselineM3: number;
  baselineYear: number;
  meterScope: string;
  targetRatePct: number;
  fixedCost: number;
  contingencyRatePct: number;
  toiletEnabled: boolean;
  faucetEnabled: boolean;
  leakEnabled: boolean;
  toilets: ToiletMeasure[];
  faucets: FaucetMeasure[];
  leaks: LeakMeasure[];
  detectionAreas: DetectionArea[];
}

type DraftFaucet = Pick<FaucetMeasure, "id" | "name"> & Omit<Partial<FaucetMeasure>, "id" | "name">;
type WaterSavingDraftScalars = "baselineM3" | "baselineYear" | "meterScope" | "targetRatePct" | "fixedCost" | "contingencyRatePct";
export type WaterSavingDraftInputs = Omit<WaterSavingInputs, WaterSavingDraftScalars | "faucets">
  & Partial<Pick<WaterSavingInputs, WaterSavingDraftScalars>> & { faucets: DraftFaucet[] };

interface WaterSavingPreviewRow {
  id: string;
  name: string;
  category: WaterSavingCategory;
  unit: string;
  maxUnits: number;
  unitAnnualM3: number;
  unitCost: number;
}

export interface WaterSavingPreview {
  targetM3: number;
  rows: WaterSavingPreviewRow[];
}

interface WaterSavingResultRow extends Omit<WaterSavingPreviewRow, "maxUnits"> {
  quantity: number;
  annualSavingM3: number;
  subtotal: number;
  pipeLengthM?: number;
}

export interface WaterSavingResult {
  status: "optimal" | "infeasible";
  targetM3: number;
  annualSavingM3: number;
  savingRatePct: number;
  shortfallM3: number;
  investment: number;
  projectFixedCost: number;
  contingency: number;
  detectionCosts: { id: string; name: string; cost: number }[];
  rows: WaterSavingResultRow[];
}

export const defaultWaterSavingInputs: Readonly<WaterSavingInputs> = {
  baselineM3: 4025,
  baselineYear: 2025,
  meterScope: "辉县办公项目基准年自来水计量范围",
  targetRatePct: 3,
  fixedCost: 600,
  contingencyRatePct: 5,
  toiletEnabled: true,
  faucetEnabled: true,
  leakEnabled: false,
  toilets: [{
    id: "toilet-office", name: "办公楼大便器冲洗阀", method: "valve", maxUnits: 20,
    beforeL: 6, afterL: 5, usesPerDay: 30, daysPerYear: 250, unitCost: 500,
  }],
  faucets: [{
    id: "faucet-office", name: "办公楼水嘴限流件", maxUnits: 60,
    beforeLpm: 6, afterLpm: 4, minutesPerDay: 5, daysPerYear: 250, unitCost: 50,
  }],
  leaks: [],
  detectionAreas: [{ id: "huixian-light", name: "办公楼检漏专项（辉县参考报价）", fixedCost: 1500 }],
};

type InputRecord = Record<string, unknown>;

function record(value: unknown, label: string): InputRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}须填写完整。`);
  }
  return value as InputRecord;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label}不能为空。`);
  return value.trim();
}

function optionalText(value: unknown, label: string): string | undefined {
  if (value === undefined || typeof value === "string" && !value.trim()) return undefined;
  return requiredText(value, label);
}

function nonnegative(value: unknown, label: string, max = Infinity): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw new Error(Number.isFinite(max) ? `${label}须为 0 至 ${max} 之间的数值。` : `${label}须为有限的非负数。`);
  }
  return value;
}

function count(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label}须为非负整数。`);
  }
  return value;
}

function enabled(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`请选择${label}是否纳入本次比选。`);
  return value;
}

function reduction(before: number, after: number, label: string): number {
  if (after > before) throw new Error(`${label}的改造后水量或流量须小于等于改造前。`);
  return before - after;
}

function inputRows<T>(value: unknown, label: string, parse: (row: InputRecord, label: string) => T): T[] {
  if (!Array.isArray(value)) throw new Error(`${label}须为明细列表。`);
  return value.map((item, index) => {
    const rowLabel = `${label}第 ${index + 1} 行`;
    return parse(record(item, rowLabel), rowLabel);
  });
}

function measure(row: InputRecord, label: string): Measure {
  const exclusiveGroup = optionalText(row.exclusiveGroup, `${label}的互斥编号`);
  return {
    id: requiredText(row.id, `${label}编号`),
    name: requiredText(row.name, `${label}名称`),
    ...(exclusiveGroup === undefined ? {} : { exclusiveGroup }),
  };
}

function toiletInput(row: InputRecord, label: string): ToiletMeasure {
  const method = row.method;
  if (method !== "valve" && method !== "fixture") throw new Error(`请选择${label}的冲厕改造类型。`);
  const beforeL = nonnegative(row.beforeL, `${label}改造前单次冲水量`);
  const afterL = nonnegative(row.afterL, `${label}改造后单次冲水量`);
  reduction(beforeL, afterL, label);
  const stockGroup = optionalText(row.stockGroup, `${label}的共用库存编号`);
  const stockLimit = row.stockLimit === undefined ? undefined : count(row.stockLimit, `${label}的共用库存上限`);
  if ((stockGroup === undefined) !== (stockLimit === undefined)) {
    throw new Error(`${label}须同时填写共用库存编号和库存上限，或将两项留空。`);
  }
  return {
    ...measure(row, label), method, beforeL, afterL,
    ...(stockGroup === undefined ? {} : { stockGroup, stockLimit }),
    maxUnits: count(row.maxUnits, `${label}的可改数量`),
    usesPerDay: nonnegative(row.usesPerDay, `${label}的日均冲洗次数`),
    daysPerYear: nonnegative(row.daysPerYear, `${label}的年运行天数`, 366),
    unitCost: nonnegative(row.unitCost, `${label}的供装单价`),
  };
}

function faucetInput(row: InputRecord, label: string): FaucetMeasure {
  const beforeLpm = nonnegative(row.beforeLpm, `${label}改造前流量`);
  const afterLpm = nonnegative(row.afterLpm, `${label}改造后流量`);
  reduction(beforeLpm, afterLpm, label);
  return {
    ...measure(row, label), beforeLpm, afterLpm,
    maxUnits: count(row.maxUnits, `${label}的可改数量`),
    minutesPerDay: nonnegative(row.minutesPerDay, `${label}的每日出水分钟`, 1440),
    daysPerYear: nonnegative(row.daysPerYear, `${label}的年运行天数`, 366),
    unitCost: nonnegative(row.unitCost, `${label}的供装单价`),
  };
}

function leakInput(row: InputRecord, label: string): LeakMeasure {
  const hasMeasurement = row.beforeLpm !== undefined || row.afterLpm !== undefined;
  const beforeLpm = hasMeasurement ? nonnegative(row.beforeLpm, `${label}修复前漏失流量`) : undefined;
  const afterLpm = hasMeasurement ? nonnegative(row.afterLpm, `${label}修复后漏失流量`) : undefined;
  const reductionLpm = beforeLpm === undefined || afterLpm === undefined
    ? nonnegative(row.reductionLpm, `${label}修复前后漏失流量差`)
    : reduction(beforeLpm, afterLpm, label);
  const detectionAreaId = optionalText(row.detectionAreaId, `${label}所属检测区域`);
  return {
    ...measure(row, label), reductionLpm,
    ...(beforeLpm === undefined ? {} : { beforeLpm, afterLpm }),
    hoursPerDay: nonnegative(row.hoursPerDay, `${label}的日有效漏损小时`, 24),
    daysPerYear: nonnegative(row.daysPerYear, `${label}的年有效漏损天数`, 366),
    repairCost: nonnegative(row.repairCost, `${label}的修复费用`),
    pipeLengthM: nonnegative(row.pipeLengthM, `${label}的换管长度`),
    pipeUnitCost: nonnegative(row.pipeUnitCost, `${label}的换管单价`),
    ...(detectionAreaId === undefined ? {} : { detectionAreaId }),
  };
}

function checkUniqueIds(rows: { id: string }[], label: string): void {
  const ids = new Set<string>();
  for (const { id } of rows) {
    if (ids.has(id)) throw new Error(`${label}编号重复，请核对 ${id}。`);
    ids.add(id);
  }
}

export function reviewWaterSavingInputs(value: unknown): WaterSavingInputs {
  const input = record(value, "节水改造参数");
  const baselineM3 = nonnegative(input.baselineM3, "基准年自来水量");
  if (baselineM3 === 0) throw new Error("基准年自来水量须大于 0。");
  const baselineYear = count(input.baselineYear, "基准年");
  if (baselineYear < 1000 || baselineYear > 9999) throw new Error("基准年须为四位年份。");
  const toilets = inputRows(input.toilets, "冲厕改造", toiletInput);
  const faucets = inputRows(input.faucets, "水嘴改造", faucetInput);
  const leaks = inputRows(input.leaks, "检漏修复", leakInput);
  const detectionAreas = inputRows(input.detectionAreas, "检漏区域", (row, label) => ({
    id: requiredText(row.id, `${label}编号`), name: requiredText(row.name, `${label}名称`),
    fixedCost: nonnegative(row.fixedCost, `${label}的固定检测费用`),
  }));
  checkUniqueIds([...toilets, ...leaks, ...faucets], "施工候选");
  checkUniqueIds(detectionAreas, "检漏区域");
  const areaIds = new Set(detectionAreas.map(area => area.id));
  const stockLimits = new Map<string, number>();
  for (const row of toilets) {
    if (row.stockGroup === undefined || row.stockLimit === undefined) continue;
    const limit = stockLimits.get(row.stockGroup);
    if (limit !== undefined && limit !== row.stockLimit) throw new Error(`共用库存 ${row.stockGroup} 的上限须一致。`);
    stockLimits.set(row.stockGroup, row.stockLimit);
  }
  for (const row of leaks) {
    if (row.detectionAreaId && !areaIds.has(row.detectionAreaId)) throw new Error(`请为「${row.name}」选择有效的检测区域。`);
  }
  return {
    baselineM3, baselineYear, toilets, faucets, leaks, detectionAreas,
    meterScope: requiredText(input.meterScope, "计量范围"),
    targetRatePct: nonnegative(input.targetRatePct, "目标节水率", 100),
    fixedCost: nonnegative(input.fixedCost, "项目共用费"),
    contingencyRatePct: nonnegative(input.contingencyRatePct, "预备费率", 100),
    toiletEnabled: enabled(input.toiletEnabled, "冲厕改造"),
    faucetEnabled: enabled(input.faucetEnabled, "水嘴改造"),
    leakEnabled: enabled(input.leakEnabled, "检漏修复"),
  };
}

interface Candidate extends WaterSavingPreviewRow {
  pipeLengthM?: number;
  detectionAreaId?: string;
  stockGroup?: string;
  stockLimit?: number;
  exclusiveGroup?: string;
}

function candidates(inputs: WaterSavingInputs): Candidate[] {
  const rows: Candidate[] = [];
  if (inputs.toiletEnabled) {
    rows.push(...inputs.toilets.map(row => ({
      id: row.id, name: row.name, category: "toilet" as const, unit: "套",
      maxUnits: row.exclusiveGroup ? Math.min(1, row.maxUnits) : row.maxUnits,
      unitAnnualM3: (row.beforeL - row.afterL) * row.usesPerDay * row.daysPerYear / 1000,
      unitCost: currency(row.unitCost), stockGroup: row.stockGroup, stockLimit: row.stockLimit, exclusiveGroup: row.exclusiveGroup,
    })));
  }
  if (inputs.leakEnabled) {
    rows.push(...inputs.leaks.map(row => ({
      id: row.id, name: row.name, category: "leak" as const, unit: "处", maxUnits: 1,
      unitAnnualM3: row.reductionLpm * row.hoursPerDay * 60 * row.daysPerYear / 1000,
      unitCost: currency(row.repairCost + row.pipeLengthM * row.pipeUnitCost), pipeLengthM: row.pipeLengthM,
      detectionAreaId: row.detectionAreaId, exclusiveGroup: row.exclusiveGroup,
    })));
  }
  if (inputs.faucetEnabled) {
    rows.push(...inputs.faucets.map(row => ({
      id: row.id, name: row.name, category: "faucet" as const, unit: "点",
      maxUnits: row.exclusiveGroup ? Math.min(1, row.maxUnits) : row.maxUnits,
      unitAnnualM3: (row.beforeLpm - row.afterLpm) * row.minutesPerDay * row.daysPerYear / 1000,
      unitCost: currency(row.unitCost), exclusiveGroup: row.exclusiveGroup,
    })));
  }
  for (const row of rows) {
    if (!Number.isFinite(row.unitAnnualM3 * row.maxUnits) || !Number.isFinite(row.unitCost * row.maxUnits)) {
      throw new Error(`「${row.name}」的节水量或投资过大，请核对参数和单位。`);
    }
  }
  return rows;
}

export function previewWaterSaving(inputs: WaterSavingInputs): WaterSavingPreview {
  return {
    targetM3: inputs.baselineM3 * (inputs.targetRatePct / 100),
    rows: candidates(inputs).map(({ id, name, category, unit, maxUnits, unitAnnualM3, unitCost }) => ({
      id, name, category, unit, maxUnits, unitAnnualM3, unitCost,
    })),
  };
}

type LinearTerm = { name: string; coefficient: number };

function linearExpression(terms: LinearTerm[]): string {
  return terms.filter(term => term.coefficient !== 0)
    .map(({ name, coefficient }) => `${coefficient} ${name}`).join(" + ") || `0 ${terms[0]!.name}`;
}

function milp(
  baselineM3: number, targetM3: number, rows: Candidate[], areas: DetectionArea[], maximize: boolean,
): string {
  const savings = linearExpression(rows.map((row, i) => ({ name: `x${i}`, coefficient: row.unitAnnualM3 })));
  const cost = linearExpression([
    ...rows.map((row, i) => ({ name: `x${i}`, coefficient: row.unitCost })),
    ...areas.map((area, i) => ({ name: `d${i}`, coefficient: currency(area.fixedCost) })),
  ]);
  const constraints = [`baseline_cap: ${savings} <= ${baselineM3}`];
  if (!maximize) constraints.push(`savings_goal: ${savings} >= ${targetM3}`);
  const stock = new Map<string, { limit: number; variables: string[] }>();
  const exclusive = new Map<string, string[]>();
  const areaColumns = new Map(areas.map((area, i) => [area.id, `d${i}`]));

  rows.forEach((row, i) => {
    const variable = `x${i}`;
    if (row.stockGroup && row.stockLimit !== undefined) {
      const shared = stock.get(row.stockGroup) ?? { limit: row.stockLimit, variables: [] };
      shared.variables.push(variable);
      stock.set(row.stockGroup, shared);
    }
    if (row.exclusiveGroup) {
      const options = exclusive.get(row.exclusiveGroup) ?? [];
      options.push(variable);
      exclusive.set(row.exclusiveGroup, options);
    }
    if (row.detectionAreaId) constraints.push(`detect_${i}: ${variable} - ${areaColumns.get(row.detectionAreaId)} <= 0`);
  });
  let constraint = 0;
  for (const { limit, variables } of stock.values()) constraints.push(`stock_${constraint++}: ${variables.join(" + ")} <= ${limit}`);
  for (const variables of exclusive.values()) constraints.push(`exclusive_${constraint++}: ${variables.join(" + ")} <= 1`);

  // Every target-reaching plan activates the same project fee and contingency rate.
  return [
    maximize ? "Maximize" : "Minimize",
    ` obj: ${maximize ? savings : cost}`,
    "Subject To",
    ...constraints.map(line => ` ${line}`),
    "Bounds",
    ...rows.map((row, i) => ` 0 <= x${i} <= ${row.maxUnits}`),
    "Generals",
    rows.map((_, i) => ` x${i}`).join(""),
    ...(areas.length ? ["Binaries", areas.map((_, i) => ` d${i}`).join("")] : []),
    "End",
  ].join("\n");
}

function amounts(solution: LegacyHighsSolution, candidates: Candidate[]): number[] {
  if (solution.Status !== "Optimal") throw new Error("求解器未能证明最优解，请检查参数后重试。");
  const stockUsed = new Map<string, number>();
  const chosenGroups = new Set<string>();
  return candidates.map((row, index) => {
    const column = solution.Columns[`x${index}`];
    const value = column && "Primal" in column ? column.Primal : NaN;
    const units = Math.round(value);
    if (!Number.isSafeInteger(units) || units < 0 || units > row.maxUnits || Math.abs(value - units) > 1e-6) {
      throw new Error(`「${row.name}」的数量未通过求解复核。`);
    }
    if (row.stockGroup && row.stockLimit !== undefined) {
      const used = (stockUsed.get(row.stockGroup) ?? 0) + units;
      if (used > row.stockLimit) throw new Error(`「${row.name}」与其他方案合计超过可改造数量。`);
      stockUsed.set(row.stockGroup, used);
    }
    if (units && row.exclusiveGroup) {
      if (units > 1 || chosenGroups.has(row.exclusiveGroup)) throw new Error(`「${row.name}」的互斥条件未通过复核。`);
      chosenGroups.add(row.exclusiveGroup);
    }
    return units;
  });
}

function currency(value: number): number {
  if (!Number.isFinite(value)) throw new Error("总投资超出计算范围，请核对报价和工程量。");
  return Number(value.toFixed(2));
}

function result(
  inputs: WaterSavingInputs, targetM3: number, status: WaterSavingResult["status"],
  candidates: Candidate[] = [], quantities: number[] = [],
): WaterSavingResult {
  const rows: WaterSavingResultRow[] = [];
  const areaIds = new Set<string>();
  candidates.forEach((row, index) => {
    const quantity = quantities[index]!;
    if (quantity === 0) return;
    const { id, name, category, unit, unitAnnualM3, unitCost, pipeLengthM } = row;
    rows.push({
      id, name, category, unit, unitAnnualM3, unitCost, quantity,
      annualSavingM3: unitAnnualM3 * quantity, subtotal: currency(unitCost * quantity),
      ...(pipeLengthM !== undefined ? { pipeLengthM } : {}),
    });
    if (row.detectionAreaId) areaIds.add(row.detectionAreaId);
  });
  const detectionCosts = inputs.detectionAreas.filter(area => areaIds.has(area.id))
    .map(({ id, name, fixedCost }) => ({ id, name, cost: currency(fixedCost) }));
  const annualSavingM3 = rows.reduce((sum, row) => sum + row.annualSavingM3, 0);
  if (annualSavingM3 > inputs.baselineM3 + 1e-6 || status === "optimal" && annualSavingM3 < targetM3 - 1e-6) {
    throw new Error("求解结果的节水量未通过复核，请核对计量范围和设备参数。");
  }
  const projectFixedCost = rows.length ? currency(inputs.fixedCost) : 0;
  const base = projectFixedCost + rows.reduce((sum, row) => sum + row.subtotal, 0)
    + detectionCosts.reduce((sum, area) => sum + area.cost, 0);
  const contingency = currency(base * (inputs.contingencyRatePct / 100));
  return {
    status, targetM3, annualSavingM3, shortfallM3: Math.max(0, targetM3 - annualSavingM3),
    savingRatePct: annualSavingM3 / inputs.baselineM3 * 100,
    rows, detectionCosts, projectFixedCost, contingency, investment: currency(base + contingency),
  };
}

export async function calculateWaterSaving(inputs: WaterSavingInputs, signal?: AbortSignal): Promise<WaterSavingResult> {
  signal?.throwIfAborted();
  const targetM3 = inputs.baselineM3 * (inputs.targetRatePct / 100);
  if (targetM3 === 0) return result(inputs, targetM3, "optimal");
  const rows = candidates(inputs).filter(row => row.maxUnits > 0 && row.unitAnnualM3 > 0);
  if (!rows.length) return result(inputs, targetM3, "infeasible");
  const areaIds = new Set(rows.map(row => row.detectionAreaId));
  const areas = inputs.detectionAreas.filter(area => areaIds.has(area.id));
  const options = { output_flag: false, time_limit: 10, mip_rel_gap: 0, mip_abs_gap: 0, mip_feasibility_tolerance: 1e-8 };
  const optimum = await solveHighs(milp(inputs.baselineM3, targetM3, rows, areas, false), options, signal);
  signal?.throwIfAborted();
  if (optimum.Status !== "Infeasible") return result(inputs, targetM3, "optimal", rows, amounts(optimum, rows));
  const maximum = await solveHighs(milp(inputs.baselineM3, targetM3, rows, areas, true), options, signal);
  signal?.throwIfAborted();
  return result(inputs, targetM3, "infeasible", rows, amounts(maximum, rows));
}
