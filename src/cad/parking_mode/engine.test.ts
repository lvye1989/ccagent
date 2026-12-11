import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveRules } from "./catalog.js";
import { parkingDrawingFeatures } from "./drawing.js";
import { generateParkingPlans, type ParkingCandidate, type ParkingInput } from "./engine.js";
import { EPSILON, RingIndex, add, cleanRing, containsRing, corridor, distance, left, midpoint, normalize, overlaps, rectangle, scale, subtract, type Point, type Ring } from "./geometry.js";
import { routeDistances, type RouteParent } from "./routing.js";
import { exploreParkingGenomes } from "./genetic.js";

const publicRules = resolveRules({ city: "成都", scene: "outdoor", project: "new", use: "public" });
const box: ParkingInput = {
  boundary: rectangle(0, 0, 150, 100),
  entrances: [
    { id: "south", start: [25, 0], end: [34, 0], direction: "both" },
    { id: "north", start: [100, 100], end: [109, 100], direction: "both" },
  ],
  floorSlopePercent: 1,
};

function checkStalls(candidate: ParkingCandidate, boundary: Ring, obstacles: Ring[] = []) {
  const occupied = new RingIndex(obstacles);
  for (const stall of candidate.features.filter(feature => feature.kind === "stall")) {
    assert(containsRing(boundary, stall.polygon), `outside: ${stall.id}`);
    assert(!occupied.overlaps(stall.polygon), `collision: ${stall.id}`);
    occupied.add(stall.polygon);
  }
  assert.equal(candidate.metrics.total, candidate.metrics.connectedStalls);
}

test("small genetic recipe spaces are fully enumerated and skip already evaluated inputs", () => {
  const visited = new Set(["1,2"]);
  const { evaluated, summary } = exploreParkingGenomes({
    sizes: [2, 3],
    baseline: [{ genome: [1, 2], value: 99 }],
    compare: (a, b) => b - a,
    evaluate(genome) {
      const key = genome.join(",");
      assert(!visited.has(key));
      visited.add(key);
      return genome[0]! + genome[1]!;
    },
  });
  assert.equal(evaluated.length, 5);
  assert.equal(visited.size, 6);
  assert.deepEqual({ method: summary.method, exhaustive: summary.exhaustive },
    { method: "enumerate", exhaustive: true });
});

test("genetic search keeps the evaluated baseline and moves the swappable opening inside its surveyed edge", () => {
  const rules = resolveRules({ scene: "outdoor", project: "new", use: "fleet" });
  const fixed = { id: "exit", start: [64, 65], end: [73, 65], direction: "exit" } as const;
  const input: ParkingInput = { boundary: rectangle(0, 0, 90, 65),
    entrances: [{ ...fixed, start: [...fixed.start], end: [...fixed.end] }],
    entranceRanges: [{ id: "entry", start: [8, 0], end: [59, 0], widthMeters: 8, direction: "entry" }],
    goals: { total: 48, priority: "circulation" }, green: true,
    layoutIds: ["perpendicular-double", "zoned-mixed"], floorSlopePercent: 1 };
  const baseline = generateParkingPlans(input, rules, { genetic: false }).candidates[0]!;
  const result = generateParkingPlans(input, rules, { genetic: true });
  assert(result.candidates.some(candidate => candidate.id === baseline.id));
  assert.equal(result.search?.method, "genetic");
  assert.equal(result.search?.evaluated, 48);
  assert.equal(result.search?.baselineBest?.candidateId, baseline.id);
  assert.equal(result.search?.baselineBest?.reviewOnly, false);
  assert(result.candidates[0]!.metrics.circulation!.averageAccessMeters < baseline.metrics.circulation!.averageAccessMeters);
  assert.notDeepEqual(result.candidates[0]!.entrances, baseline.entrances);
  for (const candidate of result.candidates) {
    const [exit, entry] = candidate.entrances!;
    assert.deepEqual(exit, fixed);
    assert.equal(entry?.direction, "entry");
    assert(Math.abs(Math.hypot(entry!.end[0] - entry!.start[0], entry!.end[1] - entry!.start[1]) - 8) < 1e-7);
    assert([entry!.start, entry!.end].every(([x, y]) => x >= 8 && x <= 59 && y === 0));
    assert.equal(candidate.diagnostics.some(issue => issue.severity === "error"), false);
  }
  const replay = generateParkingPlans(input, rules, { genetic: true });
  assert.deepEqual(replay, result);
});

