import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Objective } from "./office-objectives.js";
import { webUserInstruction } from "../entrypoint/webNextPrompt.js";
import { portfolioPreparationIntent, studyIntent } from "./office-study-intent.js";
import { officeToolExamples } from "./office-tool-eval.js";
import { routeOfficeToolRequest } from "./office-tool-routing.js";

// Handwritten Chinese requests for offline regression. No user conversation logs.
const requests: Record<Objective | "all" | "clarify" | "none", string[]> = {
  npv: [
    "帮我按净现值给改造方案排序。", "按 NVP 出方案", "请生成ＮＰＶ最大的方案",
    "哪个组合的全投资净现值最高", "比选一下各档，项目净现值优先", "按项目投资 NPV 挑出最好的组合",
    "办公楼节能改造，优选净现值最大的方案", "按FNPV排个序", "用现有资料形成NPV优先的报告",
    "就按净现值给我一版", "把几套方案按全投资NVP从大到小排一下",
  ],
  equity_npv: [
    "给我资本金净现值最高的组合", "按股东 NPV 比选", "以自有资金净现值为准，输出改造方案",
    "麻烦按资本金口径的nvp再做一份方案", "股权净现值最高的方案帮我找出来", "按权益NPV排序",
    "比一下这几个组合的资本金净现值", "站在股东角度按净现值优选",
  ],
  project_irr: [
    "按全投资IRR给方案排序", "按项目投资内部收益率比选", "全投资 IRR 最高的组合给我一份",
    "这次按项目IRR优选", "按全部投资内部收益率出一版改造报告", "按项目现金流选出内部收益率最高的组合",
    "跑一遍全投资税后IRR方案", "请做FIRR比选", "按项目口径的内含报酬率比较几套方案",
  ],
  equity_irr: [
    "选出资本金IRR最高的方案", "股东内部收益率优先，给我个方案", "出一份自有资金IRR优先的组合报告",
    "按资本金内部收益率优选", "资本金口径的内部报酬率排一下", "比较各组合的权益IRR",
    "用资本金 I R R 做方案比选", "生成按股权内部收益率排序的方案", "哪套方案的资本金税后IRR最好",
  ],
  fast_payback: [
    "按静态回收期最短出方案", "请用静态投资回收期对比", "给我静态回本最快的组合",
    "不折现，按资金回收周期做比选", "按静态回款周期排个序", "比较一下各个方案未折现的回本年限",
    "哪种组合不考虑资金时间价值回本最快", "做一份静态回收年限最短的报告",
  ],
  discounted_payback: [
    "按动态回收期出方案", "动态投资回收期越短越好，选一个组合", "按折现后的回本周期比选",
    "考虑资金时间价值，给我回本最快的方案", "动态回款周期重新排序", "贴现回收期最短的改造方案帮我选出来",
    "做一份动态回收年限最短的比选报告", "按动态回本速度优选",
  ],
  economy: [
    "推荐最省钱的改造方案", "总投资最低的方案给我一份", "比选一下哪套组合投入最少",
    "按最小投资选一个", "给我最经济的节能改造方案", "初始投资最少，出一份报告",
    "哪套方案建设投入最小", "比较这几套方案，前期投资越低越好", "用最少的钱做改造，给我个组合",
  ],
  carbon: [
    "请出一份减碳量最大的报告", "比选时年减排量优先", "帮我挑出最能降碳的组合",
    "以低碳为目标优选", "选出碳排放最低的方案", "按二氧化碳减排量排名", "出方案，减碳最多的排最前",
    "我要年减碳量最高的方案", "请把各改造措施组合按减碳效果排序",
  ],
  balanced: [
    "给我一份综合评分最高的改造报告", "请按综合得分优选", "改造措施做一次综合排序",
    "综合考虑投资、回收期和减碳量，推荐一套方案", "帮我给各方案综合打分", "做个均衡的组合方案",
    "兼顾减排和净现值，给我一个组合", "想要综合最优的方案",
  ],
  all: [
    "请根据项目资料分析用能现状和问题，提出改造措施。在相同约束下开展多目标方案比选，分别比较全投资和资本金 NPV、IRR、静态和动态回收期、总投资、年减碳量及综合评分。说明取舍和待核数据，生成改造报告。",
    "请根据调研资料生成合同能源管理改造比选报告", "做一次组合比选", "办公楼节能改造方案比选",
    "跑一下所有目标的方案", "分别按NPV、IRR、回款周期、投资最少和减碳形成方案",
    "请把全投资和资本金的IRR都做个比选", "把静态和动态回收期都比一下", "按各项目标生成改造报告",
    "请编制办公楼合同能源管理方案比选报告", "辉县政府大院，麻烦出一份节能改造多目标报告", "多目标比选跑一遍",
    "对各措施组合进行比选", "比较所有方案", "把照明和光伏放在一起进行组合比选",
    "生成方案比选报告", "请推荐减碳和NPV各自最好的方案", "9个导向都给我出个改造报告",
  ],
  clarify: [
    "按IRR给我方案", "IRR", "帮我选择内部收益率最高的方案", "比选一下各个组合的IRR",
    "做一份内部收益率最优的报告", "哪个方案IRR最高", "按IRR优先给出组合", "内部报酬率排名",
    "请按回收期最短比选", "回款周期越短越好，生成方案", "优选最快回本的组合", "按回本速度排一下",
    "给出回款最快的一套方案", "给我最优改造方案", "净现值还是减碳，帮我挑一个方案",
    "按税前IRR出报告", "按净现值最低的标准比选", "推荐投资回收期最长的组合", "按节电量最高优选改造方案",
    "全投资还是资本金 IRR，帮我选一套组合", "给我选回报率最高的组合",
  ],
  none: [
    "请根据调研资料生成合同能源管理改造报告", "请编制办公楼合同能源管理方案", "辉县政府大院，麻烦出一份节能改造报告",
    "", "早上好", "今天天气怎样", "谢谢你", "暂不做组合比选", "先别按IRR出方案", "不要生成改造报告",
    "取消今天的多目标比选", "暂缓生成报告，等下周数据", "请不要再推荐减碳方案了", "不必比较资本金净现值",
    "不用做方案比选，只解释NPV", "禁止运行组合比选", "我没让你按碳排放最低出方案", "我不想看改造报告",
    "怎么按全投资IRR比选？", "什么叫资本金IRR", "静态回收期和动态回收期的区别", "IRR公式是什么",
    "NPV和IRR哪个更有用", "请对比一下IRR和NPV的含义", "只看昨天的比选报告", "为什么不选投资最少的方案",
    "打开方案比选记录", "查阅节能改造报告", "昨天的比选做完了吗", "导出低碳方案PDF", "下载所有方案",
    "改造报告第三章里把IRR改成全投资", "请将方案比选部分重新排版", "把折现率改成6%再做比选",
    "预算调整到40万再跑NPV组合", "修改假设后按资本金IRR推荐一个方案", "电价0.85，重新生成改造方案",
    "总投资不超过30万，给个减碳最高的方案", "增加一行减碳量到比选报告", "润色低碳方案的标题",
    "按合同期计算资本金IRR", "请单算一下全投资的净现值", "核对IRR比选的逐年现金流", "审计报告已上传",
    "帮我挑出收益最高的股票组合", "帮我生成销售报告", "推荐最省钱的旅游方案", "给我推荐装修组合方案",
    "我需要一段比较NPV的代码", "上次生成改造报告失败了", "今天在讨论方案比选", "上次的减碳方案很不错",
    "别按IRR出方案", "别比较减碳和净现值", "不根据NPV出方案", "对比下改造前后用能情况",
    "上面的组合比选挺不错", "请推荐办公楼降噪材料", "今天在聊NPV优先的方案", "帮我推荐最省钱的出行方案",
    "比较一下节能改造合同中的条款", "出一份审计报告对比各年减排", "比较NPV和IRR", "写一个选择投资最少的逻辑",
  ],
};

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
