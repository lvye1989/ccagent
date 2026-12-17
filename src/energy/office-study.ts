import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AUDIT_PDF_BASE64, AUDIT_PDF_MB } from "../../web/audit-upload.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { contractInput, contractRequest } from "./office-contract-study.js";
import type { OfficeHeatSourceComparison } from "./office-heat-source-comparison.js";
import { EnergyError } from "./energy-error.js";
import { diagnoseStudy, type StudyDiagnosis } from "./office-study-diagnostics.js";
import { evaluateStudy, type StudyEvaluation } from "./office-study-evaluation.js";
import { auditDiagnoses, auditFees, readAuditStudy, type AuditRecord } from "./office-audit-study.js";
import { readStudyWorkbook } from "./office-study-workbook.js";
import { studyInputSchema } from "./office-study-input.js";
import type { OfficePortfolioContext } from "./office-portfolio-review.js";

const source = { name: z.string().min(1).max(220), data: z.string().min(4).max(8 * 1024 * 1024) };
const sourceSchema = z.object(source);
const quantity = z.number().nonnegative().max(1e12);
const body = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("audit"), name: z.string().min(5).max(220).regex(/^[^/\\\u0000-\u001f]+\.pdf$/iu),
    data: z.string().min(8).max(AUDIT_PDF_BASE64) }),
  z.strictObject({ operation: z.literal("reassess"), fingerprint: z.string().length(64), budget: quantity, minElectricitySavingKwh: quantity }),
  z.strictObject({ operation: z.literal("inspect"), ...source }),
  z.strictObject({ operation: z.literal("compare"), ...source, digest: z.string().length(64), budget: quantity, minElectricitySavingKwh: quantity }),
]);
const workspaceBody = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("inspect"), workspaceWorkbook: z.literal(true) }),
  z.strictObject({ operation: z.literal("compare"), workspaceWorkbook: z.literal(true), digest: z.string().length(64),
    budget: quantity, minElectricitySavingKwh: quantity }),
]);
const draftFields = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,40}$/u),z.string().max(4096));
const contractDraft = z.strictObject({
  fingerprint:z.string().regex(/^[a-f0-9]{64}$/u),revision:z.number().int().nonnegative(),
  mode:z.enum(["owner","shared","entrusted","guaranteed"]),fields:draftFields,
  quotes:z.array(z.strictObject({id:z.string().max(140),fields:draftFields})).max(120),
  specials:z.array(z.strictObject({kind:z.enum(["hot-water","envelope","heat-recovery","solar-storage"]),fields:draftFields})).max(4),
  heat:z.strictObject({revision:z.number().int().positive(),fields:draftFields}).optional(),
});
const limit = 24 * 1024 * 1024;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export type StudyRun = StudyEvaluation & { contractCase?: z.infer<typeof contractRequest>; audit?: AuditRecord; fees?: ReturnType<typeof auditFees>; fingerprint: string; reassessedFrom?: string; digest: string; createdAt: string; elapsedMs: number; diagnoses: StudyDiagnosis[];
  timings: { parse: number; diagnosis: number; evaluation: number }; stages: string[]; status: "draft" | "pending" };

function inspect(file: z.infer<typeof sourceSchema>) {
  try {
    const bytes = Buffer.from(file.data, "base64");
    if (bytes.toString("base64") !== file.data) throw new Error("上传文件编码错误。");
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (/\.xlsx$/i.test(file.name)) return { digest, input: readStudyWorkbook(bytes) };
    if (!/\.json$/i.test(file.name)) throw new Error("请选择测算工作簿或项目情景 JSON。");
    const input = studyInputSchema.parse(JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/u, "")));
    return { digest, input };
  } catch (error) {
    const reason = error instanceof z.ZodError ? error.issues.slice(0, 4).map(i => i.path.join(".") + " " + i.message).join("，")
      : error instanceof SyntaxError ? "JSON 格式无效" : error instanceof Error ? error.message.slice(0, 280) : "请核对资料格式";
    throw new EnergyError("无法读取项目资料。" + reason, 422, "ENERGY_STUDY_INPUT");
  }
}

