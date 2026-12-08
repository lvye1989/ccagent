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
    { id: "area", label: "建筑面积", unit: "㎡", classification: "input" },
    { id: "factor", label: "单位面积耗电量", unit: "kWh/㎡", classification: "input" },
    { id: "total", label: "年度用电量", unit: "kWh", automatic: true, classification: "calculated" },
  ],
  blocks: [
    paragraph("p0", "title", ["合同能源管理项目前期方案"]),
    paragraph("p1", "h1", ["一、节能潜力"]),
    paragraph("p2", "p", ["建筑面积 ", { field: "area" }, " ㎡；年度用电量 ", { field: "total" }, " kWh。"], ["total"]),
    paragraph("p3", "p", ["照明 120 kWh，空调 250 kWh。"]),
    { id: "t0", kind: "table", rows: [[[paragraph("t0-r0-c0-p0", "p", ["面积 ", { field: "area" }])]]] },
    { id: "tBenchmark", kind: "table", cellSpans: [[[1, 2], [2, 1]], [[1, 0], [1, 1], [1, 1]]], rows: [
      [[paragraph("tBenchmark-r0-c0-p0", "p", ["区域"])], [paragraph("tBenchmark-r0-c1-p0", "p", ["定额"])]],
      [[paragraph("tBenchmark-r1-c0-p0", "p", [""])], [paragraph("tBenchmark-r1-c1-p0", "p", ["基准值"])], [paragraph("tBenchmark-r1-c2-p0", "p", ["引导值"])]],
    ] },
    paragraph("p4", "h2", ["1.1 设备清单"]),
    paragraph("p5", "h3", ["1.1.1 运行资料"]),
    paragraph("p6", "h1", ["2 实施安排"]),
  ],
};
const products = [{ id: "EX-L01", type: "LED 筒灯", image: "/energy/product-ex-l01.jpg", parameters: [{ label: "功率", value: "10 W" }], usage: "办公走廊", source: "示例规格" }];
const snapshots = new Map();
const calls = [];
let workspace = "C:\\项目 A";
const importRead = Promise.withResolvers();
const importModel = Promise.withResolvers();
const finishImport = Promise.withResolvers();
let activeImportId;
let extractionPhase = "reading";
const reportStarted = Promise.withResolvers();
const reportRetried = Promise.withResolvers();
const finishReport = Promise.withResolvers();
const editStarted = Promise.withResolvers();
const failEdit = Promise.withResolvers();
const chatProgressSignals = new Map();
let activeChat;
let retryingChapter = false;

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
    if (route.startsWith("/api/energy/import-progress?")) {
      const query = new URLSearchParams(route.split("?")[1]);
      assert.equal(query.get("id"), activeImportId);
      assert.equal(query.get("workspace"), workspace);
      const progress = { phase: extractionPhase, totalFiles: 1, fileIndex: 1, fileName: "调研.docx", completedFiles: 0, filled: 0 };
      if (extractionPhase === "reading") importRead.resolve();
      else {
        Object.assign(progress, { model: "本机测试", modelLocal: true, chunksDone: 1, chunksTotal: 2 });
        importModel.resolve();
      }
      return { progress };
    }
    if (route.startsWith("/api/energy/chat-progress?")) {
      const query = new URLSearchParams(route.split("?")[1]);
      assert.equal(query.get("id"), activeChat.chatId);
      assert.equal(query.get("workspace"), workspace);
      assert.equal(options.signal.aborted, false);
      chatProgressSignals.set(activeChat.chatId, options.signal);
      if (activeChat.message === "请根据调研资料生成报告") {
        (retryingChapter ? reportRetried : reportStarted).resolve();
        return { progress: { mode: "report", phase: "model", totalChapters: 4, completedChapters: retryingChapter ? 2 : 1,
          activeChapters: ["第 2 章 合作模式"], retryingChapters: retryingChapter ? ["第 2 章 合作模式"] : [] } };
      }
      if (activeChat.message === "请测试修改失败") {
        editStarted.resolve();
        return { progress: { mode: "edit", phase: "model" } };
      }
      return { progress: null };
    }
    if (body) {
      assert.equal(body.revision, state.revision);
      if (route.endsWith("/chat")) {
        assert.match(body.chatId, /^[\da-f-]{36}$/);
        activeChat = body;
        if (body.message === "请测试修改失败") {
          await failEdit.promise;
          throw new Error("第 2 章 合作模式处理失败，请重试。");
        }
      }
      state.revision++;
      if (route.endsWith("/chat") && body.message === "为什么当前计算显示待核？") {
        assert.equal(body.values.area, "");
        state.messages.push({ id: "question", role: "user", text: body.message }, { id: "answer", role: "assistant", text: "需要复核建筑面积。" });
        return structuredClone({ ...current, chatMode: "query", calculations: calculations(state.values) });
      }
      state.values = body.values;
      state.edits = body.edits;
      state.outline = body.outline;
      for (const item of state.exhibits) if (item.kind === "image" && Object.hasOwn(body.imageCaptions, item.id)) item.title = body.imageCaptions[item.id];
      state.savedAt = null;
      const action = route.split("/").at(-1);
      if (action === "import") {
        assert.equal(body.files[0].name, "调研.docx");
        assert.match(body.importId, /^[\da-f-]{36}$/);
        activeImportId = body.importId;
        await finishImport.promise;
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
        if (body.message === "请根据调研资料生成报告") {
          await finishReport.promise;
          state.edits.p3 = "整稿已根据已核对的灯具台账编制。";
          return structuredClone({ ...current, chatMode: "report", calculations: calculations(state.values) });
        }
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
const fieldSlot = id => field(id).parentElement;
const anchor = id => root.querySelector(`[data-energy-anchor="${id}"]`);
const paragraphText = id => anchor(id).querySelector(".energy-paragraph-text");
const setInput = (input, value) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
const tab = (input, options = {}) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, ...options }));
const setField = (input, value, inputType = "insertText") => { input.textContent = value; input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType })); };
const key = (target, key, shiftKey = false) => target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, ctrlKey: true, bubbles: true, cancelable: true }));
const context = id => anchor(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 30 }));
const headingTexts = () => [...root.querySelectorAll(".energy-paper .energy-paragraph:not([hidden]) > :is(h3, h4, h5):not([hidden])")].map(node => node.textContent);
function editText(editor, node, start, end, replacement, inputType = "insertText") {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  const event = { bubbles: true, cancelable: true, inputType, data: replacement || null };
  assert.equal(editor.dispatchEvent(new InputEvent("beforeinput", event)), true);
  // happy-dom dispatches beforeinput without applying the browser's editing operation.
  range.deleteContents();
  if (replacement) {
    const inserted = document.createTextNode(replacement);
    range.insertNode(inserted);
    window.getSelection().collapse(inserted, replacement.length);
  } else window.getSelection().collapse(range.startContainer, range.startOffset);
  editor.dispatchEvent(new InputEvent("input", event));
}
const addFile = (selector, file) => {
  const input = root.querySelector(selector);
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

energy.open();
assert.deepEqual([...root.querySelectorAll("[data-energy-type]")].map(node => [node.dataset.energyType, node.disabled]), [["office", false], ["hospital", true], ["school", true], ["factory", true]]);
button("办公楼合同能源管理").click();
await wait(1);
const input = root.querySelector(".energy-prompt");
const suggestionHint = root.querySelector(".energy-prompt-hint");
input.focus();
assert.equal(tab(input), true);
assert.equal(input.value, "");
assert.equal(suggestionHint.hidden, true);
button("编辑方案").click();
assert(!root.querySelector("#energy-drawer").classList.contains("hidden"));
assert.equal(fieldSlot("area").dataset.placeholder, "「建筑面积 待输入」");
assert.equal(fieldSlot("area").hasAttribute("data-empty"), true);
assert.equal(field("area").getAttribute("contenteditable"), "plaintext-only");
assert.equal(fieldSlot("total").dataset.placeholder, "「待核」");
assert.equal(fieldSlot("total").hasAttribute("data-empty"), true);
assert.match(field("total").getAttribute("aria-label"), /（自动计算）$/);
assert.match(field("total").title, /待核 建筑面积、单位面积耗电量/);
assert.equal(field("total").getAttribute("contenteditable"), "false");
assert.equal(button("恢复").disabled, true);
field("total").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 30 }));
button("填写所需参数").click();
assert.deepEqual([...root.querySelectorAll(".energy-parameter > span")].map(label => label.textContent), ["建筑面积（㎡）", "单位面积耗电量（kWh/㎡）"]);
root.querySelector('[aria-label="关闭对话框"]').click();
assert.equal(anchor("tBenchmark").querySelector("td").rowSpan, 2);
assert.equal(anchor("tBenchmark").querySelector("td + td").colSpan, 2);
assert.equal(anchor("tBenchmark").querySelectorAll("tr:nth-child(2) td").length, 2);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 待核");
assert.deepEqual([...root.querySelector(".energy-formula-detail").children].map(node => node.textContent), ["建筑面积 × 单位面积耗电量", "需核对 建筑面积、单位面积耗电量", "填写参数"]);
field("area").click();
assert.equal(document.activeElement, field("area"));
field("area").blur();
field("area").append(document.createElement("br"));
field("area").dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
assert.equal(field("area").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), false);
assert.equal(document.activeElement, field("area"));
assert.equal(window.getSelection().anchorNode, field("area"));
assert.equal(window.getSelection().anchorOffset, 0);
assert.equal(fieldSlot("area").hasAttribute("data-empty"), true);
assert.equal(fieldSlot("area").dataset.placeholder, "「建筑面积 待输入」");
assert.equal(fieldSlot("area").textContent, "");
setField(field("area"), "500");
assert.deepEqual([...root.querySelectorAll('[data-energy-field="area"]')].map(node => node.textContent), ["500", "500"]);
assert.deepEqual([...root.querySelectorAll('[data-energy-slot="area"]')].map(node => node.hasAttribute("data-empty")), [false, false]);
assert.equal(field("area").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), true);
assert.equal(field("area").textContent, "500");
assert.equal(key(field("area"), "c"), true);
assert.equal(key(field("area"), "v"), true);
setField(field("area"), "600", "insertFromPaste");
assert.equal(key(field("area"), "z"), false);
assert.equal(field("area").textContent, "500");
key(field("area"), "z");
assert.equal(field("area").textContent, "");
assert.equal(fieldSlot("area").hasAttribute("data-empty"), true);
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
assert.equal(fieldSlot("total").hasAttribute("data-empty"), false);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 10,000 kWh");
key(root.querySelector(".energy-paper"), "z");
await wait(330);
assert.equal(root.querySelector(".energy-formula summary").textContent, "年度用电量 待核");
key(root.querySelector(".energy-paper"), "y");
await wait(330);
assert.equal(field("total").textContent, "10,000");

