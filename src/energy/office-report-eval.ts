import { buildReportChecklist } from "./report-checklist.js";
import { officeTemplate } from "./template.js";
import type { EnergyCalculation, EnergyState } from "./types.js";

const checklist = buildReportChecklist(officeTemplate);

export function completeReport() {
  const keyNumbers = { baselineYearUsed: 2025, baselineElectricity: 12000, baselineElectricityCost: 10000,
    baselineWater: 20, baselineWaterCost: 100, proposalTotalInvestment: 75, electricityMonthTotal: 12000 };
  const calculations = Object.fromEntries(Object.entries(keyNumbers).map(([id, value]) => [id, {
    label: id, unit: checklist.fields.find(field => field.id === id)?.unit ?? "", expression: "", value, missing: [],
  } satisfies EnergyCalculation]));
  const values = { projectName: "核对项目", owner: "能源用能方", projectAddress: "测试地址", buildingArea: "1000", occupants: "100",
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["electricityMonth" + (i + 1), "1000"])) };
  const state: EnergyState = { revision: 0, values, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: "2026-12-14" };
  return { template: officeTemplate, state, calculations, checklist };
}
