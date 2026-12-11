import polygonClipping from "polygon-clipping";
import { add, boundsOf, boundsOverlap, containsRing, corridor, cross, distance, dot, left, locate, normalize,
  pointSegmentDistance, RingIndex, scale, signedArea, subtract, type Point, type Ring } from "./geometry.js";
import type { ParkingDrawingFeature } from "./drawing.js";
import type { ParkingInput } from "./engine.js";
import type { ParkingStroke } from "./entranceDrawing.js";
import { solidGreenParts } from "./landscape.js";

export type InteriorReport = { junctions: number; ends: number; unresolved: number;
  reviews?: { role: "junction" | "end"; point: Point; reason?: InteriorReviewReason }[] };
export type InteriorReviewReason = "tangent" | "blocked" | "drive" | "maneuver" | "outline";
export type InteriorProtection = { drive: Ring[]; maneuvers: Ring[] };
type Role = "junction" | "end";
type Arc = Extract<ParkingStroke, { center: Point }>;
type Chain = { points: Ring; conservative: Ring; strokes: ParkingStroke[] };
type Edge = { a: Point; b: Point; length: number; axis: Point; editable: boolean; start: Point; end: Point; removed?: boolean; edit?: Chain };
type SweptEnd = { ring: Ring; box: ReturnType<typeof boundsOf>; covered: boolean; exposedLength: number; exposedPoint?: Point };
type Context = { input: ParkingInput; protection: InteriorProtection; radius?: number; trialRadii: readonly number[]; report: InteriorReport;
  onEdit?: (patches: Ring[], curb: Ring) => void };
const degrees = (radians: number) => (radians * 180 / Math.PI + 360) % 360;
const line = (from: Point, to: Point) => ({ from, to });
const pointKey = ([x, y]: Point) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
const quantized = (ring: Ring): Ring => ring.map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6]);
function edgeKey(a: Point, b: Point) {
  const x = pointKey(a), y = pointKey(b);
  return x < y ? x + "/" + y : y + "/" + x;
}

// Chords and tangent intersections bound the true circular segment on both sides.
// A cut is checked against the smaller paved surface, an extension against the larger.
function circular(start: Point, heading: Point, radius: number, turn: number) {
  const sign = Math.sign(turn), center = add(start, scale(left(heading), sign * radius));
  const first = Math.atan2(start[1] - center[1], start[0] - center[0]);
  const count = Math.max(2, Math.ceil(Math.abs(turn) / (2 * Math.acos(1 - Math.min(.001 / radius, .1)))));
  const step = turn / count;
  const at = (angle: number, r: number): Point => [center[0] + r * Math.cos(angle), center[1] + r * Math.sin(angle)];
  const chords = [start], tangents = [start];
  for (let i = 0; i < count; i++) {
    tangents.push(at(first + step * (i + .5), radius / Math.cos(step / 2)));
    chords.push(at(first + step * (i + 1), radius));
  }
  tangents.push(chords.at(-1)!);
  const arc: Arc = { center, radius, startAngle: degrees(sign > 0 ? first : first + turn),
    endAngle: degrees(sign > 0 ? first + turn : first) };
  return { chords, tangents, arc };
}

function tangentCorner(e: Edge, f: Edge) {
  const sin = cross(e.axis, f.axis), turn = Math.atan2(sin, dot(e.axis, f.axis));
  if (Math.abs(turn) < Math.PI / 18 || Math.abs(turn) > Math.PI * .85) return;
  const intersection = add(e.a, scale(e.axis, cross(subtract(f.a, e.a), f.axis) / sin));
  return { intersection, turn };
}

