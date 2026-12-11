import { calculateAccessibleTarget, calculateChargingTargets, resolveRules, vehicleClasses,
  type ParkingRuleInput, type ResolvedParkingRules, type VehicleClass } from "./catalog.js";
import { generateParkingPlans, type ParkingCandidate, type ParkingDiagnostic, type ParkingEntrance, type ParkingGoals,
  type ParkingInput, type ParkingMetrics, type ParkingMovementGraph, type ParkingOptions, type ParkingResult } from "./engine.js";
import { EPSILON, RingIndex, add, cleanRing, containsRing, corridor, cross, distance, dot, left, locate, normalize,
  pointSegmentDistance, scale, signedArea, subtract, type Point, type Ring } from "./geometry.js";
import { routeDistances } from "./routing.js";
import { exploreParkingGenomes, PARKING_SEARCH_SEED } from "./genetic.js";
import { analyzeParkingTopology } from "./topology.js";

export type UndergroundLevel = {
  floor: number;
  input: ParkingInput;
  fireCompartments?: Ring[];
  fireCompartmentMaxArea?: number;
  evacuationPaths?: Point[][];
  evacuationExits?: Point[];
  evacuationMaxDistanceMeters?: number;
};
export type RampPortal = { floor: number; center: Point; approach?: Point };
export type UndergroundRampLink = {
  id: string;
  from: RampPortal;
  to: RampPortal;
  direction: "both" | "fromTo" | "toFrom";
  clearWidth: number;
  clearHeight: number;
  slopePercent: number;
  shape: "straight" | "curved";
  minInnerRadius?: number;
  bufferLength?: number;
  exitBufferLength?: number;
  lengthMeters?: number;
  path?: Point[];
  footprints?: { floor: number; polygon: Ring }[];
};
export type MultilevelParkingInput = {
  levels: UndergroundLevel[];
  rampLinks: UndergroundRampLink[];
  goals?: ParkingGoals;
  chargingContext?: ParkingInput["chargingContext"];
};
export type MultilevelCandidate = ParkingCandidate & {
  floors: { floor: number; metrics: ParkingMetrics; recipe?: ParkingCandidate["recipe"]; requested?: ParkingGoals }[];
};
export type MultilevelParkingResult = Omit<ParkingResult, "candidates"> & { candidates: MultilevelCandidate[] };

type PreparedLevel = UndergroundLevel & { rules: ResolvedParkingRules; portals: ParkingEntrance[]; footprints: Ring[] };
type Link = { id: string; fromFloor: number; toFloor: number; fromGate: string; toGate: string; meters: number; width: number };
type Topology = { levels: PreparedLevel[]; links: Link[]; diagnostics: ParkingDiagnostic[]; design: VehicleClass[] };
type FloorPlan = { level: PreparedLevel; plan: ParkingCandidate; requested?: ParkingGoals };
type QuotaMetric = "accessible" | "chargingReady" | "chargingInstalled" | "chargingFast" | "chargingDirectBuild";
const QUOTAS: QuotaMetric[] = ["accessible", "chargingFast", "chargingInstalled", "chargingDirectBuild", "chargingReady"];
const PORTAL_TOLERANCE = 0.025;

function issue(code: string, message: string, severity: ParkingDiagnostic["severity"] = "error", featureIds?: string[]): ParkingDiagnostic {
  return { code, message, severity, ...(featureIds && { featureIds }) };
}

function floorName(floor: number) {
  return floor < 0 ? `B${-floor}` : `F${floor}`;
}

function makePortal(port: RampPortal, level: PreparedLevel, width: number, id: string, direction: ParkingEntrance["direction"]): ParkingEntrance | undefined {
  const { center, approach } = port;
  if (!center.every(Number.isFinite)) return;
  const boundary = level.input.boundary;
  const interior = locate(center, boundary) > 0
    && boundary.every((a, i) => pointSegmentDistance(center, a, boundary[(i + 1) % boundary.length]!) > PORTAL_TOLERANCE);
  if (interior) {
    if (!approach?.every(Number.isFinite) || locate(approach, boundary) <= 0 || distance(center, approach) < PORTAL_TOLERANCE) return;
    const inward = normalize(subtract(approach, center)), transverse = scale(left(inward), width / 2);
    const start = add(center, transverse), end = subtract(center, transverse);
    const landed = level.footprints.some(polygon => polygon.some((a, i) => {
      const b = polygon[(i + 1) % polygon.length]!;
      return [start, center, end].every(point => pointSegmentDistance(point, a, b) <= PORTAL_TOLERANCE)
        && locate(add(center, scale(inward, PORTAL_TOLERANCE * 2)), polygon) < 0;
    }));
    if (landed) return { id, direction, portal: true, inward, start, end };
    return;
  }
  for (const [i, a] of boundary.entries()) {
    const b = boundary[(i + 1) % boundary.length]!;
    if (pointSegmentDistance(center, a, b) > PORTAL_TOLERANCE) continue;
    const axis = normalize(subtract(b, a)), position = dot(subtract(center, a), axis);
    if (position < width / 2 - EPSILON || position + width / 2 > distance(a, b) + EPSILON) continue;
    if (approach && dot(subtract(approach, center), left(axis)) <= 0) continue;
    return { id, direction, portal: true, start: add(a, scale(axis, position - width / 2)), end: add(a, scale(axis, position + width / 2)) };
  }
}

function sharedOpening(a: ParkingEntrance, b: ParkingEntrance) {
  const va = subtract(a.end, a.start), vb = subtract(b.end, b.start), delta = subtract(b.start, a.start);
  const determinant = cross(va, vb);
  if (Math.abs(determinant) > EPSILON) {
    const alongA = cross(delta, vb) / determinant, alongB = cross(delta, va) / determinant;
    return alongA > EPSILON && alongA < 1 - EPSILON && alongB > EPSILON && alongB < 1 - EPSILON;
  }
  const axis = normalize(subtract(a.end, a.start));
  if (Math.abs(cross(axis, subtract(b.start, a.start))) > PORTAL_TOLERANCE
    || Math.abs(cross(axis, subtract(b.end, a.start))) > PORTAL_TOLERANCE) return false;
  const u = dot(subtract(b.start, a.start), axis), v = dot(subtract(b.end, a.start), axis);
  return Math.min(distance(a.start, a.end), Math.max(u, v)) > Math.max(0, Math.min(u, v)) + EPSILON;
}

