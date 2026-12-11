import { calculateAccessibleTarget, calculateChargingTargets, vehicleClasses, type ResolvedParkingRules, type VehicleClass } from "./catalog.js";
import { perimeterGreenBelt } from "./landscape.js";
import { parkingDrawingFeatures } from "./drawing.js";
import {
  EPSILON, RingIndex, add, boundsOf, cleanRing, containsRing, convexHull, corridor, cross, distance, dot,
  left, locate, midpoint, normalize, pointSegmentDistance, radians, rectangle, rotate, scale, signedArea, subtract,
  overlaps, type Point, type Ring,
} from "./geometry.js";
import { routeDistances, type ParkingAccessMetrics, type RouteParent } from "./routing.js";
import { analyzeParkingTopology, type ParkingTopology } from "./topology.js";
import { exploreParkingGenomes, PARKING_SEARCH_LIMIT, PARKING_SEARCH_SEED, type Genome, type GenomeEvaluation, type ParkingSearchSummary } from "./genetic.js";

export type { Point, Ring } from "./geometry.js";
export type Charging = "installed" | "ready" | "fast" | "direct";
export type ParkingEntrance = { id: string; start: Point; end: Point; direction: "entry" | "exit" | "both"; portal?: boolean; inward?: Point };
export type ParkingEntranceRange = { id: string; start: Point; end: Point; widthMeters: number; direction: ParkingEntrance["direction"] };
export type FixedStall = {
  id: string; polygon: Ring; vehicle?: VehicleClass; accessible?: boolean; charging?: Charging; access?: [Point, Point]; specialType?: string;
};
export type ParkingGoals = {
  total?: number; vehicles?: Partial<Record<VehicleClass, number>>; accessible?: number;
  chargingInstalled?: number; chargingReady?: number; chargingFast?: number; chargingDirectBuild?: number; chargingSmallInstalled?: number; greenArea?: number;
  priority?: "capacity" | "green" | "circulation";
};
export type ParkingInput = {
  boundary: Ring; entrances: ParkingEntrance[]; entranceRanges?: ParkingEntranceRange[]; obstacles?: Ring[]; columns?: Ring[]; preserveGreen?: Ring[];
  fixedStalls?: FixedStall[]; specialStalls?: FixedStall[]; protectedCirculation?: Ring[];
  accessibleAccess?: Point; chargerAccess?: Point; chargerZone?: Ring[];
  goals?: ParkingGoals; layoutIds?: string[]; orientations?: number[]; green?: boolean; greenWidth?: number; internalCurbRadius?: number;
  ramp?: {
    path: Point[]; width: number; slopePercent?: number; curve?: boolean; twoWay?: boolean;
    entryTransitionLength?: number; exitTransitionLength?: number; innerRadius?: number;
  };
  floorSlopePercent?: number; clearHeight?: number; floor?: number; transit?: boolean; projectPolicies?: boolean; designVehicles?: VehicleClass[];
  chargingContext?: Omit<Parameters<typeof calculateChargingTargets>[1], "total" | "smallPassenger">;
  chargerEquipment?: { width: number; depth: number; clearOperatingDepth?: number };
};
export type ParkingDiagnostic = { code: string; message: string; severity: "error" | "warning"; featureIds?: string[] };
export type ParkingFeature = {
  id: string; kind: "stall" | "road" | "green" | "charging" | "accessible" | "charger" | "pedestrian" | "turnaround" | "ramp";
  polygon: Ring; holes?: Ring[]; vehicle?: VehicleClass; layoutId?: string; accessible?: boolean; charging?: Charging; retained?: boolean; specialType?: string;
  plantingForm?: "perimeter" | "betweenRows" | "endIsland"; floor?: number;
};
export type ParkingMetrics = {
  total: number; newStalls: number; retained: number; vehicles: Partial<Record<VehicleClass, number>>;
  accessible: number; chargingInstalled: number; chargingReady: number; chargingFast: number; chargingDirectBuild?: number;
  greenArea: number; driveLength: number; minimumAisle: number; connectedStalls: number;
  circulation?: ParkingAccessMetrics;
  topology?: ParkingTopology;
  shortfall: Partial<Record<VehicleClass | "total" | "accessible" | "chargingInstalled" | "chargingReady" | "chargingFast" | "chargingDirectBuild" | "greenArea", number>>;
};
export type ParkingCandidate = {
  id: string; layoutIds: string[]; orientation: number; features: ParkingFeature[]; metrics: ParkingMetrics; diagnostics: ParkingDiagnostic[];
  comparisonRole?: "capacity" | "internal-curbs";
  alignedRows?: boolean;
  curbManeuverEnvelopes?: Ring[];
  interiorProtection?: { drive: Ring[]; maneuvers: Ring[] };
  entrances?: ParkingEntrance[];
  recipe?: ParkingRecipe;
  network?: ParkingMovementGraph;
};
export type ParkingRecipe = { layoutId: string; orientation: number; phase: number; aisleExtra: number; rowOffset: number;
  compact: boolean; alignedRows: boolean; adaptive: boolean; protectJunctionManeuvers: boolean; curbClearance?: boolean };
export type ParkingMovementGraph = {
  nodes: Point[]; edges: { from: number; to: number; width: number; gateId?: string; entrance?: boolean; exit?: boolean }[];
  active: number[]; next: { id: number; reverse?: boolean }[][]; stalls: { id: string; enter: number[]; exit: number[] }[];
};
export type ParkingResult = { candidates: ParkingCandidate[]; diagnostics: ParkingDiagnostic[]; attempted: number; search?: ParkingSearchSummary };
export type ParkingOptions = { maxCandidates?: number; capacityPreview?: boolean; onProgress?: (done: number, total: number) => void;
  validateCandidate?: (candidate: ParkingCandidate) => boolean;
  interiorCoverage?: (candidate: ParkingCandidate) => number; preferCompleteFillets?: boolean;
  interiorComparison?: (candidate: ParkingCandidate) => { unresolved: number; rounded: number } | undefined;
  prioritizeParkingFunctions?: boolean;
  genetic?: boolean; captureNetwork?: boolean; planCurbClearance?: boolean };

type Layout = ResolvedParkingRules["layouts"][number];
type Vehicle = ResolvedParkingRules["vehicles"][VehicleClass];
type Gate = ParkingEntrance & { from: Point; inward: Point; width: number };
type PerimeterBelt = ReturnType<typeof perimeterGreenBelt>;
type Site = {
  boundary: Ring; columns: Ring[]; walls: Ring[]; green: Ring[]; perimeterGreen: PerimeterBelt["surfaces"]; fixed: FixedStall[]; ramps: Ring[]; protectedCirculation: Ring[];
  existingRamp?: { path: Point[]; width: number; twoWay: boolean };
  staticIndex: RingIndex; blocked: Ring[]; entrances: Gate[];
};
type Frame = { input: ParkingInput; site: Site; mapOut: (p: Point) => Point; mapIn: (p: Point) => Point; angle: number; beltSource: PerimeterBelt; curbSetbacks?: Ring[];
  curbManeuverSetbacks?: Ring[]; plannedCurbs?: boolean };
type Profile = { length: number; width: number; depth: number; pitch: number; lane: number; vehicle: Vehicle };
type Line = { axis: 0 | 1; coordinate: number; width: number; direction: -1 | 0 | 1; row: number | undefined };
type Run = Line & { lo: number; hi: number; points: number[] };
type Edge = { from: number; to: number; line?: Run; polygon: Ring; width: number; gate?: Gate; entrance?: boolean; exit?: boolean; existingRamp?: boolean };
type TurnArc = { start: Point; heading: number; delta: number; direction: 1 | -1 };
type Movement = { id: number; envelope?: Ring; reverse?: boolean; arcs?: TurnArc[] };
type Network = { nodes: Point[]; edges: Edge[]; active: Set<number>; turns: Movement[]; next: Movement[][]; previous: Movement[][] };
type PlanningJob = { frame: Frame; layout: Layout; phase: number; extra: number; compact: boolean; alignedRows: boolean;
  adaptive?: boolean; rowOffset?: number; protectJunctionManeuvers?: boolean; curbClearance?: boolean };
type SlotAccess = { position: number; direction: 1 | -1 };
type Slot = { feature: ParkingFeature; parked: Ring; front: Point; longitudinal: Point; sides: 1 | -1; maneuver: Ring[]; aisle: Run;
  access: SlotAccess; departure?: SlotAccess; oppositeAisle?: Run };

const DIAGNOSTIC = (code: string, message: string, severity: ParkingDiagnostic["severity"] = "error", featureIds?: string[]): ParkingDiagnostic => ({
  code, message, severity, ...(featureIds && { featureIds }),
});
const TAU = Math.PI * 2;
const LIMIT = 10_000;

function allFixed(input: ParkingInput) { return [...(input.fixedStalls ?? []), ...(input.specialStalls ?? [])]; }

function vehicleOrder(input: ParkingInput): VehicleClass[] {
  const requested = vehicleClasses.filter(vehicle => (input.goals?.vehicles?.[vehicle] ?? 0) > 0);
  const existing = allFixed(input).flatMap(slot => slot.vehicle ? [slot.vehicle] : []);
  return [...new Set([...(requested.length ? requested : ["small" as const]), ...existing])];
}

function trafficClasses(input: ParkingInput, bays: VehicleClass[]) {
  return [...new Set([...bays, ...(input.designVehicles ?? [])])];
}

function makeGate(entry: ParkingEntrance, boundary: Ring, width: number): Gate | undefined {
  const span = distance(entry.start, entry.end);
  if (!Number.isFinite(span) || span <= EPSILON || span + EPSILON < width) return;
  const raw = normalize(subtract(entry.end, entry.start));
  if (entry.portal && entry.inward) {
    if (!entry.inward.every(Number.isFinite) || Math.hypot(...entry.inward) <= EPSILON) return;
    const inward = normalize(entry.inward);
    if (Math.abs(dot(inward, raw)) > 0.001 || locate(entry.start, boundary) < 0 || locate(entry.end, boundary) < 0) return;
    return { ...entry, from: midpoint(entry.start, entry.end), inward, width: span };
  }
  for (let index = 0; index < boundary.length; index++) {
    const start = boundary[index]!, end = boundary[(index + 1) % boundary.length]!;
    if (pointSegmentDistance(entry.start, start, end) > 0.025 || pointSegmentDistance(entry.end, start, end) > 0.025) continue;
    const axis = normalize(subtract(end, start));
    const center = midpoint(entry.start, entry.end);
    const from = add(start, scale(axis, dot(subtract(center, start), axis)));
    return { ...entry, from, inward: left(axis), width: span * Math.abs(dot(axis, raw)) };
  }
}

function overlapsGate(first: ParkingEntrance, second: ParkingEntrance) {
  const axis = normalize(subtract(first.end, first.start));
  const relative = [subtract(second.start, first.start), subtract(second.end, first.start)];
  if (relative.some(point => Math.abs(cross(axis, point)) > 0.025)) return false;
  const projections = relative.map(point => dot(axis, point));
  return Math.min(distance(first.start, first.end), Math.max(...projections)) - Math.max(0, Math.min(...projections)) > EPSILON;
}

function entranceRangeChoices(input: ParkingInput, rules: ResolvedParkingRules, palette: VehicleClass[], diagnostics: ParkingDiagnostic[]) {
  const ranges = input.entranceRanges ?? [];
  if (!ranges.length) return [];
  if (rules.scene !== "outdoor") {
    diagnostics.push(DIAGNOSTIC("entrance_range_scene", "允许开口边段适用于室外场地。"));
    return [];
  }
  const boundary = input.boundary.length <= 5000 && cleanRing(input.boundary);
  if (!boundary) {
    diagnostics.push(DIAGNOSTIC("invalid_boundary", "请提供无自交的停车场边界。"));
    return [];
  }
  const gateRules = trafficClasses(input, palette).some(klass => !["micro", "small"].includes(klass)) ? rules.heavySiteGate : rules.gates;
  return ranges.map(range => {
    const minimum = range.direction === "both" ? gateRules.twoWay : gateRules.oneWay;
    const surveyed = range.start.every(Number.isFinite) && range.end.every(Number.isFinite)
      && Number.isFinite(range.widthMeters) && range.widthMeters >= minimum - EPSILON;
    for (const [index, start] of surveyed ? boundary.entries() : []) {
      const end = boundary[(index + 1) % boundary.length]!;
      if (pointSegmentDistance(range.start, start, end) > 0.025 || pointSegmentDistance(range.end, start, end) > 0.025) continue;
      const axis = normalize(subtract(end, start)), length = distance(start, end);
      const limits = [range.start, range.end].map(point => Math.max(0, Math.min(length, dot(subtract(point, start), axis))));
      const lower = Math.min(...limits), upper = Math.max(...limits);
      if (upper - lower + EPSILON < range.widthMeters) break;
      const slack = Math.max(0, upper - lower - range.widthMeters);
      const offsets = [slack / 2, slack / 4, slack * 3 / 4, 0, slack, slack / 8, slack * 3 / 8, slack * 5 / 8, slack * 7 / 8];
      // Include placements immediately beside fixed openings, even when spaced
      // samples straddle the narrow feasible interval.
      for (const gate of input.entrances) {
        const relative = [gate.start, gate.end].map(point => subtract(point, start));
        if (relative.some(point => Math.abs(cross(axis, point)) > 0.025)) continue;
        const projections = relative.map(point => dot(axis, point));
        offsets.push(Math.min(...projections) - lower - range.widthMeters, Math.max(...projections) - lower);
      }
      const seen = new Set<number>();
      return offsets.flatMap(offset => {
        if (offset < -EPSILON || offset > slack + EPSILON) return [];
        const inset = lower + Math.max(0, Math.min(slack, offset));
        const key = Math.round(inset / EPSILON);
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ id: range.id, direction: range.direction, start: add(start, scale(axis, inset)),
          end: add(start, scale(axis, inset + range.widthMeters)) } satisfies ParkingEntrance];
      });
    }
    diagnostics.push(DIAGNOSTIC("invalid_entrance_range", `开口边段 ${range.id} 须位于同一条边界边上，且可容纳至少 ${minimum} m 的所选开口。`,
      "error", [range.id]));
    return [];
  });
}

function baselineRangePositions(fixed: ParkingEntrance[], choices: ParkingEntrance[][]) {
  if (!choices.length) return [];
  const order = choices.map((_, index) => index).sort((left, right) => choices[left]!.length - choices[right]!.length);
  const picks: number[] = [], gates = fixed.slice();
  let visited = 0;
  function fit(depth: number): boolean {
    if (depth === order.length) return true;
    const range = order[depth]!;
    for (const [index, gate] of choices[range]!.entries()) {
      if (++visited > 20_000) return false;
      if (gates.some(previous => overlapsGate(previous, gate))) continue;
      picks[range] = index;
      gates.push(gate);
      if (fit(depth + 1)) return true;
      gates.pop();
    }
    return false;
  }
  return fit(0) ? picks : undefined;
}

