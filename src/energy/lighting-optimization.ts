import type { LegacyHighsSolution } from "highs";
import { solveHighs } from "./highs.js";
import { defaultLightingInstallationUnitCost } from "./office-fields.js";

export interface LightingCandidate {
  id: string;
  name: string;
  afterW: number;
  unitCost: number;
  maxUnits?: number;
  quantity?: number;
}

export interface LightingGroup {
  id: string;
  name: string;
  count: number;
  beforeW: number;
  baselineKwh?: number;
  annualHours?: number;
  candidates: LightingCandidate[];
}

export interface LightingOptimizationInputs {
  baselineKwh: number;
  electricityPrice: number;
  installationUnitCost: number;
  fallbackHours?: number;
  targetKwh?: number;
  groups: LightingGroup[];
}

export interface LightingOptimizationPreviewRow {
  groupId: string;
  groupName: string;
  id: string;
  name: string;
  beforeW: number;
  afterW: number;
  equivalentHours: number;
  maxUnits: number;
  quantity?: number;
  unitCost: number;
  unitAnnualSavingKwh: number;
  unitInvestment: number;
}

export interface LightingOptimizationPreview {
  beforeKw: number;
  equivalentHours: number;
  targetKwh?: number;
  rows: LightingOptimizationPreviewRow[];
}

export interface LightingOptimizationResultRow extends LightingOptimizationPreviewRow {
  quantity: number;
  annualSavingKwh: number;
  subtotal: number;
}

export interface LightingOptimizationResult {
  status: "estimate" | "optimal" | "infeasible";
  beforeKw: number;
  afterKw: number;
  reducedKw: number;
  equivalentHours: number;
  baselineKwh: number;
  annualSavingKwh: number;
  annualSavingCost: number;
  investment: number;
  deviceCost: number;
  installationCost: number;
  replacedCount: number;
  targetKwh?: number;
  shortfallKwh?: number;
  rows: LightingOptimizationResultRow[];
}

const maximumAnnualHours = 366 * 24;
const maximumQuantity = 1_000_000_000;

function record(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`请填写${context}。`);
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 200) {
    throw new Error(`${label}须为 1 至 200 个字符。`);
  }
  return value.trim();
}

function nonnegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error(`${label}须为有限的非负数。`);
  return value === 0 ? 0 : value;
}

function watts(value: unknown, label: string): number {
  const amount = nonnegative(value, label);
  if (amount === 0) throw new Error(`${label}须大于 0 W。`);
  return amount;
}

function count(value: unknown, label: string, maximum = maximumQuantity): number {
  const amount = nonnegative(value, label);
  if (!Number.isSafeInteger(amount) || amount > maximum) throw new Error(`${label}须为 0 至 ${maximum} 的整数。`);
  return amount;
}

function currency(value: number): number {
  const rounded = Number(value.toFixed(2));
  return rounded === 0 ? 0 : rounded;
}

function blank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function optionalHours(value: unknown, label: string): number | undefined {
  if (blank(value)) return undefined;
  const hours = nonnegative(value, label);
  if (hours > maximumAnnualHours) throw new Error(`${label}须在 0 至 ${maximumAnnualHours} 小时之间。`);
  return hours;
}

function annualHours(kwh: number, kw: number, scope: string): number {
  if (kwh === 0) return 0;
  const hours = kwh / kw;
  if (!Number.isFinite(hours) || hours > maximumAnnualHours + 1e-9) {
    throw new Error(`${scope}折算年运行时间超过全年小时数，请核对原用电量与原灯具功率的计量范围和单位。`);
  }
  return hours;
}

function basis(inputs: LightingOptimizationInputs) {
  const groups = inputs.groups.map(group => ({ ...group, beforeKw: group.count * group.beforeW / 1000 }));
  const beforeKw = groups.reduce((total, group) => total + group.beforeKw, 0);
  if (!(beforeKw > 0) || !Number.isFinite(beforeKw)) throw new Error("改造范围的原总输入功率须为有限正数。");
  const meteredHours = annualHours(inputs.baselineKwh, beforeKw, "改造范围");
  const equivalentHours = inputs.fallbackHours ?? meteredHours;
  const meteredKwh = groups.reduce((total, group) => total + (group.baselineKwh ?? 0), 0);
  if (!Number.isFinite(meteredKwh) || !meetsTarget(inputs.baselineKwh, meteredKwh)) {
    throw new Error("已填写的分组原照明年用电量合计超过改造范围原照明年用电量。");
  }
  const missingKw = groups.reduce((total, group) => total + (group.baselineKwh === undefined ? group.beforeKw : 0), 0);
  if (missingKw === 0 && !meetsTarget(meteredKwh, inputs.baselineKwh)) {
    throw new Error("分组原照明年用电量合计与改造范围原照明年用电量不一致，请核对缺失分组及其原输入功率。");
  }
  const residualKwh = meetsTarget(meteredKwh, inputs.baselineKwh) ? 0 : inputs.baselineKwh - meteredKwh;
  const unmeteredHours = inputs.fallbackHours ?? annualHours(residualKwh, missingKw, "未填写分组电量的灯具");
  const groupHours = new Map(groups.map(group => {
    const estimatedHours = group.baselineKwh === undefined ? unmeteredHours
      : annualHours(group.baselineKwh, group.beforeKw, `「${group.name}」`);
    return [group.id, group.annualHours ?? estimatedHours];
  }));
  return { beforeKw, equivalentHours, groupHours };
}