function checkRamp(link: UndergroundRampLink, rules: ResolvedParkingRules, design: VehicleClass[]) {
  const failures: ParkingDiagnostic[] = [];
  const fail = (code: string, message: string) => failures.push(issue(code, `坡道 ${link.id} ${message}`, "error", [link.id]));
  const curved = link.shape === "curved", twoWay = link.direction === "both";
  const widthKey = curved ? (twoWay ? "curvedTwoWay" : "curvedOneWay") : (twoWay ? "straightTwoWay" : "straightOneWay");
  const slopeKey = curved ? "maxCurvedSlope" : "maxStraightSlope";
  const bufferKey = curved ? "curvedBufferLength" : "straightBufferLength";
  const width = Math.max(...design.map(klass => rules.ramp[klass][widthKey]));
  const height = Math.max(...design.map(klass => rules.vehicles[klass].clearHeight));
  const maxSlope = Math.min(...design.map(klass => rules.ramp[klass][slopeKey]));
  const threshold = Math.min(...design.map(klass => rules.ramp[klass].minThresholdSlope));
  const buffer = Math.max(...design.map(klass => rules.ramp[klass][bufferKey]));
  if (!Number.isFinite(link.clearWidth) || link.clearWidth + EPSILON < width) fail("ramp_width", `净宽不足 ${width} m。`);
  if (!Number.isFinite(link.clearHeight) || link.clearHeight + EPSILON < height) fail("ramp_height", `净高不足 ${height} m。`);
  if (!Number.isFinite(link.slopePercent) || link.slopePercent < 0 || link.slopePercent > maxSlope + EPSILON) fail("ramp_slope", `纵坡须在 0% 至 ${maxSlope}% 内。`);
  if (link.slopePercent > threshold + EPSILON && ![link.bufferLength, link.exitBufferLength ?? link.bufferLength]
    .every(value => value !== undefined && value + EPSILON >= buffer)) fail("ramp_transition", `两端缓坡段均须达到 ${buffer} m。`);
  let planLength = 0, turn = 0;
  const path = link.path;
  if (path) {
    if (path.length < 2 || path.some((point, i) => !point.every(Number.isFinite) || (i > 0 && distance(point, path[i - 1]!) < EPSILON))) {
      fail("ramp_geometry", "中心线无效。");
    } else {
      for (let i = 1; i < path.length; i++) {
        const vector = subtract(path[i]!, path[i - 1]!);
        planLength += distance(path[i]!, path[i - 1]!);
        if (i + 1 < path.length) {
          const following = subtract(path[i + 1]!, path[i]!);
          turn += Math.abs(Math.atan2(cross(vector, following), dot(vector, following))) * 180 / Math.PI;
        }
      }
      if (!curved && turn > 0.1) fail("ramp_shape", "标为直线坡道，但中心线含转折。");
      if (curved && turn <= 0.1) fail("ramp_shape", "标为曲线坡道，但中心线没有可测的转折。");
    }
  }
  if (curved) {
    const turnClass = !planLength || turn >= 180 ? "atLeast180" : turn > 90 ? "under180" : "upTo90";
    const minimum = Math.max(...design.map(klass => rules.ramp[klass].minCurvedInnerRadius?.[turnClass] ?? 0));
    if (link.minInnerRadius == null || !Number.isFinite(link.minInnerRadius) || link.minInnerRadius + EPSILON < minimum) {
      fail("ramp_radius", `曲线坡道内缘回转半径须达到 ${minimum} m。`);
    }
  }
  const meters = link.lengthMeters ?? Math.hypot(planLength, planLength * link.slopePercent / 100);
  if (!Number.isFinite(meters) || meters <= EPSILON || (planLength && meters + PORTAL_TOLERANCE < planLength)) {
    fail("ramp_length", "须提供有效的实测长度或中心线，实测长度不得短于平面中心线。");
  }
  if ((link.bufferLength ?? 0) + (link.exitBufferLength ?? link.bufferLength ?? 0) > meters + EPSILON) {
    fail("ramp_transition", "两端缓坡段的合计长度超过坡道长度。");
  }
  return { failures, meters };
}