test("a proposed entrance range crossing the site corner is rejected before layout", () => {
  const result = generateParkingPlans({ ...box, entranceRanges: [
    { id: "wrong-edge", start: [0, 20], end: [10, 0], widthMeters: 8, direction: "entry" },
  ] }, publicRules);
  assert.equal(result.attempted, 0);
  assert(result.diagnostics.some(issue => issue.code === "invalid_entrance_range"));
});

test("detects a concave crossing even when all stall corners are inside", () => {
  const notched = cleanRing([[0, 0], [6, 0], [6, 8], [4, 8], [4, 5], [2, 5], [2, 8], [0, 8]])!;
  assert.equal(containsRing(notched, rectangle(1, 6, 5, 7)), false);
  assert.equal(overlaps(rectangle(0, 0, 2, 2), rectangle(2, 0, 4, 2)), false);
  assert(overlaps(rectangle(0, 0, 2, 2), rectangle(0, 0, 2, 2)));
  assert.equal(cleanRing([[0, 0], [4, 4], [0, 4], [4, 0]]), undefined);
});

test("an installed charging quota scoped to small vehicles cannot be met on other vehicle bays", () => {
  const entrances = box.entrances.map((gate, i) => ({ ...gate, direction: i === 0 ? "entry" as const : "exit" as const }));
  const result = generateParkingPlans({ ...box, entrances, chargerEquipment: { width: 0.55, depth: 0.35 },
    goals: { total: 20, vehicles: { small: 15, largeTruck: 5 }, chargingInstalled: 3, chargingSmallInstalled: 2 } },
  resolveRules({ scene: "outdoor", project: "new", use: "fleet" }));
  assert(result.candidates.length);
  assert(result.candidates.every(plan => plan.metrics.chargingInstalled >= 3 && plan.features.filter(feature => feature.kind === "stall"
    && feature.vehicle === "small" && (feature.charging === "installed" || feature.charging === "fast")).length >= 2));
});

test("weights legal lane transitions by metres in both directions", () => {
  const moves = [[{ id: 1 }, { id: 2 }, { id: 5 }], [{ id: 4 }], [{ id: 3 }], [{ id: 4 }], [], [{ id: 4 }]];
  const previous = [[], [{ id: 0 }], [{ id: 0 }], [{ id: 2 }], [{ id: 1 }, { id: 3 }, { id: 5 }], [{ id: 0 }]];
  const active = new Set([0, 1, 2, 3, 4]);
  const lengths = [3, 40, 6, 7, 4, 1];
  const parents: (RouteParent<{ id: number }> | undefined)[] = [];
  const inbound = routeDistances([0], moves, active, lengths, parents);
  const outbound = routeDistances([4], previous, active, lengths);
  assert.equal(inbound[4], 20, "prefer more short segments to fewer long ones");
  assert.equal(parents[4]?.id, 3, "the shortest route must retain its selected movement");
  assert.equal(inbound[5], Infinity, "a shortcut outside the retained road cannot be used");
  assert.equal(inbound[2]! + outbound[2]! - lengths[2]!, 20, "the aisle segment must only be counted once");
  assert.equal(routeDistances([4], moves, active, lengths)[0], Infinity, "a one-way route cannot be reversed");
});