export function reviewLightingOptimizationInputs(value: unknown): LightingOptimizationInputs {
  const input = record(value, "照明系统优化参数");
  const electricityPrice = nonnegative(input.electricityPrice, "测算电价");
  const installationUnitCost = blank(input.installationUnitCost) ? defaultLightingInstallationUnitCost
    : nonnegative(input.installationUnitCost, "单盏安装及配套费");
  const fallbackHours = optionalHours(input.fallbackHours, "改造范围确认的年等效运行时间");
  const targetKwh = blank(input.targetKwh) ? undefined : nonnegative(input.targetKwh, "目标年节电量");
  if (!Array.isArray(input.groups) || !input.groups.length || input.groups.length > 100) {
    throw new Error("请填写 1 至 100 个灯具分组。");
  }

  const groupIds = new Set<string>();
  let totalCandidates = 0;
  let maximumInvestment = 0;
  const groups = input.groups.map((rawGroup, index): LightingGroup => {
    const raw = record(rawGroup, `第 ${index + 1} 个灯具分组`);
    const id = requiredText(raw.id, "灯具分组编号");
    const name = requiredText(raw.name, "灯具分组名称");
    if (groupIds.has(id)) throw new Error(`灯具分组编号重复，请核对「${name}」。`);
    groupIds.add(id);
    const units = count(raw.count, `「${name}」的原灯具数量`);
    const beforeW = watts(raw.beforeW, `「${name}」的原单灯输入功率`);
    const groupBaselineKwh = blank(raw.baselineKwh) ? undefined : nonnegative(raw.baselineKwh, `「${name}」的原照明年用电量`);
    const hours = optionalHours(raw.annualHours, `「${name}」的年运行时间`);
    if (!Array.isArray(raw.candidates)) throw new Error(`请填写「${name}」的候选灯具。`);
    totalCandidates += raw.candidates.length;
    if (totalCandidates > 500) throw new Error("候选灯具总数不能超过 500 项。");
    const ids = new Set<string>();
    let selectedUnits = 0;
    let highestUnitPrice = 0;
    const candidates = raw.candidates.map((rawCandidate, candidateIndex): LightingCandidate => {
      const candidate = record(rawCandidate, `「${name}」的第 ${candidateIndex + 1} 项候选灯具`);
      const candidateId = requiredText(candidate.id, "候选灯具编号");
      const candidateName = requiredText(candidate.name, "候选灯具名称");
      if (ids.has(candidateId)) throw new Error(`「${name}」中的候选灯具编号重复。`);
      ids.add(candidateId);
      const label = `「${name} / ${candidateName}」`;
      const afterW = watts(candidate.afterW, `${label}的新单灯输入功率`);
      const unitCost = nonnegative(candidate.unitCost, `${label}的含税单价`);
      highestUnitPrice = Math.max(highestUnitPrice, unitCost);
      const maxUnits = blank(candidate.maxUnits) ? undefined : count(candidate.maxUnits, `${label}的可供数量`);
      const quantity = targetKwh !== undefined ? undefined
        : count(candidate.quantity, `${label}的拟更换数量（无目标时请明确填写，未采用填 0）`, Math.min(units, maxUnits ?? units));
      selectedUnits += quantity ?? 0;
      return { id: candidateId, name: candidateName, afterW, unitCost, ...(maxUnits !== undefined && { maxUnits }),
        ...(quantity !== undefined && { quantity }) };
    });
    if (selectedUnits > units) throw new Error(`「${name}」的拟更换数量合计超过原灯具数量。`);
    if (candidates.length) maximumInvestment += (highestUnitPrice + installationUnitCost) * units;
    return { id, name, count: units, beforeW, candidates, ...(groupBaselineKwh !== undefined && { baselineKwh: groupBaselineKwh }),
      ...(hours !== undefined && { annualHours: hours }) };
  });
  if (!totalCandidates) throw new Error("请至少填写一项适用于对应灯具分组的候选产品。");
  if (!Number.isFinite(maximumInvestment) || maximumInvestment > Number.MAX_SAFE_INTEGER / 100) {
    throw new Error("照明投资超出计算范围，请核对灯具数量和报价。");
  }
  const baseline = blank(input.baselineKwh)
    ? groups.reduce((total, group) => {
      const hours = group.annualHours ?? fallbackHours ?? NaN;
      return total + (group.baselineKwh ?? group.count * group.beforeW * hours / 1000);
    }, 0)
    : input.baselineKwh;
  const baselineKwh = nonnegative(baseline, "同范围原照明年用电量");
  const reviewed: LightingOptimizationInputs = { baselineKwh, electricityPrice, installationUnitCost, groups,
    ...(fallbackHours !== undefined && { fallbackHours }),
    ...(targetKwh !== undefined && { targetKwh }) };
  basis(reviewed);
  return reviewed;
}

