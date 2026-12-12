import { normalizeEnergyValue } from "./agent.js";
import type { AuditEvidence } from "./office-audit-extraction.js";
import type { StudyRun } from "./office-study.js";
import { officeSurveyFields } from "./office-survey-form.js";
import { officeTemplate } from "./template.js";

const writable = new Set(officeSurveyFields.filter(f => !f.archiveOnly).map(f => f.id));
const fields = new Map(officeTemplate.fields
  .filter(f => f.classification === "input" && !f.automatic && writable.has(f.id))
  .map(f => [f.id, f]));
const amount = (n: number | undefined): n is number => n != null && Number.isFinite(n) && n >= 0;
const count = (n: number) => Number.isSafeInteger(n) && n > 0;
const near = (a: number, b: number) => Math.abs(a - b) < .005;
const cite = (pages: number[]) => "《能源审计报告》第" + [...new Set(pages)].join("、") + "页";

// Keep the calendar slots anchored to the baseline. A partial or duplicated year must
// never shift another year's invoices, payroll or repairs into the wrong column.
function checkedYears(e: AuditEvidence, pages: number[]) {
  return e.annual.filter(row => {
    if (!count(row.year) || row.year < e.year - 2 || row.year > e.year ||
        e.annual.filter(r => r.year === row.year).length !== 1) return false;
    return (["electricity", "water"] as const).every(resource => {
      const bills = e.bills.filter(b => b.year === row.year && b.resource === resource);
      const usage = resource === "electricity" ? row.electricityKwh : row.waterM3;
      const cost = resource === "electricity" ? row.electricityCost : row.waterCost;
      return bills.length === 12 && new Set(bills.map(b => b.month)).size === 12 &&
        bills.every(b => count(b.month) && b.month <= 12 && pages.includes(b.page) && amount(b.quantity) && amount(b.amount)) &&
        near(bills.reduce((s,b) => s + b.quantity, 0), usage) && near(bills.reduce((s,b) => s + b.amount, 0), cost);
    });
  });
}

/** Only observations from this PDF. Scenario assumptions, prices for new equipment,
 * inferred savings and calculated template outputs are deliberately outside this bridge. */
