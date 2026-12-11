import { meterRows, noMeteringPoint } from "./office-fields.js";
import { meterCoveragePct, meterShortfall, monitoringCostDefinitions, workItemSubtotal } from "./monitoring-platform-formulas.js";

export type MeterCount = number | "na";
const existingMeterTypes = ["electric", "water", "heat"] as const;
const meterEnergy = ["electric", "electric", "electric", "water", "water", "water", "heat", "gas"] as const;
type ExistingMeterType = typeof existingMeterTypes[number];
type MeterEnergy = typeof meterEnergy[number];

export interface MonitoringPlatformInputs {
  meterRows: { id: string; target?: MeterCount; installed?: MeterCount }[];
  existingMeters: Partial<Record<ExistingMeterType, MeterCount>>;
  connectedMeters: { electric?: number; water?: number };
  investment: {
    mode: "itemized" | "direct";
    total?: number;
    items: { id: string; quantity?: number; unitCost?: number }[];
  };
}

export interface MonitoringPlatformResult {
  meterRows: {
    id: string; label: string; energy: MeterEnergy; target: number | null; installed: number | null;
    coveragePct: number | null; gap: number | null;
  }[];
  existingMeters: Record<ExistingMeterType, number | null>;
  connectedMeters: MonitoringPlatformInputs["connectedMeters"];
  investment: {
    mode: MonitoringPlatformInputs["investment"]["mode"];
    total: number | null;
    items: { id: string; label: string; unit: string; quantity: number | null; unitCost: number | null; subtotal: number | null }[];
    missing: string[];
  };
}

export const monitoringMeterRows = meterRows.map((label, index) => ({
  id: `meter${index + 1}`, label, energy: meterEnergy[index]!,
}));

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error(`请填写${label}。`);
  return value as Record<string, unknown>;
}

function rowsById(value: unknown, ids: readonly string[], label: string) {
  if (!Array.isArray(value) || value.length > ids.length) throw new Error(`请核对${label}。`);
  const rows = new Map<string, Record<string, unknown>>();
  for (const raw of value) {
    const row = record(raw, label);
    if (typeof row.id !== "string" || !ids.includes(row.id) || rows.has(row.id)) {
      throw new Error(`${label}包含无效或重复的项目。`);
    }
    rows.set(row.id, row);
  }
  return rows;
}

function optionalNumber(value: unknown, label: string, integer = false): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || integer && !Number.isSafeInteger(value)) {
    throw new Error(`${label}须为${integer ? "非负整数" : "有限的非负数"}。`);
  }
  return value === 0 ? 0 : value;
}

function optionalMeterCount(value: unknown, label: string): MeterCount | undefined {
  if (typeof value === "string" && (value === "na" || noMeteringPoint(value.trim()))) return "na";
  return optionalNumber(value, label, true);
}

