import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import lockfile from "proper-lockfile";
import type { EnergyAsk } from "../../energy/agent.js";
import { readOfficeRecentUtilityPdf, type OfficeRecentUtilityEvidence,
  type ReportedUtilityReference } from "../../energy/office-survey-audit-utility-references.js";
import { withFileTransaction, writeJsonAtomically } from "../../utils/fileTransaction.js";
import { getCCAgentPath } from "../../utils/paths.js";
import { auditFileBytes, auditSizeHint } from "../../../web/audit-upload.js";
import { parseAuditReport, type AuditArchiveContent } from "./audit-report-source.js";
import { checkAuditFieldConsistency, extractAuditReportFields, type AuditBatchProgress, type AuditReportExtraction, type AuditReportField } from "./audit-report-fields.js";

export { AUDIT_PDF_BYTES as MAX_AUDIT_REPORT_BYTES } from "../../../web/audit-upload.js";
const MAX_RUN_BYTES = 12 * 1024 * 1024;
const MAX_ARCHIVE_CACHE_BYTES = 48 * 1024 * 1024;
const RUN_TIMEOUT_MS = 30 * 60_000;
const sourceLease = { realpath: false, stale: 60_000 };
const stagedSuffix = ".json.deleting";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function auditProcessingScopeKey(accountId: string, canonicalWorkspace: string) {
  return digest(JSON.stringify([accountId, process.platform === "win32" ? canonicalWorkspace.toLowerCase() : canonicalWorkspace]));
}

export class AuditProcessingError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "audit_processing_error") { super(message); }
}

type FieldStatus = "accepted" | "review" | "rejected";
type AuditSampleValue = Pick<AuditReportField, "id" | "value" | "unit" | "periodYear" | "confidence" | "evidence" | "reviewable">;
type AuditHumanReview = { reviewerId: string; reviewedAt: string; inputRevision: number; inputStatus: "accepted" | "review"; outcome: "approve" | "reject";
  proposed: AuditSampleValue; alternatives: AuditSampleValue[]; verified?: AuditSampleValue };
export type AuditProcessingField = AuditReportField & { status: FieldStatus; candidates?: AuditReportField[]; reviewedAt?: string; humanReview?: AuditHumanReview };
export type AuditProcessingRun = {
  sourceFingerprint?: string;
  id: string;
  name: string;
  status: "queued" | "parsing" | "extracting" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
  revision: number;
  parser?: "mineru" | "pdf-text" | "markdown";
  sectionCount?: number;
  progress?: AuditBatchProgress;
  notices: string[];
  error?: string;
  fields: AuditProcessingField[];
  billingEvidence?: OfficeRecentUtilityEvidence | null;
};
export type AuditArchiveSource = {
  name: string;
  bytes: Buffer;
  content: (signal: AbortSignal) => Promise<AuditArchiveContent>;
  reportedUtilityReferences?: ReportedUtilityReference[];
};
type Scope = { workspace: string; accountId: string };
type Model = (signal: AbortSignal) => EnergyAsk;
type Dependencies = { parse?: typeof parseAuditReport; extract?: typeof extractAuditReportFields; home?: string };

function inputReport(input: Record<string, unknown>) {
  if (typeof input.name !== "string" || input.name.length > 180 || /[/\\\u0000-\u001f\u007f]/u.test(input.name)) {
    throw new AuditProcessingError("审计报告文件名无效。");
  }
  const name = input.name.trim();
  if (!/\.(?:pdf|md|markdown)$/iu.test(name)) throw new AuditProcessingError("请选择 PDF 或 Markdown 格式的审计报告。");
  const data = input.data;
  const limit = auditFileBytes(name);
  const tooLarge = () => new AuditProcessingError(auditSizeHint + "。", 413, "audit_report_too_large");
  if (typeof data === "string" && data.length > Math.ceil(limit / 3) * 4) throw tooLarge();
  if (typeof data !== "string" || !data || data.length % 4 !== 0 || /[^A-Za-z0-9+/=]|=(?!={0,1}$)/u.test(data)) {
    throw new AuditProcessingError("上传的报告数据无效。");
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > limit) throw tooLarge();
  if (!bytes.length || /\.pdf$/iu.test(name) && !bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
    throw new AuditProcessingError("上传文件不是有效的 PDF 或内容为空。");
  }
  return { name, bytes };
}

