import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { recordSurveyFeedback, surveyBefore } from "./office-feedback-log.js";
import { auditReportFieldSchema, extractLiteralAuditFields } from "../services/data/audit-report-fields.js";
import { extractVerifiedMonthlyBills } from "../services/data/audit-report-monthly-bills.js";
import type { AuditReportProcessing } from "../services/data/audit-report-processing.js";
import { extractLabeledFacts, normalizeEnergyValue } from "./agent.js";
import { coefficientLibraryName, type OfficeCoefficientLibrary } from "./office-coefficient-library.js";
import { EnergyError } from "./energy-error.js";
import { extractAuditEvidence } from "./office-audit-extraction.js";
import { searchOfficeRetrieval, type RetrievalWorkbench } from "./office-data-retrieval.js";
import type { StoredEnergy } from "./office-draft-migration.js";
import { officeLibraryId, type OfficeLibrary, type OfficeLibraryItem } from "./office-library.js";
import { evaluateSurvey } from "./office-proposal-evaluation.js";
import { baselineAuditFields } from "./office-survey-evidence.js";
import { checkRevision, equivalent, fieldById, importFields, type Context } from "./office-workbench-input.js";
import { readEnergyPdfPages } from "./sourceDocuments.js";

export type CompletionRequest = { source?: string; fieldIds?: string[] };
export type ProcessingSource = {
  store: Pick<AuditReportProcessing, "retrievalCatalog" | "get" | "source">;
  scope: { workspace: string; accountId: string };
};
type Candidate = {
  field: string; value: string; sourceId: string; name: string; locator: string; quote: string;
  year?: number; warning?: string; kind: "audit" | "survey" | "estimate"; table?: boolean;
};
const descriptors = new Map(auditReportFieldSchema.map(item => [item.id, item]));
const yearKey = (id: string) => {
  const n = /^history[A-Za-z]+([1-3])$/u.exec(id)?.[1];
  return n ? "historyYear" + n : baselineAuditFields.test(id) ? "baselineYear" : undefined;
};

function available(stored: StoredEnergy, includeDefaults = false, evaluation = evaluateSurvey(stored.state.values)) {
  const { values, conflicts } = stored.state;
  const blocked = new Set([...evaluation.surveyDerivedFieldIds, ...(includeDefaults ? [] : Object.keys(evaluation.projectDefaults)),
    ...conflicts.filter(item => item.resolved === undefined).map(item => item.field)]);
  return new Set([...descriptors.keys()].filter(id => !values[id]?.trim() && !blocked.has(id)));
}

function valid(candidate: Candidate) {
  const spec = descriptors.get(candidate.field);
  const field = fieldById.get(candidate.field);
  if (!spec || !field || !candidate.quote.trim() || !candidate.locator || candidate.value.length > 3000 ||
    candidate.value.includes("\0") || !normalizeEnergyValue(candidate.value, field)) return false;
  if (spec.options && !spec.options.includes(candidate.value)) return false;
  if (spec.kind !== "number") return true;
  const n = Number(candidate.value);
  return Number.isFinite(n) && (!spec.range?.integer || Number.isInteger(n)) &&
    n >= (spec.range?.min ?? -Infinity) && n <= (spec.range?.max ?? Infinity);
}

