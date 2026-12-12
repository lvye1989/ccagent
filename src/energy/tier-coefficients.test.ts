import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as yieldToIO } from "node:timers/promises";
import { EnergyError } from "./energy-error.js";
import { MissingRainfallCoverageError, type RainfallReader } from "./rainfall-database.js";
import { compareEnergyPortfolio } from "./portfolio.js";
import { buildEnergyTierCoefficientTable, tierMeasureIds } from "./tier-coefficients.js";
import { defaultWaterSavingInputs } from "./water-saving.js";

const finance = { analysisYears: 10, discountRatePct: 6 };
const baseline = { version: 2, fingerprint: "b".repeat(64), inputRevision: 7, boundary: "园区合同计量边界",
  periodStart: "2025-01-01", periodEnd: "2025-12-31", reviewer: "工程师", reviewedAt: "2026-02-01T00:00:00.000Z",
  enabledDirections: [...tierMeasureIds], metrics: [{ id: "waterM3", value: 2200 }, { id: "electricityKwh", value: 50_000 }],
  projectData: { fields: [
    { id: "electricityPrice", value: "0.8 元/kWh", unit: "元/kWh", kind: "actual", evidenceSource: "POWER-2025", sourceDate: "2025-12-31" },
    { id: "waterPrice", value: "5", kind: "actual", evidenceSource: "WATER-2025", sourceDate: "2025-12-31" },
    { id: "electricityCarbonFactor", value: "0.6", kind: "actual", evidenceSource: "POWER-FACTOR", sourceDate: "2025-12-31" },
    { id: "heatCarbonFactor", value: "80", kind: "actual", evidenceSource: "HEAT-FACTOR", sourceDate: "2025-12-31" },
  ] } };
const lighting = { baselineKwh: 400, installationUnitCost: 34.93, groups: [
  { id: "g1", name: "走廊", beforeW: 40, count: 10, candidates: [{ id: "led", name: "高效灯", afterW: 18, unitCost: 50, quantity: 2 }] },
] };
const transformer = { transformerRetrofitCount: "1 台", transformerCapacity: "100 kVA", transformerHours: "8,760 h",
  transformerOldIdleW: "290 W", transformerNewIdleW: "135 W", transformerOldLoadW: "1,500 W", transformerNewLoadW: "1,265 W",
  transformerActualKva: "60 kVA", transformerInBaseline: "是", transformerInvestment: "4.64 万元" };
const reviewed = { basis: "approved_design", annualOperatingCost: 0, sourceIds: ["APPROVED-DESIGN"] };

function simulatedRain(id: string, city: string) {
  return { ...reviewed, id, measureId: "rainwater", rainwaterUnits: 1,
    inputs: { mode: "simulated", city, unitCost: 100, maxUnits: 4, connectedRoofM2: 100, runoffCoefficient: 0.85,
      tankM3: 5, firstFlushM3: 0, dailyDemandM3: 10 } };
}

test("two tier calculations can overlap, while expanded order, rainfall reuse and table fingerprints remain stable", async () => {
  const input = { baseline, finance, tiers: [
    { ...simulatedRain("a", "郑州市"), expansion: { enabled: true, alternatives: [
      { id: "b", inputs: { city: "洛阳市" }, sourceIds: ["price-b"] },
      { id: "c", inputs: { city: "安阳市" }, sourceIds: ["price-c"] },
      { id: "d", inputs: { city: "郑州市" }, rainwaterUnits: 2, sourceIds: ["price-d"] },
    ] } },
  ] };
  let active = 0, peak = 0, reads = 0;
  const run = (delayFirst: boolean) => {
    const rainfall: RainfallReader = { async read({ city }) {
      reads++;
      peak = Math.max(peak, ++active);
      if (delayFirst && reads === 1) await yieldToIO();
      await yieldToIO();
      active--;
      return { label: city, location: city, datasetId: city, years: [2025], days: [{ date: "2025-01-01", mm: 10 }] };
    } };
    return buildEnergyTierCoefficientTable(input, { rainfall });
  };
  const first = await run(true);
  assert.equal(peak, 2);
  assert.equal(reads, 3);
  assert.deepEqual(first.rows.map(row => row.id), ["a", "b", "c", "d"]);
  assert.deepEqual(first.portfolioTiers.map(row => row.id), ["a", "b", "c", "d"]);
  assert.ok(first.rows[0].rainfallFingerprint);
  assert.equal(first.rows[0].rainfallFingerprint, first.rows[3].rainfallFingerprint);
  assert.equal((await run(false)).fingerprint, first.fingerprint);
});

