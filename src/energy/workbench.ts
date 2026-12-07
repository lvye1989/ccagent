import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { energyProducts } from "./products.js";
import { calculateOfficeFields, officeTemplate } from "./template.js";
import { exportEnergyProposal, extractEnergySource, rasterizeEnergyPdf } from "./documents.js";
import { calculateEnergyFinance, energyFinanceInputIds, getFinanceProposalInputs } from "./finance.js";
import { exportEnergyFinance } from "./finance-export.js";
import { getEnergyOutlineAnchorIds, validateEnergyOutline } from "./outline.js";
import { energyNumbers, extractLabeledFacts, extractModelFacts, graphicExhibit, normalizeEnergyValue, proposalAgentResult, readEnergyImage, stripSurveyInstructions, tableFromSelection, transcribeEnergyAudio, type EnergyAsk, type EnergyFact } from "./agent.js";
import type { EnergyImage, EnergyOption, EnergyParagraph, EnergyProduct, EnergySnapshot, EnergySource, EnergyState } from "./types.js";

const MAX_UPLOAD = 16 * 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
export const ENERGY_REQUEST_LIMIT = Math.ceil(MAX_UPLOAD / 3) * 4 + 1024 * 1024;
export const ENERGY_DRAFT_LIMIT = 1024 * 1024;
const sourceLimit = 60;
const exhibitLimit = 160;
const imageMime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" } as const;
const audioMime: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".mp4": "audio/mp4", ".webm": "audio/webm", ".ogg": "audio/ogg", ".flac": "audio/flac" };
const documentMime: Record<string, string> = { ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".doc": "application/msword", ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };

type Body = Record<string, unknown>;
type StoredEnergy = { state: EnergyState; evidence: Record<string, string>; provenance: Record<string, string> };
type SourceUpload = { name: string; mimeType: string; bytes: Buffer; extension: string; kind: EnergySource["kind"] };
type Context = { ask?: EnergyAsk; signal: AbortSignal; assertCurrent: () => Promise<void> };

export class EnergyError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "ENERGY_REQUEST") { super(message); }
}

const fieldById = new Map(officeTemplate.fields.map(field => [field.id, field]));
const calculated = calculateOfficeFields({});
const importFields = officeTemplate.fields.filter(field => !Object.hasOwn(calculated, field.id));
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
  return state.edits[paragraph.id] ?? paragraph.parts.map(part => typeof part === "string" ? part : state.values[part.field] || `【${fieldById.get(part.field)?.label || part.field}】`).join("");
}

export class EnergyWorkbench {
  private readonly folder: string;
  private readonly file: string;

  constructor(accountHome: string, private readonly workspace: string, private readonly webRoot: string) {
    const normalized = process.platform === "win32" ? path.resolve(workspace).toLowerCase() : path.resolve(workspace);
    this.folder = path.join(accountHome, "energy-proposals", createHash("sha256").update(normalized).digest("hex"));
    this.file = path.join(this.folder, "office.json");
  }

  private async read(): Promise<StoredEnergy> {
    try { return JSON.parse(await readFile(this.file, "utf8")) as StoredEnergy; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new EnergyError("方案草稿无法读取，请检查账户目录。", 500, "ENERGY_STORAGE");
      return { state: { revision: 0, values: {}, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null }, evidence: {}, provenance: {} };
    }
  }

  private snapshot(state: EnergyState): EnergySnapshot {
    return { template: officeTemplate, state, ...evaluateEnergy(state.values, state.financeValues), products: energyProducts };
  }

  async view(): Promise<EnergySnapshot> { return this.snapshot((await this.read()).state); }

