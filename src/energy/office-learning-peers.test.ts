import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Candidate } from "./office-parameter-learning.js";
import { projectLearningRegion } from "./rainfall-locality.js";
import { OfficeEnergyTasks } from "./workbench.js";

const signal = new AbortController().signal;
const ctx = { signal, assertCurrent: async () => {}, actor: "审核员甲" };
const address = "河南省郑州市金水区花园路";

async function fixture(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), "energy-peer-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  function scope(account: string, workspace: string) {
    const tasks = new OfficeEnergyTasks(account, workspace, "web");
    async function project(projectName: string, fields: Record<string, string> = {}, buildingType = "office") {
      const { taskId } = await tasks.create(ctx.assertCurrent, signal, { buildingType });
      const write = (revision: number, values: Record<string, string>) =>
        tasks.use(taskId, true, bench => bench.mutate("survey-save", { revision, values }, ctx));
      await write(0, { projectName, projectAddress: address, ...fields });
      const board = async () => {
        const result = await tasks.use(taskId, false, bench => bench.learning(new URLSearchParams(), signal));
        assert("items" in result);
        return result;
      };
      const decide = (row: Candidate, action = "approve") => tasks.use(taskId, true, bench => bench.reviewLearning(
        { candidateId: row.id, previousId: row.latest?.id ?? null, action, note: "请勿转发原始凭证" }, ctx));
      const approve = async () => {
        const local = (await board()).items.filter(row => !row.peer);
        assert(local.length, projectName);
        for (const item of local) await decide(item);
      };
      return { taskId, board, write, decide, approve };
    }
    return { tasks, project };
  }
  return { ...scope(home, home), otherWorkspace: scope(home, path.join(home, "other")), otherAccount: scope(path.join(home, "user"), home) };
}

test("peer regions require an explicit city-level address and ignore streets and subdivisions", () => {
  assert.deepEqual(projectLearningRegion(address), { city: "郑州市", province: "河南省" });
  assert.deepEqual(projectLearningRegion("中国 上海市浦东新区"), { city: "上海市", province: "" });
  assert.deepEqual(projectLearningRegion("新疆维吾尔自治区/伊犁哈萨克自治州伊宁市"), { city: "伊犁哈萨克自治州", province: "新疆维吾尔自治区" });
  for (const missing of ["金水区花园路", "某市", "河南省", "未知", "西安高新区", "街道办事处", undefined]) {
    assert.equal(projectLearningRegion(missing), undefined);
  }
});

test("learn only approved, independent, same-city building projects, grouped by measure, without sharing source records", async t => {
  const { project, otherWorkspace, otherAccount } = await fixture(t);
  const recorded = await project("源单位 甲", { rainUnitCost: "1100", waterSavingTargetRatePct: "7", waterTargetPct: "19" });
  await recorded.approve();
  await (await project("源单位-甲", { rainUnitCost: "1700" })).approve();
  await (await project("源单位乙", { projectAddress: "郑州市二七区", rainUnitCost: "1900" })).approve();
  await (await project("目标-单位", { rainUnitCost: "9000" })).approve();
  await (await project("其他城市", { rainUnitCost: "9000", projectAddress: "洛阳市" })).approve();
  await (await project("省份冲突", { rainUnitCost: "9000", projectAddress: "河北省郑州市" })).approve();
  await (await project("其他类型", { rainUnitCost: "9000" }, "healthcare")).approve();
  await (await otherWorkspace.project("其他空间", { rainUnitCost: "9000" })).approve();
  await (await otherAccount.project("其他账号", { rainUnitCost: "9000" })).approve();
  await project("尚未审核", { rainUnitCost: "9000" });
  const denied = await project("已驳回", { rainUnitCost: "9000" });
  await denied.decide((await denied.board()).items.find(item => !item.peer)!, "reject");
  const target = await project("目标 单位");
  const result = await target.board();
  assert.equal(result.peerStatus?.region, "河南省郑州市");
  assert.equal(result.peerStatus?.building, "办公建筑");
  assert.equal(result.items.length, 3);
  const cost = result.items.find(item => item.field === "unitCost")!;
  assert.equal(cost.value, "1800");
  assert.equal(cost.peer?.projects, 2);
  assert.equal(cost.peer?.minimum, "1700");
  assert.equal(cost.peer?.maximum, "1900");
  assert.equal(cost.latest, undefined);
  assert.deepEqual(cost.samples, []);
  assert.equal(result.items.find(item => item.tool === "water-saving")?.value, "7");
  assert.equal(result.items.find(item => item.tool === "rainwater" && item.field === "targetRatePct")?.value, "19");
  assert.doesNotMatch(JSON.stringify(result), /源单位|审核员甲|请勿转发|花园路/u);
  assert(!JSON.stringify(result).includes(recorded.taskId));
  await target.decide(cost);
  const newTarget = await project("新项目");
  assert.equal((await newTarget.board()).items.find(item => item.field === "unitCost")?.peer?.projects, 3);
  const local = await project("本地优先", { rainUnitCost: "2400" });
  const costs = (await local.board()).items.filter(item => item.field === "unitCost");
  assert.deepEqual(costs.map(item => [item.value, item.peer]), [["2400", undefined]]);
});

