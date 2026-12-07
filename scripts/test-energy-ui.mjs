import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { Window } from "happy-dom";
import { createEnergyUI } from "../web/energy.js";

const window = new Window({ url: "http://offline-energy.test/" });
globalThis.window = window;
globalThis.document = window.document;
const { Event, File, InputEvent, MouseEvent, KeyboardEvent } = window;
const root = document.querySelector("body").appendChild(document.createElement("section"));
const paragraph = (id, style, parts, formulas) => ({ kind: "paragraph", id, style, parts, formulas });
const template = {
  title: "合同能源管理项目前期方案",
  fields: [
    { id: "area", label: "建筑面积", unit: "㎡" },
    { id: "factor", label: "单位面积耗电量", unit: "kWh/㎡" },
    { id: "total", label: "年度用电量", unit: "kWh" },
  ],
  blocks: [
    paragraph("p0", "title", ["合同能源管理项目前期方案"]),
    paragraph("p1", "h1", ["一、节能潜力"]),
    paragraph("p2", "p", ["建筑面积 ", { field: "area" }, " ㎡；年度用电量 ", { field: "total" }, " kWh。"], ["total"]),
    paragraph("p3", "p", ["照明 120 kWh，空调 250 kWh。"]),
    { id: "t0", kind: "table", rows: [[[paragraph("t0-r0-c0-p0", "p", ["面积 ", { field: "area" }])]]] },
    paragraph("p4", "h2", ["1.1 设备清单"]),
    paragraph("p5", "h3", ["1.1.1 运行资料"]),
    paragraph("p6", "h1", ["2 实施安排"]),
  ],
};
const products = [{ id: "EX-L01", type: "LED 筒灯", image: "/energy/product-ex-l01.jpg", parameters: [{ label: "功率", value: "10 W" }], usage: "办公走廊", source: "示例规格" }];
const snapshots = new Map();
const calls = [];
let workspace = "C:\\项目 A";

function calculations(values) {
  const missing = ["area", "factor"].filter(key => !values[key]);
  return { total: { label: "年度用电量", unit: "kWh", expression: "建筑面积 × 单位面积耗电量", value: missing.length ? null : Number(values.area) * Number(values.factor), missing } };
}

function snapshot() {
  if (!snapshots.has(workspace)) snapshots.set(workspace, { template, products, state: { revision: 0, values: {}, edits: {}, exhibits: [], messages: [], conflicts: [], sources: [], savedAt: null } });
  return snapshots.get(workspace);
}

const energy = createEnergyUI({ root, getWorkspace: () => workspace, getModels: () => [{ id: "fixture", label: "测试模型", available: true }], getSelectedModel: () => "fixture",
  api: async (route, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    calls.push({ route, body, workspace });
    const current = snapshot(), state = current.state;
    if (route.endsWith("/calculate")) return { calculations: calculations(body.values) };
    if (body) {
      assert.equal(body.revision, state.revision);
      state.revision++;
      state.values = body.values;
      state.edits = body.edits;
      state.outline = body.outline;
      for (const item of state.exhibits) if (item.kind === "image" && Object.hasOwn(body.imageCaptions, item.id)) item.title = body.imageCaptions[item.id];
      state.savedAt = null;
      const action = route.split("/").at(-1);
      if (action === "import") {
        assert.equal(body.files[0].name, "调研.docx");
        state.sources.push({ id: "source", kind: "document", status: "processed", name: body.files[0].name });
        state.conflicts.push({ id: "conflict", field: "area", label: "建筑面积", options: [{ source: "调研.docx", value: "800" }, { source: "手工填写", value: "500" }] });
      } else if (action === "resolve") {
        state.conflicts[0].resolved = body.value;
        state.values.area = body.value;
      } else if (action === "media") {
        assert.equal(body.files[0].name, "现场.png");
        state.exhibits.push({ kind: "image", after: body.after, id: "image", title: "现场", assetId: "asset-id", mimeType: "image/png" });
      } else if (action === "visualize") state.exhibits.push({ kind: body.kind, after: body.after, id: body.kind, title: "分项电耗", columns: ["分项", "kWh"], rows: [["照明", "120"], ["空调", "250"]] });
      else if (action === "product") {
        assert.equal(body.productId, products[0].id);
        state.exhibits.push({ kind: "table", after: body.after, id: "product", title: products[0].type, columns: ["参数", "值"], rows: [["功率", "10 W"]] });
      } else if (action === "chat") {
        state.messages.push({ id: "user", role: "user", text: body.message }, { id: "agent", role: "assistant", text: "已补充节能说明。" });
        state.edits.p3 = "照明设备更换后应进行现场复测。";
      } else if (action === "save") { assert.equal(body.confirm, true); state.savedAt = new Date().toISOString(); }
    }
    return structuredClone({ ...current, calculations: calculations(state.values) });
  },
});

