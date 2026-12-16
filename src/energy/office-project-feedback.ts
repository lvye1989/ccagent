import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { buildDecisionCalibration } from "./office-decision-calibration.js";
import type { OfficePortfolioRun } from "./office-portfolio-review.js";

const shortText = z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u);
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const timestamp = z.iso.datetime({ offset: true });
const request = z.strictObject({ id: z.uuid(), fingerprint: hash, candidateId: shortText, accepted: z.boolean(),
  selectedCandidateId: shortText.optional(), observedAt: timestamp, sourceRef: shortText });
const storedOutcome = request.extend({ kind: z.literal("verified_customer_selection"), project: hash,
  recordedAt: timestamp, verifiedBy: shortText, scope: z.enum(["technical", "financial"]), backend: z.enum(["rule", "jev"]), model: shortText,
  policyVersion: shortText, choiceProbability: z.number().min(0).max(1), engineerAgreed: z.boolean(),
  acceptanceProbability: z.number().min(0).max(1), candidateCount: z.number().int().min(1).max(64) });
const storedRecords = z.array(storedOutcome).max(20000);
type Outcome = z.infer<typeof storedOutcome>;
type Context = { actor: string; signal?: AbortSignal; assertCurrent?: () => Promise<void> };
const sizeLimit = 16 * 1024 * 1024;

function feedbackError(message: string, status = 409) {
  return new EnergyError(message, status, "ENERGY_PROJECT_FEEDBACK");
}

export function signedFeedbackProjectKey(run: OfficePortfolioRun) {
  const project = run.baseline.projectData.fields.find(field => field.id === "projectName")?.value
    .normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
  if (project && run.baseline.approvalFingerprint) return createHash("sha256").update(project).digest("hex");
}

export class OfficeCustomerOutcomes {
  constructor(private readonly file: string) {}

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

  async get(id: string, fingerprint: string) {
    return (await this.read()).find(item => item.id === id && item.fingerprint === fingerprint) ?? null;
  }

  async calibration() {
    const records = await this.read();
    // Engineering approval, measured savings and silence are never labels for customer acceptance.
    return buildDecisionCalibration(records.filter(record => record.candidateCount > 1)
      .map(({ accepted, ...record }) => ({ ...record, customerAccepted: accepted })));
  }

  async record(input: unknown, context: Context, readRun: (id: string) => Promise<OfficePortfolioRun>) {
    const parsed = request.safeParse(input), actor = shortText.safeParse(context.actor);
    if (!parsed.success || !actor.success) throw feedbackError("请提供工程审定版本、客户选择、证据编号和实际观察时间。", 400);
    const observation = parsed.data;
    return withFileTransaction(this.file, async () => {
      context.signal?.throwIfAborted();
      const run = await readRun(observation.id);
      const decision = run.review.decision, approval = run.approval;
      if (!approval || !run.baseline.approvalFingerprint || run.fingerprint !== observation.fingerprint ||
        decision?.status !== "evaluated" || decision.scope !== (approval.scope ?? "technical") ||
        observation.candidateId !== decision.result.choice) {
        throw feedbackError("客户选择须引用已签认的比选版本及当时呈交的推荐方案。");
      }
      const selected = observation.selectedCandidateId;
      if (selected && (!run.review.ranking.some(row => row.id === selected) ||
        observation.accepted !== (selected === observation.candidateId))) {
        throw feedbackError("记录的客户选择与候选编号不一致。", 400);
      }
      const now = new Date();
      const observedAt = Date.parse(observation.observedAt);
      if (observedAt <= Date.parse(approval.approvedAt) || observedAt > now.getTime()) {
        throw feedbackError("客户结果时间须晚于工程审定且不晚于当前时间。", 400);
      }
      const records = await this.read();
      const previous = records.find(item => item.id === observation.id);
      if (previous) {
        if (Object.entries(observation).every(([key, value]) => previous[key as keyof Outcome] === value) &&
            previous.selectedCandidateId === observation.selectedCandidateId) return previous;
        throw feedbackError("该比选已登记独立客户结果，请保留原始记录。");
      }
      const { backend, model, policyVersion, rows, acceptanceProbability, rawAcceptanceProbability } = decision.result;
      const choiceProbability = rows.find(row => row.candidateId === decision.result.choice)?.probability;
      if (choiceProbability === undefined) throw feedbackError("本次比选缺少推荐方案的原始概率。");
      const project = signedFeedbackProjectKey(run);
      if (!project) throw feedbackError("客户选择须关联已签认名称的项目。");
      const record = storedOutcome.parse({ ...observation, kind: "verified_customer_selection", verifiedBy: actor.data,
        project, recordedAt: now.toISOString(), scope: decision.scope, backend, model, policyVersion,
        choiceProbability, engineerAgreed: approval.candidateId === observation.candidateId,
        acceptanceProbability: rawAcceptanceProbability ?? acceptanceProbability, candidateCount: rows.length });
      await context.assertCurrent?.();
      context.signal?.throwIfAborted();
      const next = [...records, record];
      if (next.length > 20000 || Buffer.byteLength(JSON.stringify(next, null, 2)) >= sizeLimit) {
        throw feedbackError("客户选择样本存储容量已满。", 413);
      }
      await writeJsonAtomically(this.file, next);
      return record;
    });
  }
}