test("separate ports support mixed vehicle quotas and a fast-charging layout", () => {
  const input: ParkingInput = { ...box,
    entrances: box.entrances.map((gate, i) => ({ ...gate, direction: i === 0 ? "entry" : "exit" })),
    goals: { total: 20, vehicles: { largeTruck: 5, small: 15 }, chargingInstalled: 1, chargingFast: 1 },
    chargerEquipment: { width: 0.55, depth: 0.35 },
  };
  const result = generateParkingPlans(input, resolveRules({ scene: "outdoor", project: "new", use: "fleet" }));
  assert(result.candidates.length > 0, JSON.stringify(result.diagnostics));
  const plan = result.candidates[0]!;
  assert.equal(plan.metrics.vehicles.largeTruck, 5);
  assert.equal(plan.metrics.vehicles.small, 15);
  assert.equal(plan.metrics.chargingFast, 1);
  assert(plan.features.some(feature => feature.kind === "charger"));
  const access = plan.metrics.circulation!;
  assert.equal(access.measuredStalls, 20);
  assert(access.maxAccessMeters >= access.averageAccessMeters);
  checkStalls(plan, input.boundary);
});

test("keeps a fixed stall in the count and refuses an obstructed retained route", () => {
  const fixedStall = { id: "locked", polygon: rectangle(43, 3, 49, 5.7), vehicle: "small" as const,
    access: [[46, 5.7], [46, 8]] as [Point, Point] };
  const rules = resolveRules({ scene: "indoor", project: "retrofit", use: "commercial" });
  const input = { ...box, goals: { total: 20 }, fixedStalls: [fixedStall] };
  const result = generateParkingPlans(input, rules);
  assert(result.candidates.length > 0, JSON.stringify(result.diagnostics));
  assert.equal(result.candidates[0]!.metrics.retained, 1);
  assert.equal(result.candidates[0]!.metrics.newStalls, 19);
  assert.deepEqual(result.candidates[0]!.features.find(stall => stall.id === "locked")?.polygon, fixedStall.polygon);
  const blocked = generateParkingPlans({ ...input, obstacles: [rectangle(45, 6.9, 47, 8.5)] }, rules);
  assert.equal(blocked.candidates.length, 0);
  assert(blocked.diagnostics.some(issue => issue.code === "fixed_access_conflict"));
});

test("checks underground slope, floor geometry and residential EV-ready target", () => {
  const rules = resolveRules({ scene: "underground", project: "new", use: "residential", floor: -1 });
  const ramp = { path: [[29.5, 0], [29.5, 12]] as Point[], slopePercent: 9, width: 6, twoWay: true };
  const input: ParkingInput = { ...box, clearHeight: 2.6, ramp, goals: { total: 20 } };
  const result = generateParkingPlans(input, rules);
  assert(result.candidates.length > 0, JSON.stringify(result.diagnostics));
  assert.equal(result.candidates[0]!.metrics.chargingReady, 20);
  checkStalls(result.candidates[0]!, box.boundary, [rectangle(26.5, 0, 32.5, 12)]);
  const steep = generateParkingPlans({ ...input, ramp: { ...ramp, slopePercent: 19 } }, rules);
  assert.equal(steep.candidates.length, 0);
  assert(steep.diagnostics.some(issue => issue.code === "ramp_slope"));
});

test("keeps proposed geometry outside the project-provided swept path", () => {
  const protectedRing = rectangle(55, 38, 73, 58);
  const input = { ...box, protectedCirculation: [protectedRing], goals: { total: 20 } };
  const result = generateParkingPlans(input, publicRules);
  assert(result.candidates.length > 0, JSON.stringify(result.diagnostics));
  for (const candidate of result.candidates) {
    assert(candidate.features.some(feature => feature.kind === "turnaround" && feature.retained));
    assert(candidate.features.filter(feature => !feature.retained).every(feature => !overlaps(feature.polygon, protectedRing)));
  }
});

