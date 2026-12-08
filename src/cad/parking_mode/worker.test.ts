import assert from "node:assert/strict";
import { test } from "node:test";
import { containsRing, locate, pointSegmentDistance, rectangle, rotate, signedArea, type Point } from "./geometry.js";
import { parkingDrawingFeatures } from "./drawing.js";
import { canopyCoverage, parkLayout } from "./worker.js";
import type { ParkingDiagnostic, ParkingFeature, ParkingInput } from "./engine.js";
import { perimeterGreenBelt } from "./landscape.js";

test("the 3 m boundary offset remains closed until each measured entrance opens it", () => {
  const toDrawing = (point: Point): Point => {
    const [x, y] = rotate(point, .32);
    return [600_000 + x, 3_800_000 + y];
  };
  const ring = rectangle(0, 0, 30, 20).map(toDrawing).reverse(), inward = rotate([0, 1], .32);
  const retained = rectangle(23, 1, 25, 2).map(toDrawing);
  const closed = perimeterGreenBelt(ring, 3, []);
  assert.equal(closed.surfaces.length, 1);
  assert.equal(closed.surfaces[0]?.holes?.length, 1);
  assert(Math.abs(closed.blockers.reduce((sum, r) => sum + Math.abs(signedArea(r)), 0) - 264) < .00001);
  const gates = [{ from: toDrawing([7, 0]), inward, width: 6 }, { from: toDrawing([18, 0]), inward, width: 4 }];
  const belt = perimeterGreenBelt(ring, 3, gates, [retained]);
  assert.equal(belt.surfaces.length, 2);
  assert.equal(belt.surfaces.flatMap(s => s.holes ?? []).length, 1);
  const area = belt.surfaces.reduce((s, { polygon, holes }) => s + signedArea(polygon) + (holes ?? []).reduce((a, h) => a + signedArea(h), 0), 0);
  assert(Math.abs(area - (264 - 3 * (6 + 4) - 2)) < .00001);
  assert(Math.abs(area - belt.blockers.reduce((s, p) => s + Math.abs(signedArea(p)), 0)) < .00001);
  const planted = (x: number, y: number) => belt.blockers.some(p => locate(toDrawing([x, y]), p) >= 0);
  assert(!planted(7, .01) && !planted(7, 2.99) && !planted(18, 1.5));
  assert(planted(3.99, 1.5) && planted(10.01, 1.5) && planted(15.99, 1.5) && planted(20.01, 1.5));
  assert(!planted(24, 1.5));
});

test("the inward offset follows concave vertices and covers narrow site limbs", () => {
  const ring: Point[] = [[0, 0], [34, 0], [34, 23], [30, 23], [30, 10], [15, 13], [15, 25], [0, 25]];
  const belt = perimeterGreenBelt(ring, 3, []);
  for (const region of belt.surfaces) assert(containsRing(ring, region.polygon));
  for (let x = .37; x < 34; x += .75) for (let y = .49; y < 25; y += .75) {
    const point: Point = [x, y];
    const distance = Math.min(...ring.map((p, i) => pointSegmentDistance(point, p, ring[(i + 1) % ring.length]!)));
    if (Math.abs(distance - 3) < .001) continue;
    assert.equal(belt.blockers.some(r => locate(point, r) >= 0), locate(point, ring) >= 0 && distance < 3);
  }
});

test("a narrow neck can split the inward offset into two independent parking cores", () => {
  const ring: Point[] = [[0, 0], [15, 0], [15, 6], [21, 6], [21, 0], [36, 0], [36, 16],
    [21, 16], [21, 10], [15, 10], [15, 16], [0, 16]];
  const belt = perimeterGreenBelt(ring, 3, []);
  assert.equal(belt.surfaces.length, 1);
  assert.equal(belt.surfaces[0]?.holes?.length, 2);
  assert(belt.blockers.some(piece => locate([18, 8], piece) >= 0));
  for (const p of [[7, 8], [28, 8]] as Point[]) assert(!belt.blockers.some(piece => locate(p, piece) >= 0));
});

test("counts overlapping tree canopies once and clips them to the site", () => {
  const boundary = rectangle(0, 0, 20, 20);
  const canopies = [rectangle(-5, 5, 10, 15), rectangle(5, 5, 12, 16)];
  assert(Math.abs(canopyCoverage(boundary, canopies)! - 127 / 400) < 0.001);
  assert.equal(canopyCoverage(boundary, []), undefined);
});

