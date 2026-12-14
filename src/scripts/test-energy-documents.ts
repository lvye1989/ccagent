import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { utils, write } from "xlsx";
import { exportEnergyProposal, extractEnergySource, rasterizeEnergyPdf, wordReferenceTableId } from "../energy/documents.js";
import { calculateEnergyFinance } from "../energy/finance.js";
import { exportEnergyFinance } from "../energy/finance-export.js";
import { paragraphFields } from "../energy/office-mapping.js";
import { officeCooperationFeeRows, officeCooperationInputFallbacks, officePhotovoltaicInvestmentParagraph, retiredOfficeProposalParagraphs,
  reviseOfficeProposalText } from "../energy/office-proposal-revision.js";
import { validateEnergyOutline } from "../energy/outline.js";
import { WORD_NS, parseEnergyXml, wordChildren, wordParagraphText } from "../energy/sourceDocuments.js";
import { calculateOfficeFields, officeDraftNoteIds, officeTemplate } from "../energy/template.js";
import type { EnergyState, EnergyTemplate } from "../energy/types.js";

const template: EnergyTemplate = {
  ...officeTemplate,
  title: "办公楼合同能源管理方案",
  blocks: officeTemplate.blocks.map((block) => block.kind === "paragraph" && block.id === "p103" ? { ...block, formulas: ["measured", "provisional"] } : block),
};
const state: EnergyState = {
  revision: 1,
  values: { projectName: "【市政办公楼演示项目】", historyYear1: "2023", electricitySeasonalCause: "【电表运行记录。】", waterTargetPct: "3" },
  edits: {
    p103: "实测数据用于核对基准年用电。\n复核【原始账单】。",
    p116: "年度用电复核",
    p117: ["核定年度用电量：", { field: "baselineElectricity" }, " kWh。\n依据：",
      { field: "electricitySeasonalCause" }, "。"],
    p155: ["预计减少外购电量约", { field: "annualElectricitySavingWan" }, " 万千瓦时，节水率目标为", { field: "waterTargetPct" }, "%。"],
    "t0-r1-c1-p0": ["首轮核定：", { field: "projectName" }],
    "t8-r1-c4-p0": ["下降", { field: "annualElectricitySavingsPct" }, "%"],
  },
  outline: validateEnergyOutline({
    added: [
      { id: "heading-00000000-0000-4000-a000-000000000001", after: "p92", level: 1, title: "补充审查" },
      { id: "heading-00000000-0000-4000-a000-000000000002", after: "p93", level: 2, title: "5.7 用能复核" },
      { id: "heading-00000000-0000-4000-a000-000000000003", after: "heading-00000000-0000-4000-a000-000000000002", level: 3, title: "现场核验" },
    ],
    removed: ["p98"],
  }, template),
  exhibits: [
    { id: "chart", after: "p103", kind: "chart", title: "节电对比图", columns: ["系统", "节电量"], rows: [["照明", "1200"], ["变压器", "800"]] },
    { id: "photo", after: "p103", kind: "image", title: "现场图片", mimeType: "image/jpeg", assetId: "known-image" },
    { id: "table", after: "t0-r0-c1-p0", kind: "table", title: "核对表", columns: ["项目", "核对值"], rows: [["面积", "10000"]] },
    { id: "earlier-photo", after: "p96", kind: "image", title: "勘查记录", mimeType: "image/jpeg", assetId: "known-image" },
  ], sources: [], conflicts: [], messages: [], savedAt: null,
};
const input = {
  templatePath: path.resolve("web/energy/office-template.docx"), template, state,
  calculations: {
    measured: { label: "合计节电量", unit: "kWh", expression: "照明节电量＋变压器节电量", value: 2000, missing: [] },
    provisional: { label: "初算节电量", unit: "kWh", expression: "照明节电量＋光伏自用电量", value: null, displayValue: "【待核】初算 1,500", missing: ["transformerInBaseline"] },
    baselineElectricity: { label: "年度用电量", unit: "kWh", expression: "经核定年度用电量", value: 160000, missing: [] },
    waterSavingsPct: { label: "节水率", unit: "%", expression: "节水量÷用水量", value: null, displayValue: "—", missing: [] },
  },
  loadImage: async (id: string) => {
    assert.equal(id, "known-image");
    return readFile("web/cloudtv-logo.jpg");
  },
};
const exportDocx = await exportEnergyProposal(input, "docx");
const files = unzipSync(exportDocx.bytes);
const text = strFromU8(files["word/document.xml"]!);
assert.match(text, /市政办公楼演示项目/);
assert.match(strFromU8(files["word/header1.xml"]!), /市政办公楼演示项目/);
assert.doesNotMatch(strFromU8(files["word/header1.xml"]!), /[【】]/u);
assert.doesNotMatch(text.replaceAll("【待核】", ""), /[【】]/u);
assert.match(text, /实测数据用于核对基准年用电。/);
assert.match(text, /<w:br\/><w:t[^>]*>复核原始账单。/);
assert.match(text, /合计节电量.*2,000 kWh/);
assert.match(text, /初算节电量.*【待核】初算 1,500 kWh/);
assert.match(text, /图1-勘查记录[\s\S]*图2-现场图片/);
assert.doesNotMatch(text, /附录A  模板使用说明|〔编写要点〕|公式引用/);
assert.doesNotMatch(text, /建筑与设备现状/);
assert.match(text, /建筑结构以/);
const word = parseEnergyXml(text);
const body = word.getElementsByTagNameNS(WORD_NS, "body")[0]!;
const headings = (pattern: RegExp) => wordChildren(body, "p").flatMap(paragraph => {
  const style = paragraph.getElementsByTagNameNS(WORD_NS, "pStyle")[0]?.getAttributeNS(WORD_NS, "val");
  if (!style || !pattern.test(style)) return [];
  return [{ paragraph, style, text: Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), node => node.textContent).join("") }];
});
const bodyHeadings = headings(/^[1-3]$/);
const contents = headings(/^TOC[1-3]$/);
const expectedHeadings = [["1", "1 总论"], ["1", "2 补充审查"], ["2", "2.1 项目概况"], ["2", "2.2 用能复核"], ["3", "2.2.1 现场核验"], ["3", "2.2.2 项目基本情况"], ["3", "2.2.3 能源资源供应与计量水平"]];
assert.deepEqual(bodyHeadings.slice(0, expectedHeadings.length).map(({ style, text }) => [style, text]), expectedHeadings);
assert.deepEqual(contents.map(({ style, text }) => [style.slice(-1), text]), bodyHeadings.map(({ style, text }) => [style, text]));
assert.ok(contents.some(({ text }) => /年度用电复核$/.test(text)));
const paragraphs = Array.from(word.getElementsByTagNameNS(WORD_NS, "p"), element => ({
  element, text: Array.from(element.getElementsByTagNameNS(WORD_NS, "t"), node => node.textContent).join(""),
}));
const structuredBody = paragraphs.find(({ text }) => text.startsWith("核定年度用电量："));
assert.equal(structuredBody?.text, "核定年度用电量：160000 kWh。依据：电表运行记录。");
assert.equal(structuredBody?.element.getElementsByTagNameNS(WORD_NS, "br").length, 1);
const structuredRuns = wordChildren(structuredBody!.element, "r");
const insertedRun = structuredRuns.find(run => run.textContent === "160000")!;
assert.ok(insertedRun);
assert.equal(insertedRun.getElementsByTagNameNS(WORD_NS, "b").length, 0);
assert.doesNotMatch(text, /1F3864/u);
const coverRun = paragraphs.find(({ text }) => text === "市政办公楼演示项目")?.element;
assert.equal(coverRun?.getElementsByTagNameNS(WORD_NS, "sz")[0]?.getAttributeNS(WORD_NS, "val"), "44");
assert.equal(coverRun?.getElementsByTagNameNS(WORD_NS, "b").length, 1);
const tableParagraphs = Array.from(word.getElementsByTagNameNS(WORD_NS, "tc")).flatMap(cell => wordChildren(cell, "p"));
assert.ok(paragraphs.some(({ element, text }) => tableParagraphs.includes(element) && text === "首轮核定：市政办公楼演示项目"));
assert.ok(paragraphs.some(({ text }) => text === "预计减少外购电量待核，节水率目标为3%。"));
assert.deepEqual(paragraphs.map(({ text }) => text).filter(text => /待核%|—%|下降待核|【（自动计算）/.test(text)), []);
for (const [index, { paragraph }] of contents.entries()) {
  const target = paragraph.getElementsByTagNameNS(WORD_NS, "hyperlink")[0]?.getAttributeNS(WORD_NS, "anchor");
  const bookmarks = bodyHeadings[index]?.paragraph.getElementsByTagNameNS(WORD_NS, "bookmarkStart");
  assert(target && Array.from(bookmarks ?? []).some(bookmark => bookmark.getAttributeNS(WORD_NS, "name") === target));
}
assert.match(text, /2023/);
assert.match(text, /核对表/);
assert.match(strFromU8(files["word/charts/energy-chart-1.xml"]!), /<c:v>1200<\/c:v>/);
assert(files["word/embeddings/energy-chart-1.xlsx"]?.length);
assert(files["word/media/energy-image-2.jpg"]?.length);
assert.match(strFromU8(files["word/settings.xml"]!), /<w:updateFields w:val="true"/);
assert.match(strFromU8(files["word/settings.xml"]!), /<w:doNotExpandShiftReturn w:val="true"/);
assert.match(await extractEnergySource({ name: "调研.docx", mimeType: exportDocx.mimeType, bytes: exportDocx.bytes }), /市政办公楼演示项目[\s\S]*复核原始账单/);
const workbook = utils.book_new();
utils.book_append_sheet(workbook, utils.aoa_to_sheet([["灯具", "用量"], ["LED 灯管", 120]]), "照明台账");
const xlsx = new Uint8Array(write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
assert.equal(await extractEnergySource({ name: "调研.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: xlsx }), "工作表：照明台账\n灯具\t用量\nLED 灯管\t120");
console.log("办公楼方案 DOCX 保留模板，验证字段、公式、分页字段、嵌入式图表、图片、表格、换行与 Word/XLSX 文本提取。");

const output = process.argv[2];
if (output) {
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, "proposal.docx"), exportDocx.bytes);
  const doc = await exportEnergyProposal(input, "doc");
  const pdf = await exportEnergyProposal(input, "pdf");
  await writeFile(path.join(output, "proposal.doc"), doc.bytes);
  await writeFile(path.join(output, "proposal.pdf"), pdf.bytes);
  assert.equal(Buffer.from(doc.bytes.subarray(0, 8)).toString("hex"), "d0cf11e0a1b11ae1");
  assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString("ascii"), "%PDF-");
  const docText = await extractEnergySource({ name: "调研.doc", mimeType: doc.mimeType, bytes: doc.bytes });
  const pdfText = await extractEnergySource({ name: "调研.pdf", mimeType: pdf.mimeType, bytes: pdf.bytes });
  assert.match(docText, /市政办公楼演示项目/);
  assert.match(pdfText, /市政办公楼演示项目/);
  for (const exportedText of [docText, pdfText]) {
    // Real PDF extraction can split the visible pending-review mark at a line wrap.
    assert.doesNotMatch(exportedText.replace(/【\s*待\s*核\s*】/gu, ""), /[【】]/u);
    assert.match(exportedText, /2\.2\.1\s+现场核验/);
    assert.doesNotMatch(exportedText, /建筑与设备现状/);
    assert.match(exportedText, /图\s*1\s*-\s*勘查记录[\s\S]*图\s*2\s*-\s*现场图片/);
  }
  assert.ok((await rasterizeEnergyPdf(pdf.bytes)).length);
  console.log("通过真实 DOC/PDF 生成、DOC/PDF 读取及 PDF 扫描页栅格化。");
}

// Exercise the normal project export without exhibits or paragraph overrides.
const revisedTemplateBytes = new Uint8Array(await readFile(input.templatePath));
const docXml = (bytes: Uint8Array) => parseEnergyXml(strFromU8(unzipSync(bytes)["word/document.xml"]!));
const wordText = (element: Element) =>
  Array.from(element.getElementsByTagNameNS(WORD_NS, "t"), node => node.textContent ?? "").join("");
function benchmarkNarrative(document: Document) {
  const body = document.getElementsByTagNameNS(WORD_NS, "body")[0]!;
  const paragraph = wordChildren(body, "p").find(node => /^以.*年为现状基准/u.test(wordText(node)));
  assert.ok(paragraph);
  assert.equal(paragraph.getElementsByTagNameNS(WORD_NS, "br").length, 4);
  return wordText(paragraph);
}
function proposalContents(document: Document, reference = false) {
  const body = document.getElementsByTagNameNS(WORD_NS, "body")[0]!;
  let paragraphIndex = 0, tableIndex = 0;
  return wordChildren(body).flatMap(node => {
    if (node.localName === "p") {
      const id = `p${paragraphIndex++}`;
      const style = node.getElementsByTagNameNS(WORD_NS, "pStyle")[0]?.getAttributeNS(WORD_NS, "val") ?? "";
      if (style.startsWith("TOC") || reference && (officeDraftNoteIds.has(id) || retiredOfficeProposalParagraphs.has(id))) return [];
      const original = wordText(node);
      let text = reference ? reviseOfficeProposalText(id, original).replace(/\n/gu, "") : original;
      const inputFallbacks = officeCooperationInputFallbacks[id];
      if (reference && inputFallbacks) {
        let slot = 0;
        text = text.replace(/【[^【】]*】/gu, token => inputFallbacks[paragraphFields[id]?.[slot++] ?? ""] ?? token);
      }
      if (!text) return [];
      const paragraphs = [`p:${style}:${text}`];
      if (reference && id === "p206") {
        const photovoltaic = reviseOfficeProposalText(officePhotovoltaicInvestmentParagraph, "").replace(/\n/gu, "");
        paragraphs.push(`p::${photovoltaic}`);
      }
      return paragraphs;
    }
    if (node.localName !== "tbl") return [];
    const id = wordReferenceTableId(node) ?? `t${tableIndex++}`;
    if (reference && (officeDraftNoteIds.has(id) || retiredOfficeProposalParagraphs.has(id))) return [];
    const rows = wordChildren(node, "tr").flatMap((row, rowIndex) => {
      if (reference && id === "t11" && !officeCooperationFeeRows.has(rowIndex)) return [];
      return [wordChildren(row, "tc").map((cell, column) => wordChildren(cell, "p").map((paragraph, index) => {
        const original = wordText(paragraph);
        return reference ? reviseOfficeProposalText(`${id}-r${rowIndex}-c${column}-p${index}`, original) : original;
      }))];
    });
    return [`tbl:${JSON.stringify(rows)}`];
  });
}

function cooperationChapter(contents: string[]) {
  const start = contents.indexOf("p:1:2 合作模式");
  const end = contents.indexOf("p:1:3 节能技术方案");
  assert(start >= 0 && end > start);
  return { blocks: contents.slice(start + 1, end), outside: [...contents.slice(0, start), ...contents.slice(end)] };
}

const blankState: EnergyState = {
  revision: 0, values: {}, edits: {}, exhibits: [], sources: [], conflicts: [], messages: [], savedAt: null,
};
const blankWord = await exportEnergyProposal({ ...input, template: officeTemplate, state: blankState, calculations: calculateOfficeFields({}) }, "docx");
const referenceDocument = docXml(revisedTemplateBytes);
const blankContents = proposalContents(docXml(blankWord.bytes));
const referenceContents = proposalContents(referenceDocument, true);
assert.equal(blankContents.length, referenceContents.length);
referenceContents.forEach((block, index) => assert.equal(blankContents[index], block, `Word block ${index + 1}`));
assert.ok(blankContents.some(line => /其中6—8月用电【（自动计算）】kWh，占全年【（自动计算）】%/.test(line)));
assert.ok(blankContents.some(line => line.includes("将供热和燃气分别按【热力折标准煤系数】 kgce/GJ、【燃气折标准煤系数】 kgce/m³折算。")));
assert.ok(blankContents.some(line => /配备率.+缺口.+【】.+【】.+【（自动计算）】.+【（自动计算）】/.test(line)));
assert.ok(blankContents.some(line => /对标结论分别为碳排放强度【（自动计算）】、能耗强度【（自动计算）】、人均用水量【（自动计算）】.*相应结论待核/.test(line)));
assert.ok(!cooperationChapter(blankContents).outside.some(line => line.includes("万元") &&
  !/光伏测算采用年均用电量|供热气候补偿改造投资按|高牌号取向硅钢/u.test(line)));

const values = {
  projectName: "公共机构节能示范项目", baselineYear: "2024", waterM3: "10000", occupants: "100",
  historyYear1: "2023", historyYear2: "2024", historyYear3: "2025", buildingArea: "13000",
  historyElectricityKwh1: "80000", historyElectricityKwh2: "100000", historyElectricityKwh3: "120000",
  historyElectricityCost1: "54000", historyElectricityCost2: "68000", historyElectricityCost3: "83000",
  historySalary1: "50000", historySalary2: "60000", historySalary3: "70000",
  historyRepair1: "12000", historyRepair2: "18000", historyRepair3: "22000",
  electricityMonth6: "10000", electricityMonth7: "20000", electricityMonth8: "15000", electricityMonth9: "17000",
  meter6Target: "10", meter6Installed: "6", lightingKwh: "30000",
  greenWaterM3: "2000", highWaterMonths: "4—9", highWaterM3: "1840", solarRoofArea: "700",
  transformerCount: "4", transformerModel: "SCB13", transformerTotalCapacity: "1045", transformerCapacity: "100", transformerActualKva: "50",
  applicableBenchmark: "DB41/T 1960.1—2020", climate: "寒冷", heatClass: "A", facilitySize: "中型党政机关", benchmarkAnnualUseHours: "2500",
  heatGj: "0", gasM3: "0", gasolineL: "0", heatingElectricityKwh: "3000", heatingGasM3: "0", heatCoalFactor: "34.12", gasCoalFactor: "1.2143",
  retrofitOccupants: "125", waterTargetPct: "10", rainEffectiveReuseM3: "600", rainReplaceableDemandM3: "800",
  policy2025CarbonIntensity: "40", policy2025EnergyIntensity: "20", policy2025WaterPerPerson: "100",
  lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1Hours: "2500", lamp1UnitCost: "200",
  lamp2Count: "5", lamp2BeforeW: "60", lamp2AfterW: "30", lamp2Hours: "1000", lamp2UnitCost: "300",
  lamp3Count: "0", lamp4Count: "0", lamp5Count: "0", lightingInstallationUnitCost: "100",
  solarDaytimeLoadPct: "70", solarTargetDaytimeCoveragePct: "78", solarEquivalentHours: "1200", solarSelfUsePct: "75",
  solarPanelSurfaceArea: "413", roofType: "预制空心板",
  solarPanelWp: "500", solarInverterCount: "2", solarInverterKw: "40",
  solarHorizontalIrradiation: "1600", solarStorageMode: "无储能",
  solarBudgetTotal: "143850",
  waterInvestment: "21000", rainTotalUnits: "10", rainTankVolume: "1",
  monitorInvestment: "7000", heatingInvestment: "3000",
  transformerInvestment: "0", contingencyPct: "5",
};
const filledCalculations = calculateOfficeFields(values);
assert.equal(filledCalculations.transformerLoadCalculatedPct?.value, 50);
const filledWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values }, calculations: filledCalculations,
}, "docx");
const filledDocument = docXml(filledWord.bytes);
const filledParagraphs = proposalContents(filledDocument);
const annualCosts = filledParagraphs.find(line => line.includes("预计年节约电费") && line.includes("雨水回收预计年节水量")) ?? "";
assert.match(annualCosts, /预计年节约电费.*年节约热费.*基准年用水量10000m³\/年×设计节水率10%＝1000m³\/年/u);
assert.doesNotMatch(annualCosts, /改造新增运维费用|核定年净节约费用/u);
const photovoltaicYield = filledParagraphs.find(line => line.includes("光伏测算采用年均用电量"));
assert.match(photovoltaicYield ?? "", /年均用电量100000\s*kWh.*占比按70%，目标白天用电覆盖率按78%.*1200\s*h与光伏自用率75\s*%.*估算装机容量为60\.666667\s*kWp/u);
assert.match(photovoltaicYield ?? "", /铺设方式为屋顶，光伏综合单价为1\.9\s*元\/Wp.*光伏投资估算为11\.526667\s*万元.*年可发电量为72800\s*kWh，即7\.28\s*万kWh.*年均用电量的73\s*%/u);
assert.match(photovoltaicYield ?? "", /6—9月月均用电约1\.55\s*万kWh.*自用电量约5\.46\s*万kWh，限发电量约1\.82\s*万kWh.*板面约413\s*㎡.*逐栋核验预制空心板/u);
assert.doesNotMatch(photovoltaicYield ?? "", /预算分摊系数/u);
const groundValues = { solarAnnualElectricityKwh: "88000", solarDaytimeLoadPct: "70", solarTargetDaytimeCoveragePct: "60",
  solarMountType: "地面", solarPanelWp: "550", solarEquivalentHours: "1100", solarSelfUsePct: "80" };
