import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { calculateLightingOptimization, reviewLightingOptimizationInputs } from "../energy/lighting-optimization.js";
import { calculateWaterSaving, defaultWaterSavingInputs } from "../energy/water-saving.js";
import { compareEnergyPortfolio } from "../energy/portfolio.js";

// Fixed, local calculation inputs. This excludes the model provider, browser
// rendering, and storage so changes in the solver path are visible on their own.
const lighting = reviewLightingOptimizationInputs({
  baselineKwh: 400, electricityPrice: 0.8, targetKwh: 60,
  groups: [
    { id: "corridor", name: "走廊", count: 5, beforeW: 40, candidates: [
      { id: "efficient", name: "高效灯", afterW: 20, unitCost: 20, maxUnits: 2 },
      { id: "standard", name: "标准灯", afterW: 30, unitCost: 10 },
    ] },
    { id: "office", name: "办公室", count: 5, beforeW: 40, candidates: [
      { id: "office-led", name: "办公灯", afterW: 30, unitCost: 50 },
    ] },
  ],
});

const portfolio = {
  finance: { analysisYears: 10, discountRatePct: 6 },
  constraints: { budget: 150000, maxPaybackYears: 6, minElectricitySavingKwh: 30000 },
  tiers: [
    { id: "led", measureId: "lighting", investment: 80000, annualOperatingCost: 500, sourceIds: ["lighting"],
      benefits: [{ driver: "electricity", annualRevenue: 30000, annualElectricitySavingKwh: 40000, annualCarbonReductionTons: 25 }] },
    { id: "pv", measureId: "solar-pv", investment: 120000, annualOperatingCost: 700, sourceIds: ["pv"],
      benefits: [{ driver: "electricity", annualRevenue: 40000, annualElectricitySavingKwh: 50000, annualCarbonReductionTons: 30 }] },
  ],
};

const scenarios = {
  lighting: () => calculateLightingOptimization(lighting),
  water: () => calculateWaterSaving(defaultWaterSavingInputs),
  portfolioWithSensitivity: () => compareEnergyPortfolio(portfolio),
};

async function measure(run: () => Promise<{ status: string }>) {
  const start = performance.now();
  const result = await run();
  assert.equal(result.status, "optimal");
  return performance.now() - start;
}

const coldLightingMs = await measure(scenarios.lighting);
const warm = [];
for (const [name, run] of Object.entries(scenarios)) {
  await measure(run);
  const durations: number[] = [];
  for (let sample = 0; sample < 50; sample++) durations.push(await measure(run));
  durations.sort((left, right) => left - right);
  const percentile = (p: number) => Number(durations[Math.ceil(p * durations.length) - 1]!.toFixed(2));
  warm.push({ name, count: durations.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) });
}
console.log(JSON.stringify({
  node: process.version, platform: process.platform, arch: process.arch,
  coldLightingMs: Number(coldLightingMs.toFixed(2)), warm,
}, null, 2));
