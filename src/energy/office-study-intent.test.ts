import { strict as assert } from "node:assert";
import { test } from "node:test";
import { requests } from "./office-study-eval.js";
import { webUserInstruction } from "../entrypoint/webNextPrompt.js";
import { portfolioPreparationIntent, studyIntent } from "./office-study-intent.js";
import { officeToolExamples } from "./office-tool-eval.js";
import { routeOfficeToolRequest } from "./office-tool-routing.js";

test("handwritten study requests measure route accuracy and clarification recall separately", t => {
  const seen = new Set<string>();
  const misses: { text: string; expected: string; actual: string }[] = [];
  let routed = 0, expectedStudies = 0, exactGoals = 0, clarifications = 0, falseStarts = 0;
  for (const [expected, texts] of Object.entries(requests)) for (const text of texts) {
    assert.ok(!seen.has(text), text);
    seen.add(text);
    const result = studyIntent(text);
    const actual = result.kind === "study" ? result.objective : result.kind;
    const isStudy = expected !== "none" && expected !== "clarify";
    if ((isStudy ? "study" : expected) === result.kind) routed++;
    if (isStudy) { expectedStudies++; if (actual === expected) exactGoals++; }
    if (expected === "clarify" && result.kind === "clarify" && result.question.trim()) clarifications++;
    if (!isStudy && result.kind === "study") falseStarts++;
    if (actual !== expected) misses.push({ text, expected, actual });
  }
  const total = seen.size;
  t.diagnostic(JSON.stringify({ dataset: "authored-study-v1", total, routed, expectedStudies, exactGoals, falseStarts,
    expectedClarifications: requests.clarify.length, clarifications, misses }));
  assert.ok(total >= 100);
  assert.ok(routed / total >= 0.95);
  assert.ok(exactGoals / expectedStudies >= 0.95);
  assert.equal(clarifications, requests.clarify.length);
  assert.equal(falseStarts, 0);
  assert.deepEqual(misses, []);
});

test("study routing leaves single-measure tools, lookup and editor requests to the existing handlers", () => {
  for (const [, text] of officeToolExamples) assert.equal(studyIntent(text).kind, "none", text);
});

test("Web routing keeps the user's instruction separate from attachments, goals and calculation constraints", () => {
  const auditRequest = "根据能源审计报告测算并按资本金 IRR 比选组合";
  assert.deepEqual(studyIntent(auditRequest), { kind: "study", objective: "equity_irr", audit: true });
  assert.deepEqual(studyIntent("根据能源审计报告提取诊断要点并进行比选"), { kind: "study", objective: "all", audit: true });
  assert.deepEqual(studyIntent("开始执行组合比选与敏感性分析"), { kind: "study", objective: "all" });
  const onlyRead = "只查看能源审计报告里的比选测算结果";
  for (const text of [onlyRead, "请核对能源审计报告的比选测算结果", "看一下能源审计报告的比选测算结果", "先别按 IRR 出方案", "总输入功率怎么计算？"]) {
    assert.equal(studyIntent(text).kind, "none", text);
    assert.match(portfolioPreparationIntent(text).question ?? "", /新建比选需要明确的执行指令/u, text);
  }
  assert.deepEqual(studyIntent("请形成供热气候补偿分档工具"), { kind: "none" });
  assert.match(portfolioPreparationIntent("请形成供热气候补偿分档工具").question ?? "", /明确说明/u);
  assert.match(portfolioPreparationIntent("今天星期几").question ?? "", /明确说明/u);
  assert.deepEqual(portfolioPreparationIntent("基于签认基线生成组合候选"), {});
  assert.deepEqual(portfolioPreparationIntent("就按资本金 IRR"), { objective: "equity_irr" });
  assert.deepEqual(studyIntent("按全投资内部报酬率"), { kind: "study", objective: "project_irr" });
  assert.match(portfolioPreparationIntent("打开照明优化参数卡").question ?? "", /专项工具卡/u);
  assert.match(portfolioPreparationIntent("打开光伏和照明测算卡").question ?? "", /先打开哪一项/u);
  for (const text of ["照明和光伏的组合按资本金 IRR 排序", "请分别列出照明和光伏的档位，之后按资本金 IRR 正式比选组合"]) {
    assert.deepEqual(studyIntent(text), { kind: "study", objective: "equity_irr" });
    assert.deepEqual(portfolioPreparationIntent(text), { objective: "equity_irr" });
  }
  assert.match(portfolioPreparationIntent("总投资不超过 30 万元，按 IRR 比选组合").question ?? "", /全投资 IRR.*资本金 IRR/u);
  const qualified = "预算上限 30 万元，排除照明，按资本金 IRR 比选组合";
  assert.equal(studyIntent(qualified).kind, "none");
  assert.deepEqual(portfolioPreparationIntent(qualified), { objective: "equity_irr" });
  const alsoRead = "请核对现有台账，然后按资本金 IRR 比选组合";
  assert.deepEqual(portfolioPreparationIntent(alsoRead), { objective: "equity_irr" });
  const attachment = ["[用户引用的工作区文件，请使用文件工具读取]", "- \"测算.xlsx\" (1200 字节)",
    "[/用户引用的工作区文件]", auditRequest].join("\n");
  assert.equal(webUserInstruction(attachment), "");
  assert.match(portfolioPreparationIntent(webUserInstruction(attachment)).question ?? "", /请明确说明/u);
  assert.equal(webUserInstruction(`${onlyRead}\n\n${attachment}`), onlyRead);
  const submitted = `打开雨水回用测算卡，目标节水率 3%\n\n${attachment}\n目标节水率 5%`;
  assert.deepEqual(routeOfficeToolRequest(webUserInstruction(submitted)), { kind: "open", tool: "rainwater", parameters: { targetRatePct: 3 } });
});
