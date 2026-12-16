import assert from "node:assert/strict";
import { energyAsk } from "../energy/agent.js";
import { officeToolParaphrases, officeToolParaphraseMultipleTargets } from "../energy/office-tool-routing-paraphrases.js";
import { classifyOfficeToolRequest, needsOfficeToolClassification, routeOfficeToolRequest, type OfficeToolRoute } from "../energy/office-tool-routing.js";
import { loadProfiles } from "../services/api/providers/profile.js";
import { collectViaProvider } from "../services/api/providers/providerStream.js";
import { loadEnv } from "../utils/loadEnv.js";

const examples = Object.entries(officeToolParaphrases).flatMap(([expected, requests]) => requests.map((request, index) => ({
  expected, request, ...(expected === "multiple" && { expectedTools: officeToolParaphraseMultipleTargets[index]! }),
})));
const label = (route: OfficeToolRoute) => route.kind === "open" ? route.tool : route.kind;
const targets = (route: OfficeToolRoute) => route.kind === "multiple" ? [...route.tools].sort().join(",") : "";
const matches = (item: typeof examples[number], route: OfficeToolRoute) => item.expected === label(route) &&
  (!item.expectedTools || [...item.expectedTools].sort().join(",") === targets(route));
assert(examples.length >= 100);
assert.equal(new Set(examples.map(item => item.request)).size, examples.length);
assert.equal(officeToolParaphraseMultipleTargets.length, officeToolParaphrases.multiple.length);

const baseline = examples.filter(item => matches(item, routeOfficeToolRequest(item.request))).length;
console.log(JSON.stringify({ corpus: "authored-paraphrases-v2", total: examples.length, baseline,
  modelCases: examples.filter(item => needsOfficeToolClassification(item.request)).length }));
if (process.argv.includes("--live")) {
  await loadEnv();
  const selected = (await loadProfiles()).defaultModel;
  const deepseek = process.argv.includes("--deepseek-env");
  assert(deepseek ? process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_MODEL : selected, "请先设置本次评测使用的模型。");
  const entries: { expected: string; actual: string; request: string; correct: boolean; actualTools?: string }[] = [];
  const counts = { requests: 0, failures: 0 };
  const started = performance.now();
  let next = 0;
  async function worker() {
    while (next < examples.length) {
      const index = next++;
      const input = examples[index]!;
      const signal = AbortSignal.timeout(10_000);
      const ask = energyAsk(selected!, signal);
      const route = await classifyOfficeToolRequest(input.request, async (system, payload, limit) => {
        counts.requests++;
        try {
          if (!deepseek) return await ask(system, payload, limit);
          const protocol = process.env.DEEPSEEK_PROTOCOL || "openai-chat";
          assert(protocol === "openai-chat" || protocol === "openai-responses");
          const model = process.env.DEEPSEEK_MODEL!;
          const result = await collectViaProvider({ id: "deepseek-eval", model, protocol,
            baseURL: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com", apiKey: process.env.DEEPSEEK_API_KEY }, {
            system, messages: [{ role: "user", content: JSON.stringify(payload) }], model,
            maxTokens: limit ?? 500, thinking: { type: "disabled" }, signal,
          });
          return JSON.parse(result.content.map(block => block.type === "text" ? block.text : "").join("").trim()
            .replace(/^```(?:json)?\s*|\s*```$/giu, ""));
        }
        catch (error) { counts.failures++; throw error; }
      });
      entries[index] = { ...input, actual: label(route), correct: matches(input, route),
        ...(route.kind === "multiple" && { actualTools: targets(route) }) };
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  const misses = entries.filter(item => !item.correct);
  const correct = entries.length - misses.length;
  const falseStarts = entries.filter(item => ["query", "none", "clarify"].includes(item.expected) &&
    !["query", "none", "clarify"].includes(item.actual)).length;
  const clarifications = entries.filter(item => item.expected === "clarify");
  console.log(JSON.stringify({ correct, accuracy: correct / entries.length, falseStarts, requests: counts.requests,
    providerFailures: counts.failures, elapsedMs: Math.round(performance.now() - started),
    clarificationRecall: clarifications.filter(item => item.actual === "clarify").length / clarifications.length, misses }, null, 2));
  assert(correct / entries.length >= 0.95, "新表述路由准确率低于 95%。");
  assert.equal(falseStarts, 0, "误开启测算。");
}
