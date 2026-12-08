import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";
import { createParkingQuestionCard } from "../web/parking-question-card.js";
import { parseParkingQuestionAnswer } from "../src/cad/parking_mode/questions.ts";

const window = new Window({ url: "https://parking-card.test" });
globalThis.document = window.document;
const drawing = { id: "drawing-3", title: "Drawing3", layers: ["0", "ACCESS"], metersPerUnit: 0.0254, unitsLabel: "英寸",
  selectedHandles: [], boundaryCandidates: [{ handle: "100", layer: "0", bounds: [[-160, 90], [-32, 180]], vertexCount: 5 }],
  suggestions: { boundaryHandles: ["100"] } };
const picked = [];
let submitted;
const card = createParkingQuestionCard({ drawing, draft: { scene: "outdoor", use: "public", total: 100, evReady: 10 } }, {
  async onPick(options) {
    picked.push(options);
    const y = options.direction === "entry" ? 179 : 90;
    return [{ center: [-116.500000071, y], widthMeters: options.widthMeters, direction: options.direction }];
  },
  async onSubmit(options) { submitted = parseParkingQuestionAnswer(JSON.stringify(options)); },
  async onCancel() { throw new Error("not expected"); },
});
window.document.body.append(card.element);
const field = name => card.element.querySelector(`[name="${name}"]`);
const change = (name, value) => {
  field(name).value = String(value);
  field(name).dispatchEvent(new window.Event("change", { bubbles: true }));
};
assert.equal(field("boundary").value, "shape-0");
assert.equal(field("metersPerUnit").value, "0.0254");
assert.match(card.element.textContent, /Drawing3.*车辆出入口.*停车需求.*图纸范围和单位/s);
change("boundaryScope", "site");
change("metersPerUnit", 1);
const pick = [...card.element.querySelectorAll("button")].find(button => button.textContent === "界面交互的方式确定");
change("entranceDirection", "entry");
change("gateWidth", 7);
pick.click();
await setImmediate();
change("entranceDirection", "exit");
pick.click();
await setImmediate();
assert.deepEqual(picked.map(({ signal, ...options }) => options), [
  { boundaryHandles: ["100"], metersPerUnit: 1, count: 1, widthMeters: 7, direction: "entry", existing: [] },
  { boundaryHandles: ["100"], metersPerUnit: 1, count: 1, widthMeters: 7, direction: "exit",
    existing: [{ center: [-116.500000071, 179], widthMeters: 7, direction: "entry" }] },
]);
assert.equal(card.element.querySelectorAll(".parking-card-gate-row").length, 2);
assert.equal(field("gateCenter").value, "-116.5, 179");
assert(!card.element.querySelector("textarea[name=entrances]"));
assert.doesNotMatch(card.element.textContent, /端点|起点|终点/);
card.element.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
await setImmediate();
assert.deepEqual(submitted, { scene: "outdoor", project: "new", use: "public", boundaryScope: "site", boundaryHandles: ["100"],
  metersPerUnit: 1, total: 100, evReady: 10, entrances: [
    { center: [-116.500000071, 179], widthMeters: 7, direction: "entry" }, { center: [-116.500000071, 90], widthMeters: 7, direction: "exit" },
  ] });

change("greenery", "true");
change("greenArea", 300);
change("greenWidth", 4.5);
change("entranceCurbRadius", 5.5);
change("internalCurbRadius", 2);
card.element.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
await setImmediate();
assert.equal(submitted.greenery, true);
assert.equal(submitted.greenArea, 300);
assert.equal(submitted.greenWidth, 4.5);
assert.equal(submitted.entranceCurbRadius, 5.5);
assert.equal(submitted.internalCurbRadius, 2);
change("scene", "indoor");
card.element.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
await setImmediate();
assert.equal(submitted.greenery, undefined);
assert.equal(submitted.greenArea, undefined);
assert.equal(submitted.greenWidth, undefined);
assert.equal(submitted.entranceCurbRadius, undefined);
assert.equal(submitted.internalCurbRadius, undefined);

const legacy = createParkingQuestionCard({ drawing, draft: { boundaryScope: "site", scene: "outdoor", use: "public",
  entrances: [{ start: [-120, 90], end: [-113, 90], direction: "both" }] } }, {
  onSubmit(options) { submitted = parseParkingQuestionAnswer(JSON.stringify(options)); }, onCancel() {},
});
window.document.body.append(legacy.element);
const legacyField = name => legacy.element.querySelector(`[name="${name}"]`);
assert.equal(legacyField("gateCenter").value, "-116.5, 90");
assert.equal(legacyField("gateWidthMeters").value, "0.1778");
legacyField("metersPerUnit").value = "1";
legacyField("metersPerUnit").dispatchEvent(new window.Event("change", { bubbles: true }));
assert.equal(legacyField("gateWidthMeters").value, "7");
legacyField("gateCenter").value = "-116.75，90";
legacyField("gateWidthMeters").value = "8";
legacyField("gateDirection").value = "exit";
legacy.element.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
await setImmediate();
assert.deepEqual(submitted.entrances, [{ center: [-116.75, 90], widthMeters: 8, direction: "exit" }]);
legacy.element.querySelector('[aria-label="删除此出入口"]').click();
assert.equal(legacy.element.querySelectorAll(".parking-card-gate-row").length, 0);
legacy.dispose();

let cancelledSignal;
const pending = createParkingQuestionCard({ drawing, draft: { metersPerUnit: 1 } }, {
  onPick({ signal }) {
    cancelledSignal = signal;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")), { once: true }));
  },
  onSubmit() { assert.fail("dismissed card cannot advance to preview"); }, onCancel() {},
});
window.document.body.append(pending.element);
[...pending.element.querySelectorAll("button")].find(button => button.textContent === "界面交互的方式确定").click();
pending.dispose();
assert.equal(cancelledSignal.aborted, true);
assert.equal(pending.element.isConnected, false);
card.dispose();
console.log("PASS parking chat card: original scale, boundary selection, mixed-direction canvas gates, structured answer and cancellation");
