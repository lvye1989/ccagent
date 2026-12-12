import { createHash, randomUUID } from "node:crypto";
import { rasterizeEnergyPdf } from "./documents.js";
import { extractEnergySource, extractEnergySourceContent, type EnergySourceContent } from "./sourceDocuments.js";
import { locateAuditReportSections, readAuditPdfMarkdown, type AuditReportSection } from "./audit-report-input.js";
import { EnergyError } from "./energy-error.js";
import { OfficeLibrary, officeLibraryId } from "./office-library.js";
import { extractOfficeLibraryDocument } from "./office-library-extract.js";
import { OfficeSurveyStaging, type StagedOfficeSurvey } from "./office-survey-staging.js";
import { currentOfficeFieldId, type StoredEnergy } from "./office-draft-migration.js";
import { extractLabeledFacts, extractModelSurvey, extractOfficeSurveyFacts, readEnergyImage, stripSurveyInstructions, surveyNotesFromText, transcribeEnergyAudio, type EnergyFact } from "./agent.js";
import type { EnergyOption, EnergySource } from "./types.js";
import { fieldById, importFields, type SourceUpload, type Context, equivalent, type Body, appendMessage, type ImportProgressUpdate, sourceLimit } from "./office-workbench-input.js";

const surveyEvidenceLimit = 60_000;
const surveyModelChunkSize = 17_000;
const auditReportName = /(?:能源|能耗|用能)审计|节能诊断|energy[ _-]*audit/iu;

function surveyModelChunks(text: string, heading?: string) {
  const chunks: { text: string; heading?: string }[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + surveyModelChunkSize);
    if (heading && end < text.length) {
      const lineEnd = text.lastIndexOf("\n", end);
      if (lineEnd > start + surveyModelChunkSize / 2) end = lineEnd + 1;
    }
    chunks.push({ text: text.slice(Math.max(0, start - 400), end), heading });
    start = end;
  }
  return chunks;
}

function boundAuditSections(sections: AuditReportSection[]) {
  const budget = Math.max(0, Math.floor((surveyEvidenceLimit - 2 * sections.length) / sections.length));
  let remaining = sections.reduce((total, { markdown }) => total + Math.max(0, budget - markdown.length), 0);
  return sections.map(section => {
    const additional = Math.min(remaining, Math.max(0, section.markdown.length - budget));
    remaining -= additional;
    return { ...section, markdown: section.markdown.slice(0, budget + additional) };
  });
}

export function factsAtLibrarySection(text: string) {
  const labelKey = (label: string) => label.normalize("NFKC").replace(/\s/gu, "");
  const surveyRows = text.split(/\r?\n/u).filter(line => {
    const columns = line.split("\t");
    const field = columns.length === 5 ? fieldById.get(columns[4]!) : undefined;
    return field?.classification === "input" && labelKey(columns[0]!) === labelKey(field.label);
  });
  return [...extractLabeledFacts(text, importFields), ...extractOfficeSurveyFacts(surveyRows.join("\n"), importFields).facts];
}

export class OfficeSurveyImport {
  constructor(private readonly workspace: string, private readonly surveyStaging: OfficeSurveyStaging,
    private readonly library: OfficeLibrary) {}

  async structuredSurvey(stored: StoredEnergy, id: string): Promise<StagedOfficeSurvey | undefined> {
    const saved = stored.surveyDocuments?.[id];
    if (saved) return saved;
    const batch = stored.surveyBatches?.[id];
    if (batch) return this.surveyStaging.readStructured(batch, id);
    const legacy = stored.evidence[id];
    if (legacy) return { facts: extractLabeledFacts(legacy, importFields), notes: surveyNotesFromText(legacy) };
  }

  async archiveLibraryFile(file: SourceUpload, ctx: Context) {
    const existing = await this.library.get(officeLibraryId(file.bytes));
    if (existing?.sectionCount && !existing.warnings?.length) return existing;
    const result = await extractOfficeLibraryDocument(file, ctx.signal, {
      ocr: async (pages, signal, extension = ".png") => {
        const text: string[] = [];
        for (const page of pages) {
          signal.throwIfAborted();
          text.push(await readEnergyImage(page, extension, this.workspace, signal));
        }
        return text;
      },
    });
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    return this.library.add({ ...file, ...result, matchFields: text => [...new Set(factsAtLibrarySection(text).map(fact => fact.field))] }, ctx.signal);
  }