async function guard(ctx: Pick<OfficePortfolioContext, "signal" | "assertCurrent">) {
  ctx.signal?.throwIfAborted();
  await ctx.assertCurrent?.();
  ctx.signal?.throwIfAborted();
}

export function verifyStudy(run: StudyRun) {
  const { fingerprint, ...record } = run;
  if (hash(record) !== fingerprint) throw new EnergyError("比选结果已变更，请重新计算。", 409, "ENERGY_STUDY_INTEGRITY");
}

// Replaying an identical calculation must preserve its published fingerprint and timestamps.
function resultKey({ fingerprint, reassessedFrom, createdAt, elapsedMs, timings, ...result }: StudyRun) {
  return hash(result);
}

const staleStudy = () => new EnergyError("比选方案已更新，请刷新后重试。", 409, "ENERGY_STUDY_STALE");

// The calculation record is scoped to one task. It grants no baseline, approval or settlement authority.
export class OfficeStudy {
  private readonly file: string;
  constructor(folder: string, private readonly workspace?: string, private readonly auditPages?: Parameters<typeof readAuditStudy>[2]) {
    this.file = path.join(folder, "scenario", "latest.json");
  }

  async read(fingerprint?: string) {
    return this.readFile(this.file, fingerprint);
  }

  private async readFile(file: string, fingerprint?: string) {
    const info = await lstat(file).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    if (!info) return null;
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw new EnergyError("比选结果文件异常。", 409);
    const run = JSON.parse(await readFile(file, "utf8")) as StudyRun;
    verifyStudy(run);
    if (fingerprint && fingerprint !== run.fingerprint) throw new EnergyError("比选条件已变化，请刷新后下载。", 409, "ENERGY_STUDY_STALE");
    return run;
  }

  private get draftFile() { return path.join(path.dirname(this.file),"contract-draft.json"); }

  async readDraft(fingerprint:string) {
    try {
      const info = await lstat(this.draftFile);
      if (!info.isFile() || info.nlink!==1 || info.size>262144) throw new EnergyError("复算暂存文件异常。",409);
      const data = contractDraft.parse(JSON.parse(await readFile(this.draftFile,"utf8")));
      return data.fingerprint===fingerprint ? data : undefined;
    } catch(error) {
      if ((error as NodeJS.ErrnoException).code==="ENOENT") return;
      throw new EnergyError("无法读取复算暂存，已保留原文件。",409);
    }
  }

