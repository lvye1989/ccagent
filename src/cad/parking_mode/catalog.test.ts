import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import schema from "./standards.schema.json" with { type: "json" };
import { buildParkingEngineeringReview, calculateAccessibleTarget, calculateChargingTargets, parkingCatalog, parkingCatalogSchema, resolveRules } from "./catalog.js";

const publicProject = { scene: "outdoor", project: "new", use: "public" } as const;

test("published schema matches runtime validation and all cited rule IDs resolve", () => {
  assert.deepEqual(schema, {
    title: "CCAGENT parking_mode design standards",
    ...z.toJSONSchema(parkingCatalogSchema, { reused: "ref" }),
  });
  const groups = [parkingCatalog.layouts, Object.values(parkingCatalog.vehicles), Object.values(parkingCatalog.ramp),
    parkingCatalog.chargingPolicies, parkingCatalog.turnarounds, parkingCatalog.engineeringReview,
    [parkingCatalog.aisle, parkingCatalog.aisle.internalCurbFillets]];
  for (const group of groups) {
    for (const entry of group) {
      for (const { source } of entry.refs) assert.ok(Object.hasOwn(parkingCatalog.sources, source), source);
    }
  }
  assert.equal(new Set(parkingCatalog.layouts.map(layout => layout.id)).size, parkingCatalog.layouts.length);
  assert.equal(new Set(parkingCatalog.chargingPolicies.map(policy => policy.id)).size, parkingCatalog.chargingPolicies.length);
});

test("engineering checks keep source scope, required measurements and recommendation strength", () => {
  const rules = resolveRules({ ...publicProject, city: "成都" });
  const review = buildParkingEngineeringReview(rules, ["gateOpenings", "vehicleTemplate", "siteSlopePercent"]);
  const curb = review.find(item => item.id === "curb-return")!;
  assert.deepEqual(curb.missingInputs.map(input => input.id), ["streetSurvey", "gateSweeps"]);
  assert.equal(curb.status, "needs_input");
  assert.equal(buildParkingEngineeringReview(rules, curb.inputs.map(input => input.id))
    .find(item => item.id === curb.id)!.status, "needs_review");
  assert.ok(!review.some(item => item.id === "garage-road-radius"));
  assert.ok(rules.sources.some(ref => ref.source === "cjj37" && ref.clause.includes("组间消防通道")));
  const curbRules = rules.aisle.internalCurbFillets;
  assert.equal(curbRules.setbackRadius, 2);
  assert.ok(curbRules.trialRadii.every((radius, i) => i === 0 || radius < curbRules.trialRadii[i - 1]!));
  assert.equal(review.find(item => item.id === "social-lot-cover")!.strength, "recommendation");
  assert.deepEqual(review.find(item => item.id === "social-lot-cover")!.limits?.map(x => [x.op, x.value]), [["gt", 0.3]]);
  assert.equal(review.find(item => item.id === "accessible-route")!.strength, "mandatoryCode");
  assert.ok(!review.find(item => item.id === "accessible-route")!.inputs.some(input => input.id === "siteSlopePercent"));
  const garage = resolveRules({ ...publicProject, scene: "underground", use: "residential" });
  assert.ok(garage.engineeringReview.some(item => item.id === "garage-road-radius"));
  assert.ok(!garage.sources.some(ref => ref.source === "geometry" && ref.clause.includes("室外普通场内路缘")));
  assert.ok(!garage.engineeringReview.some(item => item.id === "social-lot-cover"));
  assert.ok(!resolveRules({ ...publicProject, asOf: "2026-04-30" }).engineeringReview.some(item => item.id === "traffic-markings"));
  const park = resolveRules({ ...publicProject, use: "park" });
  assert.equal(park.greenery.minWidth, 0);
  assert.equal(park.greenery.plantingPit?.widthStrictlyAbove, 1.5);
  assert.equal(rules.greenery.plantingPit, undefined);
});

