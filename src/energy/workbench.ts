import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { energyProducts } from "./products.js";
import { calculateOfficeFields, officeTemplate } from "./template.js";
import { exportEnergyProposal, rasterizeEnergyPdf } from "./documents.js";
import { extractEnergySource, extractEnergySourceContent, type EnergySourceContent } from "./sourceDocuments.js";
import { calculateEnergyFinance, energyFinanceInputIds, getFinanceProposalInputs } from "./finance.js";
import { exportEnergyFinance } from "./finance-export.js";
import { officeChatMode, officeChatScope } from "./office-chat-intent.js";
import { officeChatParagraphText, validateOfficeChatEdit } from "./office-chat-edits.js";
import { generateOfficeReport } from "./office-report.js";
import { OfficeSurveyStaging, type StagedOfficeSurvey } from "./office-survey-staging.js";
import { currentOfficeFieldId, migrateOfficeDraft, OFFICE_DRAFT_TEMPLATE_VERSION, type StoredEnergy } from "./office-draft-migration.js";
import { getEnergyOutlineAnchorIds, validateEnergyOutline } from "./outline.js";
import { energyNumbers, extractLabeledFacts, extractModelSurvey, extractOfficeSurveyFacts, graphicExhibit, normalizeEnergyValue, proposalAgentResult, readEnergyImage, stripSurveyInstructions, surveyNotesFromText, tableFromSelection, transcribeEnergyAudio, type EnergyAsk, type EnergyFact } from "./agent.js";
import type { EnergyChatProgress, EnergyImage, EnergyImportProgress, EnergyOption, EnergyParagraph, EnergyParagraphEdit, EnergyParagraphPart, EnergyProduct, EnergySnapshot, EnergySource, EnergyState, OfficeChatMode } from "./types.js";

const MAX_UPLOAD = 16 * 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
export const ENERGY_REQUEST_LIMIT = Math.ceil(MAX_UPLOAD / 3) * 4 + 1024 * 1024;
export const ENERGY_DRAFT_LIMIT = 1024 * 1024;
export const ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS = 10 * 60 * 1000;
export const ENERGY_IMPORT_REQUEST_TIMEOUT_MS = ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS + 120_000;
const sourceLimit = 60;
const exhibitLimit = 160;
const imageMime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" } as const;
const audioMime: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".mp4": "audio/mp4", ".webm": "audio/webm", ".ogg": "audio/ogg", ".flac": "audio/flac" };
const documentMime: Record<string, string> = { ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".doc": "application/msword", ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };

type Body = Record<string, unknown>;
type SourceUpload = { name: string; mimeType: string; bytes: Buffer; extension: string; kind: EnergySource["kind"] };
type ImportModel = { label: string; local: boolean; timeoutMs: number; ask: (signal: AbortSignal) => EnergyAsk };
type Context = { ask?: EnergyAsk; importModel?: ImportModel; signal: AbortSignal; assertCurrent: () => Promise<void> };
type ImportProgressUpdate = (progress: Partial<Omit<EnergyImportProgress, "updatedAt" | "startedAt">>) => void;
type ChatProgressUpdate = (progress: Partial<Omit<EnergyChatProgress, "mode" | "updatedAt" | "startedAt">>) => void;
const progressId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;

export class EnergyError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "ENERGY_REQUEST") { super(message); }
}

const fieldById = new Map(officeTemplate.fields.map(field => [field.id, field]));
const importFields = officeTemplate.fields.filter(field => field.classification === "input");
const paragraphs = officeTemplate.blocks.flatMap(block => block.kind === "paragraph" ? [block] : block.rows.flat(2));
const paragraphById = new Map(paragraphs.map(paragraph => [paragraph.id, paragraph]));
const financeFields = new Map([...energyFinanceInputIds].map(id => [id, true]));

function checkedText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw new EnergyError(`${label}无效。`);
  return value.trim();
}

function checkedMap(value: unknown, keys: ReadonlyMap<string, unknown>, label: string, max: number): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new EnergyError(`${label}格式无效。`);
  const entries = Object.entries(value);
  if (entries.some(([key, item]) => !keys.has(key) || typeof item !== "string" || item.length > max || item.includes("\0"))) throw new EnergyError(`${label}包含无效字段。`);
  return Object.fromEntries(entries);
}

