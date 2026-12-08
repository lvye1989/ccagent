import type { ParkingDiagnostic, ParkingEntrance, ParkingInput } from "./engine.js";
import {
  add, cleanRing, containsRing, corridor, cross, distance, dot, left, locate, midpoint,
  normalize, pointSegmentDistance, RingIndex, scale, subtract, type Point, type Ring,
} from "./geometry.js";
import type { ParkingDrawingFeature } from "./drawing.js";
import { solidGreenParts } from "./landscape.js";

export type ParkingStroke = { from: Point; to: Point } | { center: Point; radius: number; startAngle: number; endAngle: number };
type Surface = { polygon: Ring; holes?: Ring[] };
type EdgePlot = { fill: Ring; strokes: ParkingStroke[]; edited?: boolean };
type GateContext = { input: ParkingInput; diagnostics: ParkingDiagnostic[]; radius?: number; maneuverEnvelopes?: Ring[] };
type CurbLimits = { fixed: RingIndex; planting: RingIndex };
const line = (from: Point, to: Point): ParkingStroke => ({ from, to });
const degrees = (radians: number) => (radians * 180 / Math.PI + 360) % 360;
const angleAt = (p: Point, center: Point) => Math.atan2(p[1] - center[1], p[0] - center[0]);
const insideRoad = (p: Point, road: Surface) => locate(p, road.polygon) > 0 && !(road.holes ?? []).some(h => locate(p, h) >= 0);

// Intersect the straight throat shoulder with a downstream road edge. Round the
// intersection only if this adds pavement outside the entire existing drive envelope.
function fitReturn(arm: Ring, endIndex: number, sweep: 1 | -1, radius: number, road: Surface, boundary: Ring, limits: CurbLimits) {
  const start = arm[0]!, next = arm[1]!, a = arm[endIndex]!, b = arm[endIndex + 1]!;
  const enter = normalize(subtract(next, start)), leave = normalize(subtract(b, a));
  const sin = cross(enter, leave), turn = Math.atan2(sin, dot(enter, leave));
  if (turn * sweep < Math.PI / 24 || Math.abs(turn) > Math.PI * .78) return;
  const t = cross(subtract(a, start), leave) / sin;
  const advance = radius * Math.tan(Math.abs(turn) / 2);
  const nearDepth = t - advance;
  if (!(nearDepth >= .2 && nearDepth < Math.min(14, distance(start, next)) - .001)) return;
  const near = add(start, scale(enter, nearDepth));
  const far = add(add(start, scale(enter, t)), scale(leave, advance));
  if (pointSegmentDistance(far, a, b) > .001 || distance(start, far) > 19) return;
  const center = add(near, scale(left(enter), radius * sweep));
  const angle = angleAt(near, center);
  // At most 2 mm sagitta; tessellation is only used for occupancy and filled previews.
  const segments = Math.max(2, Math.ceil(Math.abs(turn) / (2 * Math.acos(1 - Math.min(.002 / radius, 1)))));
  const arcPoints: Ring = [near];
  for (let i = 1; i < segments; i++) {
    const heading = angle + turn * i / segments;
    arcPoints.push(add(center, [radius * Math.cos(heading), radius * Math.sin(heading)]));
  }
  arcPoints.push(far);
  // Never cut a corner off the solver's vehicle swept path or place a raised curb in a bay or walk.
  if (arcPoints.slice(1, -1).some(p => insideRoad(p, road))) return;
  const addedPavement = cleanRing([...arcPoints, ...arm.slice(1, endIndex + 1).reverse()]);
  if (!addedPavement || !containsRing(boundary, addedPavement) || limits.fixed.overlaps(addedPavement) || limits.planting.overlaps(addedPavement)) return;
  if ([road.polygon, ...(road.holes ?? [])].some(ring => ring.some(p => locate(p, addedPavement) > 0))) return;
  if (limits.fixed.overlaps(corridor(start, near, .04))) return;
  const arc = { center, radius, startAngle: degrees(sweep > 0 ? angle : angle + turn), endAngle: degrees(sweep > 0 ? angle + turn : angle) };
  return { near, far, arcPoints, arc, addedPavement };
}