const byText = (selector, text) => [...root.querySelectorAll(selector)].find(node => node.textContent.trim() === text);
const button = text => byText("button", text);
const field = id => root.querySelector(`[data-energy-field="${id}"]`);
const anchor = id => root.querySelector(`[data-energy-anchor="${id}"]`);
const setInput = (input, value) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
const setField = (input, value, inputType = "insertText") => { input.textContent = value; input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType })); };
const key = (target, key, shiftKey = false) => target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, ctrlKey: true, bubbles: true, cancelable: true }));
const context = id => anchor(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 30 }));
const headingTexts = () => [...root.querySelectorAll(".energy-paper .energy-paragraph:not([hidden]) > :is(h3, h4, h5):not([hidden])")].map(node => node.textContent);
const addFile = (selector, file) => {
  const input = root.querySelector(selector);
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

energy.open();
assert.deepEqual([...root.querySelectorAll("[data-energy-type]")].map(node => [node.dataset.energyType, node.disabled]), [["office", false], ["hospital", true], ["school", true], ["factory", true]]);
button("办公楼合同能源管理").click();
await wait(1);
button("编辑方案").click();
assert(!root.querySelector("#energy-drawer").classList.contains("hidden"));
assert.equal(field("area").dataset.placeholder, "建筑面积");
assert.equal(field("area").getAttribute("contenteditable"), "plaintext-only");
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 待填参数");
assert.deepEqual([...root.querySelector(".energy-formula-detail").children].map(node => node.textContent), ["建筑面积 × 单位面积耗电量", "填写参数"]);
field("area").click();
assert.equal(document.activeElement, field("area"));
assert.equal(window.getSelection().anchorNode, field("area"));
assert.equal(window.getSelection().anchorOffset, 0);
setField(field("area"), "500");
assert.deepEqual([...root.querySelectorAll('[data-energy-field="area"]')].map(node => node.textContent), ["500", "500"]);
assert.equal(key(field("area"), "c"), true);
assert.equal(key(field("area"), "v"), true);
setField(field("area"), "600", "insertFromPaste");
assert.equal(key(field("area"), "z"), false);
assert.equal(field("area").textContent, "500");
key(field("area"), "z");
assert.equal(field("area").textContent, "");
key(field("area"), "z", true);
assert.equal(field("area").textContent, "500");
await wait(330);
button("填写参数").click();
assert.equal(root.querySelector("dialog").open, true);
setInput(root.querySelector(".energy-parameters textarea"), "20");
button("应用参数").click();
await wait(330);
assert.equal(field("total").getAttribute("contenteditable"), "false");
assert.equal(field("total").textContent, "10,000");
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 10,000 kWh");
key(root.querySelector(".energy-paper"), "z");
await wait(330);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 待填参数");
key(root.querySelector(".energy-paper"), "y");
await wait(330);
assert.equal(field("total").textContent, "10,000");

context("p1");
button("新增标题").click();
setInput(root.querySelector('dialog [aria-label="标题内容"]'), "9.4 复核资料");
root.querySelector('dialog [aria-label="标题级别"]').value = "2";
button("插入标题").click();
assert.deepEqual(headingTexts(), ["1 节能潜力", "1.1 复核资料", "1.2 设备清单", "1.2.1 运行资料", "2 实施安排"]);
context("p1");
button("删除标题").click();
assert.deepEqual(headingTexts(), ["1 复核资料", "2 设备清单", "2.1 运行资料", "3 实施安排"]);
key(root.querySelector(".energy-paper"), "z");
assert.deepEqual(headingTexts(), ["1 节能潜力", "1.1 复核资料", "1.2 设备清单", "1.2.1 运行资料", "2 实施安排"]);

addFile("#energy-survey-input", new File(["synthetic"], "调研.docx"));
await wait(1);
assert.equal(root.querySelector(".energy-source strong").textContent, "调研.docx");
assert.match(root.querySelector(".energy-conflict").textContent, /确认建筑面积/);
root.querySelector(".energy-conflict-option").click();
await wait(1);
assert.equal(field("area").textContent, "800");
assert.equal(root.querySelectorAll(".energy-conflict").length, 0);

context("p3");
byText(".energy-context button", "插入图片").click();
addFile("#energy-image-input", new File(["synthetic"], "现场.png", { type: "image/png" }));
await wait(1);
assert.equal(root.querySelector(".energy-exhibit img").getAttribute("src"), "/api/energy/image?id=asset-id&workspace=C%3A%5C%E9%A1%B9%E7%9B%AE+A");
assert.equal(calls.at(-1).body.after, "p3");
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-现场");
button("图1-现场").click();
setInput(root.querySelector('dialog [aria-label="图片说明"]'), "改造前照明");
button("应用编辑").click();
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-改造前照明");
key(root.querySelector(".energy-paper"), "z");
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-现场");
key(root.querySelector(".energy-paper"), "y");
assert.equal(root.querySelector(".energy-exhibit figcaption").textContent, "图1-改造前照明");

for (const kind of ["table", "chart"]) {
  const range = document.createRange();
  range.selectNodeContents(anchor("p3").firstElementChild);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  const label = kind === "chart" ? "绘制图表" : "绘制表格";
  anchor("p3").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "F10", shiftKey: true }));
  assert.equal(button(label).disabled, false);
  button(label).click();
  assert.match(root.querySelector("dialog blockquote").textContent, /照明 120 kWh/);
  root.querySelector('dialog button[type="submit"]').click();
  await wait(1);
  assert.equal(calls.at(-1).body.kind, kind);
  assert.equal(calls.at(-1).body.after, "p3");
}
assert.equal(root.querySelectorAll(".energy-chart-bar").length, 2);