function tangentRadii(e: Edge, f: Edge, trials: readonly number[]) {
  const corner = tangentCorner(e, f);
  if (!corner || !trials.length) return trials;
  const { intersection, turn } = corner;
  const ratio = Math.tan(Math.abs(turn) / 2);
  const before = (point: Point) => dot(subtract(intersection, point), e.axis);
  const after = (point: Point) => dot(subtract(point, intersection), f.axis);
  const floor = Math.min(...trials);
  const minimum = Math.max(floor, Math.max(0, before(e.end), after(f.start)) / ratio);
  const maximum = Math.min(Math.max(...trials), Math.min(before(e.start), after(f.end)) / ratio);
  if (maximum <= minimum + .001) return trials;
  // Try the available interval when a bevel requires more trim than one
  // preferred radius, but the next preferred radius runs beyond the tangents.
  const adaptive = [maximum, minimum + (maximum - minimum) * .75, (minimum + maximum) / 2, minimum]
    .map(radius => Math.floor(radius * 1000) / 1000)
    .filter(radius => radius >= floor && !trials.some(trial => Math.abs(trial - radius) < .01));
  return [...trials, ...new Set(adaptive)];
}

function fillet(e: Edge, f: Edge, radius: number, flare = 0): Chain | undefined {
  const corner = tangentCorner(e, f);
  if (!corner) return;
  const { intersection, turn } = corner;
  // When a body sweep reaches a convex corner, three tangent arcs can wrap
  // around the measured corner. The two small reverse bends return to the
  // original straight curb tangents, keeping the full original turning area.
  const deflections = flare ? [-turn * flare, turn * (1 + 2 * flare), -turn * flare] : [turn];
  if (Math.abs(deflections.length === 3 ? deflections[1]! : turn) >= Math.PI) return;
  let p: Point = [0, 0], axis = e.axis;
  const arcs = deflections.map(angle => {
    const arc = circular(p, axis, radius, angle);
    axis = add(scale(axis, Math.cos(angle)), scale(left(axis), Math.sin(angle)));
    p = arc.chords.at(-1)!;
    return arc;
  });
  const bisector = add(e.axis, f.axis);
  const trim = dot(p, bisector) / dot(bisector, bisector);
  const start = add(intersection, scale(e.axis, -trim)), end = add(intersection, scale(f.axis, trim));
  if (pointSegmentDistance(start, e.start, e.end) > .0001 || pointSegmentDistance(end, f.start, f.end) > .0001) return;
  if (distance(add(start, p), end) > .000001) return;
  const translated = (points: Ring) => points.map(p => add(start, p));
  return { points: [start, ...translated(arcs.flatMap(a => a.chords.slice(1)))],
    conservative: [start, ...translated(arcs.flatMap(a => a.tangents.slice(1)))],
    strokes: arcs.map(a => ({ ...a.arc, center: add(start, a.arc.center) })) };
}