// Reconcile monthly rows, invoice totals and the energy balance before proposing any bill.
async function auditBills(doc: OfficeLibraryItem, library: OfficeLibrary, signal: AbortSignal, notes: Set<string>) {
  const asset = await library.asset(doc.id, "original");
  if (!asset) return [];
  const pages = await readEnergyPdfPages(asset.bytes, signal);
  signal.throwIfAborted();
  const audit = extractAuditEvidence(pages);
  const rows: Candidate[] = [];
  const source = { sourceId: doc.id, name: doc.name, kind: "audit" as const };
  for (const issue of audit.issues) if (/账单|用水|电量列|面积|空调运行/u.test(issue)) notes.add(issue);
  rows.push({ ...source, field: "projectName", value: audit.projectName, locator: "第 1 页 · 封面",
    quote: pages[0]!.text.trim().slice(0, 200), warning: "请确认审计对象与项目名称一致" });
  for (const field of extractVerifiedMonthlyBills(pages, audit)) {
    const e = field.evidence!;
    rows.push({ ...source, field: field.fieldId, value: field.value, year: audit.year, table: true,
      locator: "第 " + e.page + " 页 · " + e.table + " · " + e.section, quote: e.quote,
      warning: field.fieldId === "baselineYear" ? "审计末年，请确认基准年" : undefined });
  }
  if (audit.annual.length !== 3) return rows;
  for (const [i, bill] of audit.annual.entries()) {
    for (const resource of ["electricity", "water"] as const) {
      const power = resource === "electricity";
      const quantity = power ? bill.electricityKwh : bill.waterM3;
      const amount = power ? bill.electricityCost : bill.waterCost;
      const matches = pages.flatMap((page, index) => page.text.split(/\r?\n/u).flatMap(line => {
        const match = /^合计\s+(\S+)\s+(\S+)\s+\S+$/u.exec(line.normalize("NFKC").trim());
        return match && Number(match[1]) === quantity && Number(match[2]) === amount ? [{ page: index + 1, line }] : [];
      }));
      if (matches.length !== 1) continue;
      const { page, line } = matches[0]!;
      const evidence = { ...source, year: bill.year, table: true, quote: line.trim(),
        locator: "第 " + page + " 页 · 表5-" + (power ? "6" : "7") + " · " + bill.year + " 年发票合计" };
      if (power) rows.push({ ...evidence, field: "historyYear" + (i + 1), value: String(bill.year) });
      rows.push({ ...evidence, field: (power ? "historyElectricityKwh" : "historyWaterM3") + (i + 1), value: String(quantity),
        warning: !power && audit.issues.some(issue => issue.includes(bill.year + "年用水")) ? "正文与发票不一致，请核对" : undefined },
        { ...evidence, field: (power ? "historyElectricityCost" : "historyWaterCost") + (i + 1), value: String(amount) });
    }
  }
  return rows;
}

export async function coefficientView(library: OfficeCoefficientLibrary, stored: StoredEnergy) {
  const catalog = await library.list();
  const values = stored.state.values;
  const evaluation = evaluateSurvey(values);
  const open = available(stored, true, evaluation);
  const defaults = evaluation.projectDefaults;
  const items = catalog.items.map(row => {
    const id = row.field;
    const current = values[id]?.trim();
    const fallback = defaults[id]?.value;
    const blocked = !id ? "仅供参考" : current ? "已填写" : !open.has(id) ? "自动计算或存在冲突" : "";
    const recommended = id === "electricityCarbonFactor" && row.source === defaults[id]?.sources?.[0]?.label && !row.uploaded;
    return { ...row, current, fallback, blocked, recommended };
  });
  return { ...catalog, items, taskRevision: stored.state.revision };
}

