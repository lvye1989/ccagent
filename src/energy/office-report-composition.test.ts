import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { energyReportComposeTool } from "../tools/energyReportComposeTool.js";
import type { ToolContext } from "../tools/Tool.js";
import { parseEnergyXml, WORD_NS, wordParagraphText } from "./sourceDocuments.js";
import type { EnergyAsk } from "./agent.js";
import { readReportPreflightLog, ReportPreflightError } from "./report-checklist.js";
import { EnergyWorkbench } from "./workbench.js";
import { energyWorkspaceFolder } from "./office-workbench-input.js";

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

test("a parameter change reuses unaffected rendered blocks and project narrative across workbench instances", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-energy-incremental-"));
  hooks.after(() => rm(root, { recursive: true, force: true }));
  const account = path.join(root, "account"), workspace = path.join(root, "workspace");
  const create = () => new EnergyWorkbench(account, workspace, path.resolve("web"));
  let bench = create();
  const fields = [
    { id: "projectName", value: "青石实验校区节能改造" }, { id: "baselineYear", value: "2025" },
    { id: "facilityUse", value: "学校" }, { id: "waterM3", value: "4200" }, { id: "waterTargetPct", value: "3" },
    { id: "lightingIssue", value: "走廊在无人时段仍持续照明" },
  ];
  const calls: string[] = [];
  let active = 0, wave = 0, rejected = false;
  let firstFingerprint: string | undefined;
  const ask: EnergyAsk = async (_, input) => {
    const { paragraphs: [target], anchorFingerprint } = input as { paragraphs: [{ id: string; text: string }]; anchorFingerprint: string };
    firstFingerprint ??= anchorFingerprint;
    calls.push(target.id);
    wave = Math.max(wave, ++active);
    await new Promise(resolve => setTimeout(resolve, 20));
    active--;
    if (target.id !== "p141") return { paragraphs: [], missing: [] };
    if (!rejected) {
      rejected = true;
      return { paragraphs: [{ id: target.id, text: target.text + "另有99999盏灯需要更换。" }], missing: [] };
    }
    return { paragraphs: [{ id: target.id, text: target.text + "可按走廊的实际使用时段分区控制。" }], missing: [] };
  };
  const first = await bench.composeReport({ operation: "compose", fields, narrative: true, buildingType: "education" }, { ...context, ask });
  assert.equal(first.status, "completed");
  assert.equal(first.anchorFingerprint, firstFingerprint);
  assert(wave > 1);
  assert.equal(calls.filter(id => id === "p141").length, 2);
  const previous = documentText((await bench.exportComposedReport(first.id, context.signal)).bytes);
  assert.match(previous, /走廊在无人时段仍持续照明/u);
  assert.match(previous, /可按走廊的实际使用时段分区控制/u);
  assert.match(previous, /施工窗口按校历/u);
  assert.doesNotMatch(previous, /99999/u);
  assert.match(previous, /126\s*m³/u);

  bench = create();
  calls.length = 0;
  const next = await bench.composeReport({ operation: "compose", fields: [{ id: "waterTargetPct", value: "4" }],
    narrative: true, buildingType: "education" }, { ...context, ask });
  assert.equal(next.status, "completed");
  assert.notEqual(next.anchorFingerprint, first.anchorFingerprint);
  assert(next.compilation.rebuilt.includes("p217"));
  assert(next.compilation.rebuilt.some(id => /^t\d/u.test(id)));
  assert(next.compilation.reused > next.compilation.rebuilt.length);
  assert(!next.compilation.rebuilt.includes("p141"));
  assert(!calls.includes("p141"));
  const updated = documentText((await bench.exportComposedReport(next.id, context.signal)).bytes);
  const issueLine = (text: string) => text.split("\n").find(line => line.includes("走廊在无人时段仍持续照明"));
  assert.equal(issueLine(updated), issueLine(previous));
  assert.match(updated, /168\s*m³/u);
  assert.doesNotMatch(updated, /126\s*m³/u);
  const archived = await bench.composeReport({ operation: "anchors", reportId: first.id, factIds: ["waterTargetPct"] }, context);
  assert.equal(archived.status, "anchors");
  assert.equal(archived.facts[0]?.value, "3");
  const current = await bench.composeReport({ operation: "anchors", factIds: ["waterTargetPct"] }, context);
  assert.equal(current.status, "anchors");
  assert.equal(current.facts[0]?.value, "4");

  await assert.rejects(bench.composeReport({ operation: "compose", mode: "formal", fields: [{ id: "projectName", value: "" }] }, context),
    (error: unknown) => error instanceof ReportPreflightError && error.validation.missing.some(issue => issue.itemId === "projectName"));
  const log = await readReportPreflightLog(path.join(energyWorkspaceFolder(account, workspace), "report-composition", "preflight.json"));
  assert(log.some(entry => entry.validation.warnings.some(issue => issue.itemId === "p141" && issue.code === "NARRATIVE_GROUNDING")));
  assert(log.some(entry => entry.quality === "formal" && entry.phase === "assembly" && !entry.validation.passed));
  assert(!log.some(entry => entry.quality === "formal" && entry.phase === "export"));
  hooks.diagnostic(`单参数刷新 ${next.elapsedMs}ms，复用 ${next.compilation.reused} 块，重编 ${next.compilation.rebuilt.length} 块`);
});

