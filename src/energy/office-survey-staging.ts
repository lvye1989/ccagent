import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { EnergyFact } from "./agent.js";
import { reportedUtilityReferenceSchema, type OfficeRecentUtilityEvidence, type ReportedUtilityReference } from "./office-survey-audit-utility-references.js";
import { factEvidenceSchema } from "./survey-evidence-metadata.js";

const batchPattern = /^survey-[A-Za-z0-9]{6}$/u;
const sourcePattern = /^[a-f0-9]{64}$/u;
const fact = z.object({ field: z.string(), value: z.string(), reference: z.string().optional(), evidence: factEvidenceSchema.optional() });
const chunkSchema = z.object({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/u), facts: z.array(fact), notes: z.array(z.string()) });
const printedSubtotal = z.object({ value: z.string(), page: z.number().int().positive(), headerStart: z.number().int().positive(),
  headerEnd: z.number().int().positive(), subtotalLine: z.number().int().positive() });
const billingEvidence = z.object({
  identity: fact,
  siteFacts: z.array(fact),
  monthly: z.array(z.object({ year: z.number().int().min(1900).max(2099), table: z.string(), facts: z.array(fact),
    conflicts: z.array(z.enum(["electricity", "water"])),
    printedSubtotals: z.object({ electricity: printedSubtotal.optional(), water: printedSubtotal.optional() }).optional() })),
  reviewReason: z.string(),
});
const structuredSchema = z.object({
  sourceId: z.string(),
  facts: z.array(fact),
  notes: z.array(z.string()).default([]),
  chunks: z.array(chunkSchema).optional(),
  billingProjectionVersion: z.number().int().positive().optional(),
  billingEvidence: billingEvidence.optional(),
  reportedUtilityReferences: z.array(reportedUtilityReferenceSchema).optional(),
});

export type OfficeSurveyChunk = z.infer<typeof chunkSchema>;
export type StagedOfficeSurvey = { facts: EnergyFact[]; notes: string[]; chunks?: OfficeSurveyChunk[];
  billingProjectionVersion?: number;
  billingEvidence?: Pick<OfficeRecentUtilityEvidence, "identity" | "siteFacts" | "monthly" | "reviewReason">;
  reportedUtilityReferences?: ReportedUtilityReference[];
};

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export class OfficeSurveyStaging {
  constructor(private readonly root: string) {}

  async begin(): Promise<string> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    return path.basename(await mkdtemp(path.join(this.root, "survey-")));
  }

  async writeText(batchId: string, sourceId: string, text: string): Promise<void> {
    await writeFile(this.file(batchId, sourceId, ".txt"), text, { encoding: "utf8", mode: 0o600 });
  }

  async readText(batchId: string, sourceId: string): Promise<string> {
    return readFile(this.file(batchId, sourceId, ".txt"), "utf8");
  }

  async removeText(batchId: string, sourceId: string): Promise<void> {
    const filename = this.file(batchId, sourceId, ".txt");
    const info = await lstat(filename).catch((error: unknown) => {
      if (!missing(error)) throw error;
      return undefined;
    });
    if (!info) return;
    const root = await realpath(this.root);
    const directory = await realpath(path.dirname(filename));
    if (!info.isFile() || path.relative(root, directory) !== batchId) throw new Error("调研资料的临时文本无效。");
    await rm(filename, { force: true });
  }

  async writeStructured(batchId: string, sourceId: string, result: StagedOfficeSurvey): Promise<void> {
    const payload = JSON.stringify({ sourceId, ...result });
    await writeFile(this.file(batchId, sourceId, ".json"), payload, { encoding: "utf8", mode: 0o600 });
  }

  async readStructured(batchId: string, sourceId: string): Promise<StagedOfficeSurvey | undefined> {
    const text = await readFile(this.file(batchId, sourceId, ".json"), "utf8").catch((error: unknown) => {
      if (!missing(error)) throw error;
      return undefined;
    });
    if (text === undefined) return undefined;
    try {
      const { sourceId: storedId, ...result } = structuredSchema.parse(JSON.parse(text));
      if (storedId === sourceId) return result;
    } catch { /* Both a schema error and a source mismatch require reimport. */ }
    throw new Error("调研资料的临时记录已损坏，请重新导入。");
  }

  async remove(batchId: string): Promise<void> {
    const directory = this.directory(batchId);
    const info = await lstat(directory).catch((error: unknown) => {
      if (!missing(error)) throw error;
      return undefined;
    });
    if (!info) return;
    if (!info.isDirectory()) throw new Error("调研资料的临时目录无效。");
    const [root, resolved] = await Promise.all([realpath(this.root), realpath(directory)]);
    if (path.relative(root, resolved) !== batchId) throw new Error("调研资料的临时目录无效。");
    await rm(resolved, { recursive: true, force: true });
  }

  private directory(batchId: string) {
    if (!batchPattern.test(batchId)) throw new Error("调研资料的批次标识无效。");
    return path.join(this.root, batchId);
  }

  private file(batchId: string, sourceId: string, extension: ".txt" | ".json") {
    if (!sourcePattern.test(sourceId)) throw new Error("调研资料的文件标识无效。");
    return path.join(this.directory(batchId), `${sourceId}${extension}`);
  }
}