test("reserves the fitted curb pavement and curb faces before packing final bays and parking paths", () => {
  const input: ParkingInput = { ...box, goals: { total: 22, chargingReady: 3 }, layoutIds: ["perpendicular-double"] };
  const result = generateParkingPlans(input, publicRules, {
    maxCandidates: 1, capacityPreview: true, planCurbClearance: true, validateCandidate: plan => Boolean(plan.recipe?.curbClearance),
  });
  const plan = result.candidates[0];
  assert(plan?.recipe?.curbClearance && plan.interiorProtection, JSON.stringify(result.diagnostics));
  assert.equal(plan.metrics.total, 22);
  assert.equal(plan.metrics.chargingReady, 3);
  checkStalls(plan, input.boundary);

  const patches = new RingIndex(), faces = new RingIndex();
  const roadsAndExisting = plan.features.filter(f => f.retained || f.kind === "road" || f.kind === "turnaround" || f.kind === "green");
  const fitted = parkingDrawingFeatures(roadsAndExisting, {
    input, diagnostics: [], interiorProtection: { drive: plan.interiorProtection.drive, maneuvers: [] },
    onInteriorEdit(changes, curb) {
      for (const patch of changes) patches.add(patch);
      for (const [i, from] of curb.slice(0, -1).entries()) {
        const to = curb[i + 1]!;
        if (distance(from, to) > EPSILON) faces.add(corridor(from, to, .018));
      }
    },
  });
  assert(fitted.some(f => f.curbRole));
  for (const stall of plan.features.filter(f => f.kind === "stall")) assert(!patches.overlaps(stall.polygon));
  for (const maneuver of plan.interiorProtection.maneuvers) assert(!faces.overlaps(maneuver));
});

test("aligns back-to-back stalls on a skewed parcel and prunes unused road branches", () => {
  const boundary: Ring = [[10, 100], [95, 80], [55, 0], [0, 26], [0, 61]];
  const input: ParkingInput = { boundary, floorSlopePercent: 1, accessibleAccess: [6, 35],
    entrances: [
      { id: "west", start: [0, 30], end: [0, 42], direction: "both" },
      { id: "north", start: [31.25, 95], end: [44, 92], direction: "both" },
    ],
    layoutIds: ["perpendicular-double", "perpendicular-staggered", "zoned-mixed", "angled-60-herringbone"],
  };
  const rules = resolveRules({ scene: "outdoor", project: "new", use: "fleet" });
  const plans = generateParkingPlans({ ...input, goals: { total: 36 } }, rules);
  const candidate = plans.candidates[0]!;
  assert(candidate, JSON.stringify(plans.diagnostics));
  assert.equal(candidate.metrics.total, 36);
  assert.deepEqual(candidate.layoutIds, ["perpendicular-double"]);
  assert.equal(candidate.alignedRows, true);
  const angle = candidate.orientation * Math.PI / 180;
  const projected = candidate.features.filter(feature => feature.kind === "stall").map(feature =>
    feature.polygon.reduce((total, [x, y]) => total + x * Math.cos(angle) + y * Math.sin(angle), 0) / feature.polygon.length);
  const vehicle = rules.vehicles.small;
  const pitch = Math.max(rules.layouts.find(layout => layout.id === "perpendicular-double")!.smallCar!.pitch,
    vehicle.width + vehicle.clearanceWallSide);
  for (const x of projected) {
    const slots = (x - projected[0]!) / pitch;
    assert(Math.abs(slots - Math.round(slots)) < 1e-6);
  }
  const halfDemand = generateParkingPlans({ ...input, goals: { total: 18 } }, rules).candidates[0]!;
  assert.equal(halfDemand.metrics.total, 18);
  // Both demand levels may share the same short spine and turnaround arms.
  assert(halfDemand.metrics.driveLength <= candidate.metrics.driveLength);
  const withBranches = { ...input, layoutIds: ["perpendicular-double"] };
  const branchLength = (total: number) => generateParkingPlans({ ...withBranches, goals: { total } }, rules).candidates[0]!.metrics.driveLength;
  assert(branchLength(18) < branchLength(36));
  checkStalls(candidate, boundary);
  checkStalls(halfDemand, boundary);
});