test("the tier queue yields for cancellation and stops scheduling new reads", async () => {
  const controller = new AbortController();
  const cities = ["郑州市", "洛阳市", "南阳市", "安阳市", "开封市"];
  const input = { baseline, finance, tiers: cities.map((city, i) => simulatedRain(String(i), city)) };
  let reads = 0;
  const rainfall: RainfallReader = { async read(_input, signal) {
    reads++;
    await yieldToIO();
    signal?.throwIfAborted();
    throw new Error("cancellation did not reach the reader");
  } };
  const run = () => buildEnergyTierCoefficientTable(input, { rainfall, signal: controller.signal });
  const result = run();
  await yieldToIO();
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(reads, 2);
  await assert.rejects(run(), { name: "AbortError" });
  assert.equal(reads, 2);
});

test("tier validation stays local but internal and retryable failures abort the table", async () => {
  const tier = simulatedRain("rain", "郑州市");
  const input = { baseline, finance, tiers: [tier] };
  const unknown = await buildEnergyTierCoefficientTable(input, {
    rainfall: { async read() { throw new MissingRainfallCoverageError("缺少当地降雨序列"); } },
  });
  assert.equal(unknown.rows[0].status, "pending");
  assert.ok(unknown.rows[0].missing.includes("缺少当地降雨序列"));
  const invalid = await buildEnergyTierCoefficientTable({ ...input, tiers: [
    { ...tier, inputs: { ...tier.inputs, dailyRainCsv: "abc,xyz" } },
    { ...reviewed, id: "invalid-light", measureId: "lighting", inputs: { ...lighting, groups: [] } },
    { ...reviewed, id: "valid-light", measureId: "lighting", inputs: lighting },
  ] });
  assert.deepEqual(invalid.rows.map(row => row.status), ["pending", "pending", "confirmed"]);
  assert.match(invalid.rows[0].missing.join(" "), /CSV/);
  assert.match(invalid.rows[1].missing.join(" "), /灯具分组/);
  for (const error of [new Error("reader failed"), new TypeError("bug"), new EnergyError("请重试", 503, "ENERGY_BUSY")]) {
    await assert.rejects(buildEnergyTierCoefficientTable(input, {
      rainfall: { async read() { throw error; } },
    }), actual => actual === error);
  }
});

test("product expansion is opt-in, priced by actual quantities, and retains unsourced options as pending", async () => {
  const candidates = [
    { id: "a", name: "20W", afterW: 20, unitCost: 30, sourceId: "QUOTE-A" },
    { id: "b", name: "15W", afterW: 15, unitCost: 50, sourceId: "QUOTE-B" },
    { id: "c", name: "10W", afterW: 10, unitCost: 90 },
  ];
  const tier = { ...reviewed, id: "L", measureId: "lighting", inputs: { ...lighting, installationUnitCost: 10,
    targetKwh: 200, groups: [{ ...lighting.groups[0], candidates }] } };
  const run = (enabled: boolean) => buildEnergyTierCoefficientTable({ baseline, finance, tiers: [
    { ...tier, expansion: { enabled, products: true, installationSourceId: "INSTALL" } }] });
  assert.equal((await run(false)).rows.length, 1);
  const result = await run(true);
  assert.equal(result.rows.length, 3, "original optimum should not be duplicated");
  const [a, b, c] = result.rows;
  assert.equal(a?.id, "L");
  assert.deepEqual([a?.investment, b?.investment], [400, 480]);
  assert.deepEqual(b?.quotedItems, [{ groupId: "g1", id: "b", name: "15W", quantity: 8, unitCost: 50,
    installationUnitCost: 10, subtotal: 480, sourceId: "QUOTE-B" }]);
  assert.deepEqual(b?.construction, { amount: 80, sourceId: "INSTALL" });
  assert.equal(b?.parentTierId, "L");
  assert.deepEqual(b?.tierSourceIds, ["APPROVED-DESIGN", "QUOTE-B", "INSTALL"]);
  assert.equal(c?.status, "pending");
  assert.ok(c?.missing.some(issue => issue.includes("报价来源")));
  assert.equal((await run(true)).fingerprint, result.fingerprint);
  assert.equal((await compareEnergyPortfolio({ finance, constraints: { budget: 1_000 }, sensitivity: false,
    tiers: result.portfolioTiers })).candidates.every(item => item.tierIds.length === 1 && !item.tierIds.includes(c!.id)), true);
  const invalid = await buildEnergyTierCoefficientTable({ baseline, finance, tiers: [{ ...tier, expansion: { enabled: true, products: true },
    inputs: { ...tier.inputs, groups: [{ ...lighting.groups[0], candidates: [candidates[0], { ...candidates[1], unitCost: undefined }] }] } }] });
  const missing = invalid.rows.find(row => row.parentTierId && row.name.includes("15W"));
  assert.equal(missing?.investment, null);
  assert.equal(missing?.status, "pending");
  assert.equal(invalid.rows.find(row => row.parentTierId && row.name.includes("20W"))?.status, "confirmed");
});