const mixed = paragraphText("p2");
assert.equal(mixed.getAttribute("contenteditable"), "plaintext-only");
const originalMixedText = mixed.textContent;
mixed.click();
mixed.focus();
assert.equal(paragraphText("p2"), mixed);
assert.equal(mixed.textContent, originalMixedText);
assert.equal(root.querySelector("dialog").open, false);
editText(mixed, mixed.firstChild, 0, "建筑面积".length, "核定后的建筑面积");
assert.equal(paragraphText("p2"), mixed, "Input must retain the same paragraph DOM and active caret");
assert.equal(document.activeElement, mixed);
assert.match(mixed.textContent, /核定后的建筑面积 500.*年度用电量 10,000/);
assert.equal(mixed.querySelector('[data-energy-field="total"]').getAttribute("contenteditable"), "false");
button("撤销").click();
assert.equal(paragraphText("p2").textContent, originalMixedText);
assert.equal(button("恢复").disabled, false);
button("恢复").click();
assert.match(paragraphText("p2").textContent, /核定后的建筑面积 500.*年度用电量 10,000/);
context("p2");
button("恢复模板文字").click();
assert.equal(paragraphText("p2").textContent, originalMixedText);
button("撤销").click();
assert.match(paragraphText("p2").textContent, /核定后的建筑面积 500.*年度用电量 10,000/);