export function previewLightingOptimization(inputs: LightingOptimizationInputs): LightingOptimizationPreview {
  const { beforeKw, equivalentHours, groupHours } = basis(inputs);
  const rows = inputs.groups.flatMap(group => {
    const hours = groupHours.get(group.id)!;
    return group.candidates.map(candidate => ({
      groupId: group.id, groupName: group.name, id: candidate.id, name: candidate.name,
      beforeW: group.beforeW, afterW: candidate.afterW, equivalentHours: hours,
      maxUnits: Math.min(group.count, candidate.maxUnits ?? group.count), unitCost: candidate.unitCost,
      unitAnnualSavingKwh: (group.beforeW - candidate.afterW) / 1000 * hours,
      unitInvestment: candidate.unitCost + inputs.installationUnitCost,
      ...(candidate.quantity !== undefined && { quantity: candidate.quantity }),
    }));
  });
  return { beforeKw, equivalentHours, ...(inputs.targetKwh !== undefined && { targetKwh: inputs.targetKwh }), rows };
}

function meetsTarget(actual: number, target: number): boolean {
  return actual >= target || target - actual <= Math.max(Math.abs(actual), Math.abs(target)) * Number.EPSILON * 16;
}

function result(inputs: LightingOptimizationInputs, preview: LightingOptimizationPreview,
  status: LightingOptimizationResult["status"], selected: ReadonlyMap<LightingOptimizationPreviewRow, number>): LightingOptimizationResult {
  const remaining = new Map(inputs.groups.map(group => [group.id, group.count]));
  let replacedCount = 0;
  let annualSavingKwh = 0;
  let deviceCost = 0;
  let replacementWatts = 0;
  const rows: LightingOptimizationResultRow[] = [];
  for (const [row, quantity] of selected) {
    if (quantity === 0) continue;
    const available = remaining.get(row.groupId)!;
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > row.maxUnits || quantity > available) {
      throw new Error(`「${row.groupName} / ${row.name}」的数量未通过工程量复核。`);
    }
    const lineSaving = quantity * row.unitAnnualSavingKwh;
    remaining.set(row.groupId, available - quantity);
    replacedCount += quantity;
    annualSavingKwh += lineSaving;
    deviceCost += row.unitCost * quantity;
    replacementWatts += row.afterW * quantity;
    rows.push({ ...row, quantity, annualSavingKwh: lineSaving, subtotal: currency(row.unitInvestment * quantity) });
  }
  const originalWattsRetained = inputs.groups.reduce((total, group) => total + remaining.get(group.id)! * group.beforeW, 0);
  const afterKw = (originalWattsRetained + replacementWatts) / 1000;
  const annualValue = annualSavingKwh * inputs.electricityPrice;
  if (![afterKw, annualSavingKwh, annualValue].every(Number.isFinite)) throw new Error("照明测算超出计算范围，请核对输入参数。");
  if (annualSavingKwh - inputs.baselineKwh > Math.max(1e-6, inputs.baselineKwh * 1e-9)) {
    throw new Error("照明节电量超过改造范围原用电量，请核对计量范围和运行时间。");
  }
  const installationCost = inputs.installationUnitCost * replacedCount;
  if (status === "optimal" && !meetsTarget(annualSavingKwh, inputs.targetKwh!)) {
    throw new Error("求解结果未通过目标节电量复核，请核对节电目标的小数位。");
  }
  return {
    status, beforeKw: preview.beforeKw, afterKw, reducedKw: preview.beforeKw - afterKw,
    equivalentHours: preview.equivalentHours, baselineKwh: inputs.baselineKwh, annualSavingKwh,
    annualSavingCost: currency(annualValue), investment: currency(deviceCost + installationCost),
    deviceCost: currency(deviceCost), installationCost: currency(installationCost), replacedCount, rows,
    ...(inputs.targetKwh !== undefined && {
      targetKwh: inputs.targetKwh,
      shortfallKwh: meetsTarget(annualSavingKwh, inputs.targetKwh) ? 0 : inputs.targetKwh - annualSavingKwh,
    }),
  };
}