function prepareInput(input: ParkingInput, rules: ResolvedParkingRules, angle: number, classes: VehicleClass[], diagnostics: ParkingDiagnostic[], preparedBelt?: PerimeterBelt): Frame | undefined {
  classes = trafficClasses(input, classes);
  const origin = input.boundary?.[0];
  if (!origin?.every(Number.isFinite)) {
    diagnostics.push(DIAGNOSTIC("boundary_required", "请指定一个闭合、无自交的停车场边界。"));
    return;
  }
  if (input.boundary.length > 5000) {
    diagnostics.push(DIAGNOSTIC("boundary_complex", "边界顶点超过 5000，请简化图形或分区排布。"));
    return;
  }
  const rotation = radians(angle);
  const map = (p: Point) => rotate(subtract(p, origin), -rotation);
  const mapOut = (p: Point) => add(origin, rotate(p, rotation));
  const boundary = cleanRing(input.boundary.map(map));
  if (!boundary) {
    diagnostics.push(DIAGNOSTIC("invalid_boundary", "场地边界包含自交、折返或无效坐标。"));
    return;
  }
  const check = (rings: Ring[] = [], label: string) => rings.flatMap((polygon, index) => {
    const ring = cleanRing(polygon.map(map));
    if (!ring) {
      diagnostics.push(DIAGNOSTIC("invalid_ring", `${label} ${index + 1} 的轮廓无效。`));
      return [];
    }
    return [ring];
  });
  const obstacles = check(input.obstacles, "禁布区"), columns = check(input.columns, "柱"), green = check(input.preserveGreen, "保留绿化");
  const protectedCirculation = check(input.protectedCirculation, "专用车辆扫掠或消防回车保留区");
  for (const polygon of protectedCirculation) if (!containsRing(boundary, polygon)) {
    diagnostics.push(DIAGNOSTIC("protected_circulation_outside", "专用车辆扫掠或消防回车保留区超出场地边界。"));
  }
  const fixed = allFixed(input).flatMap(item => check([item.polygon], `保留车位 ${item.id}`).map(polygon => ({
    ...item, polygon, ...(item.access && { access: [map(item.access[0]), map(item.access[1])] as [Point, Point] }),
  })));
  const blocked = [...obstacles, ...columns, ...green, ...protectedCirculation];
  const fixedIndex = new RingIndex(blocked);
  for (const item of fixed) {
    if (!containsRing(boundary, item.polygon) || fixedIndex.overlaps(item.polygon)) {
      diagnostics.push(DIAGNOSTIC("fixed_conflict", `保留车位 ${item.id} 与边界或其他保留区域冲突。`, "error", [item.id]));
    }
    if (item.access && (!containsRing(boundary, corridor(...item.access, 0.1)) || fixedIndex.overlaps(corridor(...item.access, 0.1)))) {
      diagnostics.push(DIAGNOSTIC("fixed_access_conflict", `保留车位 ${item.id} 的既有通行线存在冲突。`, "error", [item.id]));
    }
    fixedIndex.add(item.polygon);
    blocked.push(item.polygon);
  }
  const greenIndex = new RingIndex();
  for (const item of green) {
    if (!containsRing(boundary, item)) diagnostics.push(DIAGNOSTIC("green_outside", "保留绿化轮廓超出场地边界。"));
    else if (greenIndex.overlaps(item)) diagnostics.push(DIAGNOSTIC("green_overlap", "保留绿化轮廓相互重叠，请合并后再排布。"));
    greenIndex.add(item);
  }
  const gates = classes.some(klass => !["micro", "small"].includes(klass)) ? rules.heavySiteGate : rules.gates;
  const entrances = (input.entrances ?? []).flatMap(entry => {
    const required = entry.portal ? 0 : entry.direction === "both" ? gates.twoWay : gates.oneWay;
    const gate = makeGate({ ...entry, start: map(entry.start), end: map(entry.end), inward: entry.inward && rotate(entry.inward, -rotation) }, boundary, required);
    if (!gate) diagnostics.push(DIAGNOSTIC("invalid_entrance", entry.portal ? `坡道口 ${entry.id} 的位置或通行方向无效。`
      : `出入口 ${entry.id} 须落在同一条边界边上，净宽至少 ${required} m。`, "error", [entry.id]));
    return gate ? [gate] : [];
  });
  for (const [index, gate] of entrances.entries()) for (const previous of entrances.slice(0, index)) {
    if (gate.id === previous.id || overlapsGate(previous, gate)) diagnostics.push(DIAGNOSTIC("overlapping_entrances",
      `开口 ${previous.id} 与 ${gate.id} 重叠，或使用了相同编号。`, "error", [previous.id, gate.id]));
  }
  if (!entrances.some(e => e.direction !== "exit") || !entrances.some(e => e.direction !== "entry")) {
    diagnostics.push(DIAGNOSTIC("entrance_required", "请确认至少一处可进入和一处可驶出的边界开口，可使用一个双向开口。"));
  }
  const ramps: Ring[] = [];
  let existingRamp: Site["existingRamp"];
  if (input.ramp) {
    const ramp = input.ramp;
    const path = ramp.path.map(map);
    if (path.length < 2 || !Number.isFinite(ramp.width) || ramp.width <= 0 || path.some((point, i) => i > 0 && distance(point, path[i - 1]!) < EPSILON)) {
      diagnostics.push(DIAGNOSTIC("ramp_geometry", "请提供有效的坡道中心线和净宽。"));
    } else {
      const widthKey = ramp.curve ? (ramp.twoWay ? "curvedTwoWay" : "curvedOneWay") : (ramp.twoWay ? "straightTwoWay" : "straightOneWay");
      const slopeKey = ramp.curve ? "maxCurvedSlope" : "maxStraightSlope";
      const minimum = Math.max(...classes.map(klass => rules.ramp[klass][widthKey]));
      const maximum = Math.min(...classes.map(klass => rules.ramp[klass][slopeKey]));
      if (ramp.width < minimum - EPSILON) diagnostics.push(DIAGNOSTIC("ramp_width", `坡道净宽至少 ${minimum} m。`));
      if (ramp.slopePercent == null) diagnostics.push(DIAGNOSTIC("ramp_slope_required", "坡道未提供纵坡，需核对实际坡度。", "warning"));
      else if (Math.abs(ramp.slopePercent) > maximum + EPSILON) diagnostics.push(DIAGNOSTIC("ramp_slope", `坡道纵坡超出 ${maximum}% 的限值。`));
      else {
        const threshold = Math.min(...classes.map(klass => rules.ramp[klass].minThresholdSlope));
        const buffer = Math.max(...classes.map(klass => rules.ramp[klass][ramp.curve ? "curvedBufferLength" : "straightBufferLength"]));
        if (Math.abs(ramp.slopePercent) > threshold && ![ramp.entryTransitionLength, ramp.exitTransitionLength].every(length => length != null && length >= buffer)) {
          diagnostics.push(DIAGNOSTIC("ramp_transition", `纵坡超过 ${threshold}%，请提供两端各至少 ${buffer} m 的缓坡段。`));
        }
      }
      if (ramp.curve && ramp.innerRadius == null) diagnostics.push(DIAGNOSTIC("ramp_radius_required", "曲线坡道未提供内缘回转半径，需核对实际转角及半径。", "warning"));
      if (ramp.curve && ramp.innerRadius != null) {
        let absTurn = 0;
        for (let i = 1; i + 1 < path.length; i++) {
          const a = subtract(path[i]!, path[i - 1]!), b = subtract(path[i + 1]!, path[i]!);
          absTurn += Math.abs(Math.atan2(cross(a, b), dot(a, b))) * 180 / Math.PI;
        }
        const turnClass = absTurn <= 90 ? "upTo90" : absTurn < 180 ? "under180" : "atLeast180";
        const minimumRadius = Math.max(...classes.map(klass => rules.ramp[klass].minCurvedInnerRadius?.[turnClass] ?? 0));
        if (ramp.innerRadius < minimumRadius) diagnostics.push(DIAGNOSTIC("ramp_radius", `曲线坡道内缘半径小于 ${minimumRadius} m。`));
      }
      for (let i = 1; i < path.length; i++) {
        const polygon = corridor(path[i - 1]!, path[i]!, ramp.width);
        if (containsRing(boundary, polygon) && !fixedIndex.overlaps(polygon)) ramps.push(polygon);
      }
      if (ramps.length !== path.length - 1) diagnostics.push(DIAGNOSTIC("ramp_outside", "给定坡道跨越边界或保留区域，请核对给定中心线和净宽。"));
      else {
        existingRamp = { path, width: ramp.width, twoWay: Boolean(ramp.twoWay) };
        const joins = entrances.filter(gate => Math.min(distance(path[0]!, gate.from), distance(path.at(-1)!, gate.from)) < 0.15);
        if (joins.some(gate => gate.direction === "both" && !existingRamp?.twoWay)) {
          diagnostics.push(DIAGNOSTIC("ramp_direction", "该单向坡道对应了双向开口，请确认一致的行车方向。"));
        }
        if (!joins.length) diagnostics.push(DIAGNOSTIC("ramp_join_review", "既有坡道按保留通道避让，未与选定开口相接，请核对实际楼层连接。", "warning"));
      }
    }
  }
  if (rules.scene === "underground" && !input.ramp && !entrances.some(gate => gate.portal)) diagnostics.push(DIAGNOSTIC("ramp_review", "未提供本层坡道资料，本次仅核对本层平面。", "warning"));
  if (rules.scene !== "outdoor" && input.clearHeight == null) diagnostics.push(DIAGNOSTIC("height_review", "未提供净高，需核对本层和坡道的实际净高。", "warning"));
  if (input.clearHeight != null && classes.some(klass => input.clearHeight! + EPSILON < rules.vehicles[klass].clearHeight)) {
    diagnostics.push(DIAGNOSTIC("height", "给定净高低于拟服务车辆对应的最小净高。"));
  }
  if (rules.scene === "outdoor" && input.floorSlopePercent == null) diagnostics.push(DIAGNOSTIC("slope_review", "未提供现状坡度，本次未校核场地竖向和排水。", "warning"));
  if (input.floorSlopePercent != null && (input.floorSlopePercent < rules.slope.min || input.floorSlopePercent > (rules.slope.max ?? Infinity))) {
    diagnostics.push(DIAGNOSTIC("site_slope", `给定场地坡度超出 ${rules.slope.min}%${rules.slope.max == null ? " 以上" : ` 至 ${rules.slope.max}%`} 范围。`,
      rules.slope.refs.some(ref => ref.kind === "minimum" || ref.kind === "maximum") ? "error" : "warning"));
  }
  const planGreen = rules.scene === "outdoor" && (input.green ?? (rules.project === "new" || (input.goals?.greenArea ?? 0) > 0));
  if (planGreen && input.greenWidth != null && (!Number.isFinite(input.greenWidth) || input.greenWidth <= 0 ||
      (rules.greenery.minWidthExclusive ? input.greenWidth <= rules.greenery.minWidth : input.greenWidth < rules.greenery.minWidth))) {
    diagnostics.push(DIAGNOSTIC("green_width", "周界绿带偏移距离须为正数且满足项目净宽要求。"));
    return;
  }
  const greenWidth = input.greenWidth ?? Math.max(rules.greenery.defaultWidth,
    rules.greenery.minWidth + (rules.greenery.minWidthExclusive ? 0.02 : 0));
  if (diagnostics.some(issue => issue.severity === "error")) return;
  // The first frame is unrotated and uses local site metres. Build the offset
  // only once so every candidate uses the same surveyed green area and openings.
  const fixedAccess = fixed.flatMap(stall => stall.access && distance(...stall.access) > EPSILON
    ? [corridor(...stall.access, rules.vehicles[stall.vehicle ?? "small"].width + 0.25)] : fixedDoorAprons(stall.polygon));
  const beltSource = preparedBelt ?? (planGreen
    ? perimeterGreenBelt(boundary, greenWidth, entrances, [...blocked, ...ramps, ...fixedAccess])
    : { surfaces: [], blockers: [] });
  const reorient = (ring: Ring) => angle === 0 ? ring : ring.map(p => rotate(p, -rotation));
  const perimeterGreen = beltSource.surfaces.map(({ polygon, holes }) => ({ polygon: reorient(polygon), ...(holes && { holes: holes.map(reorient) }) }));
  blocked.push(...beltSource.blockers.map(reorient));
  return {
    input: { ...input, green: planGreen, greenWidth,
      accessibleAccess: input.accessibleAccess && map(input.accessibleAccess),
      chargerAccess: input.chargerAccess && map(input.chargerAccess), chargerZone: check(input.chargerZone, "充电区") },
    site: { boundary, columns, walls: obstacles, green, perimeterGreen, fixed, blocked, staticIndex: new RingIndex(blocked), entrances, ramps, protectedCirculation, existingRamp },
    angle, mapIn: map, mapOut, beltSource,
  };
}

function profile(klass: VehicleClass, layout: Layout, rules: ResolvedParkingRules): Profile {
  const vehicle = rules.vehicles[klass];
  const small = klass === "small" ? layout.smallCar : undefined;
  const length = vehicle.length + (layout.angle === 0 ? Math.max(vehicle.clearanceWallEnd, vehicle.clearanceParallelEnd) : vehicle.clearanceWallEnd);
  const width = vehicle.width + vehicle.clearanceWallSide;
  const theta = radians(layout.angle), sin = Math.sin(theta), cos = Math.abs(Math.cos(theta));
  const depth = Math.max(length * sin + width * cos, small?.depthWall ?? 0);
  const pitch = Math.max(layout.angle === 0 ? length : width / sin, small?.pitch ?? 0);
  const lane = Math.max(small?.aisleWidth ?? 0, layout.oneWay ? rules.aisle.oneWay : rules.aisle.twoWay,
    klass === "small" || klass === "micro" ? 0 : vehicle.turnRadiusMax * (layout.angle >= 60 ? 0.8 : 0.65));
  return { length: layout.angle === 0 ? pitch : length, width, pitch, depth, lane, vehicle };
}

type DesignVehicle = { radius: number; halfWidth: number; forward: number; rearward: number };
function designVehicle(vehicle: Vehicle, clearance = 0.04): DesignVehicle {
  const radius = Math.sqrt(Math.max(0, vehicle.turnRadiusMax ** 2 - vehicle.wheelbase ** 2)) - vehicle.frontTrack / 2;
  return { radius: Math.max(1, radius), halfWidth: vehicle.width / 2 + clearance,
    forward: vehicle.wheelbase + vehicle.frontOverhang + clearance, rearward: vehicle.rearOverhang + clearance };
}

function sharedDesign(vehicles: Vehicle[], clearance: number): DesignVehicle {
  const values = vehicles.map(vehicle => designVehicle(vehicle, clearance));
  return {
    radius: Math.max(...values.map(v => v.radius)), halfWidth: Math.max(...values.map(v => v.halfWidth)),
    forward: Math.max(...values.map(v => v.forward)), rearward: Math.max(...values.map(v => v.rearward)),
  };
}

function axisPoint(axis: 0 | 1, along: number, fixed: number): Point {
  return axis === 0 ? [along, fixed] : [fixed, along];
}

function lineRuns(line: Line, site: Site): Run[] {
  const { axis, coordinate, width } = line;
  const other = axis === 0 ? 1 : 0;
  const bottom = coordinate - width / 2, top = coordinate + width / 2;
  const levels: number[] = [];
  for (const ring of [site.boundary, ...site.blocked]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      if (a[other] >= bottom - EPSILON && a[other] <= top + EPSILON) levels.push(a[axis]);
      if (Math.abs(a[other] - b[other]) <= EPSILON) continue;
      for (const edge of [bottom, top]) {
        const t = (edge - a[other]) / (b[other] - a[other]);
        if (t >= 0 && t <= 1) levels.push(a[axis] + t * (b[axis] - a[axis]));
      }
    }
  }
  levels.sort((a, b) => a - b);
  const merged: { lo: number; hi: number }[] = [];
  for (let i = 1; i < levels.length; i++) {
    const lo = levels[i - 1]!, hi = levels[i]!;
    if (hi - lo < EPSILON * 8) continue;
    const strip = corridor(axisPoint(axis, lo + EPSILON * 2, coordinate), axisPoint(axis, hi - EPSILON * 2, coordinate), width);
    if (!containsRing(site.boundary, strip) || site.staticIndex.overlaps(strip)) continue;
    if (merged.length && lo <= merged.at(-1)!.hi + EPSILON * 8) merged.at(-1)!.hi = hi;
    else merged.push({ lo, hi });
  }
  return merged.filter(({ lo, hi }) => hi - lo > 0.1).map(({ lo, hi }) => ({ ...line, lo, hi, points: [lo, hi] }));
}

function pose(point: Point, heading: number, vehicle: DesignVehicle, margin = 0): Ring {
  return rectangle(-vehicle.rearward - margin, -vehicle.halfWidth - margin, vehicle.forward + margin, vehicle.halfWidth + margin)
    .map(p => add(point, rotate(p, heading)));
}

function displacement(radius: number, delta: number, direction: 1 | -1): Point {
  return [direction * radius * Math.sin(Math.abs(delta)), direction * Math.sign(delta) * radius * (1 - Math.cos(delta))];
}

function arcHull(point: Point, heading: number, delta: number, direction: 1 | -1, vehicle: DesignVehicle): Ring {
  const steps = Math.max(2, Math.ceil(Math.abs(delta) / radians(8)));
  const inflation = (vehicle.radius + vehicle.forward + vehicle.halfWidth) * (1 - Math.cos(Math.abs(delta) / steps / 2)) + 0.005;
  const ring: Ring = [];
  for (let step = 0; step <= steps; step++) {
    const turn = delta * step / steps;
    const axle = add(point, rotate(displacement(vehicle.radius, turn, direction), heading));
    ring.push(...pose(axle, heading + turn, vehicle, inflation));
  }
  return convexHull(ring);
}

function parkingArc(start: Point, heading: number, delta: number, direction: 1 | -1, vehicle: DesignVehicle): Ring[] {
  const count = Math.max(1, Math.ceil(Math.abs(delta) / radians(30)));
  return Array.from({ length: count }, (_, i) => {
    const turned = delta * i / count;
    const axle = add(start, rotate(displacement(vehicle.radius, turned, direction), heading));
    return arcHull(axle, heading + turned, delta / count, direction, vehicle);
  });
}

function sweptTurn(before: Point, center: Point, after: Point, vehicle: DesignVehicle, deadEnd: boolean, site: Site): Omit<Movement, "id"> | undefined {
  const inbound = normalize(subtract(center, before)), outbound = normalize(subtract(after, center));
  const angle = Math.atan2(cross(inbound, outbound), dot(inbound, outbound));
  if (Math.abs(angle) < 1e-3) return {};
  const heading = Math.atan2(inbound[1], inbound[0]);
  const clear = (polygon: Ring) => containsRing(site.boundary, polygon) && !site.staticIndex.overlaps(polygon);
  if (Math.abs(angle) > Math.PI - 1e-3) {
    if (!deadEnd) return;
    // Three 60° arcs return the rear axle to the approach line with reverse heading.
    for (const sign of [1, -1]) {
      const delta = sign * Math.PI / 3;
      const p1 = add(center, rotate(displacement(vehicle.radius, delta, 1), heading));
      const p2 = add(p1, rotate(displacement(vehicle.radius, delta, -1), heading + delta));
      const envelope = convexHull([
        ...arcHull(center, heading, delta, 1, vehicle), ...arcHull(p1, heading + delta, delta, -1, vehicle),
        ...arcHull(p2, heading + delta * 2, delta, 1, vehicle),
      ]);
      if (clear(envelope)) return { envelope, reverse: true, arcs: [
        { start: center, heading, delta, direction: 1 }, { start: p1, heading: heading + delta, delta, direction: -1 },
        { start: p2, heading: heading + delta * 2, delta, direction: 1 },
      ] };
    }
    return;
  }
  const tangent = vehicle.radius * Math.tan(Math.abs(angle) / 2);
  if (tangent > Math.min(distance(before, center), distance(center, after)) + EPSILON) return;
  const start = add(center, scale(inbound, -tangent));
  const envelope = arcHull(start, heading, angle, 1, vehicle);
  return clear(envelope) ? { envelope, arcs: [{ start, heading, delta: angle, direction: 1 }] } : undefined;
}