const groundWord = await exportEnergyProposal({ ...input, template: officeTemplate, state: { ...blankState, values: groundValues },
  calculations: calculateOfficeFields(groundValues) }, "docx");
const groundContents = proposalContents(docXml(groundWord.bytes));
assert.match(groundContents.find(line => line.includes("光伏测算采用年均用电量")) ?? "",
  /年均用电量88000\s*kWh.*目标白天用电覆盖率按60%.*估算装机容量为42\s*kWp。铺设方式为地面，光伏综合单价为2\.7\s*元\/Wp.*光伏投资估算为11\.34\s*万元.*年可发电量为46200\s*kWh.*自用电量约3\.696\s*万kWh/u);
assert.ok(groundContents.some(line => /按容量和单块功率换算并向上取整，初配77\s*块550\s*Wp组件/u.test(line)));
const transformerRouteValues = { ...values, transformerOldModel: "S9-100/10-0.4", transformerNewModel: "S20-M-100/10", transformerRetrofitCount: "1", transformerRefLoadPct: "70",
  transformerHours: "8760", transformerOldIdleW: "290", transformerNewIdleW: "135", transformerOldLoadW: "1500", transformerNewLoadW: "1265",
  transformerAuditSavingKwh: "2397", transformerAuditElectricityPrice: "0.6818", electricityCarbonFactor: "0.5884" };
