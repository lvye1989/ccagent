export type Point = [number, number];
export type Ring = Point[];
export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };
export const EPSILON = 1e-6;

export const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
export const subtract = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
export const scale = (a: Point, factor: number): Point => [a[0] * factor, a[1] * factor];
export const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
export const left = (a: Point): Point => [-a[1], a[0]];
export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const midpoint = (a: Point, b: Point) => scale(add(a, b), 0.5);
export const lerp = (a: Point, b: Point, t: number) => add(a, scale(subtract(b, a), t));
export const normalize = (a: Point) => scale(a, 1 / Math.hypot(...a));
export const radians = (angle: number) => angle * Math.PI / 180;

export function rotate(point: Point, angle: number): Point {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [cos * point[0] - sin * point[1], sin * point[0] + cos * point[1]];
}

export function boundsOf(ring: Ring): Bounds {
  const result: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const [x, y] of ring) {
    result.minX = Math.min(result.minX, x);
    result.maxX = Math.max(result.maxX, x);
    result.minY = Math.min(result.minY, y);
    result.maxY = Math.max(result.maxY, y);
  }
  return result;
}

export function boundsOverlap(a: Bounds, b: Bounds) {
  return a.minX <= b.maxX + EPSILON && a.maxX >= b.minX - EPSILON && a.minY <= b.maxY + EPSILON && a.maxY >= b.minY - EPSILON;
}

export function signedArea(ring: Ring) {
  if (!ring.length) return 0;
  const origin = ring[0]!;
  return ring.reduce((area, point, i) => area + cross(subtract(point, origin), subtract(ring[(i + 1) % ring.length]!, origin)), 0) / 2;
}

export function rectangle(x0: number, y0: number, x1: number, y1: number): Ring {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export function corridor(a: Point, b: Point, width: number): Ring {
  const side = scale(left(normalize(subtract(b, a))), width / 2);
  return [subtract(a, side), subtract(b, side), add(b, side), add(a, side)];
}

export function pointSegmentDistance(p: Point, a: Point, b: Point) {
  const v = subtract(b, a);
  const len2 = dot(v, v);
  if (len2 < EPSILON ** 2) return distance(p, a);
  const t = Math.max(0, Math.min(1, dot(subtract(p, a), v) / len2));
  return distance(p, lerp(a, b, t));
}

// Returns -1 outside, 0 on the boundary, and 1 inside.
export function locate(p: Point, ring: Ring): -1 | 0 | 1 {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    if (p[0] >= Math.min(a[0], b[0]) - EPSILON && p[0] <= Math.max(a[0], b[0]) + EPSILON
      && p[1] >= Math.min(a[1], b[1]) - EPSILON && p[1] <= Math.max(a[1], b[1]) + EPSILON
      && pointSegmentDistance(p, a, b) <= EPSILON) return 0;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] > p[0]) inside = !inside;
  }
  return inside ? 1 : -1;
}

function side(p: Point, a: Point, b: Point) {
  const ab = subtract(b, a);
  const value = cross(ab, subtract(p, a));
  const tolerance = EPSILON * Math.hypot(...ab);
  return value > tolerance ? 1 : value < -tolerance ? -1 : 0;
}

function crosses(a: Point, b: Point, c: Point, d: Point) {
  return side(a, c, d) * side(b, c, d) < 0 && side(c, a, b) * side(d, a, b) < 0;
}

function intersects(a: Point, b: Point, c: Point, d: Point) {
  return crosses(a, b, c, d) || pointSegmentDistance(a, c, d) <= EPSILON
    || pointSegmentDistance(b, c, d) <= EPSILON || pointSegmentDistance(c, a, b) <= EPSILON
    || pointSegmentDistance(d, a, b) <= EPSILON;
}

export function cleanRing(ring: Ring): Ring | undefined {
  if (!Array.isArray(ring) || ring.length < 3 || ring.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite))) return;
  const points = ring.filter((point, i) => i === 0 || distance(point, ring[i - 1]!) > EPSILON);
  if (points.length > 1 && distance(points[0]!, points.at(-1)!) <= EPSILON) points.pop();
  if (points.length < 3) return;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    const c = points[(i + 2) % points.length]!;
    if (side(c, a, b) === 0 && dot(subtract(b, a), subtract(c, b)) < 0) return;
    for (let j = i + 2; j < points.length && (i > 0 || j < points.length - 1); j++) {
      if (intersects(a, b, points[j]!, points[(j + 1) % points.length]!)) return;
    }
  }
  const area = signedArea(points);
  if (Math.abs(area) <= EPSILON) return;
  return area > 0 ? points : points.reverse();
}

