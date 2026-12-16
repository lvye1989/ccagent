import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { EnergyAsk } from "./agent.js";
import { officeLibraryId } from "./office-library.js";
import { parseEnergyXml, WORD_NS } from "./sourceDocuments.js";
import { EnergyWorkbench } from "./workbench.js";

const attachments = { name: "办公楼雨水回用调研.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
const temporary = { name: "未归档的现场调研.txt", mimeType: "text/plain", text: "照明改造投资：36000 元" };
const title = "数据检索流程验证办公楼";
const tableNumber = "表 3-2";
const archiveOnlyFact = "已核验的雨水计量台账由运维组按月归档。";
const selectedParagraphs = new Map([["p92", "p117"], ["p166", "p170"], ["p182", "p217"], ["p272", "p275"]]);
const reportCommand = "请根据调研资料生成报告";
const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

type DraftPrompt = {
  chapter: { id: string; title: string };
  paragraphs: { id: string; text: string }[];
  reference: { id: string; text: string }[];
  fields: { id: string; value: string | number }[];
  documents: { name: string; text: string; grade: string }[];
  archive: { marker: string; name: string; locator: string; text: string }[];
};

function structuredSurvey() {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const rows = [
    ["数据项", "填写值", "单位", "数据来源", "字段编号"],
    ["项目名称", title, "", "项目资料", "projectName"],
    ["基准年用水量", "1400", "m³", "基准年水费账单", "waterM3"],
    ["水价", "4", "元/m³", "基准年水费账单", "waterPrice"],
    ["雨水回收目标节水率", "3", "%", "设计方案", "waterTargetPct"],
    ["年有效雨水回用量", "30", "m³", archiveOnlyFact, "rainEffectiveReuseM3"],
    ["年可替代自来水需求", "35", "m³", "用水需求台账", "rainReplaceableDemandM3"],
  ];
  const table = rows.map(row => `<w:tr>${row.map(value => `<w:tc>${paragraph(value)}</w:tc>`).join("")}</w:tr>`).join("");
  const xml = `<w:document xmlns:w="${WORD_NS}"><w:body>${paragraph("合同能源管理项目调研模板")}${paragraph("办公楼合同能源管理调研填报表")}${paragraph(`${tableNumber} 雨水回用与节水测算`)}<w:tbl>${table}</w:tbl></w:body></w:document>`;
  return zipSync({ "word/document.xml": strToU8(xml) });
}

async function docxParagraphs(workbench: EnergyWorkbench) {
  const file = await workbench.export("docx", context.signal);
  const document = unzipSync(file.bytes)["word/document.xml"];
  assert(document);
  const xml = parseEnergyXml(strFromU8(document));
  return Array.from(xml.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), text => text.textContent).join("").replace(/\s+/gu, ""));
}

function reportModel(options: { archived: boolean; afterCleanup?: boolean; rejectFakeCitation?: boolean }): EnergyAsk {
  let retried = false;
  return async (system, payload) => {
    assert.match(system, /合同能源管理整稿/u);
    const { chapter, paragraphs, reference, fields, documents, archive } = payload as DraftPrompt;
    assert.equal(paragraphs.length, 1);
    const [target] = paragraphs;
    assert(target);
    if (options.afterCleanup) assert(documents.every(item => item.text.length <= 1000 &&
      ["direct_quote", "table_location", "model_inference"].includes(item.grade)));
    if (!options.archived) {
      assert.deepEqual(archive, []);
      assert(!documents.some(item => item.name === attachments.name));
      assert(![...paragraphs, ...reference].some(paragraph => paragraph.text.includes(archiveOnlyFact)));
    }
    if (target.id !== selectedParagraphs.get(chapter.id)) return { paragraphs: [], missing: [] };
    if (target.id !== "p217") return { paragraphs: [{ id: target.id, text: `已核对项目信息。${target.text}` }], missing: [] };
    assert.equal(fields.find(field => field.id === "rainSavedWater")?.value, 42);
    assert(target.text.includes("{{field:rainSavedWater}}"));
    const source = archive.find(item => item.locator === tableNumber && item.name === attachments.name && item.text.includes("rainEffectiveReuseM3"));
    if (!options.archived) {
      assert(!source);
      assert.match(target.text, /^(?!.*〔资料\d+〕)/u);
      return { paragraphs: [{ id: target.id, text: `已按调研字段复核。${target.text}` }], missing: [] };
    }
    assert(source, "The rainwater chapter must retrieve the archived original table");
    assert.match(source.text, /年有效雨水回用量\s+30\s+m³/u);
    assert(source.text.includes(archiveOnlyFact));
    if (options.rejectFakeCitation && !retried) {
      retried = true;
      return { paragraphs: [{ id: target.id, text: `${target.text}〔资料99〕` }], missing: [] };
    }
    if (options.rejectFakeCitation) assert.match(system, /上次返回未通过校验.*资料99/u);
    const statement = target.text.includes(archiveOnlyFact) ? target.text : `${target.text}${archiveOnlyFact}`;
    return { paragraphs: [{ id: target.id, text: `${statement}${source.marker}` }], missing: [] };
  };
}

