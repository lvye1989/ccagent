import assert from "node:assert/strict";
import { test } from "node:test";
import type { Point } from "./geometry.js";
import { analyzeParkingTopology } from "./topology.js";

type Segment = Parameters<typeof analyzeParkingTopology>[1][number];
type Transition = Parameters<typeof analyzeParkingTopology>[3][number][number];

function connections(edges: Segment[]) {
  return edges.map((segment): Transition[] => edges.flatMap((other, id) =>
    !segment.exit && !other.entrance && segment.to === other.from && segment.from !== other.to ? [{ id }] : []));
}

function rectangle(twoWay = false) {
  const nodes: Point[] = [[0, 0], [10, 0], [10, 10], [0, 10], [-5, 0], [15, 10]];
  const ring: Segment[] = nodes.slice(0, 4).map((_, from) => ({ from, to: (from + 1) % 4 }));
  const edges: Segment[] = [...ring, ...(twoWay ? ring.map(({ from, to }) => ({ from: to, to: from })) : []),
    { from: 4, to: 0, entrance: true }, { from: 2, to: 5, exit: true }];
  return { nodes, edges, active: new Set(edges.keys()), moves: connections(edges) };
}

test("finds a legal one-way circuit and returns a closed centreline in traversal order", () => {
  const { nodes, edges, active, moves } = rectangle();
  const topology = analyzeParkingTopology(nodes, edges, active, moves);
  assert.equal(topology.stronglyConnectedComponents, 1);
  assert.equal(topology.loopRegions, 1);
  assert.equal(topology.loopLaneMeters, 40);
  assert.deepEqual(topology.examples, [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]);
});

test("opposite journeys on the same physical ring form one loop region", () => {
  const { nodes, edges, active, moves } = rectangle(true);
  const topology = analyzeParkingTopology(nodes, edges, active, moves);
  assert.equal(topology.stronglyConnectedComponents, 2);
  assert.equal(topology.loopRegions, 1);
  assert.equal(topology.loopLaneMeters, 40);
  assert.equal(topology.examples.length, 1);
  assert.deepEqual(topology, analyzeParkingTopology(nodes, edges, new Set([...active].reverse()), moves));
});

test("a missing turn, a reversal, and a pruned road each break an apparent ring", () => {
  for (const variant of ["missing", "reverse", "pruned"]) {
    const { nodes, edges, active, moves } = rectangle();
    if (variant === "missing") moves[3] = [];
    if (variant === "reverse") moves[3] = [{ id: 0, reverse: true }];
    if (variant === "pruned") active.delete(3);
    const topology = analyzeParkingTopology(nodes, edges, active, moves);
    assert.equal(topology.loopRegions, 0, variant);
    assert.equal(topology.loopLaneMeters, 0, variant);
    assert.deepEqual(topology.examples, [], variant);
  }
});

test("driving down a dead-end lane and back is strongly connected but is not a loop", () => {
  const nodes: Point[] = [[0, 0], [10, 0], [-5, 0]];
  const edges = [{ from: 0, to: 1 }, { from: 1, to: 0 }, { from: 2, to: 0, entrance: true }, { from: 0, to: 2, exit: true }];
  const topology = analyzeParkingTopology(nodes, edges, new Set(edges.keys()), [[{ id: 1 }], [{ id: 0 }, { id: 3 }], [{ id: 0 }], []]);
  assert.deepEqual(topology, { stronglyConnectedComponents: 1, loopRegions: 0, loopLaneMeters: 0, examples: [] });
});

test("a ring must have a legal journey from an entrance and a legal journey to an exit", () => {
  const { nodes, edges, active, moves } = rectangle();
  for (const terminal of [4, 5]) {
    const withoutTerminal = new Set([...active].filter(id => id !== terminal));
    const topology = analyzeParkingTopology(nodes, edges, withoutTerminal, moves);
    assert.equal(topology.stronglyConnectedComponents, 1);
    assert.equal(topology.loopRegions, 0);
  }
});

test("rings touching only at a junction stay separate without legal transfers", () => {
  const { nodes, edges, active, moves } = rectangle();
  nodes.push([0, -10], [-10, -10], [-10, 0]);
  edges.push({ from: 0, to: 6 }, { from: 6, to: 7 }, { from: 7, to: 8 }, { from: 8, to: 0 }, { from: 8, to: 5, exit: true });
  moves[4]!.push({ id: 6 });
  moves.push([{ id: 7 }], [{ id: 8 }], [{ id: 9 }, { id: 10 }], [{ id: 6 }], []);
  for (const id of [6, 7, 8, 9, 10]) active.add(id);
  const topology = analyzeParkingTopology(nodes, edges, active, moves);
  assert.equal(topology.stronglyConnectedComponents, 2);
  assert.equal(topology.loopRegions, 2);
  assert.equal(topology.loopLaneMeters, 80);
  assert.equal(topology.examples.length, 2);
});

test("a long directed chain is processed without nested function calls", () => {
  const size = 20_000;
  const nodes = Array.from({ length: size + 1 }, (_, i): Point => [i, 0]);
  const edges = nodes.slice(1).map((_, from) => ({ from, to: from + 1, entrance: from === 0, exit: from === size - 1 }));
  const moves = edges.map(({ to }) => to === size ? [] : [{ id: to }]);
  const topology = analyzeParkingTopology(nodes, edges, new Set(edges.keys()), moves);
  assert.equal(topology.stronglyConnectedComponents, size - 2);
  assert.equal(topology.loopRegions, 0);
});
