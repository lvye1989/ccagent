import { equivalent } from "./office-workbench-input.js";
import type { EnergyConflict } from "./types.js";

type TaskConflicts = { taskId: string; conflicts: readonly EnergyConflict[] };
type AutomaticRule = "higher_source_priority" | "newer_record";
type PendingReason = NonNullable<EnergyConflict["reviewReason"]> | "unspecified";

function recordedTimestamp(value: string | undefined): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function genuineConflict(conflict: EnergyConflict) {
  const options = conflict.options;
  return Boolean(conflict.field?.trim()) && Array.isArray(options) && options.length > 1 &&
    options.every(option => typeof option?.value === "string" && option.value.trim()) &&
    options.some(option => !equivalent(option.value, options[0]!.value));
}

function recordedAutomaticRule(conflict: EnergyConflict): AutomaticRule | undefined {
  const record = conflict.adjudication;
  if (record?.rule !== "higher_source_priority" && record?.rule !== "newer_record") return;
  if (!recordedTimestamp(record.at) || !Array.isArray(record.sourceIds)) return;
  const verifiedSourceIds = new Set<string>();
  for (const { sourceId, evidence } of conflict.options) {
    if (!sourceId || sourceId !== evidence?.sourceClassification?.sourceId ||
      (evidence.grade !== "direct_quote" && evidence.grade !== "table_location")) return;
    verifiedSourceIds.add(sourceId);
  }
  if (verifiedSourceIds.size >= 2 && record.sourceIds.length === verifiedSourceIds.size &&
    new Set(record.sourceIds).size === verifiedSourceIds.size && record.sourceIds.every(id => verifiedSourceIds.has(id))) {
    return record.rule;
  }
}

/** Compares the first committed routing of the retained conflicts with a manual-only policy on those same groups. */
export function officeSurveyConflictMetrics(tasks: readonly TaskConflicts[]) {
  const taskGroups = new Map<string, Set<string>>();
  const automaticRules = { higher_source_priority: 0, newer_record: 0 };
  const pendingReasons: Record<PendingReason, number> = {
    missing_verified_evidence: 0, different_fields: 0, different_scope: 0, different_period: 0,
    different_unit: 0, outlier: 0, ambiguous_source: 0, undated_records: 0, tied_records: 0, unspecified: 0,
  };
  const current = { pendingManual: 0, automatedResolved: 0, manualResolved: 0, legacyResolved: 0,
    unverifiedResolved: 0, automaticRules, pendingReasons };
  let conflictGroups = 0;
  let excludedGroups = 0;
  let actualManualEntries = 0;
  let avoidedEntries = 0;

  for (const { taskId, conflicts } of tasks) {
    const seen = taskGroups.get(taskId) ?? new Set<string>();
    taskGroups.set(taskId, seen);
    for (const conflict of conflicts) {
      if (!conflict?.id || seen.has(conflict.id) || !genuineConflict(conflict)) {
        excludedGroups++;
        continue;
      }
      seen.add(conflict.id);
      conflictGroups++;
      let automaticRule: AutomaticRule | undefined;
      const { adjudication, firstDisposition, resolved } = conflict;
      if (resolved === undefined) {
        current.pendingManual++;
        const reason = conflict.reviewReason;
        pendingReasons[reason && Object.hasOwn(pendingReasons, reason) ? reason : "unspecified"]++;
      } else if (typeof resolved !== "string" || !conflict.options.some(option => equivalent(option.value, resolved))) {
        current.unverifiedResolved++;
      } else if (!adjudication) {
        current.legacyResolved++;
      } else if (adjudication.rule === "manual" && recordedTimestamp(adjudication.at)) {
        current.manualResolved++;
      } else if ((automaticRule = recordedAutomaticRule(conflict))) {
        current.automatedResolved++;
        automaticRules[automaticRule]++;
      } else {
        current.unverifiedResolved++;
      }

      // A later automatic resolution does not erase a documented initial manual queue entry.
      if (!recordedTimestamp(firstDisposition?.at)) continue;
      if (firstDisposition?.kind === "manual_queue") {
        actualManualEntries++;
      } else if (firstDisposition?.kind === "automatic" && automaticRule && firstDisposition.at >= adjudication!.at) {
        avoidedEntries++;
      }
    }
  }
  const manualOnlyBaseline = actualManualEntries + avoidedEntries;
  return {
    schemaVersion: 1,
    scope: "active-account-workspace-tasks",
    basis: "same-retained-groups-manual-only",
    taskCount: taskGroups.size,
    conflictGroups,
    excludedGroups,
    current,
    observedReviewEntries: {
      manualOnlyBaseline, actualManualEntries, avoidedEntries,
      unknownFirstDisposition: conflictGroups - manualOnlyBaseline,
      reductionRate: manualOnlyBaseline > 0 ? avoidedEntries / manualOnlyBaseline : null,
    },
  } as const;
}
