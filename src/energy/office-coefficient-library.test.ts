import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { utils, write } from "xlsx";
import { EnergyWorkbench, OfficeEnergyTasks } from "./workbench.js";
import { searchOfficeDatabase } from "./office-database-search.js";
import { routeOfficeToolRequest, needsOfficeToolClassification } from "./office-tool-routing.js";
import { coefficientLibraryName } from "./office-coefficient-library.js";
import type { ProcessingSource } from "./office-survey-completion.js";
import { energyProjectContextTool } from "../tools/energyProjectContextTool.js";
import { energySurveyCompleteTool } from "../tools/energySurveyCompleteTool.js";
import type { ToolContext } from "../tools/Tool.js";

const ctx = { signal: new AbortController().signal, assertCurrent: async () => {} };
const processing = {} as ProcessingSource; // targeted coefficient lookup must not read any audit files
const headers = ["字段编号", "参数名称", "参数值", "单位", "适用范围", "来源"];
const row = ["waterTargetPct", "雨水回收目标节水率", "4%", "%", "试点办公楼", "试点技术方案第3页"];
function upload(rows: string[][], revision = 0) {
  return { action: "upload", name: "参数.csv", revision,
    data: Buffer.from([headers, ...rows].map(r => r.join(",")).join("\n")).toString("base64") };
}

test("coefficient survey requests do not prepare calculation cards", () => {
  for (const text of ["从通用系数参数库填入雨水节水率", "从系数库补全调研报告的光伏自用率和变压器参数"]) {
    assert.equal(routeOfficeToolRequest(text).kind, "none");
    assert.equal(needsOfficeToolClassification(text), false);
  }
});

test("coefficient library keeps source/units, validates all rows atomically, deduplicates and scopes by workspace", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "energy-coefficient-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bench = new EnergyWorkbench(home, home, "web");
  const db = bench.coefficients;
  const builtins = await db.list();
  assert.equal(new Set(builtins.items.map(r => r.id)).size, builtins.items.length);
  assert.equal(builtins.items.filter(r => r.field === "electricityCarbonFactor").length, 96);
  assert(builtins.projectSpecific.some(t => t.id === "rainNetCarbonReductionKgCo2ePerM3"));
  assert.equal(builtins.items.find(r => r.field === "solarWallUnitCost")?.value, "4.5");
  assert.equal(builtins.items.find(r => r.id === "CF-electricityCarbonFactor-2023-河南")?.value, "0.5897");
  assert.equal(builtins.items.find(r => r.id === "CF-heatCoalFactor-BJ")?.value, "34.1");
  assert(builtins.items.some(r => r.field === "lamp5AfterW"));
  assert(builtins.items.every(r => !r.field || builtins.targets.some(t => t.id === r.field && t.unit === r.unit)));
  for (const bad of [["waterTargetPct", row[1]!, "123", "%"], ["waterTargetPct", row[1]!, "12", "m³"], ["annualEnergy", "任意计算", "3", "%"]])
    await assert.rejects(db.change(upload([row, [...bad, "地区", "文件"]]), ctx), /第 3 行/u);
  assert.equal((await db.list()).revision, 0);
  const result = await db.change(upload([row, row, ["", "专用试验参数", "0.6", "1", "样机", "技术说明"]]), ctx);
  assert.deepEqual(result, { changed: 2, duplicates: 1 });
  assert.equal((await new EnergyWorkbench(home, home + "-other", "web").coefficients.list()).revision, 0);
  const sheet = utils.aoa_to_sheet([headers, [...row.slice(0, 2), 0.035, ...row.slice(3)]]);
  sheet.C2.z = "0.0%";
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, "参数");
  await db.change({ action: "upload", revision: 1, name: "比例.xlsx",
    data: write(book, { type: "base64", bookType: "xlsx" }) }, ctx);
  const view = await bench.coefficientView();
  assert(view.items.some(r => r.uploaded && r.value === "3.5"));
  assert(view.items.find(r => r.label === "专用试验参数")?.blocked);
  const id = view.items.find(r => r.uploaded && r.value === "4")!.id;
  const plan = await bench.previewSurveyCompletion({ source: id }, processing, ctx.signal);
  await db.change({ action: "remove", revision: 2, id }, ctx);
  await assert.rejects(bench.applySurveyCompletion(plan, "[0]", ctx), /已变化/u);
  await assert.rejects(db.change({ action: "remove", revision: 3, id: builtins.items[0]!.id }, ctx), /仅可删除/u);
});

test("agent lookup, user-confirmed survey transfer and linked calculation reuse one record", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "energy-coefficient-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const tasks = new OfficeEnergyTasks(home, home, "web");
  const bench = new EnergyWorkbench(home, home, "web");
  await bench.mutate("survey-save", { revision: 0, values: { waterM3: "4025", projectAddress: "河南省", baselineYear: "2025" } }, ctx);
  await bench.coefficients.change(upload([row]), ctx);
  const toolContext = {
    readEnergyProject: (request: Parameters<typeof searchOfficeDatabase>[2]) => searchOfficeDatabase(tasks, "default", request, ctx),
    completeEnergySurvey: async (request: { source: string }) => {
      const plan = await bench.previewSurveyCompletion(request, processing, ctx.signal);
      assert.equal(plan.card.choices.length, 1);
      assert.match(plan.card.choices[0]!.quote, /试点技术方案第3页/u);
      return bench.applySurveyCompletion(plan, "[0]", ctx);
    },
  } as unknown as ToolContext;
  const result = await energyProjectContextTool.call({ collection: "coefficients", query: "试点办公楼" }, toolContext);
  const hit = JSON.parse(String(result.content)).items[0];
  const index = await searchOfficeDatabase(tasks, "default", { collection: "retrieval", query: "试点办公楼" }, ctx);
  assert("results" in index && index.results.some(r => "collection" in r && r.collection === "coefficients" && r.sourceId === hit.id));
  const receipt = await energySurveyCompleteTool.call({ source: hit.id }, toolContext);
  assert.equal(JSON.parse(String(receipt.content)).applied, 1);
  const saved = await bench.view();
  assert.equal(saved.state.values.waterTargetPct, "4");
  assert.equal(saved.calculations.proposalWaterTargetPct!.value, 4);
  assert.equal(saved.calculations.retrofitWaterM3?.value ?? saved.calculations.retrofitWater?.value, 3864);
  const view = await bench.coefficientView();
  assert.equal(view.items.find(r => r.id === hit.id)?.blocked, "已填写");
  const fill = (ids: string[]) => bench.fillSurveyCoefficients({ ids, revision: view.revision, taskRevision: view.taskRevision }, ctx);
  await assert.rejects(fill([hit.id]));
  await assert.rejects(fill(["CF-rainRunoffCoefficient-0", "CF-rainRunoffCoefficient-1"]));
  const plan = await bench.previewSurveyCompletion({ source: coefficientLibraryName, fieldIds: ["electricityCarbonFactor"] }, processing, ctx.signal);
  assert.deepEqual(plan.card.choices.map(r => r.value), ["0.5897"]);
  assert.match(plan.card.choices[0]!.warning!, /当前默认值/u);
  const direct = await fill(["CF-solarTargetDaytimeCoveragePct", "CF-heatCoalFactor"]);
  assert.equal(direct.applied, 2);
  await assert.rejects(fill(["CF-discountPct"]), /更新/u);
  assert.equal((await bench.view()).state.values.solarTargetDaytimeCoveragePct, "78");
});
