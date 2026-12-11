import assert from "node:assert/strict";
import { test } from "node:test";
import { decideParking, parkingDecisionPayload } from "./decisions.js";
import { callOpenRouterJev } from "../../services/jev/openRouterJev.js";

const strategy = parkingDecisionPayload.parse({ stage: "strategy", scene: "outdoor", use: "public", retrofit: true,
  shape: "concave", area: 2500, usableDepth: 20, columns: 0, fixed: 16, exclusions: 1, green: true, entrances: 2,
  oneWay: true, vehicles: { small: 95 }, preference: "greenery", jurisdiction: "national",
  layouts: [{ id: "perpendicular-double", angle: 90, rows: 2, oneWay: false },
    { id: "angled-45-single", angle: 45, rows: 1, oneWay: true }], missing: ["siteSlopePercent"],
});

test("accepts only an eligible layout, alternate, and missing field from Jev", async () => {
  const mock: typeof callOpenRouterJev = async request => {
    assert.deepEqual(Object.keys(request.questions), ["primary", "secondary", "first_missing"]);
    assert.deepEqual(request.state, strategy);
    return { model: "mock", answers: {
      primary: { type: "choice", choice: "angled-45-single" }, secondary: { type: "choice", choice: "invented" },
      first_missing: { type: "choice", choice: "siteSlopePercent" },
    } };
  };
  assert.deepEqual(await decideParking(strategy, undefined, mock), {
    source: "jev", primary: "angled-45-single", secondary: undefined, firstMissing: "siteSlopePercent",
  });
  const notASummary = { ...strategy, rawBoundary: [[0, 0], [10, 0], [10, 10]] };
  assert.equal(parkingDecisionPayload.safeParse(notASummary).success, false);
});

test("recommendation is limited to validated candidate IDs and failure uses local ranking", async () => {
  const metrics = { total: 10, newCount: 8, retainedCount: 2, byVehicle: { small: 10 }, accessible: 1,
    evInstalled: 0, evReady: 1, evFast: 0, greenArea: 55, routeLength: 102, minAisleWidth: 6 };
  const input = parkingDecisionPayload.parse({ stage: "recommend", preference: "capacity", candidates: [
    { id: "p1", layoutIds: ["perpendicular-double"], metrics }, { id: "p2", layoutIds: ["angled-45-single"], metrics },
  ] });
  assert.deepEqual(await decideParking(input, undefined, async () => ({ model: "mock", answers: { candidate: { type: "choice", choice: "p2" } } })),
    { source: "jev", candidateId: "p2" });
  assert.deepEqual(await decideParking(input, undefined, async () => ({ model: "mock", answers: { candidate: { type: "choice", choice: "p3" } } })),
    { source: "local" });
  assert.deepEqual(await decideParking(input, undefined, async () => { throw new Error("offline"); }), { source: "local" });
  assert(input.stage === "recommend");
  const capacity = { ...input, candidates: [input.candidates[0]!, { ...input.candidates[1]!, metrics: { ...metrics, total: 12 } }] };
  assert.deepEqual(await decideParking(capacity, undefined, async () => assert.fail("a unique capacity leader should resolve locally")),
    { source: "local", candidateId: "p2" });
  const fillets = { junctions: 8, ends: 4, unresolved: 0, arcs: 20, radii: [2] };
  const nearCapacity = { ...input, candidates: [
    { ...input.candidates[0]!, metrics: { ...metrics, total: 94 }, interiorFillets: { ...fillets, unresolved: 6 } },
    { ...input.candidates[1]!, metrics: { ...metrics, total: 90 }, interiorFillets: fillets },
  ] };
  assert.deepEqual(await decideParking(nearCapacity, undefined, async () => assert.fail("local geometry ranking is decisive")),
    { source: "local", candidateId: "p2" });
  const complete = { ...input.candidates[1]!, id: "complete", metrics: { ...metrics, total: 76 }, interiorFillets: fillets };
  assert.deepEqual(await decideParking({ ...input, preference: "internal-curbs", candidates: [nearCapacity.candidates[0]!, complete] },
    undefined, async () => assert.fail("completion priority resolves locally")), { source: "local", candidateId: "complete" });
});

test("circulation recommendations pass the permitted access distances and their coverage to Jev", async () => {
  const metrics = { total: 10, newCount: 8, retainedCount: 2, byVehicle: { small: 10 }, accessible: 1,
    evInstalled: 0, evReady: 1, evFast: 0, greenArea: 55, routeLength: 102, minAisleWidth: 6 };
  const input = parkingDecisionPayload.parse({ stage: "recommend", preference: "circulation", candidates: [
    { id: "shorter", layoutIds: ["perpendicular-double"], metrics: { ...metrics,
      circulation: { measuredStalls: 8, averageAccessMeters: 95, maxAccessMeters: 125 } } },
    { id: "compact", layoutIds: ["angled-45-single"], metrics: { ...metrics, routeLength: 90,
      circulation: { measuredStalls: 8, averageAccessMeters: 110, maxAccessMeters: 135 } } },
  ] });
  const mock: typeof callOpenRouterJev = async request => {
    assert.deepEqual(request.state, input);
    assert.match(request.questions.candidate!.instructions ?? "", /全部新增泊位.*平均路径.*最长路径/);
    return { model: "mock", answers: { candidate: { type: "choice", choice: "shorter" } } };
  };
  assert.deepEqual(await decideParking(input, undefined, mock), { source: "jev", candidateId: "shorter" });
});

test("recommendations pass loop measurements while keeping drawing coordinates out of Jev state", async () => {
  const topology = { stronglyConnectedComponents: 2, loopRegions: 1, loopLaneMeters: 52 };
  const metrics = { total: 10, newCount: 10, retainedCount: 0, byVehicle: { small: 10 }, accessible: 1,
    evInstalled: 0, evReady: 1, evFast: 0, greenArea: 35, routeLength: 70, minAisleWidth: 6 };
  const draft = { stage: "recommend", preference: "balanced", candidates: [
    { id: "ring", layoutIds: ["perpendicular-double"], metrics: { ...metrics, topology } },
    { id: "older", layoutIds: ["angled-45-single"], metrics },
  ] };
  const input = parkingDecisionPayload.parse(draft);
  const mock: typeof callOpenRouterJev = async request => {
    assert.deepEqual(request.state, input);
    assert.match(request.questions.candidate!.instructions ?? "", /loopRegions.*loopLaneMeters/);
    return { model: "mock", answers: { candidate: { type: "choice", choice: "ring" } } };
  };
  assert.deepEqual(await decideParking(input, undefined, mock), { source: "jev", candidateId: "ring" });
  const invalid = { ...draft, candidates: [
    { id: "ring", layoutIds: ["perpendicular-double"], metrics: {
      ...metrics, topology: { ...topology, exampleAnchors: [[10, 20]], examples: [[[10, 20], [30, 40]]] },
    } },
    draft.candidates[1],
  ] };
  assert.equal(parkingDecisionPayload.safeParse(invalid).success, false);
});
