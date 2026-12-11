import { z } from "zod";
import data from "./standards.json" with { type: "json" };
import { scenes, uses, vehicleKinds } from "./protocol.js";

export const vehicleClasses = vehicleKinds;
export type VehicleClass = typeof vehicleClasses[number];
const vehicleClass = z.enum(vehicleClasses);
const scene = z.enum(scenes);
const cityIds = ["beijing", "shanghai", "shenzhen", "hangzhou", "nanjing"] as const;
const city = z.enum(cityIds);
const project = z.enum(["new", "retrofit", "existing"]);
const housing = z.enum(["commercial", "saleSubsidized", "otherSubsidized"]);
const regionClass = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const use = z.enum([...uses, "highwayService", "residentialVisitor", "plaza", "roadside"]);
const kinds = z.enum(["minimum", "maximum", "recommendation", "derived", "example", "definition", "requirement"]);
const meters = z.number().positive();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const sourceRef = z.object({ source: z.string(), clause: z.string(), kind: kinds }).strict();
const refs = z.array(sourceRef).min(1);
const source = z.object({
  name: z.string(), jurisdiction: z.union([city, z.literal("national"), z.literal("engineering")]),
  url: z.url(), starts: date.optional(), expires: date.optional(), notes: z.string().optional(),
}).strict();
const dimensions = z.object({ pitch: meters, depthAdjacent: meters, depthWall: meters, aisleWidth: meters }).strict();
const vehicle = z.object({
  name: z.string(), length: meters, width: meters, height: meters, clearHeight: meters,
  wheelbase: meters, frontOverhang: meters, rearOverhang: meters, frontTrack: meters,
  turnRadiusMin: meters, turnRadiusMax: meters, clearanceSide: meters, clearanceColumn: meters,
  clearanceWallSide: meters, clearanceEnd: meters, clearanceParallelEnd: meters, clearanceWallEnd: meters,
  equivalents: meters, refs,
}).strict();
const layout = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/), name: z.string(),
  angle: z.union([z.literal(0), z.literal(30), z.literal(45), z.literal(60), z.literal(90)]),
  loading: z.enum(["single", "double", "staggered", "herringbone", "through"]),
  entry: z.enum(["forward", "reverse", "through"]), oneWay: z.boolean(),
  positioning: z.enum(["rows", "columns", "edge", "zoned", "existing"]),
  vehicleClasses: z.array(vehicleClass).min(1), requiredInputs: z.array(z.string()),
  smallCar: dimensions.optional(), refs,
}).strict();
const gate = z.object({
  oneWay: meters, twoWay: meters, recommendedSeparation: meters.optional(),
  minimumCount: z.number().int().positive().optional(), singleGateBelow: z.number().int().positive().optional(), refs,
}).strict();
const ramps = z.object({
  straightOneWay: meters, straightTwoWay: meters, curvedOneWay: meters, curvedTwoWay: meters,
  maxStraightSlope: meters, maxCurvedSlope: meters, minThresholdSlope: meters,
  straightBufferLength: meters, curvedBufferLength: meters, curvedBufferRadius: meters,
  straightBufferSlopeFactor: z.number().positive().max(1),
  minCurvedInnerRadius: z.object({ upTo90: meters, under180: meters, atLeast180: meters }).strict().optional(), refs,
}).strict();
const denominator = z.enum(["total", "fixedResidential", "aboveB3", "activeCharging", "smallPassenger", "visitorOutdoor", "nonCivilDefense", "civilDefense"]);
const metric = z.enum(["coverage", "installed", "directBuild", "functional", "fast", "electricalCapacity", "meterBox", "dedicated"]);
const chargingPolicy = z.object({
  id: z.string(), places: z.array(city).optional(), scenes: z.array(scene).optional(),
  projects: z.array(project).optional(), uses: z.array(use).optional(),
  housing: housing.optional(), directBuild: z.boolean().optional(), regionClass: regionClass.optional(),
  largePublicBuilding: z.boolean().optional(),
  metric, fraction: z.number().min(0).max(1), denominator,
  rounding: z.enum(["up", "beijingSuggested"]),
  maximumFraction: z.number().positive().max(1).optional(),
  alternativeCountCap: z.number().int().positive().optional(),
  powerFactorKw: meters.optional(), minimumPerBayKw: meters.optional(), notes: z.string().optional(), refs,
}).strict();
const greenery = z.object({
  minWidth: z.number().nonnegative(), defaultWidth: meters, treeCanopyRecommended: z.number().min(0).max(1),
  perimeterBelt: z.object({ scene: z.literal("outdoor"), method: z.string(), drawingLayer: z.literal("GREEN_BELT") }).strict(),
  treeClearHeight: z.record(vehicleClass, meters),
  forms: z.array(z.object({ id: z.string(), suggestedWidth: meters, suggestedLength: meters.optional(), refs }).strict()), refs,
}).strict();
const slope = z.object({ min: z.number().nonnegative(), max: meters.optional(), refs }).strict();
const chargingFacility = z.object({
  vehicleClearance: meters, operatingDepth: meters, operatingDepthKind: kinds,
  installation: z.array(z.enum(["end", "side", "wall", "floor"])), recommendedFastKw: meters.optional(),
  indoorMaxBasement: z.number().int().negative(), indoorFireUnitMaxArea: z.object({
    singleLevel: meters, multiLevel: meters, undergroundOrHighRise: meters,
  }).strict(),
  recommendedTechnology: z.object({ homeAndWork: z.literal("AC"), publicShortStay: z.literal("DC") }).strict(),
  retrofitPlanning: z.array(z.string()), refs,
}).strict();

