import { strict as assert } from "node:assert";
import { test } from "node:test";
import { diagnoseStudy } from "./office-study-diagnostics.js";
import { studyInputSchema } from "./office-study-input.js";
import type { PortfolioTier } from "./portfolio-input.js";

function study(...tiers: PortfolioTier[]) {
  return studyInputSchema.parse({
    projectName: "办公楼测试", boundary: "院区", year: 2025, electricityKwh: 10000, waterM3: 200,
    baselineSourceId: "meter", notes: [],
    sources: [
      { id: "meter", title: "年度用量", kind: "audit" },
      { id: "design", title: "改造初设", kind: "design" },
      { id: "quote", title: "工程估价", kind: "estimate" },
    ],
    portfolio: { finance: { analysisYears: 10, discountRatePct: 4 }, constraints: { budget: 100000 }, tiers },
    financialReview: {
      sourceId: "design", contract: { type: "shared", sourceId: "design", companySharePct: 60 }, values: {},
      costs: tiers.flatMap(tier => tier.sourceIds?.length ? [{ tierId: tier.id, sourceId: tier.sourceIds[0], construction: 0 }] : []),
    },
  });
}

function tier(measureId: string, changes: Partial<PortfolioTier> = {}): PortfolioTier {
  return { measureId, id: measureId, investment: 1500, annualOperatingCost: 0, sourceIds: ["design"], benefits: [], ...changes };
}

const electricity = (kwh: number) => ({
  driver: "electricity" as const, annualElectricitySavingKwh: kwh, annualRevenue: kwh * 0.6, annualCarbonReductionTons: 0,
});

test("study diagnosis reports alternatives as ranges and keeps pending measures outside the evidence-backed options", () => {
  const input = study(
    tier("lighting", { id: "a", benefits: [electricity(500), electricity(100)] }),
    tier("lighting", { id: "b", investment: 2500, benefits: [electricity(800)], sourceIds: ["quote", "design"] }),
    tier("lighting", { id: "c", status: "pending", investment: 999999, benefits: [electricity(9800)] }),
    tier("rainwater", { status: "pending", sourceIds: undefined }),
    tier("monitoring-platform"),
  );
  const rows = diagnoseStudy(input);
  assert.equal(rows.length, 7);
  assert.equal(rows.filter(item => item.status === "available").length, 2);
  const lighting = rows.find(item => item.measureId === "lighting")!;
  assert.deepEqual(lighting.tierIds, ["a", "b"]);
  assert.deepEqual(lighting.sourceIds, ["meter", "design", "quote"]);
  assert.match(lighting.problem, /600～800 kWh.*6～8%/);
  assert.match(lighting.action, /1500～2500 元.*估算/);
  assert.doesNotMatch(lighting.problem + lighting.action, /999999|9800/);
  assert.match(rows.find(item => item.measureId === "monitoring-platform")!.problem, /未单列节能收益/);
  const rain = rows.find(item => item.measureId === "rainwater")!;
  assert.deepEqual(rain.tierIds, []);
  assert.match(rain.problem, /来源编号/);
  const heat = rows.find(item => item.measureId === "heating-climate-compensation")!;
  assert.deepEqual(heat.sourceIds, []);
  assert.match(heat.problem, /基准用热量待补.*尚无/);
});

test("study diagnosis separates purchased power from generation and keeps water, heat and transformer savings in their own units", () => {
  const input = study(
    tier("solar-pv", { pv: { generationKwh: 2000 }, benefits: [{ ...electricity(1000), driver: "pv_electricity" }] }),
    tier("transformer-efficiency", { benefits: [electricity(-12)] }),
    tier("water-saving", { benefits: [{ driver: "water", annualWaterSavingM3: 50, annualRevenue: 100, annualCarbonReductionTons: 0 }] }),
    tier("heating-climate-compensation", { benefits: [{ driver: "heat", annualHeatSavingGj: 20, annualRevenue: 0, annualCarbonReductionTons: 0 }] }),
    tier("rainwater", { benefits: [{ driver: "water", annualRevenue: 0, annualCarbonReductionTons: 0 }] }),
  );
  const items = diagnoseStudy({ ...input, heatGj: 400 });
  const problem = (measure: string) => items.find(item => item.measureId === measure)!.problem;
  assert.match(problem("solar-pv"), /年发电 2000 kWh.*年净节约 1000 kWh.*10%/);
  assert.match(problem("transformer-efficiency"), /-12 kWh.*负值/);
  assert.match(problem("water-saving"), /50 m³.*25%/);
  assert.match(problem("heating-climate-compensation"), /20 GJ.*5%/);
  assert.match(problem("rainwater"), /未提供可单列的节约量/);
});

test("missing quotes or source links cannot turn into a priced recommendation", () => {
  const input = study(tier("lighting", { benefits: [electricity(1000)] }));
  input.baselineSourceId = undefined;
  input.financialReview.costs = [];
  const result = diagnoseStudy(input).find(item => item.measureId === "lighting")!;
  assert.equal(result.status, "pending");
  assert.match(result.problem, /来源待补.*建安费/);
  assert.deepEqual(result.sourceIds, []);
  assert.deepEqual(result.tierIds, []);
  assert.doesNotMatch(result.action, /1500/);
});

test("diagnosis excludes individual tiers outside the same energy boundaries as the financial run", () => {
  const items = diagnoseStudy(study(
    tier("lighting", { benefits: [electricity(6000), electricity(5000)] }),
    tier("water-saving", { benefits: [{ driver: "water", annualRevenue: 30, annualWaterSavingM3: 201, annualCarbonReductionTons: 0 }] }),
    tier("heating-climate-compensation", { benefits: [{ driver: "heat", annualRevenue: 60, annualHeatSavingGj: 2, annualCarbonReductionTons: 0 }] }),
  ));
  assert.ok(items.every(item => item.status === "pending" && !item.tierIds.length));
  assert.equal(items.filter(item => /单档.*基准/.test(item.problem)).length, 3);
});

test("gas diagnostics require both the metered quantity and a baseline for positive savings", () => {
  const id = "heating-climate-compensation";
  const gas = { driver: "gas" as const, annualRevenue: 100, annualCarbonReductionTons: 0.1 };
  const check = (gasM3?: number, annualGasSavingM3?: number) => diagnoseStudy({
    ...study(tier(id, { benefits: [{ ...gas, annualGasSavingM3 }] })), gasM3,
  }).find(item => item.measureId === id)!;
  assert.match(check(undefined, 10).problem, /缺少基准用气量/);
  assert.match(check(9, 10).problem, /单档节气量超过/);
  assert.match(check(50).problem, /正年节气量/);
  assert.equal(check(50, 0).status, "pending");
  assert.match(check(50, 10).problem, /基准用气量 50 m³.*净节气量 10 m³/);
});
