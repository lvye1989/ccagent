import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { parseData } from "../services/data/analysis.js";
import { auditReportFieldSchema } from "../services/data/audit-report-fields.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { financeCoefficientDefinitions } from "./finance.js";
import { defaultRainwaterInputs } from "./rainwater.js";
import { financeWorkbookDefaults } from "./finance-workbook-defaults.js";
import { energyProducts } from "./products.js";
import { benchmarks } from "./office-benchmark.js";
import { defaultLightingInstallationUnitCost } from "./office-fields.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import { officePvDefaults, pvAreaDefaults } from "./office-pv.js";
import { gridFactorSources, henanStandard, officeSurveyCoefficientDefaults, powerFactors } from "./office-survey-coefficients.js";
import { checkRevision, surveyWritableFields, type Context } from "./office-workbench-input.js";
import { rainwaterSurveyRunoffDefault } from "./rainwater-survey-defaults.js";
import { defaultWaterSavingInputs } from "./water-saving.js";
import { waterSavingSurveyFaucetFlowDefault } from "./water-saving-survey-defaults.js";
import type { EnergyProjectInputDefault } from "./types.js";

export const coefficientLibraryName = "通用系数参数库";
const fieldPattern = /^(?:(?:gas|gasoline|heat|electricity|water)(?:Coal|Carbon)Factor|areaCorrectionFactor|benchmark(?:9|10)(?:Limit|Reference|Target)Confirmed|rain(?:RunoffCoefficient|NetEnergySavingKwhPerM3|NetCarbonReductionKgCo2ePerM3)|waterSavingFaucetAfterLpm|solar(?:PanelWp|EquivalentHours)|transformer(?:Hours|(?:Old|New)(?:Idle|Load)W)|lamp\dAfterW|.*UnitCost|.*Pct)$/u;
const fields = auditReportFieldSchema.filter(d => fieldPattern.test(d.id) && surveyWritableFields.has(d.id) &&
  !surveyWritableFields.get(d.id)?.archiveOnly && d.id !== "transformerLoadPct");
const targets = fields.map(({ id, label, unit, group }) => ({ id, label, unit: unit || "1", group }));
const byId = new Map(targets.map(t => [t.id, t]));
const text = z.string().trim().min(1).max(500).regex(/^[^\u0000-\u001f\u007f]+$/u);
const entry = z.strictObject({
  id: text, label: text, field: z.string(), group: text, value: text, unit: text, scope: text, source: text,
  url: z.url({ protocol: /^https?$/u }).max(1500).optional(), uploaded: z.boolean().optional(),
});
export type Coefficient = z.infer<typeof entry>;
const recordSchema = z.strictObject({ revision: z.number().int().nonnegative(), items: z.array(entry).max(1000) });
const mutation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("upload"), revision: z.number().int(), name: text.max(200).regex(/\.(?:xlsx?|csv|json)$/iu),
    data: z.string().min(1).max(2_800_000).regex(/^[a-zA-Z0-9+/]+=*$/u) }),
  z.strictObject({ action: z.literal("remove"), revision: z.number().int(), id: text }),
]);

