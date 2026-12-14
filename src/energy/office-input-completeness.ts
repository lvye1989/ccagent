import type { EnergyCalculations, EnergyField, EnergyProjectInputDefault } from "./types.js";

export type OfficeInputCompletenessStatus = "ready" | "provisional" | "blocked";
type FieldDefinition = Pick<EnergyField, "id" | "label" | "unit">;
export type OfficeFallbackErrorSummary = { projectCount: number; unit: string; medianSignedError: number; p10SignedError: number;
  p90SignedError: number; medianAbsoluteError: number; p90AbsoluteError: number };
type FallbackError = { error: "unquantified"; reason: string } | { error: "observed"; observed: OfficeFallbackErrorSummary };
type FallbackRisk = ({ field: string; kind: "default" } & FallbackError) | { field: string; kind: "linked" | "evidence"; error: "unquantified" }
  | { kind: "estimate"; basis: string; error: "unquantified"; reason: string };

export type OfficeInputCompleteness = {
  status: OfficeInputCompletenessStatus;
  counts: Record<OfficeInputCompletenessStatus, number>;
  fields: Array<FieldDefinition & { uses: string[]; status: "supplied" | "missing" | "defaulted" | "linked" | "needs_review" | "conflicted";
    fallback?: { value: string; basis: string; sources?: EnergyProjectInputDefault["sources"] } & FallbackError }>;
  calculations: Array<{ id: string; label: string; unit: string; status: OfficeInputCompletenessStatus;
    missing: string[]; conflicts: string[]; issues: string[]; risks: FallbackRisk[] }>;
};

type Input = {
  values: Readonly<Record<string, string>>;
  linkedValues: Readonly<Record<string, string>>;
  defaults: Readonly<Record<string, EnergyProjectInputDefault>>;
  calculations: EnergyCalculations;
  dependencies: ReadonlyMap<string, ReadonlySet<string>>;
  fields: Iterable<FieldDefinition>;
  conflicts?: readonly { field: string; resolved?: string }[];
  calculationIds?: readonly string[];
  requiredReportFields?: ReadonlySet<string>;
  provisionalEvidence?: ReadonlySet<string>;
  fallbackErrors?: Readonly<Record<string, OfficeFallbackErrorSummary>>;
};

const fallbackError = { error: "unquantified", reason: "缺少同口径的实测值或核定区间，暂无法量化偏差。" } as const;

function inputFields(root: string, dependencies: Input["dependencies"]): Set<string> {
  const leaves = new Set<string>();
  const visited = new Set<string>();
  function collect(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    const inputs = dependencies.get(id);
    if (inputs) for (const field of inputs) collect(field);
    else leaves.add(id);
  }
  collect(root);
  return leaves;
}

export function buildOfficeInputCompleteness(input: Input): OfficeInputCompleteness {
  const fields = new Map([...input.fields].map(({ id, label, unit }): [string, FieldDefinition] => [id, { id, label, ...(unit && { unit }) }]));
  function uncertainty(id: string): FallbackError {
    const observed = input.fallbackErrors?.[id];
    const unit = fields.get(id)?.unit;
    if (observed && observed.projectCount >= 5 && (observed.unit === unit || unit === "%" && observed.unit === "百分点")) {
      return { error: "observed", observed };
    }
    return fallbackError;
  }
  const conflicted = new Set(input.conflicts?.filter(item => item.resolved === undefined).map(item => item.field));
  const appliedDefaults = new Map(Object.entries(input.defaults).filter(([id, entry]) => !input.values[id]?.trim()
    && input.linkedValues[id] === entry.value && fields.has(id)));
  const linked = new Set(Object.entries(input.linkedValues).filter(([id, value]) => !input.values[id]?.trim()
    && value.trim() && !appliedDefaults.has(id) && fields.has(id)).map(([id]) => id));
  const invalid = new Set<string>();
  const uses = new Map<string, string[]>();
  const counts: OfficeInputCompleteness["counts"] = { ready: 0, provisional: 0, blocked: 0 };
  const calculations: OfficeInputCompleteness["calculations"] = [];
  for (const id of input.requiredReportFields ?? []) {
    if (!fields.has(id)) continue;
    for (const field of new Set([id, ...inputFields(id, input.dependencies)])) uses.set(field, ["report"]);
  }
  for (const id of input.calculationIds ?? Object.keys(input.calculations)) {
    const result = input.calculations[id];
    if (!result) continue;
    const leaves = inputFields(id, input.dependencies);
    const possiblyMissing = [...new Set([...result.missing, ...(result.issues ?? []).flatMap(issue => issue.fields)])];
    const affected = new Set([...leaves, ...possiblyMissing]);
    const conflicts = [...affected].filter(field => fields.has(field) && conflicted.has(field));
    const missing = possiblyMissing.filter(field => fields.has(field));
    for (const field of possiblyMissing) if (input.values[field]?.trim()) invalid.add(field);
    const notApplicable = result.displayValue === "—";
    const risks: FallbackRisk[] = [];
    if (!notApplicable) {
      for (const field of leaves) {
        if (appliedDefaults.has(field)) risks.push({ field, kind: "default", ...uncertainty(field) });
        else if (linked.has(field)) risks.push({ field, kind: "linked", error: fallbackError.error });
        else if (input.provisionalEvidence?.has(field)) risks.push({ field, kind: "evidence", error: fallbackError.error });
      }
      if (result.estimateBasis) risks.push({ kind: "estimate", basis: result.estimateBasis, ...fallbackError });
      else if (result.displayValue?.startsWith("初算") && !risks.length) risks.push({ kind: "estimate", basis: "采用公式内的初算口径。", ...fallbackError });
    }
    const supported = (result.value !== null && Number.isFinite(result.value)) || typeof result.estimate === "number" ||
      Boolean(result.displayValue && !/^【?待核/u.test(result.displayValue));
    const status = conflicts.length || !supported ? "blocked" : risks.length ? "provisional" : "ready";
    for (const field of affected) {
      if (!fields.has(field)) continue;
      const list = uses.get(field) ?? [];
      list.push(id);
      uses.set(field, list);
    }
    counts[status]++;
    calculations.push({ id, label: result.label, unit: result.unit, status, missing, conflicts,
      issues: (result.issues ?? []).map(issue => issue.message), risks });
  }
  const definitions = [...fields.values()].filter(field => uses.has(field.id)).map((field) => {
      const fallback = input.defaults[field.id];
      const status = conflicted.has(field.id) ? "conflicted" : invalid.has(field.id) || input.provisionalEvidence?.has(field.id) ? "needs_review"
        : input.values[field.id]?.trim() ? "supplied" : appliedDefaults.has(field.id) ? "defaulted" : linked.has(field.id) ? "linked" : "missing";
      return { ...field, uses: uses.get(field.id) ?? [], status,
        ...(fallback && { fallback: { value: fallback.value, basis: fallback.description, sources: fallback.sources, ...uncertainty(field.id) } }) };
    }) satisfies OfficeInputCompleteness["fields"];
  const requiredInputs = definitions.filter(field => input.requiredReportFields?.has(field.id) && !input.calculations[field.id]);
  return { status: counts.blocked || requiredInputs.some(field => field.status === "missing" || field.status === "conflicted") ? "blocked"
    : counts.provisional || requiredInputs.some(field => field.status !== "supplied") ? "provisional" : "ready", counts, calculations,
    fields: definitions };
}
