import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";
import { createParkingPanel, parseEntrances } from "../web/cadcraft-parking.js";
import { parkingOptions } from "../src/cad/parking_mode/protocol.ts";

const window = new Window({ url: "https://cad-parking.test/", settings: { disableJavaScriptFileLoading: true, enableImageFileLoading: false } });
globalThis.window = window;
globalThis.document = window.document;
window.document.write(await readFile(new URL("../web/index.html", import.meta.url), "utf8"));
const el = name => window.document.getElementById(`cadcraft-parking-${name}`);
const stage = window.document.getElementById("cadcraft-stage");
const trigger = window.document.getElementById("cadcraft-parking");
Object.defineProperties(stage, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
const projected = [];
el("overlay").getContext = () => ({
  setTransform() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, closePath() {}, fill() {}, stroke() {},
  moveTo(...point) { projected.push(point); }, lineTo(...point) { projected.push(point); },
});
const gateCircles = [];
el("gate-canvas").getContext = () => ({
  setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, closePath() {}, fill() {}, stroke() {},
  moveTo() {}, lineTo() {}, setLineDash() {}, fillText() {}, arc(...args) { gateCircles.push(args); },
});
const planId = "6e15b019-9e98-48b6-8287-69844fae9908";
const candidate = (id, x, total) => ({
  id, layoutIds: ["angled-45-single", "preserve-existing"],
  metrics: { total, newCount: total - 1, retainedCount: 1, greenArea: 35, routeLength: 70, byVehicle: { small: total }, minAisleWidth: 4 },
  features: [{ kind: "fixed", polygon: [[x, 10], [x + 2, 10], [x + 2, 13], [x, 13]] }],
});
const preview = {
  planId, recommendedId: "best", candidates: [candidate("best", 10, 9), candidate("alternate", 20, 8)],
  diagnostics: [{ severity: "warning", message: "补充已有车位属性。" }],
  rules: { jurisdiction: "上海", version: "2026.1", sources: [{ name: "上海市公共停车场（库）充电设施建设管理办法", url: "https://www.shanghai.gov.cn/", clause: "第六条" }] },
};
let decoded, applied, invalidations = 0, runningPreview, cancel, drawingId = "first", gateSource, activatedCandidate, discarded;
const panel = createParkingPanel({
  onPreview: async options => {
    decoded = parkingOptions.parse(options);
    if (runningPreview) await runningPreview;
    panel.setResult(preview);
  },
  onApply: async choice => { applied = choice; return { count: 12 }; },
  onCancel: () => cancel(new Error("停车排布已取消。")),
  onInspect: async () => ({ id: drawingId, layers: ["EDGE", "GATE", "FIXED"], suggestions: { boundaryLayer: "EDGE" }, metersPerUnit: 1, selectedCount: 1, selectedHandles: ["A5"] }),
  getView: async () => ({ canvasRect: [0, 0, 400, 300], view: { center: [0, 0], height: 300 } }),
  onReadGateBoundary: async source => {
    gateSource = source;
    return { boundary: [[0, 0], [80, 0], [80, 60], [0, 60]], metersPerUnit: 1 };
  },
  getGateView: async () => ({ canvasRect: [20, 10, 360, 280], view: { center: [40, 30], height: 70 } }),
  onCandidateSelect: async id => { activatedCandidate = id; },
  onDiscard: async () => { discarded = true; },
  onInvalidate: () => { invalidations++; },
});

function value(id, text) {
  el(id).value = text;
  el(id).dispatchEvent(new window.Event("input", { bubbles: true }));
}
function submit() { el("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); }

try {
  panel.setReady(true);
  trigger.click();
  await setImmediate();
  assert.equal(el("panel").hidden, false);
  assert.equal(el("scene").disabled, false);
  assert.equal(el("boundary").value, "EDGE");
  value("boundary", "");
  await panel.refresh();
  assert.equal(el("boundary").value, "", "refresh preserves the current selection source");
  value("scene", "outdoor");
  value("use", "public");
  value("city", "上海市");
  assert.equal(el("region-field").hidden, false);
  value("region", "2");
  value("entrances", "-1,2 -> 6,2 进\n6，20 → -1，20 出");
  value("fixed-tags", "1F 小型车 无障碍 预留");
  el("lock-selection").click();
  await setImmediate();
  submit();
  await setImmediate();
  assert.equal(decoded.regionClass, 2);
  assert.deepEqual(decoded.fixedHandles, ["A5", "1F"]);
  assert.deepEqual(decoded.fixedTags, [{ handle: "1F", vehicle: "small", accessible: true, charging: "ready" }]);
  assert.deepEqual(decoded.entrances.map(opening => opening.direction), ["entry", "exit"]);
  assert.match(el("rule-heading").textContent, /上海.*2026\.1/);
  assert.match(el("legend").textContent, /原位保留/);
  assert.equal(el("overlay").hidden, false);
  assert.deepEqual(projected[0], [210, 140]);
  assert.equal(el("apply").disabled, false);
  assert.equal(applied, undefined, "preview must not apply to the drawing");
  el("compare").querySelectorAll("button")[1].click();
  await setImmediate();
  assert.match(el("metrics").textContent, /总车位8 位/);
  el("apply").click();
  await setImmediate();
  assert.deepEqual(applied, { planId, candidateId: "alternate" });
  assert.equal(el("apply").disabled, true);
  assert.equal(el("overlay").hidden, true);

  value("city", "成都");
  assert.equal(invalidations, 1);
  assert.equal(el("result").hidden, true);
  assert.equal(el("region-field").hidden, true);
  runningPreview = new Promise((_, reject) => { cancel = reject; });
  submit();
  assert.equal(el("cancel").hidden, false);
  el("cancel").click();
  await setImmediate();
  assert.equal(decoded.regionClass, undefined);
  assert.equal(el("cancel").hidden, true);
  assert.match(el("status").textContent, /已取消/);

  drawingId = "other";
  await panel.refresh();
  assert.equal(el("entrances").value, "");
  assert.equal(el("fixed-tags").value, "");

  value("gate-count", "2");
  value("gate-width", "7");
  value("gate-role", "exit");
  el("gate-pick").click();
  await setImmediate();
  assert.equal(gateSource.boundaryLayer, "EDGE");
  assert.equal(el("gate-canvas").hidden, false);
  const pointer = (type, x, y) => el("gate-canvas").dispatchEvent(new window.MouseEvent(type, { clientX: x, clientY: y, detail: 1 }));
  pointer("pointermove", 120, 262);
  assert.deepEqual(gateCircles.at(-1).slice(0, 3), [120, 270, 7], "cursor previews the snapped center");
  pointer("click", 120, 262);
  assert.match(el("gate-status").textContent, /1\/2/);
  pointer("click", 120, 262);
  assert.match(el("gate-status").textContent, /重叠/);
  pointer("click", 296, 38);
  await setImmediate();
  assert.equal(el("gate-canvas").hidden, true);
  assert.equal(el("entrances").value, "20,0  7 m  仅出\n64,60  7 m  仅出");
  value("gate-count", "1");
  value("gate-role", "entry");
  el("gate-pick").click();
  await setImmediate();
  pointer("click", 120, 262);
  assert.match(el("gate-status").textContent, /重叠/, "a new batch checks openings from earlier clicks");
  pointer("click", 184, 262);
  await setImmediate();
  assert.equal(el("gate-canvas").hidden, true, "one click places the new opening");
  assert.deepEqual(parseEntrances(el("entrances").value), [
    { center: [20, 0], widthMeters: 7, direction: "exit" }, { center: [64, 60], widthMeters: 7, direction: "exit" },
    { center: [36, 0], widthMeters: 7, direction: "entry" },
  ]);
  runningPreview = undefined;
  submit();
  await setImmediate();
  assert.deepEqual(decoded.entrances, parseEntrances(el("entrances").value));
  value("units", ".001");
  assert.equal(el("entrances").value, "", "a changed calibration asks for new picks");

  const pendingGate = panel.pickGates({ widthMeters: 4, direction: "entry" });
  const cancelledGate = assert.rejects(pendingGate, { name: "AbortError" });
  await setImmediate();
  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await cancelledGate;
  assert.equal(el("gate-canvas").hidden, true);

  panel.setResult({ ...preview, nativeLayers: true });
  await setImmediate();
  assert.equal(el("overlay").hidden, true);
  assert.equal(el("overlay-setting").hidden, true);
  assert.equal(activatedCandidate, undefined, "initial recommendation already displayed by the CAD runtime");
  el("compare").querySelectorAll("button")[1].click();
  await setImmediate();
  assert.equal(activatedCandidate, "alternate");
  assert.match(el("apply").textContent, /按类型分层/);
  panel.show(false);
  panel.show(true);
  assert.equal(el("compare").querySelectorAll("button")[1].getAttribute("aria-pressed"), "true");
  el("discard").click();
  await setImmediate();
  assert.equal(discarded, true);
  assert.equal(el("result").hidden, true);
  console.log("PASS CAD parking panel: regions, fixed stalls, projection, circular gate picker, cancellation, native layer selection, and application");
} finally {
  panel.setReady(false);
  await window.close();
}
