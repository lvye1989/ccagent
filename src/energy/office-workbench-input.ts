import type { StoredEnergy } from "./office-draft-migration.js";
import { validateEnergyOutline } from "./outline.js";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { officeTemplate } from "./template.js";
import { energyFinanceInputIds } from "./finance.js";
import { EnergyError } from "./energy-error.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { annualBillUsageAliases } from "./office-fields.js";
import { searchOfficeSurvey } from "./office-survey-search.js";
import { getEnergyOutlineAnchorIds } from "./outline.js";
import { type EnergyAsk } from "./agent.js";
import type { EnergyChatProgress, EnergyImportProgress, EnergyMessageLink, EnergyParagraphEdit, EnergyParagraphPart, EnergySource, EnergyState } from "./types.js";

const MAX_UPLOAD = 16 * 1024 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
export const ENERGY_REQUEST_LIMIT = Math.ceil(MAX_UPLOAD / 3) * 4 + 1024 * 1024;
export const ENERGY_DRAFT_LIMIT = 1024 * 1024;
export const ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS = 10 * 60 * 1000;
export const ENERGY_IMPORT_REQUEST_TIMEOUT_MS = ENERGY_LOCAL_IMPORT_MODEL_TIMEOUT_MS + 120_000;
export const sourceLimit = 60;

export const exhibitLimit = 160;
const imageMime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" } as const;
const audioMime: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".mp4": "audio/mp4", ".webm": "audio/webm", ".ogg": "audio/ogg", ".flac": "audio/flac" };
const documentMime: Record<string, string> = { ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".doc": "application/msword", ".pdf": "application/pdf", ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv", ".json": "application/json", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };

export type Body = Record<string, unknown>;
export type SourceUpload = { name: string; mimeType: string; bytes: Buffer; extension: string; kind: EnergySource["kind"] };
type ImportModel = { label: string; local: boolean; timeoutMs: number; ask: (signal: AbortSignal) => EnergyAsk };
export type Context = {
  actor?: string;
  ask?: EnergyAsk;
  importModel?: ImportModel;
  model?: string;
  surveySearch?: typeof searchOfficeSurvey;
  signal: AbortSignal;
  assertCurrent: () => Promise<void>;
  officeToolRoute?: import("./office-chat-intent.js").OfficeToolRoute;
<<<<<<< HEAD
  routeRunId?: string;
=======
  actor?: string;
>>>>>>> 0f0d86f3fa3aa8a88a840056ea3a2f7c96c18f06
  measurementProjectOnly?: boolean;
  commitMeasurement?: <T>(commit: () => Promise<T>) => Promise<T>;
};
export type ProjectRainfallOffer = { locality: string; token: string };
export type ImportProgressUpdate = (progress: Partial<Omit<EnergyImportProgress, "updatedAt" | "startedAt">>) => void;
export type ChatProgressUpdate = (progress: Partial<Omit<EnergyChatProgress, "mode" | "updatedAt" | "startedAt">>) => void;
export const progressId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;

export { EnergyError } from "./energy-error.js";

export const fieldById = new Map(officeTemplate.fields.map(field => [field.id, field]));
export const importFields = officeTemplate.fields.filter(field => field.classification === "input");

export const surveyWritableFields = new Map(officeSurveyFields.map(field => [field.id, field]));
export const surveyInputIds = new Set([...surveyWritableFields.keys(), ...annualBillUsageAliases.keys()]);
export const paragraphs = officeTemplate.blocks.flatMap(block => block.kind === "paragraph" ? [block] : block.rows.flat(2));
const paragraphById = new Map(paragraphs.map(paragraph => [paragraph.id, paragraph]));
export const financeFields = new Map([...energyFinanceInputIds].map(id => [id, true]));
export const publicFormulaIds = ["baselineYearUsed", "baselineElectricity", "baselineWater", "baselineHeat", "baselineElectricityCost",
  "baselineWaterCost", "historyElectricityKwhAverage", "historyWaterM3Average", "solarAnnualElectricityUsedKwh"];

export function retiredProjectMode(): never {
  throw new EnergyError("按项目生成方案已停用。", 410, "ENERGY_PROJECT_RETIRED");
}

export function surveyValues(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).filter(([id]) => surveyInputIds.has(id)));
}

export function checkedText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw new EnergyError(`${label}无效。`);
  return value.trim();
}

