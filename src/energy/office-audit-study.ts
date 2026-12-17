import { monthlyFindings } from "./office-study-checks.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AUDIT_PDF_BASE64, AUDIT_PDF_BYTES, AUDIT_PDF_MB } from "../../web/audit-upload.js";
import { EnergyError } from "./energy-error.js";
import { readEnergyPdfPages } from "./sourceDocuments.js";
import { extractAuditEvidence, type AuditEvidence } from "./office-audit-extraction.js";
import { auditSiteFacts } from "./office-audit-report-baseline.js";
import { auditStudyInput } from "./office-audit-options.js";
import { studyInputSchema, type StudyInput } from "./office-study-input.js";
import type { StudyCandidate } from "./office-study-evaluation.js";
import { diagnoseStudy, type StudyDiagnosis } from "./office-study-diagnostics.js";

export type AuditRecord = {
  siteFacts?: ReturnType<typeof auditSiteFacts>;
  fileName: string; pages: number; evidence: AuditEvidence; analysis: string[];
  ledger: { electricity: number; water: number; historicalFee?: number };
};

const fmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
export function auditOverview(e: AuditEvidence) {
  const annual = e.annual;
  if (!annual.length || !annual.some(row => row.year === e.year)) throw new Error("缺少完整基准年水电账单。");
  const mean = (key: "electricityCost" | "waterCost" | "electricityKwh" | "waterM3") =>
    annual.reduce((sum, row) => sum + row[key], 0) / annual.length;
  const electricity = mean("electricityCost"), water = mean("waterCost");
  const historicalFee = e.payroll != null && e.maintenance != null ? electricity + water + e.payroll + e.maintenance : undefined;
  const trend = (label: string, before: number, after: number) => before > 0
    ? label + (before === after ? "持平" : (after > before ? "增长 " : "下降 ") + fmt.format(Math.abs(after / before - 1) * 100) + "%")
    : label + "上期基数为零";
  const first = annual[0]!, prev = annual.at(-2);
  const analysis = [
    [e.buildings && e.buildings + " 栋", e.areaM2 && fmt.format(e.areaM2) + " ㎡", e.people && fmt.format(e.people) + " 人",
      e.areaM2 && "单位面积年用电 " + fmt.format(e.electricityKwh / e.areaM2) + " kWh/㎡",
      e.people && "人均年用水 " + fmt.format(e.waterM3 / e.people) + " m³"].filter(Boolean).join("，"),
    first.year + " 至 " + e.year + " 年按月账单汇总，年均用电 " + fmt.format(mean("electricityKwh")) + " kWh，年均用水 " + fmt.format(mean("waterM3")) + " m³。",
    ...(prev ? [e.year + " 年相较 " + prev.year + " 年，" + trend("用电", prev.electricityKwh, e.electricityKwh)
      + "，" + trend("用水", prev.waterM3, e.waterM3) + "。以同期人数、运行时间和抄表周期复核变化原因。"] : []),
    "年均实付电费 " + fmt.format(electricity) + " 元，水费 " + fmt.format(water) + " 元。"
      + (historicalFee === undefined ? "运维资料不全，不推算合同价。" :
        "加上历史人工 " + fmt.format(e.payroll!) + " 元和有记录年度的平均维修费 " + fmt.format(e.maintenance!)
        + " 元，历史年费合计 " + fmt.format(historicalFee) + " 元。该值仅供洽谈托管边界，不代表已签价格或改造后成本。"),
    ...(e.heatGj != null && e.heatCarbonTonsPerTj != null ? [
      "热力按报告所列单位折算为 " + fmt.format(e.heatGj * e.heatCarbonTonsPerTj / 1000) +
      " tCO₂。若适用 JS/T 303—2026 第 8.3 条外购热力缺省因子 0.11 tCO₂/GJ，同一热量对应 " +
      fmt.format(e.heatGj * 0.11) + " tCO₂。需先核实供热量与适用因子，本次不计供热减排。"] : []),
    ...monthlyFindings(e),
    ...e.diagnostics,
  ].filter(Boolean);
  return { analysis, ledger: { electricity, water, historicalFee } };
}

