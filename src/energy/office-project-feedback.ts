import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { OfficePolicyRegistry, type ManagedCalibration } from "./office-rsi-policy.js";
import { exposureSchema } from "./office-rsi-review.js";
import type { RsiAnalysis } from "./office-rsi-analysis.js";
import type { OfficePortfolioRun } from "./office-portfolio-review.js";

const shortText = z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u);
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const timestamp = z.iso.datetime({ offset: true });
const request = z.strictObject({ origin: z.literal("actual"), id: z.uuid(), fingerprint: hash, candidateId: shortText, accepted: z.boolean(),
  selectedCandidateId: shortText.optional(), observedAt: timestamp, sourceRef: shortText });
const historicalRequest = z.strictObject({ mode: z.enum(["preview", "apply"]), observations: z.array(z.unknown()).min(1).max(100) });
// Previously verified records predate explicit origin declarations.
const storedOutcome = request.partial({ origin: true }).extend({ kind: z.literal("verified_customer_selection"), project: hash,
  exposure: exposureSchema.optional(), issuedAt: timestamp.optional(),
  recordedAt: timestamp, verifiedBy: shortText, scope: z.enum(["technical", "financial"]), backend: z.enum(["rule", "jev"]), model: shortText,
  policyVersion: shortText, choiceProbability: z.number().min(0).max(1), engineerAgreed: z.boolean(),
  acceptanceProbability: z.number().min(0).max(1), candidateCount: z.number().int().min(1).max(64) });
const storedRecords = z.array(storedOutcome).max(20000);
type Outcome = z.infer<typeof storedOutcome>;
type Observation = z.infer<typeof request>;
type Context = { actor: string; signal?: AbortSignal; assertCurrent?: () => Promise<void> };
type ReadRun = (id: string) => Promise<OfficePortfolioRun>;
type ImportRow = { row: number; status: "ready" | "already_recorded" | "imported" } |
  { row: number; status: "rejected"; code: string; message: string };
const sizeLimit = 16 * 1024 * 1024;

function feedbackError(message: string, status = 409) {
  return new EnergyError(message, status, "ENERGY_PROJECT_FEEDBACK");
}

async function assertCurrent(context: Context) {
  context.signal?.throwIfAborted();
  await context.assertCurrent?.();
  context.signal?.throwIfAborted();
}

async function verifyOutcome(observation: Observation, actor: string, readRun: ReadRun, now: Date, previous?: Outcome) {
  const run = await readRun(observation.id);
  const decision = run.review.decision, approval = run.approval;
  if (run.id !== observation.id || !approval || !run.baseline.approvalFingerprint || run.fingerprint !== observation.fingerprint ||
    decision?.status !== "evaluated" || decision.scope !== (approval.scope ?? "technical") ||
    observation.candidateId !== decision.result.choice) {
    throw feedbackError("客户选择须引用已签认的比选版本及当时呈交的推荐方案。");
  }
  const selected = observation.selectedCandidateId;
  if (selected && (!run.review.ranking.some(row => row.id === selected) ||
    observation.accepted !== (selected === observation.candidateId))) {
    throw feedbackError("记录的客户选择与候选编号不一致。", 400);
  }
  const approvedAt = Date.parse(approval.approvedAt), observedAt = Date.parse(observation.observedAt);
  if (!Number.isFinite(approvedAt) || !Number.isFinite(observedAt) || observedAt <= approvedAt || observedAt > now.getTime()) {
    throw feedbackError("客户结果时间须晚于工程审定且不晚于当前时间。", 400);
  }
  if (previous) {
    if (Object.entries(observation).every(([key, value]) => key === "origin" || previous[key as keyof Outcome] === value) &&
      previous.selectedCandidateId === observation.selectedCandidateId) return previous;
    throw feedbackError("该比选已登记独立客户结果，请保留原始记录。");
  }
  const { backend, model, policyVersion, rows, acceptanceProbability, rawAcceptanceProbability } = decision.result;
  const choiceProbability = rows.find(row => row.candidateId === decision.result.choice)?.probability;
  if (choiceProbability === undefined) throw feedbackError("本次比选缺少推荐方案的原始概率。");
  const project = signedFeedbackProjectKey(run);
  if (!project) throw feedbackError("客户选择须关联已签认名称的项目。");
  return storedOutcome.parse({ ...observation, kind: "verified_customer_selection", verifiedBy: actor,
    project, recordedAt: now.toISOString(), scope: decision.scope, backend, model, policyVersion,
    ...(decision.policyRelease?.exposure && { exposure: decision.policyRelease.exposure, issuedAt: run.createdAt }),
    choiceProbability, engineerAgreed: approval.candidateId === observation.candidateId,
    acceptanceProbability: rawAcceptanceProbability ?? acceptanceProbability, candidateCount: rows.length });
}

export function customerChoice(row: Outcome) {
  return { origin: row.origin ?? "legacy_verified",
    finalCandidateId: row.accepted ? row.candidateId : row.selectedCandidateId ?? null,
    choiceStatus: row.accepted ? "accepted" : row.selectedCandidateId ? "alternative" : "rejected" };
}

function checkCapacity(records: Outcome[]) {
  if (records.length > 20000 || Buffer.byteLength(JSON.stringify(records, null, 2)) >= sizeLimit) {
    throw feedbackError("客户选择样本存储容量已满。", 413);
  }
}

export function feedbackProjectNameKey(name: string | undefined) {
  const project = name?.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
  if (project) return createHash("sha256").update(project).digest("hex");
}

