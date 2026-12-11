import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { dateValue, parseData, type Cell } from "../services/data/analysis.js";
import { EnergyError } from "./energy-error.js";
import { parseFinanceNumber } from "./finance-math.js";

export const MAX_MV_METER_BYTES = 8 * 1024 * 1024;
export const MAX_MV_METER_ROWS = 20_000;

export const mvCommoditySchema = z.enum(["electricity", "water", "heat", "gas", "gasoline"]);
export type MvCommodity = z.infer<typeof mvCommoditySchema>;
export const mvUnits = { electricity: "kWh", water: "m³", heat: "GJ", gas: "m³", gasoline: "L" } as const;
export const mvIdentifierSchema = z.string().trim().min(1).max(300).regex(/^[^\u0000-\u001f\u007f]+$/u);
export const mvDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine(value => dateValue(value) === value, "日期须为有效的 YYYY-MM-DD");
export const mvMagnitudeSchema = z.number().finite().min(-1e12).max(1e12);
export const mvNonnegativeSchema = mvMagnitudeSchema.min(0);

export const mvMeterReadingSchema = z.strictObject({
  commodity: mvCommoditySchema,
  meterId: mvIdentifierSchema,
  periodStart: mvDateSchema,
  periodEnd: mvDateSchema,
  unit: z.enum(["kWh", "m³", "GJ", "L"]),
  sourceId: mvIdentifierSchema,
  consumption: mvNonnegativeSchema.optional(),
  startReading: mvNonnegativeSchema.optional(),
  endReading: mvNonnegativeSchema.optional(),
}).superRefine((row, context) => {
  if (row.unit !== mvUnits[row.commodity]) context.addIssue({ code: "custom", path: ["unit"], message: `计量单位须为 ${mvUnits[row.commodity]}` });
  if (row.periodEnd < row.periodStart) context.addIssue({ code: "custom", path: ["periodEnd"], message: "抄表期间结束日期不能早于开始日期" });
  if (row.consumption !== undefined) {
    if (row.startReading !== undefined || row.endReading !== undefined) {
      context.addIssue({ code: "custom", path: ["consumption"], message: "区间用量和起止读数只能选一种" });
    }
  } else if (row.startReading === undefined || row.endReading === undefined || row.endReading < row.startReading) {
    context.addIssue({ code: "custom", path: ["endReading"], message: "请提供完整且不倒退的累计表计读数，或填写经核实的区间用量" });
  }
});

export type MvMeterReading = z.infer<typeof mvMeterReadingSchema>;
export type MvReadingSource = { name: string; sheet: string; sha256: string; rows: number[] };
type MeterFile = { name: string; bytes: Uint8Array; sheet?: string; headerRow?: number };

const headers: Record<keyof MvMeterReading, string[]> = {
  commodity: ["commodity", "介质", "能源类型", "资源类型"],
  meterId: ["meterid", "计量表编号", "表计编号", "电表编号", "表号"],
  periodStart: ["periodstart", "开始日期", "起始日期", "期间开始"],
  periodEnd: ["periodend", "结束日期", "截止日期", "期间结束"],
  unit: ["unit", "计量单位", "单位"],
  sourceId: ["sourceid", "来源编号", "证据编号", "凭证编号"],
  consumption: ["consumption", "区间用量", "实测用量", "计量用量", "用量"],
  startReading: ["startreading", "期初表计", "期初读数", "起始读数"],
  endReading: ["endreading", "期末表计", "期末读数", "截止读数"],
};
const key = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/[\s_-]/gu, "");
const headerKeys = new Map(Object.entries(headers).flatMap(([field, aliases]) => aliases.map(alias => [alias, field as keyof MvMeterReading] as const)));

function canonicalCommodity(value: Cell | undefined) {
  const id = key(String(value ?? ""));
  return ({ 电: "electricity", 电力: "electricity", 用电: "electricity", 水: "water", 用水: "water", 自来水: "water", 热: "heat", 热力: "heat", 供热: "heat",
    气: "gas", 天然气: "gas", 燃气: "gas", 汽油: "gasoline" } as Record<string, string>)[id] ?? id;
}

function canonicalUnit(value: Cell | undefined) {
  const id = key(String(value ?? ""));
  return ({ kwh: "kWh", 千瓦时: "kWh", 度: "kWh", m3: "m³", 立方米: "m³", gj: "GJ", 吉焦: "GJ", l: "L", 升: "L" } as Record<string, string>)[id] ?? id;
}

