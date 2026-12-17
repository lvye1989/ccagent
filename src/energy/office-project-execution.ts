import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import type { OfficeDatabaseBaselineVersion } from "./office-database-baseline.js";
import { officeContractTypeSchema } from "./office-contract-type.js";
import { OfficePortfolioReview, officeDecisionBackendSchema, type OfficePortfolioContext } from "./office-portfolio-review.js";
import { OfficeCustomerOutcomes, signedFeedbackProjectKey, customerChoice } from "./office-project-feedback.js";
import { OfficeFinancialActuals, reportingDay } from "./office-rsi-actuals.js";
import { officeProjectCompletionFeedback, type OfficeProjectCompletionFeedback } from "./office-project-completion-feedback.js";
import { objectiveSchema } from "./office-objectives.js";
import { portfolioFinanceReviewSchema } from "./office-portfolio-finance.js";
import { calculateMvSettlement, MAX_MV_METER_BYTES, parseMvMeterFile, type MvSettlementResult } from "./mv-settlement.js";
import { energyPortfolioInputSchema } from "./portfolio-input.js";
import type { RainfallReader } from "./rainfall-database.js";
import { buildEnergyTierCoefficientTable, energyTierCoefficientTableSchema } from "./tier-coefficients.js";

const recordId = z.uuid();
const version = z.number().int().positive();
const fingerprint = z.string().regex(/^[\da-f]{64}$/u);
const portfolioOptions = energyPortfolioInputSchema.shape;
const coefficientFields = energyTierCoefficientTableSchema.shape;
export const officePortfolioPreparationSchema = z.strictObject({
  baselineVersion: version,
  baselineFingerprint: fingerprint,
  finance: portfolioOptions.finance,
  contractType: officeContractTypeSchema.optional(),
  financialReview: portfolioFinanceReviewSchema.optional(),
  constraints: portfolioOptions.constraints,
  tiers: coefficientFields.tiers,
  assumptions: coefficientFields.assumptions,
  mutualExclusions: portfolioOptions.mutualExclusions,
  carbonWeight: portfolioOptions.carbonWeight,
  economyBudgetPct: portfolioOptions.economyBudgetPct,
  economyElectricityTargetPct: portfolioOptions.economyElectricityTargetPct,
  waterPricePerM3: portfolioOptions.waterPricePerM3,
  sensitivity: portfolioOptions.sensitivity,
  decisionBackend: officeDecisionBackendSchema.optional(),
  preference: z.strictObject({ orientation: objectiveSchema.optional(), weights: z.strictObject({
    npv: z.number().min(0).max(100).optional(), carbon: z.number().min(0).max(100).optional(), payback: z.number().min(0).max(100).optional(),
    investment: z.number().min(0).max(100).optional(), risk: z.number().min(0).max(100).optional(),
  }).optional() }).optional(),
  risks: z.array(z.strictObject({ id: z.string().max(160), tierId: z.string().max(140), level: z.enum(["low", "medium", "high", "blocking"]),
    reason: z.string().max(1200), sourceId: z.string().max(140).optional() })).max(200).optional(),
});

export const MAX_MV_UPLOAD_REQUEST = Math.ceil(MAX_MV_METER_BYTES / 3) * 4 + 1024 * 1024;
const meterFile = z.strictObject({ name: z.string().min(1).max(180), data: z.string().min(4).max(Math.ceil(MAX_MV_METER_BYTES / 3) * 4),
  sheet: z.string().max(140).optional(), headerRow: z.number().int().min(1).max(500).optional() });
const meterSubmit = z.strictObject({ schemeId: recordId, schemeFingerprint: fingerprint, settlement: z.record(z.string(), z.unknown()), meterFile: meterFile.optional() });
const meterApprove = z.strictObject({ id: recordId, revision: version, fingerprint, origin: z.literal("actual"), reason: z.string().trim().min(1).max(800) });
const maxRecordBytes = 16 * 1024 * 1024;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new EnergyError(result.error.issues.slice(0, 6).map(issue => `${issue.path.join(".") || "输入"} ${issue.message}`).join("。"), 400, "ENERGY_EXECUTION_INPUT");
}

