import { createHash, randomUUID } from "node:crypto";
import { rasterizeEnergyPdf } from "./documents.js";
import { extractEnergySource, extractEnergySourceContent, wordTableBreak, type EnergySourceContent } from "./sourceDocuments.js";
import { locateAuditReportSections, readAuditPdfMarkdown, type AuditReportSection } from "./audit-report-input.js";
import { auditUtilitySiteKey, readOfficeRecentUtilityPdf, recentUtilityVerificationPending, type OfficeRecentUtilityEvidence,
  type ReportedUtilityReference } from "./office-survey-audit-utility-references.js";
import { EnergyError } from "./energy-error.js";
import { OfficeLibrary, officeLibraryId } from "./office-library.js";
import { extractOfficeLibraryDocument } from "./office-library-extract.js";
import { OfficeSurveyStaging, type OfficeSurveyChunk, type StagedOfficeSurvey } from "./office-survey-staging.js";
import { currentOfficeFieldId, type StoredEnergy } from "./office-draft-migration.js";
import { extractLabeledFacts, extractModelSurvey, extractOfficeSurveyFacts, readEnergyImage, stripSurveyInstructions, surveyNotesFromText, transcribeEnergyAudio, type EnergyFact } from "./agent.js";
import { adjudicateSurveyConflict, type SurveyEvidenceKind, type VerifiedSurveyEvidence } from "./office-survey-conflict.js";
import { surveyInputCompleteness } from "./office-survey-completeness.js";
import { readSurveyMeasurementContext, surveyEvidenceGradeRank, type SurveyFactEvidence } from "./survey-evidence-metadata.js";
import type { EnergyConflict, EnergyOption, EnergySource } from "./types.js";
import { fieldById, importFields, type SourceUpload, type Context, equivalent, type Body, appendMessage, type ImportProgressUpdate, sourceLimit } from "./office-workbench-input.js";

const surveyEvidenceLimit = 60_000;
const surveyModelChunkSize = 17_000;
const auditReportName = /(?:能源|能耗|用能)审计|节能诊断|energy[ _-]*audit/iu;
const extractorVersion = 1;
const electricityMonth = /^electricityMonth([1-9]|1[0-2])$/u;

export function billingEvidenceMatches(fieldId: string, evidence: SurveyFactEvidence | undefined,
  projectName: string | undefined, baselineYear: string | undefined): boolean {
  if (!evidence?.auditedUtilityScope || !projectName?.trim() || !evidence.projectScope ||
      auditUtilitySiteKey(evidence.projectScope) !== auditUtilitySiteKey(projectName)) return false;
  if (fieldId === "projectAddress") return true;
  const month = electricityMonth.exec(fieldId)?.[1];
  const typed = evidence.sourceClassification;
  if (!month || !baselineYear || !/^(?:19|20)\d{2}$/u.test(baselineYear) || !typed?.sourcePage ||
      evidence.auditedLedgerBaselineYear !== Number(baselineYear) || typed.kind !== "audit" || typed.unit !== "kWh" ||
      typed.periodPrecision !== "month" || auditUtilitySiteKey(typed.scope) !== auditUtilitySiteKey(projectName)) return false;
  const period = baselineYear + "-" + month.padStart(2, "0");
  return typed.periodStart === period && typed.periodEnd === period;
}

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

type MeteringLabel = { label: string; value: string; line: number };
type Citation = { block: { heading: string; rows: MeteringLabel[] }; line: number };

const sourceTypes = new Map<string, SurveyEvidenceKind>([["计量台账", "meter"], ["原始表计记录", "meter"], ["能源账单", "meter"],
  ["能源审计报告", "audit"], ["现场调研表", "survey"], ["调研表", "survey"], ["估算资料", "estimate"]]);
