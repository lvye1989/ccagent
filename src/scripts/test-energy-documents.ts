import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { utils, write } from "xlsx";
import { exportEnergyProposal, extractEnergySource, rasterizeEnergyPdf } from "../energy/documents.js";
import { validateEnergyOutline } from "../energy/outline.js";
import { WORD_NS, parseEnergyXml, wordChildren } from "../energy/sourceDocuments.js";
import { officeTemplate } from "../energy/template.js";
import type { EnergyState, EnergyTemplate } from "../energy/types.js";

const template: EnergyTemplate = {
  ...officeTemplate,
  title: "办公楼合同能源管理方案",
  blocks: officeTemplate.blocks.map((block) => block.kind === "paragraph" && block.id === "p103" ? { ...block, formulas: ["measured"] } : block),
};
const state: EnergyState = {
  revision: 1, values: { projectName: "市政办公楼演示项目", historyYear1: "2023" }, edits: { p103: "实测数据用于核对基准年用电。\n复核原始账单。" },
  outline: validateEnergyOutline({
    added: [
      { id: "heading-00000000-0000-4000-a000-000000000001", after: "p92", level: 1, title: "补充审查" },
      { id: "heading-00000000-0000-4000-a000-000000000002", after: "p93", level: 2, title: "5.7 用能复核" },
      { id: "heading-00000000-0000-4000-a000-000000000003", after: "heading-00000000-0000-4000-a000-000000000002", level: 3, title: "现场核验" },
    ],
    removed: ["p97"],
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
  calculations: { measured: { label: "合计节电量", unit: "kWh", expression: "照明节电量＋变压器节电量", value: 2000, missing: [] } },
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
    assert.match(exportedText, /2\.2\.1\s+现场核验/);
    assert.doesNotMatch(exportedText, /建筑与设备现状/);
    assert.match(exportedText, /图\s*1\s*-\s*勘查记录[\s\S]*图\s*2\s*-\s*现场图片/);
  }
  assert.ok((await rasterizeEnergyPdf(pdf.bytes)).length);
  console.log("通过真实 DOC/PDF 生成、DOC/PDF 读取及 PDF 扫描页栅格化。");
}
