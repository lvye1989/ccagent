import { strict as assert } from "node:assert";
import { test } from "node:test";
import { officeSource } from "./office-source.js";
import { paragraphFields } from "./office-mapping.js";
import { calculateOfficeFields, officeTemplate } from "./template.js";
import type { EnergyCalculation, EnergyParagraph } from "./types.js";

function near(actual: EnergyCalculation, expected: number) {
  assert.ok(actual.value !== null && Math.abs(actual.value - expected) < 1e-8, `${actual.label}: ${actual.value} ≠ ${expected}`);
}

test("office template retains all report chapters and data tables with stable Word addresses", () => {
  const before = new Map<string, string>();
  for (const [id, , raw] of officeSource) {
    if (typeof raw === "string") before.set(id, raw);
    else raw.forEach((row, rowIndex) => row.forEach((cell, columnIndex) => cell.forEach((paragraph, index) => before.set(`${id}-r${rowIndex}-c${columnIndex}-p${index}`, paragraph))));
  }
  for (const [id, fields] of Object.entries(paragraphFields)) {
    const raw = before.get(id);
    assert.ok(raw, `Unknown Word paragraph: ${id}`);
    const years = Number(/^(?:t2-r[1-3]-c0-p0|t[67]-r0-c[2-4]-p0)$/u.test(id));
    assert.equal([...raw.matchAll(/【[^】]*】/gu)].length + years, fields.length, id);
  }
  const tableIds = officeTemplate.blocks.filter(block => block.kind === "table").map(block => block.id);
  assert.deepEqual(tableIds, officeSource.filter(([id]) => id.startsWith("t") && id !== "t19").map(([id]) => id));
  const chapters = officeTemplate.blocks.filter((block): block is EnergyParagraph => block.kind === "paragraph" && block.style === "h1");
  assert.deepEqual(chapters.map(heading => heading.id), ["p92", "p162", "p178", "p268", "p298"]);
  const fields = new Set(officeTemplate.fields.map(field => field.id));
  const calculations = calculateOfficeFields({});
  for (const block of officeTemplate.blocks) {
    const paragraphs = block.kind === "table" ? block.rows.flat(2) : [block];
    for (const paragraph of paragraphs) {
      assert.ok(before.has(paragraph.id));
      for (const part of paragraph.parts) if (typeof part !== "string") assert.ok(fields.has(part.field), part.field);
      for (const formula of paragraph.formulas ?? []) assert.ok(calculations[formula], formula);
    }
  }
});

test("historic energy, heat and carbon use matched years and explicit units", () => {
  const result = calculateOfficeFields({
    buildingArea: "１３，０００㎡", occupants: "200", baselineYear: "2024", historyYear1: "2023", historyYear2: "2024", historyYear3: "2025",
    historyElectricity1: "8", historyElectricity2: "10", historyElectricity3: "12", historyElectricityCost1: "5", historyElectricityCost2: "7.5", historyElectricityCost3: "8.5",
    historyWater2: "1.2", heatingArea: "13000", heatingDailyPrice: "0.28", heatingDays: "120", heatPrice: "72.8",
    heatCoalFactor: "34", electricityCarbonFactor: "0.5", heatCarbonFactor: "70", gasM3: "0", gasolineL: "0", heatingSupplementCoal: "0",
  });
  near(result.baselineElectricity, 100000);
  near(result.baselineWater, 12000);
  near(result.baselineElectricityPrice, .75);
  near(result.weightedElectricityPrice, .7);
  near(result.basisHeatCost, 436800);
  near(result.baselineHeat, 6000);
  near(result.baselineCoal, 216.29);
  near(result.perPersonEnergy, 1081.45);
  near(result.noHeatEnergyIntensity, 12290 / 13000);
  near(result.baselineCarbon, 470);
  near(result.carbonIntensity, 470000 / 13000);
});