export function reviewMonitoringPlatformInputs(value: unknown): MonitoringPlatformInputs {
  const input = record(value, "能源监测平台系统参数");
  const metering = rowsById(input.meterRows ?? [], monitoringMeterRows.map(({ id }) => id), "表计点位清单");
  const savedExisting = record(input.existingMeters ?? {}, "核定的现有表计数量");
  const savedConnections = record(input.connectedMeters ?? {}, "拟接入平台的既有表计数量");
  const savedInvestment = record(input.investment ?? {}, "投资测算参数");
  const mode = savedInvestment.mode ?? "itemized";
  if (mode !== "itemized" && mode !== "direct") throw new Error("请选择有效的投资测算方式。");
  const savedItems = rowsById(savedInvestment.items ?? [], monitoringCostDefinitions.map(([id]) => id), "投资明细");
  const existingMeters: MonitoringPlatformInputs["existingMeters"] = {};
  const connectedMeters: MonitoringPlatformInputs["connectedMeters"] = {};
  for (const [energy, label] of [["electric", "电表"], ["water", "水表"], ["heat", "热量表"]] as const) {
    const existing = optionalMeterCount(savedExisting[energy], `核定的现有${label}数量`);
    if (existing !== undefined) existingMeters[energy] = existing;
    if (energy === "heat") continue;
    const connected = optionalNumber(savedConnections[energy], `拟接入平台的既有${label}数量`, true);
    if (connected !== undefined) connectedMeters[energy] = connected;
  }

  const rows = monitoringMeterRows.map(({ id, label }) => {
    const raw = metering.get(id);
    const target = optionalMeterCount(raw?.target, `${label}应装数量`);
    const installed = optionalMeterCount(raw?.installed, `${label}已装数量`);
    return { id, ...(target !== undefined && { target }), ...(installed !== undefined && { installed }) };
  });
  const items = monitoringCostDefinitions.map(([id, , label, unit]) => {
    const raw = savedItems.get(id);
    const quantity = optionalNumber(raw?.quantity, `${label}工程量`, unit !== "m");
    const unitCost = optionalNumber(raw?.unitCost, `${label}含税单价`);
    return { id, ...(quantity !== undefined && { quantity }), ...(unitCost !== undefined && { unitCost }) };
  });
  const total = optionalNumber(savedInvestment.total, "核定的监测平台投资总额");
  return { meterRows: rows, existingMeters, connectedMeters, investment: { mode, items, ...(total !== undefined && { total }) } };
}

function meterValue(count?: MeterCount): number | null {
  return count === "na" ? null : count ?? 0;
}

function calculateInvestment(input: MonitoringPlatformInputs["investment"]): MonitoringPlatformResult["investment"] {
  if (input.mode === "direct") return {
    mode: input.mode, total: input.total ?? null, items: [], missing: input.total === undefined ? ["核定的监测平台投资总额"] : [],
  };

  const missing: string[] = [];
  const byId = new Map(input.items.map(item => [item.id, item]));
  const items = monitoringCostDefinitions.map(([id, , label, unit]) => {
    const { quantity, unitCost } = byId.get(id) ?? {};
    let subtotal: number | null = null;
    if (quantity === undefined) {
      missing.push(`${label}工程量`);
    } else if (quantity > 0 && unitCost === undefined) {
      missing.push(`${label}含税单价`);
    } else {
      subtotal = workItemSubtotal(quantity, () => unitCost!);
    }
    return { id, label, unit, quantity: quantity ?? null, unitCost: unitCost ?? null, subtotal };
  });
  const total = items.reduce((sum, item) => sum + (item.subtotal ?? 0), 0);
  if (!Number.isFinite(total)) throw new Error("监测平台投资超出计算范围，请核对工程量及含税单价。");
  return { mode: input.mode, total: missing.length ? null : total, items, missing };
}

export function calculateMonitoringPlatform(value: MonitoringPlatformInputs): MonitoringPlatformResult {
  const inputs = reviewMonitoringPlatformInputs(value);
  const rowsById = new Map(inputs.meterRows.map(row => [row.id, row]));
  const rows = monitoringMeterRows.map(row => {
    const input = rowsById.get(row.id);
    const target = meterValue(input?.target);
    const installed = meterValue(input?.installed);
    return { ...row, target, installed,
      coveragePct: target === null || installed === null ? null : meterCoveragePct(target, installed),
      gap: target === null || installed === null ? null : meterShortfall(target, installed),
    };
  });
  const existingMeters: MonitoringPlatformResult["existingMeters"] = { electric: 0, water: 0, heat: 0 };
  for (const energy of existingMeterTypes) {
    const known = inputs.existingMeters[energy];
    const result = known === undefined
      ? rows.reduce((sum, row) => sum + (row.energy === energy ? row.installed ?? 0 : 0), 0)
      : meterValue(known);
    if (result !== null && !Number.isSafeInteger(result)) throw new Error("现有表计合计数量超出计算范围。");
    existingMeters[energy] = result;
  }
  return { meterRows: rows, existingMeters, connectedMeters: inputs.connectedMeters, investment: calculateInvestment(inputs.investment) };
}
