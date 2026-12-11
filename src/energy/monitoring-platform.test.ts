import assert from "node:assert/strict";
import test from "node:test";
import { calculateOfficeFields } from "./office-formulas.js";
import { calculateMonitoringPlatform, reviewMonitoringPlatformInputs } from "./monitoring-platform.js";
import { monitoringCostDefinitions } from "./monitoring-platform-formulas.js";

test("monitoring-platform coverage and classified totals follow the office report", () => {
  const result = calculateMonitoringPlatform(reviewMonitoringPlatformInputs({
    meterRows: [
      { id: "meter1", target: 10, installed: 7 },
      { id: "meter2", target: 3, installed: 4 },
      { id: "meter3", target: "na", installed: 2 },
      { id: "meter4", target: 2, installed: "—" },
      { id: "meter6", installed: 2 },
      { id: "meter7", target: 1, installed: 0 },
      { id: "meter8", target: 1, installed: 1 },
    ],
    existingMeters: { water: 5, heat: "na" },
    connectedMeters: { electric: 4, water: 0 },
  }));
  const report = calculateOfficeFields({
    meter1Target: "10", meter1Installed: "7", meter2Target: "3", meter2Installed: "4",
    meter3Target: "不适用", meter3Installed: "2", meter4Target: "2", meter4Installed: "—",
    meter6Installed: "2", meter7Target: "1", meter7Installed: "0", meter8Target: "1", meter8Installed: "1",
    waterMeterCount: "5", heatMeterCount: "不适用",
  });
  assert.deepEqual(result.meterRows.map(({ coveragePct, gap }) => [coveragePct, gap]), [
    [70, 3], [4 / 3 * 100, 0], [null, null], [null, null], [null, 0], [null, 0], [0, 1], [100, 0],
  ]);
  assert.equal(result.meterRows[2]!.installed, 2);
  assert.equal(result.meterRows[3]!.installed, null);
  assert.equal(result.meterRows[7]!.energy, "gas");
  for (const { id, coveragePct, gap } of result.meterRows) {
    assert.equal(coveragePct, report[`${id}Pct`]!.value);
    assert.equal(gap, report[`${id}Gap`]!.value);
  }
  assert.deepEqual(result.existingMeters, { electric: 13, water: 5, heat: null });
  assert.equal(result.existingMeters.electric, report.electricMeterCountUsed!.value);
  assert.equal(result.existingMeters.water, report.waterMeterCountUsed!.value);
  assert.equal(result.existingMeters.heat, report.heatMeterCountUsed!.value);
  assert.deepEqual(result.connectedMeters, { electric: 4, water: 0 });
});

test("monitoring platform investment sums all six priced work items without inventing quantities", () => {
  const quantities = [1, 1, 3, 8, 4, 120.5];
  const prices = [114_900, 10_600, 2_500, 780, 2_700, 6];
  const detail = monitoringCostDefinitions.map(([id], index) => ({ id, quantity: quantities[index], unitCost: prices[index] }));
  const inputs = reviewMonitoringPlatformInputs({ meterRows: [{ id: "meter1", target: 16, installed: 1 }],
    investment: { mode: "itemized", total: 42, items: detail } });
  const result = calculateMonitoringPlatform(inputs);
  const report = calculateOfficeFields(Object.fromEntries(monitoringCostDefinitions.flatMap(([id, cost], index) => [
    [id, String(quantities[index])], [cost, String(prices[index])],
  ])));
  assert.deepEqual(result.investment.items.map(item => item.subtotal), [114900, 10600, 7500, 6240, 10800, 723]);
  assert.equal(result.investment.total, 150763);
  assert.equal(result.investment.total, report.monitorInvestmentUsed!.value);
  assert.equal(result.meterRows[0]!.gap, 15);
  assert.equal(result.investment.items.find(item => item.id === "monitorNewElectricMeters")?.quantity, 8);
});

test("investment stays pending for a missing quantity or positive item's quote, but uses explicit zero and confirmed totals", () => {
  const items = monitoringCostDefinitions.map(([id], index) =>
    index < 2 ? (index === 0 ? { id, quantity: 2 } : { id, unitCost: 10 }) : { id, quantity: 0 });
  const reviewed = reviewMonitoringPlatformInputs({ investment: { mode: "itemized", items } });
  const pending = calculateMonitoringPlatform(reviewed).investment;
  assert.deepEqual(pending.missing, ["能源监测软件含税单价", "边缘主机及 UPS工程量"]);
  assert.equal(pending.total, null);
  assert.deepEqual(pending.items.map(item => item.subtotal), [null, null, 0, 0, 0, 0]);
  const knownZero = calculateMonitoringPlatform({ ...reviewed, investment: { ...reviewed.investment, mode: "direct", total: 0 } }).investment;
  assert.deepEqual(knownZero, { mode: "direct", total: 0, missing: [], items: [] });
  const knownTotal = calculateMonitoringPlatform({ ...reviewed, investment: { ...reviewed.investment, mode: "direct", total: 200_000 } }).investment;
  assert.equal(knownTotal.total, calculateOfficeFields({ monitorInvestment: "200000" }).monitorInvestmentUsed!.value);
  const awaitingTotal = calculateMonitoringPlatform({ ...reviewed, investment: { ...reviewed.investment, mode: "direct" } }).investment;
  assert.deepEqual(awaitingTotal.missing, ["核定的监测平台投资总额"]);
  assert.equal(awaitingTotal.total, null);
});

test("review rejects duplicate IDs, invalid counts and unsupported investment modes", () => {
  assert.throws(() => reviewMonitoringPlatformInputs({ meterRows: [{ id: "meter1" }, { id: "meter1" }] }), /重复/u);
  assert.throws(() => reviewMonitoringPlatformInputs({ meterRows: [{ id: "meter4", installed: 2.5 }] }), /非负整数/u);
  assert.throws(() => reviewMonitoringPlatformInputs({ investment: { mode: "itemized", items: [{ id: "monitorSoftwareCount", quantity: -1 }] } }), /非负整数/u);
  assert.throws(() => reviewMonitoringPlatformInputs({ investment: { mode: "choose" } }), /投资测算方式/u);
});
