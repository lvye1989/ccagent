import { EPSILON, cross, distance, dot, subtract, type Point } from "./geometry.js";

type Segment = { from: number; to: number; entrance?: boolean; exit?: boolean; lengthMeters?: number };
type Transition = { id: number; reverse?: boolean };
type Graph = { next: number[][]; previous: number[][] };

export type ParkingTopology = {
  stronglyConnectedComponents: number;
  loopRegions: number;
  loopLaneMeters: number;
  examples: Point[][];
};

function createGraph(size: number): Graph {
  const lists = () => Array.from({ length: size }, (): number[] => []);
  return { next: lists(), previous: lists() };
}

function connect(graph: Graph, from: number, to: number) {
  graph.next[from]!.push(to);
  graph.previous[to]!.push(from);
}

function reachable(seeds: number[], adjacent: number[][]) {
  const queue = seeds.slice();
  const visited = new Set(seeds);
  for (let i = 0; i < queue.length; i++) {
    for (const other of adjacent[queue[i]!]!) {
      if (visited.has(other)) continue;
      visited.add(other);
      queue.push(other);
    }
  }
  return visited;
}

// Kosaraju's two passes use stacks so long rows do not grow the JavaScript call stack.
function components(graph: Graph, include: Set<number>) {
  const visited = new Uint8Array(graph.next.length);
  const order: number[] = [];
  for (const root of include) {
    if (visited[root]) continue;
    const stack = [{ id: root, index: 0 }];
    visited[root] = 1;
    while (stack.length) {
      const current = stack.at(-1)!;
      const other = graph.next[current.id]![current.index++];
      if (other === undefined) {
        order.push(current.id);
        stack.pop();
      } else if (include.has(other) && !visited[other]) {
        visited[other] = 1;
        stack.push({ id: other, index: 0 });
      }
    }
  }

  visited.fill(0);
  const groups: number[][] = [];
  for (let i = order.length - 1; i >= 0; i--) {
    const root = order[i]!;
    if (visited[root]) continue;
    const group = [root];
    visited[root] = 1;
    for (let j = 0; j < group.length; j++) {
      for (const other of graph.previous[group[j]!]!) {
        if (!include.has(other) || visited[other]) continue;
        visited[other] = 1;
        group.push(other);
      }
    }
    groups.push(group);
  }
  return groups;
}

function representativeLoop(group: number[], next: number[][], edges: Segment[], nodes: Point[]) {
  const start = group.reduce((least, id) => Math.min(least, id));
  const members = new Set(group);
  const parents = new Map([[start, start]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    for (const other of next[id]!) {
      if (other === start) {
        const path = [id];
        while (path.at(-1) !== start) path.push(parents.get(path.at(-1)!)!);
        const points: Point[] = [];
        for (const segment of [...path.reverse(), start]) {
          const point = nodes[edges[segment]!.from]!;
          if (points.length >= 2) {
            const middle = points.at(-1)!;
            const first = subtract(middle, points.at(-2)!);
            const second = subtract(point, middle);
            if (dot(first, second) > 0 && Math.abs(cross(first, second)) < EPSILON * Math.hypot(...first)) points.pop();
          }
          points.push(point);
        }
        // Keep the preview payload bounded without truncating a closed route.
        return points.length <= 128 ? points : undefined;
      }
      if (!members.has(other) || parents.has(other)) continue;
      parents.set(other, id);
      queue.push(other);
    }
  }
}

/** Summarize the legal circulation already retained by a drawn parking candidate. */
export function analyzeParkingTopology(nodes: Point[], edges: Segment[], active: Set<number>, moves: Transition[][]): ParkingTopology {
  const legal = createGraph(edges.length), forward = createGraph(edges.length);
  const entrances: number[] = [], exits: number[] = [];
  const internal = new Set<number>();
  edges.forEach((segment, id) => {
    if (!active.has(id)) return;
    if (segment.entrance) entrances.push(id);
    if (segment.exit) exits.push(id);
    if (!segment.entrance && !segment.exit) internal.add(id);
    for (const move of moves[id]!) {
      if (!active.has(move.id)) continue;
      connect(legal, id, move.id);
      if (!move.reverse && edges[move.id]!.to !== segment.from) connect(forward, id, move.id);
    }
  });

  const inbound = reachable(entrances, legal.next), outbound = reachable(exits, legal.previous);
  const served = new Set([...internal].filter(id => inbound.has(id) && outbound.has(id)));
  const loops = components(forward, served).filter(group => group.length > 1);
  const parents = loops.map((_, i) => i);
  const rootOf = (index: number) => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]!]!;
      index = parents[index]!;
    }
    return index;
  };
  const roadOwners = new Map<string, number>();
  let loopLaneMeters = 0;
  loops.forEach((group, index) => {
    for (const id of group) {
      const { from, to, lengthMeters } = edges[id]!;
      const key = `${Math.min(from, to)}:${Math.max(from, to)}`;
      const known = roadOwners.get(key);
      if (known !== undefined) parents[rootOf(index)] = rootOf(known);
      else {
        roadOwners.set(key, index);
        loopLaneMeters += lengthMeters ?? distance(nodes[from]!, nodes[to]!);
      }
    }
  });

  const regions = new Set(parents.map((_, index) => rootOf(index)));
  const examples: Point[][] = [];
  for (const index of regions) {
    if (examples.length === 3) break;
    const loop = representativeLoop(loops[index]!, forward.next, edges, nodes);
    if (loop) examples.push(loop);
  }
  return { stronglyConnectedComponents: components(legal, internal).length, loopRegions: regions.size, loopLaneMeters, examples };
}