function canonicalDate(value: Cell | undefined) {
  if (typeof value !== "string") return value;
  const normalized = value.normalize("NFKC").trim();
  return /^\d{4}(?:[-/年])\d{1,2}(?:[-/月])\d{1,2}日?$/u.test(normalized) ? dateValue(normalized) ?? normalized : normalized;
}

function canonicalReading(value: Cell | undefined) {
  if (value == null || typeof value === "string" && !value.trim()) return undefined;
  if (typeof value === "number") return value;
  return typeof value === "string" ? parseFinanceNumber(value) : value;
}

export function parseMvMeterFile(input: MeterFile): { readings: MvMeterReading[]; source: MvReadingSource } {
  const name = input.name.trim();
  if (!name || name.length > 300 || /[\/\\\u0000-\u001f\u007f]/u.test(name)
    || ![".csv", ".xlsx", ".xls"].includes(path.extname(name).toLowerCase()) || !input.bytes.length || input.bytes.length > MAX_MV_METER_BYTES) {
    throw new EnergyError("请选择 8 MB 以内的 CSV、XLSX 或 XLS 抄表文件。", 400, "ENERGY_MV_METER_FILE");
  }
  const bytes = Buffer.from(input.bytes);
  const data = (() => {
    try { return parseData(bytes, name, { sheet: input.sheet, headerRow: input.headerRow ?? 1 }); }
    catch (error) {
      const hint = !input.sheet && path.extname(name).toLowerCase() !== ".csv" ? "工作簿有多个工作表时请指定抄表工作表。" : "";
      throw new EnergyError(`抄表文件无法读取。${error instanceof Error ? error.message : ""}${hint}`, 400, "ENERGY_MV_METER_FILE");
    }
  })();
  if (data.rows.length > MAX_MV_METER_ROWS) throw new EnergyError("每份抄表文件最多导入 20,000 条记录。", 400, "ENERGY_MV_METER_FILE");
  if (data.sheets.length > 1 && !input.sheet) throw new EnergyError("工作簿包含多个工作表，请明确指定抄表工作表。", 400, "ENERGY_MV_METER_SHEET");
  const columns = new Map<keyof MvMeterReading, number>();
  for (const [index, column] of data.columns.entries()) {
    // parseData appends a numeric disambiguator to exact duplicate header labels.
    const field = headerKeys.get(key(column.name.replace(/ \(\d+\)$/u, "")));
    if (!field) continue;
    if (columns.has(field)) throw new EnergyError(`抄表表头的「${headers[field][1]}」有重名字段。`, 400, "ENERGY_MV_METER_HEADERS");
    columns.set(field, index);
  }
  const required: (keyof MvMeterReading)[] = ["commodity", "meterId", "periodStart", "periodEnd", "unit", "sourceId"];
  const missing = required.filter(field => !columns.has(field)).map(field => headers[field][1]);
  if (!columns.has("consumption") && !(columns.has("startReading") && columns.has("endReading"))) missing.push("区间用量（或期初、期末读数）");
  if (missing.length) throw new EnergyError(`抄表文件缺少表头：${missing.join("、")}。`, 400, "ENERGY_MV_METER_HEADERS");

  const readings = data.rows.map((cells, index) => {
    const pick = (field: keyof MvMeterReading) => cells[columns.get(field) ?? -1];
    const parsed = mvMeterReadingSchema.safeParse({ commodity: canonicalCommodity(pick("commodity")),
      meterId: String(pick("meterId") ?? ""), periodStart: canonicalDate(pick("periodStart")), periodEnd: canonicalDate(pick("periodEnd")),
      unit: canonicalUnit(pick("unit")), sourceId: String(pick("sourceId") ?? ""), consumption: canonicalReading(pick("consumption")),
      startReading: canonicalReading(pick("startReading")), endReading: canonicalReading(pick("endReading")) });
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      const name = headers[first.path[0] as keyof MvMeterReading]?.[1] ?? "表计记录";
      throw new EnergyError(`抄表文件第 ${data.sourceRows[index]} 行「${name}」无效，${first.message}。`, 400, "ENERGY_MV_METER_ROW");
    }
    return parsed.data;
  });
  return { readings, source: { name, sheet: data.sheet, sha256: createHash("sha256").update(bytes).digest("hex"), rows: data.sourceRows } };
}