const engineeringReviewItem = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  title: z.string(), scope: z.string(), check: z.string(),
  strength: z.enum(["mandatoryCode", "standardRequirement", "recommendation", "designReview"]),
  scenes: z.array(scene).min(1).optional(), uses: z.array(use).min(1).optional(),
  limits: z.array(z.object({
    metric: z.string(), op: z.enum(["gt", "gte", "lt", "lte"]), value: z.number().nonnegative(),
    unit: z.enum(["m", "%", "fraction", "spaces"]), when: z.string(),
  }).strict()).optional(),
  inputs: z.array(z.object({ id: z.string(), label: z.string() }).strict()).min(1),
  refs,
}).strict();

export const parkingCatalogSchema = z.object({
  $schema: z.string(),
  schemaVersion: z.literal(1), rulesetVersion: z.string(), asOf: date, units: z.object({
    distance: z.literal("m"), area: z.literal("m²"), slopes: z.literal("%"), ratios: z.literal("fraction"), power: z.literal("kW"),
  }).strict(),
  sources: z.record(z.string(), source),
  scenarios: z.record(scene, z.object({ name: z.string(), requiredInputs: z.array(z.string()), refs }).strict()),
  vehicles: z.record(vehicleClass, vehicle),
  layouts: z.array(layout).min(1),
  aisle: z.object({
    oneWay: meters, twoWay: meters, minIndoorInnerRadius: meters, minSiteInnerRadius: meters,
    sweepClearance: meters, sweepWallClearance: meters, refs,
    internalCurbFillets: z.object({ scene: z.literal("outdoor"), trialRadii: z.array(meters).min(1), setbackRadius: meters, scope: z.string(),
      method: z.string(), refs }).strict(),
  }).strict(),
  gates: z.object({ publicOutdoor: gate, garage: gate, siteSmall: gate, siteHeavy: gate }).strict(),
  ramp: z.record(vehicleClass, ramps),
  slopes: z.object({ outdoor: slope, garageDrainage: slope, accessible: slope, garagePlaza: slope }).strict(),
  accessibility: z.object({
    minimum: z.number().int().positive(), threshold: z.number().int().positive(), ratio: z.number().min(0).max(1),
    civicRatio: z.number().min(0).max(1), sideAisleWidth: meters, maxSlope: meters, dropOffWidth: meters, dropOffLength: meters, refs,
  }).strict(),
  greenery,
  shanghaiSlopes: z.object({ outdoor: slope, indoor: slope }).strict(),
  beijingAttachedGreenery: z.object({ separatingStripWidthStrictlyAbove: meters, refs }).strict(),
  parkPlantingPit: z.object({ widthStrictlyAbove: meters, shadedRatioRecommended: z.number().min(0).max(1), refs }).strict(),
  turnarounds: z.array(z.object({
    id: z.string(), names: z.array(z.string()).min(1), width: meters.optional(), length: meters.optional(),
    appliesBeyondLength: meters.optional(), reversing: z.boolean(), method: z.enum(["sweptPath", "fireGuideline"]), refs,
  }).strict()),
  chargingFacility,
  chargingPolicies: z.array(chargingPolicy),
  engineeringReview: z.array(engineeringReviewItem).min(1),
}).strict();