  calculate(body: Body) {
    const values = checkedMap(body.values, fieldById, "字段", 3000);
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
      for (const key of new Set([...Object.keys(values), ...Object.keys(state.values)])) {
        if (values[key] === state.values[key]) continue;
        state.savedAt = null;
        if (values[key]?.trim()) provenance[key] = "手动填写";
        else delete provenance[key];
      }
      state.values = values;
    }
    if (body.edits !== undefined) {
      const anchors = new Map([...paragraphById.keys(), ...(state.outline?.added ?? []).map(heading => heading.id)].map(id => [id, true]));
      const edits = checkedMap(body.edits, anchors, "段落", 6000);
      if (differentValues(edits, state.edits)) state.savedAt = null;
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
    this.draftInput(stored, body);
    const staged = new Map<string, Buffer>();
    switch (action) {
      case "save": if (body.confirm === true) state.savedAt = new Date().toISOString(); break;
      case "import": await this.import(stored, checkedUploads(body.files, false), ctx); break;
      case "media": {
        const after = anchor(state, body.after);
        for (const file of checkedUploads(body.files, true)) state.exhibits.push(this.image(after, path.parse(file.name).name, file.mimeType as EnergyImage["mimeType"], file.bytes, staged));
        state.savedAt = null;
        break;
      }
      case "visualize": await this.visualize(state, body, ctx); break;
      case "chat": await this.chat(stored, body, ctx, staged); break;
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
    return this.snapshot(state);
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

  private async extract(file: SourceUpload, signal: AbortSignal): Promise<string> {
    if (file.kind === "audio") return transcribeEnergyAudio(file, signal);
    if (file.kind === "image") return readEnergyImage(file.bytes, file.extension === ".png" ? ".png" : ".jpg", this.workspace, signal);
    if (file.extension !== ".pdf") return extractEnergySource(file, signal);
    const text = await extractEnergySource(file, signal).catch(() => "");
    if (text.trim().length > 40) return text;
    const pages = await rasterizeEnergyPdf(file.bytes, signal);
    const result = [];
    for (const [index, page] of pages.entries()) result.push(`第 ${index + 1} 页\n${await readEnergyImage(page, ".png", this.workspace, signal)}`);
    return result.join("\n\n");
  }

  private recordFacts(stored: StoredEnergy, facts: EnergyFact[], source: string): number {
    const { state, provenance } = stored;
    let applied = 0;
    for (const { field, value } of facts) {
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

  private async import(stored: StoredEnergy, files: SourceUpload[], ctx: Context): Promise<void> {
    const { state, evidence } = stored;
    if (state.sources.length + files.length > sourceLimit) throw new EnergyError("当前方案可保留最多 60 份调研资料。");
    appendMessage(state, "user", `导入调研资料：${files.map(file => file.name).join("、")}`);
    let filled = 0;
    const outcomes: EnergySource[] = [];
    for (const file of files) {
      ctx.signal.throwIfAborted();
      const id = createHash("sha256").update(file.bytes).digest("hex");
      const prior = state.sources.find(item => item.id === id);
      if (prior?.status === "processed" && !prior.detail) continue;
      const source: EnergySource = { id, name: file.name, kind: file.kind, status: "processed" };
      try {
        const text = stripSurveyInstructions(await this.extract(file, ctx.signal)).trim();
        if (!text) throw new EnergyError("未找到已填写的调研内容，请填写后重新上传。");
        const bounded = text.slice(0, 60_000);
        evidence[id] = bounded;
        const facts: EnergyFact[] = extractLabeledFacts(bounded, importFields);
        if (ctx.ask) {
          for (let cursor = 0; cursor < bounded.length; cursor += 17_000) {
            try { facts.push(...await extractModelFacts(ctx.ask, bounded.slice(Math.max(0, cursor - 400), cursor + 17_000), importFields)); }
            catch { source.detail = "部分内容未完成模型提取，可重新导入补充。"; break; }
          }
        } else if (!facts.length) source.detail = "未找到已填写的标准字段，可配置主模型后重新提取。";
        filled += this.recordFacts(stored, facts, file.name);
        if (text.length > bounded.length) source.detail = "已处理前 60,000 字。其余内容可分段上传。";
      } catch (error) {
        ctx.signal.throwIfAborted();
        source.status = "failed";
        source.detail = error instanceof EnergyError || (error instanceof Error && /^(?:音频|语音|未读取|No Qwen|PDF|Word|文字|文档)/.test(error.message)) ? (error as Error).message.slice(0, 250) : "文件暂时无法提取，请检查辅助服务或文件格式。";
      }
      outcomes.push(source);
      state.sources = [...state.sources.filter(item => item.id !== id), source];
    }
    const conflicts = state.conflicts.filter(item => item.resolved === undefined).length;
    const details = outcomes.filter(item => item.detail).map(item => `${item.name}：${item.detail}`);
    appendMessage(state, "assistant", [outcomes.length ? `已填入 ${filled} 项。${conflicts ? `有 ${conflicts} 项资料存在不同记录，请选择采用值。` : ""}` : "这些资料已导入。", ...details].join("\n"));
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

  private async chat(stored: StoredEnergy, body: Body, ctx: Context, staged: Map<string, Buffer>): Promise<void> {
    const { state, evidence, provenance } = stored;
    const message = checkedText(body.message, "对话内容", 8000);
    const availableAnchors = getEnergyOutlineAnchorIds(officeTemplate, state.outline);
    const selected = typeof body.after === "string" && availableAnchors.has(body.after) ? body.after : undefined;
    const catalog = energyProducts.map(({ id, type, parameters, usage }: EnergyProduct) => ({ id, type, parameters, usage }));
    const documents = state.sources.slice(-8).reverse().map(source => ({ name: source.name, text: evidence[source.id]?.slice(0, 4500) })).filter(source => source.text);
    const { calculations, linkedValues } = evaluateEnergy(state.values, state.financeValues);
    const values = { ...state.values, ...linkedValues };
    const display = { ...state, values };
    const draft = paragraphs.filter(paragraph => availableAnchors.has(paragraph.id)).map(paragraph => ({ id: paragraph.id, text: paragraphText(paragraph, display) }));
    const response = proposalAgentResult.parse(await this.askRequired(ctx)(
      "你是政府办公楼合同能源管理方案助手。按请求修改方案，输出 {reply,fields:[{id,value}],paragraphs:[{id,text}],products:[{after,productId}],graphics:[{after,kind,title,columns,rows}]}。只使用已提供的资料、项目数据、已计算结果和产品库得到事实。没有依据的工程量、法规条款、单价、节能效益请留空或提出核实项。不要把可用字段空白改成估计值。优先填字段；改文字时只返回有修改的原段落 ID 和替换后完整文本，保留其中【待填】标记或明确填写建议。若用户只问问题，返回回复及空修改。产品仅使用库 ID，图表使用已存在的数字。",
      { request: message, selected, recent: state.messages.slice(-8), fields: officeTemplate.fields.map(field => [field.id, field.label, field.unit, values[field.id]]), paragraphs: draft,
        calculations: Object.entries(calculations).filter(([, value]) => value.value !== null), products: catalog, documents }, 6500,
    ));
    const calculatedValues = Object.values(calculations).flatMap(result => result.value === null ? [] : [result.value]);
    const graphicEvidence = [message, ...Object.values(values), ...documents.map(document => document.text), ...calculatedValues, ...draft.map(item => item.text)].join("\n");
    const numericEvidence = energyNumbers(graphicEvidence);
    const fields = response.fields.map(field => {
      const definition = fieldById.get(field.id);
      if (!definition) throw new EnergyError("模型返回了无法定位的方案字段，请重试。");
      const value = field.value ? normalizeEnergyValue(field.value, definition) : "";
      if (value === undefined || (definition.unit && value && [...energyNumbers(value)].some(number => !numericEvidence.has(number)))) throw new EnergyError(`「${definition.label}」缺少可核验数值，请在对话或资料中提供。`);
      return { id: field.id, value };
    });
    for (const paragraph of response.paragraphs) if (!paragraphById.has(paragraph.id) || !availableAnchors.has(paragraph.id)) throw new EnergyError("模型返回了无法定位的段落，请重试。");
    const graphics = response.graphics.map(graphic => graphicExhibit(graphic.kind, anchor(state, graphic.after), graphic, graphicEvidence));
    for (const product of response.products) await this.addProduct(state, anchor(state, product.after), product.productId, staged);
    if (response.fields.length || response.paragraphs.length || graphics.length) state.savedAt = null;
    for (const field of fields) {
      state.values[field.id] = field.value;
      provenance[field.id] = "对话修改";
    }
    for (const paragraph of response.paragraphs) state.edits[paragraph.id] = paragraph.text;
    state.exhibits.push(...graphics);
    appendMessage(state, "user", message);
    appendMessage(state, "assistant", response.reply);
  }
}
