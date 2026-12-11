import { officeFields, officeField } from "./office-fields.js";
import { isOfficeCalculatedField } from "./office-formulas.js";
import { paragraphFields, paragraphFormulas } from "./office-mapping.js";
import { officeBaselineNoteFields, officeCooperationFeeRows, officeCooperationInputFallbacks, officeCooperationInputs, officeHeatingForecastInputs, officePvYieldInputs,
  officeTransformerRouteInputs } from "./office-proposal-revision.js";
import { officeSource, officeTableSpans } from "./office-source.js";
import type { EnergyField, EnergyParagraph, EnergyTemplate } from "./types.js";

export { calculateOfficeFields } from "./office-formulas.js";

function styleOf(id: string, style: string, text: string): EnergyParagraph["style"] {
  if (["p3", "p4", "p5", "p12", "p13"].includes(id)) return "title";
  if (style === "1" || style === "2" || style === "3") return `h${style}`;
  if (/^[表图][\dA-Z]+[-－][\d.]+/u.test(text)) return "caption";
  return /^(?:注[：:]|〔)/u.test(text) ? "note" : "p";
}

function endingUnit(text: string) {
  return /^(万kWh|万元|万m³|tCO₂|kgce\/人|kgce\/㎡|元\/kWh|kWp|kWh|kVA|kW|GJ|tce|㎡|m³|Wp|元|栋|台|盏|块|人|年|月|天|项|h|m|W|L|%)/u.exec(text.trimStart())?.[1];
}

function fallbackCaption(token: string, text: string, index: number, context: string, count: number) {
  const meaningful = token.trim() && !/^(\d+(\.\d+)?|N|X|Y|20XX)$/u.test(token.trim());
  if (meaningful) return token.trim().slice(0, 48);
  const clause = text.slice(0, index).split(/[，；。】【、】【：]/u).at(-1)?.replace(/【[^】]*】/gu, "").trim().slice(-24);
  return clause || (count === 1 ? context : `${context} ${count}`);
}

function makeParagraph(id: string, style: string, text: string, context: string): EnergyParagraph {
  const paragraph: EnergyParagraph = { kind: "paragraph", id, style: styleOf(id, style, text), parts: [] };
  if (/^t12-r(?:[1-5]-c[145]|6-c[15])-p0$/u.test(id) || /^t14-r[26]-c2-p0$|^t15-r[26]-c6-p0$/u.test(id)) paragraph.fixedText = true;
  let cursor = 0, count = 0;
  for (const match of text.matchAll(/【([^】]*)】/gu)) {
    const token = match[1].replace(/^（自动计算）/u, ""), position = match.index;
    if (position > cursor) paragraph.parts.push(text.slice(cursor, position));
    const suffix = text.slice(position + match[0].length);
    const fieldIndex = count++;
    let field = paragraphFields[id]?.[fieldIndex];
    if (!field) {
      field = officeField(`${id}-f${count}`, fallbackCaption(token, text, position, context, count), endingUnit(suffix));
    }
    const item = officeFields.get(field);
    if (!item) throw new Error(`未定义办公楼方案字段 ${field} (${id})`);
    if (!item.placeholder && token) item.placeholder = token;
    const inlinePattern = /^(.+?)__(%)$/u.exec(token);
    if (inlinePattern) paragraph.parts.push(inlinePattern[1]);
    paragraph.parts.push({ field });
    if (inlinePattern) paragraph.parts.push(inlinePattern[2]);
    cursor = position + match[0].length;
  }
  if (cursor < text.length) paragraph.parts.push(text.slice(cursor));
  const inputFallbacks = officeCooperationInputFallbacks[id];
  if (inputFallbacks) paragraph.inputFallbacks = inputFallbacks;
  if (id === "p157") paragraph.optionalLinkedFields = officeBaselineNoteFields;
  if (id === "p206") paragraph.optionalLinkedFields = ["historyYear1", "historyYear3", "historyElectricityKwhAverage"];
  if (paragraphFormulas[id]) paragraph.formulas = paragraphFormulas[id];
  return paragraph;
}

export const officeDraftNoteIds = new Set<string>();
let inInstructions = false;
for (const [id, style, source] of officeSource) {
  if (style === "1" && typeof source === "string") inInstructions = /^附录\s*A(?:\s|$)/u.test(source);
  if (inInstructions || typeof source === "string" && source.startsWith("〔编写要点〕")) officeDraftNoteIds.add(id);
}

