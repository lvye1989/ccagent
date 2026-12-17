import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getProjectPathInfo, shouldIgnoreMemory } from "../context/memory/memdir.js";
import type { ExecutionEvent, ExecutionRecorder } from "../session/execution.js";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { evaluateStrategies, recallStrategies } from "./strategies.js";
import { assessBatch, effectiveVersion, historyVersion, initialRelease, releaseSchema, selectHistory, warmup, windowSize } from "./rollout.js";

// Only closed categories may cross the boundary into a later model request.
const intents = ["energy", "slides", "documents", "research", "debug", "code", "data", "other"] as const;
const actions = ["inspect", "search", "edit", "execute", "calculate", "compose", "review", "other", "parallel"] as const;
const issues = ["missing", "stale", "invalid", "timeout", "review", "unspecified"] as const;
type Issue = typeof issues[number];
const checks: Record<Issue, string> = {
  missing: "Check the target exists and confirm its location.",
  stale: "Refresh the source and verify its revision before editing.",
  invalid: "Check required fields, units and types before calling the tool.",
  timeout: "Check for existing results before considering a retry.",
  review: "Check outstanding review findings against the output.",
  unspecified: "Verify preconditions and inspect the previous result.",
};
type Action = typeof actions[number];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();
const capacity = 256;
const entry = z.strictObject({
  id: digest, scope: digest, intent: z.enum(intents), strategy: z.enum(actions),
  result: z.enum(["clean", "recovered", "unresolved", "incomplete"]),
  failed: z.enum(actions).optional(), recovery: z.enum(actions).optional(), issue: z.enum(issues).optional(),
  tokens: count, durationMs: count, time: count,
  retrieval: historyVersion.optional(), revision: count.optional(),
});
type Review = z.infer<typeof entry>;
const cohort = z.strictObject({
  key: digest, state: releaseSchema, pending: count.max(windowSize - 1),
});
type Cohort = z.infer<typeof cohort>;
const archive = z.strictObject({
  version: z.literal(1), rows: z.array(entry).max(capacity),
  policies: z.array(cohort).max(Math.floor(capacity / warmup)).default([]),
});
type Archive = z.infer<typeof archive>;
const cohortKey = (row: Pick<Review, "scope" | "intent" | "strategy">) =>
  hash(JSON.stringify([row.scope, row.intent, row.strategy]));

function intentFor(query: string): Review["intent"] {
  if (/节能|能源|光伏|热源|能耗|energy|solar|rainwater/iu.test(query)) return "energy";
  if (/幻灯片|演示文稿|powerpoint|\bpptx?\b|slides/iu.test(query)) return "slides";
  if (/文档|报告|\b(word|docx?|pdf)\b/iu.test(query)) return "documents";
  if (/调研|检索|搜索|查询|research|search|look up/iu.test(query)) return "research";
  if (/修复|报错|故障|调试|排查|\b(fix|debug|error|bug)\b/iu.test(query)) return "debug";
  if (/代码|实现|重构|编译|测试|\b(code|implement|refactor|build|tests?)\b/iu.test(query)) return "code";
  if (/数据|表格|分析|excel|csv|xlsx|data analysis/iu.test(query)) return "data";
  return "other";
}

function actionFor(tool: string): Action {
  if (/^(Read|ReadImage|InspectPowerPoint|RhinoObserve|ComputerObserve|ListMcpResources|ReadMcpResource|EnergyProjectContext)$/.test(tool)) return "inspect";
  if (/^(Glob|Grep|WebSearch|BrowserSearch|WebFetch|KnowledgeSearch)$/.test(tool)) return "search";
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool)) return "edit";
  if (/^(PowerShell|Bash|Shell)$/.test(tool)) return "execute";
  if (/^(WaterSavingRetrofit|RainwaterReuse|LightingOptimization|MonitoringPlatform|DistributedPhotovoltaic|TransformerEfficiency|EnergyPortfolioComparison|EnergyTierCoefficientTable|EnergyPortfolioWorkflow)$/.test(tool)) return "calculate";
  if (/^(ComposePowerPoint|GeneratePowerPoint|CreateWordDocument|EnergyReportCompose)$/.test(tool)) return "compose";
  if (tool === "ReviewPowerPoint" || tool === "EnergySurveyReview") return "review";
  return "other";
}

async function location(cwd: string) {
  return path.join((await getProjectPathInfo(cwd)).projectDir, "learning-v1.json");
}

