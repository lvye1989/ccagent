import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { parseEnergyXml, WORD_NS } from "./sourceDocuments.js";
import type { EnergySnapshot } from "./types.js";
import { OfficeEnergyTasks } from "./workbench.js";

const context = { assertCurrent: async () => {}, signal: new AbortController().signal };

async function fixture(webRoot = "") {
  const account = await realpath(await mkdtemp(path.join(os.tmpdir(), "office-task-")));
  const workspace = path.join(account, "workspace");
  const normalized = process.platform === "win32" ? workspace.toLowerCase() : workspace;
  const folder = (id?: string) => path.join(account, "energy-proposals", createHash("sha256")
    .update(id ? normalized + "\0" + id : normalized).digest("hex"));
  const open = () => new OfficeEnergyTasks(account, workspace, webRoot);
  return { account, folder, open };
}

test("task declarations use canonical building packs, survive rename and reopen, and stay separate from survey evidence", async hooks => {
  const { account, folder, open } = await fixture();
  hooks.after(() => rm(account, { recursive: true, force: true }));
  const catalog = open();
  const legacy = { id: "default", title: "原有任务" };
  for (const buildingType of [null, "", "not-a-building-pack", ["school"]]) {
    await assert.rejects(catalog.create(context.assertCurrent, context.signal, { buildingType }),
      { code: "ENERGY_TASK_BUILDING_TYPE", status: 422 });
  }
  assert.deepEqual((await catalog.list()).tasks, [legacy]);
  const { taskId, tasks } = await catalog.create(context.assertCurrent, context.signal, {
    buildingType: "医院", title: "基线任务", async initialize(workbench) {
      assert.equal(workbench.declaredBuildingType, "healthcare");
      const view = await workbench.view();
      assert.equal(view.state.values.facilityUse, undefined);
      assert.equal(view.surveySources.facilityUse, undefined);
    },
  });
  assert.deepEqual(tasks, [legacy, { id: taskId, title: "基线任务 1", buildingType: "healthcare" }]);
  const second = open();
  const renamed = await second.rename(taskId, "门诊改造", context.assertCurrent, context.signal);
  assert.deepEqual(renamed.tasks, [legacy, { id: taskId, title: "门诊改造", buildingType: "healthcare" }]);
  const third = open();
  assert.deepEqual(await third.list(), renamed);
  await third.use(taskId, false, async workbench => {
    assert.equal(workbench.declaredBuildingType, "healthcare");
    const view = await workbench.view();
    assert.equal(view.state.values.facilityUse, undefined);
    assert.equal(view.surveySources.facilityUse, undefined);
  });
  const office = await third.create(context.assertCurrent, context.signal, { buildingType: "office" });
  const unspecified = await third.create(context.assertCurrent, context.signal);
  assert.equal(office.tasks.find(row => row.id === office.taskId)?.buildingType, "office");
  assert.equal(unspecified.tasks.find(row => row.id === unspecified.taskId)?.buildingType, undefined);
  await third.use(null, false, async workbench => {
    assert.equal(workbench.declaredBuildingType, undefined);
    assert.deepEqual((await workbench.view()).state.values, {});
  });

  const file = path.join(folder(), "tasks.json");
  const stored = JSON.parse(await readFile(file, "utf8"));
  stored.tasks.find((row: { id: string }) => row.id === taskId).buildingType = "future-pack";
  await writeFile(file, JSON.stringify(stored));
  assert.equal((await third.list()).tasks.find(row => row.id === taskId)?.buildingType, "future-pack");
  await third.use(taskId, false, async workbench => assert.equal(workbench.declaredBuildingType, "future-pack"));
  await third.use(office.taskId, false, async workbench => assert.equal(workbench.declaredBuildingType, "office"));
});

test("survey readiness learns default errors only from distinct signed projects in the same account and workspace", async hooks => {
  const { account, folder, open } = await fixture();
  hooks.after(() => rm(account, { recursive: true, force: true }));
  const catalog = open();
  const fieldId = "solarDaytimeLoadPct";
  const projectName = "本次拟评估校区";
  await catalog.use(null, true, workbench => workbench.mutate("survey-save", { revision: 0,
    values: { projectName, facilityUse: "学校", solarAnnualElectricityKwh: "180000" } }, context));
  let sequence = 0;
  async function writeComparison(directory: string, name: string, value: number, approved = true) {
    const id = "00000000-0000-4000-8000-" + String(++sequence).padStart(12, "0");
    const measure = { id: fieldId, value: String(value), unit: "%", kind: "actual", evidenceSource: "分时表计", sourceDate: "2025-12-31" };
    const record = { id, schemaVersion: 1, baseline: { approvalFingerprint: "b".repeat(64), projectData: { fields: [
      { id: "projectName", value: name }, { id: "facilityUse", value: "学校", kind: "actual", evidenceSource: "用途台账", sourceDate: "2025-01-01" }, measure,
    ] } }, ...(approved && { approval: { approvedAt: "2026-01-01T00:00:00Z" } }) };
    const file = path.join(directory, "schemes", `${id}.json`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ ...record, fingerprint: createHash("sha256").update(JSON.stringify(record)).digest("hex") }));
    return file;
  }
  async function addPeer(name: string, observed: number, approved = true) {
    const { taskId } = await catalog.create(context.assertCurrent, context.signal);
    return writeComparison(folder(taskId), name, observed, approved);
  }
  const fallback = async () => catalog.use(null, false, async workbench => {
    const { measurements } = (await workbench.agentWorkflow()).inputCompleteness;
    return measurements.solar?.fields.find(field => field.id === fieldId)?.fallback;
  });

  assert.equal((await fallback())?.error, "unquantified");
  await writeComparison(folder(), "本任务更名前的校区", 0);
  await addPeer("本次拟评估 · 校区", 0);
  await addPeer("待审定校区", 5, false);
  for (let i = 0; i < 4; i++) await addPeer(`独立校区 ${i + 1}`, 60 + i * 5);
  // A physically adjacent workspace that does not appear in this catalog must have no effect.
  const adjacent = path.join(account, "energy-proposals", "a".repeat(64));
  await writeComparison(adjacent, "无权用于本次工作区的校区", 95);
  const { taskId: linkedTask } = await catalog.create(context.assertCurrent, context.signal);
  await mkdir(folder(linkedTask), { recursive: true });
  await symlink(path.join(adjacent, "schemes"), path.join(folder(linkedTask), "schemes"), process.platform === "win32" ? "junction" : "dir");
  assert.equal((await fallback())?.error, "unquantified");

  const added = await addPeer("独立校区 5", 80);
  const observed = await fallback();
  assert.equal(observed?.error, "observed");
  if (observed?.error !== "observed") throw new Error("missing empirical readiness evidence");
  assert.equal(observed.observed.projectCount, 5);
  assert.equal(observed.observed.medianAbsoluteError, 5);
  const readiness = await catalog.use(null, false, target => target.surveyReadiness());
  const publicField = readiness.fields.find(field => field.id === fieldId);
  assert.deepEqual(publicField?.fallback, observed);
  assert(publicField?.uses.includes("solar"));
  assert.deepEqual(observed.observed, { projectCount: 5, unit: "百分点", medianSignedError: 0,
    p10SignedError: -8, p90SignedError: 8, medianAbsoluteError: 5, p90AbsoluteError: 10 });
  assert.doesNotMatch(JSON.stringify(readiness), /独立校区|分时表计|用途台账|projectData|evidenceSource/u);
  // A changed comparison is revalidated, including when storage has been edited outside the workbench.
  const original = await readFile(added, "utf8");
  await writeFile(added, original.replace('"value":"80"', '"value":"81"'));
  assert.equal((await fallback())?.error, "unquantified");
});