const transformerRouteWord = await exportEnergyProposal({ ...input, template: officeTemplate, state: { ...blankState, values: transformerRouteValues },
  calculations: calculateOfficeFields(transformerRouteValues) }, "docx");
const transformerContents = proposalContents(docXml(transformerRouteWord.bytes));
const transformerRoute = transformerContents.find(line => line.includes("高牌号取向硅钢"));
assert.match(transformerRoute ?? "", /原设备型号为S9-100\/10-0\.4，拟选S20-M-100\/10.*年损耗电量由约8979kWh降至约6612kWh，年节电量约2367kWh，其中空载损耗下降贡献约1358kWh、负载损耗下降贡献约1009kWh/u);
assert.match(transformerRoute ?? "", /能源审计报告载明单台年节电量约2397kWh，按更换台数合计约2,?397kWh。.*0\.6818元\/kWh初估，年节约电费约1634元，折合0\.16万元，年节约标准煤约0\.29tce、减少二氧化碳排放约1\.41tCO₂/u);
const transformerEstimate = transformerContents.find(line => line.includes("采用第3.6.2节的设备损耗参数"));
const transformerSummary = transformerContents.find(line => line.includes("表3-4按核定等效负载率"));
assert.match(transformerEstimate ?? "", /按审计单台节电量与更换台数计算，年节电量合计为2,?397kWh，按参考工况复算年节电量约为2367kWh，审计值与复算值的差额为30\.486kWh/u);
assert.match(transformerEstimate ?? "", /购电计量边界核定结论为.*待核.*纳入项目汇总的年节电量为.*待核/u);
assert.match(transformerSummary ?? "", /将S9-100\/10-0\.4更换为S20-M-100\/10，共1台.*年节电量合计为2,?397kWh.*复算，年节电量约为2367kWh.*计入年减少购电量.*待核/u);

