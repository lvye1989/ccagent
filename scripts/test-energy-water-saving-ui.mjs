import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { createEnergyWaterSavingCard } from "../web/energy-water-saving.js";

const window = new Window();
globalThis.document = window.document;
const defaults = {
  baselineYear: 2025, meterScope: "辉县办公项目总表", baselineM3: 4025, targetRatePct: 3,
  fixedCost: 600, contingencyRatePct: 5, toiletEnabled: true, faucetEnabled: true, leakEnabled: false,
  toilets: [{ id: "toilet-default", name: "办公楼冲厕", method: "valve", maxUnits: 20, beforeL: 6, afterL: 5,
    usesPerDay: 30, daysPerYear: 250, unitCost: 500 }],
  faucets: [{ id: "faucet-default", name: "办公楼水嘴", maxUnits: 60, beforeLpm: 6, afterLpm: 4,
    minutesPerDay: 5, daysPerYear: 250, unitCost: 50 }],
  leaks: [], detectionAreas: [{ id: "huixian-light", name: "辉县检漏范围", fixedCost: 1500 }],
};
const preview = { targetM3: 120.75, rows: [
  { id: "faucet-default", name: "办公楼水嘴", category: "faucet", maxUnits: 60, unitAnnualM3: 2.5, unitCost: 50, unit: "点" },
] };
const result = { status: "optimal", targetM3: 120.75, annualSavingM3: 122.5, savingRatePct: 3.043478,
  shortfallM3: 0, investment: 3202.5, projectFixedCost: 600, contingency: 152.5, detectionCosts: [],
  rows: [{ id: "faucet-default", name: "办公楼水嘴", category: "faucet", quantity: 49, unit: "点",
    unitAnnualM3: 2.5, annualSavingM3: 122.5, unitCost: 50, subtotal: 2450 }],
};
const calls = [];
const mount = (status, more = {}) => {
  const card = createEnergyWaterSavingCard({ id: "one", revision: 0, status, defaults, inputs: defaults,
    sources: { baselineM3: "项目调研值", faucets: "辉县默认值" }, ...more }, (op, extra) => calls.push([op, extra]));
  document.body.replaceChildren(card.element);
  return card;
};
const select = name => document.querySelector(`[name="${name}"]`);
const button = label => [...document.querySelectorAll("button")].find(element => element.textContent === label);
const fill = (name, value) => {
  const control = select(name);
  control.value = String(value);
  control.dispatchEvent(new window.Event("input", { bubbles: true }));
  control.dispatchEvent(new window.Event("change", { bubbles: true }));
};
const tick = () => Promise.resolve();

mount("choose");
assert.equal(select("baselineM3").value, "4025");
assert.equal(select("leakEnabled").value, "false");
assert.equal(button("确认并求解"), undefined);
assert.match(document.body.textContent, /请填写本项目/);
assert.match(document.body.textContent, /800 元\/处/);
button("采用辉县默认值").click();
assert.equal(calls.length, 0);
fill("targetRatePct", 4);
button("复核参数").click();
await tick();
assert.equal(calls[0][0], "review");
assert.equal(calls[0][1].useDefaults, true);
assert.equal(calls[0][1].inputs.targetRatePct, 4);
assert.deepEqual(calls[0][1].inputs.leaks, []);

mount("choose");
fill("leakEnabled", true);
button("添加漏点").click();
const leak = document.querySelector("[name='reductionLpm']").closest(".energy-water-saving-entry");
leak.querySelector("[name='name']").value = "北楼主管接头";
fill("beforeLpm", 0.3);
fill("afterLpm", 0.4);
assert.equal(select("afterLpm").checkValidity(), false);
fill("afterLpm", 0.05);
fill("hoursPerDay", 24);
leak.querySelector("[name='daysPerYear']").value = "365";
fill("repairCost", 800);
fill("detectionAreaId", "huixian-light");
leak.querySelector("[name='exclusiveGroup']").value = "北楼主管接头";
button("复核参数").click();
await tick();
assert.deepEqual(calls[1][1].inputs.leaks, [{ id: "leaks-1", name: "北楼主管接头", beforeLpm: 0.3, afterLpm: 0.05,
  hoursPerDay: 24, daysPerYear: 365, repairCost: 800, pipeLengthM: 0, pipeUnitCost: 0, detectionAreaId: "huixian-light",
  exclusiveGroup: "北楼主管接头" }]);

const review = mount("review", { preview });
assert.match(review.element.textContent, /120\.75 m³\/年/);
assert.match(review.element.textContent, /项目调研值/);
assert.match(review.element.textContent, /检漏修复按 0 施工量试算/);
review.setBusy(true);
assert.equal(button("确认并求解").disabled, true);
review.setBusy(false);
button("确认并求解").click();
button("确认并求解").click();
await tick();
assert.deepEqual(calls.map(([op]) => op), ["review", "review", "confirm"]);
assert.equal(calls[2][1], undefined);

const done = mount("done", { result });
assert.match(done.element.textContent, /3,202\.50 元/);
assert.match(done.element.textContent, /49 点/);
assert.match(done.element.textContent, /122\.50 m³\/年/);
button("修改参数并重新比选").click();
assert.equal(calls.at(-1)[0], "restart");

const infeasible = mount("done", { result: { ...result, status: "infeasible", targetM3: 322,
  annualSavingM3: 300, shortfallM3: 22, savingRatePct: 7.45, rows: [] } });
assert.match(infeasible.element.textContent, /最高可达年节水量300\.00 m³\/年/);
assert.match(infeasible.element.textContent, /年节水量缺口22\.00 m³\/年/);
assert.doesNotMatch(infeasible.element.textContent, /3,202\.50 元/);

mount("choose");
document.querySelector("[name='beforeLpm']").value = "99";
fill("faucetEnabled", false);
button("复核参数").click();
await tick();
assert.equal(calls.at(-1)[1].inputs.faucetEnabled, false);
assert.deepEqual(calls.at(-1)[1].inputs.faucets, defaults.faucets);

await window.happyDOM.close();
console.log("Water-saving card passed: defaults, parameter review, leak readings, explicit confirmation, and optimal and infeasible results.");
