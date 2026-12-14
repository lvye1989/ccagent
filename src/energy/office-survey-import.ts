import { createHash, randomUUID } from "node:crypto";
import { rasterizeEnergyPdf } from "./documents.js";
import { extractEnergySource, extractEnergySourceContent, type EnergySourceContent } from "./sourceDocuments.js";
import { locateAuditReportSections, readAuditPdfMarkdown, type AuditReportSection } from "./audit-report-input.js";
import { EnergyError } from "./energy-error.js";
import { OfficeLibrary, officeLibraryId } from "./office-library.js";
import { extractOfficeLibraryDocument } from "./office-library-extract.js";
import { OfficeSurveyStaging, type OfficeSurveyChunk, type StagedOfficeSurvey } from "./office-survey-staging.js";
import { currentOfficeFieldId, type StoredEnergy } from "./office-draft-migration.js";
import { extractLabeledFacts, extractModelSurvey, extractOfficeSurveyFacts, readEnergyImage, stripSurveyInstructions, surveyNotesFromText, transcribeEnergyAudio, type EnergyFact } from "./agent.js";
import { adjudicateSurveyConflict, type SurveyEvidenceKind } from "./office-survey-conflict.js";
import { surveyInputCompleteness } from "./office-survey-completeness.js";
import { surveyEvidenceGradeRank } from "./survey-evidence-metadata.js";
import type { EnergyConflict, EnergyOption, EnergySource } from "./types.js";
import { fieldById, importFields, type SourceUpload, type Context, equivalent, type Body, appendMessage, type ImportProgressUpdate, sourceLimit } from "./office-workbench-input.js";

const surveyEvidenceLimit = 60_000;
const surveyModelChunkSize = 17_000;
const auditReportName = /(?:能源|能耗|用能)审计|节能诊断|energy[ _-]*audit/iu;
const extractorVersion = 1;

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

