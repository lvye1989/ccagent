import assert from "node:assert/strict";
import test from "node:test";
import { utils, write } from "xlsx";
import { approveOfficeDatabaseBaseline } from "./office-database-baseline.js";
import { calculateMvSettlement, parseMvMeterFile, type MvSettlementInput } from "./mv-settlement.js";

const origin = (sourceId: string, sourceDate = "2027-01-06") => ({ sourceId, sourceDate });
const thermal = { heatGj: "200", heatBillingMode: "按供热面积计价" };

function approved(withHeat = false) {
  const evidence = Object.fromEntries(["buildingArea", "baselineYear", "electricityKwh", "waterM3", ...(withHeat ? ["heatGj"] : [])]
    .map(id => [id, { source: `base-${id}`, date: "2026-01-05", kind: "actual" }]));
  return approveOfficeDatabaseBaseline({ revision: 1, conflicts: [], provenance: {},
    values: { projectName: "办公楼", facilityUse: "办公", buildingArea: "900", baselineYear: "2025", electricityKwh: "12000", waterM3: "4000", ...(withHeat && thermal) } },
  { revision: 1, reviewer: "核定人员", boundary: "办公楼同口径结算边界", periodStart: "2025-01-01", periodEnd: "2025-12-31", evidence }, "2026-01-06T00:00:00Z");
}

const start = "2026-01-01", end = "2026-12-31";
const headers = ["介质", "表计编号", "开始日期", "结束日期", "计量单位", "区间用量", "期初读数", "期末读数", "凭证编号"];
const table = [headers, ["电力", "E1", start, "2026-06-30", "千瓦时", "", "1000", "5000", "E-1"],
  ["电力", "E1", "2026/7/1", end, "kWh", "", "5000", "9000", "E-2"], ["电力", "E2", start, end, "kWh", "1000", "", "", "E-3"],
  ["用水", "W1", start, end, "立方米", "3000", "", "", "W-1"]];
const csv = Buffer.from("\ufeff" + table.map(row => row.join(",")).join("\r\n"));

function inputs(baseline = approved()): MvSettlementInput {
  return {
    baselineVersion: baseline.version, baselineFingerprint: baseline.fingerprint, boundary: baseline.boundary, periodStart: start, periodEnd: end,
    readings: parseMvMeterFile({ name: "抄表.csv", bytes: csv }).readings,
    commodities: [{ commodity: "electricity", meters: ["E1", "E2"], meterScopeSourceId: "scope-e",
      adjustment: { direct: { amount: 50, ...origin("change", "2026-07-01") }, variables: [
        { name: "供暖度日", unit: "℃·d", baselineValue: 1000, reportingValue: 900, coefficient: 2, ...origin("weather") },
      ] }, billing: { mode: "metered", unitRate: 0.8, ...origin("tariff-e") }, emissionFactor: { amount: 0.5, ...origin("carbon") } },
    { commodity: "water", meters: ["W1"], meterScopeSourceId: "scope-w", adjustment: { direct: { amount: 0, ...origin("no-adjustment") } },
      billing: { mode: "metered", unitRate: 3, ...origin("tariff-w") } }], operatingCost: { amount: 280, ...origin("ops") },
    actualInvestment: { amount: 10000, ...origin("completion-invoice") },
    sharing: { mode: "marginal", ...origin("contract"), bands: [{ through: 1000, serviceProviderPct: 60 }, { through: null, serviceProviderPct: 30 }] },
  };
}

test("CSV readings verify signed baseline, apply sourced weather terms and distribute contract marginal shares", () => {
  const baseline = approved();
  const file = parseMvMeterFile({ name: "抄表.csv", bytes: csv });
  const input = inputs(baseline);
  const result = calculateMvSettlement(input, baseline, { readingSource: file.source });
  assert.equal(result.status, "ready");
  assert.deepEqual(result.issues, []);
  assert.equal(result.baseline.projectDataFingerprint, baseline.projectData.fingerprint);
  assert.deepEqual(result.lines.map(({ adjustedBaseline, measuredConsumption, savings, grossBenefit, carbonReductionTons }) =>
    ({ adjustedBaseline, measuredConsumption, savings, grossBenefit, carbonReductionTons })), [
    { adjustedBaseline: 11850, measuredConsumption: 9000, savings: 2850, grossBenefit: 2280, carbonReductionTons: 1.425 },
    { adjustedBaseline: 4000, measuredConsumption: 3000, savings: 1000, grossBenefit: 3000, carbonReductionTons: null },
  ]);
  assert.equal(result.settlement.grossBenefit, 5280);
  assert.equal(result.settlement.netBenefit, 5000);
  assert.equal(result.settlement.serviceProviderBenefit, 1800);
  assert.equal(result.settlement.customerBenefit, 3200);
  assert.equal(result.actualInvestment?.sourceId, "completion-invoice");
  assert.ok(["scope-e", "weather", "base-electricityKwh", "ops", "contract", "E-1"].every(sourceId => result.sourceIds.includes(sourceId)));
  assert.deepEqual(result.lines[0]!.meters[0]!.rows.map(item => item.sourceRow), [2, 3]);
  assert.equal(result.fingerprint, calculateMvSettlement(input, baseline, { readingSource: file.source }).fingerprint);
  assert.notEqual(result.fingerprint, calculateMvSettlement({ ...input, operatingCost: { ...input.operatingCost!, amount: 281 } }, baseline, { readingSource: file.source }).fingerprint);
});

