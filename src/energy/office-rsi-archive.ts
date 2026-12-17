import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import type { AuditProcessingRun } from "../services/data/audit-report-processing.js";
import { EnergyError } from "./energy-error.js";
import { newestFirst } from "./office-feedback-log.js";
import type { OfficePortfolioRun } from "./office-portfolio-review.js";
import { customerChoice, signedFeedbackProjectKey, type OfficeCustomerOutcomes } from "./office-project-feedback.js";
import { readRsi, reportEvent, rsiDigest, sampleKinds, type RsiEvent } from "./office-rsi-journal.js";
import type { OfficeEnergyTasks } from "./office-task-catalog.js";
import { readReportPreflightLog } from "./report-checklist.js";

type Customers = Awaited<ReturnType<OfficeCustomerOutcomes["byScheme"]>>;
type Sample = RsiEvent & { schemaVersion: 1; id: string; projectIds: string[] };
const badArchive = () => new EnergyError("无法核对 RSI 样本来源，请检查项目台账。", 409, "ENERGY_RSI_SOURCE");

export function decisionEvent(run: OfficePortfolioRun, customers: Customers): RsiEvent {
  const assessment = run.review.decision;
  const result = assessment?.status === "evaluated" ? assessment.result : undefined;
  const approved = run.approval;
  const customer = customers.get(run.id + "/" + run.fingerprint);
  if (customer && (!approved || !result || customer.project !== signedFeedbackProjectKey(run) ||
      customer.candidateId !== result.choice || customer.policyVersion !== result.policyVersion)) throw badArchive();
  return {
    kind: "decision", runId: run.id, at: run.createdAt, version: result?.policyVersion ?? "unavailable",
    input: { fingerprint: run.fingerprint, revision: run.revision, baseline: run.baseline.projectData.fingerprint,
      objective: run.review.preference.orientation, scope: assessment?.scope, evaluatedCount: result?.rows.length, candidates: run.review.ranking.map(row => row.id) },
    decision: result ? { backend: result.backend, model: result.model, choice: result.choice,
      rawConfidence: result.rows.find(row => row.candidateId === result.choice)?.probability,
      rawAcceptance: result.rawAcceptanceProbability ?? result.acceptanceProbability,
      acceptance: result.acceptanceProbability, calibrationVersion: result.calibrationVersion,
      policyRelease: assessment?.status === "evaluated" ? assessment.policyRelease : undefined,
      retrieval: assessment?.status === "evaluated" ? assessment.history?.retrieval : undefined,
      autoRecommend: result.gate.autoRecommend } : null,
    confidence: result?.confidence ?? null,
    correction: approved ? { candidateId: approved.candidateId, at: approved.approvedAt,
      agreed: result ? approved.candidateId === result.choice : null } : null,
    origin: customer ? customer.origin ?? "legacy_verified" : undefined,
    outcome: customer ? { ...customerChoice(customer), accepted: customer.accepted, selectedCandidateId: customer.selectedCandidateId,
      observedAt: customer.observedAt, recordedAt: customer.recordedAt, sourceRef: rsiDigest(customer.sourceRef) } : null,
    evidence: customer ? "customer" : approved ? "engineering" : "unverified",
  };
}

export function extractionEvents(run: AuditProcessingRun): RsiEvent[] {
  const base = { kind: "extraction" as const, runId: run.id, at: run.createdAt, version: run.parser ?? "unknown" };
  const source = { revision: run.revision, sourceFingerprint: run.sourceFingerprint };
  if (!run.fields.length) return [{ ...base, input: source, decision: null, confidence: null,
    correction: null, outcome: { status: run.status }, evidence: "unverified" }];
  return run.fields.map(field => {
    const review = field.humanReview, original = review?.proposed ?? field, final = review?.verified;
    const matched = final && original.value === final.value && original.unit === final.unit && original.periodYear === final.periodYear;
    return { ...base, input: { ...source, field: field.fieldId, sourceId: original.id, locator: original.evidence?.page },
      decision: { status: review?.inputStatus ?? field.status, value: original.value, unit: original.unit, year: original.periodYear },
      confidence: original.confidence ?? null,
      correction: final && !matched ? { value: final.value, unit: final.unit, year: final.periodYear } : null,
      outcome: review ? { status: review.outcome, matched: matched ?? false, at: review.reviewedAt } : null,
      evidence: review ? "reviewed" : "unverified" };
  });
}

