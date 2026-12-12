import { strict as assert } from "node:assert";
import { test } from "node:test";
import { financeWorkbookDefaults } from "./finance-workbook-defaults.js";
import { portfolioFinanceReviewSchema, simulateCandidateFinance } from "./office-portfolio-finance.js";
import { compareEnergyPortfolio } from "./portfolio.js";
import type { PortfolioInput } from "./portfolio-input.js";

// The workbook supplies a combined equipment quote, not individual measure prices.
async function huixian(annualOperatingCost = 0) {
  const defaults = financeWorkbookDefaults("辉县市市委政府大院")!;
  const number = (id: string) => Number(defaults[id].value);
  const powerKwh = 77924 + 13704 * (46.218 - 23.484) / 46.218 + 2397;
  const portfolio: PortfolioInput = {
    finance: { analysisYears: number("contractYears"), discountRatePct: number("discountPct") },
    constraints: { budget: 419958 }, economyBudgetPct: 100, sensitivity: false,
    tiers: [{
      id: "table-02-all", measureId: "all", sourceIds: ["表02 E5"], investment: number("financeEngineering"),
      annualOperatingCost, benefits: [
        { driver: "electricity", annualRevenue: powerKwh * 0.6818, annualCarbonReductionTons: 0 },
        { driver: "water", annualRevenue: 120.75 * 5.5, annualCarbonReductionTons: 0 },
      ],
    }],
  };
  const candidate = (await compareEnergyPortfolio(portfolio)).candidates[0];
  assert.ok(candidate);
  const values = Object.fromEntries(Object.entries(defaults)
    .filter(([key]) => !["contractYears", "discountPct", "financeEngineering", "financeConstruction", "financeEquipment",
      "financeOtherConstruction", "financeConstructionInterest", "financeIncome", "financePower", "financeUtilities", "financeMaintenance"].includes(key))
    .map(([key, field]) => [key, field.value]));
  const input = portfolioFinanceReviewSchema.parse({
    sourceId: "测算.xlsx", projectMaintenance: number("financeMaintenance"),
    contract: { type: "entrusted", sourceId: "表06、表07", annualServiceFee: number("financeIncome"),
      baselinePowerCost: 97200, baselineUtilitiesCost: 14100 },
    costs: [{ tierId: "table-02-all", sourceId: "表02 E5", construction: number("financeConstruction") }],
    values: { ...values, financeOtherOperating: "0", financeVatOtherPct: "0" },
  });
  return { candidate, portfolio, input };
}

function close(value: number | null, expected: number) {
  assert.ok(value !== null && Math.abs(value - expected) < 1e-7, `${value} ≠ ${expected}`);
}

test("Huixian combined quote recovers the workbook's ten project and equity cash flows from pre-retrofit costs", async () => {
  const { candidate, portfolio, input } = await huixian();
  const review = simulateCandidateFinance(candidate, portfolio, input);
  assert.ok(review.status === "verified", JSON.stringify(review));
  assert.match(review.assumptions.join("、"), /情景试算，未核验签认/);
  close(Number(review.modelInputs.financePower), 37841.2582455926);
  close(Number(review.modelInputs.financeUtilities), 13435.875);
  assert.equal(review.modelInputs.financeMaintenance, "40000");
  assert.equal(review.totalInvestment, 419958);
  for (const flows of [review.projectFlows, review.equityFlows]) {
    assert.equal(flows.length, 11);
    assert.equal(flows[0], -419958);
    for (const flow of flows.slice(1)) close(flow, 65797.6667615221);
  }
  close(review.projectNpv, 108445.968301924);
  close(review.equityNpv, 108445.968301924);
  close(review.projectIrr, 9.12475442763065);
  close(review.equityIrr, 9.12475442763065);
  close(review.staticPayback, 6.38256674848519);
});

test("project maintenance is additive once, optional, and independent of tier cost provenance", async () => {
  const { candidate, portfolio, input } = await huixian(1200);
  const review = simulateCandidateFinance(candidate, portfolio, input);
  assert.ok(review.status === "verified");
  assert.equal(review.modelInputs.financeMaintenance, "41200");
  assert.equal(review.modelInputs.annualIncrementalOpexWan, "1200");
  const prior = simulateCandidateFinance(candidate, portfolio, { ...input, projectMaintenance: undefined });
  assert.ok(prior.status === "verified");
  assert.equal(prior.modelInputs.financeMaintenance, "1200");
  assert.equal(simulateCandidateFinance(candidate, portfolio, { ...input, projectMaintenance: -1 }).status, "pending");
  const differentQuote = simulateCandidateFinance(candidate, portfolio,
    { ...input, costs: input.costs.map(cost => ({ ...cost, sourceId: "其他报价" })) });
  assert.ok(differentQuote.status === "pending");
  assert.match(differentQuote.issues.join("、"), /同版报价来源/);
});
