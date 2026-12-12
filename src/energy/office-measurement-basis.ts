import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { StoredEnergy } from "./office-draft-migration.js";
import type { OfficeMeasurementData } from "./office-measurement-inputs.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { officeProjectInputDefaults } from "./office-project-defaults.js";
import { surveyValues } from "./office-workbench-input.js";

const measurementCalculations = ["baselineYearUsed", "baselineWater", "basisWaterPrice", "basisElectricityPrice",
  "lightingRetrofitElectricityKwh", "solarAnnualElectricityUsedKwh"];

function describeCalculation(id: string, dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  values: Readonly<Record<string, string>>, sources: Readonly<Record<string, string>>) {
  const seen = new Set<string>();
  const labels = new Set<string>();
  function visit(field: string) {
    if (seen.has(field)) return;
    seen.add(field);
    if (values[field]?.trim() && sources[field]) labels.add(sources[field]);
    for (const input of dependencies.get(field) ?? []) visit(input);
  }
  visit(id);
  const unique = [...labels];
  return unique.length > 3 ? `${unique.slice(0, 3).join("、")}等 ${unique.length} 项资料` : unique.join("、");
}

export function measurementData({ state, provenance, databaseBaselines }: StoredEnergy, projectOnly: boolean): OfficeMeasurementData {
  const excludedInputIds = new Set(state.conflicts.filter(conflict => conflict.resolved === undefined).map(conflict => conflict.field));
  const approved = databaseBaselines?.at(-1);
  const surveySources = { ...provenance };
  const values = surveyValues(state.values);
  for (const field of approved?.projectData?.fields ?? []) {
    if (field.value !== values[field.id] || field.source !== provenance[field.id]) continue;
    if (field.kind === "demo" && projectOnly) {
      excludedInputIds.add(field.id);
    } else if (field.evidenceSource && field.sourceDate && (field.kind === "actual" || field.kind === "estimate")) {
      const status = field.kind === "actual" ? "已签认" : "估算依据";
      surveySources[field.id] = `${status} · 基线 v${approved!.version} · ${field.evidenceSource}（${field.sourceDate}）`;
    }
  }
  for (const id of excludedInputIds) delete values[id];

  const projectDefaults = Object.fromEntries(Object.entries(officeProjectInputDefaults(values)).filter(([id]) => !excludedInputIds.has(id)));
  const linkedValues = Object.fromEntries(Object.entries(projectDefaults).filter(([id]) => !values[id]?.trim()).map(([id, entry]) => [id, entry.value]));
  const dependencies = new Map<string, Set<string>>();
  const calculations = calculateOfficeFields({ ...values, ...linkedValues }, dependencies, new Set(Object.keys(linkedValues)));
  if (excludedInputIds.size) {
    const blocked = new Set(excludedInputIds);
    let added = true;
    while (added) {
      added = false;
      for (const [id, inputs] of dependencies) {
        if (blocked.has(id) || ![...inputs].some(input => blocked.has(input))) continue;
        blocked.add(id);
        added = true;
      }
    }
    for (const id of blocked) delete calculations[id];
  }
  for (const id of measurementCalculations) {
    if (calculations[id]?.value == null) continue;
    const label = describeCalculation(id, dependencies, values, surveySources);
    if (label) surveySources[id] = label;
  }
  return { state: { ...state, values }, surveySources, projectDefaults, linkedValues, calculations, excludedInputIds, projectOnly };
}

export function measurementBasis(card: { inputs: object; sources: Record<string, string> }): string {
  return createHash("sha256").update(JSON.stringify([card.inputs, card.sources])).digest("hex");
}

function parameterAt(value: unknown, path: string) {
  const parts = path.split(".");
  if (parts[0] === "candidates" && value && typeof value === "object" && "groups" in value && Array.isArray(value.groups)) {
    value = { candidates: value.groups.flatMap(group => Array.isArray(group?.candidates) ? group.candidates : []) };
  }
  for (const part of parts) {
    if (Array.isArray(value)) value = value.find(row => row && typeof row === "object" && row.id === part);
    else if (value && typeof value === "object" && Object.hasOwn(value, part)) value = (value as Record<string, unknown>)[part];
    else return undefined;
  }
  return value;
}

export function reviewedMeasurementSources(inputs: object, previous: { inputs: object; sources: Record<string, string> }): Record<string, string> {
  return Object.fromEntries([...new Set([...Object.keys(inputs), ...Object.keys(previous.sources)])].flatMap(key => {
    const value = parameterAt(inputs, key);
    if (value === undefined) return [];
    const label = isDeepStrictEqual(value, parameterAt(previous.inputs, key)) ? previous.sources[key] : undefined;
    return [[key, label || "本次输入"]];
  }));
}