function reachable(seeds: number[], graph: Movement[][]) {
  const visited = new Set(seeds), queue = seeds.slice();
  for (let i = 0; i < queue.length; i++) {
    for (const step of graph[queue[i]!]!) {
      if (visited.has(step.id)) continue;
      visited.add(step.id);
      queue.push(step.id);
    }
  }
  return visited;
}

function network(frame: Frame, layout: Layout, depth: number, aisle: number, collector: number, vehicle: DesignVehicle, phase: number, mixed: Layout | undefined, compact: boolean, adaptive: boolean, rowOffset: number): Network | undefined {
  const { site } = frame, box = boundsOf(site.boundary);
  const rampBlocked = [...site.blocked, ...site.ramps];
  const roadSite = site.ramps.length ? { ...site, blocked: rampBlocked, staticIndex: new RingIndex(rampBlocked) } : site;
  const setback = site.perimeterGreen.length ? frame.input.greenWidth! : 0;
  const first = box.minY + setback + aisle / 2 + (layout.loading === "through" ? 0 : depth);
  const step = aisle + (layout.loading === "single" || layout.loading === "through" ? depth : 2 * depth);
  const lines: Line[] = [];
  const addLine = (axis: 0 | 1, coordinate: number, width: number, direction: Line["direction"] = 0, row?: number) => {
    if (!lines.some(line => line.axis === axis && Math.abs(line.coordinate - coordinate) < 1e-4)) lines.push({ axis, coordinate, width, direction, row });
  };
  const anchors = site.entrances.map(gate => {
    const normalizeWalk = Math.max(collector / 2, 1.5) + vehicle.radius + 0.15 + setback;
    const ramp = site.existingRamp;
    const rampPath = ramp && (distance(ramp.path[0]!, gate.from) < 0.15 ? ramp.path
      : distance(ramp.path.at(-1)!, gate.from) < 0.15 ? ramp.path.slice().reverse() : undefined);
    const origin = rampPath?.at(-1) ?? gate.from;
    const direction = rampPath ? normalize(subtract(origin, rampPath.at(-2)!)) : gate.inward;
    const join = add(origin, scale(direction, normalizeWalk));
    const widths = Math.min(collector, gate.width, rampPath ? ramp!.width : Infinity);
    const path = rampPath ? [...rampPath, join] : [gate.from, join];
    const segments = path.slice(1).map((end, i) => ({ from: path[i]!, to: end, width: i === path.length - 2 ? widths : ramp!.width,
      existingRamp: i < path.length - 2 }));
    const polygons = segments.map(segment => ({ ...segment, polygon: corridor(segment.from, segment.to, segment.width) }));
    return { gate, join, polygons };
  });
  if (anchors.some(a => a.polygons.some(segment => !containsRing(site.boundary, segment.polygon)
    || (segment.existingRamp ? site.staticIndex : roadSite.staticIndex).overlaps(segment.polygon)))) return;
  const slack = Math.max(0, (box.maxY - setback - first - aisle / 2) % step);
  const adjust = phase === 1 ? slack / 2 : rowOffset * step;
  for (let y = first + adjust, row = 0; y < box.maxY - aisle / 2 + EPSILON && row < 250; y += step, row++) {
    const style = mixed && mixedZone(frame, y) ? mixed : layout;
    addLine(0, y, aisle, style.oneWay ? (row % 2 ? -1 : 1) : 0, row);
  }
  if (!lines.length && !frame.input.transit) return;
  const inside = Math.max(collector / 2 + 0.1, vehicle.halfWidth + vehicle.radius / 2) + setback;
  const singleSpine = compact && adaptive;
  if (!compact) {
    addLine(1, box.minX + inside, collector);
    if (box.maxX - box.minX > 2 * inside + collector) addLine(1, box.maxX - inside, collector);
    if (box.maxX - box.minX > 70) addLine(1, (box.maxX + box.minX) / 2, collector);
  }
  for (const { join, gate } of anchors) {
    if (singleSpine) {
      addLine(1, join[0], collector);
      continue;
    }
    if (Math.abs(gate.inward[0]) < 0.95) addLine(1, join[0], collector);
    if (Math.abs(gate.inward[1]) < 0.95) addLine(0, join[1], collector);
    if (Math.abs(gate.inward[0]) >= 0.95 && !lines.some(l => l.axis === 1 && Math.abs(l.coordinate - join[0]) < EPSILON)) addLine(1, join[0], collector);
    if (Math.abs(gate.inward[1]) >= 0.95 && !lines.some(l => l.axis === 0 && Math.abs(l.coordinate - join[1]) < EPSILON)) addLine(0, join[1], collector);
  }
  if (compact && !singleSpine) {
    const spines = lines.filter(line => line.axis === 1);
    if (!spines.length) addLine(1, (box.minX + box.maxX) / 2, collector);
    if (spines.length === 1) {
      const x = spines[0]!.coordinate;
      const otherSide = x < (box.minX + box.maxX) / 2 ? box.maxX - inside : box.minX + inside;
      if (Math.abs(x - otherSide) > 2 * collector) addLine(1, otherSide, collector);
    }
  }
  const runs = lines.flatMap(line => lineRuns(line, roadSite));
  const horizontal = runs.filter(run => run.axis === 0), vertical = runs.filter(run => run.axis === 1);
  if (!horizontal.some(run => run.row != null) && !frame.input.transit) return;
  const nodes: Point[] = [], edges: Edge[] = [];
  const nodeIds = new Map<string, number>();
  const nodeId = (point: Point) => {
    const key = `${Math.round(point[0] / EPSILON)},${Math.round(point[1] / EPSILON)}`;
    const known = nodeIds.get(key);
    if (known != null) return known;
    nodeIds.set(key, nodes.length);
    nodes.push(point);
    return nodes.length - 1;
  };
  const turnaround = new Set<number>();
  for (const h of horizontal) {
    for (const v of vertical) {
      if (v.coordinate < h.lo - EPSILON || v.coordinate > h.hi + EPSILON || h.coordinate < v.lo - EPSILON || h.coordinate > v.hi + EPSILON) continue;
      h.points.push(v.coordinate);
      v.points.push(h.coordinate);
    }
  }
  for (const { join } of anchors) {
    for (const line of runs) {
      const coordinate = join[line.axis === 0 ? 1 : 0], along = join[line.axis];
      if (Math.abs(coordinate - line.coordinate) < EPSILON && along >= line.lo - EPSILON && along <= line.hi + EPSILON) line.points.push(along);
    }
  }
  for (const run of runs) {
    const inset = (vehicle.radius + Math.max(vehicle.forward, vehicle.rearward)) * 0.9;
    if (run.direction === 0 && run.hi - run.lo > 2 * inset + EPSILON) {
      for (const position of [run.lo + inset, run.hi - inset]) {
        if (run.points.some(value => Math.abs(value - position) < vehicle.radius + EPSILON)) continue;
        run.points.push(position);
        turnaround.add(nodeId(axisPoint(run.axis, position, run.coordinate)));
      }
    }
    run.points.sort((a, b) => a - b);
    for (let i = 1; i < run.points.length; i++) {
      const lo = run.points[i - 1]!, hi = run.points[i]!;
      if (hi - lo <= EPSILON * 2) continue;
      const a = axisPoint(run.axis, lo, run.coordinate), b = axisPoint(run.axis, hi, run.coordinate);
      const from = nodeId(a), to = nodeId(b), polygon = corridor(a, b, run.width);
      if (run.direction >= 0) edges.push({ from, to, line: run, polygon, width: run.width });
      if (run.direction <= 0) edges.push({ from: to, to: from, line: run, polygon, width: run.width });
    }
  }
  for (const { gate, polygons } of anchors) {
    for (const [i, segment] of polygons.entries()) {
      const from = nodeId(segment.from), to = nodeId(segment.to);
      const options = { polygon: segment.polygon, width: segment.width, gate, existingRamp: segment.existingRamp };
      if (gate.direction !== "exit") edges.push({ from, to, ...options, entrance: i === 0 });
      if (gate.direction !== "entry") edges.push({ from: to, to: from, ...options, exit: i === 0 });
    }
  }
  const fromNode = Array.from({ length: nodes.length }, () => [] as number[]);
  edges.forEach((edge, i) => fromNode[edge.from]!.push(i));
  const next = edges.map(() => [] as Movement[]), previous = edges.map(() => [] as Movement[]);
  edges.forEach((edge, index) => {
    for (const otherId of fromNode[edge.to]!) {
      const other = edges[otherId]!;
      if (edge.exit || other.entrance) continue;
      const rampAlignment = edge.gate && edge.gate === other.gate && (edge.existingRamp || other.existingRamp) && edge.from !== other.to;
      const turn = rampAlignment ? {} : sweptTurn(nodes[edge.from]!, nodes[edge.to]!, nodes[other.to]!, vehicle, turnaround.has(edge.to), roadSite);
      if (!turn) continue;
      next[index]!.push({ id: otherId, ...turn });
      previous[otherId]!.push({ id: index, ...turn });
    }
  });
  const entering = reachable(edges.flatMap((edge, i) => edge.entrance ? [i] : []), next);
  const leaving = reachable(edges.flatMap((edge, i) => edge.exit ? [i] : []), previous);
  const active = new Set([...entering].filter(id => leaving.has(id)));
  if (!active.size || edges.some((edge, i) => edge.gate && !active.has(i))) return;
  const turns = [...active].flatMap(i => next[i]!.filter(t => t.envelope && active.has(t.id)));
  return { edges, nodes, active, turns, next, previous };
}

function orientedStall(along: number, curb: number, side: 1 | -1, direction: 1 | -1, profile: Profile, angle: number) {
  const theta = radians(angle), sin = Math.sin(theta), cos = Math.abs(Math.cos(theta));
  const axis: Point = [direction * cos, side * sin];
  const front: Point = [along, curb + side * (angle === 0 ? profile.width / 2 : cos * profile.width / 2)];
  const offset = scale(left(axis), profile.width / 2);
  const back = add(front, scale(axis, profile.length));
  const polygon = [subtract(front, offset), subtract(back, offset), add(back, offset), add(front, offset)];
  return { polygon, front, axis, center: midpoint(front, back) };
}

function poseAlongAisle(stall: ReturnType<typeof orientedStall>, aisle: Run, profile: Profile, entry: Layout["entry"], direction: 1 | -1, parallel: boolean) {
  const vehicle = designVehicle(profile.vehicle), heading = direction > 0 ? 0 : Math.PI;
  const parkedHeading = parallel ? heading : Math.atan2(stall.axis[1], stall.axis[0]) + (entry === "reverse" ? Math.PI : 0);
  const parkedAxis: Point = [Math.cos(parkedHeading), Math.sin(parkedHeading)];
  const parked = subtract(stall.center, scale(parkedAxis, (vehicle.forward - vehicle.rearward) / 2));
  const corners = pose(parked, parkedHeading, vehicle);
  const paths: { startX: number; swept: Ring[] }[] = [];
  const bound = Math.max(0, aisle.width / 2 - vehicle.halfWidth - 0.06);
  const offsets = [0, -bound, bound, -bound / 2, bound / 2];
  if (parallel) {
    for (const offset of offsets) {
      const d = (parked[1] - aisle.coordinate - offset) * direction;
      if (Math.abs(d) > vehicle.radius * 2 || Math.abs(d) < EPSILON) continue;
      const delta = -Math.sign(d) * Math.acos(1 - Math.abs(d) / (2 * vehicle.radius));
      const first = displacement(vehicle.radius, delta, -1), second = rotate(displacement(vehicle.radius, -delta, -1), delta);
      const start = subtract(parked, rotate(add(first, second), heading));
      const change = add(start, rotate(first, heading));
      paths.push({ startX: start[0], swept: [...parkingArc(start, heading, delta, -1, vehicle), ...parkingArc(change, heading + delta, -delta, -1, vehicle)] });
    }
  } else {
    let delta = (parkedHeading - heading + TAU) % TAU;
    if (delta > Math.PI) delta -= TAU;
    if (Math.abs(delta) <= EPSILON || Math.abs(delta) > Math.PI * 0.55) return { corners, paths };
    const movement = entry === "reverse" ? -1 : 1;
    const arc = rotate(displacement(vehicle.radius, delta, movement), heading);
    for (const offset of offsets) {
      const straight = (parked[1] - arc[1] - aisle.coordinate - offset) / stall.axis[1];
      if (straight < -EPSILON || straight > profile.length) continue;
      const arcEnd = subtract(parked, scale(stall.axis, straight));
      const start = subtract(arcEnd, arc);
      // Keep the arc and subsequent straight reverse as separate occupied regions.
      // Their joint convex hull sweeps a diagonal across already parked neighbors.
      paths.push({ startX: start[0], swept: [...parkingArc(start, heading, delta, movement, vehicle),
        convexHull([...pose(arcEnd, parkedHeading, vehicle), ...corners])] });
    }
  }
  return { corners, paths };
}

// The kinematics do not change when a bay translates along the same aisle.
// Prefer a maneuver that still works with both adjacent vehicles parked.
function aisleManeuvers(curb: number, side: 1 | -1, sign: 1 | -1, slotProfile: Profile, layout: Layout, run: Run, directions: (1 | -1)[]) {
  const shape = orientedStall(0, curb, side, sign, slotProfile, layout.angle);
  const templates = directions.map(direction => {
    const { corners, paths } = poseAlongAisle(shape, run, slotProfile, layout.entry === "through" ? "forward" : layout.entry, direction, layout.angle === 0);
    const neighbors = [-slotProfile.pitch, slotProfile.pitch].map(offset => corners.map(([x, y]): Point => [x + offset, y]));
    const ranked = paths.map(path => ({ ...path, conflicts: neighbors.filter(other => path.swept.some(piece => overlaps(piece, other))).length }));
    return { direction, corners, paths: ranked.sort((a, b) => a.conflicts - b.conflicts) };
  });
  const rearward = designVehicle(slotProfile.vehicle).rearward;
  return (x: number) => templates.map(({ direction, corners, paths }) => ({
    direction,
    corners: corners.map(([px, py]): Point => [px + x, py]),
    paths: paths.filter(path => path.startX + x >= run.lo + rearward && path.startX + x <= run.hi - rearward)
      .map(path => ({ position: path.startX + x, swept: path.swept.map(piece => piece.map(([px, py]): Point => [px + x, py])) })),
  }));
}

function activeRuns(net: Network, collectors = false) {
  const ranges = new Map<Run, { lo: number; hi: number; directions: Set<1 | -1> }[]>();
  for (const id of net.active) {
    const edge = net.edges[id]!;
    if (!edge.line || (collectors ? edge.line.axis !== 1 : edge.line.row == null)) continue;
    const start = net.nodes[edge.from]![edge.line.axis], end = net.nodes[edge.to]![edge.line.axis];
    const lo = Math.min(start, end), hi = Math.max(start, end), direction = end > start ? 1 : -1;
    let list = ranges.get(edge.line);
    if (!list) ranges.set(edge.line, list = []);
    const existing = list.find(range => Math.abs(range.lo - lo) < EPSILON && Math.abs(range.hi - hi) < EPSILON);
    if (existing) existing.directions.add(direction);
    else list.push({ lo, hi, directions: new Set([direction]) });
  }
  return [...ranges].flatMap(([line, ranges]) => {
    const merged: typeof ranges = [];
    for (const range of ranges.sort((a, b) => a.lo - b.lo)) {
      const previous = merged.at(-1);
      if (previous && range.lo <= previous.hi + EPSILON && range.directions.size === previous.directions.size
        && [...range.directions].every(direction => previous.directions.has(direction))) previous.hi = range.hi;
      else merged.push(range);
    }
    return merged.map(({ lo, hi, directions }) => ({ run: { ...line, lo, hi }, directions: [...directions].sort((a, b) => b - a) }));
  }).sort((a, b) => a.run.coordinate - b.run.coordinate || a.run.lo - b.run.lo);
}