const transformerVerifiedValues = { ...transformerRouteValues, transformerInBaseline: "是", transformerCapacity: "100", transformerActualKva: "60",
  transformerOldModel: "原设备A", transformerNewModel: "拟选设备B" };
const transformerVerifiedWord = await exportEnergyProposal({ ...input, template: officeTemplate,
  state: { ...blankState, values: transformerVerifiedValues }, calculations: calculateOfficeFields(transformerVerifiedValues) }, "docx");
const transformerVerifiedContents = proposalContents(docXml(transformerVerifiedWord.bytes));
assert.ok(transformerVerifiedContents.some(line => line.includes("改造设备原型号为原设备A，拟选型号为拟选设备B。单台额定容量为100kVA，单台实际负载取60kVA，测算采用的单台等效负载率为60%")));
assert.ok(transformerVerifiedContents.some(line => line.includes("原设备A更换为拟选设备B，单台100kVA，共1台")));
assert.ok(transformerVerifiedContents.some(line => line.includes("表中变压器由原设备A更换为拟选设备B")));
assert.match(transformerVerifiedContents.find(line => line.includes("采用第3.6.2节的设备损耗参数")) ?? "",
  /核定等效负载率为60%，购电计量边界核定结论为原损耗已计入。纳入项目汇总的年节电量为2,098\.896kWh/u);
assert.match(transformerVerifiedContents.find(line => line.includes("表3-4按核定等效负载率")) ?? "",
  /核定等效负载率60%及购电计量边界汇总。边界核定结论为原损耗已计入。计入年减少购电量0\.2099万kWh/u);