function isActive(run: AuditProcessingRun) { return ["queued", "parsing", "extracting"].includes(run.status); }

function sampleValue({ id, value, unit, periodYear, confidence, evidence, reviewable }: AuditReportField): AuditSampleValue {
  return { id, value, unit, periodYear, confidence, evidence, reviewable };
}

function summarize(run: AuditProcessingRun) {
  const { fields, billingEvidence: _billingEvidence, ...metadata } = run;
  return { ...metadata, acceptedCount: fields.filter(field => field.status === "accepted").length,
    reviewCount: fields.filter(field => field.status === "review").length,
    rejectedCount: fields.filter(field => field.status === "rejected").length };
}

function reviewRows(fields: readonly AuditReportField[]): AuditProcessingField[] {
  const byField = new Map<string, AuditReportField[]>();
  for (const field of fields) {
    const candidates = byField.get(field.fieldId) ?? [];
    candidates.push(field);
    byField.set(field.fieldId, candidates);
  }
  return [...byField.values()].map(candidates => {
    const first = candidates.find(candidate => candidate.reviewable) ?? candidates[0]!;
    return { ...first, status: "review", ...(candidates.length > 1 && { candidates }) };
  });
}

async function readUtilityEvidence(name: string, bytes: Buffer, signal?: AbortSignal) {
  if (!/\.pdf$/iu.test(name)) return;
  return readOfficeRecentUtilityPdf(bytes, createHash("sha256").update(bytes).digest("hex"), signal);
}

function utilityReviewFields(evidence: OfficeRecentUtilityEvidence): AuditProcessingField[] {
  const candidates = evidence.monthly.flatMap(({ year, table, facts }) => facts.flatMap(fact => {
    const source = fact.evidence?.sourceClassification?.sourcePage;
    const month = /^electricityMonth(\d{1,2})$/u.exec(fact.field)?.[1];
    const quote = fact.evidence?.quote;
    if (!source || !month || !quote) return [];
    const { page, start, end } = source;
    return [{
      id: digest(JSON.stringify([fact.field, year, page, start, fact.value])).slice(0, 24),
      fieldId: fact.field, label: `${month}月用电量`, value: fact.value, unit: "kWh", periodYear: year,
      reportedValue: fact.value, reportedUnit: "kWh", confidence: 1, reviewable: true, reasons: [evidence.reviewReason],
      evidence: { chunkId: `bill-${page}-${start}`, section: `${year} 年原表月度账单`, table,
        quote, page, startLine: start, endLine: end },
    }];
  }));
  return reviewRows(candidates);
}

function mergeVerifiedBills(result: AuditReportExtraction, verified: readonly AuditReportField[]): AuditReportExtraction {
  const ids = new Set(verified.map(field => field.fieldId));
  const accepted = result.accepted.filter(field => !ids.has(field.fieldId));
  const review = result.review.filter(field => !ids.has(field.fieldId));
  const modelFields = [...result.accepted, ...result.review];
  const conflict = "模型抽取与账单核验记录存在不同值，请核对基准年或计量边界";
  for (const bill of verified) {
    const sameField = modelFields.filter(field => field.fieldId === bill.fieldId && field.reviewable && field.evidence &&
      (bill.periodYear === undefined || field.periodYear === bill.periodYear));
    const confirmedMatch = sameField.find(field => Number(field.value) === Number(bill.value) && field.reasons.length === 0);
    const alternatives = sameField.filter(field => Number(field.value) !== Number(bill.value));
    if (alternatives.length) {
      for (const candidate of [bill, ...alternatives]) review.push({ ...candidate, reasons: [...candidate.reasons, conflict] });
    } else if (!bill.reasons.length || confirmedMatch) {
      accepted.push(confirmedMatch && bill.reasons.length ? confirmedMatch : bill);
    } else {
      review.push(bill);
    }
  }
  return { accepted, review, notices: result.notices };
}