test("each enabled water product is recalculated with fixed costs, unchanged targets and explicit quote evidence", async () => {
  const table = await buildEnergyTierCoefficientTable({ baseline, finance,
    assumptions: { waterCarbonFactor: 0.3, sourceIds: ["water-factor"] }, tiers: [
      { ...reviewed, id: "water", measureId: "water-saving", inputs: { ...defaultWaterSavingInputs,
        faucets: defaultWaterSavingInputs.faucets.map(item => ({ ...item, constructionAmount: 75 })) },
        expansion: { enabled: true, products: true, quoteSourceId: "quote-W" } },
    ] });
  assert.equal(table.rows.length, 2);
  const [faucets, toilets] = table.rows;
  assert.equal(faucets?.annualWaterSavingM3, 67.5);
  assert.deepEqual(faucets?.construction, { amount: 75, sourceId: "quote-W" });
  assert.deepEqual(faucets?.commonWaterCosts, { fixed: 600, contingency: 97.5, detection: [] });
  assert.equal(toilets?.annualWaterSavingM3, 67.5);
  assert.equal(toilets?.investment, (9 * 500 + 600) * 1.05);
  assert.equal(toilets?.quotedItems?.[0]?.id, "toilet-office");
  assert.equal(toilets?.construction, undefined, "shared costs must not be guessed to be construction costs");
  assert.ok(table.rows.every(row => row.status === "confirmed" && row.sourceIds.includes("quote-W")));
});

test("explicit alternatives reuse common assumptions, bind their own construction evidence, and enforce expansion limits", async () => {
  const base = { ...reviewed, id: "collection", measureId: "rainwater", rainwaterUnits: 1,
    inputs: { mode: "known", city: "西安市", unitAnnualM3: 25, unitCost: 100, maxUnits: 10 } };
  const run = (alternatives: unknown[]) => buildEnergyTierCoefficientTable({ baseline, finance,
    assumptions: { waterCarbonFactor: 0.3, sourceIds: ["factor"] }, tiers: [{ ...base, expansion: { enabled: true, alternatives } }] });
  const option = { id: "unit-3", rainwaterUnits: 3, inputs: { unitCost: 120 }, sourceIds: ["quote-3"],
    construction: { sourceId: "quote-3", amount: 35 } };
  const { rows } = await run([option, { id: "unit-4", rainwaterUnits: 4, inputs: {} }]);
  assert.deepEqual(rows.map(row => [row.id, row.investment, row.status]), [
    ["collection", 100, "confirmed"], ["unit-3", 360, "confirmed"], ["unit-4", 400, "pending"],
  ]);
  assert.equal(rows[1]?.annualWaterSavingM3, 75);
  assert.deepEqual(rows[1]?.construction, option.construction);
  assert.deepEqual(rows[1]?.tierSourceIds, ["APPROVED-DESIGN", "quote-3"]);
  await assert.rejects(run([{ ...option, sourceIds: ["other"] }]), { code: "ENERGY_TIER_CONSTRUCTION" });
  await assert.rejects(run([{ ...option, id: "collection" }]), { code: "ENERGY_TIER_ID" });
  await assert.rejects(run(Array.from({ length: 17 }, (_, index) => ({ ...option, id: String(index) }))), /16/u);
});