function transformerEffectRow(contents: string[]) {
  const table = contents.find(line => line.startsWith("tbl:") && line.includes("减少购电") && line.includes("变压器能效提升"));
  return JSON.parse(table?.slice(4) ?? "[]").find((row: string[][]) => row[0]?.[0] === "变压器能效提升") as string[][] | undefined;
}
assert.match(transformerEffectRow(transformerContents)?.[1]?.[0] ?? "", /待核/u);
assert.deepEqual(transformerEffectRow(transformerVerifiedContents)?.[1], ["0.2099"]);
assert.ok(filledParagraphs.some(line => line.includes("将供热和燃气分别按34.12 kgce/GJ、1.2143 kgce/m³折算。")));
assert.ok(!filledParagraphs.some(line => /[【】]|。。|试运行30天/u.test(line.replaceAll("【待核】", ""))));
for (const contents of [blankContents, filledParagraphs]) {
  const objectives = contents.find(line => line.includes("国管节能〔2026〕161号"));
  assert.match(objectives ?? "", /2025年.*2030年.*下降8\.5%.*下降5%.*下降3%。$/u);
  assert.doesNotMatch(contents.join("\n"), /项目另有适用目标时|下列项目预测值按第\s*3\.8\s*节测算/u);
  const supersededBenchmark = contents.find(line => /定额原表取自《总技术方案》|按适用标准确定电力、供热、燃料及交通用能的计入范围/u.test(line));
  assert.equal(supersededBenchmark, undefined);
}
const benchmarkDetails = benchmarkNarrative(filledDocument);
assert.match(benchmarkDetails, /以2024年为现状基准，按院区建筑面积13000\s*㎡、用能人数100\s*人计算。电量取100000\s*kWh，汽油取0\s*L，基准供热量为0\s*GJ。/u);
assert.match(benchmarkDetails, /现状人均综合能耗初算为122\.9(?:0)?\s*kgce\/人/u);
assert.match(benchmarkDetails, /测算采用的年使用时间为2500\s*h/u);
assert.match(benchmarkDetails, /人员密度修正系数为2(?:\.0+)?，/u);
assert.match(benchmarkDetails, /供暖专用电量为3000\s*kWh、供暖天然气量为0\s*m³，折标煤扣除量为0\.3687\s*tce/u);
const correctedIntensity = Number(/现状修正值约为([\d.]+)\s*kgce\/㎡/u.exec(benchmarkDetails)?.[1]);
assert.ok(Math.abs(correctedIntensity - (100000 - 3000) * 0.1229 / 13000 * 2) < 0.0005);
assert.ok(filledParagraphs.some(line => /统计2023年至2025年的电、水用量及费用，以2024年为改造前基准年/.test(line)));
assert.ok(filledParagraphs.some(line => /碳排放强度36\.6kgCO₂\/㎡、能耗强度19kgce\/㎡、人均用水量97m³\/人/.test(line)));
assert.ok(filledParagraphs.some(line => /其中6—8月用电45000kWh，占全年45%/.test(line)));
assert.ok(filledParagraphs.some(line => /基准年用水10000m³.*4—9用水1840m³，占全年18\.4%.*月度用水见表1-6/.test(line)));
assert.doesNotMatch(wordText(filledDocument.documentElement!), /基准确定原则|人均(?:年)?生活用水量/u);
assert.ok(filledParagraphs.some(line => /配电及计量方面：.*用水设备计量缺口4处，配备率60%。$/.test(line)));
assert.ok(filledParagraphs.some(line => /照明方面：.*表1-5基准年照明用电量为30000kWh，占全年30%。$/.test(line)));
assert.ok(filledParagraphs.some(line => /供暖方面：.*基准年供热量为0GJ。$/.test(line)));
assert.ok(filledParagraphs.some(line => /用电管理方面：.*表1-4的6—8月用电量为45000kWh，占全年45%。$/.test(line)));
assert.ok(filledParagraphs.some(line => /用水方面：.*基准年总用水10000m³。$/.test(line)));
assert.ok(filledParagraphs.some(line => /可再生能源利用方面：.*可利用屋面面积为700㎡。按适用情况对应第3\.2节。$/.test(line)));
assert.ok(filledParagraphs.some(line => /供配电系统配置4台变压器，型号为SCB13，总容量1045kVA。/.test(line)));
assert.match(filledParagraphs.find(line => line.includes("其中绿化浇灌用水")) ?? "", /其中绿化浇灌用水2000\s*m³，占20\s*%。/u);
assert.ok(filledParagraphs.some(line => /拟改造灯具总输入功率由0\.7kW降至0\.35kW.*预计年节电650kWh/.test(line)));
assert.ok(filledParagraphs.some(line => /容配比上限1\.5.*直流装机61kWp、交流装机80kW，实际容配比0\.7625/.test(line)));
assert.ok(filledParagraphs.some(line => /分布式光伏投资估算为115266\.67元，按第3\.2\.4节测算/u.test(line)));
assert.ok(filledParagraphs.some(line => /项目总投资158830\.00元/.test(line)));
assert.ok(filledParagraphs.some(line => /照明系统优化：投资5000\.00元，预计年节电约0\.065万kWh，减排【待核】。/.test(line)));
assert.ok(!filledParagraphs.some(line => /【（自动计算）|待核(?:%|tCO₂|tce|万kWh|m³)/.test(line)));
assert.ok(filledParagraphs.some(line => /雨水回收投资21000\.00元。/u.test(line)));
assert.ok(!cooperationChapter(filledParagraphs).outside.some(line => line !== photovoltaicYield &&
  !/供热气候补偿改造投资按|高牌号取向硅钢/u.test(line) && line.includes("万元")));
const filledTables = wordChildren(filledDocument.getElementsByTagNameNS(WORD_NS, "body")[0]!, "tbl");
const rowsOf = (table: Element) => wordChildren(table, "tr").map(row => wordChildren(row, "tc").map(wordText));
const findTable = (name: string) => rowsOf(filledTables.find(table => rowsOf(table)[0]?.includes(name))!);
assert.equal(findTable("投资估算（元）").find(row => row[0] === "分布式光伏")?.[2], "115266.67");
assert.equal(findTable("回收期（年）").find(row => row[0] === "分布式光伏")?.[6], "115266.67");
const combinedPvData = {
  ...values, solarRoofCapacityKw: "40", solarRoofUnitCost: "1.9", solarGroundCapacityKw: "30", solarGroundUnitCost: "2.7",
  solarWallCapacityKw: "20", solarWallUnitCost: "3.5",
};
const combinedPvCalculations = calculateOfficeFields(combinedPvData);
const combinedPvFinance = calculateEnergyFinance(combinedPvData, combinedPvCalculations);
const [combinedPvWord, combinedPvFinanceWord] = await Promise.all([
  exportEnergyProposal({ ...input, template: officeTemplate, state: { ...blankState, values: combinedPvData }, calculations: combinedPvCalculations }, "docx"),
  exportEnergyFinance(combinedPvFinance, { format: "docx", signal: new AbortController().signal }),
]);
const combinedPvDocument = docXml(combinedPvWord.bytes);
const combinedPvContents = proposalContents(combinedPvDocument);
assert.match(combinedPvContents.find(line => line.includes("光伏测算采用年均用电量")) ?? "",
  /装机容量为90\s*kWp.*铺设方式为屋顶、地面、建筑墙面.*光伏投资估算为22\.7\s*万元/u);