// Keep the vehicle routes that actually serve the chosen bays. Other feasible
// connections were tested during placement, but aren't needed in the final plan.
function occupiedNetwork(net: Network, slots: Slot[], fixed: FixedStall[], preferShortRoutes: boolean): Network {
  const { edges, nodes, active, next, previous } = net;
  const aisleEdges = new Map<string, number[]>();
  const required = new Set<number>();
  const entrances: number[] = [], exits: number[] = [];
  for (const id of active) {
    const edge = edges[id]!;
    if (edge.gate) required.add(id);
    if (edge.entrance) entrances.push(id);
    if (edge.exit) exits.push(id);
    if (!edge.line) continue;
    const key = lineKey(edge.line);
    if (!aisleEdges.has(key)) aisleEdges.set(key, []);
    aisleEdges.get(key)!.push(id);
  }
  for (const slot of slots) {
    const box = boundsOf(slot.maneuver.flat());
    for (const aisle of [slot.aisle, slot.oppositeAisle]) {
      if (!aisle) continue;
      let served = false;
      const lo = aisle.axis === 0 ? box.minX : box.minY, hi = aisle.axis === 0 ? box.maxX : box.maxY;
      for (const id of aisleEdges.get(lineKey(aisle)) ?? []) {
        const edge = edges[id]!;
        const a = nodes[edge.from]![aisle.axis], b = nodes[edge.to]![aisle.axis];
        if (Math.min(Math.max(a, b), hi, aisle.hi) <= Math.max(Math.min(a, b), lo, aisle.lo) + EPSILON) continue;
        required.add(id);
        served = true;
      }
      if (!served) return net;
    }
  }
  for (const stall of fixed) {
    const doors = stall.access ? [] : fixedDoorAprons(stall.polygon);
    const access = [...active].filter(id => {
      const edge = edges[id]!;
      return stall.access ? stall.access.some(point => locate(point, edge.polygon) >= 0)
        : doors.some(apron => overlaps(apron, edge.polygon));
    });
    if (!access.length) return net; // Access may cross a validated turn envelope.
    access.forEach(id => required.add(id));
  }

  const lengths = preferShortRoutes ? edges.map(edge => distance(nodes[edge.from]!, nodes[edge.to]!)) : undefined;
  const buildWitness = (seeds: number[], adjacent: Movement[][]) => {
    const parent = new Array<RouteParent<Movement> | undefined>(edges.length);
    if (lengths) {
      routeDistances(seeds, adjacent, active, lengths, parent);
      return parent;
    }
    // The compact witness follows fewer segments. For equal choices, prefer a straight continuation.
    const visited = new Set(seeds);
    const queue = seeds.slice();
    const priority = (move: Movement) => move.reverse ? 2 : move.envelope ? 1 : 0;
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i]!;
      for (const step of adjacent[current]!.slice().sort((a, b) => priority(a) - priority(b))) {
        if (!active.has(step.id) || visited.has(step.id)) continue;
        visited.add(step.id);
        parent[step.id] = { id: current, move: step };
        queue.push(step.id);
      }
    }
    return parent;
  };
  const connected = new Set<number>();
  const turns: Movement[] = [];
  const serviceNext = edges.map(() => [] as Movement[]), servicePrevious = edges.map(() => [] as Movement[]);
  for (const [forward, seeds, adjacent] of [[true, entrances, next], [false, exits, previous]] as const) {
    const witness = buildWitness(seeds, adjacent), roots = new Set(seeds);
    const checked = new Set<number>();
    for (const target of required) {
      if (!roots.has(target) && !witness[target]) return net;
      for (let edge = target; !checked.has(edge);) {
        connected.add(edge);
        checked.add(edge);
        const step = witness[edge];
        if (!step) break;
        if (step.move.envelope) turns.push(step.move);
        const [from, to] = forward ? [step.id, edge] : [edge, step.id];
        serviceNext[from]!.push({ id: to, reverse: step.move.reverse });
        servicePrevious[to]!.push({ id: from, reverse: step.move.reverse });
        edge = step.id;
      }
    }
  }
  return { ...net, active: connected, turns, next: serviceNext, previous: servicePrevious };
}

function measureParkingAccess(net: Network, slots: Slot[]): ParkingAccessMetrics | undefined {
  if (!slots.length) return;
  const { edges, nodes, active, next, previous } = net;
  const lengths = edges.map(edge => distance(nodes[edge.from]!, nodes[edge.to]!));
  const entrances: number[] = [], exits: number[] = [];
  const byAisle = new Map<string, { id: number; lo: number; hi: number }[]>();
  for (const id of active) {
    const edge = edges[id]!;
    if (edge.entrance) entrances.push(id);
    if (edge.exit) exits.push(id);
    if (!edge.line) continue;
    const key = lineKey(edge.line);
    let segments = byAisle.get(key);
    if (!segments) byAisle.set(key, segments = []);
    const from = nodes[edge.from]![edge.line.axis], to = nodes[edge.to]![edge.line.axis];
    segments.push({ id, lo: Math.min(from, to), hi: Math.max(from, to) });
  }
  const inbound = routeDistances(entrances, next, active, lengths);
  const outbound = routeDistances(exits, previous, active, lengths);
  let measuredStalls = 0, totalMeters = 0, maxAccessMeters = 0;
  for (const { aisle, front, oppositeAisle } of slots) {
    if (oppositeAisle) continue; // Through bays use a separate departure aisle.
    const station = front[aisle.axis];
    let best = Infinity;
    for (const { id, lo, hi } of byAisle.get(lineKey(aisle)) ?? []) {
      if (station < Math.max(aisle.lo, lo) - EPSILON || station > Math.min(aisle.hi, hi) + EPSILON) continue;
      // Use the same directed segment on both sides of the visit. It is counted once.
      best = Math.min(best, inbound[id]! + outbound[id]! - lengths[id]!);
    }
    if (!Number.isFinite(best)) continue;
    measuredStalls++;
    totalMeters += best;
    maxAccessMeters = Math.max(maxAccessMeters, best);
  }
  if (measuredStalls) return { measuredStalls, averageAccessMeters: totalMeters / measuredStalls, maxAccessMeters };
}

function captureMovementGraph(net: Network, frame: Frame, slots: Slot[]): ParkingMovementGraph {
  const { nodes, edges, next } = net;
  const active = [...net.active].sort((left, right) => left - right);
  const aisleEdges = new Map<string, number[]>();
  for (const id of active) {
    const line = edges[id]!.line;
    if (!line) continue;
    const key = lineKey(line);
    if (!aisleEdges.has(key)) aisleEdges.set(key, []);
    aisleEdges.get(key)!.push(id);
  }
  function states(aisle: Run, { position, direction }: SlotAccess) {
    return (aisleEdges.get(lineKey(aisle)) ?? []).filter(id => {
      const edge = edges[id]!;
      const from = nodes[edge.from]![aisle.axis], to = nodes[edge.to]![aisle.axis];
      return Math.sign(to - from) === direction
        && position >= Math.max(aisle.lo, Math.min(from, to)) - EPSILON
        && position <= Math.min(aisle.hi, Math.max(from, to)) + EPSILON;
    });
  }
  const stalls = slots.map(slot => {
    const enter = states(slot.aisle, slot.access);
    const exit = slot.oppositeAisle && slot.departure ? states(slot.oppositeAisle, slot.departure) : enter;
    return { id: slot.feature.id, enter, exit };
  });
  for (const stall of frame.site.fixed) {
    const aprons = stall.access ? [] : fixedDoorAprons(stall.polygon);
    const states = active.filter(id => {
      const polygon = edges[id]!.polygon;
      return stall.access ? stall.access.some(point => locate(point, polygon) >= 0) : aprons.some(apron => overlaps(apron, polygon));
    });
    stalls.push({ id: stall.id, enter: states, exit: states });
  }
  return { nodes: nodes.map(frame.mapOut), active, stalls,
    edges: edges.map(({ from, to, width, gate, entrance, exit }) => ({ from, to, width, gateId: gate?.id, entrance, exit })),
    next: next.map((movements, id) => net.active.has(id) ? movements.filter(move => net.active.has(move.id))
      .map(({ id, reverse }) => ({ id, reverse })) : []) };
}

function roadFeatures(net: Network) {
  const features: ParkingFeature[] = [];
  const seen = new Set<string>();
  for (const id of net.active) {
    const edge = net.edges[id]!;
    const key = [edge.from, edge.to].sort((a, b) => a - b).join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    if (!edge.existingRamp) features.push({ id: `road-${id}`, kind: "road", polygon: edge.polygon });
  }
  for (const turn of net.turns) {
    const polygon = turn.envelope!;
    const key = polygon.map(p => p.map(value => Math.round(value * 1000)).join(",")).join("/");
    if (seen.has(key)) continue;
    seen.add(key);
    features.push({ id: `turn-${features.length}`, kind: turn.reverse ? "turnaround" : "road", polygon });
  }
  return features;
}

function fixedDoorAprons(polygon: Ring) {
  return polygon.flatMap((a, index) => {
    const b = polygon[(index + 1) % polygon.length]!;
    if (distance(a, b) < 1.7) return [];
    const out = scale(left(normalize(subtract(b, a))), -1);
    return [[a, b, add(b, scale(out, 0.8)), add(a, scale(out, 0.8))] satisfies Ring];
  });
}

function fixedFeatures(frame: Frame, net: Network, features: ParkingFeature[], diagnostics: ParkingDiagnostic[]) {
  const roads = new RingIndex(features.map(feature => feature.polygon));
  const active = [...net.active].map(id => net.edges[id]!);
  return frame.site.fixed.map(stall => {
    let connected = false;
    if (stall.access) {
      const [a, b] = stall.access;
      connected = active.some(edge => locate(b, edge.polygon) >= 0 || locate(a, edge.polygon) >= 0);
    } else connected = fixedDoorAprons(stall.polygon).some(apron => roads.overlaps(apron));
    if (!connected) diagnostics.push(DIAGNOSTIC("fixed_disconnected", `保留车位 ${stall.id} 无法连接到已校验的进出通道。`, "error", [stall.id]));
    return { id: stall.id, kind: "stall", polygon: stall.polygon, vehicle: stall.vehicle, retained: true,
      accessible: stall.accessible, charging: stall.charging, specialType: stall.specialType } satisfies ParkingFeature;
  });
}

// A shallow wedge beside each outdoor throat leaves space to fit a tangent return at the internal junction.
// The central drive remains available. The actual radius is checked against final roads and swept paths.
function entranceShoulders(gates: Gate[]) {
  return gates.flatMap(gate => [-1, 1].map(sign => {
    const outward = scale(left(gate.inward), sign);
    const base = add(gate.from, scale(outward, gate.width / 2));
    const at = (depth: number, offset: number) => add(base, add(scale(gate.inward, depth), scale(outward, offset)));
    return [at(1, 0), at(8.5, 0), at(8.5, 2)];
  }));
}

// Reserve the pavement added by a tangent quarter circle at each orthogonal
// intersection. Exposed reversing ends also need room outside their swept hull.
function internalCurbSetbacks(net: Network, radius: number, protectJunctionManeuvers: boolean) {
  const arms = new Map<number, { horizontal: Map<number, number>; vertical: Map<number, number> }>();
  for (const id of net.active) {
    const edge = net.edges[id]!;
    if (!edge.line || edge.existingRamp) continue;
    const axis = edge.line.axis;
    for (const [from, to] of [[edge.from, edge.to], [edge.to, edge.from]] as const) {
      const ends = arms.get(from) ?? { horizontal: new Map<number, number>(), vertical: new Map<number, number>() };
      const widths = axis === 0 ? ends.horizontal : ends.vertical;
      const sign = Math.sign(net.nodes[to]![axis] - net.nodes[from]![axis]);
      widths.set(sign, Math.max(widths.get(sign) ?? 0, edge.width));
      arms.set(from, ends);
    }
  }
  const pockets: Ring[] = [];
  for (const [id, { horizontal, vertical }] of arms) {
    const [x, y] = net.nodes[id]!;
    for (const [sx, wh] of horizontal) for (const [sy, wv] of vertical) {
      const corner: Point = [x + sx * wv / 2, y + sy * wh / 2];
      const ring = [corner];
      for (let i = 0; i <= 6; i++) {
        const angle = i * Math.PI / 12;
        ring.push([corner[0] + sx * radius * (1 - Math.sin(angle)), corner[1] + sy * radius * (1 - Math.cos(angle))]);
      }
      pockets.push(ring);
    }
  }
  const maneuvers: Ring[] = protectJunctionManeuvers ? pockets.slice() : [];
  const seen = new Set<Ring>();
  for (const turn of net.turns) {
    const first = turn.arcs?.[0], hull = turn.envelope;
    if (!turn.reverse || !first || !hull || seen.has(hull)) continue;
    seen.add(hull);
    const axis: Point = [Math.cos(first.heading), Math.sin(first.heading)], normal = left(axis);
    // Reserve the shoulder outside the reversing sweep. A bay may use the
    // common paved approach, but not cross the future head curb at its sides.
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i]!, b = hull[(i + 1) % hull.length]!;
      const outward = scale(left(normalize(subtract(b, a))), -1);
      if (dot(axis, outward) < -.15) continue;
      const offset = scale(outward, radius);
      maneuvers.push([a, b, add(b, offset), add(a, offset)]);
    }
    const side = radius / 10;
    const offsets = rectangle(0, -side, radius, side).map(([x, y]) => add(scale(axis, x), scale(normal, y)));
    pockets.push(convexHull(hull.flatMap(p => offsets.map(offset => add(p, offset)))));
  }
  return { placement: pockets, maneuvers };
}

function driveClearance(net: Network, vehicle: DesignVehicle) {
  const lanes = new Set([...net.active].map(id => net.edges[id]!.polygon));
  const arcs = new Set(net.turns.flatMap(turn => turn.arcs ?? []));
  return [...lanes, ...[...arcs].flatMap(({ start, heading, delta, direction }) => parkingArc(start, heading, delta, direction, vehicle))];
}

function retainedManeuvers(site: Site, rules: ResolvedParkingRules) {
  return site.fixed.flatMap(stall => stall.access && distance(...stall.access) > EPSILON
    ? [corridor(...stall.access, rules.vehicles[stall.vehicle ?? "small"].width + 0.25)] : fixedDoorAprons(stall.polygon));
}

function greeneryFeatures(site: Site): ParkingFeature[] {
  return [
    ...site.green.map((polygon, i) => ({ id: `green-existing-${i + 1}`, kind: "green" as const, polygon, retained: true })),
    ...site.perimeterGreen.map((surface, i) => ({ id: `green-perimeter-${i + 1}`, kind: "green" as const, ...surface, plantingForm: "perimeter" as const })),
  ];
}

function drawingFeatures(frame: Frame, features: ParkingFeature[]) {
  return features.map(feature => ({ ...feature, polygon: feature.polygon.map(frame.mapOut),
    ...(feature.holes && { holes: feature.holes.map(ring => ring.map(frame.mapOut)) }) }));
}

/** Fit the union of actual vehicle and lane envelopes before selecting any new bay. */
function planInteriorClearance(frame: Frame, rules: ResolvedParkingRules, roads: ParkingFeature[], drive: Ring[], retained: Ring[]) {
  const { site } = frame;
  const placement: Ring[] = [], maneuvers: Ring[] = [];
  const existing = [
    ...site.fixed.map(({ id, polygon }) => ({ id, polygon, kind: "stall" as const, retained: true })),
    ...site.ramps.map((polygon, i) => ({ id: `ramp-${i + 1}`, polygon, kind: "ramp" as const, retained: true })),
  ];
  const plot = drawingFeatures(frame, [...roads, ...greeneryFeatures(site), ...existing]);
  const toDrawing = (ring: Ring) => ring.map(frame.mapOut);
  parkingDrawingFeatures(plot, {
    input: frame.input, diagnostics: [],
    interiorProtection: { drive: drive.map(toDrawing), maneuvers: retained.map(toDrawing) }, internalCurbRadius: frame.input.internalCurbRadius,
    internalTrialRadii: rules.aisle.internalCurbFillets.trialRadii,
    onInteriorEdit(patches, curb) {
      // The changed surface belongs to the road. Vehicle bodies also need to
      // clear the final face, including between the sampled points on a curve.
      placement.push(...patches.map(patch => patch.map(frame.mapIn)));
      const localCurb = curb.map(frame.mapIn);
      for (const [i, from] of localCurb.slice(0, -1).entries()) {
        const to = localCurb[i + 1]!;
        if (distance(from, to) <= EPSILON) continue;
        const edge = corridor(from, to, 0.02);
        maneuvers.push(edge);
      }
    },
  });
  return { placement, maneuvers };
}