export async function coefficientPlan(library: OfficeCoefficientLibrary, stored: StoredEnergy,
  request: CompletionRequest, selection?: { ids: unknown; revision: unknown; taskRevision: unknown }) {
  const view = await coefficientView(library, stored);
  const ids = new Set<string>();
  if (selection) {
    checkRevision(selection.taskRevision, view.taskRevision);
    checkRevision(selection.revision, view.revision);
    if (!Array.isArray(selection.ids) || !selection.ids.length || selection.ids.length > 100 ||
      selection.ids.some(id => typeof id !== "string")) throw new EnergyError("请选择要填入的参数。");
    for (const id of selection.ids) ids.add(id);
  } else if (request.source?.startsWith("CF-")) ids.add(request.source);
  const rows: Candidate[] = [];
  for (const row of view.items) {
    if (row.blocked || ids.size && !ids.has(row.id) || request.fieldIds?.length && !request.fieldIds.includes(row.field)) continue;
    // Offer the project's matching grid factor by default. Other regions/years require a specific record.
    if (!ids.size && !row.uploaded && row.field === "electricityCarbonFactor" &&
      !row.recommended) continue;
    const choice: Candidate = { field: row.field, value: row.value, name: coefficientLibraryName,
      sourceId: row.id, kind: "estimate", locator: (row.id + " · " + row.source).slice(0, 500),
      quote: [row.label, row.value, row.unit, row.scope, row.source, row.url].filter(Boolean).join(" · ").slice(0, 1000),
      warning: (row.fallback ? "当前默认值 " + row.fallback + "，选中后固定为所选值。" : "") +
        (row.uploaded ? "用户上传。" : "") + row.scope };
    if (valid(choice)) rows.push(choice);
  }
  if (selection && rows.length !== ids.size) throw new EnergyError("参数不可用或调研字段已有值，请刷新后重试。", 409);
  const choices = rows.map((row, index) => {
    const d = descriptors.get(row.field)!;
    return { ...row, index, label: d.label, group: d.group, unit: d.unit, dependsOn: undefined as string | undefined,
      conflict: rows.some(other => other !== row && other.field === row.field) };
  });
  const card = { revision: view.taskRevision, choices, notes: ["请逐项核对系数的来源、年份、地区和适用条件，确认后作为参考估算值写入。"],
    missing: new Set(rows.map(r => r.field)).size, retrieval: { mode: "keyword" as const }, matchedChunks: 0,
    references: rows.slice(0, 5).map(row => ({ id: row.sourceId, name: row.name, locator: row.locator })) };
  return { card, checks: [async () => (await library.list()).revision === view.revision], documents: [] as string[], coefficients: true };
}

