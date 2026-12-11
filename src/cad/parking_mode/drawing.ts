import polygonClipping, { type Polygon } from "polygon-clipping";
import type { ParkingFeature, ParkingInput, ParkingDiagnostic } from "./engine.js";
import { drawParkingEntrances, type ParkingStroke } from "./entranceDrawing.js";
import { drawParkingInterior, type InteriorProtection, type InteriorReport } from "./interiorDrawing.js";
import standards from "./standards.json" with { type: "json" };
import { signedArea, type Ring } from "./geometry.js";

export type ParkingDrawingFeature = Omit<ParkingFeature, "kind"> & {
  kind: ParkingFeature["kind"] | "curb" | "marking"; holes?: Ring[]; strokes?: ParkingStroke[]; curbRole?: "junction" | "end";
};
const plotPrecision = 1_000;

function plotRing(ring: Ring): Ring {
  const points: Ring = [];
  for (const [x, y] of ring) {
    const next: [number, number] = [Math.round(x * plotPrecision) / plotPrecision, Math.round(y * plotPrecision) / plotPrecision];
    const previous = points.at(-1);
    if (!previous || previous[0] !== next[0] || previous[1] !== next[1]) points.push(next);
  }
  const first = points[0], last = points.at(-1);
  if (first && last && first[0] === last[0] && first[1] === last[1]) points.pop();
  return points;
}

function mergeRoadOutlines(rings: Ring[]): ParkingDrawingFeature[] {
  const polygons = rings.map(plotRing).filter(ring => ring.length >= 3 && Math.abs(signedArea(ring)) > 1e-8);
  if (!polygons.length) return [];
  const parts: Polygon[][] = [];
  for (let first = 0; first < polygons.length; first += 128) {
    const group = polygons.slice(first, first + 128).map(ring => [ring]);
    parts.push(polygonClipping.union(group[0]!, ...group.slice(1)));
  }
  const union = parts.length === 1 ? parts[0]! : polygonClipping.union(parts[0]!, ...parts.slice(1));
  return union.map(([outer, ...holes], index) => ({ id: `road-outline-${index + 1}`, kind: "road",
    polygon: outer!.slice(0, -1), ...(holes.length > 0 && { holes: holes.map(ring => ring.slice(0, -1)) }) }));
}

/** Keep engineering envelopes in the solver and draft only the visible surfaces. */
export function parkingDrawingFeatures(features: ParkingFeature[], entrances?: {
  input: ParkingInput; diagnostics: ParkingDiagnostic[]; radius?: number; maneuverEnvelopes?: Ring[];
  interiorProtection?: InteriorProtection; internalCurbRadius?: number; internalTrialRadii?: readonly number[]; interiorReport?: InteriorReport;
  onInteriorEdit?: (patches: Ring[], curb: Ring) => void;
}): ParkingDrawingFeature[] {
  const road: Ring[] = [], visible: ParkingDrawingFeature[] = [];
  for (const feature of features) {
    if (!feature.retained && (feature.kind === "road" || feature.kind === "turnaround")) road.push(feature.polygon);
    // The solver retains walking links for accessibility and collision checks.
    else if (feature.kind !== "charging" && feature.kind !== "pedestrian") visible.push(feature);
  }
  const roads = mergeRoadOutlines(road);
  const details = entrances ? drawParkingEntrances(roads, features, entrances) : [];
  if (entrances?.interiorProtection) details.push(...drawParkingInterior(roads, features, {
    input: entrances.input, protection: entrances.interiorProtection, radius: entrances.internalCurbRadius,
    trialRadii: entrances.internalTrialRadii ?? standards.aisle.internalCurbFillets.trialRadii,
    report: entrances.interiorReport ?? { ends: 0, junctions: 0, unresolved: 0 },
    onEdit: entrances.onInteriorEdit,
  }));
  return [...roads, ...visible, ...details];
}
