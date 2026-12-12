import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { TRANSFORMER_EFFICIENCY_TOOL_REQUEST } from "./office-chat-intent.js";
import { calculateOfficeFields } from "./office-formulas.js";
import { calculateTransformerEfficiency, reviewTransformerEfficiencyInputs } from "./transformer-efficiency.js";
import { EnergyWorkbench, publicEnergySnapshot } from "./workbench.js";

const auditedInputs = {
  transformerRetrofitCount: "1 台", transformerCapacity: "100 kVA", transformerHours: "8,760 h",
  transformerOldIdleW: "290 W", transformerNewIdleW: "135 W", transformerOldLoadW: "1,500 W", transformerNewLoadW: "1,265 W",
  transformerRefLoadPct: "70%", transformerAuditSavingKwh: "2,397 kWh", transformerAuditElectricityPrice: "0.6818 元/kWh",
  transformerActualKva: "60 kVA", transformerInBaseline: "是",
  electricityCarbonFactor: "0.5896 kgCO₂/kWh", transformerInvestment: "4.64 万元",
};

test("transformer measurement reuses the proposal formulas across audit, reference and verified load", () => {
  const inputs = reviewTransformerEfficiencyInputs(auditedInputs);
  const result = calculateTransformerEfficiency(inputs);
  const { calculations } = result;
  assert.equal(result.status, "complete");
  assert.equal(calculations.transformerAuditTotalSavingKwh?.value, 2_397);
  assert.equal(calculations.transformerRefLossBeforeKwh?.value, 8_979);
  assert.ok(Math.abs(calculations.transformerRefLossAfterKwh!.value! - 6612.486) < 1e-8);
  assert.ok(Math.abs(calculations.transformerRefSavingKwh!.value! - 2366.514) < 1e-8);
  assert.ok(Math.abs(calculations.transformerAuditSavingDeltaKwh!.value! - 30.486) < 1e-8);
  assert.equal(calculations.transformerVerifiedLoadPct?.value, 60);
  assert.ok(Math.abs(calculations.transformerBasisSavingKwh!.value! - 2098.896) < 1e-8);
  assert.ok(Math.abs(calculations.transformerRefSavingCoal!.value! - 2366.514 * 0.1229 / 1_000) < 1e-8);
  assert.ok(Math.abs(calculations.transformerBasisSavingCarbon!.value! - 2098.896 * 0.5896 / 1_000) < 1e-8);
  assert.equal(calculations.transformerInvestmentUsed?.value, 46_400);
  const proposal = calculateOfficeFields(inputs);
  for (const [id, calculated] of Object.entries(calculations)) assert.deepEqual(calculated, proposal[id]);
  assert.equal(calculations.totalInvestment, undefined);
});

test("transformer measurement leaves unavailable verification and investment pending", () => {
  const pending = calculateTransformerEfficiency(reviewTransformerEfficiencyInputs({
    ...auditedInputs, transformerActualKva: "", transformerInBaseline: "待核", transformerInvestment: "", electricityCarbonFactor: "",
  }));
  assert.equal(pending.status, "partial");
  assert.equal(pending.calculations.transformerAuditTotalSavingKwh?.value, 2_397);
  assert.equal(pending.calculations.transformerAuditSavingCarbon?.value, null);
  assert.equal(pending.calculations.transformerRefSavingCarbon?.value, null);
  assert.equal(pending.calculations.transformerBasisSavingKwh?.value, null);
  assert.equal(pending.calculations.transformerInvestmentUsed?.value, null);
  assert.ok(pending.calculations.transformerInvestmentUsed?.missing.includes("transformerInvestment"));
  const excluded = calculateTransformerEfficiency(reviewTransformerEfficiencyInputs({ ...auditedInputs, transformerInBaseline: "否" }));
  assert.equal(excluded.calculations.transformerBasisSavingKwh?.value, 0);
  assert.equal(excluded.calculations.transformerBasisSavingCarbon?.value, 0);
  assert.ok(excluded.calculations.transformerSavingKwh!.value! > 0);
  const conflict = calculateTransformerEfficiency(reviewTransformerEfficiencyInputs({ ...auditedInputs, transformerLoadPct: "70%" }));
  assert.equal(conflict.status, "partial");
  assert.equal(conflict.calculations.transformerBasisSavingKwh?.value, null);
  assert.match(conflict.calculations.transformerVerifiedLoadPct?.issues?.[0]?.message ?? "", /不一致/u);
});