const combinedPvItems = combinedPvContents.find(line => line.includes("分项投资按各铺设方式")) ?? "";
assert.match(combinedPvItems, /屋顶铺设投资＝.*容量40\s*kWp.*投资76,?000(?:\.00)?\s*元/u);
assert.match(combinedPvItems, /地面铺设投资＝.*容量30\s*kWp.*投资81,?000(?:\.00)?\s*元/u);
assert.match(combinedPvItems, /建筑墙面铺设投资＝.*容量20\s*kWp.*投资70,?000(?:\.00)?\s*元/u);
assert.match(combinedPvItems, /光伏投资合计227,?000(?:\.00)?\s*元/u);
const tableRows = (document: Document) => wordChildren(document.getElementsByTagNameNS(WORD_NS, "body")[0]!, "tbl").map(rowsOf);
for (const [heading, column] of [["投资估算（元）", 2], ["回收期（年）", 6]] as const) {
  const row = tableRows(combinedPvDocument).find(rows => rows[0]?.includes(heading))?.find(row => row[0] === "分布式光伏");
  assert.equal(Number(row?.[column]?.replaceAll(",", "")), 227000);
}
const combinedPvFinanceRows = tableRows(docXml(combinedPvFinanceWord.bytes));
assert.ok(combinedPvFinanceRows.some(rows => rows.some(row => row[0] === "光伏投资" && row[1] === "元" && Number(row[2]?.replaceAll(",", "")) === 227000)));
assert.ok(filledParagraphs.some(line => /雨水回收节水投资21000\.00元。设计节水率为10%，以2024年用水10000m³计，目标节水量为1000m³\/年。/u.test(line)));
assert.equal(findTable("投资估算（元）").find(row => row[0] === "雨水回收节水")?.[2], "21000.00");
assert.equal(findTable("回收期（年）").find(row => row[0] === "雨水回收节水")?.[6], "21000.00");
const waterIndicator = (rows: string[][]) => rows.filter(row => row[0] === "年用水量" || row[0] === "人均用水量（考核口径）");
assert.deepEqual(waterIndicator(findTable("改造后预测值")), [
  ["年用水量", "m³", "10000", "9000", "目标节水率10%"],
  ["人均用水量（考核口径）", "m³/人", "100", "72", "降幅28%"],
]);
assert.deepEqual(findTable("用电量（kWh）")[2], ["2024年", "100000", "68000.00", "0", "待输入", "12.29"]);
assert.deepEqual(findTable("计量层级").find(row => row[0] === "热力")?.slice(-4), ["0", "0", "—", "0"]);
assert.deepEqual(findTable("统计平均（元/年）").map(row => row.at(-1)), ["统计平均（元/年）", "60000.00（三年）", "20000.00（两年）"]);
assert.ok(findTable("占全年（%）").some(row => row[0] === "照明" && row[1] === "30000" && row[2] === "30"));
const quotaTables = filledTables.filter(table => wordReferenceTableId(table));
assert.deepEqual(quotaTables.map(table => table.getElementsByTagNameNS(WORD_NS, "gridSpan").length), [3, 3]);
assert.deepEqual(rowsOf(quotaTables[0]!)[2]!.slice(2), ["9.48", "6.16", "3.91", "7.40", "5.25", "3.40", "6.99", "4.69", "2.21"]);
assert.deepEqual(rowsOf(quotaTables[1]!)[2]!.slice(2), ["1347", "844", "527", "1180", "743", "448", "790", "585", "380"]);
const benchmarkResults = filledTables.map(rowsOf).filter(rows => rows[0]?.includes("对标结论"));
assert.deepEqual(benchmarkResults.map(rows => rows[1]!.slice(3, 6)), [["7.4", "5.25", "3.4"], ["1180", "743", "448"]]);
assert.ok(filledParagraphs.some(line => /附录B\s+前期资料收集清单/.test(line)));
assert.ok(!filledParagraphs.some(line => /附录A\s+模板使用说明|〔编写要点〕|\[公式引用/.test(line)));

const comparisonValues = {
  projectName: "2025年公共机构指标对标示例", baselineYear: "2024", buildingArea: "1000", occupants: "100",
  electricityKwh: "100000", waterM3: "10000", heatGj: "0", gasM3: "0", gasolineL: "0",
  electricityCarbonFactor: "0.5", heatingTargetPct: "0", waterTargetPct: "3", transformerRetrofitCount: "0",
  rainEffectiveReuseM3: "100", rainReplaceableDemandM3: "100",
  rainTotalUnits: "11", rainTankVolume: "1", rainOtherMeasuresBaseCost: "353600",
  heatingInvestment: "18500", heatingOtherMeasuresBaseCost: "351600",
  lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
  solarCapacityKw: "5", solarEquivalentHours: "1000", solarSelfUsePct: "100", solarCountsForEnergy: "是",
  policy2025CarbonIntensity: "52", policy2025EnergyIntensity: "12.29", policy2025WaterPerPerson: "100",
};
const comparisonCalculations = calculateOfficeFields(comparisonValues);
assert.equal(comparisonCalculations.waterSavingsPct?.value, 3);
const rainParagraphText = "节水率按3%作为设计目标，容积1m³的室外耐候PE回收桶";
const rainParagraph = [rainParagraphText, { field: "rainTotalUnits" }, "套合计", { field: "waterInvestmentUsed" }, "元。"];
const comparisonWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values: comparisonValues,
    edits: { p217: rainParagraph } },
  calculations: comparisonCalculations,
}, "docx");
const comparisonDocument = docXml(comparisonWord.bytes);
const comparisonContents = proposalContents(comparisonDocument);
assert.ok(comparisonContents.some(line => /平台投资【待核】元。$/u.test(line)));
assert.ok(comparisonContents.some(line => /供热气候补偿改造投资按【待核】计列.*年节热量为0GJ/u.test(line)));
assert.ok(comparisonContents.some(line => /供暖气候补偿：投资【待核】元，/u.test(line)));
const quoteReviewValues = {
  ...comparisonValues, transformerRetrofitCount: "1", transformerOtherMeasuresBaseCost: "333600", transformerBaseUnitCost: "30000",
  solarBudgetTotal: "800000", contingencyPct: "5", monitorInvestment: "200000",
};
const quoteReviewWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values: quoteReviewValues },
  calculations: calculateOfficeFields(quoteReviewValues),
}, "docx");
assert.ok(proposalContents(docXml(quoteReviewWord.bytes)).some(line => /本项投资按核定的改造总额计列，为【待核】元/u.test(line)));
const pricedTransformerValues = { ...quoteReviewValues, transformerInvestment: "47015.75" };
const transformerQuoteCalculations = calculateOfficeFields(pricedTransformerValues);
const [pricedTransformerWord, pricedTransformerFinanceWord] = await Promise.all([
  exportEnergyProposal({ ...input, template: officeTemplate, state: { ...blankState, values: pricedTransformerValues },
    calculations: transformerQuoteCalculations }, "docx"),
  exportEnergyFinance(calculateEnergyFinance(pricedTransformerValues, transformerQuoteCalculations), {
    format: "docx", signal: new AbortController().signal,
  }),
]);
const pricedTransformerDocument = docXml(pricedTransformerWord.bytes);
const pricedTransformerContents = proposalContents(pricedTransformerDocument);
assert.ok(pricedTransformerContents.some(line => /本项投资按核定的改造总额计列，为47,?015\.75元/u.test(line)));
assert.ok(pricedTransformerContents.every(line => !/单台购置、运输、安装和试验调试基础费用|按项目预算分摊，本项投资/u.test(line)));
for (const [heading, column] of [["投资估算（元）", 2], ["回收期（年）", 6]] as const) {
  const row = tableRows(pricedTransformerDocument).find(rows => rows[0]?.includes(heading))?.find(row => row[0] === "变压器能效提升");
  assert.equal(Number(row?.[column]?.replaceAll(",", "")), 47015.75);
}
const pricedTransformerFinanceRows = tableRows(docXml(pricedTransformerFinanceWord.bytes));
assert.ok(pricedTransformerFinanceRows.some(rows => rows.some(row => row[0] === "变压器改造投资" && row[1] === "元"
  && Number(row[2]?.replaceAll(",", "")) === 47015.75)));
