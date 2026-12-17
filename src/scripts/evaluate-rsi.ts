import { readFile } from "node:fs/promises";
import { baselineDifferences, evaluateRsi } from "../energy/office-rsi-eval.js";
import { runRegression } from "../energy/office-rsi-gate.js";

const report = await evaluateRsi();
const baseline = JSON.parse(await readFile(new URL("../energy/office-rsi-baseline.v1.json", import.meta.url), "utf8"));
const differences = baselineDifferences(baseline, report);
const gate = await runRegression(async () => report);
if (process.argv.includes("--json")) console.log(JSON.stringify({ report, differences, gate }, null, 2));
else {
  const { extraction, routing: { tools, study }, calibration, reports } = report;
  console.log("RSI v1 · 离线回归（固定语料、冻结模型回复和合成标签）");
  console.log("抽取", extraction.correct, "/", extraction.expected, "错误自动入库", extraction.accepted - extraction.correct);
  console.log("路由", tools.correct, "/", tools.total, "研究", study.correct, "/", study.total, "误启动", tools.falseStarts + study.falseStarts);
  console.log("校准", calibration.status, "训练/留出", calibration.training, "/", calibration.holdout);
  for (const [name, pair] of [["工程师", calibration.choice], ["客户", calibration.acceptance]] as const) {
    if (pair) console.log(name, "Brier", pair.raw.brier, "→", pair.calibrated.brier, "ECE", pair.raw.ece, "→", pair.calibrated.ece);
  }
  console.log("正式报告", reports.blocked, "/", reports.total, "漏拦截", reports.missed, "误拦截", reports.falseBlocks);
  if (differences.length || gate.failures.length) console.error("回归闸门未通过", ...gate.failures, ...differences);
  else console.log("PASS · 四组基线、召回切换与回滚验证通过");
}
if (differences.length || gate.failures.length) process.exitCode = 1;