// A parallel-sided parking aisle can end in a compact rounded head. Keep its
// two surveyed side lines and extend the end wall only within available land.
function endCap(e: Edge, f: Edge, old: Ring, radius: number, extra: number, expansion: number, skew: boolean): Chain | undefined {
  if (dot(e.axis, f.axis) > -.9999999) return;
  const start = e.end, end = f.start, approach = e.axis, returnArm = scale(f.axis, -1);
  const across = left(approach);
  if (dot(subtract(end, start), across) <= 0) return;
  let front = across;
  if (skew) {
    // A reversing sweep frequently has an oblique terminal face along a skewed boundary.
    const faces = old.slice(1).map((p, i) => subtract(p, old[i]!));
    const best = faces.reduce((a, b) => dot(a, across) >= dot(b, across) ? a : b, [0, 0] as Point);
    if (dot(best, across) < 1 || dot(normalize(best), across) < .7) return;
    front = normalize(best);
  }
  const out = scale(left(front), -1);
  function minimumTip(at: Point, axis: Point, sign: number) {
    const side = scale(left(axis), -sign);
    const d = Math.max(0, ...old.map(p => dot(subtract(p, at), side))) * expansion;
    const shiftLength = Math.sqrt(Math.max(0, d * (4 * radius - d)));
    const frontAxis = scale(front, sign);
    const halfTurn = Math.atan2(cross(axis, frontAxis), dot(axis, frontAxis)) / 2;
    const corner = add(at, add(scale(axis, shiftLength + radius * Math.tan(Math.abs(halfTurn))), scale(side, d)));
    return dot(subtract(corner, start), out);
  }
  const tip = Math.max(...old.map(p => dot(subtract(p, start), out)),
    minimumTip(start, approach, 1), minimumTip(end, returnArm, -1)) + extra;
  function shoulder(at: Point, axis: Point, sign: number) {
    const outside = scale(left(axis), -sign);
    const d = Math.max(0, ...old.map(p => dot(subtract(p, at), outside))) * expansion;
    if (d > 2 * radius) return;
    const shift = Math.acos(1 - d / (2 * radius));
    const points = [at], conservative = [at], strokes: ParkingStroke[] = [];
    let position = at, heading = axis;
    function bend(turn: number) {
      if (Math.abs(turn) < 1e-8) return;
      const arc = circular(position, heading, radius, turn);
      points.push(...arc.chords.slice(1)); conservative.push(...arc.tangents.slice(1)); strokes.push(arc.arc);
      position = arc.chords.at(-1)!;
      heading = add(scale(heading, Math.cos(turn)), scale(left(heading), Math.sin(turn)));
    }
    bend(-sign * shift); bend(sign * shift);
    const frontTangent = scale(front, sign), cornerTurn = Math.atan2(cross(heading, frontTangent), dot(heading, frontTangent));
    const intersect = (tip - dot(subtract(position, start), out)) / dot(heading, out);
    const straightLength = intersect - radius * Math.tan(Math.abs(cornerTurn) / 2);
    if (straightLength < -.000001) return;
    if (straightLength > .000001) {
      const next = add(position, scale(heading, straightLength));
      strokes.push(line(position, next)); conservative.push(next); points.push(next); position = next;
    }
    bend(cornerTurn);
    return { points, conservative, strokes, position };
  }
  const first = shoulder(start, approach, 1), second = shoulder(end, returnArm, -1);
  if (!first || !second || dot(subtract(second.position, first.position), front) < -.000001) return;
  const middle = distance(first.position, second.position) > .000001 ? [line(first.position, second.position)] : [];
  const skip = middle.length ? 0 : 1;
  return { points: [...first.points, ...second.points.reverse().slice(skip)], conservative: [...first.conservative, ...second.conservative.reverse().slice(skip)],
    strokes: [...first.strokes, ...middle, ...second.strokes.reverse()] };
}
const section = (first: number, last: number, n: number) => Array.from({ length: (last - first + n) % n + 1 }, (_, i) => (first + i) % n);
function signedPatches(old: Ring, replacement: Ring) {
  // The old and new boundary have the same tangency endpoints. Their closed
  // trace resolves into individual area differences wherever a bevel crosses an arc.
  const trace = [...old, ...replacement.slice(1, -1).reverse()];
  if (trace.length < 3) return [];
  return polygonClipping.union([quantized(trace)]).map(([ring]) => ring.slice(0, -1)).filter(ring => Math.abs(signedArea(ring)) > 1e-8);
}

