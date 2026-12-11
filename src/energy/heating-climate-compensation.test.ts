import assert from "node:assert/strict";
import test from "node:test";
import { calculateHeatingClimateCompensation } from "./heating-climate-compensation.js";

const curve = { coldOutdoorTempC: -10, coldSupplyTempC: 60, warmOutdoorTempC: 10, warmSupplyTempC: 40 };
const measured = { conditionsConfirmed: true, adjustedBaselineHeatGj: 1000, reportingMeasuredHeatGj: 800 };
const metered = { mode: "metered", confirmed: true, meteredPricePerGj: 80 };

test("interpolates supply temperature and holds the nearest endpoint", () => {
  const result = calculateHeatingClimateCompensation({
    tiers: [-15, -10, 0, 10, 15].map(outdoorTempC => ({ id: `${outdoorTempC}`, temperatureCompensation: { ...curve, outdoorTempC } })),
  });
  assert.deepEqual(result.tiers.map(tier => tier.targetSupplyTempC), [60, 60, 50, 40, 40]);
  assert.ok(result.tiers[0]!.sourceIds.includes("GB/T50893-2013-C"));
  assert.throws(() => calculateHeatingClimateCompensation({
    tiers: [{ id: "1", temperatureCompensation: { ...curve, outdoorTempC: 0, warmOutdoorTempC: -10 } }],
  }), /暖端室外温度/u);
});

test("estimates from bills but keeps invoiced-equivalent heat out of verification and finance", () => {
  const response = calculateHeatingClimateCompensation({ finance: { analysisYears: 10, discountRatePct: 5 }, carbonFactorKgPerGj: 110, tiers: [
    { id: "invoice", investment: 18_500, annualOperatingCost: 500, billing: { ...metered, settlementSavingGj: 611.52 },
      estimate: { annualHeatBill: 436_800, equivalentHeatPricePerGj: 436_800 / 6115.2, designSavingRatePct: 10 },
      verification: { conditionsConfirmed: true, reportingMeasuredHeatGj: 5000 } },
    { id: "unconfirmed", investment: 100, annualOperatingCost: 0, verification: measured,
      billing: { mode: "area", approvedContractSavingAmount: 1000 } },
    { id: "zero", estimate: { annualHeatBill: 1000, equivalentHeatPricePerGj: 10, baselineHeatGj: 0, designSavingRatePct: 10 } },
  ] });
  const [invoice, unconfirmed, zero] = response.tiers;
  assert.equal(invoice!.estimate?.baselineBasis, "bill_conversion");
  assert.ok(Math.abs(invoice!.annualHeatSavingGj! - 611.52) < 1e-9);
  assert.ok(Math.abs(invoice!.estimate!.annualAfterHeatGj! - 5503.68) < 1e-9);
  assert.equal(invoice!.heatSavingBasis, "estimate");
  assert.equal(invoice!.carbonReductionBasis, "estimate");
  assert.ok(Math.abs(invoice!.annualCarbonReductionTons! - 67.2672) < 1e-9);
  assert.equal(invoice!.verification.annualHeatSavingGj, null);
  assert.equal(unconfirmed!.verification.annualHeatSavingGj, 200);
  for (const tier of [invoice!, unconfirmed!]) {
    assert.equal(tier.billingStatus, "pending");
    assert.equal(tier.annualHeatSavingAmount, null);
    assert.equal(tier.annualNetBenefit, null);
    assert.equal(tier.npv, null);
    assert.equal(tier.paybackYears, null);
  }
  assert.equal(zero!.estimate?.baselineBasis, "provided");
  assert.equal(zero!.annualHeatSavingGj, 0);
});

