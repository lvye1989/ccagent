import { createHash } from "node:crypto";
import { parseFinanceNumber } from "./finance-math.js";
import { officeFields } from "./office-fields.js";
import { calculateOfficeFields } from "./office-formulas.js";
import type { EnergyConflict } from "./types.js";

type ReviewField = {
  id: string;
  label: string;
  unit?: string;
  value?: string;
  source?: string;
  issue?: "missing" | "invalid";
};

export type OfficeAgentReview = {
  reviewer: string;
  reviewedAt: string;
  inputRevision: number;
  fingerprint: string;
  fields: ReviewField[];
};

const identityFields = ["projectName", "facilityUse", "buildingArea"];
const annualFields = [
  ["baselineYear", "baselineYearUsed"],
  ["electricityKwh", "baselineElectricity"],
  ["waterM3", "baselineWater"],
] as const;

// Survey verification only uses stored survey facts and the existing bill formulas.
export function evaluateOfficeAgentWorkflow(
  revision: number,
  values: Record<string, string>,
  provenance: Record<string, string>,
  conflicts: EnergyConflict[],
  review?: OfficeAgentReview,
) {
  const dependencies = new Map<string, Set<string>>();
  const calculated = calculateOfficeFields(values, dependencies);
  const inputs = new Set(identityFields);
  const fields = identityFields.map((id): ReviewField => {
    const { label, unit } = officeFields.get(id)!;
    const value = values[id]?.trim();
    const missing = !value || /^(?:[-—–]+|【?待(?:核定?|输入|确认|补充|核实|填写)】?)$/u.test(value);
    const issue = missing ? "missing" : id === "buildingArea" && !(parseFinanceNumber(value, unit) > 0) ? "invalid" : undefined;
    return { id, label, unit, value: value || undefined, source: value ? provenance[id] : undefined, issue };
  });
  for (const [id, formula] of annualFields) {
    const { label, unit, value, missing } = calculated[formula]!;
    const dependenciesForField = new Set<string>();
    function collect(field: string) {
      const children = dependencies.get(field);
      if (children) children.forEach(collect);
      else dependenciesForField.add(field);
    }
    collect(formula);
    dependenciesForField.forEach(input => inputs.add(input));
    const sources = [...new Set([...dependenciesForField].flatMap(input =>
      values[input]?.trim() && provenance[input] ? [provenance[input]] : []))];
    const issue = value === null
      ? values[id]?.trim() || missing.some(input => values[input]?.trim()) ? "invalid" : "missing"
      : value <= 0 ? "invalid" : undefined;
    fields.push({ id, label, unit, value: value === null ? values[id]?.trim() || undefined : String(value),
      source: sources.length ? sources.join("；") : undefined, issue });
  }

  const fingerprint = createHash("sha256").update(JSON.stringify(
    [...inputs].sort().map(id => [id, values[id]?.trim() ?? "", provenance[id] ?? ""]),
  )).digest("hex");
  const unresolved = conflicts.filter(conflict => conflict.resolved === undefined).map(({ id, label }) => ({ id, label }));
  const status = unresolved.length ? "resolve-conflicts"
    : fields.some(field => field.issue) ? "needs-data"
    : !review ? "ready" : review.fingerprint === fingerprint ? "verified" : "stale";
  return { fingerprint, workflow: { revision, status, fields, conflicts: unresolved,
    ...(review && { review: { reviewer: review.reviewer, reviewedAt: review.reviewedAt } }) } };
}
