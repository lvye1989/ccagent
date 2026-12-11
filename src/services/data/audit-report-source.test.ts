import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { parseAuditReport, readMineruReportArchive } from "./audit-report-source.js";

async function markdown(lines: string[]) {
  return parseAuditReport({ filename: "审计报告.md", bytes: Buffer.from(lines.join("\n")) });
}

test("locates audit headings using the contents while excluding index entries and unrelated appendices", async () => {
  const lines = [
    "# 某项目能源审计报告", "签章编号 01234", "# 目 录", "1. 供配电情况······4", "2. 灯具与控制…… 6", "3. 用水  7",
    "1. 供配电情况", "| 设备 | 额定容量 | 实际负载 |", "|:---|---:|---:|", "| 变压器 | 200 kVA | 100 kVA |",
    "灯具与控制", "现场安装灯具 400 盏", "<!-- Page 7 -->", "发现 20 盏需要更换", "# 用水", "自来水消费 175 m³",
    "# 附录", "不在能耗正文中出现的内部编码 0012003",
  ];
  const result = await markdown(lines);
  assert.equal(result.parser, "markdown");
  assert.deepEqual(result.sections.map(({ topic, startLine, endLine, page }) => ({ topic, startLine, endLine, page })), [
    { topic: "power", startLine: 7, endLine: 10, page: undefined },
    { topic: "lighting", startLine: 11, endLine: 12, page: undefined },
    { topic: "lighting", startLine: 14, endLine: 14, page: 7 },
    { topic: "water", startLine: 15, endLine: 16, page: 7 },
  ]);
  for (const section of result.sections) {
    assert.equal(section.text, lines.slice(section.startLine - 1, section.endLine).join("\n"));
    assert.doesNotMatch(section.text, /内部编码|···|……|签章/u);
  }
  assert.match(result.sections[0]!.text, /\| 变压器 \| 200 kVA \| 100 kVA \|/u);
});

test("bounds long topic excerpts and retains another topic with useful text", async () => {
  const lines = ["# 建筑概况", "地上建筑面积 2,000 m²", "# 能源消费情况", "能源消费量 100 tce", "# 照明系统",
    ...Array.from({ length: 1600 }, (_, index) => `照明设备检修记录第 ${index + 1} 条，设备当年维护检查正常，后续安排继续运行。`),
    "# 空调系统", "两台风冷冷水机组", "# 节能潜力", "年节能 5,000 kWh",
    "# 人员名单", ...Array.from({ length: 300 }, () => "与审计无关的名单"),
  ];
  const result = await markdown(lines);
  assert.ok(result.sections.every(({ text }) => text.length <= 4800 && !text.includes("名单")));
  assert.ok(result.sections.filter(({ topic }) => topic === "lighting").reduce((sum, section) => sum + section.text.length, 0) <= 14000);
  assert.ok(result.sections.some(section => section.topic === "hvac"));
  assert.ok(result.sections.some(section => section.topic === "potential"));
  assert.match(result.warnings.join(" "), /限额/u);
});

test("uses MinerU structured page numbering and tolerates Markdown-only output", () => {
  const structured = {
    pages: [{ page_idx: 10, blocks: [
      { type: "header", content: "某公司内部" },
      { type: "paragraph_title", level: 2, content: "供配电系统" },
      { type: "table", blocks: [
        { type: "table_caption", content: "表 1 配电系统" },
        { type: "table_body", html: "<table><tr><td>变压器容量</td><td>200 kVA</td></tr><tr><td>实际负载</td><td>100 kVA</td></tr></table>" },
      ] },
    ] }, { page_idx: 13, blocks: [{ type: "text", content: "另一处变压器正在检修。" }] }],
  };
  const pages = readMineruReportArchive(zipSync({ "structured_content.json": strToU8(JSON.stringify(structured)) }));
  assert.deepEqual(pages.map(page => page.page), [11, 14]);
  assert.match(pages[0]!.text, /^## 供配电系统/u);
  assert.match(pages[0]!.text, /表 1 配电系统\n<table>/u);
  assert.match(pages[0]!.text, /<td>变压器容量<\/td><td>200 kVA<\/td>/u);
  assert.doesNotMatch(pages[0]!.text, /某公司内部/u);
  const text = "## 用水\n|类型|水量|\n|---|---|\n|全年|700 m³|";
  assert.deepEqual(readMineruReportArchive(zipSync({ "markdown.md": strToU8(text) })), [{ text }]);
});

test("refuses unsupported files and does not submit unrelated documents for extraction", async () => {
  const result = await markdown(["# 与能源审计无关的目录", "说明内容与主题无关。"]);
  assert.deepEqual(result.sections, []);
  assert.match(result.warnings.join(" "), /未定位/u);
  await assert.rejects(parseAuditReport({ filename: "empty.pdf", bytes: Buffer.from("not a PDF") }), /无法读取该 PDF/u);
  await assert.rejects(parseAuditReport({ filename: "report.csv", bytes: Buffer.from("水费,100") }), /PDF 或 Markdown/u);
});
