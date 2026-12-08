import assert from "node:assert/strict";
import test from "node:test";
import { analyzeAxial, analyzeConvex } from "./graph-modes.js";

const axis = (handle, ...points) => ({ handle, points });
const rectangle = (handle, x0, y0, x1, y1) => ({
  handle, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]],
});
const values = result => result.results[0].values;

test("axial lines form a chain with one topological node per line", () => {
  const result = analyzeAxial({ paths: [
    axis("A", [0, 0], [0, 2]),
    axis("B", [-1, 1], [2, 1], [4, 1]),
    axis("C", [3, 0], [3, 3]),
    axis("D", [8, 0], [8, 2]),
  ], seed: [0, 0.5] });
  assert.equal(result.kind, "axial");
  assert.equal(result.segments.length, 4);
  assert.deepEqual(result.segments[1], { id: 2, a: [-1, 1], b: [4, 1], handles: ["B"] });
  assert.deepEqual(values(result).map(row => row.connectivity), [1, 2, 1, 0]);
  assert.deepEqual(values(result).map(row => row.stepDepth), [0, 1, 2, null]);
  assert.deepEqual(values(result).map(row => row.meanDepth), [1.5, 1, 1.5, null]);
  assert.deepEqual(values(result).map(row => row.choice), [0, 1, 0, 0]);
  assert(values(result)[0].integration > 0);
  assert.equal(values(result)[1].integration, null);
  assert.equal(result.diagnostics.componentCount, 2);
  assert.equal(result.diagnostics.connectionCount, 2);
  assert.equal(result.diagnostics.isolatedCount, 1);
});

test("shortest topological paths split choice equally when there is a tie", () => {
  const result = analyzeAxial({ paths: [
    axis("A", [0, -1], [0, 4]), axis("B", [3, -1], [3, 4]),
    axis("C", [-1, 0], [4, 0]), axis("D", [-1, 3], [4, 3]),
  ] });
  for (const row of values(result)) {
    assert.equal(row.connectivity, 2);
    assert.equal(row.meanDepth, 4 / 3);
    assert.equal(row.choice, 0.5);
  }
});

test("HH normalization agrees with the reference four-axis chain", () => {
  const result = analyzeAxial({ paths: [
    axis("A", [0, 0], [100, 0]), axis("B", [100, 0], [100, 100]),
    axis("C", [100, 100], [200, 100]), axis("D", [200, 100], [200, 200]),
  ] });
  const rows = values(result);
  assert.deepEqual(rows.map(row => row.totalDepth), [6, 4, 4, 6]);
  assert.deepEqual(rows.map(row => row.choice), [0, 2, 2, 0]);
  [1 / 3, 1, 1, 1 / 3].forEach((expected, i) => assert(Math.abs(rows[i].integration - expected) < 1e-12));
});

test("axial unlink removes one crossing and keeps reversed duplicates from being counted twice", () => {
  const result = analyzeAxial({ paths: [
    axis("A", [-1, 0], [2, 0]), axis("B", [1, -1], [1, 1]),
    axis("A-copy", [2, 0], [-1, 0]), axis("bend", [4, 4], [5, 4], [5, 5]),
  ], unlinks: [[1, 0], [10, 3]], seed: [-1, 0] });
  assert.deepEqual(result.segments.map(row => row.handles), [["A", "A-copy"], ["B"]]);
  assert.equal(result.diagnostics.skippedPaths, 1);
  assert.equal(result.diagnostics.duplicateAxes, 1);
  assert.deepEqual(result.diagnostics.appliedUnlinks, [[1, 0]]);
  assert.deepEqual(result.diagnostics.unmatchedUnlinks, [[10, 3]]);
  assert.deepEqual(values(result).map(row => row.stepDepth), [0, null]);
});

test("axial origins on a shared intersection are ambiguous", () => {
  const paths = [axis("a", [0, 0], [2, 0]), axis("b", [1, -1], [1, 1])];
  assert.throws(() => analyzeAxial({ paths, seed: [1, 0] }), /多条轴线/);
});

test("convex shared edges join spaces and corner-only contacts stay separate", () => {
  const polygons = [rectangle("A", 0, 0, 1, 1), rectangle("B", 1, 0, 2, 1),
    rectangle("C", 2, 0, 3, 1), rectangle("D", 3, 1, 4, 2)];
  const result = analyzeConvex({ polygons, seed: [0.5, 0.5] });
  assert.deepEqual(result.spaces[0], { id: 1, handles: ["A"], points: polygons[0].points, point: [0.5, 0.5] });
  assert.deepEqual(values(result).map(row => row.connectivity), [1, 2, 1, 0]);
  assert.deepEqual(values(result).map(row => row.stepDepth), [0, 1, 2, null]);
  assert.deepEqual(values(result).map(row => row.choice), [0, 1, 0, 0]);
  assert.equal(result.diagnostics.componentCount, 2);
});

test("convex portal mode needs an explicit two-space passage and reports ambiguous marks", () => {
  const polygons = [rectangle("A", 0, 0, 2, 2), rectangle("B", 2, 0, 4, 2), rectangle("C", 2, 2, 4, 4)];
  const result = analyzeConvex({
    polygons, connectionMode: "portals", portals: [[2, 1], [1, 0], [2, 2]], seed: [1, 1],
  });
  assert.deepEqual(values(result).map(row => row.stepDepth), [0, 1, null]);
  assert.equal(result.diagnostics.connectionCount, 1);
  assert.deepEqual(result.diagnostics.appliedPortals, [[2, 1]]);
  assert.deepEqual(result.diagnostics.unmatchedPortals, [[1, 0]]);
  assert.deepEqual(result.diagnostics.ambiguousPortals, [[2, 2]]);
});

test("convex model rejects concave rings and reports overlapping interiors", () => {
  const concave = { handle: "concave", points: [[8, 0], [11, 0], [9, 1], [11, 3], [8, 3], [8, 0]] };
  const selfIntersecting = { handle: "cross", points: [[15, 0], [18, 3], [15, 3], [18, 0], [15, 0]] };
  const polygons = [rectangle("A", 0, 0, 3, 3), rectangle("B", 2, 2, 4, 4), concave, selfIntersecting];
  const result = analyzeConvex({ polygons, portals: [[2, 3]] });
  assert.equal(result.diagnostics.rejectedPolygons, 2);
  assert.equal(result.diagnostics.overlapCount, 1);
  assert.equal(result.diagnostics.connectionCount, 0);
  assert.deepEqual(result.diagnostics.unmatchedPortals, [[2, 3]]);
  assert.throws(() => analyzeConvex({ polygons, seed: [2.5, 2.5] }), /明确的凸空间/);
});
