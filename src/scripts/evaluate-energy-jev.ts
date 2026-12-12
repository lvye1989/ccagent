import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { evaluateOfficeDecisions } from "../energy/office-decision-evaluation.js";

const usage = `用法：node --import tsx src/scripts/evaluate-energy-jev.ts [--outcomes FILE.json] RUN.json [RUN.json ...]
      node --import tsx src/scripts/evaluate-energy-jev.ts [--outcomes FILE.json] SCHEMES_DIRECTORY

传入工作台保存的原始比选 JSON，或包含 UUID.json 文件的 schemes 目录。脚本只读，输出分组统计 JSON。
同一比选保留最高修订版，按决策后端、模型、策略版本及技术／财务范围分别统计。
工程师选案与独立接受结果分别评估。没有实际接受或拒绝记录时可以省略 --outcomes。

--outcomes 格式为 JSON 数组，每项需要：
  runId           比选记录 ID
  runFingerprint  输入集中该比选最新版的 fingerprint
  candidateId     当时向客户提交的推荐候选 ID
  accepted        客户实际接受为 true，明确拒绝为 false
  observedAt      版本审定后（未审定则创建后）的 ISO 8601 结果观测时间，带时区
  sourceRef       已人工核实的客户接受或拒绝证据编号
  verifiedBy      核实该证据的人员
  heldOut         true，未用于拟合或调整策略的留出样本

工作台审定、未回复和计量结算记录均不能替代客户接受或拒绝的证据。
项目覆盖按已签认基线内的项目名称去重，供判断样本覆盖。
总体 Top-1 将未进入候选短名单的审定方案计为未命中。选案 Brier 仅统计有至少两个候选且审定方案在短名单内的样本。
校准诊断按固定概率分箱输出样本数、平均预测和实际比例。ECE 是各箱预测与实际比例绝对误差的样本加权平均。
选案诊断使用推荐候选的概率和工程师是否选中该候选，接受诊断仅使用独立留出的客户接受或拒绝结果。
选案统计衡量与工程师审定的一致性。要独立验证，应另行选取未用于调参的项目及其原始记录。
仅评估现有结果，未拟合校准参数。`;

const maxFileBytes = 16 * 1024 * 1024;
const runFile = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/u;

async function jsonFile(file: string, label: string): Promise<unknown> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > maxFileBytes) throw new Error("invalid JSON file");
    return JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/u, ""));
  } catch {
    throw new Error(`无法读取${label}。请提供不超过 16 MiB 的有效 JSON 文件。`);
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: "boolean", short: "h" }, outcomes: { type: "string" },
  } });
  if (values.help) { console.log(usage); return; }
  if (!positionals.length) throw new Error("请指定比选记录文件或目录。使用 --help 查看输入要求。");
  const records: unknown[] = [];
  for (const [index, entry] of positionals.entries()) {
    const info = await lstat(entry).catch(() => undefined);
    const label = `第 ${index + 1} 个比选输入`;
    if (info?.isDirectory()) {
      const files = await readdir(entry, { withFileTypes: true }).catch(() => undefined);
      if (!files) throw new Error(`无法读取${label}目录。`);
      const names = files.filter(file => file.isFile() && runFile.test(file.name)).map(file => file.name).sort();
      for (const [item, name] of names.entries()) records.push(await jsonFile(path.join(entry, name), `${label}目录内第 ${item + 1} 份记录`));
    } else {
      records.push(await jsonFile(entry, label));
    }
  }
  if (!records.length) throw new Error("输入目录中没有找到比选记录 JSON 文件。");
  const outcomes = values.outcomes === undefined ? [] : await jsonFile(values.outcomes, "接受结果输入");
  console.log(JSON.stringify(evaluateOfficeDecisions(records, outcomes), null, 2));
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "评估失败。");
  process.exitCode = 1;
}
