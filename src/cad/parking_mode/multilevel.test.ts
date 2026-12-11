import assert from "node:assert/strict";
import { test } from "node:test";
import { rectangle } from "./geometry.js";
import { generateMultilevelParkingPlans, type MultilevelParkingInput } from "./multilevel.js";
import type { ParkingRuleInput } from "./catalog.js";

const project: ParkingRuleInput = { scene: "underground", project: "new", use: "fleet" };

function sample(): MultilevelParkingInput {
  return {
    levels: [
      { floor: -1, input: { boundary: rectangle(0, 0, 72, 50), entrances: [
        { id: "street", start: [26, 0], end: [33, 0], direction: "both" },
      ], clearHeight: 2.6, goals: { total: 12 } } },
      { floor: -2, input: { boundary: rectangle(200, 0, 272, 50), entrances: [], clearHeight: 2.6, goals: { total: 12 } } },
    ],
    rampLinks: [{ id: "R", from: { floor: -1, center: [29.5, 50] }, to: { floor: -2, center: [229.5, 0] },
      direction: "both", clearWidth: 7, clearHeight: 2.6, slopePercent: 8, shape: "straight", lengthMeters: 15 }],
    goals: { total: 24, priority: "circulation" },
  };
}

test("connects same-drawing underground floor plans through a nominated ramp and rounds accessibility once", () => {
  const input = sample();
  const result = generateMultilevelParkingPlans(input, project);
  const candidate = result.candidates[0]!;
  assert(candidate, JSON.stringify(result.diagnostics));
  assert.equal(candidate.metrics.total, 24);
  assert.equal(candidate.metrics.connectedStalls, 24);
  assert.equal(candidate.metrics.accessible, 1);
  assert.deepEqual(candidate.floors.map(({ floor, metrics }) => [floor, metrics.total]), [[-1, 12], [-2, 12]]);
  assert(candidate.floors[1]!.metrics.circulation!.averageAccessMeters > candidate.floors[0]!.metrics.circulation!.averageAccessMeters + 30);
  assert(candidate.features.filter(feature => feature.kind === "stall").every(feature => feature.floor !== undefined));
  assert.equal(new Set(candidate.features.map(feature => feature.id)).size, candidate.features.length);
  assert(candidate.diagnostics.some(item => item.code === "evacuation_review" && item.severity === "warning"));
  assert(result.search?.exhaustive);
  assert.deepEqual(result, generateMultilevelParkingPlans(input, project));
  const invalidDrawing = generateMultilevelParkingPlans(input, project, { validateCandidate: () => false });
  assert.equal(invalidDrawing.candidates.length, 0);
  assert.equal(invalidDrawing.search?.baselineBest, undefined);
});

test("a one-way down ramp does not act like an exterior exit, while separate up and down ramps work", () => {
  const input = sample();
  input.rampLinks[0]!.direction = "fromTo";
  const failed = generateMultilevelParkingPlans(input, project);
  assert.equal(failed.candidates.length, 0);
  assert(failed.diagnostics.some(item => item.code === "ramp_direction_unreachable"));

  input.rampLinks.push({ ...input.rampLinks[0]!, id: "return", from: { floor: -2, center: [246, 50] },
    to: { floor: -1, center: [46, 0] } });
  const connected = generateMultilevelParkingPlans(input, project);
  assert.equal(connected.candidates[0]?.floors.find(floor => floor.floor === -2)?.metrics.connectedStalls, 12);

  input.levels[1]!.input.obstacles = [rectangle(200, 22, 272, 27)];
  const split = generateMultilevelParkingPlans(input, project);
  assert.equal(split.candidates.length, 0, "entry and exit portals on separate traffic graphs cannot fake connectivity");
});

test("a confirmed zero-stall middle level remains a real transit graph", () => {
  const input = sample();
  input.levels[1]!.input.goals!.total = 0;
  input.levels.push({ floor: -3, input: { boundary: rectangle(400, 0, 472, 50),
    entrances: [], clearHeight: 2.6, goals: { total: 12 } } });
  input.rampLinks.push({ ...input.rampLinks[0]!, id: "R2", from: { floor: -2, center: [229.5, 50] },
    to: { floor: -3, center: [429.5, 0] } });
  const result = generateMultilevelParkingPlans(input, project);
  const candidate = result.candidates[0]!;
  assert(candidate, JSON.stringify(result.diagnostics));
  assert.deepEqual(candidate.floors.map(({ floor, metrics }) => [floor, metrics.total]), [[-1, 12], [-2, 0], [-3, 12]]);
  assert(candidate.features.some(feature => feature.floor === -2 && feature.kind === "road"));
  assert(candidate.floors[2]!.metrics.circulation!.averageAccessMeters > 60);
  assert.equal(result.search?.method, "genetic");
  assert((result.search?.evaluated ?? Infinity) <= 48);
});