export const parkingCatalog = parkingCatalogSchema.parse(data);
export type LayoutTemplate = z.infer<typeof layout>;
export type ParkingRuleInput = {
  city?: string;
  regionClass?: z.infer<typeof regionClass>;
  scene: z.infer<typeof scene>;
  project: z.infer<typeof project>;
  use: z.infer<typeof use>;
  floor?: number;
  asOf?: string;
  housingType?: z.infer<typeof housing>;
  directBuild?: boolean;
  largePublicBuilding?: boolean;
  attachedGreenery?: boolean;
};
const cityAliases: Readonly<Record<string, typeof cityIds[number]>> = {
  北京: "beijing", beijing: "beijing", 上海: "shanghai", shanghai: "shanghai",
  深圳: "shenzhen", shenzhen: "shenzhen", 杭州: "hangzhou", hangzhou: "hangzhou", 南京: "nanjing", nanjing: "nanjing",
};
const cityNames = { beijing: "北京", shanghai: "上海", shenzhen: "深圳", hangzhou: "杭州", nanjing: "南京" };

function cityId(name: string | undefined) {
  const key = name?.normalize("NFKC").trim().toLowerCase().replace(/市$/, "") ?? "";
  return Object.hasOwn(cityAliases, key) ? cityAliases[key] : undefined;
}