export async function readAuditStudy(file: { name: string; data: string }, signal?: AbortSignal,
  readPages: typeof readEnergyPdfPages = readEnergyPdfPages) {
  const tooLarge = () => new EnergyError("审计 PDF 不能超过 " + AUDIT_PDF_MB + " MB。", 413, "ENERGY_STUDY_TOO_LARGE");
  if (file.data.length > AUDIT_PDF_BASE64) throw tooLarge();
  const bytes = Buffer.from(file.data, "base64");
  if (bytes.length > AUDIT_PDF_BYTES) throw tooLarge();
  try {
    if (bytes.toString("base64") !== file.data || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      throw new Error("文件内容不是有效的 PDF。");
    }
    const pages = await readPages(bytes, signal);
    signal?.throwIfAborted();
    if (!pages.some(p => p.text.trim())) throw new Error("未读到分页文本，请先在数据处理中识别扫描件。");
    const evidence = extractAuditEvidence(pages);
    const audit: AuditRecord = { fileName: file.name, pages: pages.length, evidence, siteFacts: auditSiteFacts(pages), ...auditOverview(evidence) };
    const input = studyInputSchema.parse(auditStudyInput(evidence));
    if (evidence.heatGj != null && evidence.heatCarbonTonsPerTj != null) {
      input.sources.push({ id: "JS303", kind: "design", title: "国管局 JS/T 303—2026 第 8.3 条，国家因子库无适用值时的热力缺省情景。https://www.ggj.gov.cn/tzgg/202603/P020260323391227168041.pdf#page=8" });
    }
    if (input.reference || input.electricityKwh !== evidence.electricityKwh || input.waterM3 !== evidence.waterM3 || input.year !== evidence.year) {
      throw new Error("测算基准与本次上传的报告不一致。");
    }
    return { input, audit, digest: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    signal?.throwIfAborted();
    const reason = error instanceof z.ZodError ? error.issues.slice(0, 3).map(i => i.path.join(".") + " " + i.message).join("，")
      : error instanceof Error ? error.message.slice(0, 280) : "请核对报告表式。";
    throw new EnergyError("审计报告未转入比选。" + reason, 422, "ENERGY_AUDIT_INPUT");
  }
}

// The indicative annual fee sets NPV to zero. It is not a contract price or a signed baseline.
export function auditFees(audit: AuditRecord, input: StudyInput, candidates: StudyCandidate[]) {
  const fee = audit.ledger.historicalFee;
  if (fee === undefined) return [];
  const { analysisYears, discountRatePct } = input.portfolio.finance;
  return candidates.flatMap(({ id, metrics, financialReview: f }) => {
    const net = metrics.annualGrossBenefit - metrics.annualOperatingCost;
    const expense = fee - net;
    return [...new Set([Math.min(5, analysisYears), analysisYears])].map(years => {
      const factor = Array.from({ length: years }, (_, i) => (1 + discountRatePct / 100) ** (-i - 1)).reduce((sum, n) => sum + n, 0);
      return { id, years, expense, fee: expense + f.totalInvestment / factor, npv: net * factor - f.totalInvestment };
    });
  });
}

export function auditDiagnoses(input: StudyInput, e: AuditEvidence): StudyDiagnosis[] {
  const rows = diagnoseStudy(input).filter(row => !["ac-control", "office-control"].includes(row.measureId));
  const describe = (id: StudyDiagnosis["measureId"], label: string, consumption: number | undefined, action: string) => {
    const tiers = input.portfolio.tiers.filter(t => t.measureId === id && t.status !== "pending");
    const sources = new Set(tiers.flatMap(t => t.sourceIds ?? []));
    const status = tiers.length ? "available" as const : "pending" as const;
    const problem = consumption === undefined ? "缺分项用电记录。" :
      "分项年用电 " + fmt.format(consumption) + " kWh" + (e.electricityKwh > 0 ? "，占购电量 " +
      fmt.format(consumption / e.electricityKwh * 100) + "%" : "") + "。";
    return { measureId: id, label, status, problem, action, sourceIds: [...sources], tierIds: tiers.map(t => t.id) };
  };
  rows.unshift(describe("ac-control", "空调控制", e.acKwh, "复核分体机数量及控制接口，分区试行设温和下班关机，按气象和开启时长校正节电量。"),
    describe("office-control", "办公设备控制", e.officeKwh, "核对独立回路，排除机房、值班和连续供电设备，实测待机负荷后再配控制器。"));
  const lamps = rows.findIndex(r => r.measureId === "lighting");
  if (lamps !== -1 && input.portfolio.tiers.some(t => t.measureId.startsWith("lighting-"))) {
    rows.splice(lamps, 1,
      describe("lighting-panel", "照明平板灯", e.lightingKwh, "现场确认灯具尺寸及显色性，按分区点灯时长核算平板灯节能。"),
      describe("lighting-tube", "照明灯管", e.lightingKwh, "核对双管配对、镇流器和照度。与平板灯按功率拆分同一照明基准。"));
  }
  for (const row of rows) {
    if (row.measureId.startsWith("lighting-") && e.lightingKwh != null) {
      const tier = input.portfolio.tiers.find(t => t.measureId === row.measureId);
      const saving = tier?.benefits?.[0]?.annualElectricitySavingKwh;
      row.problem = "两类灯具共用照明基准 " + fmt.format(e.lightingKwh) + " kWh，不可重复相加。"
        + (saving === undefined ? "本项节电待核。" : "按功率分摊，本项预计年节电 " + fmt.format(saving) + " kWh。");
    }
    if (row.measureId === "transformer-efficiency" && e.transformer && e.lossKwh != null && e.transformer.savingKwh > e.lossKwh) {
      row.problem = "报告年节电 " + e.transformer.savingKwh + " kWh 高于分项损耗 " + e.lossKwh + " kWh，不计收益。";
    }
    if (row.measureId === "monitoring-platform") row.problem = "平台与各分项节能范围重合，分表核验前不叠加。";
    if (row.measureId === "water-saving" && e.missingWaterMeters) row.problem = "主要设备缺 " + e.missingWaterMeters + " 块水表，先补计量再定位异常。";
    if (row.measureId === "heating-climate-compensation" && e.heatUnpaid) row.problem = "供热费用未实际支付，节热不直接计作现金收入。";
  }
  return rows;
}
