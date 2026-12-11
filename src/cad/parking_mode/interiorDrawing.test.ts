import assert from "node:assert/strict";
import { test } from "node:test";
import { drawParkingInterior, type InteriorReport } from "./interiorDrawing.js";
import type { ParkingDrawingFeature } from "./drawing.js";
import { containsRing, locate, rectangle, signedArea, type Ring } from "./geometry.js";

const boundary = rectangle(-10, -10, 55, 50);
const elbow: Ring = [[0,0],[20,0],[20,6],[6,6],[6,20],[0,20]];
function round(polygon: Ring, features: ParkingDrawingFeature[] = [], drive: Ring[] = [], holes?: Ring[],
  treatment: { radius?: number; trialRadii: number[] } = { radius: 2, trialRadii: [3,2,1] }) {
  const road: ParkingDrawingFeature = { id: "aisle", kind: "road", polygon, holes };
  const report: InteriorReport = { ends: 0, junctions: 0, unresolved: 0 };
  const curbs = drawParkingInterior([road], features, { input: { boundary, entrances: [] },
    protection: { drive, maneuvers: [] }, ...treatment, report });
  return { road, curbs, report };
}

test("rounds the internal side of a junction with one tangent radius and updates the actual surface", () => {
  const { road, curbs, report } = round(elbow, [], [elbow]);
  assert.deepEqual(report, { ends: 0, junctions: 1, unresolved: 0 });
  const arcs = curbs.flatMap(c => c.strokes ?? []).filter(s => "center" in s);
  assert.equal(arcs.length, 1);
  assert.deepEqual(arcs[0]!.center.map(n => Math.round(n)), [8,8]);
  assert.equal(arcs[0]!.radius, 2);
  assert(containsRing(road.polygon, elbow));
  assert.equal(locate([6.3,6.3], road.polygon), 1);
  assert(!road.strokes?.some(s => "from" in s && [s.from,s.to].some(p => p[0] === 6 && p[1] === 6)));
});

test("reports a specified internal radius blocked by a protected island without drawing an arc", () => {
  const { curbs, report } = round(elbow, [{ id: "keep", kind: "green", retained: true, polygon: rectangle(6,6,9,9) }], [elbow]);
  assert.equal(curbs.length, 0);
  assert.equal(report.unresolved, 1);
  assert.equal(report.reviews?.[0]?.role, "junction");
  assert.deepEqual(report.reviews?.[0]?.point, [6,6]);
  assert.equal(report.reviews?.[0]?.reason, "blocked");
});

test("fits a tangent radius between sampled values on a bounded beveled junction", () => {
  const bevel: Ring = [[0,0],[8.2,0],[8.2,3],[4.9,3],[3,4.9],[3,8.2],[0,8.2]];
  const { road, curbs, report } = round(bevel, [], [], undefined, { trialRadii: [6,1] });
  const arcs = curbs.flatMap(c => c.strokes ?? []).filter(s => "center" in s);
  assert.equal(report.junctions, 1);
  assert.equal(report.unresolved, 0);
  assert.equal(arcs.length, 1);
  assert(arcs[0]!.radius > 1.9 && arcs[0]!.radius <= 5.2);
  assert.equal(locate([3.2,5], road.polygon), 1);
});

test("protects the surveyed opening from a long tangent arc beyond the original corner", () => {
  const road: ParkingDrawingFeature = { id: "aisle", kind: "road", polygon: elbow };
  const report: InteriorReport = { ends: 0, junctions: 0, unresolved: 0 };
  const curbs = drawParkingInterior([road], [], {
    input: { boundary, entrances: [{ id: "out", start: [9,6], end: [11,6], direction: "exit" }] },
    protection: { drive: [elbow], maneuvers: [] }, radius: 6, trialRadii: [3,2,1], report,
  });
  assert.equal(curbs.length, 0);
  assert.equal(report.reviews?.[0]?.reason, "outline");
  assert.deepEqual(road.polygon, elbow);
});

test("rounds an aisle head around its complete protected reverse sweep", () => {
  const original = rectangle(0,0,20,8);
  const turnaround: ParkingDrawingFeature = { id: "turn", kind: "turnaround", polygon: rectangle(16,0,20,8) };
  const { road, report, curbs } = round(original, [turnaround], [original]);
  assert.equal(report.ends, 1);
  assert.equal(report.unresolved, 0);
  assert(containsRing(road.polygon, original));
  assert(road.polygon.some(p => p[0] > 21.99));
  assert.equal(curbs[0]!.strokes?.filter(s => "center" in s && s.radius === 2).length, 2);
});

test("retains an interior loop as a hole and rounds its four exposed island corners", () => {
  const hole = rectangle(9,9,24,24).reverse();
  const { road, report } = round(rectangle(0,0,35,35), [], [], [hole]);
  assert.equal(report.junctions, 4);
  assert.equal(report.unresolved, 0);
  assert.equal(road.holes?.length, 1);
  assert(signedArea(road.holes![0]!) < 0);
  assert.equal(locate([16,16], road.holes![0]!), 1);
  assert.equal(locate([9.2,9.2], road.holes![0]!), -1);
});