function placeSlots(frame: Frame, rules: ResolvedParkingRules, layout: Layout, palette: VehicleClass[], active: ReturnType<typeof activeRuns>, roads: ParkingFeature[], phase: number, alignedRows: boolean, existing: Slot[] = []) {
  const immutable = [...frame.site.blocked, ...frame.site.ramps, ...(rules.scene === "outdoor" ? entranceShoulders(frame.site.entrances) : [])];
  const clearObstacles = new RingIndex([...immutable, ...(frame.curbManeuverSetbacks ?? [])]);
  const walls = new RingIndex(frame.site.walls);
  const columns = new RingIndex(frame.site.columns);
  const noStalls = new RingIndex([...immutable, ...(frame.curbSetbacks ?? []), ...roads.map(feature => feature.polygon), ...existing.map(slot => slot.feature.polygon)]);
  const vehicles = new RingIndex(existing.map(slot => slot.parked)), swept = new RingIndex(existing.flatMap(slot => slot.maneuver));
  const filled: Slot[] = [...existing];
  const requested = frame.input.goals?.vehicles ?? {};
  const fixed = frame.site.fixed;
  for (const item of fixed) if (item.access && distance(...item.access) > EPSILON) {
    noStalls.add(corridor(...item.access, rules.vehicles[item.vehicle ?? "small"].width + 0.25));
  }
  const strictTotal = frame.input.goals?.total;
  const stopAt = strictTotal === undefined ? LIMIT : Math.min(LIMIT, strictTotal + Math.max(12, Math.ceil(strictTotal * 0.08)));
  const requestedTotal = Object.values(requested).reduce((sum, count) => sum + (count ?? 0), 0);
  const ordered = [...palette].sort((a, b) => rules.vehicles[b].length - rules.vehicles[a].length || a.localeCompare(b));
  const commonGrid = alignedRows && layout.angle === 90 && layout.loading !== "staggered" && layout.positioning !== "columns";
  const gridOrigin = commonGrid ? boundsOf(frame.site.boundary).minX : 0;
  for (const klass of ordered) {
    const slotProfile = profile(klass, layout, rules);
    const count = requested[klass];
    const retained = fixed.filter(stall => stall.vehicle === klass).length + existing.filter(slot => slot.feature.vehicle === klass).length;
    // The least demanding configured class fills any remaining capacity.
    const quota = klass === ordered.at(-1) && (strictTotal === undefined || requestedTotal < strictTotal || ordered.length === 1 && requestedTotal === strictTotal)
      ? LIMIT : Math.max(0, (count ?? 0) - retained);
    let placed = 0;
    for (const { run, directions } of active) {
      if (run.width + EPSILON < slotProfile.lane) continue;
      const sides: (1 | -1)[] = layout.positioning === "edge" ? [-1, 1] : layout.loading === "single" ? [-1] : layout.loading === "through" ? [1] : [-1, 1];
      for (const side of sides) {
        if (placed >= quota || filled.length + fixed.length >= stopAt) break;
        const curb = run.coordinate + side * run.width / 2;
        const start = layout.angle === 0 ? run.lo : run.lo + slotProfile.width / 2;
        const phaseOffset = phase === 1 || (layout.loading === "staggered" && side > 0) ? slotProfile.pitch / 2 : 0;
        const laneSign = directions[0]!;
        const sign: 1 | -1 = layout.angle === 0 ? 1 : (layout.entry === "reverse" && layout.oneWay ? -laneSign : laneSign) as 1 | -1;
        const movesAt = aisleManeuvers(curb, side, sign, slotProfile, layout, run, directions);
        const rowCuts = layout.positioning === "columns" ? frame.site.columns
          .map(boundsOf).filter(box => box.minY <= Math.max(curb, curb + side * slotProfile.depth) && box.maxY >= Math.min(curb, curb + side * slotProfile.depth))
          .map(box => box.maxX + slotProfile.width / 2 + 0.02).filter(x => x > start && x < run.hi).sort((a, b) => a - b) : [];
        const datum = gridOrigin + slotProfile.width / 2 + phaseOffset;
        const first = commonGrid ? datum + Math.ceil((start - datum - EPSILON) / slotProfile.pitch) * slotProfile.pitch : start + phaseOffset;
        for (let x = first, tries = 0; x <= run.hi - slotProfile.width / 2 && placed < quota && filled.length + fixed.length < stopAt && tries < LIMIT; tries++) {
          let accepted = false;
          const stall = orientedStall(x, curb, side, sign, slotProfile, layout.angle);
          const clear = (end: number, lateral: number) => {
            const { width, length } = slotProfile.vehicle;
            const angle = Math.atan2(stall.axis[1], stall.axis[0]);
            return rectangle(-length / 2 - end, -width / 2 - lateral, length / 2 + end, width / 2 + lateral)
              .map(p => add(stall.center, rotate(p, angle)));
          };
          if (containsRing(frame.site.boundary, stall.polygon) && !noStalls.overlaps(stall.polygon)
            && (!frame.site.columns.length || !columns.overlaps(clear(slotProfile.vehicle.clearanceColumn, slotProfile.vehicle.clearanceColumn)))) {
            if (rules.scene !== "outdoor" || frame.site.walls.length) {
              const wallClearance = clear(slotProfile.vehicle.clearanceWallEnd, slotProfile.vehicle.clearanceWallSide);
              if ((rules.scene !== "outdoor" && !containsRing(frame.site.boundary, wallClearance)) || walls.overlaps(wallClearance)) {
                x += commonGrid ? slotProfile.pitch : Math.max(0.4, slotProfile.pitch / 3);
                continue;
              }
            }
            for (const { paths, corners, direction } of movesAt(x)) {
              if (swept.overlaps(corners) || !containsRing(stall.polygon, corners)) continue;
              const clearMovement = (pieces: Ring[]) => pieces.every(piece => containsRing(frame.site.boundary, piece) && !clearObstacles.overlaps(piece) && !vehicles.overlaps(piece));
              const approach = paths.find(path => clearMovement(path.swept));
              if (!approach) continue;
              let maneuver = approach.swept, oppositeAisle: Run | undefined, departure: SlotAccess | undefined;
              if (layout.entry === "through") {
                const opposite = active.find(candidate => candidate.run.coordinate > run.coordinate
                  && Math.abs(candidate.run.coordinate - candidate.run.width / 2 - curb - slotProfile.depth) < 0.08
                  && x > candidate.run.lo && x < candidate.run.hi);
                if (!opposite) continue;
                const rearward = designVehicle(slotProfile.vehicle).rearward;
                const depart = opposite.directions.flatMap(direction => poseAlongAisle({ ...stall, axis: scale(stall.axis, -1) }, opposite.run,
                  slotProfile, "reverse", direction, false).paths.map(path => ({ ...path, direction })))
                  .find(path => path.startX >= opposite.run.lo + rearward && path.startX <= opposite.run.hi - rearward && clearMovement(path.swept));
                if (!depart) continue;
                maneuver = [...approach.swept, ...depart.swept];
                oppositeAisle = opposite.run;
                departure = { position: depart.startX, direction: depart.direction };
              }
              filled.push({ feature: { id: `stall-${filled.length + 1}`, kind: "stall", polygon: stall.polygon, vehicle: klass, layoutId: layout.id },
                parked: corners, front: stall.front, longitudinal: stall.axis, sides: side, maneuver, aisle: run, oppositeAisle,
                access: { position: approach.position, direction }, departure });
              noStalls.add(stall.polygon);
              vehicles.add(corners);
              maneuver.forEach(piece => swept.add(piece));
              placed++;
              accepted = true;
              break;
            }
          }
          const increment = accepted || commonGrid ? slotProfile.pitch : Math.max(0.4, slotProfile.pitch / 3);
          const nextCut = rowCuts.find(cut => cut > x + EPSILON && cut < x + increment);
          x = nextCut ?? (x + increment);
        }
      }
    }
  }
  return filled;
}

function fillCollectorEdges(frame: Frame, rules: ResolvedParkingRules, styles: Layout[], palette: VehicleClass[], net: Network, roads: ParkingFeature[], slots: Slot[]) {
  const collectors = activeRuns(net, true);
  if (!collectors.length) return slots;
  // Reuse the same swept-path solver with the collector as its longitudinal axis.
  const toLocal = ([x, y]: Point): Point => [y, -x];
  const toSite = ([x, y]: Point): Point => [-y, x];
  const localFrame = prepareInput(frame.input, rules, frame.angle + 90, palette, [], frame.beltSource);
  if (!localFrame) return slots;
  localFrame.curbSetbacks = frame.curbSetbacks?.map(ring => ring.map(toLocal));
  localFrame.curbManeuverSetbacks = frame.curbManeuverSetbacks?.map(ring => ring.map(toLocal));
  localFrame.plannedCurbs = frame.plannedCurbs;
  const project = (slot: Slot, transform: (p: Point) => Point) => ({
    ...slot, feature: { ...slot.feature, polygon: slot.feature.polygon.map(transform) },
    parked: slot.parked.map(transform), front: transform(slot.front), longitudinal: transform(slot.longitudinal),
    maneuver: slot.maneuver.map(piece => piece.map(transform)),
  });
  const runs = collectors.map(({ run, directions }) => ({ directions, run: { ...run, axis: 0 as const, coordinate: -run.coordinate } }));
  const existing = slots.map(slot => project(slot, toLocal));
  const localRoads = roads.map(road => ({ ...road, polygon: road.polygon.map(toLocal) }));
  let placed = existing;
  for (const style of styles) placed = placeSlots(localFrame, rules, style, palette, runs, localRoads, 0, false, placed);
  const restoreCollector = (aisle: Run): Run => ({ ...aisle, axis: 1, coordinate: -aisle.coordinate });
  return slots.concat(placed.slice(existing.length).map(slot => ({
    ...project(slot, toSite), aisle: restoreCollector(slot.aisle), oppositeAisle: slot.oppositeAisle && restoreCollector(slot.oppositeAisle),
  })));
}

function trimSlots(slots: Slot[], total: number, fixed: ParkingFeature[], goals: ParkingGoals) {
  const retained = fixed.length;
  if (slots.length + retained <= total) return slots;
  const used = new Set<Slot>();
  for (const [vehicle, count] of Object.entries(goals.vehicles ?? {})) {
    const needed = (count ?? 0) - fixed.filter(slot => slot.vehicle === vehicle).length;
    if (needed <= 0) continue;
    const specific = slots.filter(slot => slot.feature.vehicle === vehicle).sort((a, b) =>
      Number(Boolean(b.feature.accessible || b.feature.charging)) - Number(Boolean(a.feature.accessible || a.feature.charging)));
    specific.slice(0, needed).forEach(slot => used.add(slot));
  }
  const prioritized = slots.slice().sort((a, b) => Number(Boolean(b.feature.accessible || b.feature.charging)) - Number(Boolean(a.feature.accessible || a.feature.charging)));
  for (const slot of prioritized) {
    if (used.size + retained >= total) break;
    used.add(slot);
  }
  return slots.filter(slot => used.has(slot));
}

type Allocations = { slots: Slot[]; features: ParkingFeature[]; accessible: number; installed: number; ready: number; fast: number; direct: number };

function lineKey(line: Line) { return `${line.axis}:${line.coordinate}`; }

function walkingNetwork(net: Network, site: Site, anchors: Point[], width: number, hard: RingIndex) {
  const clear = (polygon: Ring) => containsRing(site.boundary, polygon) && !hard.overlaps(polygon);
  type Link = { node: number; distance: number; polygon?: Ring };
  const graph = net.nodes.map(() => [] as Link[]);
  const rowEdges = new Map<string, Edge[]>();
  const unique = new Set<string>();
  for (const id of net.active) {
    const edge = net.edges[id]!;
    const key = [edge.from, edge.to].sort((a, b) => a - b).join(":");
    if (unique.has(key) || edge.width < width) continue;
    unique.add(key);
    const a = net.nodes[edge.from]!, b = net.nodes[edge.to]!;
    const polygon = corridor(a, b, width), length = distance(a, b);
    if (!clear(polygon)) continue;
    graph[edge.from]!.push({ node: edge.to, distance: length, polygon });
    graph[edge.to]!.push({ node: edge.from, distance: length, polygon });
    if (edge.line) {
      const key = lineKey(edge.line);
      if (!rowEdges.has(key)) rowEdges.set(key, []);
      rowEdges.get(key)!.push(edge);
    }
  }
  const routes = new Map<number, Link>();
  for (const anchor of anchors) {
    if (locate(anchor, site.boundary) < 0) continue;
    for (let i = 0; i < net.nodes.length; i++) {
      const point = net.nodes[i]!, length = distance(anchor, point);
      if (!graph[i]!.length || length > 20 || (routes.get(i)?.distance ?? Infinity) <= length) continue;
      const polygon = length > 0.02 ? corridor(anchor, point, width) : undefined;
      if (!polygon || clear(polygon)) routes.set(i, { node: -1, distance: length, polygon });
    }
  }
  const pending = new Set(routes.keys());
  while (pending.size) {
    const node = [...pending].reduce((a, b) => routes.get(a)!.distance < routes.get(b)!.distance ? a : b);
    pending.delete(node);
    const distanceFromAnchor = routes.get(node)!.distance;
    for (const edge of graph[node]!) {
      const length = distanceFromAnchor + edge.distance;
      if (length >= (routes.get(edge.node)?.distance ?? Infinity)) continue;
      pending.add(edge.node);
      routes.set(edge.node, { node, distance: length, polygon: edge.polygon });
    }
  }
  return (slot: Slot, start: Point): Ring[] | undefined => {
    const { axis, coordinate } = slot.aisle;
    const join = axisPoint(axis, start[axis], coordinate);
    const row = rowEdges.get(lineKey(slot.aisle)) ?? [];
    const options = row.flatMap(edge => {
      const a = net.nodes[edge.from]!, b = net.nodes[edge.to]!;
      if (join[axis] < Math.min(a[axis], b[axis]) - EPSILON || join[axis] > Math.max(a[axis], b[axis]) + EPSILON) return [];
      return [edge.from, edge.to].filter(node => routes.has(node));
    }).sort((a, b) => routes.get(a)!.distance + distance(net.nodes[a]!, join) - routes.get(b)!.distance - distance(net.nodes[b]!, join));
    for (const best of options) {
      const local = [start, join, net.nodes[best]!];
      const first = local.slice(1).flatMap((point, i) => distance(point, local[i]!) > 0.02 ? [corridor(local[i]!, point, width)] : []);
      if (first.some(polygon => !clear(polygon))) continue;
      const walk = [...first];
      for (let node = best; node >= 0;) {
        const link = routes.get(node)!;
        if (link.polygon) walk.push(link.polygon);
        node = link.node;
      }
      return walk;
    }
  };
}