const zeroDisplayUnits = new Set([
  "栋", "人", "匹", "台", "块", "套", "套/栋", "盏", "盏/支", "类", "个", "处", "串",
  "㎡", "m", "m³", "万m³", "GJ", "L", "W", "Wp", "kW", "kWp", "kVA", "kWh", "万kWh", "tce",
  "元", "元/年", "h", "天", "周",
]);
const zeroDisplayDurations = new Set(["statisticsPeriod", "contractYears", "transferLeadMonths", "warrantyMonths"]);
const pendingInputs = new Set(["heatingSupplementCoal", "heatingElectricityKwh", "heatingGasM3", "benchmarkAnnualUseHours",
  "solarBudgetTotal", "solarOtherMeasuresBaseCost", "transformerInputKw", "transformerOutputKw", "transformerActiveKw", "transformerApparentKva",
  "rainTotalUnits", "rainTankVolume", "waterInvestment", "transformerInvestment"]);
const investmentPendingResults = new Set([
  "solarAnnualElectricityUsedKwh", "solarCapacityKw", "solarPanelCount", "solarComprehensiveUnitCost", "solarMountTypeUsed",
  "solarInvestmentEstimate", "solarInvestmentEstimateWan", "solarInvestmentUsed", "solarInvestmentUsedWan",
  "solarRoofInvestment", "solarGroundInvestment", "solarWallInvestment", "solarRoofUnitCostUsed", "solarGroundUnitCostUsed", "solarWallUnitCostUsed",
  "rainInvestmentEstimateWan", "waterInvestmentUsed",
  "monitorInvestmentUsed", "heatingInvestmentUsed", "heatingInvestmentUsedWan", "transformerInvestmentUsed",
  "solarPayback", "waterPayback", "rainDesignPayback", "heatingPayback", "transformerPayback", "staticPayback", "discountedPayback",
  "proposalInvestmentSubtotal", "proposalContingencyCost", "proposalTotalInvestment",
  "investmentSubtotal", "contingencyCost", "totalInvestment",
]);

function createOfficeTemplate(): EnergyTemplate {
  const blocks: EnergyTemplate["blocks"] = [];
  let context = "方案信息";
  for (const [id, style, source] of officeSource) {
    // The project document excludes the template-only instructions.
    if (officeDraftNoteIds.has(id)) continue;
    if (typeof source === "string") {
      if (id === "p16" || style.startsWith("TOC")) continue;
      if (style === "1" || style === "2" || style === "3") context = source.replace(/^(?:[\d.]+\s+|附录[A-Z]\s+)/u, "");
      blocks.push(makeParagraph(id, style, source, context));
    } else {
      const cellSpans = officeTableSpans[id];
      const rows = source.flatMap((row, rowIndex) => {
        if (id === "t11" && !officeCooperationFeeRows.has(rowIndex)) return [];
        return [row.map((cell, columnIndex) => {
          const heading = source[0]?.[columnIndex]?.join(" ").trim();
          const rowName = row[0]?.join(" ").replace(/【([^】]*)】/gu, "$1").trim();
          const cellContext = rowName && heading ? `${rowName} ${heading}` : rowName || heading || context;
          return cell.map((text, index) => makeParagraph(`${id}-r${rowIndex}-c${columnIndex}-p${index}`, "", text, cellContext));
        })];
      });
      blocks.push({ kind: "table", id, ...(cellSpans ? { cellSpans } : {}), rows });
    }
  }
  const fields = [...officeFields.values()].map((field): EnergyField => {
    if (isOfficeCalculatedField(field.id)) return { ...field, classification: "calculated", automatic: true,
      ...((investmentPendingResults.has(field.id) || field.id.endsWith("InvestmentPct")) && { pendingDisplay: "【待核】" }) };
    if (officeCooperationInputs.has(field.id) || officePvYieldInputs.has(field.id) || officeHeatingForecastInputs.has(field.id)
      || officeTransformerRouteInputs.has(field.id)) {
      return { ...field, classification: "input", missingInputDisplay: "待输入" };
    }
    const showZero = !pendingInputs.has(field.id) && (zeroDisplayUnits.has(field.unit ?? "") || zeroDisplayDurations.has(field.id));
    const lightingAmount = /^lamp[1-5](Count|UnitCost)$/u.exec(field.id)?.[1];
    return { ...field, classification: "input", ...(showZero && { emptyDisplay: "0" }),
      ...(field.id === "rainTotalUnits" && { inputMode: "numeric" }),
      ...(lightingAmount && { inputMode: lightingAmount === "Count" ? "numeric" : "decimal" }) };
  });
  return { title: "合同能源管理项目技术服务方案", fields, blocks };
}

export const officeTemplate = createOfficeTemplate();