test("sample-outside Chinese city uses the same national rules as an unnamed city", () => {
  const national = resolveRules(publicProject);
  assert.deepEqual(resolveRules({ ...publicProject, city: "成都市" }), national);
  assert.equal(national.jurisdiction, "national");
  assert.equal(national.greenery.defaultWidth, 3);
  assert.equal(national.greenery.forms.find(form => form.id === "perimeter")?.suggestedWidth, 3);
  assert.equal(national.gates.oneWay, 5);
  assert.equal(national.gates.twoWay, 7);
  assert.equal(national.slope.max, 3);
  assert.equal(calculateChargingTargets(national, { total: 73 }).targets.coverage, 8);
  assert.equal(calculateAccessibleTarget(national, 123), 2);
  assert.equal(resolveRules({ ...publicProject, scene: "underground", floor: -4 }).charging.permittedOnFloor, false);
  assert.equal(national.ramp.mediumBus.maxCurvedSlope, 10);
});

test("Shanghai distinguishes functional and fast spots with documented denominators", () => {
  const rules = resolveRules({ ...publicProject, city: "上海市", regionClass: 2 });
  const projected = calculateChargingTargets(rules, { total: 101 });
  assert.deepEqual(projected.targets, { coverage: 11, functional: 13, fast: 4, dedicated: 4 });
  assert.equal(projected.minimumPowerKw, 277.548);
  assert.equal(calculateChargingTargets(rules, { total: 101, activeCharging: 20 }).targets.fast, 6);
  assert.deepEqual(resolveRules({ ...publicProject, city: "上海市" }).charging.detailsNeeded, ["regionClass"]);
  const afterExpiry = resolveRules({ ...publicProject, city: "上海市", asOf: "2028-04-01" });
  assert.deepEqual(calculateChargingTargets(afterExpiry, { total: 101 }).targets, { coverage: 11 });
  assert.equal(afterExpiry.slope.refs[0]?.source, "shanghaiParking");
  const existing = resolveRules({ ...publicProject, city: "上海市", project: "existing" });
  assert.deepEqual(calculateChargingTargets(existing, { total: 101 }).targets, { functional: 6, fast: 2, dedicated: 4 });
});

test("Beijing, Shenzhen, Hangzhou and Nanjing retain distinct policy categories", () => {
  const beijing = resolveRules({
    ...publicProject, city: "北京市", scene: "underground", floor: -1, use: "residential",
    directBuild: true, housingType: "commercial",
  });
  assert.deepEqual(calculateChargingTargets(beijing, { total: 2998, aboveB3: 2398, fixedResidential: 2398 }).targets,
    { coverage: 2398, directBuild: 1199 });
  const beijingGreenery = resolveRules({ ...publicProject, city: "北京", attachedGreenery: true });
  assert.equal(beijingGreenery.greenery.attachedGreenery?.separatingStripWidthStrictlyAbove, 1.5);
  const shenzhen = resolveRules({ ...publicProject, city: "深圳市" });
  assert.deepEqual(calculateChargingTargets(shenzhen, { total: 38 }).targets, { coverage: 38, installed: 12, electricalCapacity: 38 });
  const shenzhenExisting = resolveRules({ ...publicProject, city: "深圳市", project: "existing" });
  const advisory = calculateChargingTargets(shenzhenExisting, { total: 40, smallPassenger: 40 });
  assert.deepEqual(advisory.targets, {});
  assert.equal(advisory.recommendations.installed, 8);
  const hangzhou = resolveRules({ ...publicProject, city: "杭州市", use: "residential" });
  assert.deepEqual(calculateChargingTargets(hangzhou, {
    total: 50, fixedResidential: 48, visitorOutdoor: 2, civilDefense: 30, nonCivilDefense: 20,
  }).targets, { coverage: 50, installed: 2, electricalCapacity: 10, meterBox: 40 });
  const nanjing = resolveRules({ ...publicProject, city: "南京市", use: "residential" });
  assert.deepEqual(calculateChargingTargets(nanjing, { total: 11, fixedResidential: 11 }).targets,
    { coverage: 11, installed: 3 });
});
