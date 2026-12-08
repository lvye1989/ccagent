import assert from "node:assert/strict";
import test from "node:test";
import { analyzeVisibility } from "./visibility.js";

const room = [[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]];
const seed = [0.5, 0.5];

test("a continuous wall splits the visibility graph and leaves unreachable step depths empty", () => {
  const result = analyzeVisibility({ boundaries: [room], obstacles: [[[2, 0], [2, 2]]], gridSize: 1, seed });
  assert.equal(result.cells.length, 8);
  assert.equal(result.diagnostics.componentCount, 2);
  const values = result.results[0].values;
  assert.deepEqual(values.map(value => value.connectivity), Array(8).fill(3));
  assert.deepEqual(values.map(value => value.stepDepth), [0, 1, null, null, 1, 1, null, null]);
});

test("an opening joins the views on both sides of a wall and produces finite integration", () => {
  const obstacles = [[[2, 0], [2, 0.75]], [[2, 1.25], [2, 2]]];
  const result = analyzeVisibility({ boundaries: [room], obstacles, gridSize: 1, seed });
  assert.equal(result.diagnostics.componentCount, 1);
  const values = result.results[0].values;
  assert(values.every(value => value.reachable === 7));
  assert(values.some(value => value.stepDepth > 1));
  assert(values.some(value => value.integration > 0));
});

test("closed obstacles remove interior samples and a seed across the perimeter is rejected", () => {
  const obstacles = [[[1, 0.25], [2, 0.25], [2, 0.75], [1, 0.75], [1, 0.25]]];
  const result = analyzeVisibility({ boundaries: [room], obstacles, gridSize: 1 });
  assert.equal(result.cells.length, 7);
  assert(!result.cells.some(cell => cell.point[0] === 1.5 && cell.point[1] === 0.5));
  assert.throws(() => analyzeVisibility({ boundaries: [room], obstacles, gridSize: 1, seed: [-0.5, 0.5] }), /起点/);
});