async function safeDirectory(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new AuditProcessingError("报告存储目录无效。", 500);
}

function runFile(directory: string, id: string, extension: "json" | "source" | "parsed" = "json") {
  if (!uuid.test(id)) throw new AuditProcessingError("报告记录编号无效。");
  return path.join(directory, `${id}.${extension}`);
}

async function privateFileExists(file: string) {
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) throw new AuditProcessingError("处理结果存储无效。", 500);
    return true;
  } catch (error) { if (!isMissing(error)) throw error; return false; }
}

async function readPrivateFile(file: string, limit: number): Promise<Buffer> {
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const info = await lstat(file);
      if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1 || info.size > limit) break;
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const current = await handle.stat();
        if (current.ino !== info.ino || current.nlink === 0) continue; // Concurrent update or deletion.
        if (!current.isFile() || current.nlink !== 1 || current.size > limit) break;
        return await handle.readFile();
      } finally { await handle.close(); }
    }
    throw new AuditProcessingError("报告存储文件无效。", 500);
  } catch (error) {
    if (isMissing(error)) throw new AuditProcessingError("报告记录不存在。", 404, "audit_not_found");
    throw error;
  }
}

export class AuditReportProcessing {
  private readonly active = new Map<string, { id: string; abort: AbortController }>();
  private readonly home: string;
  private readonly parse: typeof parseAuditReport;
  private readonly extract: typeof extractAuditReportFields;

  constructor(dependencies: Dependencies = {}) {
    this.home = dependencies.home ?? getCCAgentPath();
    this.parse = dependencies.parse ?? parseAuditReport;
    this.extract = dependencies.extract ?? extractAuditReportFields;
  }

  private async directory({ workspace, accountId }: Scope): Promise<string> {
    if (!accountId || !path.isAbsolute(workspace)) throw new AuditProcessingError("当前账号或工作文件夹无效。", 403);
    const canonical = await realpath(workspace);
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    const base = path.join(await realpath(this.home), "data-processing");
    const directory = path.join(base, auditProcessingScopeKey(accountId, canonical));
    await safeDirectory(base);
    await safeDirectory(directory);
    return directory;
  }

  private async readRun(directory: string, id: string, deleting = false) {
    const file = runFile(directory, id) + (deleting ? ".deleting" : "");
    const data = JSON.parse((await readPrivateFile(file, MAX_RUN_BYTES)).toString("utf8")) as AuditProcessingRun;
    if (data.id !== id || typeof data.name !== "string" || !Array.isArray(data.fields) || !Array.isArray(data.notices)) {
      throw new AuditProcessingError("报告记录结构无效。", 500);
    }
    // The web and desktop workers may share a workspace. A live worker is not an interrupted run.
    if (!isActive(data) || this.active.get(directory)?.id === id ||
      await lockfile.check(runFile(directory, id, "source"), sourceLease)) return data;
    return { ...data, status: "failed" as const, error: "上一次处理已中断，可使用已保存的原件重新提取。" };
  }