function prepareMultilevel(input: MultilevelParkingInput, project: ParkingRuleInput): Topology {
  const diagnostics: ParkingDiagnostic[] = [], links: Link[] = [], levels: PreparedLevel[] = [];
  const design = vehicleClasses.filter(klass => (input.goals?.vehicles?.[klass] ?? 0) > 0
    || input.levels.some(({ input }) => (input.goals?.vehicles?.[klass] ?? 0) > 0
      || [...(input.fixedStalls ?? []), ...(input.specialStalls ?? [])].some(stall => stall.vehicle === klass)));
  if (!design.length) design.push("small");
  if (project.scene !== "underground" || input.levels.length < 2) {
    diagnostics.push(issue("multilevel_scope", "请指定至少两个地下楼层及层间坡道。"));
    return { levels, links, diagnostics, design };
  }
  const floors = new Map<number, PreparedLevel>();
  for (const level of input.levels) {
    const boundary = cleanRing(level.input.boundary);
    if (!Number.isInteger(level.floor) || floors.has(level.floor) || !boundary) {
      diagnostics.push(issue("floor_boundary", `${floorName(level.floor)} 楼层编号不唯一或边界无效。`));
      continue;
    }
    const prepared = { ...level, input: { ...level.input, boundary, floor: level.floor }, rules: resolveRules({ ...project, floor: level.floor }),
      portals: [], footprints: [] };
    floors.set(level.floor, prepared);
    levels.push(prepared);
  }
  const ids = new Set<string>();
  for (const ramp of input.rampLinks) {
    const from = floors.get(ramp.from.floor), to = floors.get(ramp.to.floor);
    if (!from || !to || from === to || !ramp.id || ids.has(ramp.id)) {
      diagnostics.push(issue("ramp_floors", `坡道 ${ramp.id} 须配对两个不同的已确认楼层，且编号须唯一。`, "error", [ramp.id]));
      continue;
    }
    ids.add(ramp.id);
    const { failures, meters } = checkRamp(ramp, from.rules, design);
    diagnostics.push(...failures);
    if (failures.length) continue;
    for (const footprint of ramp.footprints ?? []) {
      const level = footprint.floor === from.floor ? from : footprint.floor === to.floor ? to : undefined;
      const polygon = cleanRing(footprint.polygon);
      const reserved = level && new RingIndex([...(level.input.obstacles ?? []), ...(level.input.columns ?? []),
        ...(level.input.protectedCirculation ?? []), ...level.footprints,
        ...[...(level.input.fixedStalls ?? []), ...(level.input.specialStalls ?? [])].map(stall => stall.polygon)]);
      if (!level || !polygon || !containsRing(level.input.boundary, polygon) || reserved?.overlaps(polygon)) {
        diagnostics.push(issue("ramp_footprint", `坡道 ${ramp.id} 在 ${floorName(footprint.floor)} 的轮廓越界或与保留图元重叠。`, "error", [ramp.id]));
      } else level.footprints.push(polygon);
    }
    const fromGate = makePortal(ramp.from, from, ramp.clearWidth, `ramp:${ramp.id}:from`,
      ramp.direction === "both" ? "both" : ramp.direction === "fromTo" ? "exit" : "entry");
    const toGate = makePortal(ramp.to, to, ramp.clearWidth, `ramp:${ramp.id}:to`,
      ramp.direction === "both" ? "both" : ramp.direction === "fromTo" ? "entry" : "exit");
    if (!fromGate || !toGate) {
      diagnostics.push(issue("ramp_portal", `坡道 ${ramp.id} 的接口无法放入已确认楼层。场内接口需提供坡道轮廓和朝向本层通道的参考点。`, "error", [ramp.id]));
      continue;
    }
    if ([...from.portals, ...from.input.entrances].some(port => sharedOpening(port, fromGate))
      || [...to.portals, ...to.input.entrances].some(port => sharedOpening(port, toGate))) {
      diagnostics.push(issue("ramp_portal_overlap", `坡道 ${ramp.id} 的接口与其他开口重叠。`, "error", [ramp.id]));
      continue;
    }
    from.portals.push(fromGate);
    to.portals.push(toGate);
    const base = { id: ramp.id, meters, width: ramp.clearWidth };
    if (ramp.direction !== "toFrom") links.push({ ...base, fromFloor: from.floor, toFloor: to.floor, fromGate: fromGate.id, toGate: toGate.id });
    if (ramp.direction !== "fromTo") links.push({ ...base, fromFloor: to.floor, toFloor: from.floor, fromGate: toGate.id, toGate: fromGate.id });
  }
  const gates = levels.flatMap(level => level.input.entrances);
  if (!gates.some(gate => gate.direction !== "exit") || !gates.some(gate => gate.direction !== "entry")) {
    diagnostics.push(issue("project_entrance_required", "多层车库至少需要一个真实对外入口和一个真实对外出口，可为同一个双向开口。"));
  }
  if (!links.length || levels.some(level => !level.portals.length)) {
    diagnostics.push(issue("floor_connections", "每个参与联合排布的地下楼层都须有至少一条已确认的层间坡道。"));
  }
  function reachableFloors(inbound: boolean) {
    const queue = levels.filter(({ input }) => input.entrances.some(gate => gate.direction !== (inbound ? "exit" : "entry")))
      .map(level => level.floor);
    const seen = new Set(queue);
    for (let i = 0; i < queue.length; i++) for (const link of links) {
      const previous = inbound ? link.fromFloor : link.toFloor;
      const next = inbound ? link.toFloor : link.fromFloor;
      if (previous !== queue[i] || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
    return seen;
  }
  const fromEntrance = reachableFloors(true), toExit = reachableFloors(false);
  const trapped = levels.filter(({ floor }) => !fromEntrance.has(floor) || !toExit.has(floor)).map(level => floorName(level.floor));
  if (trapped.length) diagnostics.push(issue("ramp_direction_unreachable",
    `${trapped.join("、")} 按指定坡道方向无法同时接通真实对外入口和出口。`));
  return { levels, links, diagnostics, design };
}

function fireReview(level: PreparedLevel, plan: ParkingCandidate) {
  const floor = floorName(level.floor), diagnostics: ParkingDiagnostic[] = [];
  const stalls = plan.features.filter(feature => feature.kind === "stall");
  const rooms = new RingIndex();
  const compartments = (level.fireCompartments ?? []).flatMap(raw => {
    const ring = cleanRing(raw);
    if (!ring || !containsRing(level.input.boundary, ring) || rooms.overlaps(ring)) {
      diagnostics.push(issue("fire_compartment_geometry", `${floor} 防火分区轮廓无效、重叠或越界。`));
      return [];
    }
    rooms.add(ring);
    if (level.fireCompartmentMaxArea !== undefined && Math.abs(signedArea(ring)) > level.fireCompartmentMaxArea + EPSILON) {
      diagnostics.push(issue("fire_compartment_area", `${floor} 防火分区面积超过项目提供的 ${level.fireCompartmentMaxArea} m²。`));
    }
    return [ring];
  });
  if (!compartments.length) diagnostics.push(issue("fire_compartment_review", `${floor} 待提供防火分区轮廓。`, "warning"));
  else {
    for (const { polygon, id } of stalls) {
      if (!compartments.some(ring => containsRing(ring, polygon))) {
        diagnostics.push(issue("fire_compartment_stall", `${floor} 车位 ${id} 跨越已给出的防火分区边界或落在其外。`, "error", [id]));
      }
    }
    if (level.fireCompartmentMaxArea === undefined) diagnostics.push(issue("fire_compartment_limit_review",
      `${floor} 已核对防火分区归属，面积限值待专项复核。`, "warning"));
  }

  if (!level.evacuationPaths?.length || !level.evacuationExits?.length) {
    diagnostics.push(issue("evacuation_review", `${floor} 待提供疏散路线和安全出口，未核算疏散距离。`, "warning"));
    return diagnostics;
  }
  const forbidden = new RingIndex([...(level.input.obstacles ?? []), ...(level.input.columns ?? []),
    ...level.footprints, ...stalls.map(stall => stall.polygon)]);
  const segments = level.evacuationPaths.flatMap(path => path.slice(1).map((b, i) => ({ a: path[i]!, b })));
  for (const { a, b } of segments) {
    const size = distance(a, b);
    if (size <= EPSILON || !Number.isFinite(size)) {
      diagnostics.push(issue("evacuation_geometry", `${floor} 提供的疏散路线存在无效线段。`));
      continue;
    }
    const shift = scale(normalize(subtract(b, a)), Math.min(0.005, size / 4));
    const strip = corridor(add(a, shift), subtract(b, shift), 0.001);
    if (locate(a, level.input.boundary) < 0 || locate(b, level.input.boundary) < 0
      || !containsRing(level.input.boundary, strip) || forbidden.overlaps(strip)) {
      diagnostics.push(issue("evacuation_obstructed", `${floor} 提供的疏散路线越界，或与柱、禁布区、坡道或车位冲突。`));
    }
  }
  if (!segments.length || diagnostics.some(entry => entry.code.startsWith("evacuation_") && entry.severity === "error")) return diagnostics;
  const nodes: Point[] = [], keys = new Map<string, number>();
  function addNode(point: Point) {
    const key = point.map(value => Math.round(value / EPSILON)).join(":");
    let id = keys.get(key);
    if (id === undefined) {
      id = nodes.length;
      nodes.push(point);
      keys.set(key, id);
    }
    return id;
  }
  for (const { a, b } of segments) { addNode(a); addNode(b); }
  const exitIds = level.evacuationExits.map(addNode);
  // Permit separately drawn route lines to meet at graph vertices, including
  // proper interior intersections. Explicit CAD route geometry defines connectivity.
  for (const [i, { a, b }] of segments.entries()) {
    const axis = subtract(b, a);
    for (let j = i + 1; j < segments.length; j++) {
      const second = segments[j]!;
      const sweep = subtract(second.b, second.a), determinant = cross(axis, sweep);
      if (Math.abs(determinant) <= EPSILON) continue;
      const delta = subtract(second.a, a), t = cross(delta, sweep) / determinant, u = cross(delta, axis) / determinant;
      if (t > EPSILON && t < 1 - EPSILON && u > EPSILON && u < 1 - EPSILON) addNode(add(a, scale(axis, t)));
    }
  }
  const next = nodes.map((): { to: number; meters: number }[] => []);
  for (const { a, b } of segments) {
    const along = normalize(subtract(b, a));
    const ordered = nodes.map((point, id) => ({ id, point })).filter(({ point }) => pointSegmentDistance(point, a, b) <= EPSILON * 2)
      .sort((p, q) => dot(subtract(p.point, q.point), along));
    for (let i = 1; i < ordered.length; i++) {
      const { id: from, point: p } = ordered[i - 1]!, { id: to, point: q } = ordered[i]!;
      const meters = distance(p, q);
      next[from]!.push({ to, meters });
      next[to]!.push({ to: from, meters });
    }
  }
  if (exitIds.some(id => !next[id]!.length)) diagnostics.push(issue("evacuation_exit_disconnected", `${floor} 有安全出口没有接入所给疏散路线。`));
  // Reuse segment-state Dijkstra with a synthetic zero-length source edge for each exit.
  const moves: { id: number }[][] = [], lengths: number[] = [], outgoing = nodes.map((): number[] => []);
  const arrivals = nodes.map((): number[] => []);
  for (const [from, adjacent] of next.entries()) {
    for (const { to, meters } of adjacent) {
      const id = lengths.push(meters) - 1;
      outgoing[from]!.push(id);
      arrivals[to]!.push(id);
    }
  }
  for (const [node, incoming] of arrivals.entries()) for (const edge of incoming) moves[edge] = outgoing[node]!.map(id => ({ id }));
  const seeds = exitIds.map(node => {
    const id = lengths.push(0) - 1;
    arrivals[node]!.push(id);
    moves[id] = outgoing[node]!.map(id => ({ id }));
    return id;
  });
  const routed = routeDistances(seeds, moves, new Set(lengths.keys()), lengths);
  const nearestExit = arrivals.map(incoming => Math.min(...incoming.map(id => routed[id]!)));
  // Along a walkway segment, the nearest route is the shorter trip via either endpoint.
  // Its maximum can occur between two regularly routed vertices.
  const farthest = next.reduce((maximum, adjacent, from) => adjacent.reduce((max, { to, meters }) =>
    Math.max(max, (nearestExit[from]! + nearestExit[to]! + meters) / 2), maximum), Math.max(...nearestExit));
  if (!Number.isFinite(farthest)) diagnostics.push(issue("evacuation_disconnected", `${floor} 所给疏散路线中有路段无法通往安全出口。`));
  else if (level.evacuationMaxDistanceMeters === undefined) diagnostics.push(issue("evacuation_distance_review",
    `${floor} 所给疏散路线至最近安全出口的最长距离为 ${farthest.toFixed(1)} m，限值待专项复核。`, "warning"));
  else if (farthest > level.evacuationMaxDistanceMeters + EPSILON) diagnostics.push(issue("evacuation_distance",
    `${floor} 所给疏散路线最长 ${farthest.toFixed(1)} m，超过项目提供的 ${level.evacuationMaxDistanceMeters} m。`));
  return diagnostics;
}

function combineNetworks(plans: FloorPlan[], connections: Link[]) {
  const nodes: Point[] = [];
  const edges: (ParkingMovementGraph["edges"][number] & { lengthMeters?: number })[] = [];
  const next: ParkingMovementGraph["next"] = [], previous: { id: number }[][] = [];
  const lengths: number[] = [], active = new Set<number>();
  const ramps = new Map<string, number>();
  const connectedRamps: number[] = [];
  const exteriorEntries: number[] = [], exteriorExits: number[] = [];
  const levels = new Map<number, { ids: number[]; stalls: ParkingMovementGraph["stalls"] }>();
  const addEdge = (edge: typeof edges[number], meters: number, retained: boolean) => {
    const id = edges.push(edge) - 1;
    lengths.push(meters);
    next.push([]);
    previous.push([]);
    if (retained) active.add(id);
    return id;
  };
  function connect(from: number, to: number, reverse?: boolean) {
    next[from]!.push({ id: to, reverse });
    previous[to]!.push({ id: from });
  }
  for (const { level, plan } of plans) {
    const graph = plan.network;
    if (!graph) return;
    const fromNode = nodes.length, fromEdge = edges.length;
    const portalIds = new Set(level.portals.map(portal => portal.id));
    const retained = new Set(graph.active);
    const ids: number[] = [];
    nodes.push(...graph.nodes);
    for (const [index, edge] of graph.edges.entries()) {
      const atPortal = edge.gateId !== undefined && portalIds.has(edge.gateId);
      const accepted = retained.has(index);
      const id = addEdge({ ...edge, from: edge.from + fromNode, to: edge.to + fromNode,
        entrance: !atPortal && edge.entrance, exit: !atPortal && edge.exit },
      distance(graph.nodes[edge.from]!, graph.nodes[edge.to]!), accepted);
      if (!accepted) continue;
      ids.push(id);
      if (atPortal) {
        if (edge.entrance) ramps.set(`${level.floor}:${edge.gateId}:entry`, id);
        if (edge.exit) ramps.set(`${level.floor}:${edge.gateId}:exit`, id);
      } else {
        if (edge.entrance) exteriorEntries.push(id);
        if (edge.exit) exteriorExits.push(id);
      }
    }
    for (const index of graph.active) for (const move of graph.next[index] ?? []) {
      if (retained.has(move.id)) connect(index + fromEdge, move.id + fromEdge, move.reverse);
    }
    levels.set(level.floor, { ids, stalls: graph.stalls.map(({ id, enter, exit }) => ({ id,
      enter: enter.map(i => i + fromEdge), exit: exit.map(i => i + fromEdge) })) });
  }
  for (const link of connections) {
    const from = ramps.get(`${link.fromFloor}:${link.fromGate}:exit`), to = ramps.get(`${link.toFloor}:${link.toGate}:entry`);
    if (from === undefined || to === undefined) return;
    const ramp = addEdge({ from: edges[from]!.to, to: edges[to]!.from, width: link.width, lengthMeters: link.meters }, link.meters, true);
    connectedRamps.push(ramp);
    connect(from, ramp);
    connect(ramp, to);
  }
  const entryDistances = routeDistances(exteriorEntries, next, active, lengths);
  const exitDistances = routeDistances(exteriorExits, previous, active, lengths);
  const served = new Set([...active].filter(id => Number.isFinite(entryDistances[id]) && Number.isFinite(exitDistances[id])));
  if (connectedRamps.some(id => !served.has(id))) return;
  const metrics = new Map<number, { measuredStalls: number; averageAccessMeters: number; maxAccessMeters: number }>();
  for (const [floor, { ids, stalls }] of levels) {
    if (!ids.some(id => served.has(id))) return;
    let meters = 0, maxAccessMeters = 0;
    for (const stall of stalls) {
      const ingress = Math.min(...stall.enter.map(id => entryDistances[id]!));
      const egress = Math.min(...stall.exit.map(id => exitDistances[id]!));
      if (!Number.isFinite(ingress) || !Number.isFinite(egress)) return;
      // An access state used on both legs refers to the same traversed lane;
      // a through-bay may validate different ingress and egress states.
      const exitStates = new Set(stall.exit);
      let journey = ingress + egress;
      for (const id of stall.enter) {
        if (exitStates.has(id)) journey = Math.min(journey, entryDistances[id]! + exitDistances[id]! - lengths[id]!);
      }
      meters += journey;
      maxAccessMeters = Math.max(maxAccessMeters, journey);
    }
    if (stalls.length) metrics.set(floor, { measuredStalls: stalls.length, averageAccessMeters: meters / stalls.length, maxAccessMeters });
  }
  const topology = analyzeParkingTopology(nodes, edges, served, next);
  // A plan-space polyline cannot depict travel between separately drawn floors.
  topology.examples = [];
  return { metrics, topology };
}

const fixedFor = (level: PreparedLevel) => [...(level.input.fixedStalls ?? []), ...(level.input.specialStalls ?? [])];
const countFixed = (level: PreparedLevel, klass: VehicleClass) => fixedFor(level).filter(stall => stall.vehicle === klass).length;

function chargingMetric(metric: string): QuotaMetric | undefined {
  switch (metric) {
    case "functional":
    case "installed": return "chargingInstalled";
    case "coverage": return "chargingReady";
    case "directBuild": return "chargingDirectBuild";
    case "fast": return "chargingFast";
  }
}

function bayChargingCount(charging: ParkingCandidate["features"][number]["charging"], metric: QuotaMetric) {
  switch (metric) {
    case "chargingReady": return charging !== undefined;
    case "chargingInstalled": return charging === "installed" || charging === "fast";
    case "chargingFast": return charging === "fast";
    case "chargingDirectBuild": return charging !== undefined && charging !== "ready";
    default: return false;
  }
}

function parkingTargets(input: MultilevelParkingInput, rules: ResolvedParkingRules, total: number, small: number, aboveB3: number) {
  const calculation = calculateChargingTargets(rules, { total,
    ...(rules.use === "residential" && rules.project === "new" && { fixedResidential: total }), ...input.chargingContext,
    smallPassenger: Math.min(total, small), aboveB3: Math.min(total, aboveB3) });
  const { targets, details } = calculation;
  const requested = input.goals ?? {};
  const chargingInstalled = Math.max(requested.chargingInstalled ?? 0, targets.installed ?? 0, targets.functional ?? 0);
  const chargingFast = Math.max(requested.chargingFast ?? 0, targets.fast ?? 0);
  const chargingDirectBuild = Math.max(requested.chargingDirectBuild ?? 0, targets.directBuild ?? 0);
  const quotas = {
    accessible: Math.max(requested.accessible ?? 0, calculateAccessibleTarget(rules, total)),
    chargingFast,
    chargingInstalled: Math.max(chargingInstalled, chargingFast),
    chargingDirectBuild,
    chargingReady: Math.max(requested.chargingReady ?? 0, targets.coverage ?? 0, chargingInstalled, chargingDirectBuild, chargingFast),
  };
  return { quotas, details, calculation };
}

function requiredOnFloor(level: PreparedLevel) {
  const desired = level.input.goals ?? {};
  const unallocated = vehicleClasses.reduce((sum, klass) => sum + Math.max(0, (desired.vehicles?.[klass] ?? 0) - countFixed(level, klass)), 0);
  return Math.max(fixedFor(level).length + unallocated, ...QUOTAS.map(metric => desired[metric] ?? 0));
}

function allocateFloorGoals(input: MultilevelParkingInput, levels: PreparedLevel[], capacities: number[], order: number[], rules: ResolvedParkingRules,
  balanced: boolean) {
  const fixedGoals = levels.map(level => level.input.goals ?? {});
  const requested = input.goals ?? {};
  const totals = levels.map((level, i) => fixedGoals[i]!.total ?? (requested.total === undefined ? capacities[i]! : requiredOnFloor(level)));
  if (requested.total !== undefined) {
    let leftOver = Math.max(0, requested.total - totals.reduce((a, b) => a + b, 0));
    const available = order.filter(i => fixedGoals[i]!.total === undefined && capacities[i]! > totals[i]!);
    if (balanced) {
      for (const [at, i] of available.entries()) {
        const placed = Math.min(capacities[i]! - totals[i]!, Math.ceil(leftOver / (available.length - at)));
        totals[i]! += placed;
        leftOver -= placed;
      }
    }
    for (const i of available) {
      const placed = Math.min(capacities[i]! - totals[i]!, leftOver);
      totals[i]! += placed;
      leftOver -= placed;
    }
  }
  const wanted: ParkingGoals[] = fixedGoals.map((goals, i) => ({
    ...goals, total: totals[i], priority: requested.priority, vehicles: { ...goals.vehicles },
  }));
  const fixed = levels.map(fixedFor);
  const vehicleTargets = levels.map((level, i) => Object.fromEntries(vehicleClasses.map(klass =>
    [klass, Math.max(countFixed(level, klass), wanted[i]!.vehicles?.[klass] ?? 0)])) as Record<VehicleClass, number>);
  const available = vehicleTargets.map((targets, i) => totals[i]! - Object.values(targets).reduce((a, b) => a + b, 0)
    - fixed[i]!.filter(stall => !stall.vehicle).length);
  for (const klass of vehicleClasses) {
    let remaining = Math.max(0, (requested.vehicles?.[klass] ?? 0) - vehicleTargets.reduce((sum, row) => sum + row[klass], 0));
    for (const i of order) {
      const count = Math.min(Math.max(0, available[i]!), remaining);
      vehicleTargets[i]![klass] += count;
      remaining -= count;
      available[i]! -= count;
      if (count) wanted[i]!.vehicles![klass] = vehicleTargets[i]![klass];
    }
  }
  const totalTarget = requested.total ?? totals.reduce((a, b) => a + b, 0);
  const small = requested.vehicles?.small ?? Math.max(0, totalTarget - vehicleClasses.filter(klass => klass !== "small")
    .reduce((sum, klass) => sum + vehicleTargets.reduce((total, row) => total + row[klass], 0), 0));
  const aboveB3 = totals.reduce((sum, n, i) => sum + (levels[i]!.floor >= -3 ? n : 0), 0);
  const { quotas, details } = parkingTargets(input, rules, totalTarget, small, aboveB3);
  const scoped = new Map<QuotaMetric, number>();
  for (const policy of details) {
    const metric = chargingMetric(policy.metric);
    if (metric && !policy.advisory && policy.denominator === "aboveB3") {
      scoped.set(metric, Math.max(scoped.get(metric) ?? 0, policy.count));
    }
  }
  const fixedSmallInstalled = fixed.map(stalls => stalls.filter(stall => stall.vehicle === "small"
    && bayChargingCount(stall.charging, "chargingInstalled")).length);
  let scopedSmall = Math.max(0, ...details.flatMap(rule => !rule.advisory && rule.denominator === "smallPassenger"
    && rule.metric === "installed" ? [rule.count] : [])) - fixedSmallInstalled.reduce((sum, value) => sum + value, 0);
  for (const i of order) {
    if (scopedSmall <= 0 || !levels[i]!.rules.charging.permittedOnFloor) continue;
    const reservedForOtherVehicles = vehicleClasses.filter(klass => klass !== "small")
      .reduce((sum, klass) => sum + vehicleTargets[i]![klass], fixed[i]!.filter(stall => !stall.vehicle).length);
    const unavailableSmall = fixed[i]!.filter(stall => stall.vehicle === "small" && !bayChargingCount(stall.charging, "chargingInstalled")).length;
    const added = Math.min(scopedSmall, Math.max(0, totals[i]! - reservedForOtherVehicles - unavailableSmall - fixedSmallInstalled[i]!));
    if (added) {
      const slice = fixedSmallInstalled[i]! + added;
      wanted[i]!.chargingSmallInstalled = slice;
      wanted[i]!.vehicles!.small = Math.max(wanted[i]!.vehicles!.small ?? 0, slice + unavailableSmall);
      scopedSmall -= added;
    }
  }
  const floorMetrics = fixed.map(stalls => ({
    accessible: stalls.filter(stall => stall.accessible).length,
    chargingFast: stalls.filter(stall => stall.charging === "fast").length,
    chargingInstalled: stalls.filter(stall => stall.charging === "installed" || stall.charging === "fast").length,
    chargingDirectBuild: stalls.filter(stall => stall.charging && stall.charging !== "ready").length,
    chargingReady: stalls.filter(stall => stall.charging).length,
  }));
  for (const metric of QUOTAS) {
    const effective = (i: number) => Math.max(floorMetrics[i]![metric], wanted[i]![metric] ?? 0,
      metric === "chargingInstalled" ? Math.max(wanted[i]!.chargingFast ?? 0, wanted[i]!.chargingSmallInstalled ?? 0) :
        metric === "chargingDirectBuild" ? Math.max(wanted[i]!.chargingInstalled ?? 0, wanted[i]!.chargingFast ?? 0, wanted[i]!.chargingSmallInstalled ?? 0) :
          metric === "chargingReady" ? Math.max(wanted[i]!.chargingInstalled ?? 0, wanted[i]!.chargingDirectBuild ?? 0,
            wanted[i]!.chargingFast ?? 0, wanted[i]!.chargingSmallInstalled ?? 0) : 0);
    const scopes = scoped.has(metric) ? [[scoped.get(metric)!, order.filter(i => levels[i]!.floor >= -3)], [quotas[metric], order]] as const
      : [[quotas[metric], order]] as const;
    for (const [minimum, eligibleFloors] of scopes) {
      let remaining = Math.max(0, minimum - eligibleFloors.reduce((sum, i) => sum + effective(i), 0));
      for (const i of eligibleFloors) {
        const level = levels[i]!;
        const eligible = metric === "accessible"
          ? !!level.input.accessibleAccess || level.input.entrances.some(gate => gate.direction !== "exit")
          : level.rules.charging.permittedOnFloor;
        if (!eligible) continue;
        const already = effective(i);
        const count = Math.min(Math.max(0, totals[i]! - already), remaining);
        if (count) wanted[i]![metric] = already + count;
        remaining -= count;
      }
    }
  }
  return wanted;
}

function combinePlans(plans: FloorPlan[], links: Link[], input: MultilevelParkingInput, rules: ResolvedParkingRules,
  permitCapacityPreview: boolean, recordShortfall?: (shortfall: ParkingMetrics["shortfall"]) => void): MultilevelCandidate | undefined {
  const merged = combineNetworks(plans, links);
  if (!merged) return;
  const m: ParkingMetrics = { total: 0, newStalls: 0, retained: 0, vehicles: {}, accessible: 0,
    chargingInstalled: 0, chargingReady: 0, chargingFast: 0, chargingDirectBuild: 0,
    greenArea: 0, driveLength: 0, minimumAisle: Infinity, connectedStalls: 0, topology: merged.topology, shortfall: {} };
  let eligible = 0, sumMeters = 0, maxAccessMeters = 0, measuredStalls = 0;
  const rampLengths = new Map(links.map(link => [link.id, link.meters]));
  m.driveLength += [...rampLengths.values()].reduce((sum, length) => sum + length, 0);
  m.minimumAisle = Math.min(Infinity, ...links.map(link => link.width));
  const floors: MultilevelCandidate["floors"] = [], features: ParkingCandidate["features"] = [], diagnostics: ParkingDiagnostic[] = [];
  for (const { level, plan, requested } of plans) {
    const floor = floorName(level.floor);
    const local = plan.metrics, circulation = merged.metrics.get(level.floor);
    if (plan.network?.stalls.length !== local.total) return;
    const floorMetrics = { ...local, circulation };
    floors.push({ floor: level.floor, metrics: floorMetrics, ...(plan.recipe && { recipe: plan.recipe }), ...(requested && { requested }) });
    for (const key of ["total", "newStalls", "retained", "accessible", "chargingInstalled", "chargingReady", "chargingFast", "driveLength"] as const) m[key] += local[key];
    m.chargingDirectBuild = (m.chargingDirectBuild ?? 0) + (local.chargingDirectBuild ?? 0);
    m.connectedStalls += local.total;
    if (local.minimumAisle > 0) m.minimumAisle = Math.min(m.minimumAisle, local.minimumAisle);
    if (level.floor >= -3) eligible += local.total;
    for (const klass of vehicleClasses) if (local.vehicles[klass]) m.vehicles[klass] = (m.vehicles[klass] ?? 0) + local.vehicles[klass]!;
    if (circulation) {
      sumMeters += circulation.averageAccessMeters * circulation.measuredStalls;
      maxAccessMeters = Math.max(maxAccessMeters, circulation.maxAccessMeters);
      measuredStalls += circulation.measuredStalls;
    }
    features.push(...plan.features.map(feature => ({ ...feature, id: `${floor}-${feature.id}`, floor: level.floor })));
    for (const [index, polygon] of level.footprints.entries()) {
      features.push({ id: `${floor}-existing-ramp-${index + 1}`, kind: "ramp", polygon, floor: level.floor, retained: true });
    }
    diagnostics.push(...plan.diagnostics.map(record => ({ ...record,
      message: record.message.startsWith(`${floor} `) ? record.message : `${floor} ${record.message}`,
      ...(record.featureIds && { featureIds: record.featureIds.map(id => `${floor}-${id}`) }) })));
  }
  if (measuredStalls) m.circulation = { measuredStalls, averageAccessMeters: sumMeters / measuredStalls, maxAccessMeters };
  const goals = input.goals ?? {};
  if (goals.total !== undefined && m.total > goals.total) return;
  const target = goals.total ?? m.total;
  const { calculation, quotas, details } = parkingTargets(input, rules, target, m.vehicles.small ?? 0, eligible);
  for (const metric of QUOTAS) {
    const short = quotas[metric] - (m[metric] ?? 0);
    if (short > 0) m.shortfall[metric] = short;
  }
  for (const klass of vehicleClasses) {
    const short = (goals.vehicles?.[klass] ?? 0) - (m.vehicles[klass] ?? 0);
    if (short > 0) m.shortfall[klass] = short;
  }
  if (target > m.total) m.shortfall.total = target - m.total;
  for (const policy of details) {
    const metric = chargingMetric(policy.metric);
    if (!metric || policy.advisory) continue;
    const actual = policy.denominator === "aboveB3" ? floors.filter(floor => floor.floor >= -3)
      .reduce((sum, floor) => sum + (floor.metrics[metric] ?? 0), 0)
      : policy.denominator === "smallPassenger" ? features.filter(bay => bay.kind === "stall" && bay.vehicle === "small"
        && bayChargingCount(bay.charging, metric)).length : m[metric] ?? 0;
    if (policy.denominator === "fixedResidential" && input.chargingContext?.fixedResidential !== undefined
      && input.chargingContext.fixedResidential < target) {
      if (!diagnostics.some(item => item.code === "charging_cohort_review")) diagnostics.push(issue("charging_cohort_review",
        "宗地输入包含住宅固定泊位子集，需核对固定泊位的标注与所属充电配建口径。", "warning"));
    }
    if (actual > (policy.maximum ?? Infinity)) return;
    const short = policy.count - actual;
    if (short > 0) m.shortfall[metric] = Math.max(m.shortfall[metric] ?? 0, short);
  }
  if (calculation.missing.length) diagnostics.push(issue("charging_inputs", `以下项目级充电口径待补充：${calculation.missing.join("、")}。`, "warning"));
  if (calculation.minimumPowerKw !== undefined || (calculation.targets.electricalCapacity ?? 0) > 0 || (calculation.targets.meterBox ?? 0) > 0) {
    diagnostics.push(issue("charging_power_review", "项目级配电容量、电表箱和供配电设施需按工程资料复核。", "warning"));
  }
  if (details.some(policy => policy.denominator === "civilDefense" || policy.denominator === "nonCivilDefense")) {
    diagnostics.push(issue("charging_civil_defense_review", "人防与非人防分项数量已参与电表箱口径，所属区域和供配电图待专项校核。", "warning"));
  }
  const misses = Object.keys(m.shortfall);
  const vehicleQuotas = Object.entries(goals.vehicles ?? {}).filter(([, quota]) => quota > 0);
  const singleClassTarget = vehicleQuotas.length === 1 && vehicleQuotas[0]?.[1] === target ? vehicleQuotas[0]?.[0] : undefined;
  if (misses.length) {
    if (!permitCapacityPreview || !m.total || !m.shortfall.total || misses.some(key => key !== "total" && key !== singleClassTarget)) {
      recordShortfall?.(m.shortfall);
      return;
    }
    diagnostics.push(issue("total_shortfall_preview", `目标 ${target} 位，本方案 ${m.total} 位，少 ${m.shortfall.total} 位。`, "warning"));
  }
  return { id: "", floors, features, diagnostics, metrics: m, orientation: 0, layoutIds: [...new Set(plans.flatMap(({ plan }) => plan.layoutIds))] };
}

function compareProjects(a: MultilevelCandidate, b: MultilevelCandidate, priority: ParkingGoals["priority"]) {
  const capacity = (a.metrics.shortfall.total ?? 0) - (b.metrics.shortfall.total ?? 0);
  if (capacity) return capacity;
  if (priority === "circulation" && a.metrics.circulation && b.metrics.circulation) {
    const route = a.metrics.circulation.averageAccessMeters - b.metrics.circulation.averageAccessMeters
      || a.metrics.circulation.maxAccessMeters - b.metrics.circulation.maxAccessMeters;
    if (route) return route;
  }
  return b.metrics.total - a.metrics.total || a.metrics.driveLength - b.metrics.driveLength;
}

/** Optimize the supplied single-drawing underground floors on their real cross-floor movement graph. */
export function generateMultilevelParkingPlans(input: MultilevelParkingInput, project: ParkingRuleInput,
  options: ParkingOptions = {}): MultilevelParkingResult {
  const { levels, links, diagnostics, design } = prepareMultilevel(input, project);
  const result: MultilevelParkingResult = { attempted: 0, candidates: [], diagnostics };
  if (diagnostics.some(entry => entry.severity === "error")) return result;
  const rules = resolveRules({ ...project, floor: undefined });
  const goal = input.goals ?? {};
  const target = goal.total;
  const required = levels.reduce((sum, level) => sum + Math.max(level.input.goals?.total ?? 0, requiredOnFloor(level)), 0);
  if ((target !== undefined && (required > target || QUOTAS.some(metric => (goal[metric] ?? 0) > target)))
    || levels.some(level => level.input.goals?.total !== undefined && level.input.goals.total < requiredOnFloor(level))) {
    diagnostics.push(issue("goal_conflict", "总泊位目标低于保留泊位、楼层定额或项目专项配额。"));
    return result;
  }
  const perFloor = levels.map(() => new Map<string, ParkingResult>());
  const failures = new Map<string, ParkingDiagnostic>();
  const fireCache = new WeakMap<ParkingCandidate, ParkingDiagnostic[]>();
  const requestedByFloorPlan = new WeakMap<ParkingCandidate, ParkingGoals>();
  function floorPlans(i: number, goals?: ParkingGoals) {
    const level = levels[i]!;
    const key = JSON.stringify(goals ?? {});
    const cache = perFloor[i]!;
    if (cache.has(key)) return cache.get(key)!;
    const solved = generateParkingPlans({ ...level.input, floor: level.floor, entrances: [...level.input.entrances, ...level.portals],
      obstacles: [...(level.input.obstacles ?? []), ...level.footprints], goals, transit: goals?.total === 0, projectPolicies: true,
      designVehicles: design, ramp: undefined, green: false }, level.rules, { genetic: false, captureNetwork: true, maxCandidates: 3,
      capacityPreview: Boolean(options.capacityPreview) });
    result.attempted += solved.attempted;
    if (goals) for (const plan of solved.candidates) requestedByFloorPlan.set(plan, goals);
    for (const diagnostic of solved.diagnostics.filter(item => item.severity === "error")) {
      const message = `${floorName(level.floor)} ${diagnostic.message}`;
      failures.set(message, { ...diagnostic, message });
    }
    cache.set(key, solved);
    return solved;
  }
  function usable(level: PreparedLevel, candidates: ParkingCandidate[]) {
    return candidates.filter(plan => {
      if (level.input.goals?.total !== undefined && plan.metrics.total !== level.input.goals.total) return false;
      if (level.input.goals?.vehicles && vehicleClasses.some(klass => (plan.metrics.vehicles[klass] ?? 0) < (level.input.goals?.vehicles?.[klass] ?? 0))) return false;
      if (QUOTAS.some(metric => (plan.metrics[metric] ?? 0) < (level.input.goals?.[metric] ?? 0))) return false;
      let checks = fireCache.get(plan);
      if (!checks) {
        checks = fireReview(level, plan);
        fireCache.set(plan, checks);
        // A floor recipe is constructed once, so these messages follow it into each portfolio.
        plan.diagnostics.push(...checks.filter(item => item.severity === "warning"));
      }
      for (const error of checks.filter(item => item.severity === "error")) failures.set(error.message, error);
      return !checks.some(item => item.severity === "error");
    });
  }
  const order = levels.map((_, i) => i).sort((a, b) => levels[b]!.floor - levels[a]!.floor);
  const baseline = levels.map((level, i) => floorPlans(i, level.input.goals).candidates);
  const capacities = baseline.map(choices => Math.max(0, ...choices.map(plan => plan.metrics.total)));
  if (baseline.some(choices => !choices.length)) {
    diagnostics.push(...failures.values());
    if (!diagnostics.some(item => item.severity === "error")) diagnostics.push(issue("floor_no_layout", "至少一层未找到与已确认坡道连接的有效方案。"));
    return result;
  }
  const pools = baseline.map((choices, i) => usable(levels[i]!, choices));
  const baselineGenome = pools.map(() => 0);
  const baselineGenomes: number[][] = [baselineGenome];
  for (const [strategy, indices] of [order, [...order].reverse(), [...order].sort((a, b) => capacities[b]! - capacities[a]!)].entries()) {
    const allocation = allocateFloorGoals(input, levels, capacities, indices, rules, strategy === 0);
    const alternativesByFloor: number[][] = [];
    for (const [i, goals] of allocation.entries()) {
      const alternatives = usable(levels[i]!, floorPlans(i, goals).candidates);
      const pool = pools[i]!;
      alternativesByFloor.push(alternatives.map(alternative => {
        const known = pool.indexOf(alternative);
        return known >= 0 ? known : pool.push(alternative) - 1;
      }));
    }
    if (alternativesByFloor.every(alternatives => alternatives.length)) {
      const ranked = Math.max(...alternativesByFloor.map(alternatives => alternatives.length));
      for (let i = 0; i < ranked; i++) baselineGenomes.push(alternativesByFloor.map(alternatives =>
        alternatives[Math.min(i, alternatives.length - 1)]!));
    }
    options.onProgress?.(strategy + 1, 4);
  }
  if (pools.some(pool => !pool.length)) {
    diagnostics.push(...failures.values());
    if (!diagnostics.some(item => item.severity === "error")) diagnostics.push(issue("floor_no_layout", "至少一层未找到同时满足分项配额与工程校验的方案。"));
    return result;
  }
  let closest: ParkingMetrics["shortfall"] | undefined;
  const deficits = (shortfall: ParkingMetrics["shortfall"]) => Object.values(shortfall).reduce((sum, value) => sum + value, 0);
  function evaluate(genome: readonly number[]) {
    const plans = genome.map((choice, i) => {
      const plan = pools[i]![choice]!;
      return { level: levels[i]!, plan, requested: requestedByFloorPlan.get(plan) };
    });
    const candidate = combinePlans(plans, links, input, rules, Boolean(options.capacityPreview), shortfall => {
      if (!closest || deficits(shortfall) < deficits(closest)) closest = shortfall;
    });
    if (candidate && (!options.validateCandidate || options.validateCandidate(candidate))) return candidate;
  }
  const compare = (a: MultilevelCandidate, b: MultilevelCandidate) => compareProjects(a, b, goal.priority);
  const initial = [...new Map(baselineGenomes.map(genome => [genome.join(","), genome])).values()]
    .map(genome => ({ genome, value: evaluate(genome) }));
  const search = exploreParkingGenomes({ sizes: pools.map(pool => pool.length), baseline: initial,
    evaluate, compare, seed: PARKING_SEARCH_SEED, ...(options.genetic === false && { budget: 0 }) });
  result.attempted += initial.length + search.summary.evaluated;
  result.search = search.summary;
  const best = [...initial, ...search.evaluated].flatMap(item => item.value ? [item.value] : []).sort(compare);
  const full = best.filter(plan => !plan.metrics.shortfall.total);
  const candidates = full.length ? full : best;
  const baselines = initial.flatMap(item => item.value ? [item.value] : []).sort(compare);
  const proposedBaseline = baselines[0];
  const confirmedBaseline = baselines.find(plan => Boolean(plan.metrics.shortfall.total) === !full.length);
  const signatureFor = (plan: MultilevelCandidate) => plan.features
    .filter(feature => feature.kind === "road" || feature.kind === "stall")
    .map(feature => [feature.floor, feature.kind, feature.vehicle, feature.accessible, feature.charging,
      feature.polygon.map(point => point.map(value => Math.round(value * 1000)).join(",")).join(":")].join("/")).sort().join("|");
  const signatures = new Set<string>();
  const maximum = Math.max(1, Math.min(3, options.maxCandidates ?? 3));
  for (const plan of candidates) {
    if (result.candidates.length >= maximum) break;
    const signature = signatureFor(plan);
    if (signatures.has(signature)) continue;
    signatures.add(signature);
    plan.id = `underground-${result.candidates.length + 1}`;
    result.candidates.push(plan);
  }
  if (confirmedBaseline && maximum > 1 && !signatures.has(signatureFor(confirmedBaseline))) {
    if (result.candidates.length === maximum) result.candidates.pop();
    confirmedBaseline.id = `underground-${result.candidates.length + 1}`;
    result.candidates.push(confirmedBaseline);
  }
  if (proposedBaseline) {
    const metrics = proposedBaseline.metrics;
    const equivalent = result.candidates.find(plan => signatureFor(plan) === signatureFor(proposedBaseline));
    result.search.baselineBest = { candidateId: equivalent?.id ?? "underground-baseline", total: metrics.total,
      shortfallTotal: metrics.shortfall.total ?? 0, averageAccessMeters: metrics.circulation?.averageAccessMeters,
      maxAccessMeters: metrics.circulation?.maxAccessMeters, reviewOnly: Boolean(metrics.shortfall.total) };
  }
  if (!result.candidates.length) {
    diagnostics.push(...failures.values());
    if (closest) {
      const names: Record<string, string> = { total: "总泊位", accessible: "无障碍", chargingReady: "充电覆盖",
        chargingInstalled: "充电实装", chargingDirectBuild: "直接建设", chargingFast: "快充" };
      diagnostics.push(issue("parking_shortfall", `已搜索组合的最小配额差额为 ${Object.entries(closest)
        .map(([key, value]) => `${names[key] ?? rules.vehicles[key as VehicleClass]?.name ?? key} ${value} 位`).join("、")}。`));
    }
    diagnostics.push(issue("multilevel_no_layout", "未找到从真实入口经指定坡道可逐位驶入、从真实出口可逐位驶出并满足已确认配额的组合。请核对坡道方向、接口和楼层定额。"));
  } else if (goal.total !== undefined && !full.length) {
    diagnostics.push(issue("preview_capacity_shortfall", `未找到达到 ${goal.total} 位的合格方案，以下仅显示有明确差额的参考预览。`, "warning"));
  }
  options.onProgress?.(4, 4);
  return result;
}
