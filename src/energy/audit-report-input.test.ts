import assert from "node:assert/strict";
import { access, readFile, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { locateAuditReportSections, readAuditPdfMarkdown } from "./audit-report-input.js";

test("locates audit chapters past the contents and preserves both table formats", () => {
  const electricalTable = "| 设备 | 容量 (kVA) |\n| --- | --- |\n| 变压器 |  100";
  const waterTable = "<table><tr><td>项目</td><td>用量</td></tr>\n<tr><td>年用水</td><td>230</td></tr></table>";
  const sections = locateAuditReportSections([
    "# 某办公楼能源审计报告", "# 目 录", "# 4.1 供配电系统 ⋯⋯⋯ 27", "4.2 用水统计\t28", "",
    "# 第四章 主要用能设备", "# 4.1 供配电系统", "变压器有两台", "", electricalTable, "",
    "4.2 用水统计", "表4-1 年用水情况", waterTable, "",
    "第四节 统计口径", "以账单结算日期为准。", "# 第五章 附件", "此处是附录和联系信息。",
  ].join("\n"));
  assert.deepEqual(sections.map(({ kind }) => kind), ["electrical", "water", "equipment"]);
  assert.equal(sections[0]!.heading, "4.1 供配电系统");
  assert.ok(sections[0]!.markdown.includes(electricalTable));
  assert.ok(sections[0]!.markdown.includes("变压器有两台"));
  assert.ok(sections[1]!.markdown.includes(waterTable));
  assert.match(sections[2]!.markdown, /以账单结算日期为准/);
  assert.doesNotMatch(sections.map(({ markdown }) => markdown).join("\n"), /⋯|28|联系信息/);
});

test("selects a lone audit table with known provenance, excluding adjacent prose", () => {
  const table = "<table>\n<tr><td>照明年用电量</td><td>4100</td></tr>\n</table>";
  const markdown = ["表 4-2 照明用电统计", "", table, "", "以下为交易条款和联系方式。"].join("\n");
  assert.deepEqual(locateAuditReportSections(markdown), []);
  assert.deepEqual(locateAuditReportSections(markdown, { knownAudit: true }), [
    { heading: "表 4-2 照明用电统计", kind: "lighting", markdown: `表 4-2 照明用电统计\n\n${table}` },
  ]);
});

test("keeps general files intact and identifies unlabeled reports by multiple strong topics", () => {
  const general = "## 项目概况\n项目位于青岛。\n## 其他说明\n详见项目申请书。";
  assert.deepEqual(locateAuditReportSections(general), []);
  const unlabeledAudit = [
    "供配电系统", "采用两台变压器交替运行。", "用水情况", "全年用水 430 m³。", "照明系统", "走廊使用 LED 灯。",
  ].join("\n\n");
  assert.deepEqual(locateAuditReportSections(unlabeledAudit).map(({ kind }) => kind), ["electrical", "water", "lighting"]);
});

test("runs isolated local MinerU over every page and cleans temporary files", async () => {
  const bytes = Buffer.from("%PDF-1.7\nsource bytes");
  const signal = new AbortController().signal;
  let directory = "";
  const markdown = await readAuditPdfMarkdown(bytes, signal, async (command, args, options) => {
    directory = String(options.cwd);
    assert.ok(command);
    assert.deepEqual(args, ["parse", path.join(directory, "report.pdf"), "-o", path.join(directory, "report.md"), "--tier",
      process.env.CCAGENT_MINERU_TIER?.trim().toLowerCase() === "standard" ? "standard" : "basic", "--pages", "all"]);
    assert.equal(options.signal, signal);
    assert.equal(options.timeout, 600_000);
    assert.equal(options.env?.MINERU_API_URL, undefined);
    assert.equal(options.env?.MINERU_MODEL_SOURCE, "local");
    assert.equal(options.env?.MINERU_TELEMETRY_DISABLED, "1");
    assert.equal(options.env?.HF_HUB_OFFLINE, "1");
    assert.equal(JSON.parse(await readFile(options.env!.MINERU_CONFIG!, "utf8")).model.source, "local");
    assert.deepEqual(await readFile(args[1]!), bytes);
    await writeFile(args[3]!, "\n## 用水统计\n\n<table><tr><td>350</td></tr></table>\n");
  });
  assert.equal(markdown, "## 用水统计\n\n<table><tr><td>350</td></tr></table>");
  await assert.rejects(access(directory), { code: "ENOENT" });
});

test("falls back after parser failures or unusable output and propagates caller cancellation", async () => {
  const bytes = Buffer.from("%PDF-1.7\nsource bytes");
  const controller = new AbortController();
  let parsed = false;
  assert.equal(await readAuditPdfMarkdown(Buffer.from("other"), controller.signal, async () => { parsed = true; }), undefined);
  assert.equal(parsed, false);
  assert.equal(await readAuditPdfMarkdown(bytes, controller.signal, async () => { throw new Error("backend unavailable"); }), undefined);
  assert.equal(await readAuditPdfMarkdown(bytes, controller.signal, async (_command, args) => {
    await writeFile(args[3]!, "overwrite");
    await truncate(args[3]!, 8 * 1024 * 1024 + 1);
  }), undefined);
  await assert.rejects(readAuditPdfMarkdown(bytes, controller.signal, async () => { controller.abort(); }), { name: "AbortError" });
});