assert.match(comparisonContents.find(line => line.includes(rainParagraphText)) ?? "", /11套合计(?:【待核】|待核)(?:元)?。$/u);
assert.ok(comparisonContents.some(line => /雨水回收节水投资【待核】。设计节水率为3%/u.test(line)));
const pendingPvYield = comparisonContents.find(line => line.includes("光伏测算采用年均用电量")) ?? "";
assert.match(pendingPvYield, /年均用电量【待核】。.*估算装机容量为【待核】。.*光伏投资估算为【待核】。.*月均用电待核，.*组件板面待输入，.*逐栋核验待输入及支承条件/u);
assert.doesNotMatch(pendingPvYield, /预算分摊系数|四舍五入至百元/u);
assert.ok(comparisonContents.some(line => /分布式光伏投资估算为【待核】，按第3\.2\.4节测算/u.test(line)));
const pendingInvestmentTables = wordChildren(comparisonDocument.getElementsByTagNameNS(WORD_NS, "body")[0]!, "tbl").map(rowsOf)
  .filter(rows => rows[0]?.some(label => label === "投资估算（元）" || label === "回收期（年）"));
assert.deepEqual(pendingInvestmentTables[0]?.find(row => row[0] === "分布式光伏")?.slice(2), ["【待核】", "【待核】"]);
assert.deepEqual(pendingInvestmentTables[0]?.find(row => row[0] === "总投资")?.[2], "【待核】");
assert.deepEqual(pendingInvestmentTables[1]?.find(row => row[0] === "分布式光伏")?.slice(6), ["【待核】", "【待核】"]);
assert.deepEqual(pendingInvestmentTables[0]?.find(row => row[0] === "雨水回收节水")?.slice(2), ["【待核】", "【待核】"]);
assert.deepEqual(pendingInvestmentTables[1]?.find(row => row[0] === "雨水回收节水")?.slice(6), ["【待核】", "【待核】"]);
assert.deepEqual(pendingInvestmentTables[0]?.find(row => row[0] === "供暖气候补偿")?.slice(2), ["【待核】", "【待核】"]);
assert.deepEqual(pendingInvestmentTables[1]?.find(row => row[0] === "供暖气候补偿")?.slice(6), ["【待核】", "【待核】"]);
assert.deepEqual(pendingInvestmentTables[1]?.find(row => row[0] === "分项合计")?.[6], "【待核】");
const updatedRainValues = { ...comparisonValues, rainTotalUnits: "22", waterInvestment: "23078" };
const updatedRainWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values: updatedRainValues, edits: { p217: rainParagraph } },
  calculations: calculateOfficeFields(updatedRainValues),
}, "docx");
const updatedRainDocument = docXml(updatedRainWord.bytes);
assert.ok(proposalContents(updatedRainDocument).some(line => line.endsWith(`:${rainParagraphText}22套合计23078.00元。`)));
const updatedRainTables = wordChildren(updatedRainDocument.getElementsByTagNameNS(WORD_NS, "body")[0]!, "tbl").map(rowsOf);
const rainBudgetRow = updatedRainTables.find(rows => rows[0]?.includes("投资估算（元）"))?.find(row => row[0] === "雨水回收节水");
assert.match(rainBudgetRow?.[1] ?? "", /22套/u);
assert.equal(rainBudgetRow?.[2], "23078.00");
const rainPaybackRow = updatedRainTables.find(rows => rows[0]?.includes("回收期（年）"))?.find(row => row[0] === "雨水回收节水");
assert.equal(rainPaybackRow?.[6], "23078.00");
const pendingCooperation = cooperationChapter(comparisonContents).blocks;
assert.match(pendingCooperation[0] ?? "", /年度托管费按待核.*托管期限为待输入/u);
assert.match(pendingCooperation[2] ?? "", /对应待输入/u);
const pendingBenchmark = benchmarkNarrative(comparisonDocument);
assert.match(pendingBenchmark, /供暖专用电量为待核(?!\s*kWh)/u);
assert.match(pendingBenchmark, /折标煤扣除量为待核(?!\s*tce)/u);
assert.match(pendingBenchmark, /单位面积非供暖能耗初算为待核/u);
assert.match(pendingBenchmark, /测算采用的年使用时间为待核(?!\s*h)/u);
assert.match(pendingBenchmark, /现状修正值约?为待核/u);
const effects = wordChildren(comparisonDocument.getElementsByTagNameNS(WORD_NS, "body")[0]!, "p")
  .find(paragraph => wordText(paragraph).startsWith("预计改造后，结合节能量与光伏发电量综合计算"));
assert.ok(effects);
assert.match(wordText(effects), /年外购电量减少约0\.5万千瓦时；节水率目标为3%；年综合能耗下降约5%，年碳排放下降约5%。项目实施后，.*推进零碳公共机构建设。$/u);
assert.equal(effects.getElementsByTagNameNS(WORD_NS, "br").length, 2);
const policyParagraph = proposalContents(comparisonDocument).find(line => line.includes("对标结论分别为"));
assert.ok(policyParagraph);
assert.match(policyParagraph, /碳排放强度47\.58kgCO₂\/㎡、能耗强度11\.6755kgce\/㎡、人均用水量97m³\/人/);
assert.match(policyParagraph, /对标结论分别为碳排放强度预计达到参考目标、能耗强度预计达到参考目标、人均用水量预计达到参考目标/);

const targetWaterValues = {
  waterM3: "4025", waterPrice: "5.5", occupants: "1500", waterTargetPct: "3",
  rainTotalUnits: "11", waterInvestment: "11539",
  heatGj: "6115.2", heatQuantityBasis: "按供热费用折算", heatBillingMode: "面积计费",
  heatingTargetPct: "10", heatCoalFactor: "34.12", heatCarbonFactor: "110", heatingInvestment: "18500",
};
const targetWaterCalculations = calculateOfficeFields(targetWaterValues);
assert.equal(targetWaterCalculations.waterSavingsPct.value, 3);
const targetWaterWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values: targetWaterValues }, calculations: targetWaterCalculations,
}, "docx");
const targetWaterDoc = docXml(targetWaterWord.bytes);
const designCostText = proposalContents(targetWaterDoc).find(line => line.includes("雨水回收预计年节水量")) ?? "";
assert.match(designCostText, /4025m³\/年×设计节水率3%＝120\.75m³\/年。预计年节约水费＝120\.75m³\/年×测算水价5\.5元\/m³＝664\.13元\/年/u);
const targetWaterBody = targetWaterDoc.getElementsByTagNameNS(WORD_NS, "body")[0]!;
const targetWaterTable = wordChildren(targetWaterBody, "tbl").map(rowsOf).find(rows => rows[0]?.includes("改造后预测值"));
assert.ok(targetWaterTable);
assert.deepEqual(waterIndicator(targetWaterTable), [
  ["年用水量", "m³", "4025", "3904.25", "目标节水率3%"],
  ["人均用水量（考核口径）", "m³/人", "2.683333", "2.602833", "降幅3%"],
]);
const effectsSummaryRows = (body: Element) => {
  const rows = wordChildren(body, "tbl").map(rowsOf).find(table => table[0]?.includes("回收期（年）"));
  assert.ok(rows);
  return rows;
};
const preliminarySummaryRows = effectsSummaryRows(targetWaterBody);
assert.deepEqual(preliminarySummaryRows.find(row => row[0] === "供暖气候补偿"),
  ["供暖气候补偿", "—", "611.52", "—", "初算 20.87", "初算 67.27", "18500.00", "【待核】"]);