// Most site, vehicle and swept-path rings are convex. Their inward edge
// normals are reusable throughout a candidate's collision checks.
type HalfPlane = { x: number; y: number; nx: number; ny: number };
const convexPlanes = new WeakMap<Ring, HalfPlane[] | null>();
function planesOf(ring: Ring) {
  const cached = convexPlanes.get(ring);
  if (cached !== undefined) return cached;
  const winding = Math.sign(signedArea(ring));
  const planes: HalfPlane[] = [];
  if (winding) for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i]!, end = ring[(i + 1) % ring.length]!;
    const dx = end[0] - x, dy = end[1] - y;
    const length = Math.hypot(dx, dy);
    if (length <= EPSILON) continue;
    const nx = -dy / length * winding, ny = dx / length * winding;
    if (ring.some(p => (p[0] - x) * nx + (p[1] - y) * ny < -EPSILON)) {
      convexPlanes.set(ring, null);
      return null;
    }
    planes.push({ x, y, nx, ny });
  }
  const result = planes.length >= 3 ? planes : null;
  convexPlanes.set(ring, result);
  return result;
}

export function containsRing(container: Ring, subject: Ring) {
  const planes = planesOf(container);
  if (planes) return planes.every(({ x, y, nx, ny }) => subject.every(p => (p[0] - x) * nx + (p[1] - y) * ny >= -EPSILON));
  if (subject.some(p => locate(p, container) < 0)) return false;
  for (let i = 0; i < subject.length; i++) {
    const a = subject[i]!, b = subject[(i + 1) % subject.length]!;
    const v = subtract(b, a), len2 = dot(v, v);
    if (len2 <= EPSILON ** 2) continue;
    const touches = [0, 1];
    for (let j = 0; j < container.length; j++) {
      const c = container[j]!, d = container[(j + 1) % container.length]!;
      if (crosses(a, b, c, d)) return false;
      if (pointSegmentDistance(c, a, b) <= EPSILON) touches.push(dot(subtract(c, a), v) / len2);
    }
    touches.sort((a, b) => a - b);
    for (let j = 1; j < touches.length; j++) if (locate(lerp(a, b, (touches[j - 1]! + touches[j]!) / 2), container) < 0) return false;
  }
  return true;
}

export function overlaps(a: Ring, b: Ring, aBounds = boundsOf(a), bBounds = boundsOf(b)) {
  if (Math.min(aBounds.maxX, bBounds.maxX) - Math.max(aBounds.minX, bBounds.minX) <= EPSILON
    || Math.min(aBounds.maxY, bBounds.maxY) - Math.max(aBounds.minY, bBounds.minY) <= EPSILON) return false;
  const planesA = planesOf(a), planesB = planesOf(b);
  if (planesA && planesB) {
    const intersectsInterior = (planes: HalfPlane[], ring: Ring) => planes.every(({ x, y, nx, ny }) =>
      ring.some(p => (p[0] - x) * nx + (p[1] - y) * ny > EPSILON));
    return intersectsInterior(planesA, b) && intersectsInterior(planesB, a);
  }
  if (a.some(point => locate(point, b) > 0) || b.some(point => locate(point, a) > 0)) return true;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) if (crosses(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!)) return true;
  }
  for (const [ring, other] of [[a, b], [b, a]] as const) {
    const turn = Math.sign(signedArea(ring));
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
      if (distance(p, q) <= EPSILON) continue;
      const mid = midpoint(p, q);
      if (locate(mid, other) > 0) return true;
      if (locate(mid, other) === 0 && locate(add(mid, scale(left(normalize(subtract(q, p))), turn * EPSILON * 16)), other) > 0) return true;
    }
  }
  return false;
}

export function convexHull(points: Ring): Ring {
  const sorted = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  function half(input: Ring) {
    const result: Ring = [];
    for (const point of input) {
      while (result.length >= 2 && cross(subtract(result.at(-1)!, result.at(-2)!), subtract(point, result.at(-1)!)) <= EPSILON) result.pop();
      result.push(point);
    }
    result.pop();
    return result;
  }
  return [...half(sorted), ...half(sorted.reverse())];
}

/** Exact checks are restricted to nearby rings; long roads stay in one shared list. */
export class RingIndex {
  readonly #cells = new Map<string, { ring: Ring; bounds: Bounds }[]>();
  readonly #wide: { ring: Ring; bounds: Bounds }[] = [];
  readonly #all: { ring: Ring; bounds: Bounds }[] = [];

  constructor(rings: Ring[] = []) { for (const ring of rings) this.add(ring); }

  #keys(bounds: Bounds) {
    const x0 = Math.floor(bounds.minX / 8), x1 = Math.floor(bounds.maxX / 8);
    const y0 = Math.floor(bounds.minY / 8), y1 = Math.floor(bounds.maxY / 8);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 100) return [];
    const keys: string[] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) keys.push(`${x},${y}`);
    return keys;
  }

  add(ring: Ring) {
    const item = { ring, bounds: boundsOf(ring) };
    this.#all.push(item);
    const keys = this.#keys(item.bounds);
    if (!keys.length) this.#wide.push(item);
    for (const key of keys) {
      let cell = this.#cells.get(key);
      if (!cell) this.#cells.set(key, cell = []);
      cell.push(item);
    }
  }

  overlaps(ring: Ring) {
    const bounds = boundsOf(ring);
    const keys = this.#keys(bounds);
    const nearby = keys.length ? [...new Set([...this.#wide, ...keys.flatMap(key => this.#cells.get(key) ?? [])])] : this.#all;
    return nearby.some(item => overlaps(ring, item.ring, bounds, item.bounds));
  }
}
