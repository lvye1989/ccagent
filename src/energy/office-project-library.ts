import { lstat } from "node:fs/promises";
import path from "node:path";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import type { AuditArchiveSource } from "../services/data/audit-report-processing.js";
import { matchAuditSurveyFields } from "../services/data/audit-report-fields.js";
import { OfficeReportComposition } from "./office-report-composition.js";
import { EnergyError } from "./energy-error.js";
import { annualBillUsageAliases } from "./office-fields.js";
import { OfficeLibrary, officeLibraryId } from "./office-library.js";
import { extractOfficeLibraryDocument } from "./office-library-extract.js";
import { currentOfficeFieldId, type StoredEnergy } from "./office-draft-migration.js";
import {
  retiredProjectMode, surveyValues, surveyInputIds, type Context, type Body, checkedText, sourceLimit,
  fieldById, checkedUploads, checkedMap, financeFields, validateProposalInputs, equivalent,
} from "./office-workbench-input.js";
import { evaluateEnergy, evaluateSurvey } from "./office-proposal-evaluation.js";
import { isMissing } from "./office-task-catalog.js";
import { OfficeSurveyImport, factsAtLibrarySection } from "./office-survey-import.js";

export class OfficeProjectLibrary {
  readonly proposalArchive: OfficeLibrary;

  constructor(private readonly folder: string, private readonly library: OfficeLibrary,
    private readonly reportComposition: OfficeReportComposition, private readonly survey: OfficeSurveyImport,
    private readonly read: () => Promise<StoredEnergy>) {
    this.proposalArchive = new OfficeLibrary(path.join(folder, "project-library", "administrator-reports"));
  }

  async archiveGeneratedReport(library: OfficeLibrary, file: { bytes: Uint8Array; name: string; mimeType: string },
    projectName: string | undefined, ctx: Pick<Context, "signal" | "assertCurrent">) {
    const existing = await library.get(officeLibraryId(file.bytes));
    if (existing) return existing;
    const project = projectName?.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").trim().slice(0, 90);
    const name = project && !file.name.startsWith(project) ? `${project}-${file.name}` : file.name;
    const original = { name, bytes: Buffer.from(file.bytes), extension: ".docx", mimeType: file.mimeType };
    const content = await extractOfficeLibraryDocument(original, ctx.signal);
    await ctx.assertCurrent();
    return library.add({ ...original, ...content }, ctx.signal);
  }

  async archiveAuditReport({ name, bytes, content }: AuditArchiveSource, ctx: Pick<Context, "signal" | "assertCurrent">) {
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    const existing = await this.library.get(officeLibraryId(bytes));
    if (existing?.sectionCount) return { item: existing, alreadyImported: true };
    const archive = await content(ctx.signal);
    if (!archive.sections.length) throw new EnergyError("没有可导入检索的正文，请检查报告原件。", 422, "ENERGY_AUDIT_ARCHIVE_EMPTY");
    await ctx.assertCurrent();
    const mimeType = /\.pdf$/iu.test(name) ? "application/pdf" : "text/markdown; charset=utf-8";
    const item = await this.library.add({ name, bytes, mimeType, ...archive, matchFields: text => [...matchAuditSurveyFields(text)] }, ctx.signal);
    return { item, alreadyImported: false };
  }

  private async migrateProjectReports(ctx: Pick<Context, "signal" | "assertCurrent">) {
    const marker = path.join(this.folder, "project-library", "reports-migration.json");
    const migrated = () => lstat(marker).then(() => true, error => {
      if (isMissing(error)) return false;
      throw error;
    });
    if (await migrated()) return;
    const previous = await this.reportComposition.outputIds();
    if (!previous.length) return;
    await withFileTransaction(marker, async () => {
      if (await migrated()) return;
      const { state } = await this.read();
      for (const id of previous) {
        const file = await this.reportComposition.export(id, ctx.signal);
        await this.archiveGeneratedReport(this.library, file, state.values.projectName, ctx);
      }
      await writeJsonAtomically(marker, { version: 1 });
    });
  }

  async libraryList() {
    return { items: await this.library.list() };
  }

  async databaseProjects(ctx: Pick<Context, "signal" | "assertCurrent">, administrator = false) {
    await this.migrateProjectReports(ctx);
    const { items } = await this.libraryList();
    if (administrator) items.push(...await this.proposalArchive.list());
    return { items: items.sort((a, b) => b.addedAt.localeCompare(a.addedAt) || a.name.localeCompare(b.name)) };
  }

  async databaseSurveySources(query = "", limit = sourceLimit) {
    const stored = await this.read();
    const terms = query.normalize("NFKC").toLowerCase().split(/[\s,，、]+/u).filter(Boolean);
    const matches = (text: string) => terms.every(term => text.normalize("NFKC").toLowerCase().includes(term));
    const items = [];
    for (const source of stored.state.sources.slice().reverse()) {
      const data = stored.surveyDocuments?.[source.id] ??
        (source.status === "processed" ? await this.survey.structuredSurvey(stored, source.id) : undefined);
      const wholeSource = matches(source.name);
      const facts = (data?.facts ?? []).flatMap(fact => {
        const field = currentOfficeFieldId(fact.field);
        if (!surveyInputIds.has(field)) return [];
        const { label, unit } = fieldById.get(field) ?? { label: field, unit: undefined };
        if (!wholeSource && !matches(`${source.name}\n${field}\n${label}\n${fact.value}\n${fact.reference ?? ""}`)) return [];
        return [{ ...fact, field, label, unit }];
      });
      const notes = (data?.notes ?? []).filter(note => wholeSource || matches(note));
      if (wholeSource || facts.length || notes.length) {
        items.push({ ...source, facts: terms.length ? facts.slice(0, 30) : facts, notes });
        if (items.length >= limit) break;
      }
    }
    return { items };
  }

