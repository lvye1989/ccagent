import { buildParkingEngineeringReview, resolveRules, type LayoutTemplate, type VehicleClass } from "./catalog.js";
import { generateParkingPlans, type ParkingCandidate, type ParkingDiagnostic, type ParkingInput, type ParkingResult } from "./engine.js";
import { parkingDrawingFeatures, type ParkingDrawingFeature } from "./drawing.js";
import type { InteriorReport } from "./interiorDrawing.js";
import { boundsOf, cross, signedArea, subtract, type Ring } from "./geometry.js";
import { generateMultilevelParkingPlans, type MultilevelParkingInput } from "./multilevel.js";
import { interiorFilletCoverage, parkingConfigurationIssue, parkingOptions, type ParkingOptions } from "./protocol.js";

type Strategy = { primary?: string; secondary?: string; firstMissing?: string };
type SurveyInput = ParkingInput & Partial<Pick<MultilevelParkingInput, "levels" | "rampLinks">> & { treeCanopy?: Ring[] };
type InteriorFillets = InteriorReport & { arcs: number; radii: number[] };
type DraftGeometry = { features: ParkingDrawingFeature[]; diagnostics: ParkingDiagnostic[]; interiorFillets?: InteriorFillets;
  perimeterGreenBelt?: { width: number; netArea: number; parts: number } };
type ParkingDrawingResult = Omit<ParkingResult, "candidates"> & {
  candidates: (Omit<ParkingCandidate, "features" | "curbManeuverEnvelopes" | "interiorProtection" | "network"> & DraftGeometry)[];
  requestedTotal?: number;
  engineeringReview?: ReturnType<typeof buildParkingEngineeringReview>;
};

function planGreenery(options: ParkingOptions, input: ParkingInput) {
  return options.scene === "outdoor" && (input.green ?? options.greenery ?? (options.project === "new" || (input.goals?.greenArea ?? 0) > 0));
}

function scanline(ring: Ring, y: number): [number, number][] {
  const intersections = ring.flatMap(([x, ay], index) => {
    const [bx, by] = ring[(index + 1) % ring.length]!;
    return (ay > y) === (by > y) ? [] : [x + (y - ay) * (bx - x) / (by - ay)];
  }).sort((a, b) => a - b);
  const intervals: [number, number][] = [];
  for (let i = 0; i + 1 < intersections.length; i += 2) intervals.push([intersections[i]!, intersections[i + 1]!]);
  return intervals;
}

// Integrate the union of projected canopies clipped to the site. Coverage is an estimate.
export function canopyCoverage(boundary: Ring, canopies?: Ring[]) {
  if (!canopies?.length) return undefined;
  const { minY, maxY } = boundsOf(boundary);
  const siteArea = Math.abs(signedArea(boundary));
  if (siteArea <= 0 || maxY <= minY) return undefined;
  const strips = 512;
  const step = (maxY - minY) / strips;
  let width = 0;
  const areas = canopies.map(ring => ({ ring, ...boundsOf(ring) }));
  for (let i = 0; i < strips; i++) {
    const y = minY + (i + 0.5) * step;
    const intervals = areas.flatMap(area => y >= area.minY && y < area.maxY ? scanline(area.ring, y) : []).sort((a, b) => a[0] - b[0]);
    if (!intervals.length) continue;
    const union: [number, number][] = [];
    for (const interval of intervals) {
      const previous = union.at(-1);
      if (previous && previous[1] >= interval[0]) previous[1] = Math.max(previous[1], interval[1]);
      else union.push(interval);
    }
    for (const [from, to] of scanline(boundary, y)) {
      for (const [first, last] of union) {
        if (first >= to) break;
        width += Math.max(0, Math.min(to, last) - Math.max(from, first));
      }
    }
  }
  return Math.min(1, width * step / siteArea);
}