button("产品库").click();
assert.equal(root.querySelector(".energy-product img").getAttribute("src"), products[0].image);
assert.match(root.querySelector(".energy-product").textContent, /EX-L01.*功率.*10 W.*办公走廊/);
button("插入方案").click();
await wait(1);
assert.equal(root.querySelectorAll(".energy-exhibit").length, 4);

const input = root.querySelector(".energy-prompt");
setInput(input, "请补充灯具更换后测量要求。");
root.querySelector(".energy-send").click();
await wait(1);
assert.equal(input.value, "");
assert.match(anchor("p3").textContent, /现场复测/);
assert.match(root.querySelector(".energy-timeline").textContent, /已补充节能说明/);
assert(!byText("a", "下载 DOC").hasAttribute("href"));
button("确认保存").click();
await wait(1);
assert.match(byText("a", "下载 DOC").href, /format=doc&workspace=/);
assert.match(byText("a", "下载 PDF").href, /format=pdf&workspace=/);
assert.equal(snapshot().state.outline.added[0].title, "复核资料");
assert.equal(snapshot().state.exhibits.find(item => item.kind === "image").title, "改造前照明");

workspace = "C:\\项目 B";
energy.workspaceChanged();
await wait(1);
assert.equal(field("area").textContent, "");
assert.equal(root.querySelectorAll(".energy-exhibit").length, 0);
assert(!byText("a", "下载 PDF").hasAttribute("href"));
await window.happyDOM.close();
console.log("Energy UI passed: categories, template fields, live formulas, imports, conflict selection, images, tables, charts, products, AI edits, downloads and project isolation.");