export function auditReportFields(run: StudyRun): Record<string, string> {
  const { input, audit } = run;
  if (!audit || input.reference || !/\.pdf$/iu.test(audit.fileName) || !count(audit.pages)) return {};
  const e = audit.evidence;
  if (e.projectName !== input.projectName || e.year !== input.year ||
      e.electricityKwh !== input.electricityKwh || e.waterM3 !== input.waterM3) return {};
  const pages = (id: string) => {
    const matches = e.sources.filter(s => s.id === id);
    if (matches.length !== 1 || !input.sources.some(s => s.kind === "audit" && s.id === id)) return [];
    const source = matches[0].pages;
    return source.every(p => count(p) && p <= audit.pages) ? source : [];
  };
  if (!pages("baseline").includes(1)) return {};
  const years = checkedYears(e, pages("bills"));
  const base = years.find(row => row.year === e.year);
  if (!base || base.electricityKwh !== e.electricityKwh || base.waterM3 !== e.waterM3 ||
      base.electricityCost !== e.electricityCost || base.waterCost !== e.waterCost) return {};

  const result: Record<string, string> = {};
  const facts = audit.siteFacts;
  const fromPage = (key: string) => {
    const p = facts?.pages[key];
    return p && count(p) && p <= audit.pages ? p : undefined;
  };
  function put(id: string, value?: number | string) {
    const field = fields.get(id);
    if (!field || value == null || (typeof value === "number" ? !amount(value) : /[<>\u0000-\u001f]/u.test(value))) return;
    const normalized = normalizeEnergyValue(String(value), field);
    if (normalized) result[id] = normalized;
  }
  put("projectName", e.projectName);
  if (!result.projectName) return {};
  if (pages("site").length) {
    put("buildingArea", e.areaM2);
    put("buildingCount", e.buildings);
    put("occupants", e.people);
    if (!e.issues.some(s => s.includes("空调面积"))) put("coolingArea", e.acAreaM2);
  }
  put("baselineYear", e.year);
  if (years.every(row => e.year - row.year < years.length)) put("statisticsPeriod", years.length);
  put("electricityKwh", e.electricityKwh);
  put("electricityCost", e.electricityCost);
  put("waterM3", e.waterM3);
  put("waterCost", e.waterCost);
  if (Math.abs(e.electricityCost / e.electricityKwh - e.electricityPrice) <= .00005 + .005 / e.electricityKwh) {
    put("electricityPrice", e.electricityPrice);
  }
  if (Math.abs(e.waterCost / e.waterM3 - e.waterPrice) <= .005 + .005 / e.waterM3) put("waterPrice", e.waterPrice);
  for (const row of years) {
    const i = row.year - e.year + 3;
    put("historyYear" + i, row.year);
    put("historyElectricityKwh" + i, row.electricityKwh);
    put("historyElectricityCost" + i, row.electricityCost);
    put("historyWaterM3" + i, row.waterM3);
    put("historyWaterCost" + i, row.waterCost);
    if (i === 2) put("previousYearWaterM3", row.waterM3);
    const history = e.operatingHistory.filter(h => h.year === row.year);
    if (pages("operations").length && history.length === 1) {
      put("historySalary" + i, history[0].payroll);
      put("historyRepair" + i, history[0].maintenance);
      const partialPage = fromPage("partialRepairYear");
      if (partialPage && row.year === facts?.partialRepairYear && amount(history[0].maintenance)) {
        put("serviceRepairBasis", cite([partialPage]) + "，" + row.year + "年水电维修费仅含已提供单据，全年费用尚未核齐");
      }
    }
    const fuel = facts?.history?.[row.year];
    if (fuel && fromPage("gasolineL") && amount(fuel.gasolineL) &&
        (i !== 3 || e.gasolineL === undefined || near(fuel.gasolineL, e.gasolineL))) {
      put("historyGasoline" + i, fuel.gasolineL);
      const costPage = fromPage("gasolineCost");
      if (costPage) put("historyGasolineCost" + i, fuel.gasolineCost);
      if (i === 3) {
        put("gasolineL", fuel.gasolineL);
        if (costPage && amount(fuel.gasolineCost)) {
          put("gasolineCost", fuel.gasolineCost);
          put("gasolineCostBasis", cite([costPage]) + "基准年汽油购入费用");
        }
      }
    }
  }
  for (const bill of e.bills) {
    if (bill.year === e.year && (bill.resource === "electricity" || bill.resource === "water")) {
      put(bill.resource + "Month" + bill.month, bill.quantity);
    }
  }
  const split = [e.acKwh, e.lightingKwh, e.officeKwh, e.waterSystemKwh, e.otherKwh, e.lossKwh];
  if (pages("balance").length && split.every(amount) && near(split.reduce((s,v) => s + v, 0), e.electricityKwh)) {
    const ids = ["hvacKwh", "lightingKwh", "officeKwh", "pumpKwh", "miscElectricityKwh", "distributionKwh"];
    ids.forEach((id,i) => {
      put(id, split[i]);
      put("electricitySplitSource" + (i + 1), cite(pages("balance")) + "表5-11");
    });
    put("mainEnergySystems", ["空调通风", "照明", "办公设备", "水系统"].filter((_,i) => split[i]! > 0).join("、"));
  }
  if (pages("carbon").length) {
    if (facts?.history?.[e.year]?.gasolineL == null || !fromPage("gasolineL")) {
      put("gasolineL", e.gasolineL);
      put("historyGasoline3", e.gasolineL);
    }
    if (e.gridKgPerKwh && e.gridKgPerKwh > 0) {
      put("electricityCarbonFactor", e.gridKgPerKwh);
      put("carbonFactorSource", cite(pages("carbon")) + "表5-14外购电力");
    }
  }
  if (pages("heat").length) {
    if (e.heatPricePerM2Day && e.heatPricePerM2Day > 0) {
      put("heatBillingMode", "面积计费");
      put("heatingDailyPrice", e.heatPricePerM2Day);
    }
    if (e.heatUnpaid) put("heatCostBasis", cite(pages("heat")) + "所列热费尚未结算，未作为实付费用");
  }

  const ledger: string[] = [];
  if (e.acUnits.length && e.acUnits.every(a => pages("ac").includes(a.page) && count(a.count)) &&
      e.acUnits.reduce((s,a) => s + a.count, 0) === e.acCount) {
    const total = (name: string) => e.acUnits.reduce((s,a) => s + (name === a.name ? a.count : 0), 0);
    put("acCount", e.acCount);
    put("coolingType", "分体式空调");
    if (total("1.5匹挂机")) {
      put("acSmallCount", total("1.5匹挂机"));
      put("acGroup1Horsepower", 1.5);
    }
    if (total("2匹柜机")) {
      put("acLargeCount", total("2匹柜机"));
      put("acGroup2Horsepower", 2);
    }
    if (!e.issues.some(s => /空调运行.*天/u.test(s))) put("coolingDays", e.acDays);
    put("coolingHoursPerDay", e.acHoursPerDay);
    ledger.push("表6-1 空调机组" + e.acCount + "台");
  }
  if (e.lamps.length && !e.issues.some(s => s.includes("灯具数量与功率乘积不符")) &&
      e.lamps.every(l => pages("lighting").includes(l.page) && count(l.count) && amount(l.watts) && l.watts > 0)) {
    put("lightingCount", e.lamps.reduce((s,l) => s + l.count, 0));
    put("lightingGroupCount", e.lamps.length);
    put("lightingOldRatedKw", e.lamps.reduce((s,l) => s + l.count * l.watts, 0) / 1000);
    put("lightingSurvey", cite(e.lamps.map(l => l.page)) + "表6-2 " +
      e.lamps.map(l => l.name + " " + l.watts + " W × " + l.count).join("，"));
    ledger.push("表6-2 现状灯具");
  }
  if (e.officeDevices.length && e.officeDevices.every(d => pages("office").includes(d.page) && count(d.count))) {
    ledger.push("表6-3 " + e.officeDevices.map(d => d.name + d.count + "台").join("、"));
  }
  if (ledger.length) put("equipmentLedger", "《能源审计报告》" + ledger.join("，"));
  if (pages("transformer").length && e.transformer) {
    put("transformerOldModel", e.transformer.oldModel);
    put("transformerOldIdleW", e.transformer.beforeIdleW);
    put("transformerOldLoadW", e.transformer.beforeLoadW);
    put("transformerLossSource", cite(pages("transformer")) + "表7-5原设备参数");
  }
  if (pages("water").length && e.missingWaterMeters && count(e.missingWaterMeters)) {
    put("waterIssue", cite(pages("water")) + "表4-1主要用水设备缺少" + e.missingWaterMeters + "块水表");
  }
  if (facts) {
    const address = facts.projectAddress ?? facts.summaryAddress;
    if ((!facts.projectAddress || !facts.summaryAddress || facts.projectAddress === facts.summaryAddress) &&
        fromPage(facts.projectAddress ? "projectAddress" : "summaryAddress")) put("projectAddress", address);
    for (const key of ["buildingComposition", "structure", "roofType", "mainEnergySystems", "heatSource", "coolingType",
      "exchangerCount", "exchangerType", "powerLine", "transformerCount", "transformerModel", "transformerTotalCapacity"] as const) {
      if (fromPage(key)) put(key, facts[key]);
    }
    if (fromPage("powerSupplier")) put("powerCompany", facts.powerSupplier);
    if (fromPage("waterSupplier")) put("waterCompany", facts.waterSupplier);
    if (fromPage("coalKgPerKwh")) put("electricityCoalFactor", facts.coalKgPerKwh);
    if (fromPage("fuelTypes")) {
      const fuels = facts.fuelTypes?.split(/[、,，和及]/u).filter(f => f && !/^(?:电力|热力|自来水|水)$/u.test(f));
      put("fuelTypes", fuels?.join("、"));
    }
    if (fromPage("meters") && facts.meters?.length === 6) {
      facts.meters.forEach(({ target, installed }, i) => {
        if (!Number.isSafeInteger(installed) || !Number.isSafeInteger(target) || installed < 0 || installed > target) return;
        if (i === 5 && e.missingWaterMeters != null && target - installed !== e.missingWaterMeters) return;
        put("meter" + (i + 1) + "Target", target);
        put("meter" + (i + 1) + "Installed", installed);
      });
    }
  }
  return result;
}