function selectLayouts(rules: ReturnType<typeof resolveRules>, options: ParkingOptions, input: ParkingInput) {
  const demand = (Object.entries(options.vehicleCounts ?? {}) as [VehicleClass, number][]).filter(([, count]) => count > 0);
  const vehicles: VehicleClass[] = demand.length ? demand.map(([key]) => key) : ["small"];
  vehicles.push(...(input.fixedStalls ?? []).flatMap(stall => stall.vehicle ? [stall.vehicle] : []));
  if (options.layoutIds?.some(id => !rules.layouts.some(layout => layout.id === id))) throw new Error("指定了未知的停车布局模板。");
  const priority = options.layoutIds ?? [
    ...(input.fixedStalls?.length ? ["preserve-existing"] : []), ...(input.columns?.length ? ["column-bays"] : []),
    "perpendicular-double", "zoned-mixed", "angled-60-herringbone", "angled-45-single", "parallel-single",
    "perpendicular-staggered", "angled-30-herringbone", ...rules.layouts.map(layout => layout.id),
  ];
  const layouts = new Map(rules.layouts.filter(layout => vehicles.every(vehicle => layout.vehicleClasses.includes(vehicle)) &&
    (layout.positioning !== "columns" || Boolean(input.columns?.length)) &&
    (layout.positioning !== "existing" || Boolean(input.fixedStalls?.length))).map(layout => [layout.id, layout]));
  return [...new Set(priority)].flatMap(id => layouts.get(id) ?? []);
}

function classify(input: ParkingInput) {
  const orientation = input.boundary.map((point, i, ring) => {
    const next = ring[(i + 1) % ring.length]!, end = ring[(i + 2) % ring.length]!;
    const a = subtract(next, point), b = subtract(end, next);
    return { cross: cross(a, b), dot: a[0] * b[0] + a[1] * b[1], length: Math.hypot(...a) * Math.hypot(...b) };
  });
  if (orientation.length === 4 && orientation.every(item => Math.abs(item.dot) <= item.length * 1e-4)) return "rectangle";
  return orientation.some(item => item.cross > 1e-6) && orientation.some(item => item.cross < -1e-6) ? "concave" : "convex";
}

const labels: Readonly<Record<string, string>> = {
  regionClass: "请选择上海项目的地区类别，才能计算当地公共停车场充电配建指标。",
  housingType: "请选择北京住宅项目的住房类别，才能计算当地充电配建指标。",
  directBuild: "请确认北京住宅项目是否采用直接建设方案。",
  floor: "补充地下楼层可核对地下充电设施适用条件。",
  siteSlopePercent: "补充场地坡度可校核排水和无障碍泊位的适用要求。",
  accessibleAnchor: "指定无障碍出入口或电梯厅坐标可校核实际可达路径。",
  evAnchor: "补充配电侧参考点可调整充电泊位位置。",
  ramp: "补充坡道中心线、宽度、坡度和方向可校核车辆上下层条件。",
};

function missingInput(options: ParkingOptions, input: ParkingInput, rules: ReturnType<typeof resolveRules>) {
  const missing = [...rules.charging.detailsNeeded];
  if (options.scene === "underground") {
    if (options.floor === undefined) missing.push("floor");
    if (!input.ramp) missing.push("ramp");
  }
  if (options.scene === "outdoor" && options.siteSlopePercent === undefined) missing.push("siteSlopePercent");
  if (!input.accessibleAccess && options.accessible !== 0) missing.push("accessibleAnchor");
  if (!input.chargerAccess && (options.evInstalled || options.evFast || rules.charging.minFunctional || rules.charging.minInstalled)) missing.push("evAnchor");
  return [...new Set(missing)].filter(key => Object.hasOwn(labels, key));
}

export function assessParking(raw: unknown, input: SurveyInput) {
  const options = parkingOptions.parse(raw);
  const rules = resolveRules(options);
  if (input.levels?.length) {
    return { summary: undefined, missing: rules.charging.detailsNeeded.flatMap(key => labels[key] ?? []),
      rules: parkingRuleSummary(rules) };
  }
  const layouts = selectLayouts(rules, options, input);
  const shape = classify(input);
  const { maxX, minX, maxY, minY } = boundsOf(input.boundary);
  const missing = missingInput(options, input, rules);
  const rows = (layout: LayoutTemplate) => layout.loading === "single" ? 1 : 2;
  const summary = (layouts.length > 1 && (shape !== "rectangle" || input.columns?.length || input.fixedStalls?.length ||
    input.entrances.length > 1 || input.entranceRanges?.length || planGreenery(options, input) || Object.keys(options.vehicleCounts ?? {}).length > 1)) ? {
    stage: "strategy", scene: options.scene, use: options.use, retrofit: options.project !== "new", shape,
    area: Math.abs(signedArea(input.boundary)), usableDepth: Math.min(maxX - minX, maxY - minY),
    columns: input.columns?.length ?? 0, fixed: input.fixedStalls?.length ?? 0, exclusions: input.obstacles?.length ?? 0,
    green: Boolean(planGreenery(options, input) || input.preserveGreen?.length), entrances: input.entrances.length + (input.entranceRanges?.length ?? 0),
    ...(planGreenery(options, input) && { perimeterGreenWidth: input.greenWidth ?? options.greenWidth ?? rules.greenery.defaultWidth }),
    oneWay: [...input.entrances, ...(input.entranceRanges ?? [])].some(gate => gate.direction !== "both"), desiredTotal: options.total,
    vehicles: options.vehicleCounts ?? {}, preference: options.preference ?? "balanced", jurisdiction: rules.jurisdiction === "national" ? "national" : "local",
    layouts: layouts.map(layout => ({ id: layout.id, angle: layout.angle, rows: rows(layout), oneWay: layout.oneWay })), missing,
  } : undefined;
  return { summary, missing: missing.map(key => labels[key]), canopyRatio: canopyCoverage(input.boundary, input.treeCanopy),
    rules: parkingRuleSummary(rules) };
}

