import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { utils, write } from "xlsx";
import { exportEnergyProposal, extractEnergySource, rasterizeEnergyPdf, wordReferenceTableId } from "../energy/documents.js";
import { validateEnergyOutline } from "../energy/outline.js";
import { WORD_NS, parseEnergyXml, wordChildren } from "../energy/sourceDocuments.js";
import { calculateOfficeFields, officeDraftNoteIds, officeTemplate } from "../energy/template.js";
import type { EnergyState, EnergyTemplate } from "../energy/types.js";

const template: EnergyTemplate = {
  ...officeTemplate,
  title: "办公楼合同能源管理方案",
  blocks: officeTemplate.blocks.map((block) => block.kind === "paragraph" && block.id === "p103" ? { ...block, formulas: ["measured"] } : block),
};
const state: EnergyState = {
  revision: 1,
  values: { projectName: "【市政办公楼演示项目】", historyYear1: "2023", electricitySeasonalCause: "【电表运行记录。】" },
  edits: {
    p103: "实测数据用于核对基准年用电。\n复核【原始账单】。",
    p116: "年度用电复核",
    p117: ["核定年度用电量：", { field: "baselineElectricity" }, " kWh。\n依据：",
      { field: "electricitySeasonalCause" }, "。"],
    p155: ["预计减少外购电量约", { field: "annualElectricitySavingWan" }, " 万kWh，节水率", { field: "waterSavingsPct" }, "%。"],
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
assert.doesNotMatch(text, /[【】]/u);
assert.match(text, /实测数据用于核对基准年用电。/);
assert.match(text, /<w:br\/><w:t[^>]*>复核原始账单。/);
assert.match(text, /合计节电量.*2,000 kWh/);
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
assert.ok(paragraphs.some(({ text }) => text === "预计减少外购电量待核，节水率—。"));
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
    assert.doesNotMatch(exportedText, /[【】]/u);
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
function proposalContents(document: Document, reference = false) {
  const body = document.getElementsByTagNameNS(WORD_NS, "body")[0]!;
  let paragraphIndex = 0, tableIndex = 0;
  return wordChildren(body).flatMap(node => {
    if (node.localName === "p") {
      const id = `p${paragraphIndex++}`;
      const style = node.getElementsByTagNameNS(WORD_NS, "pStyle")[0]?.getAttributeNS(WORD_NS, "val") ?? "";
      const text = wordText(node);
      if (!text || style.startsWith("TOC") || reference && officeDraftNoteIds.has(id)) return [];
      return [`p:${style}:${text}`];
    }
    if (node.localName !== "tbl") return [];
    const id = wordReferenceTableId(node) ?? `t${tableIndex++}`;
    if (reference && officeDraftNoteIds.has(id)) return [];
    const rows = wordChildren(node, "tr").map(row => wordChildren(row, "tc").map(cell => wordChildren(cell, "p").map(wordText)));
    return [`tbl:${JSON.stringify(rows)}`];
  });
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
assert.ok(blankContents.some(line => /配备率.+缺口.+【】.+【】.+【（自动计算）】.+【（自动计算）】/.test(line)));
assert.ok(blankContents.some(line => /对标结论分别为碳排放强度【（自动计算）】、能耗强度【（自动计算）】、人均用水量【（自动计算）】.*相应结论待核/.test(line)));
assert.ok(!blankContents.some(line => line.includes("万元")));

const values = {
  projectName: "公共机构节能示范项目", baselineYear: "2024", waterM3: "10000", occupants: "100",
  historyYear1: "2023", historyYear2: "2024", historyYear3: "2025", buildingArea: "13000",
  historyElectricityKwh1: "80000", historyElectricityKwh2: "100000", historyElectricityKwh3: "120000",
  historyElectricityCost1: "54000", historyElectricityCost2: "68000", historyElectricityCost3: "83000",
  historySalary1: "50000", historySalary2: "60000", historySalary3: "70000",
  historyRepair1: "12000", historyRepair2: "18000", historyRepair3: "22000",
  electricityMonth6: "10000", electricityMonth7: "20000", electricityMonth8: "15000",
  meter6Target: "10", meter6Installed: "6", lightingKwh: "30000",
  greenWaterM3: "2000", solarRoofArea: "700", transformerCount: "2", transformerCapacity: "1000",
  applicableBenchmark: "DB41/T 1960.1—2020", climate: "寒冷", heatClass: "A", facilitySize: "中型党政机关",
  heatGj: "0", gasM3: "0", gasolineL: "0", heatingSupplementCoal: "0",
  retrofitOccupants: "125", waterTargetPct: "10", rainEffectiveReuseM3: "600", rainReplaceableDemandM3: "800",
  policy2025CarbonIntensity: "40", policy2025EnergyIntensity: "20", policy2025WaterPerPerson: "100",
  lamp1Count: "10", lamp1BeforeW: "40", lamp1AfterW: "20", lamp1Hours: "2500", lamp1UnitCost: "200",
  lamp2Count: "5", lamp2BeforeW: "60", lamp2AfterW: "30", lamp2Hours: "1000", lamp2UnitCost: "300",
  lamp3Count: "0", lamp4Count: "0", lamp5Count: "0", lightingInstallationCost: "1500",
  solarInvestment: "120000 元", solarCapacityKw: "100", solarEquivalentHours: "1200", solarSelfUsePct: "75",
  solarPanelCount: "200", solarPanelWp: "500", solarInverterCount: "2", solarInverterKw: "40",
  solarHorizontalIrradiation: "1600", solarStorageMode: "无储能",
  waterInvestment: "20000", monitorInvestment: "7000", heatingInvestment: "3000",
  transformerInvestment: "0", contingencyPct: "5",
};
const filledWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values }, calculations: calculateOfficeFields(values),
}, "docx");
const filledDocument = docXml(filledWord.bytes);
const filledParagraphs = proposalContents(filledDocument);
assert.ok(!filledParagraphs.some(line => /[【】]|。。|试运行30天/u.test(line)));
assert.ok(filledParagraphs.some(line => /国管节能〔2026〕161号.*2025年.*2030年.*下降8\.5%.*下降5%.*下降3%/.test(line)));
assert.ok(filledParagraphs.some(line => /国管节能〔2026〕161号.*另有适用目标时.*以待核为基数/.test(line)));
assert.ok(filledParagraphs.some(line => /统计2023年至2025年的电、水用量及费用，以2024年为改造前基准年/.test(line)));
assert.ok(filledParagraphs.some(line => /碳排放强度36\.6kgCO₂\/㎡、能耗强度19kgce\/㎡、人均用水量97m³\/人/.test(line)));
assert.ok(filledParagraphs.some(line => /\["人均用水量（考核口径）"\],\["m³\/人"\],\["100"\],\["75\.2"\],\["降幅24\.8%"\]/.test(line)));
assert.ok(filledParagraphs.some(line => /其中6—8月用电45000kWh，占全年45%/.test(line)));
assert.ok(filledParagraphs.some(line => /用水设备计量缺口4处，配备率60%.*变压器2台，总容量1000kVA/.test(line)));
assert.ok(filledParagraphs.some(line => /表1-5基准年照明用电量为30000kWh，占全年30%/.test(line)));
assert.ok(filledParagraphs.some(line => /供暖方面：.*基准年供热量为0GJ/.test(line)));
assert.ok(filledParagraphs.some(line => /用电管理方面：.*表1-4的6—8月用电量为45000kWh，占全年45%/.test(line)));
assert.ok(filledParagraphs.some(line => /用水方面：.*基准年总用水10000m³，其中绿化用水2000m³/.test(line)));
assert.ok(filledParagraphs.some(line => /可再生能源利用方面：.*屋面面积为700㎡/.test(line)));
assert.ok(filledParagraphs.some(line => /拟改造灯具总输入功率由0\.7kW降至0\.35kW.*预计年节电650kWh/.test(line)));
assert.ok(filledParagraphs.some(line => /容配比上限1\.5.*直流装机100kWp、交流装机80kW，实际容配比1\.25/.test(line)));
assert.ok(filledParagraphs.some(line => /限发量3万kWh.*投资120000\.00元/.test(line)));
assert.ok(filledParagraphs.some(line => /项目总投资162750\.00元/.test(line)));
assert.ok(filledParagraphs.some(line => /照明系统优化：投资5000\.00元，预计年节电约0\.065万kWh，减排待核。/.test(line)));
assert.ok(!filledParagraphs.some(line => /【（自动计算）|待核(?:%|tCO₂|tce|万kWh|m³)/.test(line)));
assert.ok(!filledParagraphs.some(line => line.includes("万元")));
const filledTables = wordChildren(filledDocument.getElementsByTagNameNS(WORD_NS, "body")[0]!, "tbl");
const rowsOf = (table: Element) => wordChildren(table, "tr").map(row => wordChildren(row, "tc").map(wordText));
const findTable = (name: string) => rowsOf(filledTables.find(table => rowsOf(table)[0]?.includes(name))!);
assert.deepEqual(findTable("用电量（kWh）")[2], ["2024年", "100000", "68000.00", "待核", "待核", "12.29"]);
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
  electricityCarbonFactor: "0.5", heatingTargetPct: "0", waterTargetPct: "0", transformerRetrofitCount: "0",
  lamp1Count: "0", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0",
  solarCapacityKw: "5", solarEquivalentHours: "1000", solarSelfUsePct: "100", solarCountsForEnergy: "是",
  policy2025CarbonIntensity: "52", policy2025EnergyIntensity: "12.29", policy2025WaterPerPerson: "100",
};
const comparisonWord = await exportEnergyProposal({
  ...input, template: officeTemplate, state: { ...blankState, values: comparisonValues },
  calculations: calculateOfficeFields(comparisonValues),
}, "docx");
const policyParagraph = proposalContents(docXml(comparisonWord.bytes)).find(line => line.includes("对标结论分别为"));
assert.ok(policyParagraph);
assert.match(policyParagraph, /碳排放强度47\.58kgCO₂\/㎡、能耗强度11\.6755kgce\/㎡、人均用水量97m³\/人/);
assert.match(policyParagraph, /对标结论分别为碳排放强度预计达到参考目标、能耗强度预计达到参考目标、人均用水量预计未达到参考目标/);

if (process.env.CCAGENT_ENERGY_EXPORT_VERIFICATION_DIR) {
  const dir = process.env.CCAGENT_ENERGY_EXPORT_VERIFICATION_DIR;
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "proposal-blank.docx"), blankWord.bytes);
  await writeFile(path.join(dir, "proposal-policy.docx"), filledWord.bytes);
  await writeFile(path.join(dir, "proposal-policy-comparison.docx"), comparisonWord.bytes);
  await writeFile(path.join(dir, "proposal-inline-edits.docx"), exportDocx.bytes);
}
console.log("修订版正文与 Word 空白导出的段落、表格一致，项目导出通过十五五考核指标、计量单位和金额精度核验。");
