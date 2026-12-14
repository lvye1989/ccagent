import { createHash } from "node:crypto";
import { parseFinanceNumber } from "./finance-math.js";
import { currentOfficeFieldId } from "./office-draft-migration.js";
import { annualBillUsageAliases } from "./office-fields.js";
import type { OfficeFallbackErrorSummary } from "./office-input-completeness.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import type { OfficeProjectExecution } from "./office-project-execution.js";
import { resolveOfficeBuildingType } from "./office-report-variants.js";
import type { EnergyField, EnergyProjectInputDefault } from "./types.js";

type Dataset = Awaited<ReturnType<OfficeProjectExecution["learningFeedback"]>>;
type SignedField = Dataset["engineering"][number]["baseline"]["fields"][number];
type ObservedField = SignedField & { evidenceSource: string; sourceDate: string };
type ProfileKey = { buildingType: string; field: string; unit: string; basis: string };

type FallbackError = { status: "quantified" } & OfficeFallbackErrorSummary
  | { status: "insufficient_data"; projectCount: number; unit: string };
export type OfficeFallbackErrorProfile = ProfileKey & { fallbackError: FallbackError };

const minimumProjects = 5;
const identityFields = new Set(["projectName", "projectAddress", "facilityUse"]);
const relatedTransformerLoads = new Set(["transformerLoadPct", "transformerActualKva"]);
const canonicalFieldId = (id: string) => annualBillUsageAliases.get(id) ?? currentOfficeFieldId(id);

function quantile(sorted: readonly number[], fraction: number) {
  const location = fraction * (sorted.length - 1);
  const lower = Math.floor(location);
  const weight = location - lower;
  const start = sorted[lower]!, end = sorted[Math.ceil(location)]!;
  const span = end - start;
  return Number.isFinite(span) ? start + span * weight : start * (1 - weight) + end * weight;
}

function datedActual(field: SignedField): field is ObservedField {
  if (field.kind !== "actual" || !field.evidenceSource?.trim() || !field.sourceDate || !/^\d{4}-\d{2}-\d{2}$/u.test(field.sourceDate)) return false;
  const time = Date.parse(field.sourceDate);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === field.sourceDate;
}

function fallbackError(errors: number[], unit: string): FallbackError {
  const errorUnit = unit === "%" ? "百分点" : unit;
  if (errors.length < minimumProjects) return { status: "insufficient_data", projectCount: errors.length, unit: errorUnit };
  const signed = [...errors].sort((a, b) => a - b);
  const absolute = errors.map(Math.abs).sort((a, b) => a - b);
  return { status: "quantified", projectCount: errors.length, unit: errorUnit, medianSignedError: quantile(signed, 0.5),
    p10SignedError: quantile(signed, 0.1), p90SignedError: quantile(signed, 0.9),
    medianAbsoluteError: quantile(absolute, 0.5), p90AbsoluteError: quantile(absolute, 0.9) };
}

export function officeFallbackBasisFingerprint(field: string, unit: string, fallback: EnergyProjectInputDefault) {
  const value = parseFinanceNumber(fallback.value, unit);
  if (!Number.isFinite(value)) return undefined;
  const sources = (fallback.sources ?? []).map(source => JSON.stringify([source.label, source.url])).sort();
  return createHash("sha256").update(JSON.stringify([field, unit, value, fallback.description.trim(), Boolean(fallback.requiresVerification), sources])).digest("hex");
}

export function matchingOfficeFallbackErrors(profiles: readonly OfficeFallbackErrorProfile[], buildingType: string,
  fields: Iterable<Pick<EnergyField, "id" | "unit">>, defaults: Readonly<Record<string, EnergyProjectInputDefault>>) {
  if (buildingType === "unclassified") return {};
  const eligible = new Map<string, OfficeFallbackErrorSummary>();
  for (const profile of profiles) {
    if (profile.buildingType === buildingType && profile.fallbackError.status === "quantified") {
      const { status: _, ...summary } = profile.fallbackError;
      eligible.set(profile.basis, summary);
    }
  }
  return Object.fromEntries([...fields].flatMap(({ id, unit }) => {
    const fallback = defaults[id];
    const key = unit && fallback && officeFallbackBasisFingerprint(id, unit, fallback);
    const estimate = key ? eligible.get(key) : undefined;
    return estimate ? [[id, estimate] as const] : [];
  }));
}