test("a second worker cannot delete a task during a write or restore it after deletion", async () => {
  const { account, folder, open } = await fixture();
  try {
    const first = open();
    const second = open();
    const { taskId } = await first.create(context.assertCurrent, context.signal);
    await first.use(taskId, true, async workbench => {
      await assert.rejects(second.delete(taskId, context.assertCurrent, context.signal), { code: "ENERGY_BUSY" });
      const saved = await workbench.mutate("save", { revision: 0, values: { projectName: "并行任务" } }, context);
      assert.equal(saved.state.values.projectName, "并行任务");
    });
    await second.delete(taskId, context.assertCurrent, context.signal);
    await assert.rejects(first.use(taskId, true, workbench => workbench.view()), { code: "ENERGY_TASK_NOT_FOUND" });
    await assert.rejects(readFile(path.join(folder(taskId), "office.json")), { code: "ENOENT" });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("opening the list completes persisted deletion and keeps the empty catalog", async () => {
  const { account, folder, open } = await fixture();
  try {
    const tasks = open();
    await tasks.use(null, true, async workbench => {
      await workbench.mutate("save", { revision: 0, values: { projectName: "旧任务" } }, context);
    });
    const original = folder();
    const library = path.join(original, "project-library");
    const catalogFile = path.join(original, "tasks.json");
    await mkdir(library);
    await writeFile(path.join(library, "archived.txt"), "old data");
    await writeFile(path.join(original, "shared.txt"), "shared data");
    await writeFile(catalogFile, JSON.stringify({ tasks: [], deleting: ["default"] }));
    assert.deepEqual(await open().list(), { tasks: [] });
    assert.deepEqual(JSON.parse(await readFile(catalogFile, "utf8")), { tasks: [], deleting: [] });
    assert.equal(await readFile(path.join(original, "shared.txt"), "utf8"), "shared data");
    await assert.rejects(readFile(path.join(original, "office.json")), { code: "ENOENT" });
    await assert.rejects(readFile(path.join(library, "archived.txt")), { code: "ENOENT" });
    await assert.rejects(open().use(null, false, workbench => workbench.view()), { code: "ENERGY_TASK_NOT_FOUND" });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("Hui County estimates flow from proposal inputs to finance and update with the selected site and sourced inputs", async () => {
  const { account, open } = await fixture(path.resolve("web"));
  const financeField = (snapshot: Pick<EnergySnapshot, "finance">, id: string) =>
    snapshot.finance.groups.flatMap(group => group.fields).find(field => field.id === id)?.value;
  try {
    await open().use(null, true, async workbench => {
      const values = {
        projectName: "辉县市市委政府大院", solarAnnualElectricityKwh: "880000",
        solarBudgetTotal: "800000", contingencyPct: "5",
        monitorInvestment: "200000", monitorSoftwareCount: "1", monitorServerCount: "1", monitorGatewayCount: "4",
        monitorNewElectricMeters: "6", monitorNewWaterMeters: "6", monitorCable: "1500",
        transformerInvestment: "46400", transformerCapacity: "100",
      };
      const saved = await workbench.mutate("save", { revision: 0, values, confirm: true }, context);
      const snapshot = await workbench.view();
      assert.deepEqual([snapshot.projectDefaults.solarEquivalentHours?.value, snapshot.projectDefaults.solarSelfUsePct?.value,
        snapshot.projectDefaults.solarPanelWp?.value, snapshot.projectDefaults.solarDaytimeLoadPct?.value,
        snapshot.projectDefaults.solarTargetDaytimeCoveragePct?.value], ["1100", "80", "550", "70", "78"]);
      assert.equal(snapshot.linkedValues.solarTargetDaytimeCoveragePct, "78");
      for (const id of ["solarCapacityKw", "solarGenerationKwh", "solarSelfUseKwh", "solarInvestmentUsed"]) {
        assert.ok(snapshot.calculations[id]?.adjustableInputs?.includes("solarTargetDaytimeCoveragePct"), id);
      }
      assert.equal(snapshot.calculations.solarComprehensiveUnitCost?.value, 1.9);
      assert.equal(snapshot.calculations.solarCapacityKw?.value, 546);
      assert.equal(snapshot.calculations.solarPanelCount?.value, 993);
      assert.equal(snapshot.projectDefaults.monitorIntegrationCost, undefined);
      assert.equal(snapshot.linkedValues.monitorGatewayUnitCost, "2500");
      assert.equal(snapshot.state.values.monitorGatewayUnitCost, undefined);
      assert.equal(snapshot.calculations.monitorInvestmentUsed?.value, 165380);
      const monitoringParagraph = snapshot.template.blocks.find(block => block.id === "p226");
      assert.ok(monitoringParagraph?.kind === "paragraph");
      assert.ok(monitoringParagraph.formulas?.includes("monitorInvestmentUsed"));
      assert.ok(monitoringParagraph.parts.some(part => typeof part !== "string" && part.field === "monitorInvestmentUsed"));
      assert.ok(Math.abs((snapshot.calculations.solarInvestmentUsed?.value ?? NaN) - 1037400) < .000001);
      assert.equal(financeField(snapshot, "monitorInvestment"), "165380");
      assert.ok(Math.abs(Number(financeField(snapshot, "solarInvestment")) - 1037400) < .000001);
      assert.equal(snapshot.projectDefaults.transformerBaseUnitCost, undefined);
      assert.equal(snapshot.calculations.transformerInvestmentUsed?.value, 46400);
      assert.equal(snapshot.calculations.transformerInvestmentUsed?.directInput?.field, "transformerInvestment");
      assert.equal(financeField(snapshot, "transformerInvestment"), "46400");
      assert.equal(snapshot.linkedValues.transformerActualKva, "70");
      assert.equal(snapshot.state.values.transformerActualKva, undefined);
      assert.equal(snapshot.calculations.transformerLoadUsedPct?.value, 70);
      assert.deepEqual(snapshot.calculations.transformerLoadUsedPct?.adjustableInputs, ["transformerActualKva", "transformerCapacity", "transformerLoadPct"]);
      assert.equal(snapshot.calculations.transformerBasisSavingKwh?.value, null);
      const graph = await workbench.libraryGraph({ formulaId: "monitorInvestmentUsed" });
      assert.equal(graph.parameters.find(parameter => parameter.id === "monitorGatewayUnitCost")?.provenance, "默认值");
      assert.ok(!graph.parameters.some(parameter => parameter.id === "monitorIntegrationCost"));

      const overridden = await workbench.mutate("save", { revision: saved.state.revision,
        values: { ...values, monitorGatewayUnitCost: "3000" }, confirm: true }, context);
      assert.equal(overridden.state.values.monitorGatewayUnitCost, "3000");
      assert.equal(overridden.linkedValues.monitorGatewayUnitCost, undefined);
      assert.equal(overridden.calculations.monitorInvestmentUsed?.value, 167380);
      assert.equal(financeField(overridden, "monitorInvestment"), "167380");
      assert.equal(overridden.calculations.solarInvestmentUsed?.value, snapshot.calculations.solarInvestmentUsed?.value);
      assert.equal(financeField(overridden, "solarInvestment"), financeField(snapshot, "solarInvestment"));

      const ground = await workbench.mutate("save", { revision: overridden.state.revision,
        values: { ...overridden.state.values, solarMountType: "地面" }, confirm: true }, context);
      assert.equal(ground.calculations.solarComprehensiveUnitCost?.value, 2.7);
      assert.equal(ground.calculations.solarCapacityKw?.value, 546);
      assert.equal(ground.calculations.solarPanelCount?.value, 993);
      assert.ok(Math.abs((ground.calculations.solarInvestmentUsed?.value ?? NaN) - 1474200) < .000001);
      assert.ok(Math.abs(Number(financeField(ground, "solarInvestment")) - 1474200) < .000001);

      await workbench.mutate("save", { revision: ground.state.revision,
        values: { ...ground.state.values, solarTargetDaytimeCoveragePct: "60" }, confirm: true }, context);
      const changedCoverage = await workbench.view();
      assert.equal(changedCoverage.state.values.solarTargetDaytimeCoveragePct, "60");
      assert.equal(changedCoverage.linkedValues.solarTargetDaytimeCoveragePct, undefined);
      assert.equal(changedCoverage.calculations.solarCapacityKw?.value, 420);
      assert.equal(changedCoverage.calculations.solarGenerationKwh?.value, 462000);
      assert.equal(changedCoverage.calculations.solarSelfUseKwh?.value, 369600);
      assert.equal(Number(financeField(changedCoverage, "solarInvestment")), 1134000);

      await workbench.mutate("save", { revision: changedCoverage.state.revision,
        values: { ...changedCoverage.state.values, solarAnnualElectricityKwh: "1100000" }, confirm: true }, context);
      const changedElectricity = await workbench.view();
      assert.equal(changedElectricity.calculations.solarCapacityKw?.value, 525);
      assert.equal(changedElectricity.calculations.solarGenerationKwh?.value, 577500);
      assert.equal(changedElectricity.calculations.solarSelfUseKwh?.value, 462000);
      assert.equal(Number(financeField(changedElectricity, "solarInvestment")), 1417500);
      const word = await workbench.export("docx", context.signal);
      const xml = parseEnergyXml(strFromU8(unzipSync(word.bytes)["word/document.xml"]!));
      const yieldParagraph = Array.from(xml.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
        Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), element => element.textContent).join(""))
        .find(line => line.includes("光伏测算采用年均用电量"));
      assert.match(yieldParagraph ?? "", /白天用电占比按70%，目标白天用电覆盖率按60%/u);
      assert.match(yieldParagraph ?? "", /估算装机容量为525\s*kWp.*光伏投资估算为141\.75\s*万元.*年可发电量为577500\s*kWh.*自用电量约46\.2\s*万kWh/u);

      const replacementQuote = await workbench.calculate({ values: { ...values, transformerInvestment: "53700" } });
      assert.equal(replacementQuote.calculations.transformerInvestmentUsed?.value, 53700);
      assert.equal(financeField(replacementQuote, "transformerInvestment"), "53700");
      const measuredLoad = await workbench.calculate({ values: { ...values, transformerActualKva: "60" } });
      assert.equal(measuredLoad.calculations.transformerLoadUsedPct?.value, 60);

      const reset = await workbench.calculate({ values: { ...values, monitorGatewayUnitCost: " " } });
      assert.equal(reset.calculations.monitorInvestmentUsed?.value, 165380);
      const otherProject = await workbench.calculate({ values: { ...values, projectName: "其他办公项目" } });
      assert.deepEqual(Object.keys(otherProject.projectDefaults).sort(),
        ["carbonFactorSource", "coalFactorSource", "electricityCarbonFactor", "electricityCoalFactor", "gasCarbonFactor",
          "gasolineCarbonFactor", "gasolineCoalFactor", "heatCarbonFactor", "heatCoalFactor", "otherCarbonFactorSource",
          "solarDaytimeLoadPct", "solarEquivalentHours", "solarPanelWp", "solarSelfUsePct", "solarTargetDaytimeCoveragePct"]);
      assert.equal(otherProject.calculations.monitorInvestmentUsed?.value, 200000);
    });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("the Hui County default heat rate reproduces the area-billed estimate without establishing savings", async () => {
  const { account, open } = await fixture();
  try {
    await open().use(null, true, async workbench => {
      const values = {
        projectName: "辉县市市委政府大院", heatBillingMode: "面积计费", heatingBillingArea: "13000",
        heatingDays: "120", heatingDailyPrice: "0.28", heatQuantityBasis: "按供热费用折算",
        heatCoalFactor: "34.12", heatCarbonFactor: "110", otherSavingsHeatGj: "100",
        solarBudgetTotal: "800000", contingencyPct: "5", monitorSoftwareCount: "1", monitorServerCount: "1",
        monitorGatewayCount: "4", monitorNewElectricMeters: "6", monitorNewWaterMeters: "6", monitorCable: "1500",
      };
      const { calculations, linkedValues, projectDefaults, finance } = await workbench.calculate({ values });
      assert.equal(linkedValues.heatingEquivalentHeatPrice, projectDefaults.heatingEquivalentHeatPrice?.value);
      assert.equal(linkedValues.heatPrice, undefined);
      assert.equal(calculations.basisHeatCost?.value, 436800);
      assert.ok(Math.abs((calculations.heatFromInvoice?.value ?? NaN) - 6115.2) < 0.000001);
      assert.equal(calculations.heatFromInvoice?.directInput?.field, "heatingEquivalentHeatPrice");
      assert.equal(projectDefaults.heatRealizableSavingWan?.requiresVerification, true);
      assert.equal(linkedValues.heatRealizableSavingWan, "0");
      assert.equal(calculations.heatingSavingCost?.value, null);
      assert.deepEqual(calculations.heatingSavingCost?.issues?.[0]?.fields, ["heatRealizableSavingWan"]);
      assert.equal(calculations.heatingPayback?.value, null);
      assert.deepEqual([linkedValues.heatingTargetPct, linkedValues.heatControlCount, linkedValues.heatValveCount,
        linkedValues.heatUltrasonicCount, linkedValues.heatAdjustedBuildings], ["10", "1", "2", "2", "11"]);
      assert.equal(linkedValues.heatingInvestmentBasis, "按明细估算");
      assert.equal(linkedValues.heatingValveUnitCost, "800");
      assert.equal(calculations.heatingBaseInvestment?.value, 12000);
      assert.ok(Math.abs((calculations.heatingInvestmentUsedWan?.value ?? NaN) - 1.2) < .000001);
      assert.ok(calculations.heatingInvestmentUsedWan?.adjustableInputs?.includes("heatingValveUnitCost"));
      assert.ok(!calculations.heatingInvestmentUsedWan?.adjustableInputs?.includes("solarBudgetTotal"));
      assert.equal(finance.groups.flatMap(group => group.fields).find(field => field.id === "heatingInvestment")?.value, "12000");
      const historical = { ...values, heatingInvestmentBasis: "按辉县原表复核" };
      const workbook = await workbench.calculate({ values: historical });
      assert.ok(Math.abs((workbook.calculations.heatingInvestmentUsedWan?.value ?? NaN) - 1.97) < .000001);
      assert.ok(workbook.calculations.heatingInvestmentUsedWan?.adjustableInputs?.includes("solarBudgetTotal"));
      assert.equal(workbook.finance.groups.flatMap(group => group.fields).find(field => field.id === "heatingInvestment")?.value, "19700");
      for (const [id, expected] of Object.entries({ heatingSavedGj: 611.52, heatingOnlyRetrofitGj: 5503.68,
        heatingSavingCoal: 20.8650624, heatingSavingCarbon: 67.2672 })) {
        assert.ok(Math.abs((calculations[id]?.value ?? NaN) - expected) < .000001, id);
      }
      assert.deepEqual(calculations.heatingMeasuredBaselineReview?.missing, ["measuredBaselineHeatGj"]);
      assert.equal(calculations.proposalHeatingSavedGj?.value, null);
      assert.equal(calculations.heatingForecastSavingCoal?.displayValue, "20.87");
      assert.equal(calculations.heatingForecastSavingCarbon?.displayValue, "67.27");

      const detailed = await workbench.calculate({ values: { ...values, heatingValveUnitCost: "900" } });
      assert.equal(detailed.calculations.heatingBaseInvestment?.value, 12200);
      assert.equal(detailed.calculations.heatingInvestmentUsed?.value, 12200);
      const historicalDetailed = await workbench.calculate({ values: { ...historical, heatingValveUnitCost: "900" } });
      assert.equal(historicalDetailed.calculations.heatingInvestmentUsed?.value, 20000);
      const override = await workbench.calculate({ values: { ...values, heatPrice: "80", heatingInvestmentBasis: "按总额计列", heatingInvestment: "20000", heatingTargetPct: "12" } });
      assert.equal(override.linkedValues.heatPrice, undefined);
      assert.equal(override.calculations.heatFromInvoice?.value, 5460);
      assert.equal(override.calculations.heatingSavingCost?.value, null);
      assert.equal(override.calculations.heatingInvestmentUsedWan?.value, 2);
      assert.ok(Math.abs((override.calculations.heatingSavedGj?.value ?? NaN) - 655.2) < .000001);

      const verifiedZero = await workbench.calculate({ values: { ...values, heatRealizableSavingWan: "0" } });
      assert.equal(verifiedZero.calculations.heatingSavingCost?.value, 0);
      assert.equal(verifiedZero.calculations.heatingPayback?.displayValue, "—");
      const verifiedSettlement = await workbench.calculate({ values: { ...values, heatRealizableSavingWan: "2000", heatingIncrementalOpexWan: "150" } });
      assert.equal(verifiedSettlement.calculations.heatingSavingCost?.value, 2000);
      assert.equal(verifiedSettlement.calculations.heatingPayback?.value, 12000 / 1850);
      const historicalSettlement = await workbench.calculate({ values: { ...historical, heatRealizableSavingWan: "2000", heatingIncrementalOpexWan: "150" } });
      assert.equal(historicalSettlement.calculations.heatingPayback?.value, 19700 / 1850);

      const meteredValues = { ...values, heatBillingMode: "热量计费", measuredBaselineHeatGj: "6000", heatCost: "436800" };
      const metered = await workbench.calculate({ values: meteredValues });
      assert.equal(metered.projectDefaults.heatingEquivalentHeatPrice, undefined);
      assert.equal(metered.projectDefaults.heatRealizableSavingWan, undefined);
      assert.equal(metered.calculations.heatingSavingCost?.value, null);
      assert.equal(metered.calculations.heatingMeasuredBaselineReview?.value, 6000);
      assert.equal(metered.calculations.proposalHeatingSavedGj?.value, 600);
      assert.equal(metered.calculations.heatingOnlyRetrofitGj?.value, 5400);
      const contracted = await workbench.calculate({ values: { ...meteredValues, heatPrice: "50" } });
      assert.equal(contracted.calculations.heatingSavingCost?.value, 30000);
    });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("Hui County transformer defaults keep audit estimates separate from recalculated and metered savings", async () => {
  const { account, open } = await fixture();
  try {
    await open().use(null, true, async workbench => {
      const values = { projectName: "辉县市市委政府大院", electricityPrice: "0.66" };
      const { calculations, linkedValues, projectDefaults } = await workbench.calculate({ values });
      assert.equal(linkedValues.transformerOldModel, "S9-100/10-0.4");
      assert.equal(linkedValues.transformerNewModel, "S20-M-100/10");
      assert.equal(linkedValues.transformerCount, "4");
      assert.equal(linkedValues.transformerRetrofitCount, "1");
      assert.equal(linkedValues.transformerCapacity, "100");
      assert.equal(linkedValues.transformerTotalCapacity, "1045");
      assert.equal(linkedValues.transformerLoadPct, "70");
      assert.equal(linkedValues.transformerActualKva, "70");
      assert.equal(linkedValues.transformerInBaseline, "待核");
      assert.equal(projectDefaults.transformerLoadPct?.requiresVerification, true);
      assert.equal(projectDefaults.transformerActualKva?.requiresVerification, true);
      assert.equal(calculations.transformerEfficiency?.value, null);
      assert.equal(calculations.powerFactor?.value, null);
      assert.equal(calculations.transformerBaselineBoundaryReview?.value, null);
      assert.equal(linkedValues.transformerAuditSavingKwh, "2397");
      assert.equal(linkedValues.transformerAuditElectricityPrice, "0.6818");
      assert.equal(calculations.basisElectricityPrice?.value, .66);
      for (const [id, expected] of Object.entries({ transformerRouteLossBeforeKwh: "8979", transformerRouteLossAfterKwh: "6612",
        transformerRouteSavingKwh: "2367", transformerRefIdleSavingKwh: "1358", transformerRefLoadSavingKwh: "1009",
        transformerAuditSavingCost: "1634", transformerAuditSavingCostDisplayWan: "0.16", transformerAuditSavingCoal: "0.29" })) {
        assert.equal(calculations[id]?.displayValue, expected, id);
      }
      assert.ok(Math.abs(calculations.transformerAuditSavingDeltaKwh!.value! - 30.486) < .000001);
      assert.ok(Math.abs(calculations.transformerRefIdleSavingKwh!.value! + calculations.transformerRefLoadSavingKwh!.value!
        - calculations.transformerRouteSavingKwh!.value!) < .000001);
      assert.equal(calculations.transformerBasisSavingKwh?.value, null);
      assert.match(calculations.transformerBasisSavingKwh?.issues?.[0]?.message ?? "", /计费表位置和基准年电费清单/u);
      assert.equal(linkedValues.electricityCarbonFactor, "0.5897");
      assert.equal(projectDefaults.electricityCarbonFactor?.requiresVerification, true);
      assert.ok(Math.abs(calculations.transformerAuditSavingCarbon!.value! - 2397 * 0.5897 / 1000) < 1e-8);

      const metered = { ...values, transformerCapacity: "100", transformerInBaseline: "是", electricityCarbonFactor: "0.5884" };
      const provisional = (await workbench.calculate({ values: metered })).calculations;
      assert.equal(provisional.transformerLoadUsedPct?.value, 70);
      assert.equal(provisional.transformerVerifiedLoadPct?.value, null);
      assert.equal(provisional.transformerBaselineBoundaryReview?.displayValue, "原损耗已计入");
      assert.equal(provisional.transformerBasisSavingKwh?.value, null);
      assert.match(provisional.transformerBasisSavingKwh?.issues?.[0]?.message ?? "", /初算默认值/u);
      const confirmedMeasure = (await workbench.calculate({ values: { ...metered, transformerActualKva: "70" } })).calculations;
      assert.equal(confirmedMeasure.transformerVerifiedLoadPct?.value, 70);
      assert.equal(confirmedMeasure.transformerBasisSavingKwh?.value, confirmedMeasure.transformerRouteSavingKwh?.value);
      const measuredLoad = await workbench.calculate({ values: { ...metered, transformerCapacity: "125", transformerActualKva: "75" } });
      assert.equal(measuredLoad.linkedValues.transformerLoadPct, "60");
      assert.equal(measuredLoad.calculations.transformerLoadUsedPct?.value, 60);
      assert.equal(measuredLoad.calculations.transformerVerifiedLoadPct?.value, 60);
      const conflict = (await workbench.calculate({ values: { ...metered, transformerActualKva: "55", transformerLoadPct: "60" } })).calculations;
      assert.equal(conflict.transformerLoadUsedPct?.value, null);
      assert.match(conflict.transformerBasisSavingKwh?.issues?.[0]?.message ?? "", /单台负载率与该台实际负载÷额定容量不一致/u);
      const referenceLoad = await workbench.calculate({ values: { ...metered, transformerCapacity: "125", transformerRefLoadPct: "60" } });
      assert.equal(referenceLoad.linkedValues.transformerActualKva, "75");
      assert.equal(referenceLoad.calculations.transformerLoadUsedPct?.value, 60);
      assert.equal(referenceLoad.calculations.transformerBasisSavingKwh?.value, null);
      const verified = (await workbench.calculate({ values: { ...metered, transformerLoadPct: "60" } })).calculations;
      assert.equal(verified.transformerVerifiedLoadPct?.value, 60);
      const verifiedSaving = (155 + 235 * .6 ** 2) * 8760 / 1000;
      assert.ok(Math.abs(verified.transformerBasisSavingKwh!.value! - verifiedSaving) < .000001);
      assert.ok(Math.abs(verified.transformerSavingCost!.value! - verifiedSaving * .66) < .000001);
      const two = (await workbench.calculate({ values: { ...metered, transformerLoadPct: "60", transformerRetrofitCount: "2",
        transformerCount: "7", transformerTotalCapacity: "2200" } })).calculations;
      assert.equal(two.transformerAuditTotalSavingKwh?.value, 2397 * 2);
      assert.equal(two.transformerLoadUsedPct?.value, 60);
      assert.ok(Math.abs(two.transformerBasisSavingKwh!.value! - verifiedSaving * 2) < .000001);
      assert.equal(verified.transformerRouteSavingKwh?.value, calculations.transformerRouteSavingKwh?.value);
      assert.equal(verified.transformerAuditSavingCost?.value, calculations.transformerAuditSavingCost?.value);
      const excluded = (await workbench.calculate({ values: { ...metered, transformerInBaseline: "否" } })).calculations;
      assert.equal(excluded.transformerBaselineBoundaryReview?.displayValue, "原损耗未计入");
      assert.equal(excluded.transformerBasisSavingKwh?.value, 0);
      const unknown = (await workbench.calculate({ values: { ...metered, transformerInBaseline: "", transformerLoadPct: "60",
        transformerNewIdleW: "290", transformerNewLoadW: "1500" } })).calculations;
      assert.equal(unknown.transformerBasisSavingKwh?.value, null);
      assert.deepEqual(unknown.transformerBasisSavingKwh?.issues?.[0]?.fields, ["transformerInBaseline"]);

      const adjusted = await workbench.calculate({ values: { ...values, electricityCarbonFactor: "0.5884", transformerAuditElectricityPrice: "0.75",
        transformerLoadPct: "70", transformerInBaseline: "是" } });
      assert.equal(adjusted.calculations.transformerAuditSavingCarbon?.displayValue, "1.41");
      assert.equal(adjusted.calculations.transformerAuditSavingCost?.displayValue, "1798");
      assert.ok(Math.abs(adjusted.calculations.transformerBasisSavingKwh!.value! - 2366.514) < .000001);
      assert.equal((await workbench.calculate({ values: { projectName: "其他办公楼" } })).projectDefaults.transformerAuditElectricityPrice, undefined);
    });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("opening an existing draft restores linked transformer summaries and archives affected edits", async () => {
  const { account, folder, open } = await fixture();
  try {
    const task = open();
    await task.use(null, true, async workbench => {
      await workbench.mutate("save", { revision: 0, values: { transformerLoadPct: "60", transformerInBaseline: "是" }, confirm: true }, context);
      const file = path.join(folder(), "office.json");
      const stored = JSON.parse(await readFile(file, "utf8"));
      const superseded = { p252: "原节电测算", p270: "原汇总", "t15-r6-c1-p0": "旧值" };
      stored.templateVersion = 23;
      stored.state.edits = { ...superseded, p250: "原投资说明", p264: "原汇总说明" };
      await writeFile(file, JSON.stringify(stored));
      const migrated = await workbench.view();
      assert.deepEqual(Object.keys(migrated.state.edits).sort(), ["p250", "p264"]);
      assert.equal(migrated.state.edits.p250, "原投资说明");
      const updatedNote = migrated.state.edits.p264;
      assert.ok(Array.isArray(updatedNote));
      assert.equal(updatedNote[0], "原汇总说明");
      assert.ok(updatedNote.some(part => typeof part !== "string" && part.field === "rainDesignSavingCost"));
      assert.ok(!updatedNote.some(part => typeof part !== "string" && ["annualWaterSavingCost", "annualIncrementalOpexUsed", "annualRealizableNetSaving"].includes(part.field)));
      assert.equal(migrated.state.values.transformerLoadPct, "60");
      assert.equal(migrated.state.values.transformerInBaseline, "是");
      await workbench.mutate("save", { revision: migrated.state.revision, confirm: true }, context);
      assert.deepEqual(JSON.parse(await readFile(file, "utf8")).retiredTemplateData.edits, superseded);
    });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("a saved rainwater draft retains confirmed investment and archives retired sizing and price inputs", async () => {
  const { account, folder, open } = await fixture();
  try {
    await open().use(null, true, async workbench => {
      const values = { waterM3: "4025", waterTargetPct: "3", waterPrice: "5.5", waterInvestment: "15500",
        rainTankVolume: "1", rainEffectiveReuseM3: "70", rainReplaceableDemandM3: "90" };
      await workbench.mutate("save", { revision: 0, values, confirm: true }, context);
      const file = path.join(folder(), "office.json");
      const stored = JSON.parse(await readFile(file, "utf8"));
      const retired = { rainBuildings: "11", rainUnitsPerBuilding: "1", rainBaseUnitCost: "1049", rainOtherMeasuresBaseCost: "353600" };
      const formerSetup = ["按", { field: "rainBuildings" }, "栋建筑每栋楼下设置", { field: "rainUnitsPerBuilding" },
        "套、", { field: "rainTankVolume" }, "m³ 室外耐候 PE 回收桶估算，公称总容积", { field: "rainTotalVolume" },
        "m³。现场核对落水管。"];
      const formerSavings = [
        "基准年用水量取表1-3同范围数据。按基准年用水量×目标节水率、有效雨水回用量、可替代自来水需求三者的较小值，预计年节水",
        { field: "rainSavedWater" }, "m³。有效回用量依据", { field: "rainSavingsSource" },
        "核定。年节约水费（元）＝核定替代水量（m³）×适用水价（元/m³）。雨水回收桶",
        { field: "rainTotalUnits" }, "套，预计投资", { field: "rainInvestmentEstimateWan" }, "。保留回用端计量要求。",
      ];
      stored.templateVersion = 36;
      stored.state.values = { ...values, ...retired };
      stored.state.edits = { p215: formerSetup, p217: formerSavings, p264: ["可兑现年节约水费", { field: "annualRealizableWaterSavingCost" }, "元。"] };
      await writeFile(file, JSON.stringify(stored));

      const migrated = await workbench.view();
      assert.deepEqual(migrated.state.values, values);
      assert.equal(migrated.calculations.rainTotalVolume?.value, null);
      assert.equal(migrated.calculations.waterInvestmentUsed?.value, 15500);
      assert.equal(migrated.calculations.rainSavedWater?.value, 120.75);
      assert.deepEqual(migrated.state.edits.p215, ["本项目拟配置", { field: "rainTotalUnits" }, "套室外耐候 PE 回收桶，单套公称容积",
        { field: "rainTankVolume" }, "m³，公称总容积", { field: "rainTotalVolume" }, "m³。现场核对落水管。"]);
      assert.deepEqual(migrated.state.edits.p217, [
        "基准年用水量取表1-3同范围数据，乘以设计节水率后，预计年节水", { field: "rainSavedWater" },
        "m³。预计年节约水费按设计节水量乘以测算水价计算。雨水回收投资",
        { field: "waterInvestmentUsed" }, "元。保留回用端计量要求。",
      ]);
      assert.deepEqual(migrated.state.edits.p264, ["预计年节约水费", { field: "annualWaterSavingCost" }, "元。"]);
      await workbench.mutate("save", { revision: migrated.state.revision, confirm: true }, context);
      const archived = JSON.parse(await readFile(file, "utf8")).retiredTemplateData;
      assert.deepEqual(archived.values, retired);
      assert.deepEqual(archived.edits.p215, formerSetup);
      assert.deepEqual(archived.edits.p217, formerSavings);
    });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("transformer investment migration archives estimated costs and preserves a confirmed total", async () => {
  const { account, folder, open } = await fixture();
  try {
    await open().use(null, true, async workbench => {
      await workbench.mutate("save", { revision: 0, values: { transformerInvestment: "46400", transformerRetrofitCount: "1" }, confirm: true }, context);
      const file = path.join(folder(), "office.json");
      const stored = JSON.parse(await readFile(file, "utf8"));
      const retired = { transformerBaseUnitCost: "30000", transformerOtherMeasuresBaseCost: "333600" };
      const oldInvestment = [
        "保留现场核查记录。单台购置、运输、安装和试验调试基础费用预计为", { field: "transformerBaseUnitCost" },
        "元/台。按项目预算分摊，本项投资预计为", { field: "transformerInvestmentUsed" }, "元。保留设备核验要求。",
      ];
      stored.templateVersion = 38;
      Object.assign(stored.state.values, retired);
      stored.provenance = { transformerInvestment: "核定报价", transformerBaseUnitCost: "旧分摊底稿" };
      stored.state.edits = { p250: oldInvestment, "t14-r6-c2-p0": "49200", "t15-r6-c6-p0": "49200", p248: "保留技术路线。" };
      await writeFile(file, JSON.stringify(stored));

      const migrated = await workbench.view();
      assert.deepEqual(migrated.state.values, { transformerInvestment: "46400", transformerRetrofitCount: "1" });
      assert.deepEqual(migrated.state.edits, {
        p248: "保留技术路线。",
        p250: ["保留现场核查记录。变压器改造投资按核定含税总额计列，金额为", { field: "transformerInvestmentUsed" }, "元。保留设备核验要求。"],
      });
      assert.equal(migrated.calculations.transformerInvestmentUsed?.value, 46400);
      assert.equal(migrated.finance.groups.flatMap(group => group.fields).find(field => field.id === "transformerInvestment")?.value, "46400");

      await workbench.mutate("save", { revision: migrated.state.revision, confirm: true }, context);
      const persisted = JSON.parse(await readFile(file, "utf8"));
      assert.deepEqual(persisted.retiredTemplateData.values, retired);
      assert.equal(persisted.retiredTemplateData.provenance.transformerBaseUnitCost, "旧分摊底稿");
      assert.equal(persisted.provenance.transformerInvestment, "核定报价");
      assert.deepEqual(persisted.retiredTemplateData.edits, { p250: oldInvestment, "t14-r6-c2-p0": "49200", "t15-r6-c6-p0": "49200" });

      delete stored.state.values.transformerInvestment;
      await writeFile(file, JSON.stringify(stored));
      const unconfirmed = await workbench.view();
      assert.equal(unconfirmed.calculations.transformerInvestmentUsed?.value, null);
      assert.ok(unconfirmed.calculations.transformerInvestmentUsed?.missing.includes("transformerInvestment"));
      assert.equal(unconfirmed.finance.groups.flatMap(group => group.fields).find(field => field.id === "transformerInvestment")?.value, "");
    });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});

test("Hui County design defaults drive the target, benchmarking and photovoltaic sizing checks", async () => {
  const { account, open } = await fixture();
  try {
    await open().use(null, true, async workbench => {
      const values = {
        projectName: "辉县市市委政府大院", baselineYear: "2025", waterM3: "4025", waterPrice: "5.5", occupants: "1500",
        applicableBenchmark: "DB41/T 1960.1—2020",
        historyElectricityKwh1: "132000", historyElectricityKwh2: "140000", historyElectricityKwh3: "148000",
        solarInverterCount: "2", solarInverterKw: "50", rainTotalUnits: "11", rainTankVolume: "1",
      };
      const { calculations, linkedValues, projectDefaults, finance } = await workbench.calculate({ values });
      assert.equal(linkedValues.waterTargetPct, "3");
      assert.equal(calculations.proposalWaterTargetPct?.value, 3);
      assert.equal(calculations.proposalTargetWaterSaving?.value, 120.75);
      assert.equal(projectDefaults.rainBaseUnitCost, undefined);
      assert.equal(linkedValues.rainBaseUnitCost, undefined);
      assert.equal(calculations.waterInvestmentUsed?.value, null);
      assert.deepEqual(calculations.waterInvestmentUsed?.directInput, { field: "waterInvestment", label: "雨水回收投资总额" });
      assert.equal(calculations.rainTotalVolume?.value, 11);
      assert.equal(finance.groups.flatMap(group => group.fields).find(field => field.id === "waterInvestment")?.value, "");
      assert.equal(calculations.rainSavedWater?.value, 120.75);
      assert.equal(calculations.rainWaterValue?.value, 120.75 * 5.5);
      assert.equal(calculations.waterPayback?.value, null);
      assert.equal(calculations.rainDesignPayback?.value, null);
      assert.deepEqual(calculations.rainDesignPayback?.adjustableInputs, ["waterTargetPct", "waterM3", "waterPrice", "waterInvestment"]);
      assert.deepEqual(calculations.rainDesignSavingCost?.adjustableInputs, ["waterTargetPct", "waterM3", "waterPrice"]);
      assert.equal(calculations.policy2030WaterPerPersonComparison?.displayValue, "预计达到参考目标");
      assert.equal(linkedValues.benchmarkAnnualUseHours, "2500");
      assert.equal(calculations.benchmarkTimeCorrectionFactor?.value, 1);
      assert.deepEqual(calculations.benchmarkTimeCorrectionFactor?.adjustableInputs, ["benchmarkAnnualUseHours"]);
      assert.equal(linkedValues.solarHorizontalIrradiation, "1360");
      assert.equal(projectDefaults.solarHorizontalIrradiation?.sources?.length, 2);
      assert.equal(linkedValues.solarStorageMode, "无储能");
      assert.equal(calculations.solarAnnualElectricityUsedKwh?.value, 140000);
      assert.ok(Math.abs((calculations.solarCapacityKw?.value ?? NaN) - 86.86363636) < .000001);
      assert.equal(calculations.solarPanelCount?.value, 158);
      assert.equal(calculations.solarMaxDcAcRatio?.value, 1.8);
      assert.deepEqual(calculations.solarMaxDcAcRatio?.adjustableInputs, ["solarHorizontalIrradiation", "solarStorageMode"]);

      const overrides = await workbench.calculate({ values: { ...values, waterTargetPct: "4", benchmarkAnnualUseHours: "3500",
        solarHorizontalIrradiation: "1500", waterInvestment: "11000" } });
      assert.equal(overrides.calculations.proposalTargetWaterSaving?.value, 161);
      assert.equal(overrides.calculations.rainDesignPayback?.value, 11000 / (161 * 5.5));
      assert.equal(overrides.calculations.annualWaterSavingCost?.value, 161 * 5.5);
      assert.equal(overrides.calculations.waterInvestmentUsed?.value, 11000);
      assert.equal(overrides.calculations.benchmarkTimeCorrectionFactor?.value, 0.8);
      assert.equal(overrides.calculations.solarMaxDcAcRatio?.value, 1.5);
      const withStorage = await workbench.calculate({ values: { ...values, solarStorageMode: "有储能" } });
      assert.equal(withStorage.calculations.solarMaxDcAcRatio?.value, null);
      assert.match(withStorage.calculations.solarDcAcRatioCheck?.displayValue ?? "", /按耦合方式/u);
    });
  } finally {
    await rm(account, { recursive: true, force: true });
  }
});
