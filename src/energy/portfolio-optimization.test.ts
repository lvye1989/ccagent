import assert from "node:assert/strict";
import test from "node:test";
import {
  calculatePortfolioCompliance,
  calculatePortfolioOptimization,
  calculatePortfolioPareto,
  calculatePortfolioSensitivity,
  reviewPortfolioInputs,
  type PortfolioInputs,
} from "./portfolio-optimization.js";

function demoInputs(): PortfolioInputs {
  return reviewPortfolioInputs({
    budgetYuan: 600_000,
    discountRate: 0.06,
    maxPaybackYears: 6,
    minKwhSaved: 100_000,
    tiers: [
      { id: "lighting-120", measureId: "lighting", name: "照明改造（120元档）", investment: 96_000, annualSavingYuan: 44_880, annualKwhSaved: 52_800, co2ReductionT: 30.7, lifeYears: 10 },
      { id: "lighting-180", measureId: "lighting", name: "照明改造（180元档）", investment: 144_000, annualSavingYuan: 44_880, annualKwhSaved: 52_800, co2ReductionT: 30.7, lifeYears: 10 },
      { id: "pv-60", measureId: "pv", name: "光伏60kW", investment: 228_000, annualSavingYuan: 53_400, annualKwhSaved: 68_200, co2ReductionT: 39.6, lifeYears: 25 },
      { id: "pv-130", measureId: "pv", name: "光伏130kW", investment: 494_000, annualSavingYuan: 115_700, annualKwhSaved: 147_800, co2ReductionT: 85.9, lifeYears: 25 },
      { id: "pv-144", measureId: "pv", name: "光伏144kW", investment: 547_200, annualSavingYuan: 128_155, annualKwhSaved: 163_700, co2ReductionT: 95.1, lifeYears: 25 },
      { id: "rainwater", measureId: "rainwater", name: "雨水回收", investment: 216_000, annualSavingYuan: 2_700, annualWaterSavedM3: 600, lifeYears: 20 },
    ],
  });
}

function selectedIds(result: { rows: { id: string; selected: boolean }[] }): string[] {
  return result.rows.filter(row => row.selected).map(row => row.id).sort();
}

test("max NPV portfolio picks lighting 120 tier plus PV 130kW within budget and payback", async () => {
  const result = await calculatePortfolioOptimization(demoInputs());
  assert.equal(result.status, "optimal");
  assert.deepEqual(selectedIds(result), ["lighting-120", "pv-130"]);
  assert.equal(result.investment, 590_000);
  assert.ok(result.investment <= 600_000);
  assert.ok(result.paybackYears !== null && result.paybackYears <= 6);
  assert.ok(result.annualKwhSaved >= 100_000);
});

test("compliance view reaches the kWh floor with minimum investment", async () => {
  const result = await calculatePortfolioCompliance(demoInputs());
  assert.equal(result.status, "optimal");
  assert.deepEqual(selectedIds(result), ["lighting-120", "pv-60"]);
  assert.equal(result.investment, 324_000);
  assert.ok(result.annualKwhSaved >= 100_000);
});

test("value view earns more NPV than compliance view", async () => {
  const inputs = demoInputs();
  const [value, compliance] = await Promise.all([
    calculatePortfolioOptimization(inputs),
    calculatePortfolioCompliance(inputs),
  ]);
  assert.ok(value.npvYuan > compliance.npvYuan);
});

test("Pareto sweep returns deduplicated candidates with non-decreasing NPV", async () => {
  const candidates = await calculatePortfolioPareto(demoInputs(), [0.3, 0.6, 1]);
  assert.ok(candidates.length >= 2);
  for (let index = 1; index < candidates.length; index++) {
    assert.ok(candidates[index]!.result.npvYuan >= candidates[index - 1]!.result.npvYuan);
    assert.ok(candidates[index]!.result.investment <= candidates[index]!.budgetYuan);
  }
});

test("infeasible kWh floor reports infeasible instead of fabricating a scheme", async () => {
  const inputs = demoInputs();
  const result = await calculatePortfolioOptimization({ ...inputs, minKwhSaved: 10_000_000 });
  assert.equal(result.status, "infeasible");
  assert.deepEqual(selectedIds(result), []);
});

test("sensitivity distinguishes measure flips from tier flips and flags forced downgrade", async () => {
  const sensitivity = await calculatePortfolioSensitivity(demoInputs());
  assert.equal(sensitivity.base.status, "optimal");
  assert.ok(sensitivity.rows.length >= 10);
  const pvUp = sensitivity.rows.find(row => row.scenario === "pv 投资+20%");
  assert.ok(pvUp);
  assert.equal(pvUp.forcedDowngrade, true);
  // 基准组合（照明+光伏130kW）在光伏涨价后超预算；最优解保留光伏130kW、退出照明，
  // 构成翻转落在 lighting 上，档位翻转包含 lighting-120。
  assert.ok(pvUp.measureSelectionFlips.includes("lighting"));
  assert.ok(pvUp.tierFlips.includes("lighting-120"));
  assert.ok(pvUp.selectedTierIds.includes("pv-130"));
  for (const row of sensitivity.rows) {
    if (row.status === "optimal") assert.ok(row.investment <= 600_000);
  }
});

test("input review rejects duplicate tier ids and invalid lifetimes", () => {
  assert.throws(() => reviewPortfolioInputs({
    budgetYuan: 100,
    tiers: [
      { id: "a", measureId: "m", name: "甲", investment: 1, annualSavingYuan: 1, lifeYears: 1 },
      { id: "a", measureId: "m", name: "乙", investment: 1, annualSavingYuan: 1, lifeYears: 1 },
    ],
  }), /重复/);
  assert.throws(() => reviewPortfolioInputs({
    budgetYuan: 100,
    tiers: [{ id: "a", measureId: "m", name: "甲", investment: 1, annualSavingYuan: 1, lifeYears: 0 }],
  }), /寿命/);
});
