import assert from "node:assert/strict";
import { test } from "node:test";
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

test("builds seven independently measured coefficient rows and supplies the exact portfolio input", async () => {
  const input = { baseline, finance, assumptions: { waterCarbonFactor: 0.32, sourceIds: ["WATER-FACTOR"] }, tiers: [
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