test("office upload opt-in connects durable archives to report citations and the formula graph", async hooks => {
  const temporaryParent = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temporaryParent, "ccagent-office-library-workflow-"));
  hooks.after(async () => {
    const resolved = await realpath(directory);
    assert.equal(path.dirname(resolved), temporaryParent);
    assert.match(path.basename(resolved), /^ccagent-office-library-workflow-/u);
    await rm(resolved, { recursive: true, force: true, maxRetries: 5 });
  });
  const webRoot = path.resolve(import.meta.dirname, "../../web");
  const workspace = path.join(directory, "workspace");
  const account = path.join(directory, "account");
  const workbench = new EnergyWorkbench(account, workspace, webRoot);
  const other = new EnergyWorkbench(account, path.join(directory, "other-workspace"), webRoot);
  const rawArchive = structuredSurvey();
  const archiveId = officeLibraryId(rawArchive);
  const temporaryUpload = await workbench.mutate("import", { revision: 0, files: [{
    name: temporary.name, mimeType: temporary.mimeType, data: Buffer.from(temporary.text).toString("base64"),
  }] }, context);
  assert.equal(temporaryUpload.state.sources[0]?.status, "processed");
  assert.equal(temporaryUpload.state.values.lightingInvestment, "36000");
  assert.deepEqual((await workbench.libraryList()).items, []);

  const imported = await workbench.mutate("import", {
    revision: temporaryUpload.state.revision, archiveToLibrary: true, files: [{
      ...attachments, data: Buffer.from(rawArchive).toString("base64"),
    }],
  }, context);
  assert.equal(imported.state.values.projectName, title);
  assert.equal(imported.calculations.rainWaterValue?.value, 168);
  assert.match(imported.state.messages.at(-1)?.text ?? "", /办公楼雨水回用调研\.docx已导入数据检索/u);
  assert.deepEqual((await workbench.libraryList()).items.map(({ id, name }) => ({ id, name })), [{ id: archiveId, name: attachments.name }]);

  const original = await workbench.libraryAsset(archiveId, "original");
  assert.equal(original.mimeType, attachments.mimeType);
  assert.deepEqual(Buffer.from(original.bytes), Buffer.from(rawArchive));
  const md = await workbench.libraryAsset(archiveId, "markdown");
  assert.equal(md.name, "办公楼雨水回用调研.md");
  assert.match(Buffer.from(md.bytes).toString("utf8"), /## 表 3-2[\s\S]*\| 年有效雨水回用量 \| 30 \| m³ \|/u);
  const search = await workbench.librarySearch("雨水回用量");
  assert(search.results.some(hit => hit.locator === tableNumber && hit.text.includes("rainEffectiveReuseM3")));
  assert.deepEqual((await workbench.librarySearch("照明改造投资")).results, []);
  assert.deepEqual((await other.libraryList()).items, []);
  await assert.rejects(other.libraryAsset(archiveId, "original"), { status: 404 });
  await assert.rejects(other.libraryRemove(archiveId, context), { status: 404 });

  const graph = await workbench.libraryGraph({ formulaId: "rainWaterValue" });
  assert.equal(graph.formula.value, 168);
  const designRate = graph.parameters.find(param => param.id === "waterTargetPct");
  assert.equal(designRate?.value, "3");
  assert(designRate?.via?.length, "The graph must traverse the intermediate design water-savings formula");
  assert(designRate.sources.some(source => source.documentId === archiveId && source.locator === tableNumber));
  assert(!graph.parameters.some(parameter => ["rainEffectiveReuseM3", "rainReplaceableDemandM3"].includes(parameter.id)));
  const changedEvidence = await workbench.libraryGraph({ formulaId: "rainWaterValue", values: { ...imported.state.values, rainEffectiveReuseM3: "29" } });
  assert.equal(changedEvidence.formula.value, 168);
  const changedRate = await workbench.libraryGraph({ formulaId: "rainWaterValue", values: { ...imported.state.values, waterTargetPct: "2" } });
  assert.equal(changedRate.formula.value, 112);
  assert.deepEqual(changedRate.parameters.find(param => param.id === "waterTargetPct")?.sources, []);

  const normalized = path.resolve(workspace);
  const workspaceHash = createHash("sha256").update(process.platform === "win32" ? normalized.toLowerCase() : normalized).digest("hex");
  const staging = path.join(account, "energy-proposals", workspaceHash, "survey-staging");
  assert((await readdir(staging)).length > 0);
  await workbench.libraryToggle({ id: archiveId, enabled: false }, context);
  assert.equal((await workbench.libraryList()).items[0]?.enabled, false);
  assert.equal((await workbench.librarySearch("雨水回用量")).results[0]?.enabled, false);
  assert((await workbench.libraryGraph({ formulaId: "rainWaterValue" })).parameters.every(parameter => parameter.sources.length === 0));
  const disabled = await workbench.mutate("chat", { revision: imported.state.revision, message: reportCommand }, {
    ...context, ask: reportModel({ archived: false }),
  });
  assert.deepEqual(disabled.state.reportEvidence ?? [], []);
  assert.deepEqual(await readdir(staging), []);
  await workbench.libraryToggle({ id: archiveId, enabled: true }, context);
  const first = await workbench.mutate("chat", { revision: disabled.state.revision, message: reportCommand }, {
    ...context, ask: reportModel({ archived: true, afterCleanup: true, rejectFakeCitation: true }),
  });
  const cited = first.state.reportEvidence?.find(chapter => chapter.chapterId === "p182")?.sources
    .find(source => source.documentId === archiveId && source.marker);
  assert(cited);
  assert.equal(cited.locator, tableNumber);
  assert(!JSON.stringify(first.state.edits).includes("〔资料99〕"));
  assert.match(first.state.messages.at(-1)?.text ?? "", /已按模板整理报告初稿/u);
  assert.deepEqual(await readdir(staging), []);

  const saved = await workbench.mutate("save", { revision: first.state.revision, confirm: true }, context);
  const paragraphs = await docxParagraphs(workbench);
  assert(paragraphs.some(paragraph => paragraph.includes("预计年节水42m³") && paragraph.includes(archiveOnlyFact) && paragraph.includes(cited.marker!)));
  assert(paragraphs.some(paragraph => paragraph.includes(cited.marker!) && paragraph.includes(attachments.name) && paragraph.includes("表3-2")));
  assert(!paragraphs.some(paragraph => paragraph.includes("〔资料99〕")));

  const reopened = new EnergyWorkbench(account, workspace, webRoot);
  const regenerated = await reopened.mutate("chat", { revision: saved.state.revision, message: reportCommand }, {
    ...context, ask: reportModel({ archived: true, afterCleanup: true }),
  });
  assert(regenerated.state.reportEvidence?.some(chapter => chapter.sources.some(source => source.marker && source.documentId === archiveId)));
  await reopened.libraryToggle({ id: archiveId, enabled: false }, context);
  assert((await reopened.libraryAsset(archiveId, "markdown")).bytes.length > 0);
  const withoutArchive = await reopened.mutate("chat", { revision: regenerated.state.revision, message: reportCommand }, {
    ...context, ask: reportModel({ archived: false, afterCleanup: true }),
  });
  assert.deepEqual(withoutArchive.state.reportEvidence, []);
  await reopened.mutate("save", { revision: withoutArchive.state.revision, confirm: true }, context);
  assert(!(await docxParagraphs(reopened)).some(paragraph =>
    paragraph.includes(attachments.name) || paragraph.includes(archiveOnlyFact) || /〔资料\d+〕/u.test(paragraph)));

  await reopened.libraryRemove(archiveId, context);
  assert.deepEqual((await reopened.libraryList()).items, []);
  assert.deepEqual((await reopened.librarySearch("雨水回用量")).results, []);
  await assert.rejects(reopened.libraryAsset(archiveId, "original"), { status: 404 });
  await assert.rejects(reopened.libraryAsset(archiveId, "markdown"), { status: 404 });
  const deletedGraph = await reopened.libraryGraph({ formulaId: "rainWaterValue" });
  assert.equal(deletedGraph.formula.value, 168);
  assert(deletedGraph.parameters.every(parameter => parameter.sources.length === 0));

  const deletedBeforeReport = await other.mutate("import", {
    revision: 0, archiveToLibrary: true, files: [{ ...attachments, data: Buffer.from(rawArchive).toString("base64") }],
  }, context);
  await other.libraryRemove(archiveId, context);
  const reportAfterDelete = await other.mutate("chat", { revision: deletedBeforeReport.state.revision, message: reportCommand }, {
    ...context, ask: reportModel({ archived: false, afterCleanup: true }),
  });
  assert.deepEqual(reportAfterDelete.state.reportEvidence ?? [], []);
});
