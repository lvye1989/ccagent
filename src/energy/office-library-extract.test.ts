import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { strToU8, zipSync } from "fflate";
import { utils, write } from "xlsx";
import { extractOfficeSurveyFacts } from "./agent.js";
import { extractOfficeLibraryDocument } from "./office-library-extract.js";
import { WORD_NS } from "./sourceDocuments.js";

const signal = new AbortController().signal;
const p = (description: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${description}</w:t></w:r></w:p>`;
const table = (...rows: string[][]) => `<w:tbl>${rows.map(row =>
  `<w:tr>${row.map(value => `<w:tc>${p(value)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;

test("archives DOCX tables under the original caption and prose under actual Word paragraph positions", async () => {
  const content = [
    p("第三章 计量核查", "Heading1"),
    p(""),
    p("检查变压器计量边界。"),
    p("表 A-1 年度台账", "Caption"),
    table(["项目", "取数值"], ["实测用水量", "550 m³"], ["管线|回用", "2 套"]),
    table(["设备", "计量值"], ["回水泵", "365 kWh"]),
  ].join("");
  const bytes = zipSync({ "word/document.xml": strToU8(`<w:document xmlns:w="${WORD_NS}"><w:body>${content}</w:body></w:document>`) });
  const { sections } = await extractOfficeLibraryDocument({ name: "技术台账.docx", bytes }, signal);
  assert.equal(sections[0]!.markdown, "# 第三章 计量核查");
  assert.equal(sections[1]!.locator, "第三章 计量核查 · 正文第 3 段");
  assert.deepEqual(sections.map(({ page }) => page), Array(sections.length).fill(undefined));
  const cited = sections.find(({ locator }) => locator === "表 A-1");
  assert.match(cited!.text, /实测用水量\t550 m³/u);
  assert.match(cited!.markdown!, /\| 项目 \| 取数值 \|\n\| --- \| --- \|/u);
  assert(cited!.markdown!.includes("管线\\|回用"));
  assert(sections.some(({ locator, text }) => locator === "正文第 2 张表" && text.includes("回水泵")));
});

test("keeps a structured DOCX survey row indexable when a source note spans paragraphs and tabs", async () => {
  const cells = ["年有效雨水回用量", "550", "m³"].map(value => `<w:tc>${p(value)}</w:tc>`);
  const notes = `${p("实测台账")}<w:p><w:r><w:t>表3-2</w:t><w:tab/><w:t>记录</w:t></w:r></w:p>`;
  const row = `<w:tbl><w:tr>${cells.join("")}<w:tc>${notes}</w:tc><w:tc>${p("rainEffectiveReuseM3")}</w:tc></w:tr></w:tbl>`;
  const bytes = zipSync({ "word/document.xml": strToU8(`<w:document xmlns:w="${WORD_NS}"><w:body>${row}</w:body></w:document>`) });
  const { sections: [section] } = await extractOfficeLibraryDocument({ name: "调研报告.docx", bytes }, signal);
  const { facts } = extractOfficeSurveyFacts(section!.text, [{
    id: "rainEffectiveReuseM3", label: "年有效雨水回用量", unit: "m³", classification: "input",
  }]);
  assert.deepEqual(facts, [{ field: "rainEffectiveReuseM3", value: "550", reference: "实测台账 / 表3-2 记录" }]);
  assert(section!.markdown!.includes("实测台账<br>表3-2\t记录"));
});

test("retains spreadsheet location, displayed figures and formulas in the Markdown copy", async () => {
  const workbook = utils.book_new();
  const sheet = utils.aoa_to_sheet([["年电量", "计量值"], [], ["核定基准年", { t: "n", v: 600, f: "SUM(B4:B5)" }], ["十月", 250], ["十一月", 350]]);
  utils.book_append_sheet(workbook, sheet, "实测台账");
  const bytes = new Uint8Array(write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
  const { sections } = await extractOfficeLibraryDocument({ name: "历史用电.xlsx", bytes }, signal);
  assert.equal(sections[1]!.locator, "工作表「实测台账」· 第 3 行");
  assert.equal(sections[1]!.text, "核定基准年\t600 公式 =SUM(B4:B5)");
  assert.match(sections[1]!.markdown!, /\| A \| B \|/u);
  assert.match(sections[1]!.markdown!, /\| 核定基准年 \| 600 公式 =SUM\(B4:B5\) \|/u);
});

test("reads exact Markdown lines and handles quoted comma-separated cells", async () => {
  const notes = await extractOfficeLibraryDocument({
    name: "核对.md", bytes: strToU8("# 一、给水\n基准用水量 550 m³\n\n# 二、用电\n分表独立安装。\n"),
  }, signal);
  assert.deepEqual(notes.sections.map(({ locator, text }) => [locator, text]), [
    ["第 1–2 行", "# 一、给水\n基准用水量 550 m³"], ["第 4–5 行", "# 二、用电\n分表独立安装。"],
  ]);
  const csv = await extractOfficeLibraryDocument({
    name: "计量.csv", bytes: strToU8('电表号,用量\r\n"序号A,总表",000650\r\n'),
  }, signal);
  assert.equal(csv.sections[1]!.locator, "第 2 行");
  assert.equal(csv.sections[1]!.text, "序号A,总表\t000650");
});

function physicalPagePdf(): Uint8Array {
  const stream = (line: string) => line ? `BT /F1 12 Tf 18 100 Td (${line}) Tj ET` : "";
  const contents = [stream("FIRST PHYSICAL PAGE"), "", stream("THIRD PHYSICAL PAGE")].map(text =>
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`);
  const pdfObjects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>",
    ...[6, 7, 8].map(id => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 140] /Resources << /Font << /F1 9 0 R >> >> /Contents ${id} 0 R >>`),
    ...contents,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const offsets: number[] = [];
  let pdf = "%PDF-1.4\n";
  for (const [index, object] of pdfObjects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${pdfObjects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${pdfObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

test("preserves physical PDF page numbers when a blank page requires targeted OCR", { timeout: 90_000 }, async t => {
  try { execFileSync(process.env.CCAGENT_PDFTOPPM || "pdftoppm", ["-v"], { stdio: "ignore", windowsHide: true }); }
  catch { t.skip("Poppler is required for targeted PDF image extraction"); return; }
  const input = { bytes: physicalPagePdf(), name: "计量报告.pdf" };
  const original = await extractOfficeLibraryDocument(input, signal);
  assert.deepEqual(original.sections.map(({ locator, page }) => [locator, page]), [["第 1 页", 1], ["第 3 页", 3]]);
  assert.match(original.sections[1]!.text, /THIRD PHYSICAL PAGE/u);
  let calls = 0;
  const recognized = await extractOfficeLibraryDocument(input, signal, { async ocr(images, _, extension) {
    calls++;
    assert.equal(images.length, 1);
    assert.equal(extension, ".png");
    return ["扫描资料 第二页有效回用水量 25 m³"];
  } });
  assert.equal(calls, 1);
  assert.deepEqual(recognized.sections.map(({ page }) => page), [1, 2, 3]);
  assert.match(recognized.sections[1]!.text, /有效回用水量 25 m³/u);
  assert(recognized.warnings?.some(value => value.includes("第 2 页")));
});

test("returns a preserved-asset warning for untranscribed media and OCR on image uploads", async () => {
  const media = strToU8("test bytes");
  const audio = await extractOfficeLibraryDocument({ name: "现场录音.wav", bytes: media }, signal);
  assert.deepEqual(audio.sections, []);
  assert.match(audio.warnings![0]!, /已保留音频原件/);
  const picture = await extractOfficeLibraryDocument({ name: "铭牌.jpeg", bytes: media }, signal, {
    async ocr(images, observedSignal, extension) {
      assert.deepEqual(images, [media]);
      assert.equal(observedSignal, signal);
      assert.equal(extension, ".jpg");
      return ["回水阀 DN50"];
    },
  });
  assert.equal(picture.sections[0]!.locator, "原图 · 识别文字");
  assert.equal(picture.sections[0]!.text, "回水阀 DN50");
});
