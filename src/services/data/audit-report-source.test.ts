import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strToU8, zipSync } from "fflate";
import { LocalMineruError, prepareLocalMineru, runLocalMineru } from "../../energy/local-mineru.js";
import { extractAuditReportFields } from "./audit-report-fields.js";
import { parseAuditReport, readMineruReportArchive } from "./audit-report-source.js";

test("keeps cover-only labeled audit facts and preserves page and line evidence", async () => {
  const cover = ["<!-- Page 1 -->", "# 经济用能审计报告", "# 审计项目名称：办公楼改造", "# 被审计单位：机关事务中心",
    "<!-- Page 2 -->", "# 封页信息", "地址：建设路 8 号", "审计机构：独立评估所", "报告日期：2026年12月1日",
    "# 附录 人员名单", "地址：不属于项目的地址"].join("\n");
  const report = await parseAuditReport({ filename: "report.md", bytes: Buffer.from(cover) });
  const result = await extractAuditReportFields(report.sections, async () => ({ facts: [] }));
  assert.deepEqual(Object.fromEntries(result.accepted.map(field => [field.fieldId, [field.value, field.evidence?.page, field.evidence?.startLine]])), {
    projectName: ["办公楼改造", 1, 3], projectAddress: ["建设路 8 号", 2, 7], owner: ["机关事务中心", 1, 4],
  });
  assert.deepEqual(result.review, []);
});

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

test("keeps all relevant pages beyond 72 excerpts and 160k characters, and sends late conflicts to review", async () => {
  const pages = Array.from({ length: 95 }, (_, index) => index + 1);
  const lines = ["# 项目概况"];
  for (const page of pages) {
    lines.push("<!-- Page " + page + " -->", page === 95 ? "建筑面积 6100 ㎡" : "建筑面积 5000 ㎡",
      "现场核查记录第" + page + "号。" + "核对建筑图纸与分栋使用范围。".repeat(page === 1 ? 400 : 140));
  }
  const conflictLine = lines.indexOf("建筑面积 6100 ㎡") + 1;
  const expected = lines.slice(1).filter(line => !line.startsWith("<!--")).join("");
  lines.push("<!-- Page 96 -->", "# 空调系统", "两台风冷冷水机组", "# 节能潜力", "年节能 5,000 kWh",
    "# 附录 人员名单", "建筑面积 9999 ㎡", "与审计无关的名单");
  const { sections, warnings } = await markdown(lines);
  const overview = sections.filter(s => s.topic === "overview");
  assert.deepEqual(overview.filter(s => s.text.includes("建筑面积")).map(s => s.page), pages);
  assert.ok(expected.length > 160_000);
  assert.equal(overview.map(s => s.text).join("").replaceAll("\n", ""), expected);
  assert.equal(new Set(sections.map(s => s.id)).size, sections.length);
  assert.ok(sections.every(s => s.text.length <= 4800 && !/名单|9999/u.test(s.text)));
  assert.ok(sections.some(s => s.topic === "hvac"));
  assert.ok(sections.some(s => s.topic === "potential"));
  assert.doesNotMatch(warnings.join(" "), /限额/u);

  const visited = new Set<number>();
  const result = await extractAuditReportFields(sections, async (_instructions, payload) => {
    const batch = payload as { sections: { id: string; text: string; page: number }[]; fields: { id: string }[] };
    if (!batch.fields.some(field => field.id === "buildingArea")) return { facts: [] };
    return { facts: batch.sections.flatMap(({ id, text, page }) => {
      const match = /建筑面积 (\d+) ㎡/u.exec(text);
      if (!match) return [];
      visited.add(page);
      return [{ chunkId: id, fieldId: "buildingArea", value: match[1], unit: "㎡", quote: match[0],
        confidence: page === 94 ? 1 : .95 }];
    }) };
  });
  assert.deepEqual(visited, new Set(pages));
  assert.deepEqual(result.accepted, []);
  assert.deepEqual(result.review.map(f => f.value).sort(), ["5000", "6100"]);
  assert.ok(result.review.every(f => f.fieldId === "buildingArea" && f.reviewable));
  assert.equal(result.review.find(f => f.value === "5000")?.evidence?.page, 94);
  const conflict = result.review.find(f => f.value === "6100")!.evidence;
  assert.equal(conflict?.page, 95);
  assert.equal(conflict?.startLine, conflictLine);
  assert.equal(conflict?.quote, lines[conflictLine - 1]);
});