test("builds seven independently measured coefficient rows and supplies the exact portfolio input", async () => {
  const signedBaseline = { ...baseline, projectData: { fields: [...baseline.projectData.fields,
    { id: "waterCarbonFactor", value: "0.32 kgCO₂e/m³", unit: "kgCO₂e/m³", kind: "actual", evidenceSource: "WATER-FACTOR", sourceDate: "2025-12-31" }] } };
  const input = { baseline: signedBaseline, finance, tiers: [
    { ...reviewed, id: "water-1", measureId: "water-saving", inputs: defaultWaterSavingInputs },
    { ...reviewed, id: "rain-6", measureId: "rainwater", rainwaterUnits: 6, inputs: { mode: "known", city: "西安市", unitAnnualM3: 25, unitCost: 100, maxUnits: 10 } },
    { ...reviewed, id: "light-1", measureId: "lighting", inputs: lighting, overlapKey: "COINCI-01" },
    { ...reviewed, id: "pv-1", measureId: "solar-pv", pv: { roofAreaM2: 90, gridCapacityKw: 10 },
      inputs: { solarRoofCapacityKw: "10", solarRoofUnitCost: "1.8", solarEquivalentHours: "1000", solarSelfUsePct: "80%" } },
    { ...reviewed, id: "monitor-1", measureId: "monitoring-platform", inputs: { investment: { mode: "direct", total: 1000 } }, monitoringHasNoSeparateBenefits: true },
    { ...reviewed, id: "heat-1", measureId: "heating-climate-compensation", inputs: { investment: 2000,
      verification: { conditionsConfirmed: true, adjustedBaselineHeatGj: 1000, reportingMeasuredHeatGj: 650 }, billing: { confirmed: true, mode: "metered", meteredPricePerGj: 120 } } },
    { ...reviewed, id: "transformer-1", measureId: "transformer-efficiency", inputs: transformer },
  ] };
  const output = await buildEnergyTierCoefficientTable(input);
  assert.equal(output.rows.length, 7);
  for (const row of output.rows) assert.equal(row.status, "confirmed", `${row.id}: ${row.missing.join("、")}`);
  assert.equal(output.baseline?.fingerprint, baseline.fingerprint);
  assert.equal(output.schemaVersion, 1);
  assert.equal(output.fingerprint, (await buildEnergyTierCoefficientTable(input)).fingerprint);
  const [water, rain, light, pv, monitoring, heat, transformerRow] = output.rows;
  assert.ok(water!.annualWaterSavingM3! >= 66);
  assert.ok(water!.sourceIds.includes("WATER-FACTOR"));
  assert.equal(rain!.investment, 600);
  assert.equal(rain!.annualWaterSavingM3, 150);
  assert.equal(rain!.annualNetBenefit, 750);
  assert.equal(light!.annualElectricitySavingKwh, 44);
  assert.equal(light!.investment, 169.86);
  assert.equal(light!.annualNetBenefit, 35.2);
  assert.ok(light!.sourceIds.includes("POWER-2025") && light!.sourceIds.includes("POWER-FACTOR"));
  assert.equal(pv!.investment, 18_000);
  assert.equal(pv!.annualElectricitySavingKwh, 8_000);
  assert.equal(monitoring!.annualNetBenefit, 0);
  assert.equal(monitoring!.paybackStatus, "no_recovery");
  assert.equal(heat!.annualHeatSavingGj, 350);
  assert.equal(heat!.annualGrossBenefit, 42_000);
  assert.ok(Math.abs(transformerRow!.annualElectricitySavingKwh! - 2098.896) < 1e-8);
  assert.equal(output.portfolioTiers.find(x => x.id === "light-1")?.benefits?.[0]?.overlapKey, "COINCI-01");
  const portfolio = await compareEnergyPortfolio({ finance: output.finance, tiers: output.portfolioTiers, sensitivity: false,
    constraints: { budget: 100_000, requiredMeasures: ["monitoring-platform", "rainwater"], maxPvCapacityKw: 10 } });
  assert.equal(portfolio.baselineStatus, "optimal");
  assert.ok(portfolio.candidates.some(x => x.tierIds.includes("monitor-1") && x.tierIds.includes("rain-6")));
});