const scopeLabel = /^(?:资料类型|证据类型|(?:计量|统计|核算)边界|(?:统计期|计量|账期|核算期)(?:开始|结束)日期|(?:统计|计量|核算)期(?:间)?|账期|(?:记录|出具)日期)$/u;
const scopeHeading = /^(?:#{1,6}[ \t]+\S|工作表[：:]|第\s*[一二三四五六七八九十\d]+\s*[章节页](?=[\s：:]|$)|附?表\s*[一二三四五六七八九十\d]+(?=[-－—.．\s：:]|\p{Script=Han}|$))/u;
const tableRule = /^\|(?:\s*:?-{3,}:?\s*\|)+$/u;
const estimateLabel = /预计|预测|估算|推算|设计值|测算值|方案目标/u;

function meteringLabel(text: string, line: number): MeteringLabel | undefined {
  const cleaned = text.replace(/^(?:[*>-])\s+/u, "");
  const columns = cleaned.startsWith("|") && cleaned.endsWith("|") ? cleaned.slice(1, -1).split("|") : cleaned.split("\t");
  const cells = columns.length > 1 ? columns : /^([^：:]{1,40})[：:]\s*(.+)$/u.exec(cleaned)?.slice(1);
  const label = cells?.[0]?.normalize("NFKC").trim();
  const value = cells?.[1]?.normalize("NFKC").trim();
  if (!label || !scopeLabel.test(label) || !value || value.length > 200 || cells?.slice(2).some(cell => cell.trim())) return;
  return { label, value, line };
}

function indexSourceCitations(text: string, officeSurvey: boolean, quotes: ReadonlySet<string>) {
  const locations = new Map<string, Citation[]>();
  let heading = "", tableSeen = false;
  let line = 0;
  let block = { heading, rows: [] as MeteringLabel[] };
  const lines = text.split(/\r?\n/u);
  for (const [index, raw] of lines.entries()) {
    if (raw === wordTableBreak) {
      block = { heading, rows: [] };
      tableSeen = false;
      continue;
    }
    line++;
    const row = raw.trim();
    if (!row || scopeHeading.test(row)) {
      if (row) heading = row;
      block = { heading, rows: [] };
      tableSeen = false;
      continue;
    }
    if (row.startsWith("|") && tableRule.test(lines[index + 1]?.trim() ?? "")) {
      if (tableSeen) block = { heading, rows: [] };
      tableSeen = true;
    }
    const declaration = meteringLabel(row, line);
    if (declaration) block.rows.push(declaration);
    // Match the two quote representations used by the deterministic row adapters.
    const cells = officeSurvey ? raw.split("\t") : [];
    const key = (officeSurvey ? cells.slice(0, cells.length === 3 ? 3 : 4).join(" ｜ ") : row).slice(0, 1000);
    if (!quotes.has(key)) continue;
    const sameQuote = locations.get(key) ?? [];
    sameQuote.push({ block, line });
    locations.set(key, sameQuote);
  }
  return locations;
}

function sourceKind(rows: readonly MeteringLabel[], fallbackKind?: SurveyEvidenceKind) {
  const types = [...new Set(rows.filter(({ label }) => /^(?:资料类型|证据类型)$/u.test(label)).map(({ value }) => value))];
  return types.length === 0 ? fallbackKind : types.length === 1 ? sourceTypes.get(types[0]!) : undefined;
}

function sourceFieldFacts(facts: readonly EnergyFact[], text: string, id: string, officeSurvey: boolean, fallbackKind?: SurveyEvidenceKind): EnergyFact[] {
  const quotes = new Set(facts.flatMap(({ evidence }) => evidence?.quote ? [evidence.quote] : []));
  if (!quotes.size) return [...facts];
  const locations = indexSourceCitations(text, officeSurvey, quotes);
  return facts.map(fact => {
    const unit = fieldById.get(fact.field)?.unit;
    const evidence = fact.evidence;
    if (!evidence) return fact;
    const citations = locations.get(evidence.quote) ?? [];
    const location = citations.length === 1 ? citations[0] : undefined;
    const rows = location?.block.rows ?? [];
    const kind = sourceKind(rows, fallbackKind);
    const estimated = estimateLabel.test(evidence.quote) || citations.some(({ block }) =>
      estimateLabel.test(block.heading) || sourceKind(block.rows, fallbackKind) === "estimate");
    const attributedKind = estimated ? "estimate" : kind;
    const classified = attributedKind ? { ...evidence, sourceKind: attributedKind } : evidence;
    if (!location || !kind || kind !== attributedKind || !unit ||
      (evidence.grade !== "direct_quote" && evidence.grade !== "table_location")) return { ...fact, evidence: classified };
    const prefix = rows.filter(row => row.line < location.line);
    const declared = readSurveyMeasurementContext(prefix);
    const scope = readSurveyMeasurementContext(rows);
    if (!declared || !scope || sourceKind(prefix, fallbackKind) !== kind || declared.scope !== scope.scope ||
      declared.periodStart !== scope.periodStart || declared.periodEnd !== scope.periodEnd) {
      return { ...fact, evidence: classified };
    }
    const start = rows[0]!.line, end = Math.max(location.line, rows.at(-1)!.line);
    return { ...fact, evidence: { ...classified, sourceClassification: {
      kind, sourceId: id, reference: `资料第 ${location.line} 行 · 计量口径第 ${start}–${end} 行`, unit, ...scope,
      sourceLines: { start, end, quote: location.line },
    } } };
  });
}

function sameScope(a?: VerifiedSurveyEvidence, b?: VerifiedSurveyEvidence) {
  return a?.kind === b?.kind && a?.scope === b?.scope && a?.periodStart === b?.periodStart &&
    a?.periodEnd === b?.periodEnd && a?.recordedOn === b?.recordedOn;
}

function needsSourceRecheck(evidence?: VerifiedSurveyEvidence) {
  // Direct upload IDs are content digests. Audit job UUIDs carry checked scope from their own review pipeline.
  return Boolean(evidence && /^[a-f0-9]{64}$/u.test(evidence.sourceId) && !evidence.sourceLines);
}

function bestFacts(facts: EnergyFact[]) {
  const byValue = new Map<string, EnergyFact>();
  const ambiguous = new Set<string>();
  const rank = (item?: EnergyFact) => item?.evidence ? surveyEvidenceGradeRank[item.evidence.grade] : 0;
  for (const fact of facts) {
    const key = `${currentOfficeFieldId(fact.field)}\0${fact.value}`;
    const previous = byValue.get(key);
    if (previous && rank(previous) >= surveyEvidenceGradeRank.table_location && rank(fact) >= surveyEvidenceGradeRank.table_location &&
      !sameScope(previous.evidence?.sourceClassification, fact.evidence?.sourceClassification)) ambiguous.add(key);
    if (!previous || rank(fact) > rank(previous)) byValue.set(key, fact);
  }
  return [...byValue].map(([key, fact]) => {
    if (ambiguous.has(key) && fact.evidence?.sourceClassification) delete fact.evidence.sourceClassification;
    return fact;
  });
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

  async archiveLibraryFile(file: SourceUpload, ctx: Context, utilityReferences?: readonly ReportedUtilityReference[]) {
    const existing = await this.library.get(officeLibraryId(file.bytes));
    if (existing?.sectionCount && !existing.warnings?.length && file.extension !== ".pdf") return existing;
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
    return this.library.add({ ...file, ...result, ...(utilityReferences && { reportedUtilityReferences: utilityReferences }),
      matchFields: text => [...new Set(factsAtLibrarySection(text).map(fact => fact.field))] }, ctx.signal, ctx.assertCurrent);
  }

  private recordBillingReviews(stored: StoredEnergy, data: StagedOfficeSurvey, source: EnergySource): void {
    const { state, provenance, surveyFieldSelections } = stored;
    const identity = data.billingEvidence;
    const name = state.values.projectName?.trim();
    const year = state.values.baselineYear?.trim();
    if (!identity || !name || auditUtilitySiteKey(identity.identity.value) !== auditUtilitySiteKey(name)) return;
    const series = identity.monthly.find(series => String(series.year) === year && !series.conflicts.includes("electricity"));
    for (const input of [...identity.siteFacts, ...series?.facts ?? []]) {
      const { field, value } = input;
      if (!input.evidence || field !== "projectAddress" && !electricityMonth.test(field)) continue;
      const evidence = { ...input.evidence, auditedUtilityScope: true as const, projectScope: identity.identity.value,
        reviewRequired: true as const, ...(electricityMonth.test(field) && series && { auditedLedgerBaselineYear: series.year }) };
      if (!billingEvidenceMatches(field, evidence, name, year)) continue;
      const current = state.values[field]?.trim();
      if (current && equivalent(current, value)) continue;
      if (state.conflicts.some(item => item.field === field && item.resolved !== undefined &&
          item.options.some(option => option.sourceId === source.id && equivalent(option.value, value)))) continue;
      let conflict = state.conflicts.find(item => item.field === field && item.resolved === undefined);
      if (!conflict) {
        if (state.conflicts.length >= 250) continue;
        const selected = surveyFieldSelections?.[field];
        const options = current
          ? [selected && selected.source === provenance[field] && equivalent(selected.value, current) ? selected
            : { value: current, source: provenance[field] || "当前方案" }]
          : [];
        conflict = { id: randomUUID(), field, label: fieldById.get(field)?.label || field, options,
          firstDisposition: { at: new Date().toISOString(), kind: "manual_queue" } };
        state.conflicts.push(conflict);
      }
      if (conflict.options.length >= 10 || conflict.options.some(option => option.sourceId === source.id && equivalent(option.value, value))) continue;
      conflict.options.push({ value, sourceId: source.id, source: input.reference ? source.name + "（" + input.reference + "）" : source.name, evidence });
      conflict.reviewReason = "missing_verified_evidence";
    }
  }

  withdrawBillingReview(stored: StoredEnergy): void {
    const { state, provenance, surveyFieldSelections } = stored;
    const name = state.values.projectName?.trim(), year = state.values.baselineYear?.trim();
    const outside = (field: string, option: EnergyOption) => option.evidence?.auditedUtilityScope === true &&
      !billingEvidenceMatches(field, option.evidence, name, year);
    let removed = 0;
    for (const [field, selection] of Object.entries(surveyFieldSelections ?? {})) {
      if (!outside(field, selection)) continue;
      if (selection.source === provenance[field] && equivalent(selection.value, state.values[field] ?? "")) {
        delete state.values[field];
        delete provenance[field];
        state.savedAt = null;
        removed++;
      }
      delete surveyFieldSelections?.[field];
    }
    state.conflicts = state.conflicts.flatMap(conflict => {
      const options = conflict.options.filter(option => !outside(conflict.field, option));
      if (options.length === conflict.options.length) return [conflict];
      if (!options.length || options.length < 2 && !options[0]?.evidence?.auditedUtilityScope) return [];
      if (conflict.resolved !== undefined && !options.some(option => equivalent(option.value, conflict.resolved!))) {
        const { resolved: _resolved, adjudication: _adjudication, ...rest } = conflict;
        return [{ ...rest, options }];
      }
      return [{ ...conflict, options }];
    });
    if (removed) appendMessage(state, "assistant", "项目或基准年已变更，已撤回原场所或原账期的审计读数。");
  }

  async refreshBillingReview(stored: StoredEnergy): Promise<void> {
    if (!stored.state.values.projectName?.trim()) return;
    for (const source of stored.state.sources) {
      if (source.status !== "processed" || source.supersededBy) continue;
      const staged = await this.structuredSurvey(stored, source.id);
      if (staged?.billingEvidence) this.recordBillingReviews(stored, staged, source);
    }
  }

  private stageBillingEvidence(data: OfficeRecentUtilityEvidence): StagedOfficeSurvey {
    const { identity, siteFacts, monthly, reviewReason, references } = data;
    return { facts: [], notes: [reviewReason],
      billingEvidence: { identity, siteFacts, monthly, reviewReason }, reportedUtilityReferences: references };
  }

  private retireLegacyBillingValues(stored: StoredEnergy, sourceId: string): void {
    const { state, provenance, surveyFieldSelections } = stored;
    const previous = (option: EnergyOption) => option.sourceId === sourceId && !option.evidence?.auditedUtilityScope;
    for (const [field, selection] of Object.entries(surveyFieldSelections ?? {})) {
      if (!previous(selection)) continue;
      if (selection.source === provenance[field] && equivalent(selection.value, state.values[field] ?? "")) {
        delete state.values[field];
        delete provenance[field];
        state.savedAt = null;
      }
      delete surveyFieldSelections?.[field];
    }
    state.conflicts = state.conflicts.flatMap(conflict => {
      const options = conflict.options.filter(option => !previous(option));
      if (options.length === conflict.options.length) return [conflict];
      if (options.length < 2) return [];
      const { resolved, adjudication, ...rest } = conflict;
      return [{ ...rest, options, ...(resolved !== undefined && options.some(option => equivalent(option.value, resolved)) &&
        { resolved, adjudication }) }];
    });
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
    for (const fact of facts) {
      const field = currentOfficeFieldId(fact.field);
      countByField.set(field, (countByField.get(field) ?? 0) + 1);
    }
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
      let conflict = state.conflicts.find(item => item.field === field && item.resolved === undefined);
      const existingOption = conflict?.options.find(item => item.sourceId === incoming.id && equivalent(item.value, value));
      if (existingOption && needsSourceRecheck(existingOption.evidence?.sourceClassification)) existingOption.evidence = evidence;
      if (equivalent(existing, value)) {
        const priorRank = owned?.evidence ? surveyEvidenceGradeRank[owned.evidence.grade] : 0;
        const nextRank = evidence ? surveyEvidenceGradeRank[evidence.grade] : 0;
        if (owned?.sourceId === incoming.id && needsSourceRecheck(owned.evidence?.sourceClassification)) {
          selections[field] = { ...option, source: owned.source };
        } else if (owned && (revisionOf && owned.sourceId === revisionOf.id || nextRank > priorRank)) {
          selections[field] = option;
          provenance[field] = source;
        }
        continue;
      }
      if (existingOption) continue;
      if (!conflict) {
        if (state.conflicts.length >= 250 || state.conflicts.some(item => item.field === field && equivalent(item.resolved ?? "", existing) &&
          item.options.some(item => item.sourceId === incoming.id && equivalent(item.value, value)))) continue;
        conflict = { id: randomUUID(), field, label: fieldById.get(field)?.label || field,
          options: [owned ?? { value: existing, source: provenance[field] || "当前方案" }] };
        state.conflicts.push(conflict);
      }
      if (conflict.options.length >= 10) continue;
      conflict.options.push(option);
      if (conflict.options.some(item => item.evidence?.auditedUtilityScope && item.evidence.reviewRequired)) continue;
      const assessed = adjudicateSurveyConflict(conflict.options.map(item => {
        const scope = item.evidence?.sourceClassification;
        return { fieldId: field, value: /^[-+]?\d+(?:\.\d+)?$/u.test(item.value) ? Number(item.value) : Number.NaN,
          evidence: needsSourceRecheck(scope) ? undefined : scope };
      }));
      const manualProtected = state.conflicts.some(item => item !== conflict && item.field === field && equivalent(item.resolved ?? "", existing)
        && (!item.adjudication || item.adjudication.rule === "manual"));
      const canResolve = countByField.get(field) === 1 && !manualProtected && assessed.status === "resolved";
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
    if (option.evidence?.auditedUtilityScope && !billingEvidenceMatches(conflict.field, option.evidence,
      state.values.projectName?.trim(), state.values.baselineYear?.trim())) {
      throw new EnergyError("该审计读数的项目或基准年已变更，请重新核对。", 409);
    }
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
      const prior = state.sources.find(item => item.id === id);
      if (prior?.supersededBy) {
        progress({ completedFiles: index + 1, filled });
        continue;
      }
      const saved = prior?.status === "processed" ? await this.structuredSurvey(stored, id) : undefined;
      // Re-upload retries unavailable local readers and optional chart or unit proofs.
      const retryVerification = saved?.reportedUtilityReferences && recentUtilityVerificationPending(saved.reportedUtilityReferences);
      const candidate = file.extension === ".pdf" && (!saved?.billingEvidence || retryVerification)
        ? await readOfficeRecentUtilityPdf(file.bytes, id, ctx.signal).catch(() => {
          ctx.signal.throwIfAborted();
          return undefined;
        }) : undefined;
      const recent = candidate && (!saved?.billingEvidence || !recentUtilityVerificationPending(candidate.references))
        ? candidate : undefined;
      let archivedToLibrary = false;
      if (archive) {
        try {
          const item = await this.archiveLibraryFile(file, ctx, recent?.references ?? saved?.reportedUtilityReferences);
          archivedToLibrary = true;
          archiveMessages.push(`${file.name}已导入数据检索。${item.warnings?.length ? ` ${item.warnings.join(" ")}` : ""}`);
        } catch (error) {
          ctx.signal.throwIfAborted();
          if (typeof (error as { status?: unknown })?.status === "number") throw error;
          archiveMessages.push(`${file.name}暂未归档，调研提取继续进行。`);
        }
      }
      if (recent || saved?.billingEvidence) {
        const data = recent ? this.stageBillingEvidence(recent) : saved!;
        const source: EnergySource = { id, name: file.name, kind: file.kind, status: "processed",
          ...(archivedToLibrary || prior?.archivedToLibrary && await this.library.get(id) ? { archivedToLibrary: true } : {}) };
        if (recent || !surveyBatches[id]) {
          await this.surveyStaging.writeStructured(batch, id, data);
          await this.surveyStaging.writeText(batch, id, data.billingEvidence?.identity.evidence?.quote ?? data.notes.join("\n"));
          surveyBatches[id] = batch;
        }
        surveyDocuments[id] = data;
        delete stored.evidence[id];
        if (recent && !saved?.billingEvidence) this.retireLegacyBillingValues(stored, id);
        this.recordBillingReviews(stored, data, source);
        state.sources = [...state.sources.filter(item => item.id !== id), source];
        outcomes.push(source);
        archiveMessages.push(data.billingEvidence!.reviewReason);
        progress({ completedFiles: index + 1, filled });
        continue;
      }
      const cached = prior?.status === "processed" && !prior.detail ? saved : undefined;
      const needsRecheck = cached?.facts.some(fact => needsSourceRecheck(fact.evidence?.sourceClassification));
      if (prior && cached && !needsRecheck) {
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
      const retainedArchive = needsRecheck && prior?.archivedToLibrary && await this.library.get(id);
      const source: EnergySource = { id, name: needsRecheck && prior ? prior.name : file.name, kind: file.kind, status: "processed",
        ...(archivedToLibrary || retainedArchive ? { archivedToLibrary: true } : {}) };
      try {
        const { text: extracted, officeSurveyText, sectionText, sourceTableText } = await this.extract(file, ctx.signal);
        const officeSurvey = officeSurveyText !== undefined;
        const text = officeSurveyText ?? stripSurveyInstructions(sectionText ?? extracted).trim();
        const citationText = sourceTableText === undefined ? text : (officeSurvey ? sourceTableText : stripSurveyInstructions(sourceTableText)).trim();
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
        const data = { facts: bestFacts(sourceFieldFacts(facts, citationText, id, officeSurvey, officeSurvey ? "survey" : auditSections.length ? "audit" : undefined)),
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