export function resolveRules(input: ParkingRuleInput) {
  const selectedCity = cityId(input.city);
  const asOf = input.asOf ?? parkingCatalog.asOf;
  const buildingUses = input.largePublicBuilding === true;
  const detailsNeeded: string[] = [];
  const sourceIsActive = (entry: z.infer<typeof source>) => (!entry.starts || entry.starts <= asOf) && (!entry.expires || entry.expires >= asOf);
  function refIsActive(ref: z.infer<typeof sourceRef>) {
    const entry = Object.hasOwn(parkingCatalog.sources, ref.source) ? parkingCatalog.sources[ref.source] : undefined;
    return Boolean(entry && sourceIsActive(entry));
  }
  const activeCity = selectedCity && Object.values(parkingCatalog.sources).some(entry =>
    entry.jurisdiction === selectedCity && sourceIsActive(entry)) ? selectedCity : undefined;
  const policies = parkingCatalog.chargingPolicies.filter(policy => {
    if (!policy.refs.every(refIsActive) ||
      (policy.places && (!activeCity || !policy.places.includes(activeCity))) ||
      (policy.scenes && !policy.scenes.includes(input.scene)) ||
      (policy.projects && !policy.projects.includes(input.project)) ||
      (policy.uses && !policy.uses.includes(input.use)) ||
      (policy.largePublicBuilding !== undefined && policy.largePublicBuilding !== buildingUses)) return false;
    if (policy.regionClass !== undefined) {
      if (input.regionClass === undefined) detailsNeeded.push("regionClass");
      if (policy.regionClass !== input.regionClass) return false;
    }
    if (policy.directBuild !== undefined && input.directBuild !== policy.directBuild) {
      if (input.directBuild === undefined) detailsNeeded.push("directBuild");
      return false;
    }
    if (policy.housing !== undefined && input.housingType !== policy.housing) {
      if (input.housingType === undefined) detailsNeeded.push("housingType");
      return false;
    }
    return true;
  });
  const gates = input.scene === "outdoor"
    ? input.use === "public" || input.use === "park" ? parkingCatalog.gates.publicOutdoor : parkingCatalog.gates.siteSmall
    : parkingCatalog.gates.garage;
  const accessibility = {
    ...parkingCatalog.accessibility,
    ratio: ["park", "plaza", "roadside"].includes(input.use) ? parkingCatalog.accessibility.civicRatio : parkingCatalog.accessibility.ratio,
  };
  const charging = {
    ...parkingCatalog.chargingFacility,
    policies,
    detailsNeeded: [...new Set(detailsNeeded)],
    permittedOnFloor: input.scene !== "underground" || input.floor === undefined || input.floor >= parkingCatalog.chargingFacility.indoorMaxBasement,
    minInstalled: minOfMetric(policies, "installed"),
    minCoverage: minOfMetric(policies, "coverage"),
    minDirectBuild: minOfMetric(policies, "directBuild"),
    minFunctional: minOfMetric(policies, "functional"),
    minFast: minOfMetric(policies, "fast"),
  };
  const nationalSlope = input.scene !== "outdoor" ? parkingCatalog.slopes.garageDrainage
    : input.use === "public" || input.use === "park" ? parkingCatalog.slopes.outdoor : parkingCatalog.slopes.garagePlaza;
  const shanghaiSlope = input.scene === "outdoor" ? parkingCatalog.shanghaiSlopes.outdoor : parkingCatalog.shanghaiSlopes.indoor;
  const mostSpecificSlope = activeCity === "shanghai" && input.project !== "existing" && shanghaiSlope.refs.every(refIsActive)
    ? shanghaiSlope : nationalSlope;
  const attachedGreenery = activeCity === "beijing" && input.scene === "outdoor" && input.attachedGreenery &&
    parkingCatalog.beijingAttachedGreenery.refs.every(refIsActive) ? parkingCatalog.beijingAttachedGreenery : undefined;
  const plantingPit = input.scene === "outdoor" && input.use === "park" ? parkingCatalog.parkPlantingPit : undefined;
  const greens = {
    ...parkingCatalog.greenery, minWidthExclusive: false, plantingPit,
    forms: parkingCatalog.greenery.forms.filter(form => form.id !== "plantingPit" || plantingPit),
    refs: [...parkingCatalog.greenery.refs, ...(plantingPit?.refs ?? [])],
  };
  const engineeringReview = parkingCatalog.engineeringReview.filter(item =>
    (!item.scenes || item.scenes.includes(input.scene)) && (!item.uses || item.uses.includes(input.use))
    && item.refs.every(refIsActive));
  const applicableRefs = [
    ...gates.refs, ...mostSpecificSlope.refs, ...accessibility.refs, ...charging.refs,
    ...greens.refs, ...(attachedGreenery?.refs ?? []), ...parkingCatalog.aisle.refs,
    ...(input.scene === "outdoor" ? parkingCatalog.aisle.internalCurbFillets.refs.filter(ref =>
      ref.source !== "cjj37" || gates === parkingCatalog.gates.publicOutdoor) : []),
    ...Object.values(parkingCatalog.vehicles).flatMap(entry => entry.refs),
    ...parkingCatalog.layouts.flatMap(entry => entry.refs),
    ...policies.flatMap(entry => entry.refs),
    ...engineeringReview.flatMap(item => item.refs),
    ...(input.scene === "underground" ? Object.values(parkingCatalog.ramp).flatMap(entry => entry.refs) : []),
  ];
  const referenceKey = (ref: z.infer<typeof sourceRef>) => `${ref.source} ${ref.clause}`;
  const sources = [...new Map(applicableRefs.filter(refIsActive).map(ref => [referenceKey(ref), ref])).values()]
    .map(ref => ({ ...ref, ...parkingCatalog.sources[ref.source] }));
  const effectiveCity = activeCity && (detailsNeeded.length || sources.some(entry => entry.jurisdiction === activeCity)) ? activeCity : undefined;
  return {
    scene: input.scene,
    use: input.use,
    project: input.project,
    floor: input.floor,
    rulesetVersion: parkingCatalog.rulesetVersion,
    jurisdiction: effectiveCity ?? "national",
    jurisdictionName: effectiveCity ? cityNames[effectiveCity] : "全国通用",
    vehicles: parkingCatalog.vehicles, layouts: parkingCatalog.layouts, aisle: parkingCatalog.aisle,
    gates, heavySiteGate: input.scene === "outdoor" && gates === parkingCatalog.gates.siteSmall ? parkingCatalog.gates.siteHeavy : gates,
    ramp: parkingCatalog.ramp, greenery: { ...greens, attachedGreenery }, accessibility, charging, slope: mostSpecificSlope,
    turnarounds: parkingCatalog.turnarounds, engineeringReview, sources,
  };
}

