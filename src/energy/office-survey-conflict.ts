const sourcePriority = { meter: 4, audit: 3, survey: 2, estimate: 1 } as const;
const maximumComparableRatio = 2;

export type SurveyEvidenceKind = keyof typeof sourcePriority;

/** Set by a verified source adapter after it checks the record and its measurement boundary. */
export type VerifiedSurveyEvidence = Readonly<{
  kind: SurveyEvidenceKind;
  sourceId: string;
  reference: string;
  scope: string;
  periodStart: string;
  periodEnd: string;
  unit: string;
  recordedOn?: string;
  sourceLines?: { start: number; end: number; quote: number };
}>;

type SurveyConflictOption = Readonly<{ fieldId: string; value: number; evidence?: VerifiedSurveyEvidence }>;
type VerifiedOption = Readonly<{ index: number; fieldId: string; value: number; evidence: VerifiedSurveyEvidence }>;

export type SurveyConflictDecision =
  | { status: "no_conflict" }
  | { status: "manual"; reason: "missing_verified_evidence" | "different_fields" | "different_scope" | "different_period" |
      "different_unit" | "outlier" | "ambiguous_source" | "undated_records" | "tied_records" }
  | { status: "resolved"; rule: "higher_source_priority" | "newer_record"; selected: VerifiedOption; comparedSourceIds: string[] };

const unitAliases = new Map([
  ["千瓦时", "kwh"], ["度", "kwh"], ["kwh", "kwh"], ["立方米", "m3"], ["m3", "m3"],
  ["吉焦", "gj"], ["gj", "gj"], ["升", "l"], ["l", "l"],
]);

function scopeLabel(value: string): string {
  const normalized = value.normalize("NFKC").trim().replace(/\s+/gu, " ");
  return /^(?:未知|不详|待核|待确认|n\/a|-)?$/iu.test(normalized) ? "" : normalized;
}

function calendarDay(value: string): boolean {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/u.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function verifiedOption(option: SurveyConflictOption, index: number): VerifiedOption | undefined {
  const evidence = option.evidence;
  if (!evidence || !Object.hasOwn(sourcePriority, evidence.kind) || !scopeLabel(option.fieldId) || !scopeLabel(evidence.sourceId) ||
      !scopeLabel(evidence.reference) || !calendarDay(evidence.periodStart) || !calendarDay(evidence.periodEnd) ||
      evidence.periodStart > evidence.periodEnd) return;
  const scope = scopeLabel(evidence.scope);
  const unit = scopeLabel(evidence.unit);
  if (!scope || !unit) return;
  const { recordedOn } = evidence;
  if (recordedOn && (!calendarDay(recordedOn) || evidence.kind !== "estimate" && recordedOn < evidence.periodEnd)) return;
  return { index, fieldId: option.fieldId, value: option.value, evidence: { ...evidence, scope, unit: unitAliases.get(unit.toLowerCase()) ?? unit } };
}

/** Compare only facts with independently verified scope, exact dates and units. Values already use the stated unit. */
export function adjudicateSurveyConflict(options: readonly SurveyConflictOption[]): SurveyConflictDecision {
  const values = [...new Set(options.map(option => option.value))];
  if (values.length < 2) return { status: "no_conflict" };
  const candidates: VerifiedOption[] = [];
  for (const [index, option] of options.entries()) {
    const candidate = verifiedOption(option, index);
    if (!candidate) return { status: "manual", reason: "missing_verified_evidence" };
    candidates.push(candidate);
  }
  const first = candidates[0]!;
  if (candidates.some(item => item.fieldId !== first.fieldId)) return { status: "manual", reason: "different_fields" };
  if (candidates.some(item => item.evidence.scope !== first.evidence.scope)) return { status: "manual", reason: "different_scope" };
  if (candidates.some(({ evidence }) => evidence.periodStart !== first.evidence.periodStart || evidence.periodEnd !== first.evidence.periodEnd)) {
    return { status: "manual", reason: "different_period" };
  }
  if (candidates.some(item => item.evidence.unit !== first.evidence.unit)) return { status: "manual", reason: "different_unit" };
  const smallest = Math.min(...values);
  if (!values.every(Number.isFinite) || smallest <= 0 || Math.max(...values) / smallest >= maximumComparableRatio) {
    return { status: "manual", reason: "outlier" };
  }

  const valueBySource = new Map<string, number>();
  for (const { value, evidence } of candidates) {
    const previous = valueBySource.get(evidence.sourceId);
    if (previous !== undefined && value !== previous) return { status: "manual", reason: "ambiguous_source" };
    valueBySource.set(evidence.sourceId, value);
  }
  const highest = Math.max(...candidates.map(item => sourcePriority[item.evidence.kind]));
  let contenders = candidates.filter(item => sourcePriority[item.evidence.kind] === highest);
  let rule: "higher_source_priority" | "newer_record" = "higher_source_priority";
  if (new Set(contenders.map(item => item.value)).size > 1) {
    if (contenders.some(item => !item.evidence.recordedOn)) return { status: "manual", reason: "undated_records" };
    const latest = contenders.map(item => item.evidence.recordedOn!).sort().at(-1);
    contenders = contenders.filter(item => item.evidence.recordedOn === latest);
    if (new Set(contenders.map(item => item.value)).size > 1) return { status: "manual", reason: "tied_records" };
    rule = "newer_record";
  }
  const selected = contenders.sort((left, right) => left.evidence.sourceId.localeCompare(right.evidence.sourceId, "en"))[0]!;
  return { status: "resolved", rule, selected, comparedSourceIds: [...valueBySource.keys()].sort() };
}