let prose = paragraphText("p3");
prose.focus();
const endOfProse = prose.firstChild.textContent.length;
editText(prose, prose.firstChild, endOfProse, endOfProse, "临时复核。");
assert.match(prose.textContent, /临时复核。$/);
const extra = prose.lastChild.textContent === "临时复核。" ? prose.lastChild
  : [...prose.childNodes].find(node => node.textContent === "临时复核。");
assert.ok(extra);
editText(prose, extra, 0, extra.textContent.length, "", "deleteContentBackward");
assert.match(prose.textContent, /^照明 120 kWh，空调 250 kWh。$/);

const cell = paragraphText("t0-r0-c0-p0");
cell.focus();
editText(cell, cell.firstChild, 0, "面积".length, "台账面积");
assert.match(cell.textContent, /台账面积 500/);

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
const title = anchor("p1").querySelector(".energy-heading-title");
title.focus();
editText(title, title.firstChild, 0, title.textContent.length, "能耗复核");
assert.equal(headingTexts()[0], "1 能耗复核");
assert.match(root.querySelector(".energy-outline").textContent, /1 能耗复核/);

addFile("#energy-survey-input", new File(["synthetic"], "调研.docx"));
assert.match(root.querySelector(".energy-status").textContent, /正在准备上传.+第 1\/1 份.+调研\.docx/u);
await importRead.promise;
await wait(1);
assert.match(root.querySelector(".energy-status").textContent, /正在读取文件.+第 1\/1 份.+调研\.docx/u);
assert.equal(root.querySelector('progress[aria-label="已处理文件数"]').max, 1);
assert.equal(root.querySelector('progress[aria-label="已处理文件数"]').value, 0);
extractionPhase = "model";
await importModel.promise;
await wait(1);
assert.match(root.querySelector(".energy-status").textContent, /正在用本地模型 本机测试抽取资料.+已抽取 1\/2 段/u);
const importProgressCalls = () => calls.filter(({ route }) => route.startsWith("/api/energy/import-progress?")).length;
const progressPolls = importProgressCalls();
finishImport.resolve();
await wait(1);
assert.equal(root.querySelector(".energy-source strong").textContent, "调研.docx");
assert.equal(root.querySelector(".energy-status progress"), null);
await wait(1050);
assert.equal(importProgressCalls(), progressPolls);
assert.match(root.querySelector(".energy-conflict").textContent, /确认建筑面积/);
root.querySelector(".energy-conflict-option").click();
await wait(1);
assert.equal(field("area").textContent, "800");
assert.equal(root.querySelectorAll(".energy-conflict").length, 0);
assert.match(paragraphText("p2").textContent, /核定后的建筑面积 800.*年度用电量 16,000/);
assert.match(paragraphText("t0-r0-c0-p0").textContent, /台账面积 800/);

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