function renderSurface(road: ParkingDrawingFeature, sweepEnds: SweptEnd[], context: Context,
  raised: RingIndex, drive: RingIndex, maneuvers: RingIndex, gateMouths: RingIndex, otherRoads: RingIndex, details: ParkingDrawingFeature[]) {
  const before = [road.polygon, ...(road.holes ?? [])];
  const quantizedSurface = before.map(quantized);
  const oldLines = road.strokes && new Map(road.strokes.flatMap(s => "from" in s ? [[edgeKey(s.from, s.to), s] as const] : []));
  const untouched = new Set(road.strokes ?? []);
  const occupied = new RingIndex(), nextStrokes: ParkingStroke[] = [];
  const allEdges = before.flatMap(ring => ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return { ring, i, a, b, bounds: boundsOf([a, b]) };
  }));
  function cutsDrive(patch: Ring) {
    if (!drive.overlaps(patch)) return false;
    // Only the part in the original paved surface is a cut. Use the same
    // quantization for the surface and the two bounds of the candidate arc.
    try {
      const cuts = polygonClipping.intersection([quantized(patch)], quantizedSurface);
      return cuts.some(([outer]) => Math.abs(signedArea(outer)) > 1e-7 && drive.overlaps(outer.slice(0, -1)));
    } catch { return true; }
  }
  const after: Ring[] = [];
  let changed = false;
  for (const ring of before) {
    const edges: Edge[] = ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length]!, key = edgeKey(a, b), original = oldLines?.get(key);
      if (original) untouched.delete(original);
      return { a, b, start: a, end: b, length: distance(a, b), axis: normalize(subtract(b, a)), editable: !oldLines || !!original };
    });
    const endCoverage = new Set<number>(), examined = new Set<number>();
    function fit(first: number, last: number, role: Role, cap: boolean): InteriorReviewReason | undefined {
      const indices = section(first, last, edges.length);
      const e = edges[first]!, f = edges[last]!, middle = indices.slice(1, -1);
      if (indices.some(i => edges[i]!.removed || !edges[i]!.editable) || middle.some(i => edges[i]!.edit)
        || e.edit || f.start !== f.a || e.end !== e.b) return "tangent";
      if (context.input.entrances.some(gate => indices.slice(1).some(i => pointSegmentDistance(edges[i]!.a, gate.start, gate.end) < 2.0))) return "outline";
      const oldVertices = indices.slice(1).map(i => edges[i]!.a);
      const options = cap ? [false, true].flatMap(skew => [0, .5, 1, 1.5].flatMap(extra => [0, 1].map(expansion => ({ extra, expansion, skew })))) :
        (role === "end" ? [0, .4, .5] : [0, .2, .3, .4]).map(extra => ({ extra, expansion: 0, skew: false }));
      const radii = context.radius ? [context.radius] : cap ? context.trialRadii : tangentRadii(e, f, context.trialRadii);
      let failure: InteriorReviewReason | undefined;
      for (const radius of radii) for (const { extra, expansion, skew } of options) {
        const chain = cap ? endCap(e, f, oldVertices, radius, extra, expansion, skew) : fillet(e, f, radius, extra);
        if (!chain) continue;
        const near = chain.points[0]!, far = chain.points.at(-1)!;
        const old = [near, ...oldVertices, far];
        const both = [chain.points, chain.conservative];
        let patches: Ring[];
        try { patches = both.flatMap(replacement => signedPatches(old, replacement)); }
        catch { failure ??= "outline"; continue; }
        if (!patches.length) continue;
        if (patches.some(p => !containsRing(context.input.boundary, p) || raised.overlaps(p))) {
          failure ??= "blocked";
          continue;
        }
        if (patches.some(p => occupied.overlaps(p) || otherRoads.overlaps(p) || gateMouths.overlaps(p))) {
          failure ??= "outline";
          continue;
        }
        if (patches.some(cutsDrive)) {
          failure ??= "drive";
          continue;
        }
        // New pavement can overlap a parking maneuver, but its raised edge cannot cross it.
        // The sampled chords are within 1 mm of the analytical arc.
        if (chain.points.some((p, i) => i && distance(chain.points[i - 1]!, p) > .00001 &&
          maneuvers.overlaps(corridor(chain.points[i - 1]!, p, .0022)))) {
          failure ??= "maneuver";
          continue;
        }
        // Prevent an edit from crossing another part of the same outline or closing a hole.
        const unrelated = new Set(indices);
        if (patches.some(p => {
          const bounds = boundsOf(p);
          return allEdges.some(edge => {
            if ((edge.ring === ring && unrelated.has(edge.i)) || !boundsOverlap(bounds, edge.bounds)) return false;
            if (locate(edge.a, p) > 0 || locate(edge.b, p) > 0) return true;
            const direction = subtract(edge.b, edge.a);
            return p.some((a, i) => {
              const b = p[(i + 1) % p.length]!, edgeDirection = subtract(b, a);
              const t = cross(direction, edgeDirection);
              if (Math.abs(t) < 1e-10) return false;
              const vector = subtract(a, edge.a), u = cross(vector, edgeDirection) / t, v = cross(vector, direction) / t;
              return u > 1e-7 && u < 1 - 1e-7 && v > 1e-7 && v < 1 - 1e-7;
            });
          });
        })) {
          failure ??= "outline";
          continue;
        }
        e.end = near; e.edit = chain; f.start = far;
        for (const i of middle) edges[i]!.removed = true;
        for (const p of patches) occupied.add(p);
        const id = `internal-curb-${role}-${details.length + 1}`;
        details.push({ id, kind: "curb", curbRole: role, polygon: [], strokes: chain.strokes });
        context.onEdit?.(patches, chain.points);
        if (role === "end") context.report.ends++; else context.report.junctions++;
        changed = true;
        return;
      }
      return failure ?? "tangent";
    }
    // Several original bevel vertices belong to one junction/head. Keep one ID
    // per physical location; a partially rounded site still reports a constraint.
    function finishBevel(indices: number[], role: Role, reason: InteriorReviewReason) {
      const start = details.length;
      let missed = 0, attempted = 0;
      for (const i of indices.slice(1)) {
        const previous = (i + edges.length - 1) % edges.length;
        const e = edges[previous]!, f = edges[i]!;
        const turn = Math.atan2(cross(e.axis, f.axis), dot(e.axis, f.axis));
        if (Math.abs(turn) < Math.PI / 12 || Math.abs(turn) > Math.PI * .85 || Math.min(e.length, f.length) < .30) continue;
        attempted++;
        const failure = fit(previous, i, role, false);
        if (failure) {
          missed++;
          if (reason === "tangent" && failure !== "tangent") reason = failure;
        }
      }
      const partial = details.splice(start);
      if (partial.length) {
        const field = role === "end" ? "ends" : "junctions";
        context.report[field] -= missed ? partial.length : partial.length - 1;
        details.push({ ...partial[0]!, strokes: partial.flatMap(f => f.strokes ?? []) });
      }
      if (!attempted || missed) {
        context.report.unresolved++;
        const vertices = indices.slice(1).map(i => edges[i]!.a);
        const center = scale(vertices.reduce((sum, p) => add(sum, p), [0, 0] as Point), 1 / vertices.length);
        (context.report.reviews ??= []).push({ role, point: center, reason });
      }
    }
    // Use the reversing envelope to group the many short hull edges into one end treatment.
    const anchors = edges.flatMap((e, i) => e.editable && e.length > 5 ? [i] : []);
    for (const [next, first] of anchors.entries()) {
      for (let step = 1; step <= Math.min(3, anchors.length - 1); step++) {
        const last = anchors[(next + step) % anchors.length]!, indices = section(first, last, edges.length);
        if (indices.length > 45 || dot(edges[first]!.axis, edges[last]!.axis) > -.9999999) continue;
        const body = indices.slice(1).map(i => edges[i]!.a), box = boundsOf(body);
        const matches = sweepEnds.filter(s => boundsOverlap(s.box, box) && body.filter(p => locate(p, s.ring) >= 0 ||
          s.ring.some((q, i) => pointSegmentDistance(p, q, s.ring[(i + 1) % s.ring.length]!) < .003)).length >= Math.max(2, body.length - 3));
        if (!matches.length) continue;
        if (indices.slice(1).some(i => endCoverage.has(i))) break;
        for (const match of matches) match.covered = true;
        indices.slice(1).forEach(i => endCoverage.add(i));
        const failure = fit(first, last, "end", true);
        if (failure) finishBevel(indices, "end", failure);
        break;
      }
    }
    // An exposed reversing envelope can have short, skewed approach edges.
    // Record its actual shared curb so it cannot silently bypass an explicit R.
    for (const sweep of sweepEnds.filter(s => !s.covered)) {
      for (const e of edges) {
        if (!e.editable || e.length < .3 || !boundsOverlap(sweep.box, boundsOf([e.a, e.b]))) continue;
        for (const [i, a] of sweep.ring.entries()) {
          const b = sweep.ring[(i + 1) % sweep.ring.length]!;
          if (Math.max(Math.abs(cross(subtract(a, e.a), e.axis)), Math.abs(cross(subtract(b, e.a), e.axis))) > .003) continue;
          const ta = dot(subtract(a, e.a), e.axis), tb = dot(subtract(b, e.a), e.axis);
          const lo = Math.max(0, Math.min(ta, tb)), hi = Math.min(e.length, Math.max(ta, tb));
          if (hi - lo <= Math.max(.3, sweep.exposedLength)) continue;
          const point = add(e.a, scale(e.axis, (hi + lo) / 2));
          if (context.input.entrances.some(gate => pointSegmentDistance(point, gate.start, gate.end) < 3)) continue;
          sweep.exposedLength = hi - lo; sweep.exposedPoint = point;
        }
      }
    }
    // Long intersecting curb tangents often have a short swept-path bevel between them.
    // Use the two real tangents rather than rounding each millimetre-scale hull vertex.
    const tangents = edges.flatMap((e, i) => e.length >= 3 ? [i] : []);
    for (let j = 0; j < tangents.length; j++) {
      const first = tangents[j]!, last = tangents[(j + 1) % tangents.length]!;
      const indices = section(first, last, edges.length), e = edges[first]!, f = edges[last]!;
      if (first === last || indices.slice(1).some(i => endCoverage.has(i) || examined.has(i))) continue;
      if (indices.some(i => !edges[i]!.editable) || indices.slice(1, -1).reduce((s, i) => s + edges[i]!.length, 0) > 5) continue;
      if (context.input.entrances.some(gate => indices.slice(1).some(i => pointSegmentDistance(edges[i]!.a, gate.start, gate.end) < 3))) continue;
      const turn = Math.atan2(cross(e.axis, f.axis), dot(e.axis, f.axis));
      if (turn > -Math.PI / 6 || turn < -Math.PI * .80) continue;
      indices.slice(1).forEach(i => examined.add(i));
      const failure = fit(first, last, "junction", false);
      if (failure) finishBevel(indices, "junction", failure);
    }
    const result: Ring = [];
    for (const edge of edges) {
      if (edge.removed) continue;
      if (distance(edge.start, edge.end) > .000001) {
        result.push(edge.start);
        if (edge.editable) nextStrokes.push(line(edge.start, edge.end));
      }
      if (edge.edit) result.push(...edge.edit.points.slice(0, -1));
    }
    after.push(result);
  }
  if (changed) {
    road.polygon = after[0]!;
    if (after.length > 1) road.holes = after.slice(1);
    road.strokes = [...nextStrokes, ...untouched];
  }
}

