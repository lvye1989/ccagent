import { createHash } from "node:crypto";
import type { StagedOfficeSurvey } from "./office-survey-staging.js";
import { officeTemplate } from "./template.js";
import { surveyEvidenceGradeRank, type SurveyEvidenceGrade } from "./survey-evidence-metadata.js";
import type { EnergyCalculations, EnergyConflict, EnergyOption, EnergyReportCitation, EnergySource } from "./types.js";

export type OfficeReportMetric = {
  id: string;
  label: string;
  unit?: string;
  value: string | number | null;
  expression?: string;
  source?: string;
};

export type OfficeReportFact = Readonly<OfficeReportMetric & {
  status: "confirmed" | "calculated" | "estimated" | "conflict" | "missing";
  dependencies: readonly string[];
  evidenceIds: readonly string[];
  evidenceGrade?: SurveyEvidenceGrade;
}>;

export type OfficeReportSourceEvidence = Readonly<Omit<EnergyReportCitation, "marker" | "evidenceId"> & {
  id: string;
  kind: "survey" | "archive";
  field?: string;
  scopes?: readonly string[];
  grade: SurveyEvidenceGrade;
  estimatedSource?: true;
}>;

export type OfficeReportAnchorPack = Readonly<{
  fingerprint: string;
  facts: Readonly<Record<string, OfficeReportFact>>;
  evidence: readonly OfficeReportSourceEvidence[];
}>;

type AnchorInputs = {
  values: Readonly<Record<string, string>>;
  calculations?: EnergyCalculations;
  linkedValues?: Readonly<Record<string, string>>;
  defaultedFields?: ReadonlySet<string>;
  provenance?: Readonly<Record<string, string>>;
  conflicts?: readonly EnergyConflict[];
  sources?: readonly EnergySource[];
  selections?: Readonly<Record<string, EnergyOption>>;
  survey?: Readonly<Record<string, StagedOfficeSurvey>>;
  dependencies?: ReadonlyMap<string, ReadonlySet<string>>;
  metrics?: readonly OfficeReportMetric[];
  archive?: readonly (EnergyReportCitation & { scope: string })[];
};

export function officeReportFingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const definitions = new Map(officeTemplate.fields.map(field => [field.id, field]));

function sourceEvidence(input: AnchorInputs, conflicts: ReadonlySet<string>) {
  const records = new Map<string, OfficeReportSourceEvidence>();
  function add(evidence: Omit<OfficeReportSourceEvidence, "id" | "scopes">, scope?: string, family?: string) {
    const id = officeReportFingerprint([family ?? evidence.documentId, evidence.kind, evidence.field, family ? undefined : evidence.locator, evidence.quote]).slice(0, 24);
    const prior = records.get(id);
    const scopes = scope ? Object.freeze([...new Set([...(prior?.scopes ?? []), scope])].sort()) : undefined;
    records.set(id, Object.freeze({ ...evidence, id, ...(scopes && { scopes }) }));
  }

  for (const { id: documentId, name, status, supersededBy, revisionFamily } of input.sources ?? []) {
    const survey = status === "processed" && !supersededBy ? input.survey?.[documentId] : undefined;
    if (!survey) continue;
    const normalize = (text: string) => text.normalize("NFKC").replace(/[\s,，]/gu, "");
    const outdatedQuotes = survey.facts.filter(fact => conflicts.has(fact.field) || input.values[fact.field]?.trim() !== fact.value.trim())
      .map(fact => (fact.evidence?.quote || fact.reference || "").trim()).filter(quote => quote.length >= 8).map(normalize);
    for (const [index, note] of survey.notes.entries()) {
      const quote = note.trim().slice(0, 1000);
      const candidate = normalize(quote);
      if (candidate && !outdatedQuotes.some(line => line.includes(candidate) || candidate.includes(line))) {
        add({ documentId, name, locator: `调研摘录 ${index + 1}`, quote, kind: "survey", grade: "direct_quote" }, undefined, revisionFamily ?? documentId);
      }
    }
    for (const { field, value, reference, evidence } of survey.facts) {
      if (conflicts.has(field) || !value.trim() || value.trim() !== input.values[field]?.trim()) continue;
      const definition = definitions.get(field);
      if (!definition) continue;
      const quote = evidence?.quote ?? `${definition.label}：${value.trim()}${definition.unit ? ` ${definition.unit}` : ""}`.slice(0, 1000);
      add({ documentId, name, locator: evidence?.locator || reference || definition.label, quote, field, kind: "survey",
        grade: evidence?.grade ?? "model_inference",
        ...((evidence?.sourceKind === "estimate" || evidence?.sourceClassification?.kind === "estimate") && { estimatedSource: true }) },
        undefined, revisionFamily ?? documentId);
    }
  }
  const uploadedIds = new Set(input.sources?.map(source => source.id));
  for (const [field, { sourceId, source, value, evidence }] of Object.entries(input.selections ?? {})) {
    if (!evidence || !sourceId || uploadedIds.has(sourceId) || conflicts.has(field) ||
      !evidence.quote.trim() || value.trim() !== input.values[field]?.trim() || source !== input.provenance?.[field]) continue;
    add({ documentId: sourceId, name: source, locator: evidence.locator ?? definitions.get(field)?.label ?? field,
      quote: evidence.quote, field, kind: "survey", grade: evidence.grade });
  }
  for (const { documentId, name, locator, page, quote, scope } of input.archive ?? []) {
    if (quote.trim()) add({ documentId, name, locator, page, quote: quote.trim().slice(0, 1000), kind: "archive", grade: "direct_quote" }, scope);
  }
  return Object.freeze([...records.values()].sort((a, b) => a.id.localeCompare(b.id)));
}