setInput(input, "请补充灯具更换后测量要求。");
assert.equal(tab(input), true);
assert.equal(input.value, "请补充灯具更换后测量要求。");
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
assert.equal(snapshot().state.edits.p1, "能耗复核");
assert.equal(snapshot().state.exhibits.find(item => item.kind === "image").title, "改造前照明");
const mixedEdit = snapshot().state.edits.p2;
const cellEdit = snapshot().state.edits["t0-r0-c0-p0"];
assert.ok(Array.isArray(mixedEdit) && Array.isArray(cellEdit));
assert.deepEqual(mixedEdit.filter(part => typeof part !== "string"), [{ field: "area" }, { field: "total" }]);
assert.deepEqual(cellEdit.filter(part => typeof part !== "string"), [{ field: "area" }]);

const savedProse = paragraphText("p3");
savedProse.focus();
editText(savedProse, savedProse.firstChild, 0, 0, "追加：");
assert(!byText("a", "下载 DOCX").hasAttribute("href"));
button("撤销").click();
assert.match(byText("a", "下载 DOCX").href, /format=docx&workspace=/);
button("恢复").click();
assert(!byText("a", "下载 DOCX").hasAttribute("href"));
assert.match(paragraphText("p3").textContent, /^追加：/);

setField(field("area"), "");
setInput(input, "为什么当前计算显示待核？");
root.querySelector(".energy-send").click();
await wait(340);
assert.equal(snapshot().state.values.area, "800");
assert.equal(field("area").textContent, "");
assert.equal(fieldSlot("total").dataset.placeholder, "「待核」");
assert.equal(fieldSlot("total").hasAttribute("data-empty"), true);
assert.equal(field("total").textContent, "");
assert.match(paragraphText("p3").textContent, /^追加：/);
assert.match(root.querySelector(".energy-timeline").textContent, /需要复核建筑面积/);