  private async extract(file: SourceUpload, signal: AbortSignal): Promise<EnergySourceContent> {
    if (file.kind === "audio") return { text: await transcribeEnergyAudio(file, signal) };
    if (file.kind === "image") return { text: await readEnergyImage(file.bytes, file.extension === ".png" ? ".png" : ".jpg", this.workspace, signal) };
    if (file.extension !== ".pdf") return extractEnergySourceContent(file, signal);
    const readText = async () => {
      const text = await extractEnergySource(file, signal).catch(() => "");
      signal.throwIfAborted();
      return text;
    };
    const plain = auditReportName.test(file.name) ? undefined : await readText();
    if (plain && plain.trim().length > 40 && !auditReportName.test(plain.slice(0, 4_500)) && !locateAuditReportSections(plain).length) {
      return { text: plain };
    }
    const markdown = await readAuditPdfMarkdown(file.bytes, signal);
    if (markdown) return { text: markdown };
    const text = plain ?? await readText();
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

  resolve(stored: StoredEnergy, body: Body): void {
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

  async import(stored: StoredEnergy, files: SourceUpload[], batch: string, ctx: Context, progress: ImportProgressUpdate, archive: boolean): Promise<void> {
    const { state } = stored;
    const surveyBatches = stored.surveyBatches ??= {};
    const surveyDocuments = stored.surveyDocuments ??= {};
    if (state.sources.length + files.length > sourceLimit) throw new EnergyError("当前方案可保留最多 60 份调研资料。");
    appendMessage(state, "user", `导入调研资料：${files.map(file => file.name).join("、")}`);
    let filled = 0;
    let modelBudget: AbortSignal | undefined;
    let ask = ctx.ask;
    const outcomes: EnergySource[] = [];
    const archiveMessages: string[] = [];
    for (const [index, file] of files.entries()) {
      ctx.signal.throwIfAborted();
      progress({ phase: "reading", fileIndex: index + 1, fileName: file.name, completedFiles: index,
        model: undefined, modelLocal: undefined, modelTimeoutMs: undefined, chunksDone: undefined, chunksTotal: undefined });
      const id = createHash("sha256").update(file.bytes).digest("hex");
      let archivedToLibrary = false;
      if (archive) {
        try {
          const item = await this.archiveLibraryFile(file, ctx);
          archivedToLibrary = true;
          archiveMessages.push(`${file.name}已导入数据检索。${item.warnings?.length ? ` ${item.warnings.join(" ")}` : ""}`);
        } catch (error) {
          ctx.signal.throwIfAborted();
          if (typeof (error as { status?: unknown })?.status === "number") throw error;
          archiveMessages.push(`${file.name}暂未归档，调研提取继续进行。`);
        }
      }
      const prior = state.sources.find(item => item.id === id);
      const cached = prior?.status === "processed" && !prior.detail ? await this.structuredSurvey(stored, id) : undefined;
      if (prior && cached) {
        surveyDocuments[id] = cached;
        if (!surveyBatches[id]) {
          await this.surveyStaging.writeStructured(batch, id, cached);
          surveyBatches[id] = batch;
        }
        if (archivedToLibrary) prior.archivedToLibrary = true;
        else if (!archive && prior.archivedToLibrary && !await this.library.get(id)) delete prior.archivedToLibrary;
        const missing = cached.facts.filter(fact => !state.values[currentOfficeFieldId(fact.field)]?.trim());
        filled += this.recordFacts(stored, missing, prior.name);
        progress({ completedFiles: index + 1, filled });
        continue;
      }
      const source: EnergySource = { id, name: file.name, kind: file.kind, status: "processed", ...(archivedToLibrary ? { archivedToLibrary: true } : {}) };
      try {
        const { text: extracted, officeSurveyText } = await this.extract(file, ctx.signal);
        const officeSurvey = officeSurveyText !== undefined;
        const text = officeSurveyText ?? stripSurveyInstructions(extracted).trim();
        if (!text) throw new EnergyError("未找到已填写的调研内容，请填写后重新上传。");
        const auditSections = !officeSurvey && (file.extension === ".pdf" || file.extension === ".md")
          ? locateAuditReportSections(text, { knownAudit: auditReportName.test(file.name) }) : [];
        const boundedAudit = auditSections.length ? boundAuditSections(auditSections) : [];
        const auditText = boundedAudit.map(section => section.markdown).join("\n\n");
        await this.surveyStaging.writeText(batch, id, officeSurvey ? text : auditText || text.slice(0, surveyEvidenceLimit));
        const bounded = await this.surveyStaging.readText(batch, id);
        const { facts, skipped = 0 } = officeSurvey ? extractOfficeSurveyFacts(bounded, importFields)
          : { facts: auditSections.length ? [] : extractLabeledFacts(bounded, importFields) };
        const notes: string[] = [];
        const details: string[] = [];
        const model = ctx.importModel;
        if (!officeSurvey && model && !modelBudget) {
          modelBudget = AbortSignal.timeout(model.timeoutMs);
          ask = model.ask(AbortSignal.any([ctx.signal, modelBudget]));
        }
        const chunks = boundedAudit.length ? boundedAudit.flatMap(section => surveyModelChunks(section.markdown, section.heading))
          : !officeSurvey && ask ? surveyModelChunks(bounded) : [];
        let completedChunks = 0;
        if (officeSurvey) {
          if (!facts.length) throw new EnergyError("未找到可回填的字段，请核对表中的数据项、填写值和单位。旧版表格还需核对字段编号。");
          if (skipped) details.push(`已跳过 ${skipped} 条无法匹配字段或核对值和单位的记录。`);
        } else if (ask) {
          const chunksTotal = chunks.length;
          for (const chunk of chunks) {
            if (modelBudget?.aborted) break;
            progress({ phase: "model", model: model?.label, modelLocal: model?.local, modelTimeoutMs: model?.timeoutMs,
              chunksDone: completedChunks, chunksTotal });
            try {
              const result = await extractModelSurvey(ask, chunk.text, importFields, chunk.heading);
              facts.push(...result.facts);
              notes.push(...result.notes);
              progress({ chunksDone: ++completedChunks });
            } catch {
              ctx.signal.throwIfAborted();
              if (!modelBudget?.aborted) details.push("部分内容未完成模型提取，已保留可识别的资料。");
              break;
            }
          }
          if (modelBudget?.aborted) details.push("模型提取超时，已保留可识别的资料。");
        }
        if (boundedAudit.length) {
          for (const chunk of chunks.slice(completedChunks)) facts.push(...extractLabeledFacts(chunk.text, importFields, chunk.heading));
          if (ask && completedChunks === chunks.length && !facts.length) details.push("模型未提取到带可核验原文的审计字段。");
          if (boundedAudit.some((section, index) => section.markdown.length < auditSections[index]!.markdown.length)) {
            details.push("审计报告的部分章节超过提取字数上限，可将这些章节单独上传。");
          }
        } else if (text.length > bounded.length) details.push("已处理前 60,000 字。其余内容可分段上传。");
        if (!officeSurvey && !ask && !facts.length) details.push("未找到已填写的标准字段，可配置主模型后重新提取。");
        ctx.signal.throwIfAborted();
        const data = { facts: [...new Map(facts.map(fact => [JSON.stringify(fact), fact])).values()],
          notes: officeSurvey ? [] : [...new Set(notes.length ? notes : surveyNotesFromText(bounded))].slice(0, 48) };
        await this.surveyStaging.writeStructured(batch, id, data);
        surveyDocuments[id] = data;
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
    appendMessage(state, "assistant", [outcomes.length || filled ? `已填入 ${filled} 项。${conflicts ? `有 ${conflicts} 项资料存在不同记录，请选择采用值。` : ""}` : "这些资料已导入。", ...details, ...archiveMessages].join("\n"));
  }

  async loadSurvey(stored: StoredEnergy, excluded: ReadonlySet<string> = new Set()): Promise<Record<string, StagedOfficeSurvey>> {
    return Object.fromEntries((await Promise.all(stored.state.sources.filter(source => source.status === "processed" && !excluded.has(source.id)).map(async ({ id }) => {
      const batch = stored.surveyBatches?.[id];
      if (batch) {
        const data = await this.surveyStaging.readStructured(batch, id);
        if (data) return [id, data] as const;
        throw new EnergyError("调研资料未找到，请重新上传对应文件。", 409, "ENERGY_SURVEY_MISSING");
      }
      const legacy = stored.evidence[id];
      if (legacy) return [id, { facts: extractLabeledFacts(legacy, importFields), notes: surveyNotesFromText(legacy) }] as const;
    }))).flatMap(item => item ? [item] : []));
  }

}