export function drawParkingInterior(roads: ParkingDrawingFeature[], features: ParkingDrawingFeature[], context: Context) {
  const solids = features.filter(f => f.kind !== "road" && f.kind !== "turnaround" || f.retained)
    .flatMap(f => f.kind === "green" && f.holes?.length ? solidGreenParts(f) : [f.polygon]);
  const raised = new RingIndex([...solids, ...(context.input.obstacles ?? []), ...(context.input.columns ?? []),
    ...(context.input.preserveGreen ?? []), ...(context.input.protectedCirculation ?? [])]);
  const maneuvers = new RingIndex(context.protection.maneuvers);
  const drive = new RingIndex([...context.protection.drive, ...context.protection.maneuvers]);
  const gateMouths = new RingIndex(context.input.entrances.filter(gate => distance(gate.start, gate.end) > .0022)
    .map(gate => corridor(gate.start, gate.end, .0022)));
  const details: ParkingDrawingFeature[] = [];
  const sweepEnds = features.filter(f => f.kind === "turnaround" && !f.retained)
    .map((f): SweptEnd => ({ ring: f.polygon, box: boundsOf(f.polygon), covered: false, exposedLength: 0 }));
  for (const road of roads) {
    const others = new RingIndex(roads.filter(other => other !== road).map(other => other.polygon));
    renderSurface(road, sweepEnds, context, raised, drive, maneuvers, gateMouths, others, details);
  }
  for (const sweep of sweepEnds) {
    if (!sweep.covered && sweep.exposedPoint) {
      context.report.unresolved++;
      (context.report.reviews ??= []).push({ role: "end", point: sweep.exposedPoint, reason: "tangent" });
    }
  }
  return details;
}