function allocateSpecial(frame: Frame, rules: ResolvedParkingRules, slots: Slot[], fixed: ParkingFeature[], roads: ParkingFeature[], net: Network, diagnostics: ParkingDiagnostic[], intendedTotal: number): Allocations {
  const { input, site } = frame, goals = input.goals ?? {};
  const hard = new RingIndex([...site.blocked, ...site.ramps, ...(frame.curbSetbacks ?? [])]);
  const roadIndex = new RingIndex(roads.map(feature => feature.polygon));
  const stalls = new Set(slots);
  const accessibleGoal = Math.max(goals.accessible ?? 0, input.projectPolicies ? 0 : calculateAccessibleTarget(rules, intendedTotal));
  let accessible = fixed.filter(feature => feature.accessible).length;
  const primaryGate = site.entrances.find(e => e.direction !== "exit");
  const pedestrianAnchors = input.accessibleAccess ? [input.accessibleAccess] : site.entrances.filter(gate => !gate.portal).flatMap(gate => {
    const offset = Math.max(input.ramp?.width ?? 0, gate.width) / 2 + 0.75;
    const side = left(gate.inward);
    return [-offset, offset, 0].map(x => add(add(gate.from, scale(side, x)), scale(gate.inward, 1.2)));
  });
  const names = new Map<Slot, ParkingFeature[]>();
  function addSpecial(slot: Slot, feature: ParkingFeature) {
    if (!names.has(slot)) names.set(slot, []);
    names.get(slot)!.push(feature);
    hard.add(feature.polygon);
  }
  const maximumSlope = rules.accessibility.maxSlope;
  const canAccessible = input.floorSlopePercent === undefined || input.floorSlopePercent <= maximumSlope;
  if (pedestrianAnchors.length && accessible < accessibleGoal && canAccessible) {
    if (!input.accessibleAccess) diagnostics.push(DIAGNOSTIC("accessible_anchor_review", "已按入口规划无障碍步行连接，请核对实际无障碍出入口或电梯厅位置。", "warning"));
    const sideWidth = rules.accessibility.sideAisleWidth;
    const nearest = (point: Point) => Math.min(...pedestrianAnchors.map(anchor => distance(point, anchor)));
    const ordered = slots.slice().sort((a, b) => nearest(a.front) - nearest(b.front));
    function assignAccessible(pedestrianHard: RingIndex) {
      const walk = walkingNetwork(net, site, pedestrianAnchors, sideWidth, pedestrianHard);
      for (const slot of ordered) {
        if (accessible >= accessibleGoal) break;
        if (!stalls.has(slot) || slot.feature.accessible) continue;
        const polygon = slot.feature.polygon;
        const axial = normalize(slot.longitudinal);
        for (const side of [-1, 1]) {
          const [a, b] = side < 0 ? [polygon[0]!, polygon[1]!] : [polygon[3]!, polygon[2]!];
          const offset = scale(left(axial), sideWidth * side);
          const strip = [a, b, add(b, offset), add(a, offset)];
          if (!containsRing(site.boundary, strip) || pedestrianHard.overlaps(strip)) continue;
          const start = midpoint(a, add(a, offset));
          const route = walk(slot, start);
          const direct = pedestrianAnchors.flatMap(anchor => {
            if (distance(start, anchor) <= EPSILON) return [[] as Ring[]];
            const polygon = corridor(start, anchor, sideWidth);
            return containsRing(site.boundary, polygon) && !pedestrianHard.overlaps(polygon) ? [[polygon]] : [];
          });
          for (const segments of [...(route ? [route] : []), ...direct]) {
            const victims: Slot[] = [];
            for (const other of stalls) {
              if (other === slot || (!overlapsSlot(strip, other) && !segments.some(polygon => overlapsSlot(polygon, other)))) continue;
              if (other.feature.accessible || other.feature.charging) { victims.length = 0; victims.push(slot); break; }
              victims.push(other);
              if (victims.length > 2) break;
            }
            if (victims.length > 2 || victims.includes(slot)) continue;
            victims.forEach(other => stalls.delete(other));
            slot.feature.accessible = true;
            accessible++;
            addSpecial(slot, { id: `${slot.feature.id}-access`, kind: "accessible", polygon: strip });
            segments.forEach((polygon, i) => addSpecial(slot, { id: `${slot.feature.id}-walk-${i}`, kind: "pedestrian", polygon }));
            break;
          }
          if (slot.feature.accessible) break;
        }
      }
    }
    const immutable = [...site.blocked, ...site.ramps];
    if (rules.scene === "outdoor") {
      // Prefer walking links and transfer aisles away from the sides of the entrance throat.
      // If access is constrained, retain the accessible path and let the final curb fit yield.
      const returns = site.entrances.flatMap(gate => [-1, 1].map(sign => {
        const outward = scale(left(gate.inward), sign);
        const shoulder = add(gate.from, scale(outward, gate.width / 2));
        const at = (depth: number, offset: number) => add(shoulder, add(scale(gate.inward, depth), scale(outward, offset)));
        return [at(.5, -.025), at(10, -.025), at(10, 4), at(.5, 4)];
      }));
      assignAccessible(new RingIndex([...immutable, ...returns, ...(frame.curbSetbacks ?? [])]));
    }
    if (accessible < accessibleGoal) assignAccessible(new RingIndex(frame.plannedCurbs ? [...immutable, ...(frame.curbSetbacks ?? [])] : immutable));
  }
  const counts = input.projectPolicies ? undefined : calculateChargingTargets(rules, { total: intendedTotal,
    smallPassenger: Math.min(intendedTotal, [...stalls, ...fixed].filter(entry => ("feature" in entry ? entry.feature.vehicle : entry.vehicle) === "small").length),
    ...(rules.use === "residential" && rules.project === "new" && { fixedResidential: intendedTotal }), ...input.chargingContext });
  const fromPolicy = counts?.targets ?? {};
  const fastGoal = Math.max(goals.chargingFast ?? 0, fromPolicy.fast ?? 0);
  const smallGoal = Math.max(goals.chargingSmallInstalled ?? 0, ...(counts?.details ?? []).flatMap(rule =>
    rule.denominator === "smallPassenger" && rule.metric === "installed" && !rule.advisory ? [rule.count] : []));
  const installedGoal = Math.max(goals.chargingInstalled ?? 0, fromPolicy.installed ?? 0, fromPolicy.functional ?? 0, fastGoal, smallGoal);
  const directGoal = Math.max(fromPolicy.directBuild ?? 0, goals.chargingDirectBuild ?? 0);
  const readyGoal = Math.max(goals.chargingReady ?? 0, fromPolicy.coverage ?? 0, installedGoal, directGoal);
  if (counts?.missing.length) diagnostics.push(DIAGNOSTIC("charging_inputs", `以下充电规则仍需项目数据：${counts.missing.join("、")}。`, "warning"));
  if (counts?.minimumPowerKw != null || (fromPolicy.electricalCapacity ?? 0) > 0 || (fromPolicy.meterBox ?? 0) > 0) {
    diagnostics.push(DIAGNOSTIC("charging_power_review", [counts?.minimumPowerKw != null ? `设备总功率下限 ${counts.minimumPowerKw} kW` : "",
      fromPolicy.electricalCapacity ? `配电容量按 ${fromPolicy.electricalCapacity} 个泊位计` : "",
      fromPolicy.meterBox ? `电表箱 ${fromPolicy.meterBox} 个` : ""].filter(Boolean).join("，") + "，需结合供配电资料核对。", "warning"));
  }
  let fast = fixed.filter(feature => feature.charging === "fast").length;
  let installed = fixed.filter(feature => feature.charging === "installed" || feature.charging === "fast").length;
  let ready = fixed.filter(feature => feature.charging).length;
  let direct = fixed.filter(feature => feature.charging === "direct" || feature.charging === "installed" || feature.charging === "fast").length;
  const smallInstalled = (features: ParkingFeature[]) => features.filter(feature => feature.vehicle === "small"
    && (feature.charging === "installed" || feature.charging === "fast")).length;
  if (!rules.charging.permittedOnFloor) {
    if (installed > 0 || installedGoal > 0 || directGoal > 0) diagnostics.push(DIAGNOSTIC("charging_floor", "该地下楼层需要把直接建设或实装充电泊位移至适用的其他楼层。"));
  } else {
    const focus = input.chargerAccess ?? primaryGate?.from;
    const zones = input.chargerZone ?? [];
    const eligible = [...stalls].filter(slot => !zones.length || zones.some(zone => containsRing(zone, slot.feature.polygon)));
    const maneuverIndex = new RingIndex([...stalls].flatMap(slot => slot.maneuver));
    if (focus) eligible.sort((a, b) => distance(a.front, focus) - distance(b.front, focus));
    if (installed < installedGoal && !input.chargerEquipment) {
      diagnostics.push(DIAGNOSTIC("charger_equipment_review", "实装车位按方案阶段设备预留轮廓估算，需核对具体设备尺寸及检修空间。", "warning"));
    }
    if ((readyGoal || installedGoal) && rules.scene !== "outdoor") {
      diagnostics.push(DIAGNOSTIC("charging_fire_review", "室内充电车位需由项目资料核对楼层、防火单元及消防设施。", "warning"));
    }
    function assign(slot: Slot, quota: Charging) {
      if (quota === "fast" || quota === "installed") {
        const equipment = input.chargerEquipment ?? { width: quota === "fast" ? 0.85 : 0.45, depth: quota === "fast" ? 0.55 : 0.25 };
        const depth = equipment.depth + Math.max(rules.charging.operatingDepth, equipment.clearOperatingDepth ?? 0);
        const polygon = slot.feature.polygon;
        const edge = midpoint(polygon[1]!, polygon[2]!);
        const direction = normalize(slot.longitudinal);
        const start = add(edge, scale(direction, rules.charging.vehicleClearance));
        const stop = add(start, scale(direction, depth));
        const footprint = corridor(start, stop, equipment.width + 0.1);
        if (!containsRing(site.boundary, footprint) || hard.overlaps(footprint) || roadIndex.overlaps(footprint) || maneuverIndex.overlaps(footprint)
          || [...stalls].some(other => other !== slot && overlapsSlot(footprint, other))) return false;
        addSpecial(slot, { id: `${slot.feature.id}-device`, kind: "charger", polygon: corridor(start, add(start, scale(direction, equipment.depth)), equipment.width) });
        addSpecial(slot, { id: `${slot.feature.id}-service`, kind: "charging", polygon: footprint });
        installed++;
        if (quota === "fast") fast++;
        direct++;
      } else if (quota === "direct") direct++;
      slot.feature.charging = quota;
      ready++;
      return true;
    }
    let smallNeeded = smallGoal - smallInstalled(fixed);
    for (const slot of eligible) {
      if (smallNeeded <= 0) break;
      if (slot.feature.vehicle === "small" && assign(slot, fast < fastGoal ? "fast" : "installed")) smallNeeded--;
    }
    for (const slot of eligible) {
      if (slot.feature.charging) continue;
      const quota: Charging | undefined = fast < fastGoal ? "fast" : installed < installedGoal ? "installed"
        : direct < directGoal ? "direct" : ready < readyGoal ? "ready" : undefined;
      if (!quota) break;
      assign(slot, quota);
    }
  }
  const selected = trimSlots([...stalls], intendedTotal, fixed, goals);
  const accepted = new Set(selected);
  const unique = new Set<string>();
  const special = [...names].filter(([slot]) => accepted.has(slot)).flatMap(([, features]) => features).filter(feature => {
    if (feature.kind !== "pedestrian") return true;
    const key = feature.polygon.map(p => p.map(value => Math.round(value * 1000)).join(",")).sort().join("/");
    if (unique.has(key)) return false;
    unique.add(key);
    return true;
  });
  const all = [...fixed, ...selected.map(slot => slot.feature)];
  accessible = all.filter(feature => feature.accessible).length;
  installed = all.filter(feature => feature.charging === "fast" || feature.charging === "installed").length;
  direct = all.filter(feature => feature.charging === "fast" || feature.charging === "installed" || feature.charging === "direct").length;
  ready = all.filter(feature => feature.charging).length;
  fast = all.filter(feature => feature.charging === "fast").length;
  const missingSmall = smallGoal - smallInstalled(all);
  if (!canAccessible && accessible < accessibleGoal) diagnostics.push(DIAGNOSTIC("accessible_slope", `场地坡度大于无障碍车位 ${maximumSlope}% 的限值。`));
  if (accessible < accessibleGoal) diagnostics.push(DIAGNOSTIC("accessible_shortfall", `无障碍车位尚差 ${accessibleGoal - accessible} 个，需净宽 ${sideWidthMessage(rules)} 的侧通道及连续步行路线。`));
  if (installed < installedGoal || ready < readyGoal || fast < fastGoal || direct < directGoal) diagnostics.push(DIAGNOSTIC("charging_shortfall",
    `充电指标差额：实装 ${Math.max(0, installedGoal - installed)}、快充 ${Math.max(0, fastGoal - fast)}、直接建设 ${Math.max(0, directGoal - direct)}、具备安装条件 ${Math.max(0, readyGoal - ready)}。`));
  if (missingSmall > 0) diagnostics.push(DIAGNOSTIC("charging_small_vehicle_shortfall", `小型车实装充电泊位专项尚差 ${missingSmall} 位。`));
  for (const rule of counts?.details ?? []) if (!rule.advisory && rule.maximum !== undefined) {
    const actual = rule.metric === "coverage" ? ready : rule.metric === "directBuild" ? direct : rule.metric === "functional" || rule.metric === "installed" ? installed : undefined;
    if (actual !== undefined && actual > rule.maximum) diagnostics.push(DIAGNOSTIC("charging_maximum", `充电配建超出 ${rule.id} 设定的 ${rule.maximum} 个上限。`));
  }
  return { slots: selected, features: special, accessible, installed, ready, fast, direct };
}

function overlapsSlot(polygon: Ring, slot: Slot) {
  return overlaps(polygon, slot.feature.polygon);
}

function sideWidthMessage(rules: ResolvedParkingRules) { return `${rules.accessibility.sideAisleWidth} m`; }

function mixedZone(frame: Frame, y: number) {
  const box = boundsOf(frame.site.boundary);
  return y >= box.minY + (box.maxY - box.minY) * 0.62;
}

function runCandidate(frame: Frame, rules: ResolvedParkingRules, layout: Layout, palette: VehicleClass[], phase: number, additionalWidth: number,
  compact: boolean, alignedRows: boolean, id: string, adaptive: boolean, rowOffset: number, includeInterior = false,
  protectJunctionManeuvers = false, captureNetwork = false, curbClearance = false): ParkingCandidate | undefined {
  const { input, site } = frame, goals = input.goals ?? {};
  const sameClass = palette.filter(klass => layout.vehicleClasses.includes(klass));
  if (sameClass.length !== palette.length || !sameClass.length || (layout.positioning === "columns" && !site.columns.length)
    || (layout.positioning === "existing" && !site.fixed.length)) return;
  const preferences = [...(frame.input.layoutIds ?? []), "angled-45-herringbone"];
  const mixed = layout.positioning === "zoned" && !adaptive ? preferences.flatMap(id => rules.layouts.filter(variant => variant.id === id
    && variant.angle > 0 && variant.angle < 90 && sameClass.every(klass => variant.vehicleClasses.includes(klass))))[0] : undefined;
  const profileSet = sameClass.flatMap(klass => [profile(klass, layout, rules), ...(mixed ? [profile(klass, mixed, rules)] : [])]);
  const depth = Math.max(...profileSet.map(item => item.depth));
  const traffic = trafficClasses(input, palette);
  const lane = Math.max(...profileSet.map(item => item.lane), ...traffic.filter(klass => !palette.includes(klass))
    .map(klass => profile(klass, layout, rules).lane)) + additionalWidth;
  const design = sharedDesign(traffic.map(klass => rules.vehicles[klass]), rules.aisle.sweepClearance);
  const collector = Math.max(rules.aisle.twoWay, design.halfWidth * 4 + 0.4);
  const net = network(frame, layout, depth, lane, collector, design, phase, mixed, compact, adaptive, rowOffset);
  if (!net) return;
  const curbRadius = input.internalCurbRadius ?? rules.aisle.internalCurbFillets.setbackRadius;
  const primary = layout.positioning === "zoned" ? rules.layouts.find(item => item.id === "perpendicular-double") ?? layout : layout;
  const makePlacement = (lanes: Network, roads: ParkingFeature[], planned?: ReturnType<typeof planInteriorClearance>) => {
    const setbacks = planned ?? (rules.scene === "outdoor" ? internalCurbSetbacks(lanes, curbRadius, protectJunctionManeuvers) : undefined);
    const placementFrame = setbacks ? { ...frame,
      curbSetbacks: setbacks.placement, curbManeuverSetbacks: setbacks.maneuvers, plannedCurbs: Boolean(planned),
    } : frame;
    const active = activeRuns(lanes);
    const diagnostics: ParkingDiagnostic[] = [];
    const fixed = fixedFeatures(placementFrame, lanes, roads, diagnostics);
    const mainRows = mixed ? active.filter(({ run }) => !mixedZone(placementFrame, run.coordinate)) : active;
    let placed = input.transit ? [] : placeSlots(placementFrame, rules, primary, sameClass, mainRows, roads, phase, alignedRows);
    if (!input.transit && mixed) placed = placeSlots(placementFrame, rules, mixed, sameClass, active.filter(({ run }) => mixedZone(placementFrame, run.coordinate)), roads, phase, false, placed);
    if (!input.transit && layout.positioning === "zoned") {
      const infillStyles = ["angled-60-herringbone", "angled-45-herringbone", "angled-30-herringbone"].flatMap(id =>
        rules.layouts.filter(item => item.id === id && sameClass.every(klass => item.vehicleClasses.includes(klass))));
      if (adaptive) {
        for (const style of infillStyles) placed = placeSlots(placementFrame, rules, style, sameClass, active, roads, phase, false, placed);
      }
      const edge = rules.layouts.find(candidate => candidate.id === "edge-infill");
      if (edge && sameClass.every(klass => edge.vehicleClasses.includes(klass))) {
        placed = placeSlots(placementFrame, rules, edge, sameClass, active, roads, phase, false, placed);
        if (adaptive) placed = fillCollectorEdges(placementFrame, rules, [primary, ...infillStyles, edge], sameClass, lanes, roads, placed);
      }
    }
    if (!placed.length && !fixed.length && !input.transit) return;
    const intendedTotal = goals.total ?? placed.length + fixed.length;
    const allocation = allocateSpecial(placementFrame, rules, placed, fixed, roads, lanes, diagnostics, intendedTotal);
    return { allocation, fixed, diagnostics };
  };
  const roadNetwork = roadFeatures(net);
  const pilot = makePlacement(net, roadNetwork);
  if (!pilot) return;
  // A trial packing identifies the branches that serve this recipe. The exact
  // fit is done on that physical network before the final packing pass.
  const serviceNetwork = captureNetwork ? net : occupiedNetwork(net, pilot.allocation.slots, site.fixed, goals.priority === "circulation");
  const roads = serviceNetwork === net ? roadNetwork : roadFeatures(serviceNetwork);
  const plannedDrive = curbClearance ? driveClearance(serviceNetwork, design) : undefined;
  const plannedRetained = curbClearance ? retainedManeuvers(site, rules) : undefined;
  let placement = pilot;
  if (plannedDrive && plannedRetained) {
    try {
      const planned = planInteriorClearance(frame, rules, roads, plannedDrive, plannedRetained);
      if (!planned.placement.length) return;
      const repacked = makePlacement(serviceNetwork, roads, planned);
      if (!repacked) return;
      placement = repacked;
    } catch {
      return; // This road variant could not be merged into a checked surface.
    }
  }
  const { allocation, fixed, diagnostics } = placement;
  const circulation = measureParkingAccess(serviceNetwork, allocation.slots);
  const topology = analyzeParkingTopology(serviceNetwork.nodes, serviceNetwork.edges, serviceNetwork.active, serviceNetwork.next);
  topology.examples = topology.examples.map(path => path.map(frame.mapOut));
  const stalls = [...fixed, ...allocation.slots.map(slot => slot.feature)];
  const greenery = greeneryFeatures(site);
  const greenArea = Math.round(greenery.reduce((area, feature) => area + Math.abs(signedArea(feature.polygon))
    - (feature.holes ?? []).reduce((sum, hole) => sum + Math.abs(signedArea(hole)), 0), 0) * 1e6) / 1e6;
  const vehicles: ParkingMetrics["vehicles"] = {};
  for (const feature of stalls) if (feature.vehicle) vehicles[feature.vehicle] = (vehicles[feature.vehicle] ?? 0) + 1;
  const shortfall: ParkingMetrics["shortfall"] = {};
  for (const [key, wanted] of Object.entries(goals.vehicles ?? {})) {
    const klass = key as VehicleClass;
    const deficit = (wanted ?? 0) - (vehicles[klass] ?? 0);
    if (deficit > 0) shortfall[klass] = deficit;
  }
  const goalStats = {
    total: [goals.total ?? 0, stalls.length], accessible: [goals.accessible ?? 0, allocation.accessible],
    chargingInstalled: [goals.chargingInstalled ?? 0, allocation.installed], chargingReady: [goals.chargingReady ?? 0, allocation.ready],
    chargingFast: [goals.chargingFast ?? 0, allocation.fast], greenArea: [goals.greenArea ?? 0, greenArea],
  } as const;
  for (const key of Object.keys(goalStats) as (keyof typeof goalStats)[]) {
    const [wanted, supplied] = goalStats[key];
    if (wanted - supplied > 0.005) shortfall[key] = wanted - supplied;
  }
  const targetNames: Record<string, string> = { total: "总泊位", accessible: "无障碍", chargingInstalled: "充电实装", chargingReady: "充电覆盖", chargingFast: "快充", greenArea: "绿化面积" };
  const missing = Object.entries(shortfall);
  if (missing.length) diagnostics.push(DIAGNOSTIC("parking_shortfall", `目标差额：${missing.map(([key, value]) => `${targetNames[key] ?? rules.vehicles[key as VehicleClass]?.name ?? key} ${Number(value.toFixed(2))}${key === "greenArea" ? " m²" : " 个"}`).join("、")}。`));
  const gateMinimum = rules.gates.minimumCount;
  if (gateMinimum && site.entrances.length < gateMinimum && stalls.length >= (rules.gates.singleGateBelow ?? 0)) {
    diagnostics.push(DIAGNOSTIC("additional_gate_review", `按 ${stalls.length} 个泊位应核对是否需要 ${gateMinimum} 个车辆出入口。现有单口场地需确认是否适用场地困难例外。`, "warning"));
  }
  if (rules.gates.recommendedSeparation && site.entrances.some((gate, i) => site.entrances.slice(i + 1).some(other => Math.min(
    pointSegmentDistance(gate.start, other.start, other.end), pointSegmentDistance(gate.end, other.start, other.end),
    pointSegmentDistance(other.start, gate.start, gate.end), pointSegmentDistance(other.end, gate.start, gate.end),
  ) <= rules.gates.recommendedSeparation! + EPSILON))) {
    diagnostics.push(DIAGNOSTIC("gate_separation", `出入口间距建议大于 ${rules.gates.recommendedSeparation} m，需核对相邻开口。`, "warning"));
  }
  const rampFeatures = site.ramps.map((polygon, i) => ({ id: `ramp-${i + 1}`, kind: "ramp", polygon, retained: true } satisfies ParkingFeature));
  const protectedFeatures = site.protectedCirculation.map((polygon, i) => ({
    id: `project-sweep-${i + 1}`, kind: "turnaround", polygon, retained: true,
  } satisfies ParkingFeature));
  const activeLengths = new Map<string, number>();
  const widths: number[] = [];
  for (const id of serviceNetwork.active) {
    const edge = serviceNetwork.edges[id]!;
    activeLengths.set([edge.from, edge.to].sort((a, b) => a - b).join(":"), distance(serviceNetwork.nodes[edge.from]!, serviceNetwork.nodes[edge.to]!));
    if (edge.line) widths.push(edge.width);
  }
  const features = drawingFeatures(frame, [...stalls, ...roads, ...greenery, ...allocation.features, ...rampFeatures, ...protectedFeatures]);
  const curbManeuverEnvelopes = allocation.slots.flatMap(slot => {
    return slot.maneuver.flatMap(piece => {
      const box = boundsOf(piece);
      return site.entrances.some(({ from: [x, y] }) => x >= box.minX - 25 && x <= box.maxX + 25
        && y >= box.minY - 25 && y <= box.maxY + 25) ? [piece.map(frame.mapOut)] : [];
    });
  });
  const usedStyles = [...new Set(allocation.slots.flatMap(slot => slot.feature.layoutId ?? []))];
  const layoutIds = layout.positioning === "zoned" && usedStyles.length === 1 ? usedStyles : [...new Set([layout.id, ...usedStyles])];
  let interiorProtection: ParkingCandidate["interiorProtection"];
  if (includeInterior && rules.scene === "outdoor") {
    const toDrawing = (ring: Ring) => ring.map(frame.mapOut);
    const drive = (plannedDrive ?? driveClearance(serviceNetwork, design)).map(toDrawing);
    const maneuvers = [...allocation.slots.flatMap(slot => slot.maneuver), ...(plannedRetained ?? retainedManeuvers(site, rules))].map(toDrawing);
    interiorProtection = { drive, maneuvers };
  }
  return { id, layoutIds, orientation: (frame.angle + 180) % 180, features, diagnostics,
    curbManeuverEnvelopes, ...(interiorProtection && { interiorProtection }),
    ...(captureNetwork && { network: captureMovementGraph(serviceNetwork, frame, allocation.slots) }),
    ...(alignedRows && sameClass.length === 1 && allocation.slots.every(slot => slot.feature.layoutId === primary.id) && { alignedRows }),
    metrics: { total: stalls.length, newStalls: allocation.slots.length, retained: fixed.length, vehicles,
      accessible: allocation.accessible, chargingInstalled: allocation.installed, chargingReady: allocation.ready, chargingFast: allocation.fast,
      chargingDirectBuild: allocation.direct, greenArea, driveLength: [...activeLengths.values()].reduce((sum, length) => sum + length, 0),
      minimumAisle: widths.length ? Math.min(...widths) : 0, connectedStalls: stalls.length - diagnostics.filter(item => item.code === "fixed_disconnected").length,
      ...(circulation && { circulation }), topology, shortfall } };
}