function plotArm(gate: ParkingEntrance, ring: Ring, plots: EdgePlot[], startIndex: number, step: 1 | -1,
  radii: number[], road: Surface, context: GateContext, limits: CurbLimits, curb: ParkingStroke[]) {
  const n = ring.length, index = (i: number) => (i % n + n) % n;
  const origin = ring[startIndex]!, center = midpoint(gate.start, gate.end);
  // An access wider than the modelled driving lane must keep its surveyed aperture.
  if (Math.min(distance(origin, gate.start), distance(origin, gate.end)) > .03) return;
  const arm: Ring = [origin], edges: number[] = [];
  for (let i = 0; i < Math.min(n - 2, 48); i++) {
    const at = index(startIndex + step * i), next = index(at + step), edge = step === 1 ? at : next;
    if (plots[edge]!.edited || distance(arm.at(-1)!, origin) > 21) break;
    arm.push(ring[next]!);
    edges.push(edge);
  }
  if (arm.length < 2 || distance(origin, arm[1]!) < .15) return;
  const inward = normalize(subtract(arm[1]!, origin));
  const outward = normalize(subtract(origin, center));
  if (Math.abs(dot(inward, outward)) > .1) return;
  const sweep = Math.sign(cross(inward, outward)) as 1 | -1;
  for (const radius of radii) for (let i = 1; i < arm.length - 1; i++) {
    const fit = fitReturn(arm, i, sweep, radius, road, context.input.boundary, limits);
    if (!fit) continue;
    const end = arm[i + 1]!;
    const fill = [origin, ...fit.arcPoints, end];
    for (const edge of edges.slice(0, i + 1)) plots[edge] = { fill: [], strokes: [], edited: true };
    plots[step === 1 ? edges[0]! : edges[i]!] = { fill: step === 1 ? fill : fill.reverse(), strokes: [line(fit.far, end)], edited: true };
    curb.push(line(origin, fit.near), fit.arc);
    limits.fixed.add(fit.addedPavement);
    return radius;
  }
  // A straight continuation or a constrained corner keeps the modelled pavement unchanged.
  const end = add(origin, scale(inward, Math.min(4, distance(origin, arm[1]!))));
  if (!limits.fixed.overlaps(corridor(origin, end, .04))) {
    plots[edges[0]!] = { ...plots[edges[0]!]!, strokes: [line(end, arm[1]!)], edited: true };
    curb.push(line(origin, end));
  }
}

function directionMarks(gate: ParkingEntrance, inward: Point, road: Surface) {
  const middle = midpoint(gate.start, gate.end);
  const directions = gate.direction === "both" ? [1, -1] : [gate.direction === "entry" ? 1 : -1];
  return directions.flatMap(sign => {
    const lane = directions.length === 2 ? -sign * distance(gate.start, gate.end) / 4 : 0;
    const base = add(add(middle, scale(left(inward), lane)), scale(inward, 2.2));
    const axis = scale(inward, sign), normal = left(axis);
    const tip = add(base, axis), tail = subtract(base, axis);
    const wings = [-.32, .32].map(offset => add(subtract(tip, scale(axis, .6)), scale(normal, offset)));
    if (![tip, tail, ...wings].every(p => insideRoad(p, road))) return [];
    return [line(tail, tip), ...wings.map(p => line(p, tip))];
  });
}

// The survey may put a narrow opening in the middle of a much longer boundary
// edge, or split its cap at an extra vertex. Keep the lines outside the gate.
function openAperture(stroke: ParkingStroke, gate: ParkingEntrance): ParkingStroke[] | undefined {
  if (!("from" in stroke)) return;
  const length = distance(gate.start, gate.end);
  const axis = normalize(subtract(gate.end, gate.start));
  const a = subtract(stroke.from, gate.start), b = subtract(stroke.to, gate.start);
  if (Math.abs(cross(a, axis)) > .027 || Math.abs(cross(b, axis)) > .027) return;
  const x = dot(a, axis), y = dot(b, axis), span = y - x;
  if (Math.abs(span) < .001) return;
  const t0 = -x / span, t1 = (length - x) / span;
  const near = Math.max(0, Math.min(t0, t1)), far = Math.min(1, Math.max(t0, t1));
  if (far <= near) return;
  const at = (t: number) => add(stroke.from, scale(subtract(stroke.to, stroke.from), t));
  return [...(near > .000001 ? [line(stroke.from, at(near))] : []), ...(far < .999999 ? [line(at(far), stroke.to)] : [])];
}

// Road unions snap to the millimetre. Restore the original approach sides
// at a planted gate so the exported road and green belt share the same edge.
function restoreGateShoulders(roads: Surface[], features: ParkingDrawingFeature[], gates: ParkingEntrance[]) {
  const shoulders: [Point, Point][] = [];
  for (const { kind, polygon } of features) {
    if (kind !== "road" || polygon.length !== 4) continue;
    for (let i = 0; i < 4; i++) {
      const a = polygon[i]!, b = polygon[(i + 1) % 4]!;
      if (gates.some(gate => (distance(a, gate.start) <= .027 && distance(b, gate.end) <= .027)
        || (distance(a, gate.end) <= .027 && distance(b, gate.start) <= .027))) {
        shoulders.push([a, polygon[(i + 3) % 4]!], [b, polygon[(i + 2) % 4]!]);
        break;
      }
    }
  }
  const tolerance = .00072; // maximum displacement on a 1 mm XY grid (sqrt(2)/2 mm).
  for (const road of roads) road.polygon = road.polygon.map(p => {
    for (const [a, b] of shoulders) {
      if (distance(a, b) <= tolerance || pointSegmentDistance(p, a, b) > tolerance) continue;
      if (distance(p, a) <= tolerance) return a;
      if (distance(p, b) <= tolerance) return b;
      const axis = normalize(subtract(b, a));
      return add(a, scale(axis, dot(subtract(p, a), axis)));
    }
    return p;
  });
}