test("rainwater tiers use signed survey coefficients, preserve negative and zero values, and honor tier overrides", async () => {
  const sourced = (id: string, value: string, sourceId: string, kind = "actual") =>
    ({ id, value, kind, evidenceSource: sourceId, sourceDate: "2025-12-31" });
  const signedFields = [
    sourced("waterCarbonFactor", "0.32", "POTABLE-FACTOR"),
    sourced("rainAnnualFixedOperatingCost", "10", "RAIN-FIXED-OPEX"),
    sourced("rainAnnualOperatingCostPerUnit", "0", "RAIN-UNIT-OPEX"),
    sourced("rainNetEnergySavingKwhPerM3", "-0.2", "RAIN-NET-ENERGY"),
    sourced("rainNetCarbonReductionKgCo2ePerM3", "-0.4", "RAIN-NET-CARBON"),
  ];
  const tier = { id: "rain", measureId: "rainwater", basis: "approved_design", sourceIds: ["INSTALL-2025"], rainwaterUnits: 6,
    inputs: { mode: "known", city: "西安市", unitAnnualM3: 25, unitCost: 100, maxUnits: 10 } };
  const run = async (fields = signedFields, design = tier) => (await buildEnergyTierCoefficientTable({
    baseline: { ...baseline, projectData: { fields: [...baseline.projectData.fields, ...fields] } }, finance, tiers: [design],
  })).rows[0]!;
  const row = await run();
  assert.equal(row.status, "confirmed");
  assert.equal(row.annualOperatingCost, 10);
  assert.equal(row.annualNetBenefit, 740);
  assert.equal(row.associatedEnergySavingKwh, -30);
  assert.equal(row.annualCarbonReductionTons, -0.06);
  assert.deepEqual(new Set(row.sourceIds), new Set(["INSTALL-2025", "RAIN-FIXED-OPEX", "RAIN-UNIT-OPEX",
    "RAIN-NET-ENERGY", "RAIN-NET-CARBON", "WATER-2025"]));

  const override = { ...tier, annualOperatingCost: 0, inputs: { ...tier.inputs,
    tierAssumptions: { netCarbonReductionKgCo2ePerM3: 0, sourceIds: ["RAIN-DESIGN-OVERRIDE"] } } };
  const overridden = await run(signedFields, override);
  assert.equal(overridden.annualOperatingCost, 0);
  assert.equal(overridden.annualCarbonReductionTons, 0);
  assert.deepEqual(new Set(overridden.sourceIds), new Set(["INSTALL-2025", "RAIN-DESIGN-OVERRIDE", "RAIN-NET-ENERGY", "WATER-2025"]));

  const estimated = await run(signedFields.map(field => field.id.startsWith("rain") ? { ...field, kind: "estimate" } : field));
  assert.equal(estimated.status, "pending");
  assert.equal(estimated.annualOperatingCost, null);
  assert.equal(estimated.associatedEnergySavingKwh, null);
  assert.equal(estimated.annualCarbonReductionTons, 0.048);
});
test("excludes sample, incomplete evidence, disabled direction and invoice-only heat from optimization", async () => {
  const output = await buildEnergyTierCoefficientTable({ baseline: { ...baseline, enabledDirections: ["solar-pv", "rainwater", "heating-climate-compensation"] }, finance, tiers: [
    { ...reviewed, id: "sample", measureId: "rainwater", inputs: { mode: "sample" } },
    { ...reviewed, id: "disabled", measureId: "lighting", inputs: lighting },
    { ...reviewed, id: "pv-missing", measureId: "solar-pv", sourceIds: [], inputs: { solarAnnualElectricityKwh: "88000" } },
    { ...reviewed, id: "heat-bill", measureId: "heating-climate-compensation", inputs: { investment: 2000,
      estimate: { designSavingRatePct: 10, annualHeatBill: 3000, equivalentHeatPricePerGj: 100 }, billing: { confirmed: true, mode: "metered", meteredPricePerGj: 100 } } },
  ] });
  assert.equal(output.rows.every(row => row.status === "pending"), true);
  assert.ok(output.rows[0]?.missing.includes("辉县雨水示例只可用于初算"));
  assert.ok(output.rows[1]?.missing.includes("基线尚未启用该措施方向"));
  assert.ok(output.rows[2]?.missing.includes("档位工程、报价及参数来源编号"));
  assert.equal(output.rows[3]?.annualHeatSavingGj, 3);
  assert.equal(output.rows[3]?.annualGrossBenefit, null);
  assert.equal(output.portfolioTiers[3]?.benefits, undefined);
  assert.ok(output.portfolioTiers.every(tier => tier.status === "pending"));
});