  private async saveRun(directory: string, run: AuditProcessingRun) {
    if (Buffer.byteLength(JSON.stringify(run, null, 2)) + 1 > MAX_RUN_BYTES) throw new AuditProcessingError("报告结果过大，请拆分报告后重试。", 413);
    const file = runFile(directory, run.id);
    for (let attempt = 0; ; attempt++) {
      try { await writeJsonAtomically(file, run); return; }
      catch (error) {
        if (process.platform !== "win32" || attempt >= 4 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        await delay(20 * 2 ** attempt);
      }
    }
  }

  private async runs(scope: Scope) {
    const directory = await this.directory(scope);
    const files = await readdir(directory, { withFileTypes: true });
    const runs: AuditProcessingRun[] = [];
    for (const file of files) {
      const staged = file.name.endsWith(stagedSuffix);
      if (!file.isFile() || (!staged && !file.name.endsWith(".json"))) continue;
      const id = file.name.slice(0, staged ? -stagedSuffix.length : -5);
      if (!uuid.test(id)) continue;
      try {
        if (staged) await this.deleteRun(directory, id, true);
        else runs.push(await this.readRun(directory, id));
      }
      catch (error) {
        // A concurrent deletion may have removed this record since readdir.
        if (!(error instanceof AuditProcessingError && error.code === "audit_not_found")) throw error;
      }
    }
    return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async list(scope: Scope) { return (await this.runs(scope)).map(summarize); }

  async archivedExtractions(scope: Scope) {
    return (await this.runs(scope)).filter(run => run.status === "completed" || run.status === "failed");
  }

  async retrievalCatalog(scope: Scope) {
    return (await this.runs(scope)).filter(run => run.status === "completed").map(run => ({
      id: run.id, name: run.name, date: run.createdAt,
      fields: [...new Set(run.fields.filter(field => field.status !== "rejected").map(field => field.label))],
    }));
  }

  async get(scope: Scope, id: string) { return this.readRun(await this.directory(scope), id); }

  async extractionSamples(scope: Scope, id: string) {
    const run = await this.get(scope, id);
    const samples = run.fields.flatMap(field => field.humanReview ? [{ kind: "audit_extraction_review", reportId: run.id,
      parser: run.parser, fieldId: field.fieldId, ...field.humanReview }] : []);
    const reviewedScores = (status: AuditHumanReview["inputStatus"]) => {
      const rows = samples.filter(sample => sample.inputStatus === status);
      const verified = rows.filter(sample => sample.verified);
      const matched = verified.filter(({ proposed, verified }) => proposed.value === verified?.value
        && proposed.unit === verified.unit && proposed.periodYear === verified.periodYear).length;
      return { examined: rows.length, verified: verified.length, matched, corrected: verified.length - matched,
        rejected: rows.length - verified.length, agreement: verified.length ? matched / verified.length : null,
        firstPassRate: rows.length ? matched / rows.length : null };
    };
    return { schemaVersion: 1, reportId: run.id, revision: run.revision, samples,
      diagnostics: { accepted: reviewedScores("accepted"), review: reviewedScores("review") } };
  }

  private async lockedRun<T>(directory: string, id: string, action: (run: AuditProcessingRun) => Promise<T>) {
    const file = runFile(directory, id);
    if (!await privateFileExists(file)) throw new AuditProcessingError("报告记录不存在。", 404, "audit_not_found");
    await privateFileExists(file + ".transaction");
    return withFileTransaction(file, async () => action(await this.readRun(directory, id)));
  }

  async withCompletedRun<T>(scope: Scope, id: string, revision: number, transfer: (run: AuditProcessingRun) => Promise<T>,
    signal?: AbortSignal): Promise<T> {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new AuditProcessingError("处理结果版本无效。");
    const directory = await this.directory(scope);
    return this.lockedRun(directory, id, async run => {
      if (run.revision !== revision) throw new AuditProcessingError("处理结果已有更新，请刷新后重试。", 409, "audit_review_conflict");
      if (run.status !== "completed") throw new AuditProcessingError("等待报告处理完成后再发送。", 409);
      if (run.billingEvidence === undefined && /\.pdf$/iu.test(run.name)) {
        const bytes = await readPrivateFile(runFile(directory, id, "source"), auditFileBytes(run.name));
        const billingEvidence = await readUtilityEvidence(run.name, bytes, signal);
        if (billingEvidence) return transfer({ ...run, billingEvidence });
      }
      return transfer(run);
    });
  }

  async source(scope: Scope, id: string) {
    const directory = await this.directory(scope);
    const { name } = await this.readRun(directory, id);
    return { name, bytes: await readPrivateFile(runFile(directory, id, "source"), auditFileBytes(name)) };
  }

  async archiveSource(scope: Scope, id: string, revision: number): Promise<AuditArchiveSource> {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new AuditProcessingError("处理结果版本无效。");
    const directory = await this.directory(scope);
    return this.lockedRun(directory, id, async run => {
      if (run.revision !== revision) throw new AuditProcessingError("处理记录已有更新，请刷新后重试。", 409, "audit_review_conflict");
      if (isActive(run)) throw new AuditProcessingError("请等待报告处理结束后再导入。", 409, "audit_processing_busy");
      const bytes = await readPrivateFile(runFile(directory, id, "source"), auditFileBytes(run.name));
      const cached = runFile(directory, id, "parsed");
      const snapshot = await privateFileExists(cached) ? await readPrivateFile(cached, MAX_ARCHIVE_CACHE_BYTES) : undefined;
      return { name: run.name, bytes, reportedUtilityReferences: run.billingEvidence?.references, content: async signal => {
        signal.throwIfAborted();
        if (snapshot) {
          try { return JSON.parse(snapshot.toString("utf8")) as AuditArchiveContent; }
          catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        }
        try {
          const parsed = await this.parse({ filename: run.name, bytes, signal, includeArchive: true });
          return parsed.archive ?? { sections: [], warnings: parsed.warnings };
        } catch {
          signal.throwIfAborted();
          throw new AuditProcessingError("未能读取可检索的报告正文，请核对原件后重试。", 422, "audit_archive_unreadable");
        }
      } };
    });
  }

  async remove(scope: Scope, id: string) {
    await this.deleteRun(await this.directory(scope), id, false);
    return { deleted: true as const, id };
  }

  private async deleteRun(directory: string, id: string, recovery: boolean) {
    const file = runFile(directory, id), source = runFile(directory, id, "source"), staged = file + ".deleting";
    const parsed = runFile(directory, id, "parsed");
    if (!await privateFileExists(file) && !await privateFileExists(staged)) {
      throw new AuditProcessingError("报告记录不存在。", 404, "audit_not_found");
    }
    await privateFileExists(file + ".transaction");
    return withFileTransaction(file, async () => {
      const resuming = await privateFileExists(staged);
      // Only resume a staged deletion. A concurrent attempt may have rolled back or finished.
      if (recovery && !resuming) return;
      if (resuming && await privateFileExists(file)) throw new AuditProcessingError("报告记录与删除暂存文件冲突。", 409);
      const run = await this.readRun(directory, id, resuming);
      if (isActive(run)) throw new AuditProcessingError("报告正在处理，请等待处理结束后再删除。", 409, "audit_processing_busy");
      const hasSource = await privateFileExists(source);
      const hasParsed = await privateFileExists(parsed);
      // Hide the result before removing its source. A retry can finish after interruption at either unlink.
      try {
        if (!resuming) await rename(file, staged);
        if (hasSource) {
          try { await unlink(source); }
          catch (error) {
            if (!isMissing(error)) {
              await rename(staged, file);
              throw error;
            }
          }
        }
        if (hasParsed) await unlink(parsed).catch(error => { if (!isMissing(error)) throw error; });
        await unlink(staged);
      } catch {
        throw new AuditProcessingError("删除报告失败，请稍后重试。", 500, "audit_delete_failed");
      }
    });
  }

  async review(scope: Scope, id: string, input: Record<string, unknown>, authorize?: () => Promise<void>) {
    const { revision, fieldId, decision, candidateId, verifyAccepted } = input;
    if (typeof fieldId !== "string" || !fieldId || fieldId.length > 160 || !Number.isSafeInteger(revision)
      || (decision !== "approve" && decision !== "reject") || (candidateId !== undefined && typeof candidateId !== "string")
      || (verifyAccepted !== undefined && verifyAccepted !== true)) {
      throw new AuditProcessingError("复核参数无效。");
    }
    const directory = await this.directory(scope);
    return this.lockedRun(directory, id, async run => {
      if (run.revision !== revision) throw new AuditProcessingError("复核列表已有更新，请刷新后重试。", 409, "audit_review_conflict");
      if (run.status !== "completed") throw new AuditProcessingError("等待报告处理完成后再复核。", 409);
      const inputStatus = verifyAccepted ? "accepted" : "review";
      const field = run.fields.find(row => row.fieldId === fieldId && row.status === inputStatus && !row.humanReview && !row.reviewedAt);
      if (!field) throw new AuditProcessingError("该字段已处理或不在复核队列。", 409);
      const candidates = field.candidates ?? [field];
      const selected = typeof candidateId === "string" ? candidates.find(candidate => candidate.id === candidateId) : candidates.length === 1 ? candidates[0] : undefined;
      if (decision === "approve" && (!selected?.reviewable || !selected.evidence)) {
        throw new AuditProcessingError("请选择有原文证据、且通过类型、单位与范围校验的候选值。");
      }
      if (decision === "approve" && selected) {
        const accepted = run.fields.filter(row => row.status === "accepted" && row !== field);
        const violation = checkAuditFieldConsistency([...accepted, selected]).find(item => item.fieldIds.includes(fieldId));
        if (violation) throw new AuditProcessingError(violation.reason, 409, "audit_review_inconsistent");
      }
      const reviewedAt = new Date().toISOString();
      const humanReview: AuditHumanReview = { reviewerId: scope.accountId, reviewedAt, inputRevision: run.revision, inputStatus, outcome: decision,
        proposed: sampleValue(field), alternatives: candidates.map(sampleValue),
        ...(decision === "approve" && selected && { verified: sampleValue(selected) }) };
      const reviewed: AuditProcessingField = decision === "approve" && selected
        ? { ...field, ...selected, status: "accepted", reviewedAt, humanReview }
        : { ...field, status: "rejected", reviewedAt, humanReview };
      await authorize?.();
      run.fields = run.fields.map(row => row === field ? reviewed : row);
      run.revision++;
      run.updatedAt = reviewedAt;
      await this.saveRun(directory, run);
      return run;
    });
  }

  async start(scope: Scope, input: Record<string, unknown>, model: Model, authorize: () => Promise<void>) {
    const { name, bytes } = inputReport(input);
    return this.queue(await this.directory(scope), name, bytes, model, authorize);
  }

  async retry(scope: Scope, id: string, model: Model, authorize: () => Promise<void>) {
    const directory = await this.directory(scope);
    return this.lockedRun(directory, id, async previous => {
      if (isActive(previous)) throw new AuditProcessingError("这份报告仍在处理。", 409, "audit_processing_busy");
      const bytes = await readPrivateFile(runFile(directory, id, "source"), auditFileBytes(previous.name));
      return this.queue(directory, previous.name, bytes, model, authorize);
    });
  }

  private async queue(directory: string, name: string, bytes: Buffer, model: Model, authorize: () => Promise<void>) {
    if (this.active.has(directory)) throw new AuditProcessingError("当前工作文件夹已有报告正在处理。", 409, "audit_processing_busy");
    const id = randomUUID(), now = new Date().toISOString();
    const run: AuditProcessingRun = { id, name, sourceFingerprint: createHash("sha256").update(bytes).digest("hex"),
      status: "queued", createdAt: now, updatedAt: now, revision: 1, notices: [], fields: [] };
    const abort = new AbortController();
    this.active.set(directory, { id, abort });
    const source = runFile(directory, id, "source");
    let release: (() => Promise<void>) | undefined;
    let created = false;
    try {
      await writeFile(source, bytes, { mode: 0o600, flag: "wx" });
      created = true;
      release = await lockfile.lock(source, { ...sourceLease, update: 10_000, onCompromised: () => abort.abort() });
      await this.saveRun(directory, run);
    } catch (error) {
      this.active.delete(directory);
      await release?.().catch(() => {});
      if (created) await unlink(source).catch(() => {});
      throw error;
    }
    void this.process(directory, run, bytes, model, authorize, abort.signal).finally(release).catch(error => {
      console.warn("Unable to persist audit report processing state", (error as NodeJS.ErrnoException).code ?? "storage_error");
    });
    return run;
  }

  private async process(directory: string, initial: AuditProcessingRun, bytes: Buffer, model: Model, authorize: () => Promise<void>, stop: AbortSignal) {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(RUN_TIMEOUT_MS)]);
    let run = initial;
    const update = async (fields: Partial<AuditProcessingRun>, archive?: AuditArchiveContent) => {
      const next = { ...run, ...fields, revision: run.revision + 1, updatedAt: new Date().toISOString() };
      // A suspended worker must not recreate a record deleted while its lease was stale.
      await this.lockedRun(directory, run.id, async () => {
        if (archive?.sections.length && Buffer.byteLength(JSON.stringify(archive, null, 2)) < MAX_ARCHIVE_CACHE_BYTES) {
          await writeJsonAtomically(runFile(directory, run.id, "parsed"), archive).catch(() => {
            console.warn("Unable to cache parsed audit report for archive");
          });
        }
        await this.saveRun(directory, next);
      });
      run = next;
    };
    try {
      await update({ status: "parsing", billingEvidence: undefined });
      const parsed = await this.parse({ filename: run.name, bytes, signal, includeArchive: true });
      signal.throwIfAborted();
      const billingEvidence = parsed.billingEvidence;
      const verified = parsed.verifiedBillFields ?? [];
      const diagnostics = { parser: parsed.parser, sectionCount: parsed.sections.length, notices: parsed.warnings };
      if (billingEvidence) {
        await authorize();
        await update({ ...diagnostics, status: "completed", fields: utilityReviewFields(billingEvidence), billingEvidence,
          notices: [...diagnostics.notices, billingEvidence.reviewReason] }, parsed.archive);
        return;
      }
      if (!parsed.sections.length && !verified.length) {
        await update({ ...diagnostics, status: "failed", error: "没有定位到可用于抽取的审计报告正文。请核对解析提示后重试。" }, parsed.archive);
        return;
      }
      await update({ ...diagnostics, status: "extracting" }, parsed.archive);
      let result: AuditReportExtraction = { accepted: [], review: [], notices: [] };
      if (parsed.sections.length) {
        try {
          const ask = model(signal);
          result = await this.extract(parsed.sections, async (system, payload, tokens) => {
            signal.throwIfAborted();
            await authorize();
            return ask(system, payload, tokens);
          }, signal, progress => update({ progress }));
        } catch (error) {
          if (!verified.length) throw error;
          result.notices.push("模型抽取未完成。已保留可独立核验的月度账单，其他字段可重新提取。");
        }
      }
      signal.throwIfAborted();
      await authorize();
      if (verified.length) {
        result = mergeVerifiedBills(result, verified);
        if (result.review.some(field => field.fieldId === "baselineYear")) {
          result.notices.push("月度账单已核验。目标调研报告尚未填写基准年时，请先在待复核中确认基准年，再发送月度数据。");
        }
      }
      const fields: AuditProcessingField[] = [
        ...result.accepted.map(field => ({ ...field, status: "accepted" as const })),
        ...reviewRows(result.review),
      ];
      await update({ status: "completed", fields, billingEvidence: null, notices: [...run.notices, ...result.notices] });
    } catch (error) {
      const message = stop.aborted ? "处理已中断，可使用已保存的原件重新提取。" : signal.aborted ? "数据处理已超时，可使用已保存的原件重新提取。"
        : error instanceof AuditProcessingError ? error.message
          : run.status === "parsing" ? "未能取得报告正文。请检查 PDF 是否加密，配置本地 MinerU，或上传结构化 Markdown。"
            : "字段抽取未完成，请检查主模型服务后重试。";
      await update({ status: "failed", error: message });
    } finally { this.active.delete(directory); }
  }

  dispose() { for (const item of this.active.values()) item.abort.abort(); }
}
