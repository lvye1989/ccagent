import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { EnergyWorkbench } from "./workbench.js";
import { OfficeLibrary } from "./office-library.js";
import { energyWorkspaceFolder } from "./office-workbench-input.js";
import { selectedRows, type ProcessingSource } from "./office-survey-completion.js";

const ctx = { signal: new AbortController().signal, assertCurrent: async () => {} };
const store: ProcessingSource["store"] = {
  retrievalCatalog: async () => [],
  source: async () => { throw Error("unrelated source"); },
  get: async () => { throw Error("unrelated run"); },
};

test("survey completion protects saved values, defaults and conflicts, and only commits selected evidence", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "survey-completion-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const processing = { store, scope: { workspace: home, accountId: "survey" } };
  const bench = new EnergyWorkbench(home, home, "web");
  const library = new OfficeLibrary(path.join(energyWorkspaceFolder(home, home), "project-library"), null);
  const add = (name: string, text: string) => library.add({ name, bytes: Buffer.from(text), mimeType: "text/plain",
    sections: [{ locator: "项目基本情况 · 第 4 页 · 表1-3", text, fieldIds: ["buildingArea"] }] });
  const first = await add("报告.txt", "项目名称：其他项目\n总建筑面积：13000 ㎡\n电力折标系数：9 kgce/kWh\n目标白天用电覆盖率：99 %");
  const second = await add("现场.txt", "总建筑面积：14000 ㎡");
  const disabled = await add("已停用.txt", "总建筑面积：16000 ㎡");
  await library.setEnabled(disabled.id, false);
  await bench.mutate("survey-save", { revision: 0, values: { projectName: "已保存" } }, ctx);
  const preview = () => bench.previewSurveyCompletion({}, processing, ctx.signal);
  const plan = await preview();
  assert.deepEqual(plan.card.choices.map(c => c.value).sort(), ["13000", "14000"]);
  assert(plan.card.choices.every(c => c.conflict && c.field === "buildingArea"));
  assert.throws(() => selectedRows(plan.card, "[0,1]"));
  assert.throws(() => selectedRows(plan.card, '["0"]'));
  assert.throws(() => selectedRows(plan.card, '[{"field":"owner","value":"伪造"}]'));
  assert.equal((await bench.view()).state.values.buildingArea, undefined);
  await library.setEnabled(second.id, false);
  const pick = (id: string) => JSON.stringify([plan.card.choices.find(c => c.sourceId === id)!.index]);
  await assert.rejects(bench.applySurveyCompletion(plan, pick(second.id), ctx), /变化/u);
  await assert.rejects(bench.applySurveyCompletion(plan, pick(first.id), { ...ctx, assertCurrent: async () => { throw Error("cancel"); } }), /cancel/u);
  assert.equal((await bench.view()).state.values.buildingArea, undefined);
  const receipt = await bench.applySurveyCompletion(plan, pick(first.id), ctx);
  assert.equal(receipt.applied, 1);
  await assert.rejects(bench.applySurveyCompletion(plan, pick(first.id), ctx), /更新/u);
  const reload = await new EnergyWorkbench(home, home, "web").view();
  assert.equal(reload.state.values.projectName, "已保存");
  assert.equal(reload.state.values.buildingArea, "13000");
  assert.match(reload.surveySources!.buildingArea!, /报告.txt.*第 4 页.*表1-3/u);
  assert.equal((await preview()).card.choices.length, 0);
  await assert.rejects(bench.previewSurveyCompletion({ fieldIds: ["baselineElectricity"] }, processing, ctx.signal), /可输入/u);
});