test("missing signed baseline and missing carbon coefficients remain explicit pending values", async () => {
  const output = await buildEnergyTierCoefficientTable({ finance,
    tiers: [{ ...reviewed, id: "light-preview", measureId: "lighting", inputs: { ...lighting, electricityPrice: 0.8 } }] });
  assert.equal(output.baseline, null);
  assert.equal(output.rows[0]?.annualElectricitySavingKwh, 44);
  assert.equal(output.rows[0]?.annualCarbonReductionTons, null);
  assert.ok(output.rows[0]?.missing.includes("当前签认基线及计量期"));
  assert.equal(output.portfolioTiers[0]?.benefits, undefined);
});

test("an explicit zero-installation tier cannot satisfy required measures", async () => {
  const output = await buildEnergyTierCoefficientTable({ baseline, finance, tiers: [
    { ...reviewed, id: "pv-zero", measureId: "solar-pv", inputs: { solarRoofCapacityKw: "0" } },
    { ...reviewed, id: "light-zero", measureId: "lighting", inputs: { ...lighting, targetKwh: 0 } },
  ] });
  assert.equal(output.rows[0]?.investment, 0);
  assert.ok(output.rows[0]?.missing.includes("档位没有计划安装的光伏容量"));
  assert.ok(output.rows[1]?.missing.includes("档位没有计划更换的照明灯具"));
  const portfolio = await compareEnergyPortfolio({ finance, tiers: output.portfolioTiers, sensitivity: false,
    constraints: { budget: 20_000, requiredMeasures: ["solar-pv"] } });
  assert.equal(portfolio.baselineStatus, "pending");
  assert.equal(portfolio.candidates.length, 0);
});

test("partial benefit overlaps are counted once without discarding each tier's independent physical savings", async () => {
  const table = await buildEnergyTierCoefficientTable({ baseline, finance, tiers: [
    { ...reviewed, id: "light", measureId: "lighting", inputs: lighting,
      overlapShares: [{ overlapKey: "COINCI-01", sharePct: 50, sourceId: "RECONCILIATION-1" }] },
    { ...reviewed, id: "pv", measureId: "solar-pv",
      inputs: { solarRoofCapacityKw: "10", solarRoofUnitCost: "1.8", solarEquivalentHours: "1000", solarSelfUsePct: "80%" },
      overlapShares: [{ overlapKey: "COINCI-01", sharePct: 0.275, sourceId: "RECONCILIATION-1" }] },
  ] });
  assert.equal(table.rows[0]?.annualElectricitySavingKwh, 44);
  assert.equal(table.rows[1]?.annualElectricitySavingKwh, 8000);
  assert.ok(table.rows.every(row => row.sourceIds.includes("RECONCILIATION-1")));
  const portfolio = await compareEnergyPortfolio({ finance, tiers: table.portfolioTiers, sensitivity: false,
    constraints: { budget: 30_000, requiredMeasures: ["lighting", "solar-pv"] } });
  const candidate = portfolio.scenarios[0]?.candidate;
  assert.equal(candidate?.investment, 18169.86);
  assert.ok(Math.abs(candidate!.annualElectricitySavingKwh - 8022) < 1e-9);
  assert.ok(Math.abs(candidate!.annualGrossBenefit - 6417.6) < 1e-9);
  assert.deepEqual(candidate?.overlaps.map(row => row.key), ["COINCI-01"]);
});
