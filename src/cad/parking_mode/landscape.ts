import earcut, { flatten } from "earcut";
import ClipperLib, { type Path, type Paths } from "clipper-lib";
import { add, boundsOf, boundsOverlap, left, scale, subtract,
  type Point, type Ring } from "./geometry.js";

export type GreenSurface = { polygon: Ring; holes?: Ring[] };
type Opening = { from: Point; inward: Point; width: number };

/** Non-overlapping solid pieces for the solver. Their union is the CAD surface including its voids. */
export function solidGreenParts(surface: GreenSurface): Ring[] {
  const rings = [surface.polygon, ...(surface.holes ?? [])];
  const points = rings.flat();
  const { vertices, holes } = flatten(rings);
  const triangles = earcut(vertices, holes);
  const parts: Ring[] = [];
  for (let i = 0; i < triangles.length; i += 3) {
    parts.push([points[triangles[i]!]!, points[triangles[i + 1]!]!, points[triangles[i + 2]!]!]);
  }
  return parts;
}

const unitsPerMetre = 10_000_000;
const coordinateLimit = 2 ** 51; // headroom below Clipper's 2^52 integer range

/** Land within the perpendicular setback of the boundary, cut at the surveyed vehicle openings. */
export function perimeterGreenBelt(boundary: Ring, width: number, gates: readonly Opening[], exclusions: Ring[] = []) {
  const surfaces: GreenSurface[] = [];
  if (boundary.length < 3 || !Number.isFinite(width) || width <= 0) return { surfaces, blockers: [] as Ring[] };
  const origin = boundary[0]!;
  function path(ring: Ring): Path {
    const points = ring.map(p => {
      const X = Math.round((p[0] - origin[0]) * unitsPerMetre), Y = Math.round((p[1] - origin[1]) * unitsPerMetre);
      if (!Number.isSafeInteger(X) || !Number.isSafeInteger(Y) || Math.max(Math.abs(X), Math.abs(Y)) > coordinateLimit)
        throw new Error("绿带几何坐标超出计算范围，请核对图纸单位。");
      return { X, Y };
    });
    // All exclusions are solid. A common winding makes overlaps subtract just once.
    return ClipperLib.Clipper.Orientation(points) ? points : points.reverse();
  }
  const site = path(boundary);
  // Negative offset can split the parking core, or consume a whole narrow limb.
  // Round joins at re-entrant vertices keep a true equidistant inner edge (0.5 mm chord tolerance).
  // Clipper rounds the number of arc steps. A shorter target chord also
  // bounds the residual chord at the end of each rounded join.
  const inset = new ClipperLib.ClipperOffset(2, .0002 * unitsPerMetre);
  inset.AddPath(site, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const cuts: Paths = [];
  inset.Execute(cuts, -width * unitsPerMetre);
  for (const gate of gates) {
    const side = scale(left(gate.inward), gate.width / 2);
    const a = subtract(gate.from, side), b = add(gate.from, side);
    // Extend just past both band edges to open the full clear width on rotated survey lines.
    const start = scale(gate.inward, -.0001), end = scale(gate.inward, width + .0001);
    cuts.push(path([add(a, start), add(b, start), add(b, end), add(a, end)]));
  }
  const bounds = boundsOf(boundary);
  for (const exclusion of exclusions) {
    if (exclusion.length >= 3 && boundsOverlap(bounds, boundsOf(exclusion))) cuts.push(path(exclusion));
  }
  const clip = new ClipperLib.Clipper();
  clip.StrictlySimple = true;
  clip.AddPath(site, ClipperLib.PolyType.ptSubject, true);
  clip.AddPaths(cuts, ClipperLib.PolyType.ptClip, true);
  const result = new ClipperLib.PolyTree();
  if (!clip.Execute(ClipperLib.ClipType.ctDifference, result, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero))
    throw new Error("未能生成闭合边界绿带，请检查场地轮廓及开口。");
  const ringToDrawing = (ring: Path): Ring => ring.map(p => [origin[0] + p.X / unitsPerMetre, origin[1] + p.Y / unitsPerMetre]);
  for (const { outer, holes } of ClipperLib.JS.PolyTreeToExPolygons(result)) {
    surfaces.push({ polygon: ringToDrawing(outer), ...(holes.length && { holes: holes.map(ringToDrawing) }) });
  }
  return { surfaces, blockers: surfaces.flatMap(solidGreenParts) };
}
