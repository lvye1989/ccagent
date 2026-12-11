export type ParkingAccessMetrics = { measuredStalls: number; averageAccessMeters: number; maxAccessMeters: number };

type Transition = { id: number };
type QueueEntry = { id: number; meters: number };
export type RouteParent<T> = { id: number; move: T };

/** Distances include the full length of the last directed segment. */
export function routeDistances<T extends Transition>(seeds: number[], moves: T[][], active: Set<number>, lengths: number[],
  parents?: (RouteParent<T> | undefined)[]) {
  const distances = new Float64Array(lengths.length).fill(Infinity);
  const heap: QueueEntry[] = [];
  function enqueue(id: number, meters: number) {
    const entry = { id, meters };
    distances[id] = meters;
    let index = heap.length;
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (heap[parent]!.meters <= meters) break;
      heap[index] = heap[parent]!;
      index = parent;
    }
    heap[index] = entry;
  }
  for (const id of seeds) if (active.has(id)) enqueue(id, lengths[id]!);
  while (heap.length) {
    const { id, meters } = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      let index = 0;
      while (index * 2 + 1 < heap.length) {
        let child = index * 2 + 1;
        if (child + 1 < heap.length && heap[child + 1]!.meters < heap[child]!.meters) child++;
        if (heap[child]!.meters >= last.meters) break;
        heap[index] = heap[child]!;
        index = child;
      }
      heap[index] = last;
    }
    if (meters !== distances[id]) continue;
    for (const move of moves[id]!) {
      const next = meters + lengths[move.id]!;
      if (!active.has(move.id) || next >= distances[move.id]!) continue;
      if (parents) parents[move.id] = { id, move };
      enqueue(move.id, next);
    }
  }
  return distances;
}