export function checkedMap(value: unknown, keys: ReadonlyMap<string, unknown>, label: string, max: number): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new EnergyError(`${label}格式无效。`);
  const entries = Object.entries(value);
  if (entries.some(([key, item]) => !keys.has(key) || typeof item !== "string" || item.length > max || item.includes("\0"))) throw new EnergyError(`${label}包含无效字段。`);
  return Object.fromEntries(entries);
}

export function checkedEdits(value: unknown, outline: EnergyState["outline"], paragraphs = paragraphById): EnergyState["edits"] {
  function invalid(): never { throw new EnergyError("段落编辑格式无效，或包含不属于该段落的数据字段。", 400, "ENERGY_EDIT"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const custom = new Set(outline?.added.map(heading => heading.id));
  return Object.fromEntries(Object.entries(value).map(([id, edit]): [string, EnergyParagraphEdit] => {
    const paragraph = paragraphs.get(id);
    if (paragraph?.fixedText || !paragraph && !custom.has(id)) invalid();
    if (typeof edit === "string") {
      if (edit.length > 6000 || edit.includes("\0")) invalid();
      return [id, edit];
    }
    if (!paragraph || /^h[1-3]$/.test(paragraph.style) || !Array.isArray(edit) || edit.length > 6000) invalid();
    const allowed = new Map<string, number>();
    for (const part of paragraph.parts) {
      if (typeof part !== "string") allowed.set(part.field, (allowed.get(part.field) ?? 0) + 1);
    }
    // Existing project notes can include formula links absent from the blank template.
    for (const field of paragraph.optionalLinkedFields ?? []) {
      if (!allowed.has(field)) allowed.set(field, 1);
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

export function validateProposalInputs(values: Record<string, string>, previous: Record<string, string>) {
  for (const [id, value] of Object.entries(values)) {
    const field = fieldById.get(id);
    if (field?.classification === "calculated" && value !== previous[id]) {
      throw new EnergyError(`「${field.label}」是自动计算项，请修改该项所需的输入数据。`, 400, "ENERGY_CALCULATED_FIELD");
    }
  }
}

export function anchor(state: EnergyState, value: unknown): string {
  if (typeof value !== "string" || !getEnergyOutlineAnchorIds(officeTemplate, state.outline).has(value)) throw new EnergyError("请选择方案中的插入位置。");
  return value;
}

export function differentValues(a: Record<string, string>, b: Record<string, string>): boolean {
  return Object.keys(a).length !== Object.keys(b).length || Object.entries(a).some(([id, text]) => text !== b[id]);
}

export function equivalent(a: string, b: string): boolean {
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  return normalize(a) === normalize(b) || (!Number.isNaN(Number(a)) && Number(a) === Number(b));
}

export function checkedUploads(value: unknown, picturesOnly: boolean): SourceUpload[] {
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

export function appendMessage(state: EnergyState, role: "user" | "assistant", text: string, links?: EnergyMessageLink[], administratorOnly = false): void {
  state.messages.push({ id: randomUUID(), role, text, ...(links?.length ? { links } : {}), administratorOnly });
  state.messages = state.messages.slice(-100);
}

export function energyWorkspaceFolder(accountHome: string, workspace: string, taskId?: string) {
  const normalized = process.platform === "win32" ? path.resolve(workspace).toLowerCase() : path.resolve(workspace);
  const scope = taskId ? normalized + "\0" + taskId : normalized;
  // Keep task directories the same depth as legacy drafts for Windows temp file paths.
  return path.join(accountHome, "energy-proposals", createHash("sha256").update(scope).digest("hex"));
}

export function checkRevision(value: unknown, current: number): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value !== current) throw new EnergyError("方案已在其他页面更新，请加载最新版本后重试。", 409, "ENERGY_REVISION");
}

export function setValues(stored: StoredEnergy, values: Record<string, string>): void {
  const { state, provenance } = stored;
  validateProposalInputs(values, state.values);
  for (const key of new Set([...Object.keys(values), ...Object.keys(state.values)])) {
    if (values[key] === state.values[key]) continue;
    state.savedAt = null;
    if (values[key]?.trim()) provenance[key] = "手动填写";
    else delete provenance[key];
  }
  state.values = values;
}

export function draftInput(stored: StoredEnergy, body: Body): void {
  const { state } = stored;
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
  if (body.values !== undefined) setValues(stored, checkedMap(body.values, fieldById, "字段", 3000));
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
