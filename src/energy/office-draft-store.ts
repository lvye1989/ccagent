import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { migrateOfficeDraft, OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "./office-draft-migration.js";
import { EnergyError } from "./energy-error.js";
import { checkRevision, progressId, type Context } from "./office-workbench-input.js";
import { officeTemplate } from "./template.js";
import type { EnergyImage } from "./types.js";
import { recordSurveyFeedback, surveyBefore } from "./office-feedback-log.js";

const calculationWorkerId = randomUUID();
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export class OfficeDraftStore {
  readonly file: string;
  private readonly images: string;

  constructor(folder: string) {
    this.file = path.join(folder, "office.json");
    this.images = path.join(folder, "images");
  }

  async read(): Promise<StoredEnergy> {
    try { return migrateOfficeDraft(JSON.parse(await readFile(this.file, "utf8")) as StoredEnergy, officeTemplate); }
    catch (error) {
      if (!missing(error)) throw new EnergyError("方案草稿无法读取，请检查账户目录。", 500, "ENERGY_STORAGE");
      return {
        templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION,
        state: { revision: 0, values: {}, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null },
        evidence: {}, provenance: {},
      };
    }
  }

  async commit(stored: StoredEnergy, revision: unknown, ctx: Pick<Context, "signal" | "assertCurrent" | "actor">,
    staged: ReadonlyMap<string, Buffer>, beforeWrite?: () => Promise<void>,
    feedbackReason?: string) {
    ctx.signal.throwIfAborted();
    await withFileTransaction(this.file, async () => {
      const previous = await this.read();
      checkRevision(revision, previous.state.revision);
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      await this.writeImages(staged);
      ctx.signal.throwIfAborted();
      await beforeWrite?.();
      if (feedbackReason) await recordSurveyFeedback(this.file, stored, surveyBefore(previous), feedbackReason, ctx.actor);
      ctx.signal.throwIfAborted();
      stored.state.revision++;
      await writeJsonAtomically(this.file, stored);
    });
  }

  async hasProtectedContent(): Promise<boolean> {
    const { state } = await this.read();
    return Boolean(state.savedAt || Object.keys(state.edits).length || state.exhibits.length ||
      Object.keys(state.financeValues ?? {}).length || state.outline?.added.length || state.outline?.removed.length ||
      state.reportEvidence?.length);
  }

  async agentSessionId(connect?: (existing: string | null) => Promise<string>): Promise<string | null> {
    const sessionId = (stored: StoredEnergy) => {
      const id = stored.agentSessions?.standard;
      return typeof id === "string" && progressId.test(id) ? id : null;
    };
    if (!connect) return sessionId(await this.read());
    return withFileTransaction(this.file, async () => {
      const stored = await this.read();
      const existing = sessionId(stored);
      const id = await connect(existing);
      if (id !== existing) {
        stored.agentSessions = { ...stored.agentSessions, standard: id };
        await writeJsonAtomically(this.file, stored);
      }
      return id;
    });
  }

  async syncToken(): Promise<string> {
    try {
      const file = await lstat(this.file, { bigint: true });
      return `${calculationWorkerId}:${file.ino}:${file.mtimeNs}:${file.size}`;
    } catch (error) {
      if (missing(error)) return calculationWorkerId;
      throw error;
    }
  }

  private async writeImages(staged: ReadonlyMap<string, Buffer>): Promise<void> {
    if (!staged.size) return;
    await mkdir(this.images, { recursive: true, mode: 0o700 });
    for (const [id, bytes] of staged) {
      const filename = this.imagePath(id);
      await writeFile(filename, bytes, { mode: 0o600, flag: "wx" }).catch(async error => {
        if (error.code !== "EEXIST" || !(await readFile(filename)).equals(bytes)) throw error;
      });
    }
  }

  imagePath(id: string): string {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new EnergyError("图片不存在。", 404);
    return path.join(this.images, id);
  }

  async imageAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const filename = this.imagePath(id);
    const { state } = await this.read();
    const match = state.exhibits.find((figure): figure is EnergyImage => figure.kind === "image" && figure.assetId === id);
    if (!match) throw new EnergyError("图片不存在。", 404);
    return { bytes: await readFile(filename), mimeType: match.mimeType };
  }
}