function checkedEdits(value: unknown, outline: EnergyState["outline"]): EnergyState["edits"] {
  function invalid(): never { throw new EnergyError("段落编辑格式无效，或包含不属于该段落的数据字段。", 400, "ENERGY_EDIT"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const custom = new Set(outline?.added.map(heading => heading.id));
  return Object.fromEntries(Object.entries(value).map(([id, edit]): [string, EnergyParagraphEdit] => {
    const paragraph = paragraphById.get(id);
    if (!paragraph && !custom.has(id)) invalid();
    if (typeof edit === "string") {
      if (edit.length > 6000 || edit.includes("\0")) invalid();
      return [id, edit];
    }
    if (!paragraph || /^h[1-3]$/.test(paragraph.style) || !Array.isArray(edit) || edit.length > 6000) invalid();
    const allowed = new Map<string, number>();
    for (const part of paragraph.parts) {
      if (typeof part !== "string") allowed.set(part.field, (allowed.get(part.field) ?? 0) + 1);
    }
    let length = 0;
    const parts: EnergyParagraphPart[] = [];
    for (const part of edit) {
      if (typeof part === "string") {
        length += part.length;
        if (length > 6000 || part.includes("\0")) invalid();
        if (!part) continue;
        const last = parts.at(-1);
        if (typeof last === "string") parts[parts.length - 1] = last + part;
        else parts.push(part);
        continue;
      }
      if (!part || typeof part !== "object" || Array.isArray(part) || Object.keys(part).length !== 1 || typeof part.field !== "string") invalid();
      const remaining = allowed.get(part.field) ?? 0;
      if (!remaining) invalid();
      allowed.set(part.field, remaining - 1);
      parts.push({ field: part.field });
    }
    return [id, parts];
  }));
}

function validateProposalInputs(values: Record<string, string>, previous: Record<string, string>) {
  for (const [id, value] of Object.entries(values)) {
    const field = fieldById.get(id);
    if (field?.classification === "calculated" && value !== previous[id]) {
      throw new EnergyError(`「${field.label}」是自动计算项，请修改该项所需的输入数据。`, 400, "ENERGY_CALCULATED_FIELD");
    }
  }
}

function anchor(state: EnergyState, value: unknown): string {
  if (typeof value !== "string" || !getEnergyOutlineAnchorIds(officeTemplate, state.outline).has(value)) throw new EnergyError("请选择方案中的插入位置。");
  return value;
}

function differentValues(a: Record<string, string>, b: Record<string, string>): boolean {
  return Object.keys(a).length !== Object.keys(b).length || Object.entries(a).some(([id, text]) => text !== b[id]);
}

function evaluateEnergy(values: Record<string, string>, financeValues: Record<string, string> = {}) {
  const effective = getFinanceProposalInputs(values, financeValues);
  const preliminary = calculateOfficeFields(effective);
  const finance = calculateEnergyFinance(values, preliminary, financeValues);
  const resolved = { ...effective, ...finance.proposalValues };
  const linkedValues = Object.fromEntries(Object.entries(resolved).filter(([id, value]) => fieldById.has(id) && values[id] !== value));
  const calculations = Object.keys(finance.proposalValues).length ? calculateOfficeFields(resolved) : preliminary;
  return { calculations, finance, linkedValues };
}

function equivalent(a: string, b: string): boolean {
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  return normalize(a) === normalize(b) || (!Number.isNaN(Number(a)) && Number(a) === Number(b));
}

function checkedUploads(value: unknown, picturesOnly: boolean): SourceUpload[] {
  if (!Array.isArray(value) || !value.length || value.length > 10) throw new EnergyError("每次请选择 1 至 10 个文件。");
  let size = 0;
  return value.map(file => {
    const name = checkedText(file?.name, "文件名", 200);
    if (/[\\/\u0000-\u001f]/.test(name) || name === "." || name === "..") throw new EnergyError("文件名无效。");
    const extension = path.extname(name).toLowerCase();
    const image = imageMime[extension as keyof typeof imageMime];
    const audio = Object.hasOwn(audioMime, extension) ? audioMime[extension] : undefined;
    const document = Object.hasOwn(documentMime, extension) ? documentMime[extension] : undefined;
    const mimeType = image || (picturesOnly ? undefined : audio || document);
    if (!mimeType) throw new EnergyError(`不支持的文件类型：${name}`);
    const data = file?.data;
    if (typeof data !== "string" || !data || data.length > ENERGY_REQUEST_LIMIT || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new EnergyError("上传文件编码无效。");
    const bytes = Buffer.from(data, "base64");
    size += bytes.length;
    if (size > MAX_UPLOAD || (image && bytes.length > MAX_IMAGE)) throw new EnergyError("单批文件最多 16 MB，每张图片最多 8 MB。");
    if (image && !(image === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)) throw new EnergyError(`${name} 的实际图片格式与扩展名不一致。`);
    return { name, extension, mimeType, bytes, kind: image ? "image" : audio ? "audio" : "document" };
  });
}

function appendMessage(state: EnergyState, role: "user" | "assistant", text: string): void {
  state.messages.push({ id: randomUUID(), role, text });
  state.messages = state.messages.slice(-100);
}

function paragraphText(paragraph: EnergyParagraph, state: EnergyState): string {
  const edit = state.edits[paragraph.id];
  if (typeof edit === "string") return edit;
  return (edit ?? paragraph.parts).map(part => typeof part === "string" ? part
    : state.values[part.field] || `【${fieldById.get(part.field)?.label || part.field}】`).join("");
}

function proposalDocuments(state: EnergyState, survey: Readonly<Record<string, StagedOfficeSurvey>>) {
  return state.sources.filter(source => source.status === "processed").slice(-8).reverse()
    .flatMap(source => survey[source.id]?.notes.length ? [{ name: source.name, text: survey[source.id]!.notes.join("\n").slice(0, 4500) }] : []);
}

function editHash(edit: EnergyParagraphEdit) {
  return createHash("sha256").update(JSON.stringify(edit)).digest("hex");
}

export class EnergyWorkbench {
  private readonly folder: string;
  private readonly file: string;
  private readonly surveyStaging: OfficeSurveyStaging;
  private latestImport?: { id: string; progress: EnergyImportProgress };
  private latestChat?: { id: string; progress: EnergyChatProgress };

  constructor(accountHome: string, private readonly workspace: string, private readonly webRoot: string) {
    const normalized = process.platform === "win32" ? path.resolve(workspace).toLowerCase() : path.resolve(workspace);
    this.folder = path.join(accountHome, "energy-proposals", createHash("sha256").update(normalized).digest("hex"));
    this.file = path.join(this.folder, "office.json");
    this.surveyStaging = new OfficeSurveyStaging(path.join(this.folder, "survey-staging"));
  }

  importProgress(id: string | null): EnergyImportProgress | null {
    return id && this.latestImport?.id === id ? this.latestImport.progress : null;
  }

  chatProgress(id: string | null): EnergyChatProgress | null {
    return id && this.latestChat?.id === id ? this.latestChat.progress : null;
  }

  private startImport(id: unknown, files: SourceUpload[]): ImportProgressUpdate {
    if (id === undefined) return () => {};
    if (typeof id !== "string" || !progressId.test(id)) throw new EnergyError("调研资料导入编号无效。");
    const now = new Date().toISOString();
    const job = { id, progress: { totalFiles: files.length, fileIndex: 1, fileName: files[0]!.name,
      completedFiles: 0, filled: 0, phase: "reading", startedAt: now, updatedAt: now } satisfies EnergyImportProgress };
    this.latestImport = job;
    return update => { Object.assign(job.progress, update, { updatedAt: new Date().toISOString() }); };
  }

  private startChat(id: unknown, mode: OfficeChatMode): ChatProgressUpdate | undefined {
    if (id === undefined) return undefined;
    if (typeof id !== "string" || !progressId.test(id)) throw new EnergyError("方案处理编号无效。");
    const now = new Date().toISOString();
    const job = { id, progress: { mode, phase: "preparing", startedAt: now, updatedAt: now } satisfies EnergyChatProgress };
    this.latestChat = job;
    return update => { Object.assign(job.progress, update, { updatedAt: new Date().toISOString() }); };
  }

  private async read(): Promise<StoredEnergy> {
    try { return migrateOfficeDraft(JSON.parse(await readFile(this.file, "utf8")) as StoredEnergy, officeTemplate); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new EnergyError("方案草稿无法读取，请检查账户目录。", 500, "ENERGY_STORAGE");
      return {
        templateVersion: OFFICE_DRAFT_TEMPLATE_VERSION,
        state: { revision: 0, values: {}, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null },
        evidence: {}, provenance: {},
      };
    }
  }

  private snapshot(state: EnergyState): EnergySnapshot {
    return { template: officeTemplate, state, ...evaluateEnergy(state.values, state.financeValues), products: energyProducts };
  }

  async view(): Promise<EnergySnapshot> { return this.snapshot((await this.read()).state); }

  async calculate(body: Body) {
    const values = checkedMap(body.values, fieldById, "字段", 3000);
    if (Object.keys(values).some(id => fieldById.get(id)?.classification === "calculated")) {
      validateProposalInputs(values, (await this.read()).state.values);
    }
    const financeValues = body.financeValues === undefined ? {} : checkedMap(body.financeValues, financeFields, "测算参数", 3000);
    return evaluateEnergy(values, financeValues);
  }

  private draftInput(stored: StoredEnergy, body: Body): void {
    const { state, provenance } = stored;
    if (body.outline !== undefined) {
      const outline = validateEnergyOutline(body.outline, officeTemplate);
      if (JSON.stringify(outline) !== JSON.stringify(state.outline ?? { added: [], removed: [] })) state.savedAt = null;
      state.outline = outline;
    }
    if (body.financeValues !== undefined) {
      const inputs = checkedMap(body.financeValues, financeFields, "测算参数", 3000);
      if (differentValues(inputs, state.financeValues ?? {})) state.savedAt = null;
      state.financeValues = inputs;
    }
    if (body.values !== undefined) {
      const values = checkedMap(body.values, fieldById, "字段", 3000);
      validateProposalInputs(values, state.values);
      for (const key of new Set([...Object.keys(values), ...Object.keys(state.values)])) {
        if (values[key] === state.values[key]) continue;
        state.savedAt = null;
        if (values[key]?.trim()) provenance[key] = "手动填写";
        else delete provenance[key];
      }
      state.values = values;
    }
    if (body.edits !== undefined) {
      const edits = checkedEdits(body.edits, state.outline);
      if (Object.keys(edits).length !== Object.keys(state.edits).length ||
          Object.entries(edits).some(([id, edit]) => JSON.stringify(edit) !== JSON.stringify(state.edits[id]))) state.savedAt = null;
      state.edits = edits;
    }
    if (body.imageCaptions !== undefined) {
      const ids = new Map(state.exhibits.filter(item => item.kind === "image").map(item => [item.id, true]));
      const captions = checkedMap(body.imageCaptions, ids, "图签", 250);
      for (const exhibit of state.exhibits) {
        const caption = captions[exhibit.id]?.trim();
        if (caption && caption !== exhibit.title) {
          exhibit.title = caption;
          state.savedAt = null;
        }
      }
    }
  }

  private checkRevision(value: unknown, current: number): void {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value !== current) throw new EnergyError("方案已在其他页面更新，请加载最新版本后重试。", 409, "ENERGY_REVISION");
  }

  async mutate(action: string, body: Body, ctx: Context): Promise<EnergySnapshot> {
    const stored = await this.read();
    const { state } = stored;
    this.checkRevision(body.revision, state.revision);
    const message = action === "chat" ? checkedText(body.message, "对话内容", 8000) : "";
    const chatMode = message ? officeChatMode(message) : undefined;
    const working = chatMode === "query" ? structuredClone(stored) : stored;
    this.draftInput(working, body);
    const staged = new Map<string, Buffer>();
    const files = action === "import" ? checkedUploads(body.files, false) : undefined;
    const progress = files ? this.startImport(body.importId, files) : undefined;
    const chatProgress = chatMode ? this.startChat(body.chatId, chatMode) : undefined;
    const previousBatches = new Set(Object.values(stored.surveyBatches ?? {}));
    let batch: string | undefined;
    let committed = false;
    try {
      switch (action) {
        case "save": if (body.confirm === true) state.savedAt = new Date().toISOString(); break;
        case "import": {
          batch = await this.surveyStaging.begin();
          await this.import(stored, files!, batch, ctx, progress!);
          break;
        }
        case "media": {
          const after = anchor(state, body.after);
          for (const file of checkedUploads(body.files, true)) state.exhibits.push(this.image(after, path.parse(file.name).name, file.mimeType as EnergyImage["mimeType"], file.bytes, staged));
          state.savedAt = null;
          break;
        }
        case "visualize": await this.visualize(state, body, ctx); break;
        case "chat": {
          const after = typeof body.after === "string" ? body.after : undefined;
          const reply = await this.chat(working, message, chatMode!, after, ctx, staged, chatProgress);
          appendMessage(state, "user", message);
          appendMessage(state, "assistant", reply);
          break;
        }
        case "product": await this.addProduct(state, anchor(state, body.after), body.productId, staged); break;
        case "resolve": this.resolve(stored, body); break;
        case "remove-exhibit": {
          const id = checkedText(body.id, "插入内容", 80);
          state.exhibits = state.exhibits.filter(item => item.id !== id);
          state.savedAt = null;
          break;
        }
        default: throw new EnergyError("未知的方案操作。", 404);
      }
      if (state.exhibits.length > exhibitLimit) throw new EnergyError("方案的图片和图表数量已达上限。请移除不需要的内容后重试。");
      progress?.({ phase: "applying" });
      chatProgress?.({ phase: "applying" });
      ctx.signal.throwIfAborted();
      await withFileTransaction(this.file, async () => {
        this.checkRevision(body.revision, (await this.read()).state.revision);
        await ctx.assertCurrent();
        ctx.signal.throwIfAborted();
        if (staged.size) {
          await mkdir(path.join(this.folder, "images"), { recursive: true, mode: 0o700 });
          for (const [id, bytes] of staged) {
            await writeFile(this.imagePath(id), bytes, { mode: 0o600, flag: "wx" }).catch(async error => {
              if (error.code !== "EEXIST" || !(await readFile(this.imagePath(id))).equals(bytes)) throw error;
            });
          }
        }
        ctx.signal.throwIfAborted();
        state.revision++;
        await writeJsonAtomically(this.file, stored);
      });
      committed = true;
      progress?.({ phase: "completed" });
      const snapshot = this.snapshot(state);
      return chatMode ? { ...snapshot, chatMode } : snapshot;
    } finally {
      if (!committed) progress?.({ phase: "failed" });
      const retained = new Set(Object.values(stored.surveyBatches ?? {}));
      const obsolete = committed ? [...previousBatches, ...(batch ? [batch] : [])].filter(id => !retained.has(id)) : batch ? [batch] : [];
      await Promise.all(obsolete.map(id => this.surveyStaging.remove(id).catch(() => {
        console.warn("未能清理办公楼调研资料的临时批次目录。");
      })));
      chatProgress?.({ phase: committed ? "completed" : "failed" });
    }
  }

  private imagePath(id: string): string {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new EnergyError("图片不存在。", 404);
    return path.join(this.folder, "images", id);
  }

  private image(after: string, title: string, mimeType: EnergyImage["mimeType"], bytes: Buffer, staged: Map<string, Buffer>): EnergyImage {
    const assetId = createHash("sha256").update(bytes).digest("hex");
    staged.set(assetId, bytes);
    return { id: randomUUID(), after, title, kind: "image", mimeType, assetId };
  }

  private async addProduct(state: EnergyState, after: string, productId: unknown, staged: Map<string, Buffer>): Promise<void> {
    const product = energyProducts.find(item => item.id === productId);
    if (!product) throw new EnergyError("请从产品库选择灯具。");
    const bytes = await readFile(path.join(this.webRoot, product.image.slice(1)));
    state.exhibits.push(this.image(after, `${product.id} ${product.type}（类型示意）`, "image/jpeg", bytes, staged), {
      id: randomUUID(), after, kind: "table", title: `${product.id} ${product.type}`,
      columns: ["参数", "规格"], rows: [...product.parameters.map(item => [item.label, item.value]), ["适用范围", product.usage], ["来源", product.source]],
    });
    state.savedAt = null;
  }

  async imageAsset(id: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    const filename = this.imagePath(id);
    const { state } = await this.read();
    const match = state.exhibits.find((figure): figure is EnergyImage => figure.kind === "image" && figure.assetId === id);
    if (!match) throw new EnergyError("图片不存在。", 404);
    return { bytes: await readFile(filename), mimeType: match.mimeType };
  }

  async export(format: string, signal: AbortSignal, subject: "proposal" | "finance" = "proposal") {
    if (format !== "doc" && format !== "docx" && format !== "pdf") throw new EnergyError("请选择 Word 或 PDF 格式。");
    const { state } = await this.read();
    if (!state.savedAt) throw new EnergyError("请先确认保存当前内容。", 409, "ENERGY_NOT_SAVED");
    const { calculations, finance, linkedValues } = evaluateEnergy(state.values, state.financeValues);
    if (subject === "finance") return exportEnergyFinance(finance, { projectName: state.values.projectName, format, signal });
    return exportEnergyProposal({ templatePath: path.join(this.webRoot, "energy", "office-template.docx"), template: officeTemplate,
      state: { ...state, values: { ...state.values, ...linkedValues } }, calculations, loadImage: id => readFile(this.imagePath(id)), signal }, format);
  }

  private async extract(file: SourceUpload, signal: AbortSignal): Promise<EnergySourceContent> {
    if (file.kind === "audio") return { text: await transcribeEnergyAudio(file, signal) };
    if (file.kind === "image") return { text: await readEnergyImage(file.bytes, file.extension === ".png" ? ".png" : ".jpg", this.workspace, signal) };
    if (file.extension !== ".pdf") return extractEnergySourceContent(file, signal);
    const text = await extractEnergySource(file, signal).catch(() => "");
    if (text.trim().length > 40) return { text };
    const pages = await rasterizeEnergyPdf(file.bytes, signal);
    const result = [];
    for (const [index, page] of pages.entries()) result.push(`第 ${index + 1} 页\n${await readEnergyImage(page, ".png", this.workspace, signal)}`);
    return { text: result.join("\n\n") };
  }

  private recordFacts(stored: StoredEnergy, facts: EnergyFact[], filename: string): number {
    const { state, provenance } = stored;
    let applied = 0;
    for (const { field: input, value, reference } of facts) {
      const source = reference ? `${filename}（${reference}）` : filename;
      const field = currentOfficeFieldId(input);
      const existing = state.values[field]?.trim();
      if (!existing) {
        state.values[field] = value;
        provenance[field] = source;
        state.savedAt = null;
        applied++;
        continue;
      }
      if (equivalent(existing, value)) continue;
      const conflict = state.conflicts.find(item => item.field === field && item.resolved === undefined);
      const option: EnergyOption = { value, source };
      if (conflict) {
        if (!conflict.options.some(item => equivalent(item.value, value)) && conflict.options.length < 10) conflict.options.push(option);
      } else if (state.conflicts.length < 250 && !state.conflicts.some(item => item.field === field && equivalent(item.resolved ?? "", existing) && item.options.some(item => equivalent(item.value, value)))) {
        state.conflicts.push({ id: randomUUID(), field, label: fieldById.get(field)?.label || field, options: [{ value: existing, source: provenance[field] || "当前方案" }, option] });
      }
    }
    return applied;
  }

  private resolve(stored: StoredEnergy, body: Body): void {
    const { state, provenance } = stored;
    const conflict = state.conflicts.find(item => item.id === body.conflictId && item.resolved === undefined);
    const option = conflict?.options.find(item => item.value === body.value);
    if (!conflict || !option) throw new EnergyError("这条资料冲突已处理或选项无效。", 409);
    conflict.resolved = option.value;
    state.values[conflict.field] = option.value;
    provenance[conflict.field] = option.source;
    state.savedAt = null;
    appendMessage(state, "assistant", `已采用「${conflict.label}」：${option.value}。`);
  }

  private async import(stored: StoredEnergy, files: SourceUpload[], batch: string, ctx: Context, progress: ImportProgressUpdate): Promise<void> {
    const { state } = stored;
    const surveyBatches = stored.surveyBatches ??= {};
    if (state.sources.length + files.length > sourceLimit) throw new EnergyError("当前方案可保留最多 60 份调研资料。");
    appendMessage(state, "user", `导入调研资料：${files.map(file => file.name).join("、")}`);
    let filled = 0;
    let modelBudget: AbortSignal | undefined;
    let ask = ctx.ask;
    const outcomes: EnergySource[] = [];
    for (const [index, file] of files.entries()) {
      ctx.signal.throwIfAborted();
      progress({ phase: "reading", fileIndex: index + 1, fileName: file.name, completedFiles: index,
        model: undefined, modelLocal: undefined, modelTimeoutMs: undefined, chunksDone: undefined, chunksTotal: undefined });
      const id = createHash("sha256").update(file.bytes).digest("hex");
      const prior = state.sources.find(item => item.id === id);
      if (prior?.status === "processed" && !prior.detail && surveyBatches[id] && await this.surveyStaging.readStructured(surveyBatches[id], id)) {
        progress({ completedFiles: index + 1 });
        continue;
      }
      const source: EnergySource = { id, name: file.name, kind: file.kind, status: "processed" };
      try {
        const { text: extracted, officeSurveyText } = await this.extract(file, ctx.signal);
        const officeSurvey = officeSurveyText !== undefined;
        const text = officeSurveyText ?? stripSurveyInstructions(extracted).trim();
        if (!text) throw new EnergyError("未找到已填写的调研内容，请填写后重新上传。");
        await this.surveyStaging.writeText(batch, id, officeSurvey ? text : text.slice(0, 60_000));
        const bounded = await this.surveyStaging.readText(batch, id);
        const { facts, skipped = 0 } = officeSurvey ? extractOfficeSurveyFacts(bounded, importFields)
          : { facts: extractLabeledFacts(bounded, importFields) };
        const notes: string[] = [];
        const details: string[] = [];
        const model = ctx.importModel;
        if (!officeSurvey && model && !modelBudget) {
          modelBudget = AbortSignal.timeout(model.timeoutMs);
          ask = model.ask(AbortSignal.any([ctx.signal, modelBudget]));
        }
        if (officeSurvey) {
          if (!facts.length) throw new EnergyError("未找到可回填的字段，请检查填写值、单位和字段编号。");
          if (skipped) details.push(`已跳过 ${skipped} 条无法核对填写值、单位或字段编号的记录。`);
        } else if (ask) {
          const chunkSize = 17_000;
          const chunksTotal = Math.ceil(bounded.length / chunkSize);
          for (let chunk = 0; chunk < chunksTotal; chunk++) {
            if (modelBudget?.aborted) break;
            progress({ phase: "model", model: model?.label, modelLocal: model?.local, modelTimeoutMs: model?.timeoutMs,
              chunksDone: chunk, chunksTotal });
            const cursor = chunk * chunkSize;
            try {
              const result = await extractModelSurvey(ask, bounded.slice(Math.max(0, cursor - 400), cursor + chunkSize), importFields);
              facts.push(...result.facts);
              notes.push(...result.notes);
              progress({ chunksDone: chunk + 1 });
            } catch {
              ctx.signal.throwIfAborted();
              if (!modelBudget?.aborted) details.push("部分内容未完成模型提取，已保留可识别的资料。");
              break;
            }
          }
          if (modelBudget?.aborted) details.push("模型提取超时，已保留可识别的资料。");
        } else if (!facts.length) details.push("未找到已填写的标准字段，可配置主模型后重新提取。");
        if (text.length > bounded.length) details.push("已处理前 60,000 字。其余内容可分段上传。");
        ctx.signal.throwIfAborted();
        await this.surveyStaging.writeStructured(batch, id, { facts: [...new Map(facts.map(fact => [JSON.stringify(fact), fact])).values()],
          notes: officeSurvey ? [] : [...new Set(notes.length ? notes : surveyNotesFromText(bounded))].slice(0, 48) });
        surveyBatches[id] = batch;
        delete stored.evidence[id];
        filled += this.recordFacts(stored, facts, file.name);
        if (details.length) source.detail = details.join(" ");
      } catch (error) {
        ctx.signal.throwIfAborted();
        source.status = "failed";
        source.detail = error instanceof EnergyError || (error instanceof Error && /^(?:音频|语音|未读取|No Qwen|PDF|Word|文字|文档)/.test(error.message)) ? (error as Error).message.slice(0, 250) : "文件暂时无法提取，请检查辅助服务或文件格式。";
      }
      outcomes.push(source);
      state.sources = [...state.sources.filter(item => item.id !== id), source];
      progress({ completedFiles: index + 1, filled });
    }
    const conflicts = state.conflicts.filter(item => item.resolved === undefined).length;
    const details = outcomes.filter(item => item.detail).map(item => `${item.name}：${item.detail}`);
    appendMessage(state, "assistant", [outcomes.length ? `已填入 ${filled} 项。${conflicts ? `有 ${conflicts} 项资料存在不同记录，请选择采用值。` : ""}` : "这些资料已导入。", ...details].join("\n"));
  }

  private async loadSurvey(stored: StoredEnergy): Promise<Record<string, StagedOfficeSurvey>> {
    return Object.fromEntries((await Promise.all(stored.state.sources.filter(source => source.status === "processed").map(async ({ id }) => {
      const batch = stored.surveyBatches?.[id];
      if (batch) {
        const staged = await this.surveyStaging.readStructured(batch, id);
        if (!staged) throw new EnergyError("临时调研资料未找到，请重新上传对应文件。", 409, "ENERGY_SURVEY_MISSING");
        return [id, staged] as const;
      }
      const legacy = stored.evidence[id];
      if (legacy) return [id, { facts: extractLabeledFacts(legacy, importFields), notes: surveyNotesFromText(legacy) }] as const;
    }))).flatMap(item => item ? [item] : []));
  }

  private async visualize(state: EnergyState, body: Body, ctx: Context): Promise<void> {
    const kind = body.kind;
    if (kind !== "table" && kind !== "chart") throw new EnergyError("请选择表格或图表。");
    const after = anchor(state, body.after);
    const selection = checkedText(body.selection, "选区文字", 12_000);
    const instruction = typeof body.instruction === "string" ? body.instruction.trim().slice(0, 1000) : "";
    const direct = !instruction ? tableFromSelection(selection) : undefined;
    const result = direct ?? await this.askRequired(ctx)(
      "把选区整理为图表数据，输出 {title,columns,rows}。行列值用字符串，第一列是项目名称。绘图时其他列是纯数字，单位放在列标题。保留原数字，空缺或矛盾不要补造，不足时返回空行。",
      { kind, selection, instruction },
    );
    state.exhibits.push(graphicExhibit(kind, after, result, selection));
    state.savedAt = null;
  }

  private askRequired(ctx: Context): EnergyAsk {
    if (!ctx.ask) throw new EnergyError("请先在 CCAGENT 设置中配置可用的主模型。", 400, "ENERGY_MODEL_REQUIRED");
    return ctx.ask;
  }

  private async chat(stored: StoredEnergy, message: string, mode: OfficeChatMode, selected: string | undefined, ctx: Context, staged: Map<string, Buffer>, progress?: ChatProgressUpdate): Promise<string> {
    const { state, provenance } = stored;
    const ask = this.askRequired(ctx);
    const { calculations, linkedValues } = evaluateEnergy(state.values, state.financeValues);
    if (mode === "report") {
      if (!state.sources.some(source => source.status === "processed")) {
        throw new EnergyError("请先上传并提取本项目的调研资料，再生成报告。", 400, "ENERGY_REPORT_SOURCES");
      }
      const hashes = Object.fromEntries(Object.entries(stored.reportParagraphHashes ?? {}).filter(([id, hash]) =>
        state.edits[id] !== undefined && editHash(state.edits[id]) === hash));
      const regenerate = new Set(Object.keys(hashes));
      const survey = await this.loadSurvey(stored);
      const result = await generateOfficeReport({ request: message, state, survey, calculations, linkedValues, regenerate, ask, signal: ctx.signal,
        onProgress: details => progress?.({ phase: "model", ...details }) })
        .catch((error: unknown) => {
          ctx.signal.throwIfAborted();
          throw new EnergyError(error instanceof Error ? error.message : "整稿生成失败，请重试。", 400, "ENERGY_REPORT_GENERATION");
        });
      if (Object.keys(result.edits).length) {
        Object.assign(state.edits, result.edits);
        state.savedAt = null;
      }
      stored.reportParagraphHashes = { ...hashes, ...Object.fromEntries(Object.entries(result.edits).map(([id, edit]) => [id, editHash(edit)])) };
      for (const id of Object.keys(survey)) {
        if (stored.surveyBatches) delete stored.surveyBatches[id];
        delete stored.evidence[id];
      }
      return result.reply;
    }
    const documents = proposalDocuments(state, await this.loadSurvey(stored));
    const values = { ...state.values, ...linkedValues };
    for (const [id, result] of Object.entries(calculations)) {
      delete values[id];
      const shown = result.displayValue ?? (result.value !== null ? String(result.value) : undefined);
      if (shown !== undefined) values[id] = shown;
    }
    const scope = officeChatScope(officeTemplate, state, message, selected);
    const calcEntries = Object.entries(calculations);
    const context = { request: message, selected, recent: state.messages.slice(-8), documents };
    if (mode === "query") {
      progress?.({ phase: "model" });
      const answer = await ask(
        "你是办公楼合同能源管理只读查询助手。结合当前模板、参数和调研资料回答问题，输出 {reply}。说明核算依据、公式、当前结果与缺少的输入，缺少依据时说明待核。仅回答问题。",
        { ...context, paragraphs: (scope?.title ? scope.paragraphs : []).map(paragraph => ({ id: paragraph.id, text: paragraphText(paragraph, { ...state, values }) })),
          fields: importFields.map(field => [field.id, field.label, field.unit, values[field.id]]), calculations: calcEntries },
      );
      return proposalAgentResult.pick({ reply: true }).parse(answer).reply;
    }
    if (!scope) throw new EnergyError("未定位到要修改的内容，请指定章节、表格，或先在侧栏选中段落。", 400, "ENERGY_CHAT_SCOPE");
    const allowedFields = scope.title ? new Set(scope.paragraphs.flatMap(paragraph => paragraph.parts.flatMap(part => typeof part === "string" ? []
      : [part.field, ...(calculations[part.field]?.missing ?? [])]))) : undefined;
    const writableFields = importFields.filter(field => !allowedFields || allowedFields.has(field.id));
    const paragraphTargets = new Map(scope.paragraphs.map(paragraph => [paragraph.id, paragraph]));
    const draft = scope.paragraphs.map(paragraph => ({ id: paragraph.id, text: officeChatParagraphText(paragraph, state.edits[paragraph.id]) }));
    const catalog = energyProducts.map(({ id, type, parameters, usage }: EnergyProduct) => ({ id, type, parameters, usage }));
    progress?.({ phase: "model" });
    const response = proposalAgentResult.parse(await ask(
      "你是办公楼合同能源管理方案助手。仅修改本次请求明确指定的内容。输出 {reply,fields:[{id,value}],paragraphs:[{id,text}],products:[{after,productId}],graphics:[{after,kind,title,columns,rows}]}。资料须可核验，缺项列为待核。优先填现有输入字段，自动计算通过输入值联动。修改段落时原样保留每个 {{field:字段ID}} 及其原有顺序，相关结果由模块显示，避免写死数字。只返回实际有修改的段落、字段和插图。产品仅用库 ID，图表使用已有数字。",
      { ...context, scope: { title: scope.title, selected }, fields: writableFields.map(field => [field.id, field.label, field.unit, values[field.id]]), paragraphs: draft,
        calculations: calcEntries.filter(([, value]) => value.value !== null), products: catalog }, 6500,
    ));
    const calculatedValues = Object.values(calculations).flatMap(result => result.value === null ? [] : [result.value]);
    const graphicEvidence = [message, ...Object.values(values), ...documents.map(document => document.text), ...calculatedValues, ...draft.map(item => item.text)].join("\n");
    const numericEvidence = energyNumbers(graphicEvidence);
    const outOfScope = () => new EnergyError("模型返回的修改超出了指定范围，请明确要修改的章节或字段后重试。", 400, "ENERGY_CHAT_SCOPE");
    const fields = response.fields.map(field => {
      const definition = fieldById.get(currentOfficeFieldId(field.id));
      if (!definition) throw new EnergyError("模型返回了无法定位的方案字段，请重试。");
      if (definition.classification === "calculated") throw new EnergyError(`「${definition.label}」是自动计算项，请提供其输入数据。`, 400, "ENERGY_CALCULATED_FIELD");
      if (allowedFields && !allowedFields.has(definition.id)) throw outOfScope();
      const value = field.value ? normalizeEnergyValue(field.value, definition) : "";
      if (value === undefined || (definition.unit && value && [...energyNumbers(value)].some(number => !numericEvidence.has(number)))) throw new EnergyError(`「${definition.label}」缺少可核验数值，请在对话或资料中提供。`);
      return { id: definition.id, value };
    });
    const edits = response.paragraphs.map(({ id, text }) => {
      const paragraph = paragraphTargets.get(id);
      if (!paragraph) throw outOfScope();
      try { return [id, validateOfficeChatEdit(paragraph, state.edits[id], text)] as const; }
      catch (error) { throw new EnergyError((error as Error).message, 400, "ENERGY_EDIT"); }
    });
    if ([...response.graphics, ...response.products].some(item => !scope.anchors.has(item.after))) throw outOfScope();
    const graphics = response.graphics.map(graphic => graphicExhibit(graphic.kind, graphic.after, graphic, graphicEvidence));
    for (const product of response.products) await this.addProduct(state, product.after, product.productId, staged);
    if (response.fields.length || response.paragraphs.length || graphics.length) state.savedAt = null;
    for (const field of fields) {
      state.values[field.id] = field.value;
      provenance[field.id] = "对话修改";
    }
    for (const [id, edit] of edits) state.edits[id] = edit;
    state.exhibits.push(...graphics);
    return response.reply;
  }
}
