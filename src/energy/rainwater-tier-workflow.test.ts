import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { EnergyWorkbench } from "./workbench.js";

const context = { signal: new AbortController().signal, assertCurrent: async () => {} };

function approximately(actual: number | null | undefined, expected: number, tolerance: number) {
  assert.equal(typeof actual, "number", "the confirmed outcome should contain this metric");
  assert.ok(Math.abs(actual! - expected) <= tolerance, `Expected ${actual} to be within ${tolerance} of ${expected}`);
}

test("confirms and reopens comparable rainwater tiers while preserving the existing selected plan", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-rainwater-tiers-")));
  try {
    const workspace = path.join(home, "workspace");
    const workbench = new EnergyWorkbench(home, workspace, "");
    const before = await workbench.view();
    const started = await workbench.mutate("rainwater", { op: "start", revision: before.state.revision }, context);
    const initial = started.rainwater!;
    assert.equal(initial.status, "choose");
    assert.equal(initial.inputs.mode, "sample");
    assert.equal(initial.result, undefined);

    const tierAssumptions = {
      waterPrice: 50,
      annualFixedOperatingCost: 50,
      annualOperatingCostPerUnit: 2,
      analysisYears: 15,
      discountRatePct: 4,
      netEnergySavingKwhPerM3: 0.5,
      netCarbonReductionKgCo2ePerM3: 0.25,
      sourceIds: ["QUOTE-2026-12", "METERING-2025"],
    };
    assert.notDeepEqual(initial.inputs.tierAssumptions, tierAssumptions);
    const action = (op: string, rainwaterRevision = initial.revision) => ({ op, id: initial.id, rainwaterRevision });
    await assert.rejects(workbench.mutate("rainwater", action("confirm"), context), { code: "ENERGY_RAINWATER_CONFIRM" });

    const reviewed = await workbench.mutate("rainwater", {
      ...action("review"), inputs: { ...initial.inputs, maxUnits: 16, tierAssumptions },
    }, context);
    assert.equal(reviewed.rainwater?.status, "review");
    assert.deepEqual(reviewed.rainwater?.inputs.tierAssumptions, tierAssumptions);
    assert.equal(reviewed.rainwater?.result, undefined);
    await assert.rejects(workbench.mutate("rainwater", action("confirm"), context), { code: "ENERGY_RAINWATER_REVISION" });

    const confirm = action("confirm", reviewed.rainwater!.revision);
    const done = await workbench.mutate("rainwater", confirm, context);
    assert.equal(done.rainwater?.status, "done");
    const result = done.rainwater?.result;
    assert.equal(result?.status, "feasible");
    assert.equal(result?.targetM3, 120.75);
    assert.equal(result?.units, 16);
    assert.equal(result?.investment, 53344);
    assert.equal(result?.annualReuseM3, 121.49185);
    assert.ok(result?.tiers);
    assert.deepEqual(result.tiers.map(tier => [tier.units, tier.investment, tier.eligible, tier.selected]), [
      [0, 0, true, false], [11, 36674, true, false], [16, 53344, true, true], [22, 73348, false, false],
    ]);
    assert.equal(new Set(result.tiers.map(tier => tier.id)).size, 4);
    assert.ok(result.tiers.every(tier => tier.sourceIds.includes("RAINWATER-HUIXIAN-PRESET-V1")));
    const selected = result.tiers.find(tier => tier.selected);
    assert.ok(selected?.meetsTarget);
    assert.deepEqual(new Set(selected.sourceIds), new Set([...tierAssumptions.sourceIds, "RAINWATER-HUIXIAN-PRESET-V1"]));
    assert.deepEqual(selected.missing, []);
    assert.equal(selected.annualWaterSavingM3, 121.49185);
    assert.equal(selected.annualOperatingCost, 82);
    const net = 121.49185 * 50 - 82;
    const expectedNpv = -53344 + Array.from({ length: 15 }, (_, year) => net / 1.04 ** (year + 1))
      .reduce((total, discounted) => total + discounted, 0);
    approximately(selected.annualNetBenefit, net, 0.005);
    approximately(selected.annualEnergySavingKwh, 121.49185 * 0.5, 0.005);
    approximately(selected.annualCarbonReductionTons, 121.49185 * 0.25 / 1000, 0.0005);
    approximately(selected.npv, expectedNpv, 0.05);
    approximately(selected.paybackYears, 53344 / net, 0.005);

    assert.deepEqual(done.state.values, before.state.values);
    const reopened = new EnergyWorkbench(home, workspace, "");
    const replayed = await reopened.mutate("rainwater", confirm, context);
    assert.equal(replayed.state.revision, done.state.revision);
    assert.deepEqual((await reopened.view()).rainwater, done.rainwater);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("rainwater uses project survey economics for a confirmed known-use installation", async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "ccagent-project-rainwater-economics-")));
  try {
    const workbench = new EnergyWorkbench(home, path.join(home, "workspace"), "");
    const surveyed = await workbench.mutate("survey-save", { revision: 0, values: {
      projectAddress: "陕西省西安市", waterM3: "1000", waterCost: "5000", waterTargetPct: "4",
      rainUnitAnnualM3: "25", rainUnitCost: "100", rainMaxUnits: "8", contractYears: "10", discountPct: "6",
      rainAnnualFixedOperatingCost: "12 元/年", rainAnnualOperatingCostPerUnit: "5 元/(套·年)",
      rainNetEnergySavingKwhPerM3: "-0.2 kWh/m³", rainNetCarbonReductionKgCo2ePerM3: "0",
    } }, context);
    const started = await workbench.mutate("rainwater", { op: "start", revision: surveyed.state.revision }, context);
    const card = started.rainwater!;
    assert.equal(card.inputs.mode, "known");
    assert.deepEqual(card.inputs.tierAssumptions, {
      waterPrice: 5, analysisYears: 10, discountRatePct: 6, annualFixedOperatingCost: 12, annualOperatingCostPerUnit: 5,
      netEnergySavingKwhPerM3: -0.2, netCarbonReductionKgCo2ePerM3: 0,
    });
    const reviewed = await workbench.mutate("rainwater", { op: "review", id: card.id, rainwaterRevision: card.revision,
      inputs: { ...card.inputs, tierAssumptions: { ...card.inputs.tierAssumptions, sourceIds: ["PROJECT-RAINWATER"] } },
    }, context);
    const done = await workbench.mutate("rainwater", { op: "confirm", id: card.id, rainwaterRevision: reviewed.rainwater!.revision }, context);
    const result = done.rainwater?.result?.tiers?.[0];
    assert.equal(result?.units, 2);
    assert.equal(result?.annualOperatingCost, 22);
    assert.equal(result?.annualNetBenefit, 228);
    assert.equal(result?.annualEnergySavingKwh, -10);
    assert.equal(result?.annualCarbonReductionTons, 0);
    assert.deepEqual(result?.sourceIds, ["PROJECT-RAINWATER"]);
    assert.deepEqual(result?.missing, []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
