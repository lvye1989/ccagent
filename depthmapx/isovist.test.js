import assert from "node:assert/strict";
import test from "node:test";
import { analyzeIsovist } from "./isovist.js";

const rectangle = [[0, 0], [10, 0], [10, 8], [0, 8], [0, 0]];

function near(actual, expected, epsilon = 1e-9) {
  assert.ok(Math.abs(actual - expected) < epsilon, `expected ${expected}, got ${actual}`);
}

function hasVertex(polygon, expected) {
  return polygon.some(point => Math.hypot(point[0] - expected[0], point[1] - expected[1]) < 1e-9);
}

test("an unobstructed rectangle has exactly its four corners and physical dimensions", () => {
  const result = analyzeIsovist({ boundaries: [rectangle], seed: [3, 2] });
  assert.equal(result.kind, "isovist");
  assert.deepEqual(result.origin, [3, 2]);
  assert.equal(result.polygon.length, 4);
  assert.ok(rectangle.slice(0, -1).every(point => hasVertex(result.polygon, point)));
  near(result.diagnostics.area, 80);
  near(result.diagnostics.perimeter, 36);
  near(result.diagnostics.farthestDistance, Math.hypot(7, 6));
});

test("closed walls block sight while a doorway yields a wedge on the far side", () => {
  const walls = [[[5, 0], [5, 8]]];
  const blocked = analyzeIsovist({ boundaries: [rectangle], obstacles: walls, seed: [2, 4] });
  near(blocked.diagnostics.area, 40);
  near(blocked.diagnostics.perimeter, 26);
  near(blocked.diagnostics.farthestDistance, 5);
  const door = [[[5, 0], [5, 3]], [[5, 5], [5, 8]]];
  const open = analyzeIsovist({ boundaries: [rectangle], obstacles: door, seed: [2, 4] });
  near(open.diagnostics.area, 175 / 3);
  near(open.diagnostics.perimeter, 24 + 10 * Math.sqrt(10) / 3 + 16 / 3);
  assert.ok(hasVertex(open.polygon, [10, 4 + 8 / 3]));
  assert.ok(hasVertex(open.polygon, [10, 4 - 8 / 3]));
});

test("concave boundaries limit visibility behind the corner", () => {
  const boundary = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6], [0, 0]];
  const knee = analyzeIsovist({ boundaries: [boundary], seed: [1, 1] });
  near(knee.diagnostics.area, 20);
  const side = analyzeIsovist({ boundaries: [boundary], seed: [5, 1] });
  near(side.diagnostics.area, 12 + 2 / 3);
  assert.ok(hasVertex(side.polygon, [2, 2]));
  assert.ok(hasVertex(side.polygon, [0, 8 / 3]));
});

test("an internal solid or a hole casts the same shadow ahead of the origin", () => {
  const island = [[4, 3], [6, 3], [6, 5], [4, 5], [4, 3]];
  const solid = analyzeIsovist({ boundaries: [rectangle], obstacles: [island], seed: [2, 4] });
  const hole = analyzeIsovist({ boundaries: [rectangle, island], seed: [2, 4] });
  near(hole.diagnostics.area, 50);
  assert.deepEqual(solid.polygon, hole.polygon);
  assert.throws(() => analyzeIsovist({ boundaries: [rectangle, island], seed: [5, 4] }), /观察点/);
  assert.throws(() => analyzeIsovist({ boundaries: [rectangle], obstacles: [island], seed: [5, 4] }), /观察点/);
});

test("crossing open obstacles add an event at their internal intersection", () => {
  const boundary = [[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]];
  const obstacles = [[[1, 1], [4, 1]], [[2, 0.25], [2, 3]]];
  const result = analyzeIsovist({ boundaries: [boundary], obstacles, seed: [0, 0] });
  assert.ok(hasVertex(result.polygon, [2, 1]));
});

test("the viewing limit produces analytic circular metrics, including wall-clipped arcs", () => {
  const boundary = [[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]];
  const input = { boundaries: [boundary], seed: [0, 0], maxDistance: 2 };
  const circle = analyzeIsovist(input);
  near(circle.diagnostics.area, 4 * Math.PI);
  near(circle.diagnostics.perimeter, 4 * Math.PI);
  near(circle.diagnostics.farthestDistance, 2);
  assert.ok(circle.polygon.length >= 180);
  const clipped = analyzeIsovist({ ...input, obstacles: [[[1, -5], [1, 5]]] });
  near(clipped.diagnostics.area, 8 * Math.PI / 3 + Math.sqrt(3));
  near(clipped.diagnostics.perimeter, 8 * Math.PI / 3 + 2 * Math.sqrt(3));
  const tangent = analyzeIsovist({ ...input, obstacles: [[[2, -5], [2, 5]]] });
  near(tangent.diagnostics.area, circle.diagnostics.area);
  near(tangent.diagnostics.perimeter, circle.diagnostics.perimeter);
});

test("large nonzero coordinates retain area and boundary observers are rejected", () => {
  const shift = ([x, y]) => [x + 20_000_000, y - 10_000_000];
  const result = analyzeIsovist({ boundaries: [rectangle.map(shift)], seed: shift([3, 2]) });
  near(result.diagnostics.area, 80);
  assert.ok(rectangle.slice(0, -1).every(point => hasVertex(result.polygon, shift(point))));
  assert.throws(() => analyzeIsovist({ boundaries: [rectangle], seed: [0, 2] }), /观察点/);
  assert.throws(() => analyzeIsovist({ boundaries: [rectangle], obstacles: [[[2, 1], [2, 5]]], seed: [2, 4] }), /遮挡线/);
  assert.throws(() => analyzeIsovist({ boundaries: [rectangle.slice(0, -1)], seed: [2, 4] }), /闭合/);
});