test("the selected task building defaults compose and legacy Word without supplying factual facility use", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-building-report-"));
  hooks.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace"), webRoot = path.resolve("web");
  const bench = new EnergyWorkbench(path.join(root, "account"), workspace, webRoot, undefined, undefined, "healthcare");
  const toolContext = { abortSignal: context.signal, composeEnergyReport: (request: Parameters<typeof bench.composeReport>[0]) =>
    bench.composeReport(request, context) } as ToolContext;
  const inspected = await bench.composeReport({ operation: "inspect" }, context);
  assert.ok(inspected.status === "inspected");
  assert.equal(inspected.declaredBuildingType, "healthcare");
  assert.equal(inspected.effectiveBuildingType, "healthcare");

  const drafted = await energyReportComposeTool.call({ operation: "compose", fields: [
    { id: "projectName", value: "北城区综合节能项目" }, { id: "healthcareBedCount", value: "120" },
  ] }, toolContext);
  assert.equal(drafted.isError, undefined, JSON.stringify(drafted.content));
  const result = JSON.parse(drafted.content as string);
  assert.equal(result.status, "completed");
  assert.equal(result.effectiveBuildingType, "healthcare");
  const word = documentText((await bench.exportComposedReport(result.id, context.signal)).bytes);
  assert.match(word, /医疗建筑合同能源管理项目技术服务方案/u);
  assert.match(word, /实际开放床位数为120\s*张/u);
  assert.match(word, /医疗业务连续性/u);
  assert.doesNotMatch(word, /党政机关|DB41\/T 1960\.1|非办公时段|办公及会议设备/u);
  const anchors = await bench.composeReport({ operation: "anchors", reportId: result.id, factIds: ["facilityUse"] }, context);
  assert.ok(anchors.status === "anchors");
  assert.equal(anchors.facts[0]?.value, null);
  assert.equal((await bench.view()).state.values.facilityUse, undefined);

  const overridden = await bench.composeReport({ operation: "compose", buildingType: "education" }, context);
  assert.ok(overridden.status === "completed");
  assert.equal(overridden.effectiveBuildingType, "education");
  const school = documentText((await bench.exportComposedReport(overridden.id, context.signal)).bytes);
  assert.match(school, /施工窗口按校历/u);
  assert.doesNotMatch(school, /实际开放床位数为120张|医疗业务连续性/u);

  const saved = await bench.mutate("save", { revision: 0, confirm: true, values: { projectName: "北城区综合节能项目", healthcareBedCount: "120" } }, context);
  const direct = await bench.export("docx", context.signal, "proposal", false, "draft");
  assert.equal(direct.filename, "医疗建筑合同能源管理方案.docx");
  assert.match(documentText(direct.bytes), /实际开放床位数为120\s*张/u);
  assert.doesNotMatch(documentText(direct.bytes), /党政机关|DB41\/T 1960\.1/u);

  const requests: string[] = [];
  const ask: EnergyAsk = async (_prompt, input) => {
    requests.push((input as { request: string }).request);
    return { paragraphs: [], missing: [] };
  };
  await bench.mutate("chat", { revision: saved.state.revision, message: "请根据调研资料生成报告" }, { ...context, ask });
  assert(requests.some(request => /按医疗建筑参数包组织核验项/u.test(request)));
  const archived = (await bench.databaseProjects(context, true)).items.find(item => item.name.includes("医疗建筑合同能源管理方案"));
  assert(archived);
  assert.match(documentText((await bench.libraryAsset(archived.id, "original", true)).bytes), /医疗业务连续性/u);
  assert.equal((await bench.view()).state.values.facilityUse, undefined);
});