  async librarySearch(query: string, administrator = false, enabledOnly = false) {
    const text = checkedText(query, "检索词", 300);
    const options = { limit: 24, enabledOnly };
    const hits = await this.library.search(text, options);
    if (administrator) hits.push(...await this.proposalArchive.search(text, options));
    return { results: hits.slice(0, 24).map(hit => ({ ...hit, text: hit.text.slice(0, 800) })) };
  }

  async libraryAsset(id: string, kind: string, administrator = false) {
    if (kind !== "original" && kind !== "markdown") throw new EnergyError("请选择原件或 Markdown。");
    const file = await this.library.asset(id, kind) ?? (administrator ? await this.proposalArchive.asset(id, kind) : undefined);
    if (!file) throw new EnergyError("数据检索资料不存在。", 404);
    return file;
  }

  async libraryRemove(id: unknown, ctx: Context, administrator = false) {
    const key = checkedText(id, "资料编号", 64);
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    if (!await this.library.delete(key) && !(administrator && await this.proposalArchive.delete(key))) throw new EnergyError("数据检索资料不存在。", 404);
    return administrator ? this.databaseProjects(ctx, true) : this.libraryList();
  }

  async libraryToggle(body: Body, ctx: Context, administrator = false) {
    const id = checkedText(body.id, "资料编号", 64);
    if (typeof body.enabled !== "boolean") throw new EnergyError("请选择是否启用该资料。");
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    if (!await this.library.setEnabled(id, body.enabled) && !(administrator && await this.proposalArchive.setEnabled(id, body.enabled))) {
      throw new EnergyError("数据检索资料不存在。", 404);
    }
    return administrator ? this.databaseProjects(ctx, true) : this.libraryList();
  }

  async libraryAdd(body: Body, ctx: Context) {
    const files = checkedUploads(body.files, false);
    const errors: { name: string; detail: string }[] = [];
    for (const file of files) {
      try { await this.survey.archiveLibraryFile(file, ctx); }
      catch (error) {
        ctx.signal.throwIfAborted();
        if (typeof (error as { status?: unknown })?.status === "number") throw error;
        errors.push({ name: file.name, detail: error instanceof Error ? error.message.slice(0, 220) : "资料归档失败。" });
      }
    }
    return { ...await this.libraryList(), errors };
  }

  async libraryGraph(body: Body, projectMode = false, allowProposal = true) {
    if (projectMode) retiredProjectMode();
    const id = checkedText(body.formulaId, "公式编号", 80);
    const { state, provenance } = await this.read();
    const values = !allowProposal ? surveyValues(state.values)
      : body.values === undefined ? state.values : checkedMap(body.values, fieldById, "字段", 3000);
    const finance = allowProposal && body.financeValues !== undefined ? checkedMap(body.financeValues, financeFields, "测算参数", 3000) : state.financeValues;
    if (allowProposal) validateProposalInputs(values, state.values);
    const dependencies = new Map<string, Set<string>>();
    const { calculations, linkedValues, projectDefaults } = allowProposal ? evaluateEnergy(values, finance, dependencies) : evaluateSurvey(values, dependencies);
    const formula = calculations[id];
    if (!formula || !dependencies.has(id)) throw new EnergyError("未找到该公式。", 404);
    const parameters = new Map<string, string[]>();
    function visit(node: string, via: string[], active: ReadonlySet<string>) {
      if (active.has(node)) return;
      const inputs = dependencies.get(node);
      if (inputs) {
        for (const input of inputs) visit(input, node === id ? via : [...via, calculations[node]?.label ?? fieldById.get(node)?.label ?? node], new Set([...active, node]));
      } else if (fieldById.get(node)?.classification === "input" && !parameters.has(node)) parameters.set(node, via);
    }
    visit(id, [], new Set());
    const keys = [...parameters.keys()];
    const legacyBillKeys = [...annualBillUsageAliases].flatMap(([old, current]) => parameters.has(current) ? [old] : []);
    const hits = await this.library.fieldSources([...keys, ...legacyBillKeys], 120);
    const facts = hits.map(hit => ({ hit, facts: factsAtLibrarySection(hit.text) }));
    return { formula: { id, ...formula }, parameters: keys.map(key => {
      const field = fieldById.get(key)!;
      const value = linkedValues[key] ?? values[key] ?? "";
      const sources = value ? facts.filter(({ facts }) => facts.some(fact => fact.field === key && equivalent(fact.value, value)))
        .slice(0, 4).map(({ hit }) => ({ ...hit, text: hit.text.slice(0, 600) })) : [];
      return { id: key, label: field.label, unit: field.unit, value, via: parameters.get(key),
        provenance: projectDefaults[key] && !values[key]?.trim() ? "默认值" : values[key] === state.values[key] ? provenance[key] : undefined, sources };
    }) };
  }
}