test("honours an interior ramp landing and rejects invalid ramp clearance or steepness", () => {
  const input = sample();
  const ramp = input.rampLinks[0]!;
  ramp.to = { floor: -2, center: [229.5, 8], approach: [229.5, 10] };
  ramp.footprints = [{ floor: -2, polygon: rectangle(225.5, 0, 233.5, 8) }];
  const accepted = generateMultilevelParkingPlans(input, project);
  assert(accepted.candidates[0]?.features.some(feature => feature.floor === -2 && feature.kind === "ramp" && feature.retained));
  delete ramp.to.approach;
  assert(generateMultilevelParkingPlans(input, project).diagnostics.some(item => item.code === "ramp_portal"));
  ramp.clearHeight = 1.5;
  ramp.slopePercent = 30;
  ramp.clearWidth = 2;
  const rejected = generateMultilevelParkingPlans(input, project);
  assert.equal(rejected.candidates.length, 0);
  for (const code of ["ramp_width", "ramp_height", "ramp_slope", "ramp_transition"]) {
    assert(rejected.diagnostics.some(item => item.code === code));
  }
});

test("checks provided fire compartments and egress thresholds and retains missing-data review on other floors", () => {
  const input = sample(), level = input.levels[0]!;
  level.fireCompartments = [rectangle(0, 0, 72, 50)];
  level.fireCompartmentMaxArea = 4000;
  level.evacuationPaths = [[[29.5, 0], [29.5, 6]]];
  level.evacuationExits = [[29.5, 0]];
  level.evacuationMaxDistanceMeters = 7;
  const accepted = generateMultilevelParkingPlans(input, project);
  assert(accepted.candidates.length);
  assert(accepted.candidates[0]!.diagnostics.some(item => item.code === "evacuation_review" && item.message.startsWith("B2 ")));
  assert(!accepted.candidates[0]!.diagnostics.some(item => item.code === "evacuation_review" && item.message.startsWith("B1 ")));
  level.evacuationMaxDistanceMeters = 4;
  level.fireCompartmentMaxArea = 3000;
  const rejected = generateMultilevelParkingPlans(input, project);
  assert.equal(rejected.candidates.length, 0);
  assert(rejected.diagnostics.some(item => item.code === "evacuation_distance"));
  assert(rejected.diagnostics.some(item => item.code === "fire_compartment_area"));
});

test("preserves a total-only preview and blocks a project with an additional charging shortfall", () => {
  const input = sample();
  input.goals!.total = 100;
  const preview = generateMultilevelParkingPlans(input, project, { capacityPreview: true });
  assert.equal(preview.candidates[0]?.metrics.shortfall.total, 76);
  assert(preview.diagnostics.some(item => item.code === "preview_capacity_shortfall"));
  input.goals!.chargingReady = 50;
  const rejected = generateMultilevelParkingPlans(input, project, { capacityPreview: true });
  assert.equal(rejected.candidates.length, 0);
  assert(rejected.diagnostics.some(item => item.code === "parking_shortfall" && item.message.includes("充电覆盖")));
});

test("B4 retained charging coverage cannot offset a minimum scoped to B1 through B3", () => {
  const input = sample();
  const lower = input.levels[1]!;
  lower.floor = -4;
  lower.input.goals = { total: 4 };
  lower.input.fixedStalls = [12, 19, 26, 33].map((y, i) => ({ id: `F${i}`, vehicle: "small", charging: "ready",
    polygon: rectangle(223.5, y, 226, y + 5.5), access: [[226, y + 2], [229.5, y + 2]] }));
  input.rampLinks[0]!.to.floor = -4;
  input.rampLinks[0]!.lengthMeters = 90;
  input.goals!.total = 16;
  input.chargingContext = { fixedResidential: 8 };
  const residential: ParkingRuleInput = { ...project, city: "北京", use: "residential", directBuild: false, housingType: "commercial" };
  const result = generateMultilevelParkingPlans(input, residential);
  assert.deepEqual(result.candidates[0]?.floors.map(floor => [floor.floor, floor.metrics.chargingReady]), [[-1, 12], [-4, 4]]);
  assert(result.search?.baselineBest && result.candidates.some(plan => plan.id === result.search?.baselineBest?.candidateId));

  input.levels[0]!.input.chargerZone = [rectangle(1, 1, 2, 2)];
  const blocked = generateMultilevelParkingPlans(input, residential, { capacityPreview: true });
  assert.equal(blocked.candidates.length, 0);
  assert(blocked.diagnostics.some(item => item.code === "parking_shortfall" && item.message.includes("充电覆盖 12 位")));
});