test("transformer input review rejects unsupported cost formulas and invalid equipment data", () => {
  assert.throws(() => reviewTransformerEfficiencyInputs({ transformerBaseUnitCost: "46,400" }), /不支持的参数/u);
  assert.throws(() => reviewTransformerEfficiencyInputs({ transformerInvestment: "4.64 kWh" }), /数值及单位/u);
  assert.throws(() => reviewTransformerEfficiencyInputs({ transformerRetrofitCount: "1.5 台" }), /数值及单位/u);
  assert.throws(() => reviewTransformerEfficiencyInputs({ transformerRefLoadPct: "110%" }), /数值及单位/u);
  assert.throws(() => reviewTransformerEfficiencyInputs({ transformerInBaseline: "也许" }), /购电计量边界/u);
});

test("transformer card keeps draft defaults outside the verified calculation and preserves the proposal", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-transformer-efficiency-")));
  try {
    const context = { signal: new AbortController().signal, assertCurrent: async () => {} };
    const workbench = new EnergyWorkbench(home, path.join(home, "workspace"), "");
    const saved = await workbench.mutate("save", { revision: 0, values: {
      projectName: "辉县市市委市政府办公大院合同能源管理项目", electricityCarbonFactor: "0.5896", transformerInvestment: "46400",
      electricityKwh: "20000", electricityCost: "14000",
    } }, context);
    assert.equal(saved.projectDefaults.transformerActualKva?.requiresVerification, true);
    const opened = await workbench.mutate("chat", { revision: saved.state.revision, message: TRANSFORMER_EFFICIENCY_TOOL_REQUEST }, context);
    const card = publicEnergySnapshot(opened).transformerEfficiency!;
    assert.equal(card.inputs.transformerRefLoadPct, "70");
    assert.equal(card.inputs.transformerActualKva, undefined);
    assert.equal(card.inputs.transformerLoadPct, undefined);
    assert.equal(card.inputs.transformerInBaseline, "待核");
    assert.equal(card.inputs.transformerInvestment, "46400");
    assert.equal(card.inputs.electricityPrice, "0.7");
    const request = { id: card.id, transformerEfficiencyRevision: card.revision };
    const reviewed = await workbench.mutate("transformer-efficiency", { ...request, op: "review", inputs: {
      ...card.inputs, transformerActualKva: "60", transformerInBaseline: "是", transformerInvestment: "48000",
    } }, context);
    assert.equal(reviewed.transformerEfficiency?.preview?.status, "complete");
    const confirmed = await workbench.mutate("transformer-efficiency", {
      ...request, op: "confirm", transformerEfficiencyRevision: reviewed.transformerEfficiency!.revision,
    }, context);
    assert.deepEqual(confirmed.transformerEfficiency?.result, reviewed.transformerEfficiency?.preview);
    assert.equal(confirmed.transformerEfficiency?.result?.calculations.transformerInvestmentUsed?.value, 48_000);
    assert.ok(Math.abs(confirmed.transformerEfficiency!.result!.calculations.transformerSavingCost!.value! - 1469.2272) < 1e-8);
    assert.deepEqual(confirmed.state.values, saved.state.values);
    const fresh = await workbench.mutate("transformer-efficiency", { op: "start", revision: confirmed.state.revision }, context);
    assert.deepEqual(fresh.transformerEfficiency?.previousResult, { operationId: card.id, result: confirmed.transformerEfficiency?.result });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