test("packs mixed bays along reachable aisles while each swept segment clears neighboring parked cars", () => {
  const boundary: Ring = [[9766.31472931, 10135.219441], [9766.31472931, 10105.219441], [9813.28051343, 10079.70254659],
    [9847.991861, 10153.45535627], [9776.19709052, 10171.07770903]];
  const input: ParkingInput = { boundary, green: true, layoutIds: ["zoned-mixed"], goals: { priority: "capacity", chargingReady: 10 },
    entrances: [
      { id: "north", direction: "entry", start: [9794.90545689, 10166.48565546], end: [9789.07842315, 10167.91592738] },
      { id: "south", direction: "exit", start: [9799.84232147, 10087.00362613], end: [9805.11444470, 10084.13923848] },
    ] };
  const plan = generateParkingPlans(input, publicRules).candidates[0]!;
  assert(plan.metrics.total >= 70, "mixed rows should keep at least seventy usable stalls with the 3 m belt");
  assert(plan.metrics.chargingReady >= 10 && Math.abs(plan.metrics.greenArea - 756.39756) < .001);
  checkStalls(plan, boundary);
  const stalls = plan.features.filter(feature => feature.kind === "stall");
  assert(new Set(stalls.map(stall => stall.layoutId)).size > 1);
  const vehicle = publicRules.vehicles.small;
  const parked = stalls.map(({ polygon }) => {
    const center = midpoint(polygon[0]!, polygon[2]!);
    const axis = normalize(subtract(polygon[1]!, polygon[0]!)), lateral = left(axis);
    return rectangle(-vehicle.length / 2, -vehicle.width / 2, vehicle.length / 2, vehicle.width / 2)
      .map(([x, y]) => add(center, add(scale(axis, x), scale(lateral, y))));
  });
  const sweeps = plan.curbManeuverEnvelopes!;
  assert(sweeps.length > 0);
  const protection = plan.interiorProtection!;
  assert(protection.maneuvers.length > sweeps.length, "internal curbs must clear parking maneuvers away from the gates");
  const laneCount = plan.features.filter(feature => feature.id.startsWith("road-") && feature.kind === "road").length;
  assert(protection.drive.length > laneCount, "keep swept turning and reversing paths in addition to the lane rectangles");
  for (const core of protection.drive) assert(containsRing(boundary, core), "driving protection fell outside the site");
  for (const piece of protection.maneuvers) {
    assert(containsRing(boundary, piece));
    assert(parked.filter(car => overlaps(piece, car)).length <= 1, "a maneuver swept across a neighboring parked car");
  }
});

test("checks entrance separation between opening edges", () => {
  const input: ParkingInput = { ...box, layoutIds: ["perpendicular-double"], goals: { total: 8 },
    entrances: [{ id: "in", direction: "entry", start: [25, 0], end: [31, 0] },
      { id: "out", direction: "exit", start: [61, 0], end: [67, 0] }] };
  const result = generateParkingPlans(input, publicRules);
  assert(result.candidates.length);
  assert(result.candidates.every(plan => plan.diagnostics.some(d => d.code === "gate_separation")));
});

test("reserves the surveyed outdoor belt before siting roads, bays and all driving sweeps", () => {
  const retained = rectangle(4, 0, 7, 3);
  const input: ParkingInput = { ...box, green: true, preserveGreen: [retained], layoutIds: ["perpendicular-double"],
    goals: { total: 24, accessible: 1 } };
  const result = generateParkingPlans(input, publicRules, { maxCandidates: 2 });
  assert(result.candidates.length > 0, JSON.stringify(result.diagnostics));
  const expected = 150 * 100 - 144 * 94 - 2 * 9 * 3;
  for (const plan of result.candidates) {
    assert(Math.abs(plan.metrics.greenArea - expected) < 1e-4, `green area was ${plan.metrics.greenArea}`);
    const landscape = plan.features.filter(f => f.kind === "green");
    assert.equal(landscape.filter(f => f.retained).length, 1);
    assert(landscape.filter(f => !f.retained).every(f => f.plantingForm === "perimeter"));
    const occupied = new RingIndex(landscape.map(f => f.polygon));
    for (const f of plan.features.filter(f => f.kind !== "green")) assert(!occupied.overlaps(f.polygon), f.id);
    for (const ring of [...plan.interiorProtection!.drive, ...plan.interiorProtection!.maneuvers]) {
      assert(!occupied.overlaps(ring), "a protected path intrudes into the belt");
    }
  }
  const existing = generateParkingPlans({ ...input, green: false }, publicRules, { maxCandidates: 1 });
  assert.equal(existing.candidates[0]?.metrics.greenArea, 9);
  assert(existing.candidates[0]!.features.filter(f => f.kind === "green").every(f => f.retained));
});