export function buildOfficeReportAnchorPack(input: AnchorInputs): OfficeReportAnchorPack {
  const conflicts = new Set((input.conflicts ?? []).flatMap(item => item.resolved === undefined ? [item.field] : []));
  const dependents = new Map<string, string[]>();
  for (const [id, fieldIds] of input.dependencies ?? []) {
    for (const field of fieldIds) {
      const ids = dependents.get(field) ?? [];
      ids.push(id);
      dependents.set(field, ids);
    }
  }
  for (const id of conflicts) for (const dependent of dependents.get(id) ?? []) conflicts.add(dependent);
  const evidence = sourceEvidence(input, conflicts);
  const evidenceByField = new Map<string, string[]>();
  const grades = new Map<string, OfficeReportSourceEvidence>();
  for (const item of evidence) {
    if (!item.field) continue;
    const ids = evidenceByField.get(item.field) ?? [];
    ids.push(item.id);
    evidenceByField.set(item.field, ids);
    const previous = grades.get(item.field);
    if (!previous || (previous.estimatedSource && !item.estimatedSource) ||
      Boolean(previous.estimatedSource) === Boolean(item.estimatedSource) && surveyEvidenceGradeRank[item.grade] > surveyEvidenceGradeRank[previous.grade]) {
      grades.set(item.field, item);
    }
  }
  const knownEstimates = new Set(input.defaultedFields);
  for (const [id, item] of grades) if (item.grade === "model_inference" || item.estimatedSource) knownEstimates.add(id);
  for (const [id, calculation] of Object.entries(input.calculations ?? {})) if (calculation.estimateBasis) knownEstimates.add(id);
  for (const id of knownEstimates) for (const dependent of dependents.get(id) ?? []) knownEstimates.add(dependent);
  const metrics = new Map(input.metrics?.map(metric => [metric.id, metric]));
  const ids = new Set([...definitions.keys(), ...Object.keys(input.values), ...Object.keys(input.linkedValues ?? {}),
    ...Object.keys(input.calculations ?? {}), ...metrics.keys()]);
  const facts = Object.freeze(Object.fromEntries([...ids].sort().map(id => {
    const definition = definitions.get(id);
    const calculation = input.calculations?.[id];
    const metric = metrics.get(id);
    const effective = input.linkedValues?.[id] ?? input.values[id];
    const conflicted = conflicts.has(id);
    const value = conflicted ? null : calculation ? calculation.displayValue ?? calculation.value
      : effective?.trim() || (metric?.value ?? null);
    const estimate = knownEstimates.has(id) || (!calculation && !input.values[id]?.trim() && effective?.trim());
    const status = conflicted ? "conflict" : value == null ? "missing" : estimate
      ? "estimated" : calculation || metric ? "calculated" : "confirmed";
    const fact: OfficeReportFact = Object.freeze({ id, label: definition?.label ?? calculation?.label ?? metric?.label ?? id,
      unit: definition?.unit ?? calculation?.unit ?? metric?.unit, value, status,
      expression: calculation?.expression ?? metric?.expression, source: input.provenance?.[id] ?? calculation?.estimateBasis ?? metric?.source,
      dependencies: Object.freeze([...(input.dependencies?.get(id) ?? [])].sort()),
      evidenceIds: Object.freeze(evidenceByField.get(id) ?? []),
      evidenceGrade: calculation || metric ? "calculated" : grades.get(id)?.grade,
    });
    return [id, fact];
  })));
  return Object.freeze({ fingerprint: officeReportFingerprint([facts, evidence]), facts, evidence });
}

export function selectOfficeReportAnchors(pack: OfficeReportAnchorPack, options: {
  fields?: Iterable<string>;
  terms?: readonly string[];
  evidenceLimit?: number;
  scope?: string;
} = {}) {
  const fields = options.fields ? new Set(options.fields) : new Set(Object.keys(pack.facts));
  const facts = [...fields].sort().flatMap(id => Object.hasOwn(pack.facts, id) ? [pack.facts[id]!] : []);
  const dependencies = new Map(facts.map(fact => [fact.id, fact]));
  function collect(fact: OfficeReportFact) {
    for (const id of fact.dependencies) {
      if (dependencies.has(id) || !Object.hasOwn(pack.facts, id)) continue;
      const dependency = pack.facts[id]!;
      dependencies.set(id, dependency);
      collect(dependency);
    }
  }
  facts.forEach(collect);
  const evidence = pack.evidence.flatMap(item => {
    const termHits = options.terms?.filter(term => item.quote.includes(term) || item.locator.includes(term)).length ?? 0;
    if (item.scopes && options.scope && !item.scopes.includes(options.scope)) return [];
    if (item.field && !dependencies.has(item.field)) return [];
    const score = (item.field ? 2 : 0) + termHits + (item.grade === "model_inference" ? -1 : 0);
    return !options.terms?.length || score > 0 ? [{ item, score }] : [];
  }).sort((left, right) => right.score - left.score || left.item.id.localeCompare(right.item.id))
    .slice(0, options.evidenceLimit ?? pack.evidence.length).map(({ item }) => item);
  const fingerprint = officeReportFingerprint([[...dependencies.values()].sort((a, b) => a.id.localeCompare(b.id)), evidence.map(item => [item.id, item.grade])]);
  return { fingerprint, facts, evidence };
}