test("draws the union of aisles and actual maneuver areas without internal engineering outlines", () => {
  const features = parkingDrawingFeatures([
    { id: "a", kind: "road", polygon: rectangle(0, 0, 12, 4) },
    { id: "b", kind: "road", polygon: rectangle(5, 2, 9, 10) },
    { id: "turn", kind: "turnaround", polygon: rectangle(6, 7, 10, 10) },
    { id: "clearance", kind: "charging", polygon: rectangle(12, 6, 14, 8) },
    { id: "walk-1", kind: "pedestrian", polygon: rectangle(5, 7, 14, 8) },
    { id: "walk-connector", kind: "pedestrian", polygon: rectangle(13, 7, 14, 12) },
    { id: "equipment", kind: "charger", polygon: rectangle(12.5, 6.5, 13, 7) },
    { id: "existing-bay", kind: "stall", retained: true, polygon: rectangle(1, 4, 4, 8) },
  ]);
  assert.deepEqual(features.map(feature => feature.kind), ["road", "charger", "stall"]);
  assert.equal(Math.abs(signedArea(features[0]!.polygon)), 75);
  assert.equal(features[2]!.id, "existing-bay");
  assert.equal(features[2]!.retained, true);
});

test("the consolidated road retains unpaved islands inside loops", () => {
  const strips = [rectangle(0, 0, 10, 2), rectangle(0, 8, 10, 10), rectangle(0, 2, 2, 8), rectangle(8, 2, 10, 8)];
  const [loop] = parkingDrawingFeatures(strips.map((polygon, index) => ({ id: String(index), kind: "road", polygon })));
  assert.equal(loop!.holes?.length, 1);
  assert.equal(Math.abs(signedArea(loop!.holes![0]!)), 36);
  assert(signedArea(loop!.polygon) * signedArea(loop!.holes![0]!) < 0);
});

test("keeps the gate clear and fits tangent curb arcs outside the verified driving pavement", () => {
  const road = (id: string, polygon: ParkingFeature["polygon"]): ParkingFeature => ({ id, kind: "road", polygon });
  const approach = road("approach", rectangle(17, 0, 23, 14)), crossRoad = road("aisle", rectangle(2, 8, 38, 14));
  const input: ParkingInput = { boundary: rectangle(0, 0, 40, 30), entrances: [{ id: "A", direction: "both", start: [23, 0], end: [17, 0] }] };
  const diagnostics: ParkingDiagnostic[] = [];
  const features = parkingDrawingFeatures([approach, crossRoad], { input, diagnostics, radius: 5.5 });
  const curb = features.find(f => f.kind === "curb")!.strokes!;
  const arcs = curb.flatMap(stroke => "center" in stroke ? [stroke] : []);
  assert.deepEqual(arcs.map(arc => arc.radius), [5.5, 5.5]);
  assert(arcs.every(arc => Math.abs((arc.endAngle - arc.startAngle + 360) % 360 - 90) < 1e-6));
  const centers = arcs.map(arc => arc.center).sort((a, b) => a[0] - b[0]);
  assert(centers.every(([x, y], i) => Math.hypot(x - [11.5, 28.5][i]!, y - 2.5) < 1e-8));
  const drawnRoad = features.find(f => f.kind === "road")!;
  assert(drawnRoad.strokes!.every(s => !("from" in s) || s.from[1] !== 0 || s.to[1] !== 0));
  assert(Math.abs(signedArea(drawnRoad.polygon)) > 36 * 6 + 6 * 8);
  assert.equal(features.find(f => f.kind === "marking")!.strokes!.length, 6);
  assert(diagnostics.some(d => d.code === "external_curb_alignment"));
  assert(!diagnostics.some(d => d.code === "curb_return_review"));
  for (const restricted of [
    { ...input, obstacles: [rectangle(12, 2, 17, 8)] },
    { ...input, columns: [rectangle(12, 2, 17, 8)] },
  ]) {
    const warnings: ParkingDiagnostic[] = [];
    const constrained = parkingDrawingFeatures([approach, crossRoad], { input: restricted, diagnostics: warnings, radius: 5.5 });
    assert.equal(constrained.find(f => f.kind === "curb")!.strokes!.filter(s => "center" in s).length, 1);
    assert(warnings.some(d => d.code === "curb_return_review" && d.featureIds?.includes("A")));
  }
  const withManeuvers = parkingDrawingFeatures([approach, crossRoad], { input, diagnostics: [], radius: 5.5,
    maneuverEnvelopes: [rectangle(12, 2, 17, 8), rectangle(23, 2, 29, 8)] });
  assert(withManeuvers.every(f => !f.strokes?.some(s => "center" in s)));
  assert(parkingDrawingFeatures([approach, crossRoad], { input, diagnostics: [], radius: 12 })
    .every(f => !f.strokes?.some(s => "center" in s)));
});

