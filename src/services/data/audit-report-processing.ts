import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { EnergyAsk } from "../../energy/agent.js";
import { withFileTransaction, writeJsonAtomically } from "../../utils/fileTransaction.js";
import { getCCAgentPath } from "../../utils/paths.js";
import { parseAuditReport } from "./audit-report-source.js";
import { checkAuditFieldConsistency, extractAuditReportFields, type AuditReportField } from "./audit-report-fields.js";

export const MAX_AUDIT_REPORT_BYTES = 24 * 1024 * 1024;
const MAX_RUN_BYTES = 12 * 1024 * 1024;
const RUN_TIMEOUT_MS = 15 * 60_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export class AuditProcessingError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "audit_processing_error") { super(message); }
}

type FieldStatus = "accepted" | "review" | "rejected";
export type AuditProcessingField = AuditReportField & { status: FieldStatus; candidates?: AuditReportField[]; reviewedAt?: string };
export type AuditProcessingRun = {
  id: string;
  name: string;
  status: "queued" | "parsing" | "extracting" | "completed" | "failed";
  createdAt: string;
  updatedAt: string;
  revision: number;
  parser?: "mineru" | "pdf-text" | "markdown";
  sectionCount?: number;
  notices: string[];
  error?: string;
  fields: AuditProcessingField[];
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
  if (typeof data !== "string" || !data || data.length % 4 !== 0 || /[^A-Za-z0-9+/=]|=(?!={0,1}$)/u.test(data)) {
    throw new AuditProcessingError("上传的报告数据无效。");
  }
  if (data.length > Math.ceil(MAX_AUDIT_REPORT_BYTES / 3) * 4) throw new AuditProcessingError("报告文件不能超过 24 MB。", 413);
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > MAX_AUDIT_REPORT_BYTES) throw new AuditProcessingError("报告文件不能超过 24 MB。", 413);
  if (!bytes.length || /\.pdf$/iu.test(name) && !bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
    throw new AuditProcessingError("上传文件不是有效的 PDF 或内容为空。");
  }
  return { name, bytes };
}

function isActive(run: AuditProcessingRun) { return ["queued", "parsing", "extracting"].includes(run.status); }

function summarize(run: AuditProcessingRun) {
  const { fields, ...metadata } = run;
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

async function safeDirectory(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new AuditProcessingError("报告存储目录无效。", 500);
}

function runFile(directory: string, id: string, extension: "json" | "source" = "json") {
  if (!uuid.test(id)) throw new AuditProcessingError("报告记录编号无效。");
  return path.join(directory, `${id}.${extension}`);
}

async function checkTransactionFile(file: string) {
  try {
    const info = await lstat(`${file}.transaction`);
    if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) throw new AuditProcessingError("处理结果存储无效。", 500);
  } catch (error) { if (!isMissing(error)) throw error; }
}

