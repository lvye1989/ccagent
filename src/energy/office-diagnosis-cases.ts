import { createHash } from "node:crypto";
import { officeEnergyDirections } from "./office-database-baseline.js";
import { currentOfficeFieldId } from "./office-draft-migration.js";
import { EnergyError } from "./energy-error.js";
import type { OfficeProjectExecution } from "./office-project-execution.js";
import { resolveOfficeBuildingType } from "./office-report-variants.js";

type Dataset = Awaited<ReturnType<OfficeProjectExecution["learningFeedback"]>>;
type Engineering = Dataset["engineering"][number];
type Measured = Dataset["measured"][number];

type SearchOptions = {
  query?: string;
  buildingType?: string;
  direction?: string;
  measuredOnly?: boolean;
  limit?: number;
};

const directionLabels = new Map<string, string>(officeEnergyDirections.map(({ id, label }) => [id, label]));

function calendarDate(value: string | undefined): value is string {
  if (!value) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function linkage(schemeId: string, schemeFingerprint: string, candidateId: string, baseline: {
  version: number;
  approvalFingerprint?: string;
  projectDataFingerprint: string;
}) {
  return JSON.stringify([schemeId, schemeFingerprint, candidateId, baseline.version, baseline.approvalFingerprint, baseline.projectDataFingerprint]);
}

function measuredPeriods(datasets: readonly Dataset[]) {
  const byScheme = new Map<string, Map<string, Measured>>();
  for (const { measured } of datasets) {
    for (const sample of measured) {
      const { comparison, baseline, completion } = sample;
      if (completion.kind !== "settlement_approved" || !completion.id || !completion.resultFingerprint ||
        !Number.isInteger(completion.revision) || completion.revision < 1 ||
        !Number.isFinite(Date.parse(completion.approvedAt)) || !calendarDate(completion.periodStart) ||
        !calendarDate(completion.periodEnd) || completion.periodStart > completion.periodEnd ||
        !comparison.fingerprint || !comparison.engineeringApproval?.candidateId ||
        !baseline.approvalFingerprint || !baseline.projectDataFingerprint) continue;
      const key = linkage(comparison.schemeId, comparison.fingerprint, comparison.engineeringApproval.candidateId, baseline);
      const periods = byScheme.get(key) ?? new Map<string, Measured>();
      periods.set(JSON.stringify([completion.id, completion.revision, completion.resultFingerprint]), sample);
      byScheme.set(key, periods);
    }
  }
  return byScheme;
}

function verifiedBuildingType(item: Engineering) {
  const uses = item.baseline.fields.filter(field => currentOfficeFieldId(field.id) === "facilityUse" &&
    field.kind === "actual" && field.evidenceSource?.trim() && calendarDate(field.sourceDate));
  const types = [...new Set(uses.map(field => resolveOfficeBuildingType(undefined, field.value)))];
  return types.length === 1 ? types[0] : undefined;
}

/** Historical signed observations, with entire approved-scheme M&V results kept at their original accounting boundary. */
export function officeDiagnosisCases(datasets: readonly Dataset[]) {
  const byScheme = measuredPeriods(datasets);
  const cases = new Map<string, OfficeDiagnosisCase>();
  for (const { engineering } of datasets) {
    for (const item of engineering) {
      const { project, approval, baseline, fingerprint: schemeFingerprint } = item;
      if (!project || !schemeFingerprint || !approval?.candidateId || !Number.isFinite(Date.parse(approval.approvedAt)) ||
        !baseline.approvalFingerprint || !baseline.projectDataFingerprint) continue;
      const approvedScheme = item.id;
      const approvedCandidate = approval.candidateId;
      const key = linkage(approvedScheme, schemeFingerprint, approvedCandidate, baseline);
      const measured = [...(byScheme.get(key)?.values() ?? [])]
        .sort((a, b) => b.completion.periodEnd.localeCompare(a.completion.periodEnd) ||
          a.completion.id.localeCompare(b.completion.id) || b.completion.revision - a.completion.revision)
        .flatMap(({ completion, measuredOutcome }) => measuredOutcome.savings.flatMap(saving =>
          saving.sourceIds.some(id => id.trim()) && Number.isFinite(saving.savings) && saving.unit.trim() ? [{ ...saving,
            settlementId: completion.id, settlementRevision: completion.revision, resultFingerprint: completion.resultFingerprint,
            periodStart: completion.periodStart, periodEnd: completion.periodEnd, approvedAt: completion.approvedAt,
          }] : []));
      const building = verifiedBuildingType(item);
      for (const finding of baseline.findings) {
        if (finding.evidence.kind !== "actual" || !calendarDate(finding.evidence.sourceDate) ||
          !finding.evidence.source?.trim() || !finding.observation?.trim()) continue;
        const id = createHash("sha256").update(JSON.stringify([project, approvedScheme, schemeFingerprint, finding.id])).digest("hex");
        const row = { id, project, buildingType: building?.id ?? "unclassified", buildingTypeLabel: building?.label ?? "未分类",
          directionLabel: directionLabels.get(finding.direction ?? "") ?? "未分类", baseline: baseline.approvalFingerprint, baselineVersion: baseline.version,
          projectDataFingerprint: baseline.projectDataFingerprint, finding, approvedScheme, schemeFingerprint, approvedCandidate,
          approvedAt: approval.approvedAt, measurementBasis: "approved_scheme" as const, measured };
        if (!cases.has(id)) cases.set(id, row);
      }
    }
  }
  return [...cases.values()].sort((a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt) || a.id.localeCompare(b.id));
}

type OfficeDiagnosisCase = {
  id: string;
  project: string;
  buildingType: string;
  buildingTypeLabel: string;
  directionLabel: string;
  baseline: string;
  baselineVersion: number;
  projectDataFingerprint: string;
  finding: Engineering["baseline"]["findings"][number];
  approvedScheme: string;
  schemeFingerprint: string;
  approvedCandidate: string;
  approvedAt: string;
  measurementBasis: "approved_scheme";
  measured: (Measured["measuredOutcome"]["savings"][number] & {
    settlementId: string;
    settlementRevision: number;
    resultFingerprint: string;
    periodStart: string;
    periodEnd: string;
    approvedAt: string;
  })[];
};

const normalized = (value: string) => value.normalize("NFKC").toLowerCase();

export function searchOfficeDiagnosisCases(datasets: readonly Dataset[], options: SearchOptions = {}) {
  const { query = "", buildingType: requestedBuilding, direction, measuredOnly = false, limit = 20 } = options;
  const buildingType = requestedBuilding === "unclassified" ? requestedBuilding
    : typeof requestedBuilding === "string" ? resolveOfficeBuildingType(undefined, requestedBuilding)?.id : undefined;
  if (typeof query !== "string" || query.length > 300 || !Number.isInteger(limit) || limit < 1 || limit > 50 ||
    typeof measuredOnly !== "boolean" || requestedBuilding !== undefined && !buildingType ||
    direction !== undefined && direction !== "uncategorized" && !directionLabels.has(direction)) {
    throw new EnergyError("请使用有效的案例检索条件。", 422, "ENERGY_DIAGNOSIS_QUERY");
  }
  const terms = [...new Set(normalized(query).split(/[\s,，、；;。]+/u).filter(Boolean))];
  const ranked = officeDiagnosisCases(datasets).flatMap(row => {
    const category = row.finding.direction ?? "uncategorized";
    if (buildingType && row.buildingType !== buildingType || direction && category !== direction || measuredOnly && !row.measured.length) return [];
    const label = normalized([row.finding.label, row.finding.evidence.fieldId, category, row.directionLabel, row.buildingTypeLabel].join(" "));
    const text = normalized(`${label}\n${row.finding.observation}\n${row.finding.evidence.source}`);
    return terms.every(term => text.includes(term)) ? [{ row, relevance: terms.filter(term => label.includes(term)).length }] : [];
  }).sort((a, b) => b.relevance - a.relevance);
  return { basis: "historical_project_examples" as const, total: ranked.length, items: ranked.slice(0, limit).map(({ row }) => row) };
}
