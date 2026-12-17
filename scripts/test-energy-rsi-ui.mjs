import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { createFeedbackPanel } from "../web/energy-feedback.js";

const window = new Window();
globalThis.document = window.document;
const record = { adminSurface: "proposal" };
const calls = [];
const proposal = { id: 'review', kind: 'manual_calibration', label: '技术筛选', topic: '校准', evidence: '10 个答复', action: '复核本期金额' };
const commands = [];
const page = createFeedbackPanel({
  canInteract: () => true, getTaskTitle: () => "项目标题",
  async rsiAnalysis(owner, projectId, snapshot, signal, command) {
    assert.equal(owner, record);
    calls.push({ projectId, snapshot, signal });
    if (snapshot) return;
    const measures = projectId ? [] : [
      { metric: "节电量", unit: "kWh", mape: 0.1, mae: 10, bias: -10, count: 1, skipped: 0 },
      { metric: "项目净收益", unit: "元", mape: null, mae: null, bias: null, count: 0, skipped: 1 },
    ];
    if (command) commands.push(command);
    const state = { approve: "approved", apply: "applied", rollback: "rolled_back" }[command?.action];
    const version = commands.length ? String(commands.length).repeat(64) : "d".repeat(64);
    return { snapshot: version, workflow: { snapshot: version, revision: commands.length, batch: 10, mode: "auto",
      pending: !state && !projectId ? [proposal] : [], history: state ? [{ ...proposal, status: state, canApply: state === "approved",
        tracking: state === "applied" ? { count: 2, baseline: 0.12, applied: 0.1 } : null,
        events: [{ ...command, at: "2026-01-01T00:00:00Z", revision: commands.length }] }] : [] }, projects: [{ title: "<unsafe>大楼", projectId: "A" }],
      coverage: { periods: measures.length, netVerified: 0, comparable: 1, excluded: 1, legacy: 0 }, metrics: measures,
      rows: measures.map(m => ({ metric: m.metric, projectId: "A", scheme: "s1", unit: m.unit, year: "2024",
        predicted: 100, actual: m.count ? 90 : null, relative: m.count ? -0.1 : null, candidate: "C1", reason: m.count ? "" : "缺少凭证" })),
      customer: { count: 0, rows: [], paired: { count: 0, before: { brier: null }, after: { brier: null }, gain: null } },
      suggestions: [{ topic: "可比性", evidence: "缺少凭证", action: "复核本期金额" }] };
  },
}, record);
document.body.append(page.panel);
const find = label => [...page.panel.querySelectorAll("button")].find(b => b.textContent === label);
try {
  find("实绩看板").click();
  await delay(0);
  const board = page.panel.querySelector(".rsi-dashboard");
  assert.equal(board.hidden, false);
  assert.match(board.textContent, /10%.*复核本期金额.*-10%/u);
  assert.equal(board.querySelector("unsafe"), null);
  const metric = board.querySelector('select[aria-label="明细指标"]');
  metric.value = "项目净收益";
  metric.dispatchEvent(new window.Event("change"));
  assert.equal(board.querySelectorAll(".rsi-box:last-of-type tbody tr").length, 1);
  find("下载分析与源数据 Excel").click();
  await delay(0);
  assert.equal(calls[1].snapshot, "d".repeat(64));
  const selection = board.querySelector('select[aria-label="分析项目"]');
  selection.value = "A";
  selection.dispatchEvent(new window.Event("change"));
  await delay(0);
  assert.equal(calls[2].projectId, "A");
  assert.match(board.textContent, /暂无可用实绩/u);
  assert.doesNotMatch(board.textContent, /-10%/u);
  selection.value = "";
  selection.dispatchEvent(new window.Event("change"));
  await delay(0);
  find("审核通过").click();
  await delay(0);
  assert.match(board.textContent, /请填写操作依据/);
  assert.equal(commands.length, 0);
  for (const [label, action, version] of [["审核通过","approve","d"],["应用策略","apply","1"],["回滚策略","rollback","2"]]) {
    board.querySelector(".rsi-review input").value = "<unsafe>证据";
    find(label).click();
    await delay(0);
    assert.deepEqual(commands.at(-1), { action, note: "<unsafe>证据", id: "review", snapshot: version.repeat(64) });
    assert.equal(board.querySelector("unsafe"), null);
    if (action === "apply") assert.match(board.textContent, /跟踪 2 项/);
  }
  assert.match(board.textContent, /已回滚/);
  assert.equal(find("应用策略"), undefined);
  find("下载分析与源数据 Excel").click();
  await delay(0);
  assert.equal(calls.at(-1).snapshot, "3".repeat(64));
  page.close();
  assert.doesNotMatch(board.textContent, /大楼/u);
  console.log("通过实绩看板的项目切换、指标筛选、空状态、审核应用、跟踪回滚、快照下载及文本转义检查。");
} finally { page.close(); await window.happyDOM.close(); }