function angleCandidates(input: ParkingInput) {
  const normalizeAngle = (theta: number) => ((theta % 180) + 180) % 180;
  const longestEdges = input.boundary.map((p, i) => subtract(input.boundary[(i + 1) % input.boundary.length]!, p))
    .filter(a => Math.hypot(...a) > EPSILON).sort((a, b) => Math.hypot(...b) - Math.hypot(...a));
  const bearings = longestEdges.slice(0, 8).map(e => Math.atan2(e[1], e[0]) * 180 / Math.PI);
  const portals = input.entrances.map(gate => Math.atan2(gate.end[1] - gate.start[1], gate.end[0] - gate.start[0]) * 180 / Math.PI);
  const raw = [...(input.orientations ?? []).filter(Number.isFinite), ...portals.flatMap(angle => [angle, angle + 90]), ...bearings.flatMap(angle => [angle, angle + 90]), 0, 90];
  const choices: number[] = [];
  for (const theta of raw) {
    const angle = normalizeAngle(theta);
    if (choices.some(x => Math.min(Math.abs(x - angle), 180 - Math.abs(x - angle)) < 2)) continue;
    choices.push(angle);
    if (choices.length >= 5) break;
  }
  return choices;
}

function compareCandidates(a: ParkingCandidate, b: ParkingCandidate, goals: ParkingGoals, referenceAngle: number, prioritizeParkingFunctions = false) {
  const errors = (candidate: ParkingCandidate) => candidate.diagnostics.filter(item => item.severity === "error"
    && (!prioritizeParkingFunctions || item.code !== "parking_shortfall")).length;
  const misses = (candidate: ParkingCandidate) => Object.entries(candidate.metrics.shortfall).reduce((sum, [key, value]) =>
    sum + (prioritizeParkingFunctions && key === "greenArea" ? 0 : value), 0);
  const quality = errors(a) - errors(b) || misses(a) - misses(b);
  if (quality) return quality;
  const deltaGreen = b.metrics.greenArea - a.metrics.greenArea, deltaCapacity = b.metrics.total - a.metrics.total;
  if (prioritizeParkingFunctions && deltaCapacity) return deltaCapacity;
  const aligned = Number(Boolean(b.alignedRows)) - Number(Boolean(a.alignedRows));
  const deltaDrive = a.metrics.driveLength / Math.max(1, a.metrics.connectedStalls) - b.metrics.driveLength / Math.max(1, b.metrics.connectedStalls);
  const structure = (plan: ParkingCandidate) => {
    const alignment = ((plan.orientation - referenceAngle) % 90 + 90) % 90;
    const reverseTurns = plan.features.filter(feature => feature.kind === "turnaround" && !feature.retained).length;
    return reverseTurns * 5 / Math.max(1, plan.metrics.connectedStalls)
      + Math.min(alignment, 90 - alignment) / 90 + (plan.layoutIds.length - 1) * 0.35;
  };
  const compactness = deltaDrive + structure(a) - structure(b);
  if (goals.priority === "green") return deltaGreen || deltaCapacity || aligned || compactness;
  if (goals.priority === "circulation") {
    const complete = (metric: ParkingMetrics) => metric.circulation?.measuredStalls === metric.newStalls ? metric.circulation : undefined;
    const aAccess = complete(a.metrics), bAccess = complete(b.metrics);
    const accessRank = aAccess && bAccess
      ? (aAccess.averageAccessMeters - bAccess.averageAccessMeters || aAccess.maxAccessMeters - bAccess.maxAccessMeters)
      : Number(Boolean(bAccess)) - Number(Boolean(aAccess));
    return accessRank || deltaDrive || deltaCapacity || aligned || compactness || deltaGreen;
  }
  if (goals.total !== undefined && goals.priority !== "capacity") return deltaGreen || aligned || compactness || deltaCapacity;
  return deltaCapacity || deltaGreen || aligned || compactness;
}

function physicalSignature(candidate: ParkingCandidate, includeCirculation = false) {
  const stalls = candidate.features.filter(feature => feature.kind === "stall");
  if (includeCirculation) {
    const positions = (ring: Ring) => ring.map(point => point.map(value => Math.round(value * 100)).join(",")).sort().join(";");
    const openings = (candidate.entrances ?? []).map(gate => `${gate.id}:${gate.direction}:${positions([gate.start, gate.end])}`).sort();
    const circulation = candidate.features.filter(feature => feature.kind === "road" || feature.kind === "turnaround")
      .map(feature => `${feature.kind}:${positions(feature.polygon)}`).sort();
    const placements = stalls.map(feature => `${feature.vehicle}:${feature.charging ?? ""}:${Boolean(feature.accessible)}:${positions(feature.polygon)}`).sort();
    return [...openings, ...circulation, ...placements, Math.round(candidate.metrics.greenArea * 100)].join("|");
  }
  return [stalls.length, Math.round(candidate.metrics.greenArea * 10), ...stalls.slice(0, 12).flatMap(feature =>
    feature.polygon[0]!.map(value => Math.round(value * 100)))].join(":");
}