test("accounts for retained planting and an enclosed obstacle in a single-gate belt", () => {
  const input: ParkingInput = { boundary: rectangle(0, 0, 64, 40), green: true, layoutIds: ["perpendicular-double"],
    entrances: [{ id: "gate", start: [20, 0], end: [28, 0], direction: "both" }], goals: { total: 8 },
    preserveGreen: [rectangle(5, .4, 7, 1.4)], obstacles: [rectangle(4.5, 38, 7.5, 39)] };
  const plan = generateParkingPlans(input, publicRules, { maxCandidates: 1 }).candidates[0]!;
  assert.equal(plan.metrics.connectedStalls, 8);
  assert.equal(plan.metrics.greenArea, 64 * 40 - 58 * 34 - 8 * 3 - 3);
  assert.equal(plan.features.find(f => f.plantingForm === "perimeter")!.holes?.length, 2);
  const tiny = generateParkingPlans({ ...input, boundary: rectangle(16, 0, 30, 7), preserveGreen: [], obstacles: [] }, publicRules);
  assert.equal(tiny.candidates.length, 0);
  assert(tiny.diagnostics.some(issue => issue.code === "no_layout" && issue.message.includes("3 m 周界绿带")));
});

test("large DXF coordinates round-trip with full containment", () => {
  const content = readFileSync(new URL("../../../parking-layout/parking-305x430m.dxf", import.meta.url), "utf8");
  const groups: [number, string][] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i + 1 < lines.length; i += 2) groups.push([Number(lines[i]!.trim()), lines[i + 1]!.trim()]);
  const linesOnEdge = groups.flatMap(([code, value], i) => {
    if (code !== 0 || value !== "LINE") return [];
    const data = new Map<number, string>();
    for (let j = i + 1; j < groups.length && groups[j]![0] !== 0; j++) data.set(...groups[j]!);
    return data.get(8) === "P-EDGE" ? [[[Number(data.get(10)), Number(data.get(20))], [Number(data.get(11)), Number(data.get(21))]] as [Point, Point]] : [];
  });
  assert.equal(linesOnEdge.length, 5);
  const boundary = cleanRing(linesOnEdge.map(([start]) => start))!;
  const minX = Math.min(...boundary.map(point => point[0])), minY = Math.min(...boundary.map(point => point[1]));
  const maxX = Math.max(...boundary.map(point => point[0]));
  const input: ParkingInput = { boundary, floorSlopePercent: 1, green: true, greenWidth: 1.8,
    entrances: [
      { id: "south", start: [minX + 60, minY], end: [minX + 72, minY], direction: "both" },
      { id: "east", start: [maxX, minY + 160], end: [maxX, minY + 172], direction: "both" },
    ],
    layoutIds: ["angled-60-herringbone", "perpendicular-double"],
  };
  const missing = generateParkingPlans({ ...input, entrances: [] }, publicRules);
  assert(missing.diagnostics.some(issue => issue.code === "entrance_required"));
  const result = generateParkingPlans(input, publicRules, { maxCandidates: 1 });
  assert(result.candidates.length > 0, JSON.stringify(result.diagnostics));
  const plan = result.candidates[0]!;
  assert(plan.metrics.total > 500);
  assert(plan.metrics.greenArea > 10);
  assert(plan.metrics.chargingReady >= Math.ceil(plan.metrics.total * 0.10));
  checkStalls(plan, boundary);
});