async function checkSource(name: string, directory = true) {
  const info = await lstat(name).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (info && (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1))) throw badArchive();
}

// Err on the side of keeping related tasks together. Never use these links as outcome labels.
export function splitGroups(projects: { taskId: string; projectId: string; buildingType?: string; associations: string[] }[],
  reports: Map<string, Set<string>>) {
  const parent = new Map<string, string>();
  function root(key: string) {
    const path = [];
    while (parent.has(key)) { path.push(key); key = parent.get(key)!; }
    for (const id of path) parent.set(id, key);
    return key;
  }
  function join(a: string, b: string) {
    const x = root(a), y = root(b);
    if (x !== y) parent.set(x < y ? y : x, x < y ? x : y);
  }
  for (const task of projects) for (const alias of task.associations) join(task.projectId, "name/" + alias);
  for (const [id, tasks] of reports) for (const task of tasks) join(task, "report/" + id);
  return projects.map(({ associations, ...task }) => ({ ...task, splitGroup: rsiDigest("split-v1", root(task.projectId)) }));
}

// Existing ledgers stay authoritative. Joining on read preserves task/source deletion and late labels.
// A task key survives renames. Shared reports and signed project names constrain future train/test splits,
// but never authorize attaching a customer's answer or a settlement to a different scheme.
export async function rsiArchive(catalog: OfficeEnergyTasks, audits: () => Promise<AuditProcessingRun[]>,
  params: URLSearchParams, signal: AbortSignal, analysis = false) {
  const invalid = () => new EnergyError("请检查样本类型、项目编号或分页参数。", 400, "ENERGY_RSI_FILTER");
  const kind = params.get("kind"), project = params.get("projectId"), run = params.get("runId");
  const download = analysis || params.get("format") === "json" || params.get("format") === "xlsx";
  const actualOnly = params.get("origin") === "actual";
  if (params.has("origin") && (!actualOnly || params.getAll("origin").length !== 1)) throw invalid();
  if (download && (params.has("offset") || params.has("limit")) || params.has("format") && !download) throw invalid();
  const limit = download ? 50000 : Number(params.get("limit") ?? 100), offset = Number(params.get("offset") ?? 0);
  if (kind !== null && !sampleKinds.some(name => name === kind) || project !== null && !/^[a-f0-9]{64}$/u.test(project) ||
      !Number.isSafeInteger(limit) || limit < 1 || !download && limit > 500 || !Number.isSafeInteger(offset) || offset < 0 ||
      ["projectId", "runId", "kind", "limit", "offset", "format", "snapshot"].some(key => params.getAll(key).length > 1)) throw invalid();
  const projects: { taskId: string; projectId: string; buildingType?: string; associations: string[] }[] = [];
  const titles = new Map<string, string>();
  const reports = new Map<string, Set<string>>();
  const extractions = await audits();
  const fingerprints = new Set(extractions.flatMap(row => row.sourceFingerprint ? [row.sourceFingerprint] : []));
  const items: Sample[] = [];
  const counts = Object.fromEntries(sampleKinds.map(name => [name, 0]));
  const ids = new Set<string>();
  const hash = createHash("sha256");
  let total = 0, bytes = 0;
  function add(event: RsiEvent, projectIds: string[], key: string, relatedRunId = event.relatedRunId) {
    signal.throwIfAborted();
    if (analysis && !["decision", "settlement", "financial"].includes(event.kind)) return;
    if (actualOnly && event.origin !== "actual") return;
    if (project && !projectIds.includes(project) || run && event.runId !== run && relatedRunId !== run) return;
    const id = rsiDigest("rsi-v1", event.kind, key);
    if (ids.has(id) || !sampleKinds.includes(event.kind) || !Number.isFinite(Date.parse(event.at))) throw badArchive();
    ids.add(id);
    counts[event.kind]++;
    if (kind && event.kind !== kind) return;
    const sample = { ...event, schemaVersion: 1 as const, id, projectIds, relatedRunId };
    const json = JSON.stringify(sample);
    hash.update(json);
    if (total++ >= offset && items.length < limit) {
      bytes += Buffer.byteLength(json);
      items.push(sample);
    }
    if (download && total > limit || bytes > 32 * 1024 * 1024) {
      throw new EnergyError("样本数据过多，请按类型或项目筛选后再导出。", 413, "ENERGY_RSI_SIZE");
    }
  }
  let customers: Customers | undefined;
  const { tasks } = await catalog.list();
  for (const task of tasks.sort((a, b) => a.id.localeCompare(b.id))) {
    signal.throwIfAborted();
    await catalog.use(task.id, false, async bench => {
      const { file, read } = bench.rsiDraft();
      const folder = path.dirname(file);
      for (const name of [path.dirname(folder), folder, ...["schemes", "mv", "report-composition"].map(dir => path.join(folder, dir))]) {
        await checkSource(name);
      }
      await checkSource(file, false);
      const stored = await read();
      const projectId = path.basename(folder);
      if (analysis) titles.set(projectId, task.title);
      const associations = new Set<string>();
      const link = (reportId: string) => {
        const linked = reports.get(reportId) ?? new Set<string>();
        linked.add(projectId);
        reports.set(reportId, linked);
      };
      if (fingerprints.size) {
        await checkSource(path.join(folder, "project-library"));
        await checkSource(path.join(folder, "project-library", "project-library.sqlite"), false);
        for (const doc of (await bench.libraryList()).items) if (fingerprints.has(doc.id)) link(doc.id);
      }
      for (const id of Object.keys(stored.rsiAuditLinks ?? {})) link(id);
      for (const value of Object.values(stored.surveyFieldSelections ?? {})) {
        if (value.sourceId && value.evidence?.sourceKind === "audit") link(value.sourceId);
      }
      for await (const event of readRsi(folder, signal, stored.rsiCards)) {
        // Only signed source ledgers can issue result labels.
        if (event.origin !== undefined || !["measurement", "routing", "report"].includes(event.kind)) throw badArchive();
        add(event, [projectId], rsiDigest(projectId, event.runId, event.kind === "measurement" ? event.input : null));
      }
      if (stored.feedbackLog) for await (const row of newestFirst(file, stored.feedbackLog, signal)) {
        add({ kind: "correction", runId: row.operationId ?? "revision/" + row.revision, at: row.time, version: "feedback-v1",
          input: { field: row.field, unit: row.unit, tool: row.tool, revision: row.revision, before: row.before },
          decision: null, confidence: null, correction: { after: row.after, reason: row.reason, reviewId: row.reviewId },
          outcome: { change: row.change }, evidence: row.recommendationSourceId || row.reason === "数据处理回填" ? "system" : "confirmed",
        }, [projectId], row.id, row.auditRunId);
        if (row.auditRunId) link(row.auditRunId);
      }
      const preflight = path.join(folder, "report-composition", "preflight.json");
      await checkSource(preflight, false);
      const legacy = await readReportPreflightLog(preflight);
      const seen = new Map<string, number>();
      for (const row of legacy) {
        if (row.requestId) continue;
        const digest = rsiDigest(projectId, row);
        const index = seen.get(digest) ?? 0;
        seen.set(digest, index + 1);
        const id = digest + "/" + index;
        add(reportEvent(id, row.at, { ...row, blocked: row.quality === "formal" && !row.validation.passed,
          issues: [...row.validation.missing, ...row.validation.warnings].map(item => item.code + ":" + item.itemId) }), [projectId], id);
      }
      const schemes = new Map<string, string>();
      for (const entry of await bench.execution.review.list()) {
        signal.throwIfAborted();
        const scheme = await bench.execution.review.read(entry.id);
        const alias = signedFeedbackProjectKey(scheme);
        if (alias) associations.add(alias);
        schemes.set(scheme.id, scheme.fingerprint);
        customers ??= await bench.execution.outcomes.byScheme();
        add(decisionEvent(scheme, customers), [projectId], rsiDigest(projectId, scheme.id));
      }
      for await (const { meter: row } of bench.execution.signedPeriods()) {
        if (schemes.get(row.schemeId) !== row.schemeFingerprint || !row.approval) throw badArchive();
        add({ kind: "settlement", runId: row.id, at: row.approval.approvedAt, version: "mv-v1",
          origin: row.approval.origin ?? "legacy_signed",
          input: { schemeFingerprint: row.schemeFingerprint, candidateId: row.candidateId, plannedInvestment: row.plannedInvestment,
            plannedAnnualSavings: row.plannedAnnualSavings, plannedAnnualNetBenefit: row.plannedAnnualNetBenefit },
          decision: null, confidence: null, correction: null, evidence: "measured",
          outcome: { periodStart: row.result.periodStart, periodEnd: row.result.periodEnd, fingerprint: row.recordFingerprint,
            actualInvestment: row.result.actualInvestment?.amount ?? null, netBenefit: row.result.settlement.netBenefit,
            savings: row.result.lines.map(({ commodity, unit, savings, sourceIds, measuredConsumption, adjustedBaseline }) =>
              ({ commodity, unit, quantity: savings, measuredConsumption, adjustedBaseline, sources: sourceIds.map(id => rsiDigest(id)) })) },
        }, [projectId], rsiDigest(projectId, row.id), row.schemeId);
        for (const actual of await bench.execution.actuals.read(row)) {
          add({ kind: "financial", origin: "actual", evidence: "financial", version: "financial-v1",
            runId: row.id, at: actual.recordedAt, decision: null, confidence: null, correction: null,
            input: { schemeFingerprint: row.schemeFingerprint, settlementFingerprint: row.recordFingerprint,
              candidateId: row.candidateId, periodStart: row.result.periodStart, periodEnd: row.result.periodEnd },
            outcome: { metric: actual.metric, currency: actual.currency, amount: actual.amount,
              sourceDate: actual.sourceDate, sourceRef: rsiDigest(actual.sourceRef) },
          }, [projectId], rsiDigest(projectId, row.id, actual.metric), row.schemeId);
        }
      }
      projects.push({ taskId: task.id, projectId, buildingType: task.buildingType, associations: [...associations].sort() });
    });
  }
  for (const audit of extractions) {
    const linked = new Set(reports.get(audit.id));
    if (audit.sourceFingerprint) {
      for (const id of reports.get(audit.sourceFingerprint) ?? []) linked.add(id);
      // Reprocessing identical bytes is another prediction, never an independent split.
      const key = "content/" + audit.sourceFingerprint;
      const group = reports.get(key) ?? new Set<string>();
      for (const id of linked) group.add(id);
      reports.set(key, group);
    }
    const projectIds = [...linked].sort();
    for (const event of extractionEvents(audit)) {
      add(event, projectIds, rsiDigest(audit.id, "sourceId" in event.input ? event.input.sourceId : null));
    }
  }
  signal.throwIfAborted();
  const groups = splitGroups(projects, reports).map(row => ({ ...row, ...(analysis && { title: titles.get(row.projectId) }) }));
  const snapshot = hash.update(JSON.stringify(groups)).digest("hex");
  if (params.has("snapshot") && params.get("snapshot") !== snapshot) {
    throw new EnergyError("样本已更新，请重新查询。", 409, "ENERGY_RSI_CHANGED");
  }
  return { schemaVersion: 1, snapshot, projects: groups, counts, total, offset, limit, items };
}
