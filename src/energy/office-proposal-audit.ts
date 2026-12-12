import { EnergyError } from "./energy-error.js";
import { parseFinanceNumber } from "./finance-math.js";
import { investmentRows } from "./office-fields.js";
import { evaluateEnergy } from "./office-proposal-evaluation.js";
import type { EnergyCalculations, EnergyField } from "./types.js";

type Values = Record<string, string>;
type InputOrigin = { kind: "default" | "recorded" | "unverified" | "finance"; label: string };
export type ProposalAudit = {
  origins: Record<string, InputOrigin>;
  inputs: Record<string, string[]>;
  checks: Array<{ field: string; status: "pending" | "passed" | "failed" }>;
};

// Use unrounded values. The pre-project subtotal excludes financing and working capital.
export function reconcileProposal(calculations: EnergyCalculations, values: Values): ProposalAudit["checks"] {
  const number = (id: string) => calculations[id]?.value ?? NaN;
  function check(field: string, sum: number): ProposalAudit["checks"][number] {
    const actual = number(field);
    if (!Number.isFinite(actual) || !Number.isFinite(sum)) return { field, status: "pending" };
    return { field, status: Math.abs(actual - sum) < 0.005 ? "passed" : "failed" };
  }
  const other = values.otherInvestment?.trim() ? parseFinanceNumber(values.otherInvestment, "元") : 0;
  const subtotal = investmentRows.reduce((total, id) => total + number(id + "InvestmentUsed"), other);
  return [
    check("proposalInvestmentSubtotal", subtotal),
    check("proposalContingencyCost", number("proposalInvestmentSubtotal") * parseFinanceNumber(values.contingencyPct, "%") / 100),
    check("proposalTotalInvestment", number("proposalInvestmentSubtotal") + number("proposalContingencyCost")),
  ];
}

export function requireConsistentProposal(audit: ProposalAudit) {
  if (audit.checks.some(check => check.status === "failed")) {
    throw new EnergyError("分项投资、预备费与方案总投资不一致，请复核后再出件。", 409, "ENERGY_AMOUNT_MISMATCH");
  }
}

export function evaluateAuditedProposal(values: Values, financeValues: Values = {}, provenance: Values = {}) {
  const dependencies = new Map<string, Set<string>>();
  const result = evaluateEnergy(values, financeValues, dependencies);
  const { calculations, linkedValues, projectDefaults } = result;
  const resolved = { ...values, ...linkedValues };
  const origins: ProposalAudit["origins"] = {};
  for (const [key, raw] of Object.entries(resolved)) {
    if (!raw.trim()) continue;
    const defaults = projectDefaults[key];
    if (defaults && !values[key]?.trim() && raw === defaults.value) {
      const refs = defaults.sources?.map(item => item.label).join("、");
      origins[key] = { kind: "default", label: "默认值 · 待核 " + (refs || defaults.description) };
    } else if (Object.hasOwn(linkedValues, key)) {
      origins[key] = { kind: "finance", label: "计算联动 · 参见测算参数" };
    } else {
      const label = provenance[key];
      origins[key] = label ? { kind: "recorded", label } : { kind: "unverified", label: "来源待核" };
    }
  }
  const inputs: ProposalAudit["inputs"] = {};
  // Preserve the entire dependency graph for drill-down while keeping unused branches
  // with empty values out of provenance counts. A missing source never becomes a measurement.
  for (const [id, keys] of dependencies) {
    inputs[id] = [...keys].filter(key => dependencies.has(key) || Object.hasOwn(origins, key));
  }
  const audit: ProposalAudit = { origins, inputs, checks: reconcileProposal(calculations, resolved) };
  return { ...result, audit };
}

export function proposalSourceNotes(audit: ProposalAudit, fields: readonly EnergyField[], visible: Iterable<string>,
  calculations: EnergyCalculations): string[] {
  const sources = new Map<string, Set<string>>();
  const labels = new Map(fields.map(field => [field.id, field.label]));
  const visited = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    const metric = calculations[id];
    if (metric?.value == null && metric?.estimate == null && !metric?.displayValue && !audit.origins[id]) return;
    for (const key of audit.inputs[id] ?? []) visit(key);
    const origin = audit.origins[id];
    const label = labels.get(id) ?? metric?.label;
    const source = metric?.estimateBasis ? "估算 · " + metric.estimateBasis : origin?.label;
    if (!source || !label) return;
    const group = sources.get(source) ?? new Set();
    group.add(label);
    sources.set(source, group);
  }
  for (const key of visible) visit(key);
  return [...sources].map(([source, group]) => [...group].join("、") + "　" + source);
}