test("rejects overlapping and non-contiguous meter registers, without releasing a bilateral payment", () => {
  const baseline = approved(), input = inputs(baseline);
  const first = input.readings[0]!, second = input.readings[1]!, third = input.readings[2]!;
  const result = calculateMvSettlement({ ...input, readings: [first, { ...second, startReading: 5010 },
    { ...first, periodStart: "2026-03-01", periodEnd: "2026-03-31", sourceId: "duplicate" },
    { ...third, meterId: "UNKNOWN" }, input.readings[3]!] }, baseline);
  assert.equal(result.status, "partial");
  assert.equal(result.lines[0]!.measuredConsumption, null);
  assert.equal(result.lines[1]!.measuredConsumption, 3000);
  assert.equal(result.settlement.serviceProviderBenefit, null);
  assert.equal(result.settlement.grossBenefit, null);
  assert.ok(["meter_register_discontinuity", "overlapping_meter_period", "incomplete_meter_coverage", "unregistered_meter"]
    .every(code => result.issues.some(issue => issue.code === code)));
});

test("a partial settlement period needs a sourced sub-period instead of annual prorating", () => {
  const baseline = approved(), whole = inputs(baseline);
  const first = whole.readings[0]!;
  const line = { ...whole.commodities[0]!, meters: [first.meterId] };
  const input = { ...whole, periodEnd: first.periodEnd, readings: [first], commodities: [line] };
  const pending = calculateMvSettlement(input, baseline);
  assert.ok(pending.issues.some(item => item.code === "missing_period_baseline"));
  assert.equal(pending.lines[0]!.adjustedBaseline, null);
  const confirmed = calculateMvSettlement({ ...input, commodities: [{ ...line, periodBaseline: {
    amount: 6000, ...origin("signed-h1"), baselinePeriodStart: "2025-01-01", baselinePeriodEnd: "2025-06-30",
  } }] }, baseline);
  assert.equal(confirmed.status, "ready");
  assert.equal(confirmed.lines[0]!.adjustedBaseline, 5850);
  assert.equal(confirmed.lines[0]!.unadjustedBaseline?.evidence[1]?.sourceId, "signed-h1");
  const differentlyAligned = { amount: 6000, ...origin("signed-h2"), baselinePeriodStart: "2025-07-01", baselinePeriodEnd: "2025-12-31" };
  const mismatch = calculateMvSettlement({ ...input, commodities: [{ ...line, periodBaseline: differentlyAligned }] }, baseline);
  assert.ok(mismatch.issues.some(item => item.code === "period_comparability_unverified"));
  const matched = calculateMvSettlement({ ...input, commodities: [{ ...line, periodBaseline: { ...differentlyAligned, comparability: origin("agreed-h2-mapping") } }] }, baseline);
  assert.equal(matched.status, "ready");
  assert.ok(matched.sourceIds.includes("agreed-h2-mapping"));
  assert.throws(() => calculateMvSettlement({ ...input, baselineVersion: 12 }, baseline), { code: "ENERGY_MV_BASELINE" });
  assert.throws(() => calculateMvSettlement({ ...input, boundary: "另一园区" }, baseline), { code: "ENERGY_MV_BASELINE" });
});