export async function previewSurveyCompletion(bench: RetrievalWorkbench, library: OfficeLibrary, stored: StoredEnergy,
  request: CompletionRequest, processing: ProcessingSource, signal: AbortSignal) {
  const origin = request.source?.trim().replace(/^《(.+)》$/u, "$1");
  if (origin === coefficientLibraryName || origin?.startsWith("CF-"))
    return coefficientPlan(bench.coefficients, stored, { ...request, source: origin });
  const { store, scope } = processing;
  const missing = available(stored);
  if (request.fieldIds?.some(id => !descriptors.has(id))) throw new EnergyError("请指定调研报告中的可输入字段编号。");
  const wanted = new Set(request.fieldIds?.filter(id => missing.has(id)) ?? missing);
  for (const id of wanted) {
    const key = yearKey(id);
    if (key && missing.has(key)) wanted.add(key);
  }
  const notes = new Set<string>();
  const documents = await library.list();
  const source = request.source?.trim().replace(/^《(.+)》$/u, "$1");
  const matches = (name: string, id: string) => !source || name === source || id === source;
  const docs = documents.filter(doc => doc.enabled && matches(doc.name, doc.id));
  const catalog = await store.retrievalCatalog(scope);
  const query = [source || "", "能源审计报告 公共机构基本情况 电力自来水消耗数据 发票 逐月账单 能源消费实物平衡表",
    ...[...wanted].slice(0, 22).map(id => descriptors.get(id)!.label)].join(" ").slice(0, 290);
  const result = source && docs.length === 1
    ? await library.retrieve(query, { enabledOnly: true, documentId: docs[0]!.id, signal, limit: 48 })
    : await searchOfficeRetrieval(bench, query, { enabledOnly: true, processing: async () => catalog, signal });
  const hits = result.results.filter(hit => "documentId" in hit && docs.some(d => d.id === hit.documentId));
  const rows: Candidate[] = [];
  const checks: Array<() => Promise<boolean>> = [];
  const seen = new Set<number>();
  const archiveHits = [...hits];
  for (let i = 0; i < wanted.size; i += 100) archiveHits.push(...await library.fieldSources([...wanted].slice(i, i + 100), 100));
  for (const hit of archiveHits) {
    if (!("documentId" in hit) || seen.has(hit.id) || !docs.some(doc => doc.id === hit.documentId)) continue;
    seen.add(hit.id);
    if (/填写示例|填报示例|填写说明|样例/u.test(hit.locator)) continue;
    const basic = extractLiteralAuditFields({ id: String(hit.id), text: hit.text, page: hit.page, heading: hit.locator,
      startLine: 1, endLine: hit.text.split("\n").length, topic: "unclassified" });
    for (const field of basic) if (field.reviewable && field.evidence?.quote) {
      const e = field.evidence;
      rows.push({ field: field.fieldId, value: field.value, name: hit.name, sourceId: hit.documentId,
        locator: [hit.locator, e.table].filter(Boolean).join(" · "), quote: e.quote, kind: "survey", table: Boolean(e.table),
        warning: "请核对项目主体与口径" });
    }
    for (const fact of extractLabeledFacts(hit.text, importFields, undefined, true)) {
      const quote = fact.evidence?.quote;
      if (!quote || /填写示例|填报示例|填写说明|样例/u.test(quote)) continue;
      const field = descriptors.get(fact.field);
      if (/^lamp\dName$/u.test(fact.field) && /^[\d.,，\s]+$/u.test(fact.value)) continue;
      // A numeric column without an explicit unit is not sufficient to establish scale.
      if (field?.unit && !quote.normalize("NFKC").toLowerCase().includes(field.unit.normalize("NFKC").toLowerCase())) continue;
      rows.push({ field: fact.field, value: fact.value, sourceId: hit.documentId, name: hit.name, locator: hit.locator,
        quote, kind: "survey", warning: "请核对原文单位与统计口径", table: fact.evidence?.grade === "table_location" });
    }
  }
  const audits = docs.filter(doc => /\.pdf$/iu.test(doc.name) &&
    (/审计|audit/iu.test(doc.name) || archiveHits.some(hit => "documentId" in hit && hit.documentId === doc.id && /发票|能源审计/u.test(hit.text))));
  if (audits.length > 3) notes.add("本次复核前 3 份审计原件，其他文件可指定文件名继续补全。");
  for (const doc of audits.slice(0, 3)) {
    signal.throwIfAborted();
    try { rows.unshift(...await auditBills(doc, library, signal, notes)); }
    catch { signal.throwIfAborted(); notes.add(doc.name + " 未通过整套电水账单核对，仅列出可定位的抽取记录。"); }
  }
  // Processing is workspace-wide. Only join the original with an enabled task document by content hash.
  for (const item of catalog.filter(r => docs.some(doc => doc.name === r.name) || source && matches(r.name, r.id))) {
    signal.throwIfAborted();
    const id = officeLibraryId((await store.source(scope, item.id)).bytes);
    const doc = docs.find(d => d.id === id);
    if (!doc && (!source || documents.some(d => d.id === id) || docs.length)) continue;
    const run = await store.get(scope, item.id);
    if (run.status !== "completed") continue;
    checks.push(async () => (await store.get(scope, item.id)).revision === run.revision);
    for (const field of run.fields) {
      if (field.status === "rejected" || !field.reviewable || !field.evidence?.quote ||
        field.unit !== descriptors.get(field.fieldId)?.unit) continue;
      const e = field.evidence;
      const year = yearKey(field.fieldId);
      const period = field.periodYear ?? (year && run.fields.find(f => f.fieldId === year && f.status === "accepted")?.value);
      rows.push({ field: field.fieldId, value: field.value, sourceId: doc?.id ?? item.id, name: run.name,
        locator: [e.page ? "第 " + e.page + " 页" : "第 " + e.startLine + " 行", e.table, e.section].filter(Boolean).join(" · "),
        quote: e.quote, kind: "audit", table: Boolean(e.table), year: period ? Number(period) : undefined,
        warning: field.reasons.join("，") || (field.status === "review" ? "待核对" : undefined) });
    }
  }
  if (!source || !docs.length) {
    const products = await bench.products.list();
    for (const product of products.items) {
      const fixture = /^EMC-L0([1-5])$/u.exec(product.id)?.[1];
      if (!fixture || product.category !== "lighting") continue;
      const prefix = "lamp" + fixture;
      const name = stored.state.values[prefix + "Name"];
      if (source ? !matches(product.type, product.id) : !name || ![product.type, product.id].includes(name)) continue;
      const basis = { sourceId: product.id, name: product.type, locator: "产品库 · " + product.id,
        kind: "estimate" as const, warning: "产品参考规格，请核对选型。参考价不能替代项目核定报价。" };
      rows.push({ ...basis, field: prefix + "Name", value: product.type, quote: product.usage });
      const power = product.parameters.find(p => p.label === "拟选功率");
      if (power && /^\d+(?:\.\d+)?\s*W$/iu.test(power.value)) {
        rows.push({ ...basis, field: prefix + "AfterW", value: String(parseFloat(power.value)), quote: power.label + " " + power.value });
      }
      checks.push(async () => (await bench.products.list()).revision === products.revision);
    }
    const address = stored.state.values.projectAddress;
    if (address && wanted.has("heatingLocation")) {
      for (const item of await bench.projectWeather.list(signal)) {
        if (!matches(item.locality + "气象数据", item.id) || !address.includes(item.locality)) continue;
        rows.push({ field: "heatingLocation", value: item.locality, name: item.locality + "气象数据", sourceId: item.id,
          locator: "气象数据 · " + item.startDate + " 至 " + item.endDate, quote: item.label, kind: "survey",
          warning: "请核对采暖分析地区与气象数据覆盖范围" });
        checks.push(async () => (await bench.projectWeather.list(signal)).some(row => row.id === item.id));
      }
    }
  }
  const references = result.results.flatMap(hit => "collection" in hit && hit.collection !== "processing" && matches(hit.name, hit.sourceId)
    ? [{ name: hit.name, locator: hit.locator, id: hit.sourceId }] : []);
  const candidates: Candidate[] = [];
  const values = stored.state.values;
  for (const row of rows) {
    if (!wanted.has(row.field) || !valid(row)) continue;
    const key = yearKey(row.field);
    if (key === row.field) row.year = Number(row.value);
    if (key && key !== row.field && stored.state.conflicts.some(c => c.field === key && c.resolved === undefined)) {
      notes.add("账期存在尚未处理的冲突，相关用量和费用暂不补填。");
      continue;
    }
    if (key && key !== row.field && (!row.year || values[key] && !equivalent(values[key]!, String(row.year)))) {
      notes.add("已跳过缺少年份或与当前账期不一致的数据。");
      continue;
    }
    if (candidates.some(other => other.field === row.field && other.year === row.year && equivalent(other.value, row.value))) continue;
    candidates.push(row);
  }
  const options = candidates.filter(row => {
    const key = yearKey(row.field);
    return !key || key === row.field || values[key] || candidates.some(c => c.field === key && Number(c.value) === row.year);
  });
  const order = new Map([...descriptors.keys()].map((id, i) => [id, i]));
  options.sort((a, b) => order.get(a.field)! - order.get(b.field)!);
  const choices = options.map((row, index) => {
    const descriptor = descriptors.get(row.field)!;
    const conflict = options.some(other => other.field === row.field && other !== row);
    const key = yearKey(row.field);
    return { ...row, index, label: descriptor.label, group: descriptor.group, unit: descriptor.unit,
      locator: row.locator.slice(0, 500), quote: row.quote.slice(0, 1000), conflict,
      dependsOn: key && key !== row.field && !values[key] ? key : undefined };
  });
  const card = { revision: stored.state.revision, choices, notes: [...notes], missing: wanted.size,
    retrieval: result.retrieval, matchedChunks: seen.size, references: references.slice(0, 5) };
  return { card, checks, documents: docs.map(doc => doc.id), coefficients: false };
}