function documentModelChunks(text: string) {
  const starts = [...text.matchAll(/^(?:#{1,6}[ \t]+[^\r\n]+|工作表[：:][^\r\n]+|第[一二三四五六七八九十\d]+[章节][ \t：:].{1,80})$/gmu)];
  if (!starts.length) return surveyModelChunks(text);
  const first = starts[0]!.index;
  const preface = text.slice(0, first).trim();
  return [...(preface ? surveyModelChunks(preface) : []), ...starts.flatMap((heading, index) =>
    surveyModelChunks(text.slice(heading.index, starts[index + 1]?.index).trim(), undefined),
  )];
}

function sourceFieldFacts(facts: readonly EnergyFact[], text: string, id: string, fallbackKind?: SurveyEvidenceKind): EnergyFact[] {
  function label(names: string) {
    const matches = [...text.matchAll(new RegExp(`^\\s*(?:${names})[：:\\t][ \\t]*([^\\r\\n\\t]{1,200})`, "gmu"))]
      .map(([, value]) => value!.trim());
    const values = [...new Set(matches)];
    return values.length === 1 ? values[0] : undefined;
  }
  const types: Record<string, SurveyEvidenceKind> = { "计量台账": "meter", "原始表计记录": "meter", "能源账单": "meter",
    "能源审计报告": "audit", "现场调研表": "survey", "调研表": "survey", "估算资料": "estimate" };
  const stated = label("资料类型|证据类型");
  const kind = stated ? types[stated] : fallbackKind;
  const scope = label("计量边界|统计边界|核算边界");
  const periodStart = label("统计期开始日期|计量开始日期|账期开始日期");
  const periodEnd = label("统计期结束日期|计量结束日期|账期结束日期");
  const recordedOn = label("记录日期|出具日期");
  return facts.map(fact => {
    const unit = fieldById.get(fact.field)?.unit;
    const evidence = fact.evidence;
    if (!kind || !evidence) return fact;
    const classified = { ...evidence, sourceKind: kind };
    if (!scope || !periodStart || !periodEnd || !unit ||
      (evidence.grade !== "direct_quote" && evidence.grade !== "table_location")) return { ...fact, evidence: classified };
    return { ...fact, evidence: { ...classified, sourceClassification: {
      kind, sourceId: id, reference: evidence.locator ?? fact.reference ?? evidence.quote, scope, periodStart, periodEnd, unit, recordedOn,
    } } };
  });
}

function bestFacts(facts: EnergyFact[]) {
  const byValue = new Map<string, EnergyFact>();
  for (const fact of facts) {
    const key = `${fact.field}\0${fact.value}`;
    const previous = byValue.get(key);
    const rank = (item?: EnergyFact) => item?.evidence ? surveyEvidenceGradeRank[item.evidence.grade] : 0;
    if (!previous || rank(fact) > rank(previous)) byValue.set(key, fact);
  }
  return [...byValue.values()];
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
    if (legacy) return { facts: extractLabeledFacts(legacy, importFields, undefined, true), notes: surveyNotesFromText(legacy) };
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

  private recordFacts(stored: StoredEnergy, facts: EnergyFact[], incoming: EnergySource, revisionOf?: EnergySource): number {
    const { state, provenance } = stored;
    const selections = stored.surveyFieldSelections ??= {};
    let applied = 0;
    const countByField = new Map<string, number>();
    for (const fact of facts) countByField.set(fact.field, (countByField.get(fact.field) ?? 0) + 1);
    for (const { field: input, value, reference, evidence } of facts) {
      const source = reference ? `${incoming.name}（${reference}）` : incoming.name;
      const field = currentOfficeFieldId(input);
      const existing = state.values[field]?.trim();
      const selected = selections[field];
      const owned = selected && existing !== undefined && equivalent(selected.value, existing) && selected.source === provenance[field] ? selected : undefined;
      const option: EnergyOption = { value, source, sourceId: incoming.id, ...(evidence && { evidence }) };
      const apply = () => {
        state.values[field] = value;
        selections[field] = option;
        provenance[field] = source;
        state.savedAt = null;
        applied++;
      };
      if (!existing) {
        apply();
        continue;
      }
      if (equivalent(existing, value)) {
        const priorRank = owned?.evidence ? surveyEvidenceGradeRank[owned.evidence.grade] : 0;
        const nextRank = evidence ? surveyEvidenceGradeRank[evidence.grade] : 0;
        if (owned && (revisionOf && owned.sourceId === revisionOf.id || nextRank > priorRank)) {
          selections[field] = option;
          provenance[field] = source;
        }
        continue;
      }
      let conflict = state.conflicts.find(item => item.field === field && item.resolved === undefined);
      if (conflict && conflict.options.some(item => item.sourceId === incoming.id && equivalent(item.value, value))) continue;
      if (!conflict) {
        if (state.conflicts.length >= 250 || state.conflicts.some(item => item.field === field && equivalent(item.resolved ?? "", existing) &&
          item.options.some(item => item.sourceId === incoming.id && equivalent(item.value, value)))) continue;
        conflict = { id: randomUUID(), field, label: fieldById.get(field)?.label || field,
          options: [owned ?? { value: existing, source: provenance[field] || "当前方案" }] };
        state.conflicts.push(conflict);
      }
      if (conflict.options.length >= 10) continue;
      conflict.options.push(option);
      const assessed = adjudicateSurveyConflict(conflict.options.map(item => ({
        fieldId: field, value: /^[-+]?\d+(?:\.\d+)?$/u.test(item.value) ? Number(item.value) : Number.NaN, evidence: item.evidence?.sourceClassification,
      })));
      const manualProtected = state.conflicts.some(item => item !== conflict && item.field === field && equivalent(item.resolved ?? "", existing)
        && (!item.adjudication || item.adjudication.rule === "manual"));
      const canResolve = countByField.get(input) === 1 && !manualProtected && assessed.status === "resolved";
      if (assessed.status === "manual") conflict.reviewReason = assessed.reason;
      if (!canResolve) continue;
      const choice = conflict.options[assessed.selected.index]!;
      this.applyDecision(stored, conflict, choice, assessed.rule);
      if (!equivalent(choice.value, existing)) applied++;
    }
    return applied;
  }

  private applyDecision(stored: StoredEnergy, conflict: EnergyConflict, option: EnergyOption,
    rule: NonNullable<EnergyConflict["adjudication"]>["rule"]) {
    conflict.resolved = option.value;
    conflict.adjudication = { at: new Date().toISOString(), rule, sourceIds: [...new Set(conflict.options.flatMap(item => item.sourceId ?? []))] };
    delete conflict.reviewReason;
    stored.state.values[conflict.field] = option.value;
    (stored.surveyFieldSelections ??= {})[conflict.field] = option;
    stored.provenance[conflict.field] = option.source;
    stored.state.savedAt = null;
  }

  resolve(stored: StoredEnergy, body: Body): void {
    const { state } = stored;
    const conflict = state.conflicts.find(item => item.id === body.conflictId && item.resolved === undefined);
    const option = conflict?.options.find(item => item.value === body.value);
    if (!conflict || !option) throw new EnergyError("这条资料冲突已处理或选项无效。", 409);
    this.applyDecision(stored, conflict, option, "manual");
    appendMessage(state, "assistant", `已采用「${conflict.label}」：${option.value}。`);
  }

  async import(stored: StoredEnergy, files: SourceUpload[], batch: string, ctx: Context, progress: ImportProgressUpdate, archive: boolean): Promise<void> {
    const { state } = stored;
    const existingConflictCount = state.conflicts.length;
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
      if (prior?.supersededBy) {
        progress({ completedFiles: index + 1, filled });
        continue;
      }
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
        filled += this.recordFacts(stored, missing, prior);
        progress({ completedFiles: index + 1, filled });
        continue;
      }
      const source: EnergySource = { id, name: file.name, kind: file.kind, status: "processed", ...(archivedToLibrary ? { archivedToLibrary: true } : {}) };
      try {
        const { text: extracted, officeSurveyText, sectionText } = await this.extract(file, ctx.signal);
        const officeSurvey = officeSurveyText !== undefined;
        const text = officeSurveyText ?? stripSurveyInstructions(sectionText ?? extracted).trim();
        if (!text) throw new EnergyError("未找到已填写的调研内容，请填写后重新上传。");
        const auditSections = !officeSurvey && (file.extension === ".pdf" || file.extension === ".md")
          ? locateAuditReportSections(text, { knownAudit: auditReportName.test(file.name) }) : [];
        const boundedAudit = auditSections.length ? boundAuditSections(auditSections) : [];
        const auditText = boundedAudit.map(section => section.markdown).join("\n\n");
        await this.surveyStaging.writeText(batch, id, officeSurvey ? text : auditText || text.slice(0, surveyEvidenceLimit));
        const bounded = await this.surveyStaging.readText(batch, id);
        const { facts, skipped = 0 } = officeSurvey ? extractOfficeSurveyFacts(bounded, importFields, true)
          : { facts: auditSections.length ? [] : extractLabeledFacts(bounded, importFields, undefined, true) };
        const notes: string[] = [];
        const details: string[] = [];
        const model = ctx.importModel;
        if (!officeSurvey && model && !modelBudget) {
          modelBudget = AbortSignal.timeout(model.timeoutMs);
          ask = model.ask(AbortSignal.any([ctx.signal, modelBudget]));
        }
        const chunks = boundedAudit.length ? boundedAudit.flatMap(section => surveyModelChunks(section.markdown, section.heading))
          : !officeSurvey && ask ? documentModelChunks(bounded) : [];
        const preceding = state.sources.filter(item => item.id !== id && item.name === file.name && item.kind === file.kind
          && item.status === "processed" && !item.supersededBy).at(-1);
        const previous = preceding && await this.structuredSurvey(stored, preceding.id);
        const cachedChunks = new Map(previous?.chunks?.map(chunk => [chunk.fingerprint, chunk]));
        const extractedChunks: OfficeSurveyChunk[] = [];
        let reused = 0;
        let completedChunks = 0;
        if (officeSurvey) {
          if (!facts.length) throw new EnergyError("未找到可回填的字段，请核对表中的数据项、填写值和单位。旧版表格还需核对字段编号。");
          if (skipped) details.push(`已跳过 ${skipped} 条无法匹配字段或核对值和单位的记录。`);
        } else if (ask) {
          const chunksTotal = chunks.length;
          for (const chunk of chunks) {
            const fingerprint = createHash("sha256").update(JSON.stringify([extractorVersion, model?.label ?? "primary", chunk.heading, chunk.text])).digest("hex");
            let result = cachedChunks.get(fingerprint);
            if (result) reused++;
            else if (modelBudget?.aborted) break;
            progress({ phase: "model", model: model?.label, modelLocal: model?.local, modelTimeoutMs: model?.timeoutMs,
              chunksDone: completedChunks, chunksTotal });
            try {
              if (!result) result = { fingerprint, ...await extractModelSurvey(ask, chunk.text, importFields, chunk.heading, true) };
              extractedChunks.push(result);
              facts.push(...result.facts);
              notes.push(...result.notes);
              progress({ chunksDone: ++completedChunks });
            } catch {
              ctx.signal.throwIfAborted();
              if (!modelBudget?.aborted) details.push("部分内容未完成模型提取，已保留可识别的资料。");
              break;
            }
          }
          if (modelBudget?.aborted && completedChunks < chunks.length) details.push("模型提取超时，已保留可识别的资料。");
        }
        if (boundedAudit.length) {
          for (const chunk of chunks.slice(completedChunks)) facts.push(...extractLabeledFacts(chunk.text, importFields, chunk.heading, true));
          if (ask && completedChunks === chunks.length && !facts.length) details.push("模型未提取到带可核验原文的审计字段。");
          if (boundedAudit.some((section, index) => section.markdown.length < auditSections[index]!.markdown.length)) {
            details.push("审计报告的部分章节超过提取字数上限，可将这些章节单独上传。");
          }
        } else if (text.length > bounded.length) details.push("已处理前 60,000 字。其余内容可分段上传。");
        if (!officeSurvey && !ask && !facts.length) details.push("未找到已填写的标准字段，可配置主模型后重新提取。");
        ctx.signal.throwIfAborted();
        const data = { facts: sourceFieldFacts(bestFacts(facts), text, id, officeSurvey ? "survey" : auditSections.length ? "audit" : undefined),
          notes: officeSurvey ? [] : [...new Set(notes.length ? notes : surveyNotesFromText(bounded))].slice(0, 48),
          ...(extractedChunks.length && { chunks: extractedChunks }) };
        await this.surveyStaging.writeStructured(batch, id, data);
        surveyDocuments[id] = data;
        surveyBatches[id] = batch;
        delete stored.evidence[id];
        const identity = data.facts.find(fact => fact.field === "projectName" && fact.evidence?.grade !== "model_inference")?.value;
        const sameProject = identity && previous?.facts.some(fact => fact.field === "projectName" && fact.value === identity
          && fact.evidence?.grade !== "model_inference");
        const revisionOf = reused && !details.length && sameProject ? preceding : undefined;
        filled += this.recordFacts(stored, data.facts, source, revisionOf);
        const retainsPrior = previous?.facts.every(old => data.facts.some(fact => fact.field === old.field && equivalent(fact.value, old.value)) ||
          stored.surveyFieldSelections?.[old.field]?.sourceId === id);
        if (revisionOf && retainsPrior && !state.conflicts.some(conflict => conflict.resolved === undefined &&
          conflict.options.some(option => option.sourceId === id))) {
          source.revisionFamily = revisionOf.revisionFamily ?? revisionOf.id;
          revisionOf.supersededBy = id;
        }
        if (reused) archiveMessages.push(`${file.name}复用 ${reused} 个未变化的提取分段，本次重抽 ${completedChunks - reused} 个分段。`);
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
    // Only the committed import exposes conflicts to review. Later imports preserve this first disposition.
    if (state.conflicts.length > existingConflictCount) {
      const at = new Date().toISOString();
      for (const conflict of state.conflicts.slice(existingConflictCount)) {
        conflict.firstDisposition = { at, kind: conflict.resolved === undefined ? "manual_queue" : "automatic" };
      }
    }
    const conflicts = state.conflicts.filter(item => item.resolved === undefined).length;
    const details = outcomes.filter(item => item.detail).map(item => `${item.name}：${item.detail}`);
    const summary = surveyInputCompleteness(stored).report;
    const readiness = summary.status === "ready" ? "正式报告的必备输入已齐备。"
      : summary.status === "provisional" ? "报告可试算，默认值及未核依据请在调研核验中复核。" : "正式报告尚有必备输入待补齐，请查看调研核验清单。";
    appendMessage(state, "assistant", [outcomes.length || filled ? `已填入 ${filled} 项。${conflicts ? `有 ${conflicts} 项资料存在不同记录，请选择采用值。` : ""}` : "这些资料已导入。",
      readiness, ...details, ...archiveMessages].join("\n"));
  }

  async loadSurvey(stored: StoredEnergy, excluded: ReadonlySet<string> = new Set()): Promise<Record<string, StagedOfficeSurvey>> {
    return Object.fromEntries((await Promise.all(stored.state.sources.filter(source => source.status === "processed" &&
      !source.supersededBy && !excluded.has(source.id)).map(async ({ id }) => {
      const data = await this.structuredSurvey(stored, id);
      if (data) return [id, data] as const;
      if (stored.surveyBatches?.[id]) throw new EnergyError("调研资料未找到，请重新上传对应文件。", 409, "ENERGY_SURVEY_MISSING");
    }))).flatMap(item => item ? [item] : []));
  }

}