test("prioritizes survey values late in long reports and keeps page anchors in an untitled attachment", async () => {
  const lines = ["# 审计报告", "# 照明系统",
    ...Array.from({ length: 2000 }, (_, index) => `设备编号 ${index + 1}，经现场检查运行正常，定期保养记录完整，无其它说明。`),
    "<!-- Page 218 -->", "照明灯具总数 820 盏", "# 附录 C", "<!-- Page 260 -->", "| 数据项 | 填写值 | 单位 |", "| --- | --- | --- |", "| 电网二氧化碳排放因子 | 0.5306 | kgCO₂/kWh |",
    "# 人员名单", "建筑面积 2000 m²", "与正文无关的名单数据"];
  const result = await markdown(lines);
  assert.equal(result.sections.find(section => section.text.includes("照明灯具总数 820 盏"))?.page, 218);
  assert.equal(result.sections.find(section => section.text.includes("电网二氧化碳排放因子"))?.page, 260);
  assert.ok(result.sections.every(section => !section.text.includes("名单")));
});

test("extracts documented negative rainwater net coefficients while rejecting a negative maintenance cost", async () => {
  const values = [
    { fieldId: "rainNetEnergySavingKwhPerM3", value: "−0.2", unit: "kWh/m³", quote: "雨水回用净节能系数 −0.2 kWh/m³" },
    { fieldId: "rainNetCarbonReductionKgCo2ePerM3", value: "-0.4", unit: "kgCO₂e/m³", quote: "雨水回用净减碳系数 -0.4 kgCO₂e/m³" },
    { fieldId: "rainAnnualFixedOperatingCost", value: "-10", unit: "元/年", quote: "雨水系统年固定新增运维费 -10 元/年" },
  ];
  const { sections } = await markdown(["# 雨水回用", ...values.map(({ quote }) => quote)]);
  const result = await extractAuditReportFields(sections, async (_instructions, payload) => {
    const batch = payload as { sections: { id: string; text: string }[]; fields: { id: string }[] };
    return { facts: batch.sections.flatMap(chunk => values.filter(({ fieldId, quote }) =>
      batch.fields.some(field => field.id === fieldId) && chunk.text.includes(quote),
    ).map(fact => ({ ...fact, chunkId: chunk.id, confidence: 0.98 }))) };
  });
  assert.deepEqual(Object.fromEntries(result.accepted.map(({ fieldId, value }) => [fieldId, value])), {
    rainNetEnergySavingKwhPerM3: "-0.2", rainNetCarbonReductionKgCo2ePerM3: "-0.4",
  });
  const cost = result.review.find(({ fieldId }) => fieldId === "rainAnnualFixedOperatingCost");
  assert.equal(cost?.reviewable, false);
  assert.match(cost?.reasons.join(" ") ?? "", /低于允许下限 0/u);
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

test("runs MinerU offline over every audit page and uses the returned ZIP", async () => {
  const bytes = Buffer.from("%PDF-1.7\nsource bytes");
  let temporary = "";
  const result = await parseAuditReport({ filename: "能源审计报告.pdf", bytes }, async (command, args, options) => {
    temporary = String(options.cwd);
    assert.ok(command);
    const tier = process.env.CCAGENT_MINERU_TIER?.trim().toLowerCase() === "standard" ? "standard" : "basic";
    assert.deepEqual(args, ["parse", path.join(temporary, "report.pdf"), "-o", path.join(temporary, "parsed.zip"), "--format", "zip", "--tier", tier, "--pages", "all"]);
    assert.equal(options.timeout, 600_000);
    assert.equal(options.env?.HF_HUB_OFFLINE, "1");
    assert.equal(options.env?.MINERU_API_URL, undefined);
    assert.deepEqual(await readFile(args[1]!), bytes);
    const structured = { pages: [{ page_idx: 10, blocks: [
      { type: "paragraph_title", level: 2, content: "用水统计" },
      { type: "table", html: "<table><tr><td>基准年用水量</td><td>900 m³</td></tr></table>" },
    ] }] };
    await writeFile(args[3]!, zipSync({ "structured_content.json": strToU8(JSON.stringify(structured)) }));
  });
  assert.equal(result.parser, "mineru");
  assert.equal(result.sections[0]?.page, 11);
  assert.match(result.sections[0]?.text ?? "", /<td>900 m³<\/td>/u);
  await assert.rejects(access(temporary), { code: "ENOENT" });
});

test("uses the managed MinerU installation on Windows and honors explicit runtime and model paths", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "ccagent-mineru-test-"));
  try {
    const managed = path.join(directory, "CCAGENT", "mineru");
    const binary = path.join(managed, "venv", "Scripts", "mineru-kit.exe");
    const environment = { LOCALAPPDATA: directory, MINERU_HOME: path.join(directory, "fallback"), MINERU_API_URL: "example.invalid" };
    const fallback = await prepareLocalMineru(directory, undefined, environment);
    assert.equal(fallback.command, "mineru-kit");
    await mkdir(path.dirname(binary), { recursive: true });
    await writeFile(binary, "fixture");
    const managedLaunch = await prepareLocalMineru(directory, undefined, environment);
    if (process.platform === "win32") {
      assert.equal(managedLaunch.command, binary);
      assert.deepEqual(JSON.parse(await readFile(managedLaunch.options.env.MINERU_CONFIG!, "utf8")).model,
        { source: "local", base_dir: path.join(managed, "models"), small_backend: "onnx", onnx_device: "cpu" });
    }
    const explicitBinary = path.join(directory, "custom", "mineru-kit.exe");
    const explicitModels = path.join(directory, "custom", "models");
    const explicit = await prepareLocalMineru(directory, undefined, { ...environment,
      CCAGENT_MINERU: explicitBinary, CCAGENT_MINERU_MODELS: explicitModels, CCAGENT_MINERU_TIER: "standard" });
    assert.equal(explicit.command, explicitBinary);
    assert.equal(explicit.tier, "standard");
    assert.equal(explicit.options.env.MINERU_API_URL, undefined);
    assert.equal(JSON.parse(await readFile(explicit.options.env.MINERU_CONFIG!, "utf8")).model.base_dir, explicitModels);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("classifies local launch failures, process errors and timeouts separately", async () => {
  await assert.rejects(runLocalMineru("ccagent-missing-mineru-test-executable", [], { timeout: 3000 }), error => error instanceof LocalMineruError && error.reason === "missing");
  await assert.rejects(runLocalMineru(process.execPath, ["-e", "process.exit(2)"], { timeout: 3000 }), error => error instanceof LocalMineruError && error.reason === "failed");
  await assert.rejects(runLocalMineru(process.execPath, ["-e", "setTimeout(()=>{},10000)"], { timeout: 80 }), error => error instanceof LocalMineruError && error.reason === "timeout");
});

test("refuses unsupported files and does not submit unrelated documents for extraction", async () => {
  const result = await markdown(["# 与能源审计无关的目录", "说明内容与主题无关。"]);
  assert.deepEqual(result.sections, []);
  assert.match(result.warnings.join(" "), /未定位/u);
  await assert.rejects(parseAuditReport({ filename: "empty.pdf", bytes: Buffer.from("not a PDF") }), /无法读取该 PDF/u);
  await assert.rejects(parseAuditReport({ filename: "report.csv", bytes: Buffer.from("水费,100") }), /PDF 或 Markdown/u);
});