async function readPrivateFile(file: string, limit: number): Promise<Buffer> {
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const info = await lstat(file);
      if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1 || info.size > limit) break;
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const current = await handle.stat();
        if (current.ino !== info.ino) continue; // An atomic update may land between lstat and open.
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
    const directory = path.join(base, digest(JSON.stringify([accountId, process.platform === "win32" ? canonical.toLowerCase() : canonical])));
    await safeDirectory(base);
    await safeDirectory(directory);
    return directory;
  }

  private async readRun(directory: string, id: string) {
    const data = JSON.parse((await readPrivateFile(runFile(directory, id), MAX_RUN_BYTES)).toString("utf8")) as AuditProcessingRun;
    if (data.id !== id || typeof data.name !== "string" || !Array.isArray(data.fields) || !Array.isArray(data.notices)) {
      throw new AuditProcessingError("报告记录结构无效。", 500);
    }
    const finished = !isActive(data) || this.active.get(directory)?.id === id;
    return finished ? data : { ...data, status: "failed" as const, error: "上一次处理已中断，请重新上传报告。" };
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

  async list(scope: Scope) {
    const directory = await this.directory(scope);
    const files = (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && entry.name.endsWith(".json") && uuid.test(entry.name.slice(0, -5)));
    const runs: ReturnType<typeof summarize>[] = [];
    for (const file of files) runs.push(summarize(await this.readRun(directory, file.name.slice(0, -5))));
    return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async get(scope: Scope, id: string) { return this.readRun(await this.directory(scope), id); }

  async withCompletedRun<T>(scope: Scope, id: string, revision: number, transfer: (run: AuditProcessingRun) => Promise<T>): Promise<T> {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new AuditProcessingError("处理结果版本无效。");
    const directory = await this.directory(scope);
    const file = runFile(directory, id);
    await this.readRun(directory, id);
    await checkTransactionFile(file);
    return withFileTransaction(file, async () => {
      const run = await this.readRun(directory, id);
      if (run.revision !== revision) throw new AuditProcessingError("处理结果已有更新，请刷新后重试。", 409, "audit_review_conflict");
      if (run.status !== "completed") throw new AuditProcessingError("等待报告处理完成后再发送。", 409);
      return transfer(run);
    });
  }

  async source(scope: Scope, id: string) {
    const directory = await this.directory(scope);
    const { name } = await this.readRun(directory, id);
    return { name, bytes: await readPrivateFile(runFile(directory, id, "source"), MAX_AUDIT_REPORT_BYTES) };
  }

  async review(scope: Scope, id: string, input: Record<string, unknown>) {
    const { revision, fieldId, decision, candidateId } = input;
    if (typeof fieldId !== "string" || !fieldId || fieldId.length > 160 || !Number.isSafeInteger(revision)
      || (decision !== "approve" && decision !== "reject") || (candidateId !== undefined && typeof candidateId !== "string")) {
      throw new AuditProcessingError("复核参数无效。");
    }
    const directory = await this.directory(scope);
    const file = runFile(directory, id);
    await this.readRun(directory, id);
    await checkTransactionFile(file);
    return withFileTransaction(file, async () => {
      const run = await this.readRun(directory, id);
      if (run.revision !== revision) throw new AuditProcessingError("复核列表已有更新，请刷新后重试。", 409, "audit_review_conflict");
      if (run.status !== "completed") throw new AuditProcessingError("等待报告处理完成后再复核。", 409);
      const field = run.fields.find(row => row.fieldId === fieldId && row.status === "review");
      if (!field) throw new AuditProcessingError("该字段已处理或不在复核队列。", 409);
      const candidates = field.candidates ?? [field];
      const selected = typeof candidateId === "string" ? candidates.find(candidate => candidate.id === candidateId) : candidates.length === 1 ? candidates[0] : undefined;
      if (decision === "approve" && (!selected?.reviewable || !selected.evidence)) {
        throw new AuditProcessingError("请选择有原文证据、且通过类型、单位与范围校验的候选值。");
      }
      if (decision === "approve" && selected) {
        const accepted = run.fields.filter(row => row.status === "accepted");
        const violation = checkAuditFieldConsistency([...accepted, selected]).find(item => item.fieldIds.includes(fieldId));
        if (violation) throw new AuditProcessingError(violation.reason, 409, "audit_review_inconsistent");
      }
      const reviewedAt = new Date().toISOString();
      const reviewed: AuditProcessingField = decision === "approve" && selected
        ? { ...field, ...selected, status: "accepted", reviewedAt }
        : { ...field, status: "rejected", reviewedAt };
      run.fields = run.fields.map(row => row === field ? reviewed : row);
      run.revision++;
      run.updatedAt = reviewedAt;
      await this.saveRun(directory, run);
      return run;
    });
  }

  async start(scope: Scope, input: Record<string, unknown>, model: Model, authorize: () => Promise<void>) {
    const { name, bytes } = inputReport(input);
    const directory = await this.directory(scope);
    if (this.active.has(directory)) throw new AuditProcessingError("当前工作文件夹已有报告正在处理。", 409, "audit_processing_busy");
    const id = randomUUID(), now = new Date().toISOString();
    const run: AuditProcessingRun = { id, name, status: "queued", createdAt: now, updatedAt: now, revision: 1, notices: [], fields: [] };
    const abort = new AbortController();
    this.active.set(directory, { id, abort });
    try {
      await writeFile(runFile(directory, id, "source"), bytes, { mode: 0o600, flag: "wx" });
      await this.saveRun(directory, run);
    } catch (error) {
      this.active.delete(directory);
      await unlink(runFile(directory, id, "source")).catch(() => {});
      throw error;
    }
    void this.process(directory, run, bytes, model, authorize, abort.signal).catch(error => {
      console.warn("Unable to persist audit report processing state", (error as NodeJS.ErrnoException).code ?? "storage_error");
    });
    return run;
  }

  private async process(directory: string, initial: AuditProcessingRun, bytes: Buffer, model: Model, authorize: () => Promise<void>, stop: AbortSignal) {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(RUN_TIMEOUT_MS)]);
    let run = initial;
    const update = async (fields: Partial<AuditProcessingRun>) => {
      const next = { ...run, ...fields, revision: run.revision + 1, updatedAt: new Date().toISOString() };
      await this.saveRun(directory, next);
      run = next;
    };
    try {
      await update({ status: "parsing" });
      const parsed = await this.parse({ filename: run.name, bytes, signal });
      signal.throwIfAborted();
      const diagnostics = { parser: parsed.parser, sectionCount: parsed.sections.length, notices: parsed.warnings };
      if (!parsed.sections.length) {
        await update({ ...diagnostics, status: "failed", error: "没有定位到可用于抽取的审计报告正文。请核对解析提示后重试。" });
        return;
      }
      await update({ ...diagnostics, status: "extracting" });
      const ask = model(signal);
      const result = await this.extract(parsed.sections, async (system, payload, tokens) => {
        signal.throwIfAborted();
        await authorize();
        return ask(system, payload, tokens);
      }, signal);
      signal.throwIfAborted();
      await authorize();
      const fields: AuditProcessingField[] = [
        ...result.accepted.map(field => ({ ...field, status: "accepted" as const })),
        ...reviewRows(result.review),
      ];
      await update({ status: "completed", fields, notices: [...run.notices, ...result.notices] });
    } catch (error) {
      const message = stop.aborted ? "处理已中断，请重新上传报告。" : signal.aborted ? "数据处理已超时，请拆分报告后重试。"
        : error instanceof AuditProcessingError ? error.message
          : run.status === "parsing" ? "未能取得报告正文。请检查 PDF 是否加密，配置本地 MinerU，或上传结构化 Markdown。"
            : "字段抽取未完成，请检查主模型服务后重试。";
      await update({ status: "failed", error: message });
    } finally { this.active.delete(directory); }
  }

  dispose() { for (const item of this.active.values()) item.abort.abort(); }
}