export function drawParkingEntrances(roads: ParkingDrawingFeature[], features: ParkingDrawingFeature[], context: GateContext) {
  const { input, diagnostics } = context;
  if (!input.entrances.length) return [];
  // A gate shoulder can be the shared edge of the verified driveway and its
  // perimeter planting. Only new pavement must clear the planting interior.
  const fixed = new RingIndex([...(input.obstacles ?? []), ...(input.columns ?? []), ...(input.protectedCirculation ?? []),
    ...(context.maneuverEnvelopes ?? [])]);
  const limits = { fixed, planting: new RingIndex() };
  if (features.some(f => f.kind === "green" && f.plantingForm === "perimeter" && !f.retained))
    restoreGateShoulders(roads, features, input.entrances);
  for (const feature of features) {
    if (feature.kind === "road" || feature.kind === "turnaround") continue;
    if (feature.kind === "green" && feature.plantingForm === "perimeter" && !feature.retained) {
      for (const piece of solidGreenParts(feature)) limits.planting.add(piece);
    } else fixed.add(feature.polygon);
  }
  const details: ParkingDrawingFeature[] = [];
  const treated = new Set<string>();
  const heavy = features.some(f => f.vehicle && f.vehicle !== "small" && f.vehicle !== "micro");
  // Concept-stage trial radii for the inner junction; a specified design radius is never reduced.
  const radiusOptions = context.radius ? [context.radius] : heavy ? [10, 8, 6] : [5.5, 4, 3];
  for (const road of roads) {
    const ring = road.polygon;
    const plots: EdgePlot[] = ring.map((a, i) => ({ fill: [a, ring[(i + 1) % ring.length]!], strokes: [line(a, ring[(i + 1) % ring.length]!)] }));
    let changed = false;
    for (const gate of input.entrances) {
      for (const plot of plots) {
        plot.strokes = plot.strokes.flatMap(stroke => {
          const remainder = openAperture(stroke, gate);
          if (remainder) changed = true;
          return remainder ?? [stroke];
        });
      }
      const cap = ring.findIndex((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        return pointSegmentDistance(a, gate.start, gate.end) < .027 && pointSegmentDistance(b, gate.start, gate.end) < .027
          && pointSegmentDistance(midpoint(gate.start, gate.end), a, b) < .027 && distance(a, b) > .5;
      });
      if (cap < 0 || treated.has(gate.id)) continue;
      changed = true;
      treated.add(gate.id);
      plots[cap] = { ...plots[cap]!, strokes: [], edited: true };
      const curb: ParkingStroke[] = [];
      const radii = ([[-1, cap], [1, (cap + 1) % ring.length]] as const).flatMap(([step, i]) =>
        plotArm(gate, ring, plots, i, step, radiusOptions, road, context, limits, curb) ?? []);
      if (curb.length) details.push({ id: `${gate.id}-curb`, kind: "curb", polygon: [], strokes: curb });
      const edge = normalize(subtract(ring[(cap + 1) % ring.length]!, ring[cap]!));
      const marks = directionMarks(gate, left(edge), road);
      if (marks.length) details.push({ id: `${gate.id}-direction`, kind: "marking", polygon: [], strokes: marks });
      if (radii.length < 2) diagnostics.push({ code: "curb_return_review", severity: "warning", featureIds: [gate.id],
        message: `${gate.id} ${radii.length ? "一侧有相切圆弧" : "保留经校核的通行轮廓"}，其余侧需结合直行车道、净距和扫掠空间复核${context.radius ? `指定的 R${context.radius} m` : "路缘线形"}。` });
    }
    if (changed) {
      road.strokes = [...plots.flatMap(plot => plot.strokes), ...(road.holes ?? []).flatMap(hole => hole.map((a, i) => line(a, hole[(i + 1) % hole.length]!)))];
      road.polygon = plots.flatMap(plot => plot.fill.slice(0, -1));
    }
  }
  for (const gate of input.entrances) if (!treated.has(gate.id)) diagnostics.push({ code: "curb_opening_review", severity: "warning", featureIds: [gate.id],
    message: `${gate.id} 的入口与车道交界较复杂，请按测绘数据复核开口线形。` });
  diagnostics.push({ code: "external_curb_alignment", severity: "warning",
    message: "路缘圆角为场内方案；接入道路的实测缘石、行车方向、出入口视距和场外车辆扫掠需补充校核。" });
  return details;
}