assert.deepEqual(preliminarySummaryRows.find(row => row[0] === "雨水回收节水"),
  ["雨水回收节水", "—", "—", "120.75", "—", "—", "11539.00", "17.37"]);
assert.match(proposalContents(targetWaterDoc).find(line => line.includes("雨水回收期为设计估算")) ?? "", /雨水回收期为设计估算/u);
const preliminaryTotals = preliminarySummaryRows.find(row => row[0] === "分项合计");
assert.deepEqual(preliminaryTotals?.slice(2, 6), ["【待核】初算 611.52", "120.75", "【待核】", "【待核】"]);
assert.ok(proposalContents(targetWaterDoc).some(line => /年节热量为611\.52GJ.*年节约标准煤20\.87tce、减少碳排放67\.27tCO₂/u.test(line)));

const measuredEffectsValues = { ...targetWaterValues, measuredBaselineHeatGj: "6000", waterTargetPct: "4", rainEffectiveReuseM3: "50", rainReplaceableDemandM3: "40" };
const measuredEffectsCalculations = calculateOfficeFields(measuredEffectsValues);
assert.equal(measuredEffectsCalculations.annualWaterSaving.value, 161);
const measuredEffectsWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values: measuredEffectsValues },
  calculations: measuredEffectsCalculations,
}, "docx");
const measuredEffectsDoc = docXml(measuredEffectsWord.bytes);
const measuredEffectRows = effectsSummaryRows(measuredEffectsDoc.getElementsByTagNameNS(WORD_NS, "body")[0]!);
const measuredHeatRow = measuredEffectRows.find(row => row[0] === "供暖气候补偿");
assert.deepEqual([measuredHeatRow?.[2], measuredHeatRow?.[4], measuredHeatRow?.[5]].map(Number), [600, 20.472, 66]);
assert.equal(measuredHeatRow?.[7], "【待核】");
const measuredWaterRow = measuredEffectRows.find(row => row[0] === "雨水回收节水");
assert.equal(measuredWaterRow?.[3], "161");
assert.equal(measuredWaterRow?.[7], "13.03");
assert.deepEqual(measuredEffectRows.find(row => row[0] === "分项合计")?.slice(2, 4), ["600", "161"]);
assert.ok(proposalContents(measuredEffectsDoc).some(line => /年节热量为600GJ.*年节约标准煤20\.47tce、减少碳排放66\.00tCO₂/u.test(line)));

const cooperationValues = {
  contractYears: "10", serviceStaff: "2", serviceStaffCost: "49400", serviceHeatCost: "436800", serviceRiskPct: "5",
  historyYear1: "2023", historyYear2: "2024", historyYear3: "2025",
  historyElectricityCost1: "102147.82", historyElectricityCost2: "96520.22", historyElectricityCost3: "93028.11",
  historyWaterCost1: "12375", historyWaterCost2: "7920", historyWaterCost3: "22137",
  historySalary1: "49400", historySalary2: "49400", historySalary3: "49400",
  historyRepair2: "78361", historyRepair3: "29795",
};
const cooperationCalculations = calculateOfficeFields(cooperationValues);
assert.equal(cooperationCalculations.serviceWaterElectricityAverage?.value, 111376.05);
assert.equal(cooperationCalculations.serviceFee?.value, 214878);
assert.equal(calculateOfficeFields({ ...cooperationValues, historyWaterCost3: "22437" }).serviceFee?.value, 214978);
const cooperationWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values: cooperationValues }, calculations: cooperationCalculations,
}, "docx");
const cooperationDocument = docXml(cooperationWord.bytes);
const cooperationContents = proposalContents(cooperationDocument);
const { blocks: contractBlocks } = cooperationChapter(cooperationContents);
assert.equal(contractBlocks.length, 6);
const contractParagraphs = contractBlocks.slice(0, 3);
assert.ok(contractParagraphs.every(line => line.startsWith("p::")));
assert.match(contractBlocks[3] ?? "", /表2-1.*年度托管费/u);
assert.match(contractBlocks[4] ?? "", /^tbl:/u);
assert.match(contractParagraphs[0]!, /本项目采用能源费用及运维托管模式.*21\.4878万元.*11\.14万元.*4\.94(?:0+)?万元.*5\.4078万元.*托管期限为10年.*无偿移交甲方.*后续节能收益归甲方所有/u);
assert.match(contractParagraphs[1]!, /我方根据院区历年电费、水费和热费账单.*按约定周期核算节能效果/u);
const contractCalculationText = contractParagraphs[2]!.replace(/[,\p{Zs}]/gu, "");
assert.match(contractCalculationText, /2023—2025年账单费用平均值.*97232\.05元\/年和14144(?:\.00)?元\/年.*111376\.05元\/年.*11\.14万元\/年/u);
assert.match(contractCalculationText, /2023—2025年平均值49400(?:\.00)?元\/年计列，对应2人.*2024—2025年平均值54078(?:\.00)?元\/年计列.*21\.4878万元\/年.*不含汽油费用及供热费用.*按第3\.5节另行结算/u);
assert.doesNotMatch(cooperationContents.join("\n"), /托管费构成与测算|第2\.[1-5]节/u);
const feeRows = wordChildren(cooperationDocument.getElementsByTagNameNS(WORD_NS, "body")[0]!, "tbl")
  .map(rowsOf).find(rows => rows[0]?.includes("年金额（元）"));
assert.ok(feeRows);
assert.deepEqual(feeRows[0], ["费用项目", "计算依据", "年金额（元）", "占比（%）"]);
assert.deepEqual(feeRows.slice(1).map(([label, , amount, share]) => [label, Number(amount?.replaceAll(",", "")), Number(share)]), [
  ["电费及自来水费", 111400, 51.84], ["人员工资及福利", 49400, 22.99],
  ["维修费用", 54078, 25.17], ["合计", 214878, 100],
]);

if (process.env.CCAGENT_ENERGY_EXPORT_VERIFICATION_DIR) {
  const dir = process.env.CCAGENT_ENERGY_EXPORT_VERIFICATION_DIR;
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "proposal-blank.docx"), blankWord.bytes);
  await writeFile(path.join(dir, "proposal-policy.docx"), filledWord.bytes);
  await writeFile(path.join(dir, "proposal-policy-comparison.docx"), comparisonWord.bytes);
  await writeFile(path.join(dir, "proposal-inline-edits.docx"), exportDocx.bytes);
}
console.log("修订版正文与 Word 空白导出的段落、表格一致，项目导出通过十五五考核指标、计量单位和金额精度核验。");