test("cuts only the gate interval when the road frontage is longer than the surveyed opening", () => {
  const input: ParkingInput = { boundary: rectangle(0, 0, 30, 30), entrances: [{ id: "gate", direction: "entry", start: [12, 0], end: [18, 0] }] };
  const [road] = parkingDrawingFeatures([{ id: "frontage", kind: "road", polygon: rectangle(0, 0, 30, 10) }], { input, diagnostics: [] });
  const onBoundary = road!.strokes!.flatMap(s => "from" in s && s.from[1] === 0 && s.to[1] === 0 ? [[s.from[0], s.to[0]].sort((a, b) => a - b)] : []);
  assert.deepEqual(onBoundary, [[0, 12], [18, 30]]);
});

test("a planted shoulder can meet a gate curb, while a curb extension cannot cross the planted surface", () => {
  const input: ParkingInput = { boundary: rectangle(0, 0, 40, 30),
    entrances: [{ id: "gate", direction: "both", start: [17, 0], end: [23, 0] }] };
  const roads: ParkingFeature[] = [
    { id: "approach", kind: "road", polygon: rectangle(17, 0, 23, 14) },
    { id: "aisle", kind: "road", polygon: rectangle(2, 8, 38, 14) },
  ];
  const draw = (depth: number) => parkingDrawingFeatures([...roads,
    { id: "belt", kind: "green", plantingForm: "perimeter", polygon: rectangle(0, 0, 17, depth) }],
    { input, diagnostics: [], radius: 5.5 }).filter(f => f.kind === "curb")
    .flatMap(f => f.strokes ?? []).filter(s => "radius" in s);
  assert.equal(draw(2).length, 2);
  assert.equal(draw(5).length, 1);
});

test("capacity preview keeps a single-vehicle target and charging requirement visible when demand exceeds the site", () => {
  const boundary = [[0, 55], [0, 25], [47, 0], [82, 74], [10, 91]] as [number, number][];
  const gate = (edge: number, fraction: number, direction: "entry" | "exit") => {
    const [x, y] = boundary[edge]!, [bx, by] = boundary[edge + 1]!;
    const dx = bx - x, dy = by - y, half = 3 / Math.hypot(dx, dy);
    const at = (part: number): [number, number] => [x + dx * part, y + dy * part];
    return { id: direction, direction, start: at(fraction - half), end: at(fraction + half) };
  };
  const options = { scene: "outdoor", project: "new", use: "public", total: 100, vehicleCounts: { small: 100 }, evReady: 10, preference: "capacity" };
  const { candidates, requestedTotal } = parkLayout(options, { boundary, entrances: [gate(3, .78, "entry"), gate(1, .77, "exit")],
    goals: { total: 100, vehicles: { small: 100 }, chargingReady: 10, priority: "capacity" } });
  assert.equal(requestedTotal, 100);
  assert(candidates.length > 0);
  for (const candidate of candidates) {
    const { metrics, features, interiorFillets } = candidate;
    assert(metrics.total < 100 && metrics.total >= 10);
    assert.equal(metrics.vehicles.small, metrics.total);
    assert.equal(metrics.shortfall.total, 100 - metrics.total);
    assert.equal(metrics.shortfall.small, metrics.shortfall.total);
    assert(metrics.chargingReady >= 10);
    const arcs = features.filter(f => f.curbRole).flatMap(f => (f.strokes ?? []).flatMap(s => "radius" in s ? [s.radius] : []));
    assert(interiorFillets && interiorFillets.ends > 0 && interiorFillets.junctions > 0);
    assert.equal(arcs.length, interiorFillets.arcs);
    assert.deepEqual([...new Set(arcs)].sort((a, b) => a - b), interiorFillets.radii);
    assert.equal(interiorFillets.reviews?.length, interiorFillets.unresolved);
    assert(!("interiorProtection" in candidate));
  }
});

test("an oversized specified internal radius cannot silently fall back to automatic fillets", () => {
  const options = { scene: "outdoor", project: "new", use: "public", internalCurbRadius: 1000,
    layoutIds: ["perpendicular-double"] };
  const result = parkLayout(options, { boundary: rectangle(0, 0, 70, 50),
    entrances: [{ id: "gate", direction: "both", start: [30, 0], end: [38, 0] }] });
  assert.equal(result.candidates.length, 0);
  assert(result.diagnostics.some(d => d.code === "internal_curb_radius" && d.severity === "error"));
});