setField(field("area"), "800");
root.querySelector('[aria-label="关闭方案编辑"]').click();
assert(root.querySelector("#energy-drawer").classList.contains("hidden"));
input.focus();
assert.equal(input.placeholder, "请根据调研资料生成报告");
assert.equal(suggestionHint.hidden, false);
assert.equal(tab(input, { shiftKey: true }), true);
assert.equal(tab(input, { isComposing: true }), true);
assert.equal(input.value, "");
const chatCount = calls.filter(({ route }) => route === "/api/energy/chat").length;
assert.equal(tab(input), false);
assert.equal(input.value, "请根据调研资料生成报告");
assert.equal(document.activeElement, input);
assert.equal(input.selectionStart, input.value.length);
assert.equal(suggestionHint.hidden, true);
assert.equal(root.querySelector(".energy-send").disabled, false);
assert.equal(calls.filter(({ route }) => route === "/api/energy/chat").length, chatCount);
assert.equal(tab(input), true);
root.querySelector(".energy-send").click();
const schemeMeter = () => root.querySelector('progress[aria-label="方案处理进度"]');
const energyStatus = root.querySelector(".energy-status");
assert.match(energyStatus.textContent, /正在准备方案/);
assert(schemeMeter() && !schemeMeter().hasAttribute("value"));
await reportStarted.promise;
await wait(1);
assert.equal(schemeMeter().max, 4);
assert.equal(schemeMeter().value, 1);
assert.match(energyStatus.textContent, /正在处理 第 2 章 合作模式/);
assert.match(energyStatus.textContent, /已完成 1\/4 章/);
retryingChapter = true;
await reportRetried.promise;
await wait(1);
assert.equal(schemeMeter().value, 2);
assert.match(energyStatus.textContent, /正在重试 第 2 章 合作模式/);
finishReport.resolve();
await wait(1);
assert.equal(schemeMeter(), null);
assert(!root.querySelector("#energy-drawer").classList.contains("hidden"));
assert.match(anchor("p3").textContent, /已核对的灯具台账/);
assert.equal(field("total").textContent, "16,000");

setInput(input, "请测试修改失败");
root.querySelector(".energy-send").click();
await editStarted.promise;
await wait(1);
assert.match(energyStatus.textContent, /正在修改方案/);
assert(schemeMeter() && !schemeMeter().hasAttribute("value"));
failEdit.resolve();
await wait(1);
assert.equal(schemeMeter(), null);
assert.match(energyStatus.textContent, /第 2 章 合作模式处理失败/);
assert.equal(input.value, "请测试修改失败");
const chatPollCount = () => calls.filter(({ route }) => route.startsWith("/api/energy/chat-progress?")).length;
const finishedChatPolls = chatPollCount();
assert([...chatProgressSignals.values()].every(signal => signal.aborted));
await wait(1050);
assert.equal(chatPollCount(), finishedChatPolls);

workspace = "C:\\项目 B";
energy.workspaceChanged();
await wait(1);
assert.equal(field("area").textContent, "");
assert.equal(root.querySelectorAll(".energy-exhibit").length, 0);
assert(!byText("a", "下载 PDF").hasAttribute("href"));
await window.happyDOM.close();
console.log("Energy UI passed: Tab prompt confirmation, chapter progress and polling cleanup, in-place text and cell edits, undo and redo, retained data fields, formulas, import, exports and project isolation.");