type CurrentBaseline = () => Promise<{ status: string; approved?: OfficeDatabaseBaselineVersion }>;
type MvRecord = {
  id: string;
  revision: number;
  recordFingerprint: string;
  schemeId: string;
  schemeFingerprint: string;
  candidateId: string;
  createdBy: string;
  createdAt: string;
  plannedInvestment: number;
  plannedAnnualNetBenefit: number;
  plannedAnnualSavings?: { electricityKwh: number; waterM3: number; heatGj: number; gasM3: number; carbonTons: number };
  result: MvSettlementResult;
  approval?: { reviewer: string; approvedAt: string; reason: string; origin?: "actual" };
};

type StoredMvRecord = MvRecord & { completionFeedback?: OfficeProjectCompletionFeedback };

function seal(record: Omit<StoredMvRecord, "recordFingerprint">): StoredMvRecord {
  return { ...record, recordFingerprint: createHash("sha256").update(JSON.stringify(record)).digest("hex") };
}

async function guard(context: OfficePortfolioContext) {
  context.signal?.throwIfAborted();
  await context.assertCurrent?.();
  context.signal?.throwIfAborted();
}

export class OfficeProjectExecution {
  readonly review: OfficePortfolioReview;
  readonly outcomes: OfficeCustomerOutcomes;
  readonly actuals: OfficeFinancialActuals;
  private readonly meterFolder: string;

  constructor(folder: string, private readonly workspace: string, private readonly currentBaseline: CurrentBaseline,
    private readonly rainfall?: RainfallReader, feedbackFile = path.join(folder, "customer-outcomes.json")) {
    this.outcomes = new OfficeCustomerOutcomes(feedbackFile);
    this.review = new OfficePortfolioReview(path.join(folder, "schemes"), this.outcomes);
    this.meterFolder = path.join(folder, "mv");
    this.actuals = new OfficeFinancialActuals(this.meterFolder, async id => (await this.signedPeriod(id)).meter);
  }

  private async activeBaseline() {
    const current = await this.currentBaseline();
    if (current.status !== "approved" || !current.approved || !current.approved.approvalFingerprint || !current.approved.enabledDirections?.length) {
      throw new EnergyError("请先核定当前项目数据包并启用拟测算的措施方向。", 409, "ENERGY_EXECUTION_BASELINE");
    }
    return current.approved;
  }

  private forBaseline(baseline: OfficeDatabaseBaselineVersion, context: OfficePortfolioContext): OfficePortfolioContext {
    return { ...context, assertCurrent: async () => {
      await guard(context);
      const current = await this.activeBaseline();
      if (current.version !== baseline.version || current.approvalFingerprint !== baseline.approvalFingerprint) {
        throw new EnergyError("工程师签认的基线已更新，请从新版本重新生成候选。", 409, "ENERGY_EXECUTION_BASELINE");
      }
    } };
  }

  previewTiers(input: unknown, signal?: AbortSignal) {
    return buildEnergyTierCoefficientTable(input, { workspace: this.workspace, signal, rainfall: this.rainfall });
  }

  async prepare(value: unknown, context: OfficePortfolioContext) {
    const { baselineVersion, baselineFingerprint, finance, contractType, financialReview, tiers, assumptions, risks, preference, decisionBackend, ...options } = parse(officePortfolioPreparationSchema, value);
    await guard(context);
    const baseline = await this.activeBaseline();
    if (baseline.version !== baselineVersion || baseline.fingerprint !== baselineFingerprint) {
      throw new EnergyError("比选请求与当前基线版本不一致。", 409, "ENERGY_EXECUTION_BASELINE");
    }
    const disabled = tiers.filter(tier => !baseline.enabledDirections?.includes(tier.measureId));
    if (disabled.length) throw new EnergyError(`以下档位的措施方向未经启用：${disabled.map(tier => tier.id).join("、")}。`, 409, "ENERGY_EXECUTION_DIRECTION");
    const coefficientTable = await this.previewTiers({ baseline, finance, tiers, assumptions,
      contractType: financialReview?.contract.type ?? contractType }, context.signal);
    // A new product must not bypass exclusions, site risks or a quote-specific cost split.
    const children = (id: string) => coefficientTable.rows.filter(row => row.parentTierId === id).map(row => row.id);
    const mutualExclusions = options.mutualExclusions?.map(group => ({ ...group,
      tierIds: [...group.tierIds, ...group.tierIds.flatMap(children).filter(id => !group.tierIds.includes(id))] }));
    const inheritedRisks = risks?.flatMap(risk => [risk, ...children(risk.tierId).map(tierId => ({
      ...risk, tierId, id: "R-" + createHash("sha256").update(JSON.stringify([risk.id, tierId])).digest("hex").slice(0, 24),
    }))]);
    if (financialReview) for (const row of coefficientTable.rows) {
      const split = row.construction;
      if (!split || row.status !== "confirmed") continue;
      const declared = financialReview.costs.find(item => item.tierId === row.id);
      if (declared && (declared.sourceId !== split.sourceId || declared.construction !== split.amount)) {
        throw new EnergyError(`档位 ${row.id} 的财务建安费与产品报价不一致。`, 400, "ENERGY_EXECUTION_COST_CONFLICT");
      }
      if (!declared) financialReview.costs.push({ tierId: row.id, construction: split.amount, sourceId: split.sourceId });
    }
    const portfolio = parse(energyPortfolioInputSchema, { ...options, mutualExclusions, finance, tiers: coefficientTable.portfolioTiers });
    return this.review.create({ portfolio, contractType, financialReview, risks: inheritedRisks, preference, decisionBackend }, baseline, this.forBaseline(baseline, context), coefficientTable);
  }