function parkingRuleSummary(rules: ReturnType<typeof resolveRules>) {
  const sources = new Map<string, { name: string; url: string; clauses: Set<string> }>();
  for (const ref of rules.sources) {
    const source = sources.get(ref.source) ?? { name: ref.name, url: ref.url, clauses: new Set<string>() };
    source.clauses.add(ref.clause);
    sources.set(ref.source, source);
  }
  return { jurisdiction: rules.jurisdictionName, version: rules.rulesetVersion, sources: [...sources.values()].map(({ name, url, clauses }) => ({
    name, url, clause: [...clauses].join("、"),
  })) };
}

export function parkLayout(raw: unknown, input: SurveyInput, strategy?: Strategy, progress?: (done: number, total: number) => void): ParkingDrawingResult {
  const options = parkingOptions.parse(raw);
  const rules = resolveRules(options);
  const configurationIssue = parkingConfigurationIssue(options);
  if (configurationIssue) return { attempted: 0, candidates: [],
    diagnostics: [{ code: "site_configuration", message: configurationIssue, severity: "error" }] };
  const surveyedLevels = new Set(input.levels?.map(level => level.floor));
  const surveyedRamps = new Set(input.rampLinks?.map(link => link.id));
  if (options.levels?.some(level => !surveyedLevels.has(level.floor))
    || options.rampLinks?.some(link => !surveyedRamps.has(link.id))
    || options.entranceRanges && options.entranceRanges.length !== input.entranceRanges?.length) {
    return { attempted: 0, candidates: [], diagnostics: [{ code: "survey_incomplete", severity: "error",
      message: "当前图纸未能读取全部已确认的开口边段、楼层或坡道，请根据图纸重新确认。" }] };
  }
  const unresolved = rules.charging.detailsNeeded.filter(key => Object.hasOwn(labels, key));
  if (unresolved.length) return { attempted: 0, candidates: [], diagnostics: unresolved.map(code => ({ code, message: labels[code]!, severity: "error" })) };
  if (input.levels?.length) return drawMultilevelParking(input, options, rules, progress);
  const layouts = selectLayouts(rules, options, input);
  if (!layouts.length) return { attempted: 0, candidates: [], diagnostics: [{ code: "no_layout", message: "选定模板与当前车型或场地条件无匹配项。", severity: "error" }] };
  const allowedIds = layouts.map(layout => layout.id);
  const priority = [strategy?.primary, strategy?.secondary].filter((id): id is string => !!id && allowedIds.includes(id));
  const internalRadius = options.internalCurbRadius ?? input.internalCurbRadius;
  if (internalRadius !== undefined && options.scene !== "outdoor") return { attempted: 0, candidates: [],
    diagnostics: [{ code: "internal_curb_scene", severity: "error", message: "内部路缘石半径适用于室外地面停车场，请核对场景。" }] };
  const planningInput = { ...input, internalCurbRadius: internalRadius, green: planGreenery(options, input),
    greenWidth: input.greenWidth ?? options.greenWidth, layoutIds: [...new Set([...priority, ...allowedIds])] };
  const drafts = new WeakMap<ParkingCandidate, DraftGeometry | null>();
  let failedFit = false, failedOutline = false;
  function draft(candidate: ParkingCandidate) {
    if (drafts.has(candidate)) return drafts.get(candidate);
    const diagnostics: ParkingDiagnostic[] = [];
    const interiorReport: InteriorReport = { junctions: 0, ends: 0, unresolved: 0, reviews: [] };
    try {
      const drawingInput = candidate.entrances ? { ...planningInput, entrances: candidate.entrances } : planningInput;
      const details = options.scene === "outdoor" ? { input: drawingInput, diagnostics, radius: options.entranceCurbRadius,
        maneuverEnvelopes: candidate.curbManeuverEnvelopes, interiorProtection: candidate.interiorProtection,
        internalCurbRadius: internalRadius, internalTrialRadii: rules.aisle.internalCurbFillets.trialRadii, interiorReport } : undefined;
      const features = parkingDrawingFeatures(candidate.features, details);
      if (internalRadius !== undefined && (!candidate.interiorProtection || interiorReport.unresolved > 0)) {
        failedFit = true;
        drafts.set(candidate, null);
        return null;
      }
      const radii = features.filter(f => f.curbRole).flatMap(f => (f.strokes ?? []).flatMap(s => "radius" in s ? [s.radius] : []));
      if (interiorReport.unresolved) diagnostics.push({ code: "internal_curb_review", severity: "warning",
        message: `有 ${interiorReport.unresolved} 处内部转角受可用空间限制，已保留校验过的通行轮廓，需复核。` });
      const result: DraftGeometry = { features, diagnostics, ...(details && { interiorFillets: {
        ...interiorReport, arcs: radii.length, radii: [...new Set(radii)].sort((a, b) => a - b),
      } }) };
      drafts.set(candidate, result);
      return result;
    } catch {
      failedOutline = true;
      drafts.set(candidate, null);
      return null;
    }
  }
  const search = { maxCandidates: 3, onProgress: progress, genetic: options.scene === "outdoor",
    planCurbClearance: options.scene === "outdoor", prioritizeParkingFunctions: options.scene === "outdoor",
    preferCompleteFillets: options.preference === "internal-curbs",
    ...(internalRadius !== undefined ? { validateCandidate: (candidate: ParkingCandidate) => Boolean(draft(candidate)) }
      : options.scene === "outdoor" && {
        interiorCoverage: (candidate: ParkingCandidate) => {
          const report = draft(candidate)?.interiorFillets;
          if (!report) return -1;
          return options.preference === "internal-curbs" ? 1 / (1 + report.unresolved) : interiorFilletCoverage(report);
        },
        interiorComparison: (candidate: ParkingCandidate) => {
          const report = draft(candidate)?.interiorFillets;
          return report && { unresolved: report.unresolved, rounded: report.junctions + report.ends };
        },
      }) };
  let result = generateParkingPlans(planningInput, rules,
    { ...search, capacityPreview: true });
  const target = input.goals?.total;
  const minimumGreenWidth = rules.greenery.minWidth + (rules.greenery.minWidthExclusive ? .02 : 0);
  let drawnGreenWidth = planningInput.greenWidth ?? Math.max(rules.greenery.defaultWidth, minimumGreenWidth);
  const narrowerWidth = Math.max(minimumGreenWidth, drawnGreenWidth - 1);
  const maximumPlaces = (solved: ParkingResult) => Math.max(0, ...solved.candidates.map(candidate => candidate.metrics.total));
  const placementShortfalls = new Set(["no_layout", "parking_shortfall", "accessible_shortfall", "charging_shortfall", "charging_small_vehicle_shortfall"]);
  const retryable = result.diagnostics.every(diagnostic => diagnostic.severity !== "error"
    || placementShortfalls.has(diagnostic.code));
  const conflictsWithParking = retryable && (target !== undefined ? maximumPlaces(result) < target : !result.candidates.length);
  if (planningInput.green && planningInput.greenWidth === undefined && conflictsWithParking
    && narrowerWidth > 0 && narrowerWidth < drawnGreenWidth - .005) {
    const firstAttempts = result.attempted;
    const narrower = generateParkingPlans({ ...planningInput, greenWidth: narrowerWidth }, rules, {
      ...search, capacityPreview: true, onProgress: (done, total) => progress?.(firstAttempts + done, firstAttempts + total),
    });
    if (maximumPlaces(narrower) > maximumPlaces(result)) {
      narrower.diagnostics.push({ code: "perimeter_green_tradeoff", severity: "warning",
        message: `为优先满足车位与功能需求，未指定宽度的周界绿带由默认 ${drawnGreenWidth} 米调整为 ${narrowerWidth} 米。` });
      narrower.attempted += firstAttempts;
      result = narrower;
      drawnGreenWidth = narrowerWidth;
    } else {
      result.attempted += narrower.attempted;
    }
  }
  let requestedTotal = result.diagnostics.some(issue => issue.code === "preview_capacity_shortfall") ? target : undefined;
  const errors = result.diagnostics.filter(item => item.severity === "error");
  if (target !== undefined && !result.candidates.length && errors.length === 1 && errors[0]?.code === "parking_shortfall") {
    const vehicles = Object.entries(input.goals?.vehicles ?? {}).filter(([, count]) => count > 0) as [VehicleClass, number][];
    const matchingVehicle = vehicles.length === 1 && vehicles[0]?.[1] === target ? vehicles[0][0] : undefined;
    // A single-vehicle quota equal to the total describes the same target. Keep its vehicle type in the capacity search.
    const goals = { ...input.goals, total: undefined,
      ...(matchingVehicle && { vehicles: { [matchingVehicle]: 1 } }) };
    const firstAttempts = result.attempted;
    const alternative = generateParkingPlans({ ...planningInput, goals, ...(planningInput.green && { greenWidth: drawnGreenWidth }) }, rules, {
      ...search, genetic: false, onProgress: (done, total) => progress?.(firstAttempts + done, firstAttempts + total),
    });
    alternative.candidates = alternative.candidates.filter(candidate => candidate.metrics.total < target);
    if (alternative.candidates.length) {
      requestedTotal = target;
      alternative.attempted += result.attempted;
      if (result.search) alternative.search = { ...result.search, baseline: result.search.baseline + (alternative.search?.baseline ?? 0), exhaustive: false };
      for (const candidate of alternative.candidates) {
        const deficit = target - candidate.metrics.total;
        candidate.metrics.shortfall.total = deficit;
        if (matchingVehicle) candidate.metrics.shortfall[matchingVehicle] = Math.max(0, target - (candidate.metrics.vehicles[matchingVehicle] ?? 0));
        candidate.diagnostics.push({ code: "total_shortfall_preview", severity: "warning",
          message: `目标 ${target} 位，本方案 ${candidate.metrics.total} 位，少 ${deficit} 位。` });
      }
      result = alternative;
      result.diagnostics.push({ code: "preview_capacity_shortfall", severity: "warning",
        message: `没有找到满足 ${target} 位目标的布局，以下按已确认约束展示可行备选。` });
    }
  }
  const missing = missingInput(options, input, rules);
  const preferred = strategy?.firstMissing;
  if (preferred && missing.includes(preferred)) result.diagnostics.push({ code: preferred, message: labels[preferred]!, severity: "warning" });
  const candidates = result.candidates.flatMap(candidate => {
    const plotted = draft(candidate);
    if (!plotted) return [];
    const beds = plotted.features.filter(f => f.kind === "green" && f.plantingForm === "perimeter" && !f.retained);
    const netArea = beds.reduce((sum, f) => sum + Math.abs(signedArea(f.polygon))
      - (f.holes ?? []).reduce((voids, hole) => voids + Math.abs(signedArea(hole)), 0), 0);
    return { id: candidate.id, layoutIds: candidate.layoutIds, orientation: candidate.orientation, metrics: candidate.metrics,
      ...(options.scene === "outdoor" && { entrances: candidate.entrances ?? planningInput.entrances }),
      ...(candidate.comparisonRole && { comparisonRole: candidate.comparisonRole }),
      ...(candidate.recipe && { recipe: candidate.recipe }),
      ...(planningInput.green && { perimeterGreenBelt: { width: drawnGreenWidth, netArea, parts: beds.length } }),
      alignedRows: candidate.alignedRows, ...plotted, diagnostics: [...candidate.diagnostics, ...plotted.diagnostics] };
  });
  if (!candidates.length && internalRadius !== undefined && (failedFit || result.diagnostics.some(d => d.code === "no_layout"))) result.diagnostics.push({ code: "internal_curb_radius", severity: "error",
    message: `未找到能在所有需处理的内部转角落实 R${internalRadius} m 且满足车道净宽和车辆扫掠的候选。` });
  if (failedOutline) result.diagnostics.push({ code: "drawing_outline",
    message: "部分方案的通行轮廓无法合并，请比较其余方案或调整出入口后重算。", severity: candidates.length ? "warning" : "error" });
  const supplied = [
    ...(input.entrances.length || input.entranceRanges?.length ? ["gateOpenings"] : []), "vehicleTemplate",
    ...(candidates.length ? ["parkingRows", "circulation"] : []),
    ...(input.protectedCirculation?.length ? ["protectedCirculation"] : []),
    ...(input.accessibleAccess ? ["accessibleAnchor"] : []), ...(input.chargerAccess ? ["evAnchor"] : []),
    ...(input.floorSlopePercent != null ? ["siteSlopePercent"] : []), ...(input.chargerEquipment ? ["chargerEquipment"] : []),
    ...(input.treeCanopy?.length ? ["treeCanopy"] : []), ...(input.ramp ? ["ramp"] : []),
    ...(input.clearHeight != null ? ["clearHeight"] : []), ...(input.floor != null ? ["floor"] : []),
  ];
  return { ...result, candidates, requestedTotal, engineeringReview: buildParkingEngineeringReview(rules, supplied) };
}

