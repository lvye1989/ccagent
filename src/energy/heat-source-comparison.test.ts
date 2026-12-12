import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateHeatSourceComparison as calculate, heatSourceComparisonSchema, type HeatSourceComparisonInput } from "./heat-source-comparison.js";

const near = (v: number | null, expected: number) => assert.ok(v !== null && Math.abs(v - expected) < 1e-6, String(v) + " ≠ " + expected);
const empty = { npv: [], annualCost: [], carbon: [] };
const sample = {
  basis: "合成边界测试",
  bins: [{ temperatureC: 5, hours: 100, averageLoadKw: 100, peakLoadKw: 150 }],
  existing: { kind: "gas", boilerCapacityKw: 150 },
  commonAuxKw: 4, boilerAuxKw: 6,
  gas: { heatingValueMjPerM3: 40, efficiencyPct: 90, pricePerM3: 3, carbonKgPerM3: 2 },
  electricity: { availableKw: 40, pricePerKwh: 1, carbonKgPerKwh: .5 },
  hybrid: { sourceModificationConfirmed: true, fullBackupRequired: false, boilerCapacityKw: 30,
    switchTemperaturesC: [5], heatPump: [{ temperatureC: 5, capacityKw: 120, cop: 4 }],
    investment: 1500, annualOperatingCost: 100 },
  finance: { analysisYears: 2, discountRatePct: 10 },
} satisfies HeatSourceComparisonInput;

test("Atushi reference: fixed performance, shared pumps, boiler-only auxiliaries and no invented peaks", () => {
  const input = {
    bins: [{ temperatureC: 5, hours: 978, averageLoadKw: 3300 }, { temperatureC: -5, hours: 2646, averageLoadKw: 7920 }],
    existing: { kind: "gas" }, commonAuxKw: 420.75, boilerAuxKw: 27.5,
    gas: { heatingValueMjPerM3: 35.6, efficiencyPct: 90, pricePerM3: 1.22 },
    electricity: { pricePerKwh: .4 },
    hybrid: { switchTemperaturesC: [5], heatPump: [{ temperatureC: 5, capacityKw: 6134, cop: 3.02 }], annualOperatingCost: 0 },
  };
  const result = calculate(input);
  const [a, b] = result.scenarios;
  assert.equal(result.draft, true);
  assert.equal(result.hours, 3624);
  near(a.heatGj, 87061.392);
  near(b.heatGj, a.heatGj!);
  near(a.annualCost, 3964854.930337079);
  near(b.annualCost, 3939159.488563137);
  near(b.annualSaving, 25695.441773941413);
  near(b.breakEvenElectricityPricePerKwh, .424664928798);
  near(b.breakEvenGasPricePerM3, 1.14914128035);
  near(b.breakEvenHeatPumpCop, 2.848759669);
  assert.equal(b.feasibility, "pending");
  assert.equal(b.requiredBoilerKw, null);
  assert.equal(b.requiredElectricalKw, null);
  assert.equal(b.carbonTons, null);
  assert.equal(b.npv, null);
  assert.equal(b.paybackYears, null);
  assert.deepEqual(result.bestByObjective, empty);
  assert.match(b.missing.join(" "), /峰值/u);
  assert.match(result.assumptions.join(" "), /单个性能点/u);
});

test("checks capacity at peak but dispatches at mean, with separate energy cost, incremental O&M and year-end NPV", () => {
  const result = calculate(sample);
  const [a,b] = result.scenarios;
  assert.equal(a.feasibility, "feasible");
  assert.equal(b.feasibility, "feasible");
  near(b.requiredElectricalKw, 40);
  near(b.requiredBoilerKw, 30);
  near(a.gasM3, 1000);
  near(b.gasM3, 0);
  near(b.annualEnergyCost, 2900);
  near(b.grossAnnualSaving, 1100);
  near(b.annualCost, 3000);
  near(b.annualSaving, 1000);
  near(b.npv, -1500 + 1000 / 1.1 + 1000 / 1.21);
  near(b.breakEvenInvestment, b.npv! + 1500);
  near(b.paybackYears, 1.5);
  near(b.carbonTons, 1.45);
  near(b.carbonSavingTons, 1.05);
  near(b.effectiveHeatPumpCop, 4);
  assert.deepEqual(result.bestByObjective, { npv: [b.id], annualCost: [b.id], carbon: [b.id] });
  const noFinance = calculate({ ...sample, finance: undefined }).scenarios[1];
  assert.equal(noFinance.npv, null);
  near(noFinance.paybackYears, 1.5);
  for (const change of [{ gas: { ...sample.gas, pricePerM3: b.breakEvenGasPricePerM3 } },
    { electricity: { ...sample.electricity, availableKw: 100, pricePerKwh: b.breakEvenElectricityPricePerKwh } },
    { hybrid: { ...sample.hybrid, heatPump: [{ ...sample.hybrid.heatPump[0], cop: b.breakEvenHeatPumpCop }] },
      electricity: { ...sample.electricity, availableKw: 100 } }]) {
    near(calculate({ ...sample, ...change }).scenarios[1].annualSaving, 0);
  }
});