test("settles a weather-adjusted verified tier and calculates itemized investment, emissions and finance", () => {
  const result = calculateHeatingClimateCompensation({
    finance: { analysisYears: 2, discountRatePct: 10 }, carbonFactorKgPerGj: 110, sourceIds: ["HEAT-AUDIT", "HEAT-AUDIT"],
    tiers: [{ id: "retrofit", sourceIds: ["HEAT-AUDIT", "QUOTE-02", "METER-02"], billing: metered,
      annualOperatingCost: 2000, investmentItems: [{ name: "阀门", quantity: 2, unitPrice: 8000 }, { name: "配套", quantity: 1, unitPrice: 5000 }],
      estimate: { baselineHeatGj: 950, designSavingRatePct: 10 },
      verification: { conditionsConfirmed: true, reportingMeasuredHeatGj: 800,
        hddModel: { interceptGjPerPeriod: 100, slopeGjPerDegreeDay: 2, reportingPeriodHdd: [100, 300] } },
    }],
  });
  const tier = result.tiers[0]!;
  assert.equal(tier.investment, 21_000);
  assert.equal(tier.annualOperatingCost, 2000);
  assert.equal(tier.verification.adjustedBaselineHeatGj, 1000);
  assert.equal(tier.verification.savingRatePct, 20);
  assert.equal(tier.estimate?.annualHeatSavingGj, 95);
  assert.equal(tier.annualHeatSavingGj, 200);
  assert.equal(tier.annualCarbonReductionTons, 22);
  assert.equal(tier.carbonReductionBasis, "verified");
  assert.equal(tier.annualHeatSavingAmount, 16_000);
  assert.equal(tier.annualNetBenefit, 14_000);
  assert.equal(tier.paybackYears, 1.5);
  assert.equal(tier.paybackStatus, "recoverable");
  assert.ok(Math.abs(tier.npv! - 3297.520661157) < 1e-8);
  assert.deepEqual(tier.projectSourceIds, ["HEAT-AUDIT", "QUOTE-02", "METER-02"]);
  assert.ok(tier.sourceIds.includes("FEMP-MV-5.0-C"));
  assert.deepEqual(tier.missing, []);
});

test("distinguishes fixed area rates, approved contract proceeds, two-part tariffs and increased heat use", () => {
  const twoPart = { ...metered, mode: "two_part" };
  const { tiers } = calculateHeatingClimateCompensation({ carbonFactorKgPerGj: 100, finance: { analysisYears: 3, discountRatePct: 0 }, tiers: [
    { id: "area", investment: 3000, annualOperatingCost: 50, billing: { mode: "area", confirmed: true } },
    { id: "contract", investment: 3000, annualOperatingCost: 0, billing: { mode: "area", confirmed: true, approvedContractSavingAmount: 1000 } },
    { id: "two-part", investment: 2000, annualOperatingCost: 0, verification: measured,
      billing: { ...twoPart, fixedChargeUnchanged: true, settlementSavingGj: 120 } },
    { id: "fixed-not-reviewed", verification: measured, billing: twoPart },
    { id: "increased", investment: 3000, annualOperatingCost: 0, billing: metered,
      verification: { ...measured, reportingMeasuredHeatGj: 1050 } },
  ] });
  assert.deepEqual(tiers.map(t => t.annualHeatSavingAmount), [0, 1000, 9600, null, -4000]);
  assert.deepEqual(tiers.map(t => t.paybackStatus), ["no_recovery", "recoverable", "recoverable", "pending", "no_recovery"]);
  assert.equal(tiers[0]!.annualNetBenefit, -50);
  assert.equal(tiers[0]!.npv, -3150);
  assert.equal(tiers[1]!.paybackYears, 3);
  assert.equal(tiers[4]!.annualHeatSavingGj, -50);
  assert.equal(tiers[4]!.annualCarbonReductionTons, -5);
});

test("keeps incomplete tiers pending and rejects ambiguous or invalid inputs", () => {
  const { tiers } = calculateHeatingClimateCompensation({ tiers: [
    { id: "missing", verification: { ...measured, conditionsConfirmed: false } },
    { id: "invalid-model", verification: { conditionsConfirmed: true, reportingMeasuredHeatGj: 0,
      hddModel: { interceptGjPerPeriod: -10, slopeGjPerDegreeDay: 1, reportingPeriodHdd: [2, 20] } } },
  ] });
  for (const tier of tiers) {
    assert.equal(tier.investment, null);
    assert.equal(tier.annualOperatingCost, null);
    assert.equal(tier.heatSavingBasis, "pending");
    assert.equal(tier.paybackStatus, "pending");
  }
  assert.ok(tiers[1]!.missing.some(issue => issue.includes("负数")));
  assert.throws(() => calculateHeatingClimateCompensation({ tiers: [{ id: "1" }, { id: "1" }] }), /档位编号不能重复/u);
  assert.throws(() => calculateHeatingClimateCompensation({ tiers: [{ id: "1", annualOperatingCost: -1 }] }));
});