function builtinEntries() {
  const items: Coefficient[] = [];
  function add(field: string, value: number | string, scope: string, source: string, url?: string, suffix = "") {
    const target = byId.get(field)!;
    items.push({ id: "CF-" + field + suffix, label: target.label, field, group: field === "electricityCarbonFactor" ? "电网排放因子 · 地区与年度" : target.group, value: String(value),
      unit: target.unit, scope, source, url });
  }
  function fromDefault(field: string, item: EnergyProjectInputDefault, origin: string, suffix = "") {
    add(field, item.value, item.description, item.sources?.map(s => s.label).join("、") || origin, item.sources?.[0]?.url, suffix);
  }
  const defaults = officeProjectInputDefaults({ heatSource: "市政外购热力", fuelTypes: "天然气", applicableBenchmark: "DB41/T 1960.1—2020" });
  for (const [field, item] of Object.entries(defaults)) {
    if (field !== "electricityCarbonFactor" && byId.has(field)) fromDefault(field, item, "分布式光伏测算 · 方案初算默认值");
  }
  const beijing = "https://jgj.beijing.gov.cn/zwgk/2024zcwj/2024sjzcwj/202407/P020240704382028191008.pdf#page=17";
  for (const [field, value] of [["gasCoalFactor", 1.33], ["heatCoalFactor", 34.1]] as const) {
    add(field, value, "北京公共机构统计，" + (value === 1.33 ? "仅天然气" : "热力当量 0.0341 kgce/MJ 换算"),
      "DB11/T 2223—2024 表 C.1", beijing, "-BJ");
  }
  for (const { year } of [...gridFactorSources].reverse()) {
    for (const province of ["全国", ...Object.keys(powerFactors)]) {
      const item = officeSurveyCoefficientDefaults({ projectAddress: province, baselineYear: String(year) }).electricityCarbonFactor!;
      add("electricityCarbonFactor", item.value, province + " " + year + " 年，核对项目地区和基准年度",
        item.sources![0]!.label, item.sources![0]!.url, "-" + year + "-" + province);
    }
  }
  const policy = "https://ecpi.ggj.gov.cn/tzgg/202607/t20260731_49595.htm";
  const boundary = "纳入统计的公共机构，2025 年至 2030 年";
  for (const [id, value] of [["policyCarbonIntensityTargetPct", 8.5], ["policyEnergyIntensityTargetPct", 5]] as const) {
    add(id, value, boundary, "国管节能〔2026〕161号", policy);
  }
  items.push({ id: "CF-water-policy", field: "", group: "公共机构政策目标与改造后对标", label: "人均用水量降幅目标",
    value: "3", unit: "%", scope: boundary + "，与项目雨水回收目标分别核算", source: "国管节能〔2026〕161号", url: policy });
  for (const [metric, rows] of Object.entries(benchmarks)) {
    for (const [i, row] of rows.entries()) for (const [j, size] of ["大型", "中型", "小型"].entries()) {
      items.push({ id: "CF-quota-" + metric + "-" + i + "-" + j, field: "", group: "能耗定额",
        label: (metric === "area" ? "单位面积非供暖能耗" : "人均综合能耗") + " · 约束 / 基准 / 引导",
        value: row.slice(2 + j * 3, 5 + j * 3).join(" / "), unit: metric === "area" ? "kgce/㎡" : "kgce/人",
        scope: ["河南", row[0], row[1], size + "党政机关"].join(" · "), source: "《总技术方案》定额表 · DB41/T 1960.1—2020", url: henanStandard.url });
    }
  }
  for (const [i, roof] of ["硬屋面", "铺石子的平屋面", "绿化屋面基质厚度300mm"].entries())
    fromDefault("rainRunoffCoefficient", rainwaterSurveyRunoffDefault(roof)!, "", "-" + i);
  fromDefault("waterSavingFaucetAfterLpm", waterSavingSurveyFaucetFlowDefault("无压力补偿二级水效洗面器水嘴")!, "");
  add("waterSavingTargetRatePct", defaultWaterSavingInputs.targetRatePct, "器具与检漏改造，按现场目标复核", "节水改造投资比选 · 默认值");
  add("waterSavingContingencyRatePct", defaultWaterSavingInputs.contingencyRatePct, "器具与检漏改造，按概算复核", "节水改造投资比选 · 默认值");
  add("lightingInstallationUnitCost", defaultLightingInstallationUnitCost, "照明改造，按现场工程量与报价复核", "照明安装及配套初算默认值");
  add("solarRoofUnitCost", officePvDefaults.roofUnitCost, "屋顶，按项目报价核定", "分布式光伏测算 · 默认值");
  add("solarWallUnitCost", 4.5, "2022 年昆明南立面光伏幕墙研究假设，按组件峰值折算。仅供历史方案比选，需另核现行含税报价。",
    "天风证券《BIPV 两大主要场景：光伏幕墙和光伏屋顶比较研究》幕墙单位投资",
    "https://pdf.dfcfw.com/pdf/H3_AP202209131578356412_1.pdf#page=6");
  add("solarGroundUnitCost", officePvDefaults.groundUnitCost, "地面，按项目报价核定", "分布式光伏测算 · 默认值");
  for (const [key, value] of Object.entries(pvAreaDefaults)) {
    const label = ({ panelAreaM2: "单块组件面积", roofLayoutFactor: "屋面布置系数", groundLayoutFactor: "地面布置系数",
      wallLayoutFactor: "墙面布置系数" } as Record<string, string>)[key]!;
    items.push({ id: "CF-" + key, field: "", label, group: "分布式光伏", value: String(value), unit: key === "panelAreaM2" ? "㎡" : "1",
      source: "分布式光伏测算 · 面积法默认值", scope: "按实际组件和布置图校核" });
  }
  for (const product of energyProducts) {
    const lamp = /^EMC-L0([1-5])$/u.exec(product.id)?.[1];
    if (!lamp) continue;
    for (const spec of product.parameters) {
      const field = spec.label === "拟选功率" ? "AfterW" : spec.label === "报告参考单价" ? "UnitCost" : "";
      const value = Number.parseFloat(spec.value);
      if (field && Number.isFinite(value)) add("lamp" + lamp + field, value, product.type + "，按选型和含税报价复核",
        "《总技术方案》表3-1 · " + product.id);
    }
  }
  add("waterSavingFaucetUnitCost", defaultWaterSavingInputs.faucets[0]!.unitCost, "辉县办公楼水嘴限流件，复核含税报价", "节水改造投资比选 · 样例");
  add("rainUnitCost", defaultRainwaterInputs.unitCost, "辉县案例，仅用于设备比选。方案投资另核定总额", "雨水回用测算 · 样例");
  items.push({ id: "CF-water-supply-SZ-2025", field: "", group: "供水行业参考", label: "供水行业基准碳强度",
    value: "1.796", unit: "吨/万立方米自来水", scope: "深圳 2025 年供水企业口径，不能直接作为项目节水或雨水回用净减碳系数",
    source: "深圳市 2025 年度供电、供气、供水行业基准碳强度及调控因子设定",
    url: "https://www.sz.gov.cn/attachment/1/1688/1688122/12666103.pdf" });
  const projectName = "辉县市委政府大院";
  for (const { id, label, initial } of financeCoefficientDefinitions) {
    const reference = financeWorkbookDefaults(projectName)?.[id];
    const value = reference?.value ?? initial;
    if (value !== undefined) items.push({ id: "CF-" + id, field: "", label, value, unit: "%", group: "投资运营测算参考",
      scope: "测算假设，按项目融资、税务与合同口径另行核定", source: reference?.source || "投资运营测算 · 初算默认值" });
  }
  for (const [field, item] of Object.entries(officeProjectInputDefaults({ projectName }))) {
    if (!byId.has(field) || defaults[field] || field === "electricityCarbonFactor") continue;
    fromDefault(field, { ...item, description: "辉县案例，仅供初估。" + item.description }, "辉县《总技术方案》及能源审计测算");
  }
  for (const field of ["discountPct", "contingencyPct"]) {
    const item = financeWorkbookDefaults(projectName)![field]!;
    add(field, item.value, "辉县案例，按项目财务条件核定", item.source);
  }
  return entry.array().parse(items);
}