test("fixed heat charge only falls after confirmed contract exit, and controls require the same service", () => {
  const external = { ...sample, existing: { kind: "purchased", annualFixedCost: 5000, pricePerGj: 0, carbonKgPerGj: 50 },
    control: { sameServiceConfirmed: true, savingPct: 10, annualOperatingCost: 0, investment: 100 } };
  const [a,c,h] = calculate(external).scenarios;
  near(a.purchasedHeatGj, 36);
  near(c.purchasedHeatGj, 32.4);
  near(c.annualSaving, 0);
  near(c.carbonSavingTons, .18);
  near(h.annualCost, 8000);
  near(h.annualSaving, -2600);
  const exited = calculate({ ...external, hybrid: { ...external.hybrid, purchasedHeatContractExitConfirmed: true } }).scenarios[2];
  near(exited.annualSaving, 2400);
  const unconfirmed = calculate({ ...external, control: { ...external.control, sameServiceConfirmed: false } }).scenarios[1];
  assert.equal(unconfirmed.annualSaving, null);
  assert.equal(unconfirmed.feasibility, "pending");
});

test("temperature interpolation, boiler supplementation and exact switch points respect energy conservation", () => {
  const result = calculate({ ...sample, hybrid: { ...sample.hybrid, switchTemperaturesC: [6,5,4], boilerCapacityKw: 150,
    heatPump: [{ temperatureC: 10, capacityKw: 100, cop: 5 }, { temperatureC: 0, capacityKw: 60, cop: 3 }] } });
  const [,off,on,tie] = result.scenarios;
  near(off.heatPumpHeatGj, 0);
  near(on.heatPumpHeatGj, 28.8);
  near(on.boilerHeatGj, 7.2);
  near(on.gasM3, 200);
  near(on.effectiveHeatPumpCop, 4);
  near(on.electricityKwh, 3000);
  near(on.heatPumpHeatGj! + on.boilerHeatGj!, on.heatGj!);
  assert.deepEqual(result.bestByObjective.annualCost, [on.id, tie.id]);
  const outside = calculate({ ...sample, hybrid: { ...sample.hybrid, heatPump:
    [{ temperatureC: 6, capacityKw: 120, cop: 4 }, { temperatureC: 8, capacityKw: 122, cop: 5 }] } }).scenarios[1];
  assert.equal(outside.feasibility, "pending");
  assert.equal(outside.annualSaving, null);
  assert.match(outside.missing.join(" "), /外推/u);
});

test("constrained baseline, undersized boiler, full backup and insufficient electricity block incremental claims", () => {
  for (const change of [
    { existing: { ...sample.existing, boilerCapacityKw: 149 } },
    { hybrid: { ...sample.hybrid, boilerCapacityKw: 29 } },
    { hybrid: { ...sample.hybrid, fullBackupRequired: true } },
    { electricity: { ...sample.electricity, availableKw: 39 } },
  ]) {
    const result = calculate({ ...sample, ...change });
    const b = result.scenarios[1];
    assert.ok(result.scenarios.some(s => s.feasibility === "infeasible"));
    for (const value of [b.annualSaving, b.npv, b.paybackYears, b.breakEvenElectricityPricePerKwh, b.breakEvenHeatPumpCop,
      b.breakEvenGasPricePerM3, b.breakEvenInvestment, b.carbonSavingTons]) assert.equal(value, null);
    assert.deepEqual(result.bestByObjective, empty);
  }
});

test("unknowns are never quietly converted to zero, with shared unknowns cancelling in a paired difference", () => {
  const noCommon = calculate({ ...sample, commonAuxKw: undefined, electricity: { pricePerKwh: 1 } });
  const b = noCommon.scenarios[1];
  assert.equal(b.electricityKwh, null);
  assert.equal(b.annualCost, null);
  near(b.annualSaving, 1000);
  assert.match(b.missing.join(" "), /可用电力/u);
  const noOpex = calculate({ ...sample, hybrid: { ...sample.hybrid, annualOperatingCost: undefined } }).scenarios[1];
  near(noOpex.grossAnnualSaving, 1100);
  assert.equal(noOpex.annualSaving, null);
  assert.equal(noOpex.npv, null);
  assert.equal(noOpex.breakEvenHeatPumpCop, null);
  const partial = calculate({ ...sample, gas: { pricePerM3: 3 } });
  assert.equal(partial.scenarios[0].gasM3, null);
  assert.equal(partial.scenarios[1].annualSaving, null);
  assert.deepEqual(partial.bestByObjective, empty);
  for (const change of [{ basis: undefined }, { hybrid: { ...sample.hybrid, sourceModificationConfirmed: false } },
    { hybrid: { ...sample.hybrid, fullBackupRequired: undefined } }, { hybrid: undefined }]) {
    assert.deepEqual(calculate({ ...sample, ...change }).bestByObjective, empty);
  }
});

test("rejects duplicate curve temperatures, impossible data, ambiguous switch points and excess hours", () => {
  for (const change of [{ bins: [{ ...sample.bins[0], peakLoadKw: 99 }] }, { bins: [{ ...sample.bins[0], hours: 8785 }] },
    { gas: { ...sample.gas, efficiencyPct: 0 } }, { hybrid: { ...sample.hybrid, switchTemperaturesC: [2,2] } },
    { hybrid: { ...sample.hybrid, heatPump: [...sample.hybrid.heatPump, ...sample.hybrid.heatPump] } },
    { hybrid: { ...sample.hybrid, heatPump: [{ ...sample.hybrid.heatPump[0], cop: 0 }] } },
    { control: { sameServiceConfirmed: true, savingPct: 100 } }]) {
    assert.equal(heatSourceComparisonSchema.safeParse({ ...sample, ...change }).success, false);
  }
});