test("a recognized factual conflict or office-only benchmark blocks a formal typed report and leaves draft evidence intact", async hooks => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-building-scoped-report-"));
  hooks.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace"), webRoot = path.resolve("web"), account = path.join(root, "account");
  const school = new EnergyWorkbench(account, workspace, webRoot, undefined, undefined, "education");
  const values = { projectName: "北城区综合节能项目", facilityUse: "医院", applicableBenchmark: "DB41/T 1960.1—2020" };
  const fields = Object.entries(values).map(([id, value]) => ({ id, value }));
  const check = await school.composeReport({ operation: "preflight", fields }, context);
  assert.ok(check.status === "preflight");
  const conflicts = check.missing.filter(issue => issue.code.startsWith("BUILDING_"));
  assert.deepEqual(conflicts.map(issue => [issue.code, issue.itemId]), [
    ["BUILDING_TYPE_CONFLICT", "facilityUse"], ["BUILDING_BENCHMARK_CONFLICT", "applicableBenchmark"],
  ]);
  assert(!check.missing.some(issue => /^(?:TABLE_|NUMBER_ORDER|REFERENCE_)/u.test(issue.code)));
  const draft = await school.composeReport({ operation: "compose", fields }, context);
  assert.ok(draft.status === "completed");
  assert.equal(draft.preflight.passed, false);
  const body = documentText((await school.exportComposedReport(draft.id, context.signal)).bytes);
  assert.match(body, /主要功能为医院/u);
  assert.match(body, /报告参数包与调研登记的建筑用途不一致/u);
  assert.match(body, /登记的党政机关定额与报告参数包不适用/u);
  const anchors = await school.composeReport({ operation: "anchors", reportId: draft.id, factIds: ["facilityUse", "applicableBenchmark"] }, context);
  assert.ok(anchors.status === "anchors");
  assert.deepEqual(Object.fromEntries(anchors.facts.map(fact => [fact.id, fact.value])), {
    facilityUse: values.facilityUse, applicableBenchmark: values.applicableBenchmark,
  });
  const rejectsConflict = (error: unknown) => error instanceof ReportPreflightError && conflicts.every(issue =>
    error.validation.missing.some(rejected => rejected.code === issue.code));
  await assert.rejects(school.composeReport({ operation: "compose", mode: "formal" }, context), rejectsConflict);
  await school.mutate("save", { revision: 0, confirm: true, values }, context);
  await assert.rejects(school.export("docx", context.signal, "proposal", false, "formal"), rejectsConflict);

  const unavailable = new EnergyWorkbench(account, workspace, webRoot, undefined, undefined, "future-type");
  const inferred = await unavailable.composeReport({ operation: "inspect" }, context);
  assert.ok(inferred.status === "inspected");
  assert.equal(inferred.declaredBuildingType, "future-type");
  assert.equal(inferred.effectiveBuildingType, "healthcare");
  assert.equal((await unavailable.view()).state.values.facilityUse, "医院");
});