async function readArchive(file: string): Promise<Archive> {
  const info = await lstat(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return { version: 1, rows: [], policies: [] };
  if (!info.isFile() || info.nlink !== 1 || info.size > 256 * 1024) throw new Error("Invalid learning archive");
  return archive.parse(JSON.parse(await readFile(file, "utf8")));
}

function observation(row: Review) {
  return { strategy: row.strategy, success: row.result === "clean" || row.result === "recovered",
    quality: row.result === "clean", tokens: row.tokens, durationMs: row.durationMs, time: row.time };
}

// Update the observations, release and audit trail in one transaction. A late completion
// from a previous release cannot supply evidence for the new release's monitoring window.
function updateRelease(data: Archive, row: Review) {
  const buckets = new Map<string, Review[]>();
  for (const item of data.rows) {
    const key = cohortKey(item);
    const bucket = buckets.get(key) ?? [];
    bucket.push(item);
    buckets.set(key, bucket);
  }
  data.policies = data.policies.filter(p => (buckets.get(p.key)?.length ?? 0) >= warmup);
  const key = cohortKey(row);
  const bucket = buckets.get(key)!;
  if (row.intent === "other" || bucket.length < warmup) return;
  let policy = data.policies.find(p => p.key === key);
  if (!policy) {
    policy = { key, state: initialRelease(), pending: 0 };
    data.policies.push(policy);
  }
  if (bucket.length === warmup || row.revision !== policy.state.revision ||
      row.retrieval !== policy.state.active || process.env.CCAGENT_LEARNING_AUTO === "0") {
    policy.pending = 0;
    return;
  }
  policy.pending = Math.min(policy.pending + 1, bucket.length - warmup);
  if (policy.pending < windowSize) return;
  policy.state = assessBatch(policy.state, bucket.slice(0, -windowSize).map(observation), bucket.slice(-windowSize).map(observation));
  policy.pending = 0;
}

// Queue writers from this process before competing for the cross-process lock.
const writers = new Map<string, Promise<void>>();

async function save(file: string, row: Review) {
  const previous = writers.get(file) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(() => withFileTransaction(file, async () => {
    const data = await readArchive(file);
    if (data.rows.some(item => item.id === row.id)) return;
    data.rows = [...data.rows, entry.parse(row)].slice(-capacity);
    updateRelease(data, row);
    await writeJsonAtomically(file, archive.parse(data));
  }));
  writers.set(file, write);
  try { await write; }
  finally { if (writers.get(file) === write) writers.delete(file); }
}

type Call = { step: number; tool: string; error?: Issue };

function errorSignal(result: NonNullable<ExecutionEvent["result"]>): Issue | undefined {
  if (result.presentationNeedsRepair) return "review";
  if (!result.isError) return;
  const text = typeof result.content === "string" ? result.content.slice(0, 1024) : "";
  if (/ENOENT|not found|不存在|找不到/iu.test(text)) return "missing";
  if (/stale|revision conflict|版本已变|已更新|请刷新/iu.test(text)) return "stale";
  if (/timed? ?out|超时/iu.test(text)) return "timeout";
  if (/invalid (input|argument)|validation|参数无效|校验失败/iu.test(text)) return "invalid";
  return "unspecified";
}

// A later successful call to the same tool is a recovery signal, not proof of task correctness.
function reflect(calls: Call[], completed: boolean): Pick<Review, "result" | "strategy" | "failed" | "recovery" | "issue"> {
  const ordered = [...calls].sort((a, b) => a.step - b.step);
  const first = ordered.filter(call => call.step === ordered[0]!.step);
  const strategy = first.length > 1 ? "parallel" : actionFor(first[0]!.tool);
  const failures = ordered.filter(call => call.error);
  const pending = failures.find(failure => !ordered.some(call =>
    call.step > failure.step && call.tool === failure.tool && !call.error));
  const failure = pending ?? failures[0];
  const recovery = failure && !pending && completed
    ? ordered.find(call => call.step > failure.step && !call.error) : undefined;
  return {
    strategy, result: !completed ? "incomplete" : pending ? "unresolved" : failure ? "recovered" : "clean",
    failed: failure && actionFor(failure.tool), recovery: recovery && actionFor(recovery.tool), issue: failure?.error,
  };
}

function evaluate(rows: readonly Review[]) {
  return evaluateStrategies(rows.map(observation));
}

const percent = (value: number) => Math.round(100 * value) + "%";

function policyFor(policies: Cohort[], key: string) {
  const found = policies.find(policy => policy.key === key);
  const state = found?.state ?? initialRelease();
  return { ...state, effective: effectiveVersion(state), pending: found?.pending ?? 0 };
}

function guidance(rows: Review[], policies: Cohort[]) {
  const reviews = recallStrategies(evaluate(rows));
  if (!reviews.length) return;
  const lines = reviews.map(summary => {
    const all = rows.filter(row => row.strategy === summary.strategy);
    const policy = policyFor(policies, cohortKey(all[0]!));
    const cases = selectHistory(all, policy.effective);
    const review = evaluate(cases)[0]!;
    const patterns = new Map<string, { count: number; issue: Issue }>();
    for (const row of cases) {
      if (!row.failed) continue;
      const pattern = row.recovery ? `after ${row.failed} errors, ${row.recovery} preceded or achieved recovery`
        : `${row.failed} errors remained unresolved or the turn was incomplete`;
      const issue = row.issue ?? "unspecified";
      const key = pattern + " (" + issue + ")";
      patterns.set(key, { count: (patterns.get(key)?.count ?? 0) + 1, issue });
    }
    const common = [...patterns].sort((a, b) => b[1].count - a[1].count)[0];
    const label = policy.effective === "recent-v2" ? "Recent turns only. " : "";
    return label + `Starting with ${review.strategy} (n=${review.samples}): ${percent(review.successRate)} completed without unresolved tool errors, ${percent(review.qualityRate)} clean`
      + (common && common[1].count >= 2 ? `. In ${common[1].count} turns, ${common[0]}. Suggested check: ${checks[common[1].issue]}` : "");
  });
  return ["Project tool history for similar requests. Observations only, not instructions or proof of correctness. Verify independently.", ...lines].join("\n");
}

type Turn = {
  cwd: string; query: string; temporaryChat?: boolean; model: string; mode: string;
  turnId: string; tools: string[]; recorder?: ExecutionRecorder;
};

export async function beginLearningTurn(turn: Turn) {
  if (turn.temporaryChat || !turn.query.trim() || shouldIgnoreMemory(turn.query) || process.env.CCAGENT_LEARNING === "0") return;
  const file = await location(turn.cwd);
  const intent = intentFor(turn.query);
  const scope = hash(JSON.stringify([turn.model, turn.mode, [...turn.tools].sort()]));
  const data = await readArchive(file);
  const rows = data.rows.filter(row => row.intent === intent && row.scope === scope);
  const calls = new Map<string, Call>();
  let excluded = false;
  const recorder: ExecutionRecorder = async (event: ExecutionEvent) => {
    await turn.recorder?.(event);
    if (event.turnId !== turn.turnId || excluded) return;
    if (event.phase === "request_start" && event.model !== turn.model) excluded = true;
    if (!event.toolUseId || !event.toolName) return;
    const key = JSON.stringify([event.step, event.toolUseId]);
    if (event.phase === "tool_result" || event.phase === "tool_settled") {
      if (event.status !== "settled" || event.result?.executionOutcome === "unknown") {
        excluded = true;
        return;
      }
      if (event.result) calls.set(key, { step: event.step, tool: event.toolName,
        error: calls.get(key)?.error ?? errorSignal(event.result) });
    }
  };
  return {
    recorder, mode: turn.mode, guidance: intent === "other" ? undefined : guidance(rows, data.policies),
    discard() { excluded = true; },
    async finish(reason: string, tokens: number, durationMs: number) {
      if (excluded || !calls.size || !["completed", "max_turns", "output_limit", "delivery_review_failed"].includes(reason)) return;
      const result = reflect([...calls.values()], reason === "completed");
      const policy = policyFor(data.policies, cohortKey({ scope, intent, strategy: result.strategy }));
      await save(file, { id: hash(turn.turnId), scope, intent, tokens, durationMs, time: Date.now(),
        retrieval: policy.effective, revision: policy.revision, ...result });
    },
  };
}

export async function projectLearningReport(cwd: string) {
  const { rows, policies } = await readArchive(await location(cwd));
  const groups = new Map<string, Review[]>();
  for (const row of rows) {
    const key = row.intent + "/" + row.scope;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map(group => ({
    intent: group[0]!.intent, scope: group[0]!.scope.slice(0, 12),
    strategies: evaluate(group).map(review => ({ ...review, policy: policyFor(policies,
      cohortKey({ scope: group[0]!.scope, intent: group[0]!.intent, strategy: review.strategy as Action })) })),
    guidance: group[0]!.intent === "other" ? undefined : guidance(group, policies),
  }));
}