  async saveDraft(value:unknown,ctx:Required<Pick<OfficePortfolioContext,"signal"|"assertCurrent">>) {
    const parsed=contractDraft.safeParse(value);
    if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data,null,2))>250000) throw new EnergyError("请核对暂存参数与逐时曲线长度。",422);
    const draft=parsed.data;
    return withFileTransaction(this.file,async()=>{
      await guard(ctx);
      if (!(await this.read(draft.fingerprint))?.audit) throw staleStudy();
      const previous=await this.readDraft(draft.fingerprint);
      if (draft.revision!==(previous?.revision ?? 0)) throw new EnergyError("另一页面已修改合同参数，请刷新后核对。",409);
      const revision=draft.revision+1;
      await guard(ctx);
      await writeJsonAtomically(this.draftFile,{...draft,revision});
      return {revision};
    });
  }

  private get contractFile() { return path.join(path.dirname(this.file), "contract.json"); }

  async contract(value: unknown, heat: OfficeHeatSourceComparison, ctx: Required<Pick<OfficePortfolioContext,"signal" | "assertCurrent">>) {
    const parsed = contractRequest.safeParse(value);
    if (!parsed.success) throw new EnergyError("合同参数待核 " + parsed.error.issues.map(i => i.path.join(".")).slice(0,5).join("、"), 422);
    const args = parsed.data;
    const prior = await this.read(args.fingerprint);
    if (!prior?.audit) throw staleStudy();
    const before = await this.readFile(this.contractFile);
    const start = performance.now();
    const input = contractInput(prior, args, args.heat ? await heat.read(ctx) : undefined);
    const diagnoses = diagnoseStudy(input);
    const elapsed = () => Math.round(performance.now() - start);
    const diagnosis = elapsed();
    const evaluation = await evaluateStudy(input, ctx.signal);
    const record = { ...evaluation, diagnoses, digest: prior.digest, contractCase: args,
      createdAt: new Date().toISOString(), elapsedMs: elapsed(), timings: { parse:0, diagnosis, evaluation:elapsed()-diagnosis },
      status: evaluation.candidates.length ? "draft" as const : "pending" as const,
      stages: ["核对审计版本","复核合同与报价","逐年财务复算","目标排序"] };
    const run = { ...record, fingerprint: hash(record) };
    if (Buffer.byteLength(JSON.stringify(run,null,2)) >= limit) throw new EnergyError("合同组合过多，请收紧预算。",413);
    return withFileTransaction(this.file, async () => {
      await guard(ctx);
      await this.read(args.fingerprint);
      if (args.heat && (await heat.read(ctx)).revision !== args.heat.revision) throw staleStudy();
      const current = await this.readFile(this.contractFile);
      if (current && resultKey(current) === resultKey(run)) return current;
      if (current?.fingerprint !== before?.fingerprint) throw staleStudy();
      await guard(ctx);
      await writeJsonAtomically(this.contractFile, run);
      return run;
    });
  }

  async readContract(heat: OfficeHeatSourceComparison, ctx: Required<Pick<OfficePortfolioContext,"signal" | "assertCurrent">>, fingerprint?: string) {
    const run = await this.readFile(this.contractFile, fingerprint);
    if (!run?.contractCase) throw new EnergyError("请先复算合同情景。",409);
    const args = run.contractCase;
    if (!(await this.read(args.fingerprint)) || args.heat && (await heat.read(ctx)).revision !== args.heat.revision) throw staleStudy();
    return run;
  }

  // Resolve a single project-local workbook. Never accept arbitrary paths from a browser.
  private async workspaceSource(request: z.infer<typeof workspaceBody>, ctx: OfficePortfolioContext) {
    if (!this.workspace) throw new EnergyError("请先打开项目工作区。", 409);
    await guard(ctx);
    const directory = path.join(await realpath(this.workspace), "合同能源资料");
    const filename = path.join(directory, "测算.xlsx");
    const info = await lstat(filename).catch(() => null);
    if (!info?.isFile() || info.nlink !== 1 || info.size > 6 * 1024 * 1024 || (await lstat(directory)).isSymbolicLink()
      || path.relative(filename, await realpath(filename)) !== "") {
      throw new EnergyError("请在当前工作区的「合同能源资料」文件夹放入测算.xlsx，或直接选择文件。", 422, "ENERGY_STUDY_WORKSPACE");
    }
    const { workspaceWorkbook: _, ...rest } = request;
    const bytes = await readFile(filename, { signal: ctx.signal });
    return { ...rest, name: "测算.xlsx", data: bytes.toString("base64") };
  }

  private async loadSource(file: z.infer<typeof body>, ctx: OfficePortfolioContext, prior: StudyRun | null) {
    if (file.operation === "audit") return readAuditStudy(file, ctx.signal, this.auditPages);
    if (file.operation === "reassess") {
      // Only the exact retry of the last reassessment may refer to a superseded version.
      if (prior && prior.fingerprint !== file.fingerprint && !(prior.reassessedFrom === file.fingerprint &&
        prior.input.portfolio.constraints.budget === file.budget &&
        prior.input.portfolio.constraints.minElectricitySavingKwh === file.minElectricitySavingKwh)) throw staleStudy();
      if (!prior?.audit) throw new EnergyError("请重新上传审计报告。", 409);
      const { digest, input, audit } = prior;
      return { digest, input, audit };
    }
    return { ...inspect(file), audit: undefined };
  }

  async execute(value: unknown, ctx: OfficePortfolioContext) {
    const local = workspaceBody.safeParse(value);
    const request = local.success ? local : body.safeParse(value);
    if (!request.success) {
      if (request.error.issues.some(issue => issue.code === "too_big" && issue.path[0] === "data")) {
        throw new EnergyError("审计 PDF 不超过 " + AUDIT_PDF_MB + " MB，工作簿或 JSON 不超过 6 MB。", 413, "ENERGY_STUDY_TOO_LARGE");
      }
      throw new EnergyError("请确认上传文件大小、预算和最低节电量。", 422);
    }
    await guard(ctx);
    const start = performance.now();
    // Snapshot before workbook I/O, PDF parsing or enumeration. Never hold the write lock during those operations.
    const prior = request.data.operation === "inspect" ? null : await this.read();
    const file = "workspaceWorkbook" in request.data ? await this.workspaceSource(request.data, ctx) : request.data;
    const { input, digest, audit } = await this.loadSource(file, ctx, prior);
    if (file.operation === "inspect") return { input, digest };
    if (file.operation === "compare" && digest !== file.digest) throw new EnergyError("上传资料已变化，请重新核对。", 409);
    if (file.operation !== "audit") {
      const { budget, minElectricitySavingKwh } = file;
      const constraints = input.portfolio.constraints;
      if (constraints.budget !== budget || (constraints.minElectricitySavingKwh ?? 0) !== minElectricitySavingKwh) {
        input.notes = input.notes.filter(note => !note.startsWith("本次试算以页面输入为准"));
        input.notes.push("本次试算以页面输入为准，总投资上限 " + budget + " 元，年最低节电量 " + minElectricitySavingKwh + " kWh，覆盖原资料的同名假设。");
      }
      input.portfolio.constraints = { ...constraints, budget, minElectricitySavingKwh };
    }
    await guard(ctx);
    const parsedAt = performance.now();
    const diagnoses = audit ? auditDiagnoses(input, audit.evidence) : diagnoseStudy(input);
    const diagnosedAt = performance.now();
    const evaluation = await evaluateStudy(input, ctx.signal);
    const status = evaluation.candidates.length ? "draft" as const : "pending" as const;
    const timings = { parse: Math.round(parsedAt - start), diagnosis: Math.round(diagnosedAt - parsedAt),
      evaluation: Math.round(performance.now() - diagnosedAt) };
    const record = { ...evaluation, ...(audit && { audit, fees: auditFees(audit, input, evaluation.candidates) }), timings, createdAt: new Date().toISOString(), elapsedMs: Math.round(performance.now() - start), diagnoses, digest, status,
      ...(file.operation === "reassess" && { reassessedFrom: file.fingerprint }),
      stages: [audit ? "审计提取" : "核对资料", "诊断用能", "测算档位", "约束比选", "逐年财务复核", status === "draft" ? "草案待审" : "待核对约束"] };
    const run: StudyRun = { ...record, fingerprint: hash(record) };
    if (Buffer.byteLength(JSON.stringify(run, null, 2)) + 1 > limit) throw new EnergyError("候选过多，请收紧约束后重算。", 413);
    return withFileTransaction(this.file, async () => {
      await guard(ctx);
      const existing = await this.read();
      if (existing && resultKey(existing) === resultKey(run)) return { run: existing };
      const expected = file.operation === "reassess" ? file.fingerprint : prior?.fingerprint;
      if (existing?.fingerprint !== expected) throw staleStudy();
      await guard(ctx);
      await writeJsonAtomically(this.file, run);
      return { run };
    });
  }
}