/** Generates and checks parking alternatives in site metres. Intended to run in a cancellable worker. */
export function generateParkingPlans(input: ParkingInput, rules: ResolvedParkingRules, options: ParkingOptions = {}): ParkingResult {
  const diagnostics: ParkingDiagnostic[] = [];
  const palette = vehicleOrder(input), goals = input.goals ?? {};
  const fixed = allFixed(input);
  const minimumTotal = fixed.length + vehicleClasses.reduce((sum, klass) => sum
    + Math.max(0, (goals.vehicles?.[klass] ?? 0) - fixed.filter(slot => slot.vehicle === klass).length), 0);
  if (goals.total !== undefined && (minimumTotal > goals.total
    || Math.max(goals.accessible ?? 0, goals.chargingInstalled ?? 0, goals.chargingReady ?? 0, goals.chargingFast ?? 0,
      goals.chargingDirectBuild ?? 0, goals.chargingSmallInstalled ?? 0) > goals.total
  )) {
    return { candidates: [], diagnostics: [DIAGNOSTIC("goal_conflict", "总车位目标低于分项配额或必须保留的车位数。")], attempted: 0 };
  }
  const ranges = entranceRangeChoices(input, rules, palette, diagnostics);
  if (diagnostics.some(item => item.severity === "error")) return { candidates: [], diagnostics, attempted: 0 };
  const fixedEntrances = input.entrances;
  const baselinePositions = baselineRangePositions(fixedEntrances, ranges);
  if (!baselinePositions) return { candidates: [], diagnostics: [DIAGNOSTIC("entrance_range_overlap",
    "在允许边段的候选位置中未找到互不重叠的开口。请核对各段长度、重叠范围和净宽。")], attempted: 0 };
  const gatesAt = (positions: Genome) => [...fixedEntrances, ...positions.map((position, index) => ranges[index]![position]!)];
  if (ranges.length) input = { ...input, entrances: gatesAt(baselinePositions) };
  const genetic = options.genetic ?? ranges.length > 0;
  const normalized = prepareInput(input, rules, 0, palette, diagnostics);
  if (!normalized || diagnostics.some(item => item.severity === "error")) return { candidates: [], diagnostics, attempted: 0 };
  const defaults = [
    ...(fixed.length ? ["preserve-existing"] : []), ...(input.columns?.length ? ["column-bays"] : []),
    "perpendicular-double", "zoned-mixed", "angled-60-herringbone", "angled-45-single", "parallel-single", "perpendicular-staggered",
    "angled-30-herringbone", "perpendicular-single", "parallel-double", "perpendicular-through",
  ];
  const order = [...new Set(input.layoutIds?.length ? input.layoutIds : [...defaults, ...rules.layouts.map(entry => entry.id)])];
  const layouts = order.flatMap(id => rules.layouts.filter(layout => layout.id === id && palette.every(klass => layout.vehicleClasses.includes(klass))
    && (layout.positioning !== "columns" || Boolean(input.columns?.length)) && (layout.positioning !== "existing" || Boolean(fixed.length))));
  const frames = angleCandidates(input).flatMap(angle => {
    const frame = angle === 0 ? normalized : prepareInput(input, rules, angle, palette, [], normalized.beltSource);
    return frame ? [frame] : [];
  });
  const jobs: PlanningJob[] = [];
  for (const [phase, extra] of [[0, 0], [1, 1.5], [0, 3]] as const) {
    const first = phase === 0 && extra === 0;
    for (const layout of first ? layouts : layouts.slice(0, 4)) {
      const views = frames.slice(0, first && layouts.indexOf(layout) < 4 ? 3 : 1);
      for (const frame of views) jobs.push({ frame, layout, phase, extra, compact: false, alignedRows: false });
    }
  }
  const alignedLayout = layouts.find(layout => layout.id === "perpendicular-double");
  const compactLayout = alignedLayout ?? layouts.find(layout => layout.positioning === "columns");
  if (Math.abs(signedArea(normalized.site.boundary)) < 20_000) {
    if (compactLayout) for (const frame of frames.slice(0, 3)) {
      jobs.push({ frame, layout: compactLayout, phase: 0, extra: 0, compact: true, alignedRows: Boolean(alignedLayout) });
      if (alignedLayout) jobs.push({ frame, layout: alignedLayout, phase: 0, extra: 0, compact: false, alignedRows: true });
    }
    const mixedLayout = layouts.find(layout => layout.positioning === "zoned");
    if (mixedLayout && normalized.site.entrances.length === 2 && !input.ramp) {
      const design = sharedDesign(palette.map(klass => rules.vehicles[klass]), rules.aisle.sweepClearance);
      const collector = Math.max(rules.aisle.twoWay, design.halfWidth * 4 + 0.4);
      const inset = Math.max(collector / 2, 1.5) + design.radius + 0.15
        + (normalized.site.perimeterGreen.length ? normalized.input.greenWidth! : 0);
      const joins = normalized.site.entrances.map(gate => add(gate.from, scale(gate.inward, inset)));
      const span = subtract(joins[1]!, joins[0]!);
      if (Math.hypot(...span) > 2 * inset) {
        const angle = (Math.atan2(span[1], span[0]) * 180 / Math.PI + 270) % 180;
        for (const bearing of [angle, angle + 180]) {
          const frame = prepareInput(input, rules, bearing, palette, [], normalized.beltSource);
          if (!frame) continue;
          const base = { frame, layout: mixedLayout, phase: 0, compact: true, adaptive: true };
          // Starting from the opposite site edge can fit another complete row
          // on skewed parcels. Bound the search to a few shifts within one module.
          for (const rowOffset of [0, -0.25, -0.5, -0.75]) {
            jobs.push({ ...base, rowOffset, extra: 1.5, alignedRows: false });
          }
          jobs.push({ ...base, extra: 1.5, alignedRows: true }, { ...base, extra: 3, alignedRows: true });
        }
      }
    }
    if (mixedLayout) for (const frame of frames.slice(0, 3)) {
      jobs.push({ frame, layout: mixedLayout, phase: 0, extra: 3, compact: false, alignedRows: true, adaptive: true });
    }
  }
  // Try a second parking approach at junctions. Keeping its curb pocket free of bay
  // maneuvers can complete the fillet even when the bay itself clears the corner.
  if (rules.scene === "outdoor" && (options.interiorCoverage || options.validateCandidate)
    && Math.abs(signedArea(normalized.site.boundary)) < 20_000) {
    const variants = jobs.filter(job => job.adaptive && job.compact && (job.alignedRows || (job.rowOffset ?? 0) <= -.5));
    jobs.push(...(variants.length ? variants : jobs.filter(job => job.compact)).slice(0, 8)
      .map(job => ({ ...job, protectJunctionManeuvers: true })));
    if (normalized.site.perimeterGreen.length) {
      // Inset row ends leave less space for a return. Compare an intermediate
      // aisle width with aligned bays and a tightly staggered row at each bearing.
      for (const base of variants.filter(job => job.alignedRows && job.extra === 3)) {
        jobs.push({ ...base, extra: 2.25, protectJunctionManeuvers: true },
          { ...base, extra: 1.5, alignedRows: false, rowOffset: -.875, protectJunctionManeuvers: true });
      }
    }
  }
  const baselineCount = jobs.length;
  let attempted = baselineCount;
  let search: ParkingSearchSummary = { seed: PARKING_SEARCH_SEED, baseline: baselineCount, evaluated: 0, method: "enumerate", exhaustive: false };
  const dominantEdge = input.boundary.map((point, i, ring) => subtract(ring[(i + 1) % ring.length]!, point))
    .reduce((best, edge) => dot(edge, edge) > dot(best, best) ? edge : best);
  const referenceAngle = input.orientations?.find(Number.isFinite) ?? Math.atan2(dominantEdge[1], dominantEdge[0]) * 180 / Math.PI;
  const compare = (a: ParkingCandidate, b: ParkingCandidate) => compareCandidates(a, b, goals, referenceAngle, options.prioritizeParkingFunctions);
  const generated: ParkingCandidate[] = [];
  const jobByCandidate = new Map<ParkingCandidate, number>();
  const generate = (i: number, includeInterior: boolean) => {
    const { frame, layout, phase, extra, compact, alignedRows, adaptive = false, rowOffset = 0, protectJunctionManeuvers = false, curbClearance = false } = jobs[i]!;
    const plan = runCandidate(frame, rules, layout, palette, phase, extra, compact, alignedRows, `plan-${i + 1}`, adaptive, rowOffset,
      includeInterior || curbClearance, protectJunctionManeuvers, options.captureNetwork, curbClearance);
    if (!plan) return;
    if (rules.scene === "outdoor") plan.entrances = frame.input.entrances;
    if (genetic || ranges.length || options.captureNetwork || curbClearance) plan.recipe = { layoutId: layout.id, orientation: frame.angle, phase, aisleExtra: extra, rowOffset,
      compact, alignedRows, adaptive, protectJunctionManeuvers, ...(curbClearance && { curbClearance }) };
    return plan;
  };
  function materialize(candidate: ParkingCandidate) {
    if (rules.scene === "outdoor" && !candidate.interiorProtection) {
      candidate.interiorProtection = generate(jobByCandidate.get(candidate)!, true)?.interiorProtection;
    }
    return candidate;
  }
  const checkDetailedFit = (candidate: ParkingCandidate) => {
    if (!options.validateCandidate) return true;
    return options.validateCandidate(materialize(candidate));
  };
  function fitnessCandidate(candidate: ParkingCandidate | undefined) {
    if (candidate && candidate.diagnostics.every(issue => issue.severity !== "error" || issue.code === "parking_shortfall")
      && checkDetailedFit(candidate)) return candidate;
  }
  const filletScores = new WeakMap<ParkingCandidate, number>();
  function filletScore(candidate: ParkingCandidate) {
    if (!filletScores.has(candidate)) filletScores.set(candidate, options.interiorCoverage!(materialize(candidate)));
    return filletScores.get(candidate)!;
  }
  function compareFitness(first: ParkingCandidate, second: ParkingCandidate) {
    if (options.preferCompleteFillets && options.interiorCoverage) {
      const firstMisses = Object.values(first.metrics.shortfall).reduce((sum, deficit) => sum + deficit, 0);
      const secondMisses = Object.values(second.metrics.shortfall).reduce((sum, deficit) => sum + deficit, 0);
      const fillets = firstMisses - secondMisses || filletScore(second) - filletScore(first);
      if (fillets) return fillets;
    }
    return compare(first, second);
  }
  const budget = genetic && baselineCount ? PARKING_SEARCH_LIMIT : 0;
  const curbBudget = rules.scene === "outdoor" && options.planCurbClearance && baselineCount ? 8 : 0;
  const maximumAttempts = baselineCount + budget + curbBudget;
  const results: (ParkingCandidate | undefined)[] = [];
  const record = (i: number) => {
    const candidate = generate(i, false);
    if (candidate) {
      generated.push(candidate);
      jobByCandidate.set(candidate, i);
    }
    return candidate;
  };
  for (let i = 0; i < baselineCount; i++) {
    results.push(record(i));
    options.onProgress?.(i + 1, maximumAttempts);
  }
  if (budget) {
    const angleOptions = [...new Set(jobs.map(job => job.frame.angle))];
    const extraOptions = [...new Set([...jobs.map(job => job.extra), 0.75])];
    const phaseKey = ({ phase, rowOffset = 0 }: Pick<PlanningJob, "phase" | "rowOffset">) => `${phase}:${rowOffset}`;
    const modeKey = (job: PlanningJob) => [job.compact, job.alignedRows, job.adaptive, job.protectJunctionManeuvers].map(Boolean).join(":");
    const phaseOptions = [...new Map([...jobs.map(({ phase, rowOffset }) => ({ phase, rowOffset })),
      { phase: 0, rowOffset: 0.25 }, { phase: 0, rowOffset: -0.125 }].map(phase => [phaseKey(phase), phase])).values()];
    const modeOptions = [...new Map(jobs.map(job => [modeKey(job), job])).values()];
    const sizes = [layouts.length, angleOptions.length, extraOptions.length, phaseOptions.length, modeOptions.length, ...ranges.map(range => range.length)];
    const baseline: GenomeEvaluation<ParkingCandidate>[] = jobs.map((job, index) => ({
      genome: [layouts.indexOf(job.layout), angleOptions.indexOf(job.frame.angle), extraOptions.indexOf(job.extra),
        phaseOptions.findIndex(phase => phaseKey(phase) === phaseKey(job)), modeOptions.findIndex(mode => modeKey(mode) === modeKey(job)),
        ...baselinePositions],
      value: fitnessCandidate(results[index]),
    }));
    const baselineKey = baselinePositions.join(",");
    const gateFrames = new Map<string, Frame | undefined>([[baselineKey, normalized]]);
    const angleFrames = new Map<string, Frame | undefined>(jobs.map(job => [`${baselineKey}/${job.frame.angle}`, job.frame]));
    const frameAt = (positions: Genome, angle: number) => {
      const key = positions.join(","), angleKey = `${key}/${angle}`;
      if (angleFrames.has(angleKey)) return angleFrames.get(angleKey);
      const variant = { ...input, entrances: gatesAt(positions) };
      if (!gateFrames.has(key)) gateFrames.set(key, prepareInput(variant, rules, 0, palette, []));
      const base = gateFrames.get(key);
      const frame = base && (angle === 0 ? base : prepareInput(variant, rules, angle, palette, [], base.beltSource));
      angleFrames.set(angleKey, frame);
      return frame;
    };
    const outcome = exploreParkingGenomes({ sizes, baseline, budget, compare: compareFitness, evaluate(genome) {
      attempted++;
      options.onProgress?.(attempted, maximumAttempts);
      const [layoutIndex, angleIndex, widthIndex, phaseIndex, modeIndex, ...positions] = genome;
      const frame = frameAt(positions, angleOptions[angleIndex!]!);
      if (!frame) return;
      const mode = modeOptions[modeIndex!]!;
      jobs.push({ frame, layout: layouts[layoutIndex!]!, extra: extraOptions[widthIndex!]!, ...phaseOptions[phaseIndex!]!,
        compact: mode.compact, alignedRows: mode.alignedRows, adaptive: mode.adaptive,
        protectJunctionManeuvers: mode.protectJunctionManeuvers });
      return fitnessCandidate(record(jobs.length - 1));
    } });
    search = outcome.summary;
  }
  if (curbBudget) {
    const ranked = generated.filter(plan => plan.diagnostics.every(issue => issue.severity !== "error" || issue.code === "parking_shortfall"))
      .sort((a, b) => b.metrics.total - a.metrics.total || compare(a, b));
    const seen = new Set<string>();
    const seeds = [...ranked.slice(0, 4), ...ranked.filter(plan => jobs[jobByCandidate.get(plan)!]!.protectJunctionManeuvers).slice(0, 4)]
      .flatMap(plan => {
        const signature = physicalSignature(plan, true);
        if (seen.has(signature)) return [];
        seen.add(signature);
        return [jobs[jobByCandidate.get(plan)!]!];
      }).slice(0, 4);
    const variants = [...seeds, ...seeds.flatMap(job => [{ ...job, extra: job.extra + .5 },
      { ...job, phase: 0, rowOffset: (job.rowOffset ?? 0) + .03125 }])].slice(0, curbBudget);
    for (const job of variants) {
      jobs.push({ ...job, curbClearance: true });
      attempted++;
      record(jobs.length - 1);
      options.onProgress?.(attempted, maximumAttempts);
    }
  }
  if (attempted < maximumAttempts) options.onProgress?.(attempted, attempted);
  generated.sort(compare);
  const quotas = Object.entries(goals.vehicles ?? {}).filter(([, count]) => count > 0);
  const sameTarget = quotas.length === 1 && quotas[0]?.[1] === goals.total ? quotas[0][0] : undefined;
  const hasErrors = (candidate: ParkingCandidate) => candidate.diagnostics.some(item => item.severity === "error");
  const totalOnlyDeficit = (candidate: ParkingCandidate) => candidate.metrics.total > 0 && Boolean(candidate.metrics.shortfall.total)
    && Object.keys(candidate.metrics.shortfall).every(key => key === "total" || key === sameTarget)
    && candidate.diagnostics.every(issue => issue.severity !== "error" || issue.code === "parking_shortfall");
  function markTotalDeficit(candidate: ParkingCandidate) {
    if (!candidate.diagnostics.some(issue => issue.code === "parking_shortfall")) return;
    candidate.diagnostics = candidate.diagnostics.filter(issue => issue.code !== "parking_shortfall");
    candidate.diagnostics.push(DIAGNOSTIC("total_shortfall_preview",
      `目标 ${goals.total} 位，本方案 ${candidate.metrics.total} 位，少 ${candidate.metrics.shortfall.total} 位。`, "warning"));
  }
  function baselineValidated(candidate: ParkingCandidate) {
    return jobByCandidate.get(candidate)! < baselineCount && checkDetailedFit(candidate)
      && (!options.interiorCoverage || filletScore(candidate) >= 0);
  }
  const baselinePool = genetic || ranges.length ? generated.filter(candidate => jobByCandidate.get(candidate)! < baselineCount
    && (!hasErrors(candidate) || totalOnlyDeficit(candidate))) : [];
  if (options.preferCompleteFillets && options.interiorCoverage) baselinePool.sort(compareFitness);
  const eligibleBaseline = baselinePool.find(baselineValidated);
  if (eligibleBaseline) {
    const { total, shortfall, circulation } = eligibleBaseline.metrics;
    search.baselineBest = { candidateId: eligibleBaseline.id, total, shortfallTotal: shortfall.total ?? 0,
      averageAccessMeters: circulation?.averageAccessMeters, maxAccessMeters: circulation?.maxAccessMeters,
      reviewOnly: Boolean(shortfall.total) };
  }
  let best = generated.filter(candidate => !hasErrors(candidate));
  if (options.validateCandidate && !best.some(checkDetailedFit)) best = [];
  if (!best.length && options.capacityPreview && goals.total !== undefined) {
    best = generated.filter(totalOnlyDeficit);
    if (options.validateCandidate && !best.some(checkDetailedFit)) best = [];
    if (best.length) {
      best.forEach(markTotalDeficit);
      diagnostics.push(DIAGNOSTIC("preview_capacity_shortfall", `没有找到满足 ${goals.total} 位目标的布局，以下展示其余校验通过的备选。`, "warning"));
    }
  }
  if (!best.length) {
    const closest = generated[0];
    if (closest) diagnostics.push(...closest.diagnostics);
    else diagnostics.push(DIAGNOSTIC("no_layout", normalized.site.perimeterGreen.length
      ? `预留 ${normalized.input.greenWidth} m 周界绿带后，剩余空间未找到同时满足出入口连通、车辆转弯和泊位净距的布局。请核对场地尺寸、开口和禁布区。`
      : "未找到可连接出入口并满足转弯、净距和避让条件的排布。请检查出入口、柱网和禁布区。"));
    return { candidates: [], diagnostics, attempted, search };
  }
  const candidates: ParkingCandidate[] = [];
  const max = Math.max(1, Math.min(3, options.maxCandidates ?? 3));
  const primary = best[0]!;
  const designedGreen = normalized.input.green;
  const capacity = best.reduce((a, b) => b.metrics.total > a.metrics.total ? b : a);
  // With a capacity target, compare planting trade-offs among similarly productive layouts.
  const greenPool = goals.priority === "capacity" || (goals.total !== undefined && goals.priority !== "green")
    ? best.filter(plan => plan.metrics.total >= capacity.metrics.total * 0.9) : best;
  const green = greenPool.reduce((a, b) => b.metrics.greenArea > a.metrics.greenArea ? b : a);
  const alternative = designedGreen && goals.priority !== "green" && goals.priority !== "circulation" ? green : capacity;
  const mixed = greenPool.find(plan => new Set(plan.features.filter(feature => feature.kind === "stall" && feature.layoutId)
    .map(feature => feature.layoutId)).size > 1);
  const seen = new Set<string>();
  const signatures = new WeakMap<ParkingCandidate, string>();
  function signatureOf(candidate: ParkingCandidate) {
    const existing = signatures.get(candidate);
    if (existing !== undefined) return existing;
    const signature = physicalSignature(candidate, genetic || ranges.length > 0);
    signatures.set(candidate, signature);
    return signature;
  }
  const isProtectionTrial = (candidate: ParkingCandidate) => jobs[jobByCandidate.get(candidate)!]!.protectJunctionManeuvers;
  for (const candidate of [primary, alternative, ...(mixed ? [mixed] : []), ...best]) {
    if (candidates.length >= max) break;
    const signature = signatureOf(candidate);
    if (seen.has(signature) || !checkDetailedFit(candidate)) continue;
    seen.add(signature);
    materialize(candidate);
    candidates.push(candidate);
  }
  // Compare rounded layouts of comparable capacity. Large sites retain their bounded shortlist.
  if (options.interiorCoverage && candidates.length) {
    const score = (plan: ParkingCandidate) => options.interiorCoverage!(materialize(plan));
    let winner = candidates[0]!, coverage = score(winner);
    if (coverage < 1) {
      const pool = [...new Set([...candidates, ...best.filter(isProtectionTrial),
        ...best.filter(plan => plan.metrics.total >= capacity.metrics.total * .9)])];
      const limit = capacity.metrics.total <= 250 ? 9 : candidates.length;
      const checked = new Set<string>([signatureOf(winner)]);
      for (const contender of pool) {
        if (checked.size >= limit || coverage >= 1) break;
        if (contender.metrics.total < capacity.metrics.total * .9) continue;
        const signature = signatureOf(contender);
        if (checked.has(signature)) continue;
        checked.add(signature);
        const next = score(contender);
        if (next > coverage || (next === coverage && contender.metrics.total > winner.metrics.total)) {
          winner = contender;
          coverage = next;
        }
      }
      if (!candidates.includes(winner)) candidates.splice(Math.max(0, candidates.length - 1), 1, winner);
      if (goals.priority === "capacity" || !goals.priority) {
        candidates.splice(candidates.indexOf(winner), 1);
        candidates.unshift(winner);
      }
    }
    // Keep a fully resolved alternative even when it costs more stalls than the
    // capacity shortlist allows. These variants were already solved and sorted.
    if (coverage < 1 && (max > 1 || options.preferCompleteFillets)) {
      const complete = best.filter(isProtectionTrial)
        .sort((a, b) => b.metrics.total - a.metrics.total).find(plan => score(plan) === 1);
      if (complete && !candidates.includes(complete)) {
        if (candidates.length === max) candidates.pop();
        candidates.push(complete);
      }
    }
    if (options.preferCompleteFillets) {
      candidates.sort((a, b) => score(b) - score(a) || b.metrics.total - a.metrics.total);
    }
  }
  if (search.evaluated > 0 && max > 1) {
    const baseline = eligibleBaseline && best.includes(eligibleBaseline) ? eligibleBaseline : best.find(baselineValidated);
    if (baseline && !candidates.some(candidate => signatureOf(candidate) === signatureOf(baseline))) {
      if (candidates.length === max) {
        let discard = candidates.length - 1;
        if (discard > 1 && options.interiorCoverage && filletScore(candidates[discard]!) === 1
          && filletScore(candidates[discard - 1]!) !== 1) discard--;
        candidates.splice(discard, 1);
      }
      candidates.push(materialize(baseline));
    }
  }
  if (options.interiorComparison && max > 1 && candidates.length) {
    const measure = options.interiorComparison;
    const compared = new Set<string>();
    function assess(pool: ParkingCandidate[], limit: number) {
      const checked: { plan: ParkingCandidate; unresolved: number; rounded: number }[] = [];
      let attempts = 0;
      for (const plan of pool) {
        if (attempts >= limit) break;
        const signature = signatureOf(plan);
        if (compared.has(signature)) continue;
        compared.add(signature);
        attempts++;
        const report = measure(materialize(plan));
        if (report) checked.push({ plan, ...report });
      }
      return checked;
    }
    const plannedCurbs = (plan: ParkingCandidate) => Boolean(plan.recipe?.curbClearance) || isProtectionTrial(plan);
    const topCapacity = best.filter(plan => plan.metrics.total === capacity.metrics.total);
    const equalCapacity = assess([...candidates.filter(plan => plan.metrics.total === capacity.metrics.total),
      ...topCapacity.filter(plannedCurbs), ...topCapacity], 8);
    equalCapacity.sort((a, b) => a.unresolved - b.unresolved || b.rounded - a.rounded);
    const keepCapacity = equalCapacity[0];
    if (keepCapacity) {
      const bestCurbs = keepCapacity.unresolved > 0 ? (() => {
        const lowerCapacity = generated.filter(plan => plan.metrics.total > 0 && plan.metrics.total < keepCapacity.plan.metrics.total
          && (!hasErrors(plan) || totalOnlyDeficit(plan)));
        lowerCapacity.sort((a, b) => b.metrics.total - a.metrics.total);
        // Retain a few slots for a fresh layout that set aside curb space before packing bays.
        const assessed = [...assess(lowerCapacity.filter(plannedCurbs), 9), ...assess(lowerCapacity, 6)];
        return assessed.filter(({ rounded, unresolved }) => rounded > 0 && unresolved < keepCapacity.unresolved)
          .sort((a, b) => a.unresolved - b.unresolved || b.plan.metrics.total - a.plan.metrics.total || b.rounded - a.rounded)[0];
      })() : undefined;
      const first = candidates[0]!;
      const preserveFirst = (!bestCurbs || max > 2) && !options.prioritizeParkingFunctions
        && !options.preferCompleteFillets && goals.priority && goals.priority !== "capacity";
      const shortlist = [...(preserveFirst ? [first] : []), keepCapacity.plan, ...candidates];
      if (bestCurbs) {
        const { plan } = bestCurbs;
        markTotalDeficit(plan);
        keepCapacity.plan.comparisonRole = "capacity";
        plan.comparisonRole = "internal-curbs";
        if (options.preferCompleteFillets && !options.prioritizeParkingFunctions && !plan.metrics.shortfall.total) shortlist.unshift(plan);
        else shortlist.splice(preserveFirst ? 2 : 1, 0, plan);
      }
      const kept = new Set<string>();
      candidates.splice(0, candidates.length, ...shortlist.filter(plan => {
        const signature = signatureOf(plan);
        if (kept.has(signature)) return false;
        kept.add(signature);
        return true;
      }).slice(0, max));
    }
  }
  return { candidates, diagnostics, attempted, search };
}