const builtins = builtinEntries();
const projectSpecific = targets.filter(target => !builtins.some(item => item.field === target.id)).map(target => ({
  ...target, guidance: target.id.startsWith("benchmark") || target.id === "areaCorrectionFactor"
    ? "按项目适用地方标准、规模、供暖类别和修正条款核定。河南定额在能耗定额分类查阅。"
    : ["companySharePct", "serviceRiskPct", "serviceAdjustmentPct"].includes(target.id)
      ? "按项目合同、托管费用约定和收益分配条款确认。"
      : "需同一边界的供水、输送和处理数据，回用时扣除新增泵耗及处理消耗，不能直接用行业基准替代。",
}));
function parseUpload(name: string, data: string) {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > 2 * 1024 * 1024) throw new EnergyError("文件不能超过 2 MB。");
  let table;
  try { table = parseData(bytes, name, { headerRow: 1, preservePercent: true }); }
  catch { throw new EnergyError("请按参数模板上传可读取的 Excel、CSV 或 JSON 文件。"); }
  if (table.sheets.length !== 1 || table.warnings.length || !table.rows.length || table.rows.length > 300)
    throw new EnergyError("请使用单一工作表，每次上传 1 至 300 行有效数据，公式请先粘贴为值。");
  const headers = table.columns.map(c => c.name);
  if (headers.some(h => /^(?:字段编号|参数名称|参数值|单位|适用范围|来源|来源链接) \(\d+\)$/u.test(h))) throw new EnergyError("模板列名不能重复。");
  if (!["参数名称", "参数值", "单位", "适用范围", "来源"].every(h => headers.includes(h)))
    throw new EnergyError("缺少参数名称、参数值、单位、适用范围或来源列，请使用下载的模板。");
  return table.rows.flatMap((row, index) => {
    const get = (key: string) => String(row[headers.indexOf(key)] ?? "").trim();
    const line = "第 " + table.sourceRows[index] + " 行";
    if (!get("参数值")) return [];
    const id = get("字段编号"), label = get("参数名称");
    const field = id ? byId.get(id) : targets.find(t => t.label === label);
    if (id && !field || field && field.label !== label) throw new EnergyError(line + "字段编号与参数名称不匹配。");
    const unit = get("单位");
    if (field && unit.normalize("NFKC") !== field.unit.normalize("NFKC")) throw new EnergyError(line + "单位应为 " + field.unit);
    const value = get("参数值").normalize("NFKC");
    const raw = unit === "%" ? value.replace(/%$/u, "") : value;
    const n = Number(raw);
    const range = fields.find(d => d.id === field?.id)?.range;
    if (!/^[+-]?\d+(?:\.\d+)?$/u.test(raw) || !Number.isFinite(n) || Math.abs(n) > 1e12 ||
      n < (range?.min ?? 0) || n > (range?.max ?? 1e12) || unit === "%" && n > 100 ||
      range?.integer && !Number.isSafeInteger(n) || field?.id === "rainRunoffCoefficient" && n > 1 ||
      field?.id.endsWith("Hours") && n > 8784) throw new EnergyError(line + "参数值不在有效范围内。");
    const core = { field: field?.id || "", label, value: String(n), unit: field?.unit || unit,
      group: field?.id === "electricityCarbonFactor" ? "电网排放因子 · 地区与年度" : field?.group || "自定义参考", scope: get("适用范围"), source: get("来源"), url: get("来源链接") || undefined };
    const hash = createHash("sha256").update(JSON.stringify(core)).digest("hex").slice(0, 20);
    const parsed = entry.safeParse({ ...core, id: "CF-U-" + hash, uploaded: true });
    if (!parsed.success) throw new EnergyError(line + "请核对参数名称、单位、适用范围、来源和链接。");
    return [parsed.data];
  });
}