function drawMultilevelParking(input: SurveyInput, options: ParkingOptions, rules: ReturnType<typeof resolveRules>,
  onProgress?: (done: number, total: number) => void): ParkingDrawingResult {
  const levels = input.levels!;
  if (!input.rampLinks?.length) return { attempted: 0, candidates: [], diagnostics: [{
    code: "ramp_required", message: "请确认层间坡道及两端落点。", severity: "error",
  }] };
  const drafts = new WeakMap<ParkingCandidate, ParkingDrawingFeature[] | null>();
  let outlineFailed = false;
  function draft(candidate: ParkingCandidate) {
    if (drafts.has(candidate)) return drafts.get(candidate);
    try {
      const drafted = levels.flatMap(({ floor }) => parkingDrawingFeatures(candidate.features.filter(feature => feature.floor === floor))
        .map(feature => ({ ...feature, floor, id: feature.id.startsWith("road-outline-") ? `floor-${floor}-${feature.id}` : feature.id })));
      drafts.set(candidate, drafted);
      return drafted;
    } catch {
      outlineFailed = true;
      drafts.set(candidate, null);
      return null;
    }
  }
  const result = generateMultilevelParkingPlans({ levels, rampLinks: input.rampLinks, goals: input.goals, chargingContext: input.chargingContext },
    options, { maxCandidates: 3, capacityPreview: true, onProgress, validateCandidate: candidate => Boolean(draft(candidate)) });
  const candidates = result.candidates.flatMap(candidate => {
    const features = draft(candidate);
    if (!features) return [];
    const { features: _raw, interiorProtection: _interior, curbManeuverEnvelopes: _curbs, network: _network, ...details } = candidate;
    return [{ ...details, features }];
  });
  const diagnostics = result.diagnostics.slice();
  if (outlineFailed) diagnostics.push({ code: "drawing_outline", message: "部分楼层的车行轮廓无法合并。", severity: candidates.length ? "warning" : "error" });
  const supplied = ["floor", "ramp", "vehicleTemplate", ...(levels.every(level => level.input.clearHeight != null) ? ["clearHeight"] : []),
    ...(levels.some(level => level.input.entrances.length) ? ["gateOpenings"] : []), ...(candidates.length ? ["parkingRows", "circulation"] : []),
    ...(levels.every(level => level.input.accessibleAccess) ? ["accessibleAnchor"] : [])];
  return { ...result, candidates, diagnostics,
    ...(diagnostics.some(issue => issue.code === "preview_capacity_shortfall") && { requestedTotal: input.goals?.total }),
    engineeringReview: buildParkingEngineeringReview(rules, supplied) };
}

type WorkerMessage = { kind: "assess" | "layout"; options: unknown; input: SurveyInput; strategy?: Strategy };
const scope = globalThis as unknown as { postMessage?: (data: unknown) => void; onmessage?: (event: MessageEvent<WorkerMessage>) => void; document?: unknown };
if (typeof scope.postMessage === "function" && scope.document === undefined) scope.onmessage = ({ data }) => {
  try {
    const { kind, options, input, strategy } = data;
    const result = kind === "assess" ? assessParking(options, input) : parkLayout(options, input, strategy,
      (done, total) => scope.postMessage?.({ progress: { done, total } }));
    scope.postMessage?.({ result });
  } catch (error) {
    scope.postMessage?.({ error: error instanceof Error ? error.message : String(error) });
  }
};
