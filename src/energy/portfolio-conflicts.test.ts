import assert from "node:assert/strict";
import test from "node:test";
import { diagnosePortfolioConflict, type PortfolioDiagnosticConstraint } from "./portfolio-conflicts.js";

type Solve = Parameters<typeof diagnosePortfolioConflict>[1]["solve"];
type Candidate = NonNullable<Awaited<ReturnType<Solve>>["candidate"]>;
type Constraint = PortfolioDiagnosticConstraint & { permits: (candidate: Candidate, limit: number) => boolean };

function combination(id: string, values: Partial<Candidate> = {}): Candidate {
  return { tierIds: [id], investment: 0, paybackYears: 1, annualElectricitySavingKwh: 0, annualWaterSavingM3: 0,
    annualCarbonReductionTons: 0, pvGenerationKwh: 0, pvRoofAreaM2: 0, pvCapacityKw: 0, ...values };
}

function fixture(constraints: Constraint[], candidates: Candidate[]): Solve {
  return async (active, objective, paybackCap) => {
    const viable = candidates.filter(candidate => constraints.every(row =>
      !active.has(row.id) || row.permits(candidate, (row.id === "payback" ? paybackCap : undefined) ?? row.limit)));
    if (objective) viable.sort((a, b) => (objective.direction === "min" ? 1 : -1) * (a[objective.metric] - b[objective.metric]));
    return viable.length ? { status: "optimal", candidate: viable[0]! } : { status: "infeasible" };
  };
}

function data(rows: Constraint[]): PortfolioDiagnosticConstraint[] {
  return rows.map(({ id, label, limit }) => ({ id, label, limit }));
}

test("isolates budget and electricity conflicts and quantifies both stand-alone relaxations", async () => {
  const constraints: Constraint[] = [
    { id: "budget", label: "总预算", limit: 110, permits: (candidate, cap) => candidate.investment <= cap },
    { id: "electricity_target", label: "节电目标", limit: 100, permits: (candidate, min) => candidate.annualElectricitySavingKwh >= min },
    { id: "pv_roof_area", label: "屋顶面积", limit: 1, permits: (candidate, cap) => candidate.pvRoofAreaM2 <= cap },
  ];
  const solve = fixture(constraints, [
    combination("large", { investment: 150, annualElectricitySavingKwh: 120 }),
    combination("small", { investment: 100, annualElectricitySavingKwh: 40 }),
    combination("roof", { investment: 140, annualElectricitySavingKwh: 104, pvRoofAreaM2: 2 }),
  ]);
  const report = await diagnosePortfolioConflict(data(constraints), { solve });
  assert.equal(report.status, "complete");
  assert.equal(report.coreStatus, "minimal");
  assert.deepEqual(report.cores, [["budget", "electricity_target"]]);
  assert.deepEqual(report.conflicts.map(row => row.relaxation), [
    { status: "feasible", action: "raise", suggestedLimit: 150, difference: 40, precision: "exact", tierIds: ["large"] },
    { status: "feasible", action: "lower", suggestedLimit: 40, difference: 60, precision: "exact", tierIds: ["small"] },
  ]);
});

test("surfaces independent blockers and marks that relaxing a single constraint is insufficient", async () => {
  const constraints: Constraint[] = [
    { id: "choose_one", label: "至少选择一个档位", limit: 1, permits: (candidate, min) => candidate.tierIds.length >= min },
    { id: "budget", label: "总预算", limit: 50, permits: (candidate, cap) => candidate.investment <= cap },
    { id: "water_target", label: "节水目标", limit: 100, permits: (candidate, min) => candidate.annualWaterSavingM3 >= min },
  ];
  const solve = fixture(constraints, [
    combination("small", { investment: 100, annualWaterSavingM3: 10 }),
    combination("empty", { tierIds: [] }),
  ]);
  const report = await diagnosePortfolioConflict(data(constraints), { solve });
  assert.equal(report.status, "complete");
  assert.deepEqual(report.cores, [["water_target"], ["choose_one", "budget"]]);
  assert.ok(report.conflicts.every(row => row.relaxation.status === "insufficient"));
  assert.match(report.notes.join(""), /只放宽/u);
});

test("returns a verified finite upper bound for required payback relaxation", async () => {
  const constraints: Constraint[] = [
    { id: "payback", label: "回收期上限", limit: 3, permits: (candidate, cap) => candidate.paybackYears !== null && candidate.paybackYears <= cap },
  ];
  const solve = fixture(constraints, [combination("no-recovery", { paybackYears: null }),
    combination("slow", { paybackYears: 8 }), combination("fast", { paybackYears: 4.015 })]);
  const report = await diagnosePortfolioConflict(data(constraints), { solve });
  assert.deepEqual(report.cores, [["payback"]]);
  const suggested = report.conflicts[0]!.relaxation;
  assert.equal(suggested.status, "feasible");
  if (suggested.status !== "feasible") return;
  assert.equal(suggested.suggestedLimit, 4.02);
  assert.equal(suggested.precision, "upper_bound");
  assert.deepEqual(suggested.tierIds, ["fast"]);
});

test("keeps a timeout distinct from a proven conflict or feasible relaxation", async () => {
  const rows = [{ id: "required:lighting", label: "照明必选", limit: 1 }, { id: "exclusive:power", label: "电力共享互斥", limit: 1 }];
  const report = await diagnosePortfolioConflict(rows, { solve: async (selected) => selected.size ? { status: "unresolved" } : { status: "optimal", candidate: combination("empty", { tierIds: [] }) } });
  assert.equal(report.status, "partial");
  assert.equal(report.coreStatus, "unverified");
  assert.ok(report.conflicts.every(row => row.relaxation.status === "unverified"));
  assert.match(report.notes.join(""), /求解结果/u);
});