export class OfficeCoefficientLibrary {
  constructor(private readonly file: string) {}
  private async read() {
    try { return recordSchema.parse(JSON.parse(await readFile(this.file, "utf8"))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { revision: 0, items: [] as Coefficient[] };
      throw new EnergyError("参数库无法读取，请核对文件。", 409);
    }
  }
  async list() {
    const { revision, items } = await this.read();
    return { revision, targets, projectSpecific, items: [...items, ...builtins] };
  }
  async search(query: string, id?: string, limit = 30, offset = 0) {
    const { items, revision } = await this.list();
    const terms = query.normalize("NFKC").toLowerCase().split(/[\s,，、]+/u).filter(Boolean);
    const matches = items.filter(row => id ? row.id === id : terms.every(term =>
      Object.values(row).join(" ").normalize("NFKC").toLowerCase().includes(term)));
    return { revision, total: matches.length, items: matches.slice(offset, offset + Math.min(limit, 50)),
      ...(!id && !matches.length && { requiresProjectEvidence: projectSpecific.filter(t => terms.every(term =>
        Object.values(t).join(" ").normalize("NFKC").toLowerCase().includes(term))) }) };
  }
  async change(input: unknown, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const parsed = mutation.safeParse(input);
    if (!parsed.success) throw new EnergyError("请选择有效的系数文件或上传条目。");
    const body = parsed.data;
    const rows = body.action === "upload" ? parseUpload(body.name, body.data) : [];
    if (body.action === "upload" && !rows.length) throw new EnergyError("请先填写参数值。");
    return withFileTransaction(this.file, async () => {
      const current = await this.read();
      checkRevision(body.revision, current.revision);
      const items = new Map(current.items.map(item => [item.id, item]));
      if (body.action === "remove") {
        if (!items.delete(body.id)) throw new EnergyError("仅可删除本工作区已上传的系数。");
      } else for (const row of rows) items.set(row.id, row);
      if (items.size > 1000) throw new EnergyError("上传的系数最多保留 1000 项。");
      const changed = Math.abs(items.size - current.items.length);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      if (changed) await writeJsonAtomically(this.file, { revision: current.revision + 1, items: [...items.values()] });
      return { changed, duplicates: rows.length - (body.action === "upload" ? changed : 0) };
    });
  }
}