function counterfactualFallback(target: ObservedField, verified: readonly ObservedField[], unit: string) {
  const targetId = canonicalFieldId(target.id);
  const source = (field: ObservedField) => field.evidenceSource.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
  const targetSource = source(target);
  const values = Object.fromEntries(verified.flatMap(field => {
    const id = canonicalFieldId(field.id);
    if (id === targetId || field.sourceDate > target.sourceDate ||
        relatedTransformerLoads.has(targetId) && relatedTransformerLoads.has(id) ||
        source(field) === targetSource && !identityFields.has(id)) return [];
    return [[id, field.value]];
  }));
  const predicted = officeProjectInputDefaults(values)[targetId];
  if (!predicted) return undefined;
  const basis = officeFallbackBasisFingerprint(targetId, unit, predicted);
  const anonymous = officeProjectInputDefaults({ ...values, projectName: "" })[targetId];
  // A named project's historical constants can contain the observation being assessed.
  if (!basis || !anonymous || basis !== officeFallbackBasisFingerprint(targetId, unit, anonymous)) return undefined;
  return { basis, estimate: parseFinanceNumber(predicted.value, unit) };
}

export function officeFeedbackSignals(datasets: readonly Dataset[]) {
  const approved = datasets.flatMap(dataset => dataset.engineering)
    .filter(run => run.project && run.baseline.approvalFingerprint && run.approval)
    .sort((a, b) => Date.parse(b.approval!.approvedAt) - Date.parse(a.approval!.approvedAt));
  const latest = new Map<string, typeof approved[number]>();
  for (const item of approved) if (!latest.has(item.project!)) latest.set(item.project!, item);
  const measured = new Map(datasets.flatMap(dataset => dataset.measured).map(sample => [sample.completion.id, sample]));
  const measurements = new Map<string, NonNullable<ReturnType<typeof measured.get>>[]>();
  for (const item of measured.values()) {
    const items = measurements.get(item.comparison.schemeId) ?? [];
    items.push(item);
    measurements.set(item.comparison.schemeId, items);
  }
  const defaults = new Map<string, { field: string; unit: string; buildingType: string; values: number[]; errors: number[] }>();
  const profiles = new Map<string, ProfileKey & { errors: number[] }>();
  const cases = [];
  for (const item of latest.values()) {
    const verified = item.baseline.fields.filter(datedActual);
    const values = Object.fromEntries(verified.map(field => [canonicalFieldId(field.id), field.value]));
    const type = resolveOfficeBuildingType(undefined, values.facilityUse)?.id ?? "unclassified";
    const seen = new Set<string>();
    for (const field of verified) {
      const id = canonicalFieldId(field.id);
      if (seen.has(id) || !field.unit || !Object.hasOwn(officeProjectInputDefaults({ ...values, [id]: "" }), id)) continue;
      const amount = parseFinanceNumber(field.value, field.unit);
      if (!Number.isFinite(amount)) continue;
      seen.add(id);
      const key = JSON.stringify([type, id, field.unit]);
      const row = defaults.get(key) ?? { field: id, unit: field.unit, buildingType: type, values: [], errors: [] };
      row.values.push(amount);
      defaults.set(key, row);
      const prediction = counterfactualFallback(field, verified, field.unit);
      if (!prediction) continue;
      const difference = prediction.estimate - amount;
      if (!Number.isFinite(difference)) continue;
      row.errors.push(difference);
      const profileKey = JSON.stringify([type, prediction.basis]);
      const profile = profiles.get(profileKey) ?? { buildingType: type, field: id, unit: field.unit, basis: prediction.basis, errors: [] };
      profile.errors.push(difference);
      profiles.set(profileKey, profile);
    }
    for (const finding of item.baseline.findings) {
      if (finding.evidence.kind !== "actual" || !finding.evidence.sourceDate) continue;
      cases.push({ project: item.project, buildingType: type, baseline: item.baseline.approvalFingerprint,
        finding, approvedScheme: item.id,
        measured: (measurements.get(item.id) ?? []).flatMap(sample => sample.measuredOutcome.savings.map(saving =>
          ({ ...saving, periodStart: sample.completion.periodStart, periodEnd: sample.completion.periodEnd }))) });
    }
  }
  return { schemaVersion: 1, projectCount: latest.size, measurementCount: measured.size,
    defaultDistributions: [...defaults.values()].map(({ values, errors, ...field }) => {
      const ordered = values.sort((a, b) => a - b);
      return { ...field, projectCount: ordered.length, fallbackError: fallbackError(errors, field.unit), ...(ordered.length >= minimumProjects && {
        p10: quantile(ordered, 0.1), median: quantile(ordered, 0.5), p90: quantile(ordered, 0.9),
      }) };
    }), fallbackErrorProfiles: [...profiles.values()].map(({ errors, ...profile }): OfficeFallbackErrorProfile =>
      ({ ...profile, fallbackError: fallbackError(errors, profile.unit) })), diagnosisCases: cases };
}