test("an area-based heat contract requires a confirmed amount; net deficits require an explicit policy", () => {
  const baseline = approved(true), common = inputs(baseline);
  const reading = { commodity: "heat", meterId: "H1", periodStart: start, periodEnd: end, unit: "GJ", consumption: 170, sourceId: "heat-meter" } as const;
  const entry = { commodity: "heat", meters: ["H1"], meterScopeSourceId: "scope-h", adjustment: { direct: { amount: 0, ...origin("no-adj") } } } as const;
  const input = { ...common, readings: [reading], commodities: [{ ...entry, billing: { mode: "metered", unitRate: 40, ...origin("area-heat-bill") } }] };
  const pending = calculateMvSettlement(input, baseline);
  assert.equal(pending.lines[0]!.savings, 30);
  assert.equal(pending.lines[0]!.grossBenefit, null);
  assert.ok(pending.issues.some(item => item.code === "heat_billing_mismatch"));
  const closed = { ...input, commodities: [{ ...entry, billing: { mode: "approved_amount", amount: 100, ...origin("approved-bill-saving") } }] };
  const deficit = calculateMvSettlement(closed, baseline);
  assert.equal(deficit.settlement.netBenefit, -180);
  assert.equal(deficit.settlement.customerBenefit, null);
  assert.ok(deficit.issues.some(item => item.code === "missing_deficit_policy"));
  const agreed = calculateMvSettlement({ ...closed, sharing: { ...common.sharing, deficitPolicy: { mode: "proportional", serviceProviderPct: 25 } } }, baseline);
  assert.equal(agreed.status, "ready");
  assert.equal(agreed.settlement.serviceProviderBenefit, -45);
  assert.equal(agreed.settlement.customerBenefit, -135);
});

test("a cross-zero uncertainty interval keeps measured savings and requires a sourced settlement lower bound", () => {
  const baseline = approved(), input = inputs(baseline);
  const [power, water] = input.commodities;
  const uncertainty = { lowerBound: -50, upperBound: 3000, confidencePct: 90, method: "计量与基线误差合成", ...origin("UNC-1") };
  const run = (declared: typeof power.uncertainty) => calculateMvSettlement({ ...input,
    commodities: [{ ...power, uncertainty: declared }, water] }, baseline);
  const pending = run(uncertainty);
  assert.equal(pending.lines[0]!.savings, 2850);
  assert.equal(pending.lines[0]!.settlementQuantity, null);
  assert.equal(pending.settlement.netBenefit, null);
  assert.ok(pending.issues.some(issue => issue.code === "uncertainty_crosses_zero"));
  const lower = run({ ...uncertainty, crossingZeroPolicy: { mode: "interval_lower", ...origin("LOWER-CLAUSE") } });
  assert.equal(lower.status, "ready");
  assert.equal(lower.lines[0]!.savings, 2850);
  assert.equal(lower.lines[0]!.settlementQuantity, -50);
  assert.equal(lower.lines[0]!.settlementQuantityBasis, "interval_lower");
  assert.equal(lower.lines[0]!.grossBenefit, -40);
  assert.equal(lower.settlement.netBenefit, 2680);
  assert.ok(lower.sourceIds.includes("LOWER-CLAUSE"));
  const floor = run({ ...uncertainty, crossingZeroPolicy: { mode: "contract_lower", amount: 0, ...origin("CONTRACT-FLOOR") } });
  assert.equal(floor.lines[0]!.settlementQuantityBasis, "contract_lower");
  assert.equal(floor.lines[0]!.grossBenefit, 0);
  const falseInterval = run({ ...uncertainty, lowerBound: 300, upperBound: 2500 });
  assert.equal(falseInterval.status, "partial");
  assert.ok(falseInterval.issues.some(issue => issue.code === "uncertainty_excludes_estimate"));
});

test("Excel import preserves worksheet provenance and rejects ambiguous or invalid records", () => {
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([["备注"], ["请查看抄表表"]]), "说明");
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(table), "抄表台账");
  const bytes = new Uint8Array(write(workbook, { type: "array", bookType: "xlsx" }));
  assert.throws(() => parseMvMeterFile({ name: "台账.xlsx", bytes }), { code: "ENERGY_MV_METER_SHEET" });
  const file = parseMvMeterFile({ name: "台账.xlsx", bytes, sheet: "抄表台账" });
  assert.deepEqual(file.readings, parseMvMeterFile({ name: "抄表.csv", bytes: csv }).readings);
  assert.equal(file.source.sheet, "抄表台账");
  assert.match(file.source.sha256, /^[0-9a-f]{64}$/);
  const format = (row: string[], columns = headers) => Buffer.from([columns, row].map(cells => cells.join(",")).join("\n"));
  assert.throws(() => parseMvMeterFile({ name: "坏数据.csv", bytes: format(["water", "W", start, end, "kWh", "100", "", "", "W-1"]) }),
    { code: "ENERGY_MV_METER_ROW" });
  assert.throws(() => parseMvMeterFile({ name: "坏数据.csv", bytes: format(["water", "W", start, end, "m³", "", "100", "99", "W-1"]) }),
    { code: "ENERGY_MV_METER_ROW" });
  assert.throws(() => parseMvMeterFile({ name: "坏数据.csv", bytes: format(["water", "W", start, end, "m³", "100", "", "", "W-1", "W-2"],
    [...headers, "来源编号"]) }), { code: "ENERGY_MV_METER_HEADERS" });
});