export function signedFeedbackProjectKey(run: OfficePortfolioRun) {
  if (run.baseline.approvalFingerprint) {
    return feedbackProjectNameKey(run.baseline.projectData.fields.find(field => field.id === "projectName")?.value);
  }
}

export class OfficeCustomerOutcomes {
  private readonly policies: OfficePolicyRegistry;
  constructor(private readonly file: string) {
    this.policies = new OfficePolicyRegistry(file);
  }

  private async read(): Promise<Outcome[]> {
    try {
      const info = await lstat(this.file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > sizeLimit) {
        throw feedbackError("客户选择样本存储格式异常。", 500);
      }
      return storedRecords.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async byScheme() {
    return new Map((await this.read()).map(row => [row.id + "/" + row.fingerprint, row]));
  }

  async get(id: string, fingerprint: string) {
    return (await this.read()).find(item => item.id === id && item.fingerprint === fingerprint) ?? null;
  }

  private samples(records: Outcome[]) {
    // Engineering approval, measured savings and silence are never labels for customer acceptance.
    return records.filter(record => record.candidateCount > 1)
      .map(({ accepted, ...record }) => ({ ...record, customerAccepted: accepted }));
  }

  async calibration() {
    return withFileTransaction(this.file, async () => this.policies.synchronize(this.samples(await this.read())));
  }

  async commitPolicyUse(policy: ManagedCalibration["policy"], save: () => Promise<void>) {
    return withFileTransaction(this.file, async () => {
      await this.policies.verifyCurrent(policy, this.samples(await this.read()));
      await save();
    });
  }

  async reviewSuggestions(report: RsiAnalysis, projectId: string | null, context: Context, body?: unknown) {
    return withFileTransaction(this.file, async () => {
      await assertCurrent(context);
      const rows = this.samples(await this.read());
      return this.policies.review(rows, report, projectId, body === undefined ? undefined :
        { body, actor: context.actor, authorize: () => assertCurrent(context) });
    });
  }

  async controlPolicy(body: unknown, context: Context) {
    return withFileTransaction(this.file, async () => {
      await assertCurrent(context);
      const { groups, policy } = await this.policies.synchronize(this.samples(await this.read()), {
        body, actor: context.actor, authorize: () => assertCurrent(context),
      });
      return { groups, policy };
    });
  }

  private async commit(records: Outcome[]) {
    await writeJsonAtomically(this.file, records);
    // A policy failure must not turn a committed customer reply into a failed submission.
    // The decision path independently rechecks before any learned version can be used.
    try { await this.policies.synchronize(this.samples(records)); }
    catch { console.warn("客户答复已保存，策略将在下一次比选前重新验证。"); }
  }

  async record(input: unknown, context: Context, readRun: ReadRun) {
    const parsed = request.safeParse(input), actor = shortText.safeParse(context.actor);
    if (!parsed.success || !actor.success) throw feedbackError("仅接受 origin 为 actual 的真实客户答复，请核对审定版本、选择、证据编号和实际时间。", 400);
    const observation = parsed.data;
    return withFileTransaction(this.file, async () => {
      await assertCurrent(context);
      const records = await this.read();
      const previous = records.find(item => item.id === observation.id);
      const record = await verifyOutcome(observation, actor.data, readRun, new Date(), previous);
      await assertCurrent(context);
      if (previous) return previous;
      const next = [...records, record];
      checkCapacity(next);
      await this.commit(next);
      return record;
    });
  }

  async importHistorical(input: unknown, context: Context, readRun: ReadRun) {
    const parsed = historicalRequest.safeParse(input), actor = shortText.safeParse(context.actor);
    if (!parsed.success || !actor.success) throw feedbackError("请选择预检或导入，并提供 1 至 100 条客户选择记录。", 400);
    const { mode, observations } = parsed.data;
    const evaluate = async () => {
      await assertCurrent(context);
      const records = await this.read();
      const existing = new Map(records.map(record => [record.id, record]));
      const seen = new Set<string>();
      const next: Outcome[] = [];
      const results: ImportRow[] = [];
      const now = new Date();
      for (const [index, value] of observations.entries()) {
        context.signal?.throwIfAborted();
        const row = index + 1;
        try {
          const observation = request.safeParse(value);
          if (!observation.success) throw feedbackError("仅接受 origin 为 actual 的真实客户答复，请核对审定版本、选择、证据编号和实际时间。", 400);
          const { id } = observation.data;
          if (seen.has(id)) throw feedbackError("该比选在本批次中重复。", 400);
          seen.add(id);
          const previous = existing.get(id);
          const outcome = await verifyOutcome(observation.data, actor.data, readRun, now, previous);
          if (!previous) next.push(outcome);
          results.push({ row, status: previous ? "already_recorded" : "ready" });
        } catch (error) {
          if (!(error instanceof EnergyError) || error.status < 400 || error.status >= 500) throw error;
          results.push({ row, status: "rejected", code: error.code, message: error.message });
        }
      }
      const rejected = results.filter(result => result.status === "rejected").length;
      const ready = next.length, canApply = rejected === 0;
      const write = canApply && mode === "apply" && ready > 0;
      const combined = [...records, ...next];
      if (canApply && ready > 0) checkCapacity(combined);
      await assertCurrent(context);
      if (write) await this.commit(combined);
      return { mode, canApply, rejected, ready: write ? 0 : ready,
        alreadyRecorded: observations.length - ready - rejected, imported: write ? ready : 0,
        results: write ? results.map(result => result.status === "ready" ? { ...result, status: "imported" as const } : result) : results };
    };
    return mode === "preview" ? evaluate() : withFileTransaction(this.file, evaluate);
  }
}