test("approval belongs to the evidence set, even when a change leaves the same median", async t => {
  const { project, tasks } = await fixture(t);
  const source = await project("原始项目", { rainUnitCost: "1800" });
  await source.approve();
  const target = await project("接收项目");
  const candidate = (await target.board()).items[0]!;
  const approval = (await target.decide(candidate)).items[0]!;
  assert.equal(approval.latest?.action, "approve");
  const duplicate = await project("原始 项目", { rainUnitCost: "1800" });
  assert.deepEqual((await target.board()).items, []);
  await duplicate.approve();
  const changed = (await target.board()).items[0]!;
  assert.equal(changed.value, approval.value);
  assert.equal(changed.peer?.projects, 1);
  assert.notEqual(changed.id, approval.id);
  assert.equal(changed.latest, undefined);
  await assert.rejects(target.decide(approval, "revoke"), { code: "ENERGY_LEARNING_CHANGED" });
  await tasks.delete(source.taskId, ctx.assertCurrent, signal);
  await tasks.delete(duplicate.taskId, ctx.assertCurrent, signal);
  assert.deepEqual((await target.board()).items, []);
  assert.equal((await target.board()).history[0]?.peer?.basis, candidate.peer?.basis);
});

test("missing or conflicting project identity prevents sharing while local review remains available", async t => {
  const { project } = await fixture(t);
  await (await project("原始项目", { rainUnitCost: "1800" })).approve();
  const cases: Record<string, string>[] = [{ projectName: "待核" }, { projectAddress: "中原区" }, { facilityUse: "医院" }];
  for (const fields of cases) {
    const target = await project("身份待核", { ...fields, waterTargetPct: "15" });
    const result = await target.board();
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]?.peer, undefined);
    assert.match(result.peerStatus!.message, /项目名称|项目地址|建筑类型/u);
  }
});

test("legacy task type comes from project function and sibling tasks must review separately", async t => {
  const { project, tasks } = await fixture(t);
  await (await project("医疗项目甲", { rainUnitCost: "1620" }, "healthcare")).approve();
  await (await project("办公项目乙", { rainUnitCost: "2000" })).approve();
  const read = async () => {
    const result = await tasks.use(null, false, bench => bench.learning(new URLSearchParams(), signal));
    assert("items" in result);
    return result;
  };
  const empty = await read();
  assert.match(empty.peerStatus!.message, /项目名称.*项目地址.*项目功能/u);
  assert.equal(empty.items.length, 0);
  await tasks.use(null, true, bench => bench.mutate("survey-save", { revision: 0,
    values: { projectName: "医疗项目丙", facilityUse: "医院", projectAddress: address } }, ctx));
  const legacy = (await read()).items[0]!;
  assert.equal(legacy.value, "1620");
  const sibling = await project("医疗项目丙", {}, "healthcare");
  const candidate = (await sibling.board()).items[0]!;
  assert.equal(legacy.peer!.basis, candidate.peer!.basis);
  assert.notEqual(legacy.id, candidate.id);
  await assert.rejects(sibling.decide(legacy), { code: "ENERGY_LEARNING_CHANGED" });
  await sibling.decide(candidate);
  assert.equal((await read()).items[0]!.latest, undefined);
});

test("a value entered during card review takes priority over a cross-project offer after edit", async t => {
  const { project, tasks } = await fixture(t);
  await (await project("来源", { rainUnitCost: "1800" })).approve();
  const target = await project("接收", { rainUnitAnnualM3: "5" });
  const proposal = (await target.board()).items.find(row => row.peer)!;
  await target.decide(proposal);
  const run = async (body: Record<string, unknown>) => (await tasks.use(target.taskId, true,
    bench => bench.mutate("rainwater", body, ctx))).rainwater!;
  const offers = (card: { id: string; revision: number }) => tasks.use(target.taskId, false, bench =>
    bench.learning(new URLSearchParams({ tool: "rainwater", operationId: card.id, cardRevision: String(card.revision) }), signal));
  const open = await run({ op: "start", revision: 2 });
  const initial = await offers(open);
  assert("recommendations" in initial && initial.recommendations.length === 1);
  const reviewed = await run({ op: "review", id: open.id, rainwaterRevision: open.revision,
    inputs: { mode: "known", city: "郑州市", baselineM3: 100, targetRatePct: 10, unitAnnualM3: 5, unitCost: 2000, maxUnits: 8 } });
  const edit = await run({ op: "edit", id: open.id, rainwaterRevision: reviewed.revision });
  assert.equal(edit.inputs.unitCost, 2000);
  assert.deepEqual(await offers(edit), { recommendations: [] });
});