function maximumSavingsPlan(inputs: LightingOptimizationInputs, eligible: LightingOptimizationPreviewRow[]) {
  // Each group has independent stock. Taking its highest-saving options first
  // reaches its maximum, with the lowest price selected first for equal savings.
  const remaining = new Map(inputs.groups.map(group => [group.id, group.count]));
  const sorted = [...eligible].sort((a, b) => b.unitAnnualSavingKwh - a.unitAnnualSavingKwh || a.unitInvestment - b.unitInvestment);
  const selected = new Map<LightingOptimizationPreviewRow, number>();
  for (const row of sorted) {
    const available = remaining.get(row.groupId)!;
    const quantity = Math.min(available, row.maxUnits);
    remaining.set(row.groupId, available - quantity);
    if (quantity) selected.set(row, quantity);
  }
  return selected;
}

function investmentModel(inputs: LightingOptimizationInputs, eligible: LightingOptimizationPreviewRow[]) {
  const stock = new Map<string, string[]>();
  const costTerms: string[] = [];
  const savingTerms = eligible.map((row, index) => {
    const variable = `x${index}`;
    const group = stock.get(row.groupId) ?? [];
    group.push(variable);
    stock.set(row.groupId, group);
    const objectiveCost = row.unitInvestment * 100;
    if (objectiveCost) costTerms.push(`${objectiveCost} ${variable}`);
    return `${row.unitAnnualSavingKwh} ${variable}`;
  });
  const stockConstraints = inputs.groups.flatMap((group, index) => {
    const variables = stock.get(group.id);
    return variables ? [` stock_${index}: ${variables.join(" + ")} <= ${group.count}`] : [];
  });
  return [
    "Minimize", ` obj: ${costTerms.join(" + ") || "0 x0"}`, "Subject To",
    ` annual_target: ${savingTerms.join(" + ")} >= ${inputs.targetKwh}`,
    ...stockConstraints,
    "Bounds", ...eligible.map((row, index) => ` 0 <= x${index} <= ${row.maxUnits}`),
    "Generals", ...eligible.map((_, index) => ` x${index}`), "End",
  ].join("\n");
}

function chosenQuantities(solution: LegacyHighsSolution, eligible: LightingOptimizationPreviewRow[]) {
  if (solution.Status !== "Optimal") throw new Error("求解器未能证明最优投资，请核对输入参数后重试。");
  return new Map(eligible.map((row, index) => {
    const column = solution.Columns[`x${index}`];
    const value = column && "Primal" in column ? column.Primal : NaN;
    const quantity = Math.round(value);
    if (!Number.isSafeInteger(quantity) || Math.abs(value - quantity) > 1e-6) {
      throw new Error(`「${row.groupName} / ${row.name}」未得到有效的整数数量。`);
    }
    return [row, quantity] as const;
  }));
}

export async function calculateLightingOptimization(value: LightingOptimizationInputs, signal?: AbortSignal): Promise<LightingOptimizationResult> {
  signal?.throwIfAborted();
  const inputs = reviewLightingOptimizationInputs(value);
  const preview = previewLightingOptimization(inputs);
  const target = inputs.targetKwh;
  if (target === undefined) return result(inputs, preview, "estimate", new Map(preview.rows.map(row => [row, row.quantity!])));
  if (target === 0) return result(inputs, preview, "optimal", new Map());
  const eligible = preview.rows.filter(row => row.unitAnnualSavingKwh > 0 && row.maxUnits > 0);
  const maximum = result(inputs, preview, "infeasible", maximumSavingsPlan(inputs, eligible));
  if (!meetsTarget(maximum.annualSavingKwh, target)) return maximum;
  const model = investmentModel(inputs, eligible);
  const options = { output_flag: false, time_limit: 10, mip_abs_gap: 0, mip_rel_gap: 0, mip_feasibility_tolerance: 1e-9 };
  const solution = await solveHighs(model, options, signal);
  signal?.throwIfAborted();
  return result(inputs, preview, "optimal", chosenQuantities(solution, eligible));
}