function minOfMetric(policies: z.infer<typeof chargingPolicy>[], id: z.infer<typeof metric>) {
  const fractions = policies.filter(policy => policy.metric === id && policy.denominator === "total" &&
    policy.refs.some(ref => ref.kind === "minimum")).map(policy => policy.fraction);
  return fractions.length ? Math.max(...fractions) : undefined;
}

export type ResolvedParkingRules = ReturnType<typeof resolveRules>;

/** Project evidence can make an item reviewable. Approval requires the discipline's actual checks. */
export function buildParkingEngineeringReview(rules: Pick<ResolvedParkingRules, "engineeringReview">, suppliedInputs: readonly string[] = []) {
  const supplied = new Set(suppliedInputs);
  return rules.engineeringReview.map(item => {
    const missingInputs = item.inputs.filter(field => !supplied.has(field.id));
    return { ...item, missingInputs, status: missingInputs.length ? "needs_input" as const : "needs_review" as const };
  });
}
export type ChargingDenominatorCounts = Partial<Record<z.infer<typeof denominator>, number>> & { total: number };
type ChargingMetric = z.infer<typeof metric>;

export function calculateChargingTargets(rules: ResolvedParkingRules, counts: ChargingDenominatorCounts) {
  const missing = new Set(rules.charging.detailsNeeded);
  const targets: Partial<Record<ChargingMetric, number>> = {};
  const recommendations: Partial<Record<ChargingMetric, number>> = {};
  const details: { id: string; metric: ChargingMetric; denominator: z.infer<typeof denominator>; count: number; maximum?: number; advisory: boolean }[] = [];
  let minimumPowerKw: number | undefined;
  const meterCounts = new Map<string, number>();
  const ordered = [...rules.charging.policies].sort((a, b) =>
    Number(a.denominator === "activeCharging") - Number(b.denominator === "activeCharging"));
  for (const policy of ordered) {
    const advisory = !policy.refs.some(ref => ref.kind === "minimum");
    const base = counts[policy.denominator] ?? (policy.denominator === "aboveB3"
      ? rules.scene !== "underground" ? counts.total : rules.floor === undefined ? undefined : rules.floor >= -3 ? counts.total : 0
      : policy.denominator === "activeCharging" ? targets.functional ?? targets.installed
      : undefined);
    if (base === undefined || !Number.isInteger(base) || base < 0 || base > counts.total) {
      if (!advisory) missing.add(policy.denominator);
      continue;
    }
    const raw = Number((base * policy.fraction).toFixed(9));
    const rounded = policy.rounding === "beijingSuggested" && raw > 3 ? Math.round(raw) : Math.ceil(raw);
    const count = Math.min(rounded, policy.alternativeCountCap ?? rounded);
    const maximum = policy.maximumFraction === undefined ? undefined : Math.floor(base * policy.maximumFraction);
    details.push({ id: policy.id, metric: policy.metric, denominator: policy.denominator, count, maximum, advisory });
    const totals = advisory ? recommendations : targets;
    totals[policy.metric] = Math.max(totals[policy.metric] ?? 0, count);
    if (policy.metric === "meterBox") meterCounts.set(policy.denominator, Math.max(meterCounts.get(policy.denominator) ?? 0, count));
    if (policy.powerFactorKw !== undefined) minimumPowerKw = Math.max(minimumPowerKw ?? 0, Number((raw * policy.powerFactorKw).toFixed(5)));
  }
  if (meterCounts.has("civilDefense") && meterCounts.has("nonCivilDefense")) {
    targets.meterBox = Math.max(targets.meterBox ?? 0, meterCounts.get("civilDefense")! + meterCounts.get("nonCivilDefense")!);
  }
  return { targets, recommendations, details, missing: [...missing], minimumPowerKw };
}

export function calculateAccessibleTarget(rules: ResolvedParkingRules, total: number) {
  if (total <= 0) return 0;
  const { minimum, threshold, ratio, civicRatio } = rules.accessibility;
  return ratio === civicRatio || total > threshold ? Math.max(minimum, Math.ceil(total * ratio)) : minimum;
}