export type CompletionPlan = Awaited<ReturnType<typeof previewSurveyCompletion>>;
export type CompletionCard = CompletionPlan["card"];

export function selectedRows(card: CompletionCard, selection: string) {
  const indices: unknown = JSON.parse(selection);
  if (!Array.isArray(indices) || !indices.length || indices.length > card.choices.length) throw new EnergyError("请选择需要补填的数据。");
  const rows = indices.map(index => {
    const choice = Number.isSafeInteger(index) && card.choices[index];
    if (!choice) throw new EnergyError("调研补全选项无效。");
    return choice;
  });
  const fields = new Map(rows.map(row => [row.field, row.value]));
  if (fields.size !== rows.length) throw new EnergyError("每个字段只能选择一个值。");
  for (const row of rows) if (row.dependsOn && Number(fields.get(row.dependsOn)) !== row.year) {
    throw new EnergyError("请同时选择与" + row.label + "匹配的账单年度。");
  }
  return rows;
}

export async function applySurveyCompletion(file: string, read: () => Promise<StoredEnergy>, library: OfficeLibrary,
  plan: CompletionPlan, selection: string, ctx: Pick<Context, "signal" | "assertCurrent" | "actor">) {
  const rows = selectedRows(plan.card, selection);
  return withFileTransaction(file, async () => {
    const stored = await read();
    const { state, provenance } = stored;
    checkRevision(plan.card.revision, state.revision);
    const missing = available(stored, plan.coefficients);
    const enabled = new Set((await library.list()).filter(d => d.enabled).map(d => d.id));
    if (rows.some(row => !missing.has(row.field) || plan.documents.includes(row.sourceId) && !enabled.has(row.sourceId)) ||
      !(await Promise.all(plan.checks.map(check => check()))).every(Boolean)) {
      throw new EnergyError("来源或字段已变化，请重新检索后确认。", 409);
    }
    const next = { ...state.values, ...Object.fromEntries(rows.map(row => [row.field, row.value])) };
    const years = [next.historyYear1, next.historyYear2, next.historyYear3].map(Number);
    if (rows.some(row => /^historyYear/u.test(row.field)) && years.some((year, i) =>
      year && years.slice(i + 1).some(later => later && later <= year))) throw new EnergyError("近三年账单年度须按从早到晚排列。");
    const prior = surveyBefore(stored);
    for (const row of rows) {
      state.values[row.field] = row.value;
      const source = row.name + "（" + row.locator + "）";
      provenance[row.field] = source;
      (stored.surveyFieldSelections ??= {})[row.field] = { value: row.value, source, sourceId: row.sourceId,
        evidence: { grade: row.table ? "table_location" : "direct_quote", sourceKind: row.kind, locator: row.locator, quote: row.quote } };
    }
    const { calculations } = evaluateSurvey(state.values);
    const linked = Object.fromEntries(Object.entries(calculations).filter(([, result]) => typeof result.value === "number" &&
      !result.issues?.length && !result.missing.length).map(([key, result]) => [key, result.value]));
    await recordSurveyFeedback(file, stored, prior, "确认补填", ctx.actor);
    state.revision++;
    state.savedAt = null;
    delete state.surveySavedAt;
    await ctx.assertCurrent();
    ctx.signal.throwIfAborted();
    await writeJsonAtomically(file, stored);
    return { status: "updated", applied: rows.length, revision: state.revision, linked, remaining: available(stored).size,
      fields: rows.map(({ field, label, value, unit, name, locator }) => ({ field, label, value, unit, name, locator })) };
  });
}