test("lighting, rain, solar and transformer use confirmed engineering inputs", () => {
  const result = calculateOfficeFields({
    lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1UnitCost: "80", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lightingHours: "2000",
    solarCapacityKw: "88", solarEquivalentHours: "1100", solarSelfUsePct: "80%", solarActualKwh: "96800", solarTheoryKwh: "110000",
    electricityPrice: "0.75", electricityCarbonFactor: "0.5", waterM3: "10000", waterPrice: "4", waterTargetPct: "3", heatGj: "5000", heatingTargetPct: "10", heatPrice: "70",
    transformerOldIdleW: "290", transformerOldLoadW: "1500", transformerNewIdleW: "135", transformerNewLoadW: "1265", transformerLoadPct: "70", transformerHours: "8760", transformerRetrofitCount: "1",
    transformerInBaseline: "是", transformerActiveKw: "80", transformerApparentKva: "100", transformerInputKw: "90", transformerOutputKw: "86.4",
  });
  near(result.lightingEquipmentCost, 800);
  near(result.lightingSavingKwh, 400);
  near(result.lightingSavingCarbon, .2);
  near(result.solarGenerationKwh, 96800);
  near(result.solarSelfUseWan, 7.744);
  near(result.solarEfficiency, 88);
  near(result.rainSavedWater, 300);
  near(result.rainWaterValue, 1200);
  near(result.heatingSavingCost, 35000);
  near(result.transformerSavingKwh, 2366.514);
  near(result.annualElectricitySaving, 80206.514);
  near(result.powerFactor, .8);
  near(result.transformerEfficiency, 96);
});

test("contract and finance calculations share the same investment and cash-flow signs", () => {
  const result = calculateOfficeFields({
    lightingInvestment: "100", solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0", heatingInvestment: "0", transformerInvestment: "0",
    contingencyPct: "0", annualNetSaving: "50", annualCashFlows: "60，60", discountPct: "10", companyInvestment: "30", companySharePct: "30", sharedBenefit: "50000",
    serviceBaseEnergyCost: "100000", serviceAdjustmentPct: "-5",
  });
  near(result.totalInvestment, 100);
  near(result.staticPayback, 1 + (100 - 60) / 60);
  near(result.netPresentValue, 60 / 1.1 + 60 / 1.1 ** 2 - 100);
  near(result.discountedPayback, 1 + (100 - 60 / 1.1) / (60 / 1.1 ** 2));
  near(result.internalRateOfReturn, ((60 + Math.sqrt(27600)) / 200 - 1) * 100);
  near(result.companyShareCalculatedPct, 30);
  near(result.ownerBenefit, 35000);
  near(result.serviceCompanyBenefit, 15000);
  near(result.contractAdjustedFee, 95000);
});

test("missing inputs, unsupported values and zero denominators do not become made-up values", () => {
  const result = calculateOfficeFields({ electricityKwh: "10 万kWh", buildingArea: "0", solarCapacityKw: "100", solarEquivalentHours: "1000", solarSelfUsePct: "101" });
  assert.equal(result.baselineElectricity.value, null);
  assert.ok(result.baselineElectricity.missing.includes("electricityKwh"));
  assert.equal(result.electricityIntensity.value, null);
  assert.equal(result.solarSelfUseKwh.value, null);
  assert.ok(result.solarSelfUseKwh.missing.includes("solarSelfUsePct"));
  assert.equal(result.baselineCarbon.value, null);
  assert.equal(result.internalRateOfReturn.value, null);
});

test("cash flow edge cases keep NPV, no payback and ambiguous IRR distinct", () => {
  const input = {
    lightingInvestment: "100", solarInvestment: "0", waterInvestment: "0", monitorInvestment: "0", heatingInvestment: "0", transformerInvestment: "0", contingencyPct: "0", discountPct: "0",
  };
  const loss = calculateOfficeFields({ ...input, annualCashFlows: "0.001,0" });
  near(loss.netPresentValue, -99.999);
  near(loss.internalRateOfReturn, -99.999);
  assert.equal(loss.discountedPayback.value, null);
  const ambiguous = calculateOfficeFields({ ...input, annualCashFlows: "230,-132" });
  near(ambiguous.netPresentValue, -2);
  assert.equal(ambiguous.internalRateOfReturn.value, null);
  const invalid = calculateOfficeFields({ ...input, solarInvestment: "-25", annualCashFlows: "230,-132" });
  assert.ok(invalid.totalInvestment.missing.includes("solarInvestment"));
});
