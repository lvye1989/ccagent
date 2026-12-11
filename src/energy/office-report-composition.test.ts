import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { parseEnergyXml, WORD_NS, wordParagraphText } from "./sourceDocuments.js";
import { EnergyWorkbench } from "./workbench.js";

const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

function documentText(bytes: Uint8Array): string {
  const document = parseEnergyXml(strFromU8(unzipSync(bytes)["word/document.xml"]!));
  return Array.from(document.getElementsByTagNameNS(WORD_NS, "p")).map(wordParagraphText).join("\n");
}

test("a published authoring template refreshes across accounts, while each report uses its own fields and formulas", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-energy-composition-"));
  const previousPlatformHome = process.env.CCAGENT_PLATFORM_HOME;
  process.env.CCAGENT_PLATFORM_HOME = path.join(root, "platform");
  hooks.after(async () => {
    if (previousPlatformHome === undefined) delete process.env.CCAGENT_PLATFORM_HOME;
    else process.env.CCAGENT_PLATFORM_HOME = previousPlatformHome;
    await rm(root, { recursive: true, force: true });
  });
  const workspace = path.join(root, "workspace");
  const webRoot = path.resolve("web");
  const administrator = new EnergyWorkbench(path.join(root, "administrator"), workspace, webRoot);
  const respondent = new EnergyWorkbench(path.join(root, "respondent"), workspace, webRoot);
  const otherWorkspace = new EnergyWorkbench(path.join(root, "respondent"), path.join(root, "other-workspace"), webRoot);
  const headingId = "heading-a4702ba2-a787-4995-85a6-8f47a9145861";
  const initial = await respondent.composeReport({ operation: "inspect" }, context);
  assert.equal(initial.status, "inspected");
  let offset: number | undefined = 0;
  let daytimeCoverageDefault: string | undefined;
  while (offset !== undefined && daytimeCoverageDefault === undefined) {
    const solar = await respondent.composeReport({ operation: "inspect", section: "3.2.4", offset }, context);
    assert.equal(solar.status, "inspected");
    daytimeCoverageDefault = solar.fields.find(field => field.id === "solarTargetDaytimeCoveragePct")?.defaultValue;
    offset = solar.nextOffset;
  }
  assert.equal(daytimeCoverageDefault, "78");
  const administrativeDraft = await administrator.mutate("save", {
    revision: 0, confirm: true, values: { projectName: "专用项目甲方内部名称", waterM3: "99999", waterTargetPct: "77" },
    outline: { added: [{ id: headingId, after: "p155", level: 3, title: "内部验收流程模板" }], removed: [] },
    edits: { p96: "专用项目甲方内部名称的费用底稿不纳入发布。", p155: [
      "节能改造摘要。节水率目标为", { field: "waterTargetPct" }, "%。", { field: "proposalEnergySavingsPct" },
    ] },
  }, context);
  await assert.rejects(administrator.publishReportTemplate(0, context), { code: "ENERGY_REVISION" });
  const published = await administrator.publishReportTemplate(administrativeDraft.state.revision, context);
  assert.notEqual(published.version, initial.templateVersion);
  const templateDirectory = path.join(process.env.CCAGENT_PLATFORM_HOME!, "energy-report-templates");
  const [legacyFile] = await readdir(templateDirectory);
  const publishedPath = path.join(templateDirectory, legacyFile!);
  const legacy = JSON.parse(await readFile(publishedPath, "utf8"));
  legacy.edits.p250 = ["保留现场核查。单台购置、运输、安装和试验调试基础费用预计为",
    { field: "transformerBaseUnitCost" }, "元/台。按项目预算分摊，本项投资预计为", { field: "transformerInvestmentUsed" }, "元。"];
  legacy.edits["t14-r6-c2-p0"] = "旧表3-3金额49200";
  legacy.edits["t15-r6-c6-p0"] = "旧表3-4金额49200";
  await writeFile(publishedPath, JSON.stringify(legacy));
  const publishedView = await respondent.composeReport({ operation: "inspect", section: headingId }, context);
  assert.equal(publishedView.status, "inspected");
  assert.equal(publishedView.templateVersion, published.version);
  assert.ok(publishedView.chapters.some(chapter => chapter.title.includes("内部验收流程模板")));
  const isolated = await otherWorkspace.composeReport({ operation: "inspect" }, context);
  assert.equal(isolated.status, "inspected");
  assert.equal(isolated.templateVersion, initial.templateVersion);

  const survey = await respondent.mutate("survey-save", {
    revision: 0, values: { projectName: "辉县市市委政府大院调研项目", baselineYear: "2025", waterM3: "4025", occupants: "1500",
      transformerInvestment: "46400" },
  }, context);
  assert.equal(survey.linkedValues.contractYears, "10");
  await assert.rejects(respondent.composeReport({
    operation: "set_fields", fields: [{ id: "proposalTargetWaterSaving", value: "655.99" }],
  }, context), { code: "ENERGY_REPORT_FIELD" });
  await respondent.composeReport({ operation: "set_fields", fields: [{ id: "waterTargetPct", value: "3%" }] }, context);
  const report = await respondent.composeReport({ operation: "compose" }, context);
  assert.equal(report.status, "completed");
  assert.equal(report.templateVersion, published.version);
  assert.ok(report.missingFields > 0);
  const firstContents = documentText((await respondent.exportComposedReport(report.id, context.signal)).bytes);
  assert.match(firstContents, /节能改造摘要。节水率目标为3%/u);
  assert.match(firstContents, /120\.75/u);
  assert.match(firstContents, /内部验收流程模板/u);
  assert.match(firstContents, /辉县市市委政府大院调研项目/u);
  assert.match(firstContents, /托管期限为待输入/u);
  assert.match(firstContents, /保留现场核查。变压器改造投资按核定含税总额计列，金额为46,?400(?:\.00)?元/u);
  assert.doesNotMatch(firstContents, /按项目预算分摊|旧表3-[34]金额/u);
  assert.equal(JSON.parse(await readFile(publishedPath, "utf8")).edits["t14-r6-c2-p0"], "旧表3-3金额49200");
  assert.doesNotMatch(firstContents, /专用项目甲方内部名称|99999/u);
  await assert.rejects(administrator.exportComposedReport(report.id, context.signal), { code: "ENERGY_REPORT_NOT_FOUND" });

  const revision = await administrator.mutate("save", {
    revision: administrativeDraft.state.revision, confirm: true,
    outline: { added: [{ id: headingId, after: "p155", level: 3, title: "更新后的验收模板" }], removed: [] },
  }, context);
  const nextTemplate = await administrator.publishReportTemplate(revision.state.revision, context);
  const nextReport = await respondent.composeReport({
    operation: "compose", fields: [{ id: "waterTargetPct", value: "4%" }],
  }, context);
  assert.equal(nextReport.status, "completed");
  assert.equal(nextReport.templateVersion, nextTemplate.version);
  assert.notEqual(nextReport.id, report.id);
  const newContents = documentText((await respondent.exportComposedReport(nextReport.id, context.signal)).bytes);
  assert.match(newContents, /节水率目标为4%/u);
  assert.match(newContents, /更新后的验收模板/u);
  assert.doesNotMatch(newContents, /120\.75/u);
  assert.deepEqual(await respondent.view(), survey);
  assert.equal(documentText((await respondent.exportComposedReport(report.id, context.signal)).bytes), firstContents);
});