  async currentReport(id: string, fingerprint: string) {
    const baseline = await this.activeBaseline();
    const run = await this.review.read(id);
    if (run.fingerprint !== fingerprint || run.approval?.scope !== "financial"
      || run.baseline.version !== baseline.version || run.baseline.approvalFingerprint !== baseline.approvalFingerprint
      || run.baseline.projectData.fingerprint !== baseline.projectData.fingerprint) {
      throw new EnergyError("请核对当前签认基线和财务审定版本。", 409, "ENERGY_REPORT_STALE");
    }
    return run;
  }

  async approve(value: unknown, context: OfficePortfolioContext) {
    await guard(context);
    const baseline = await this.activeBaseline();
    return this.review.approve(value, baseline, this.forBaseline(baseline, context));
  }

  private meterPath(id: string) { return path.join(this.meterFolder, `${parse(recordId, id)}.json`); }

  async readSettlement(id: string) {
    const { completionFeedback: _, ...record } = await this.readStoredSettlement(id);
    return record;
  }

  private async readStoredSettlement(id: string) {
    const file = this.meterPath(id);
    const info = await lstat(file).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new EnergyError("未找到实施核验记录。", 404, "ENERGY_MV_NOT_FOUND");
      throw error;
    });
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > maxRecordBytes) throw new EnergyError("实施核验记录格式无效。", 409);
    const saved = JSON.parse(await readFile(file, "utf8")) as StoredMvRecord;
    const { recordFingerprint, ...body } = saved;
    if (saved.id !== id || seal(body).recordFingerprint !== recordFingerprint) throw new EnergyError("实施核验记录校验失败。", 409);
    return saved;
  }

  private async signedPeriod(id: string) {
    const record = await this.readSettlement(id);
    if (!record.approval || record.result.status !== "ready" ||
        record.approval.origin !== undefined && record.approval.origin !== "actual") {
      throw new EnergyError("需要已签认的实测结算版本。", 409, "ENERGY_ACTUAL_VERSION");
    }
    const run = await this.review.read(record.schemeId);
    const completion = officeProjectCompletionFeedback(run, { ...record, approval: record.approval });
    return { meter: record, completion };
  }

  async *signedPeriods(id?: string) {
    if (id) {
      yield await this.signedPeriod(id);
      return;
    }
    for (const item of await this.listSettlements()) {
      if (item.approval) yield await this.signedPeriod(item.id);
    }
  }

  // Private evidence bundle. Keep financial documents out of ordinary settlement views and report exports.
  async outcomeBundle(id?: string) {
    const settlements = [];
    const linked = new Set<string>();
    for await (const { meter, completion } of this.signedPeriods(id)) {
      linked.add(meter.schemeId);
      settlements.push({ meter, completion, origin: meter.approval?.origin ?? "legacy_signed", financial: await this.actuals.read(meter) });
    }
    const decisions = [];
    const customers = await this.outcomes.byScheme();
    for (const item of await this.review.list()) {
      if (item.status !== "approved" || id && !linked.has(item.id)) continue;
      const run = await this.review.read(item.id);
      const customer = customers.get(run.id + "/" + run.fingerprint);
      decisions.push({ schemeId: run.id, schemeFingerprint: run.fingerprint, projectName: run.projectName,
        approval: run.approval, decision: run.review.decision, customer: customer ? { ...customer, ...customerChoice(customer) } : null });
    }
    return { schemaVersion: 1, exportedAt: new Date().toISOString(), decisions, settlements };
  }

  async listSettlements() {
    const files = await readdir(this.meterFolder, { withFileTypes: true }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
    const items = [];
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith(".json") || !recordId.safeParse(file.name.slice(0, -5)).success) continue;
      const { id, revision, recordFingerprint, schemeId, createdAt, result, approval } = await this.readSettlement(file.name.slice(0, -5));
      items.push({ id, revision, recordFingerprint, schemeId, createdAt, status: result.status, approval,
        periodStart: result.periodStart, periodEnd: result.periodEnd, actualInvestment: result.actualInvestment });
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  async settlementFeedback() {
    const versions = [];
    for await (const { meter: record } of this.signedPeriods()) {
      const actual = record.result.actualInvestment?.amount ?? null;
      versions.push({
        id: record.id, version: record.revision, fingerprint: record.recordFingerprint, schemeId: record.schemeId,
        schemeFingerprint: record.schemeFingerprint, candidateId: record.candidateId,
        baselineVersion: record.result.baseline.version, approval: record.approval,
        periodStart: record.result.periodStart, periodEnd: record.result.periodEnd, sourceIds: record.result.sourceIds,
        plannedInvestment: record.plannedInvestment, actualInvestment: record.result.actualInvestment,
        investmentVariance: actual === null ? null : Math.round((actual - record.plannedInvestment) * 100) / 100,
        plannedAnnualNetBenefit: record.plannedAnnualNetBenefit, plannedAnnualSavings: record.plannedAnnualSavings,
        settledNetBenefit: record.result.settlement.netBenefit, settlement: record.result.settlement,
        measuredPeriodSavings: record.result.lines.map(line => ({ commodity: line.commodity, unit: line.unit, quantity: line.savings, sourceIds: line.sourceIds })),
      });
    }
    return { versions };
  }

  async learningFeedback() {
    const portfolios = await this.review.list();
    const engineering = [];
    for (const item of portfolios) {
      if (item.status !== "approved") continue;
      const run = await this.review.read(item.id);
      const decision = run.review.decision?.status === "evaluated" ? run.review.decision.result : undefined;
      engineering.push({ kind: "engineer_selection", id: run.id, fingerprint: run.fingerprint,
        project: signedFeedbackProjectKey(run),
        baseline: { version: run.baseline.version, projectDataFingerprint: run.baseline.projectData.fingerprint,
          approvalFingerprint: run.baseline.approvalFingerprint, fields: run.baseline.projectData.fields, findings: run.baseline.findings ?? [] },
        objective: run.review.preference.orientation, approval: run.approval, decision,
        customer: await this.outcomes.get(run.id, run.fingerprint) });
    }
    const measured = [];
    for await (const { meter: record, completion } of this.signedPeriods()) {
      measured.push({ ...completion, origin: record.approval!.origin ?? "legacy_signed",
        financial: await this.actuals.read(record) });
    }
    return { schemaVersion: 1, engineering, measured };
  }

  private async persistMv(record: StoredMvRecord) {
    if (Buffer.byteLength(JSON.stringify(record, null, 2)) + 1 > maxRecordBytes) throw new EnergyError("实施核验记录超过大小限制。", 413);
    await writeJsonAtomically(this.meterPath(record.id), record);
  }

  async prepareSettlement(value: unknown, context: OfficePortfolioContext) {
    const input = parse(meterSubmit, value);
    await guard(context);
    const scheme = await this.review.read(input.schemeId);
    const approved = scheme.approval;
    const candidate = approved && scheme.review.ranking.find(row => row.id === approved.candidateId);
    if (!approved || !candidate || scheme.fingerprint !== input.schemeFingerprint) {
      throw new EnergyError("实施核验须关联同一个已审定方案版本。", 409, "ENERGY_MV_SCHEME");
    }
    const file = input.meterFile;
    if (file && (input.settlement.readings !== undefined || file.data.length % 4 !== 0 || /[^A-Za-z0-9+/=]|=(?!={0,1}$)/u.test(file.data))) {
      throw new EnergyError("请使用一个有效表计文件，或提交结构化表计行。", 400, "ENERGY_MV_METER_FILE");
    }
    const imported = file ? parseMvMeterFile({ name: file.name, bytes: Buffer.from(file.data, "base64"), sheet: file.sheet, headerRow: file.headerRow }) : undefined;
    const { baseline } = scheme;
    for (const [key, expected] of Object.entries({ baselineVersion: baseline.version, baselineFingerprint: baseline.fingerprint, boundary: baseline.boundary })) {
      if (input.settlement[key] !== undefined && !isDeepStrictEqual(input.settlement[key], expected)) {
        throw new EnergyError("核验输入中的基线与审定方案不一致。", 409, "ENERGY_MV_BASELINE");
      }
    }
    if (approved.contract && input.settlement.sharing && typeof input.settlement.sharing === "object") {
      const sharing = input.settlement.sharing as Record<string, unknown>;
      if (sharing.mode === "proportional" && sharing.serviceProviderPct !== approved.contract.companySharePct) {
        throw new EnergyError("运行期分成比例与审定合同条件不一致，请先核对合同变更。", 409, "ENERGY_MV_CONTRACT");
      }
    }
    const result = calculateMvSettlement({ ...input.settlement, baselineVersion: baseline.version, baselineFingerprint: baseline.fingerprint,
      boundary: baseline.boundary, ...(imported && { readings: imported.readings }) }, baseline, { readingSource: imported?.source });
    const record = seal({ id: randomUUID(), revision: 1, schemeId: scheme.id, schemeFingerprint: scheme.fingerprint, candidateId: candidate.id,
      createdBy: context.actor, createdAt: new Date().toISOString(), plannedInvestment: candidate.financialReview?.status === "verified"
        ? candidate.financialReview.totalInvestment : candidate.metrics.investment,
      plannedAnnualNetBenefit: candidate.metrics.annualNetBenefit,
      plannedAnnualSavings: { electricityKwh: candidate.metrics.annualElectricitySavingKwh, waterM3: candidate.metrics.annualWaterSavingM3,
        heatGj: candidate.metrics.annualHeatSavingGj, gasM3: candidate.metrics.annualGasSavingM3, carbonTons: candidate.metrics.annualCarbonReductionTons }, result });
    return withFileTransaction(this.meterPath(record.id), async () => {
      await guard(context);
      await this.persistMv(record);
      return record;
    });
  }

  async approveSettlement(value: unknown, context: OfficePortfolioContext) {
    const request = parse(meterApprove, value);
    return withFileTransaction(path.join(this.meterFolder, "settlement-register"), async () => {
      await guard(context);
      const existing = await this.readSettlement(request.id);
      if (existing.revision !== request.revision || existing.recordFingerprint !== request.fingerprint || existing.approval) {
        throw new EnergyError("实施核验记录已更新，请刷新后复核。", 409, "ENERGY_MV_STALE");
      }
      if (existing.result.status !== "ready") throw new EnergyError("表计、计价或分成资料待核，暂不能签认结算。", 409, "ENERGY_MV_PENDING");
      if (existing.result.periodEnd > reportingDay()) {
        throw new EnergyError("核验期尚未结束，不能登记为实测结果。", 409, "ENERGY_MV_FUTURE");
      }
      const overlapping = (await this.listSettlements()).some(item => item.approval
        && item.periodStart <= existing.result.periodEnd && item.periodEnd >= existing.result.periodStart);
      if (overlapping) throw new EnergyError("当前合同能源任务的统计期已有签认结算，时间范围重叠。", 409, "ENERGY_MV_OVERLAP");
      const { recordFingerprint: _, ...body } = existing;
      const signed = { ...body, revision: existing.revision + 1, approval: {
        reviewer: context.actor, approvedAt: new Date().toISOString(), reason: request.reason, origin: request.origin,
      } };
      const scheme = await this.review.read(existing.schemeId);
      const record = seal({ ...signed, completionFeedback: officeProjectCompletionFeedback(scheme, signed) });
      await guard(context);
      await this.persistMv(record);
      const { completionFeedback: _feedback, ...view } = record;
      return view;
    });
  }
}
