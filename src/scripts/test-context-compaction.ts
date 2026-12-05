#!/usr/bin/env tsx

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { MessageParam, Tool } from "@anthropic-ai/sdk/resources/messages.js";
import {
  buildTokenBudgetSnapshot,
  getContextWindowForModel,
  tokenCountWithEstimation,
} from "../utils/tokens.js";
import {
  calculateTokenWarningState,
  getAutoCompactThreshold,
  getBlockingLimit,
} from "../context/autoCompact.js";
import { selectCompactionTail } from "../context/compaction.js";
import { fitToolDefinitionsToContext } from "../context/toolDefinitions.js";
import { createMcpToolSearchTool, deferMcpToolDefinitions, mcpDiscoveryInstruction } from "../tools/mcpToolSearch.js";
import { toolToApiParam } from "../tools/Tool.js";
import { query } from "../core/agenticLoop.js";
import { resetGlobalStateCache, trustProject } from "../config/globalState.js";

console.log("=== model-aware context windows ===");
assert.equal(getContextWindowForModel("deepseek-flash"), 1_048_576);
assert.equal(getContextWindowForModel("custom-profile", 320_000), 320_000);

const previousOverride = process.env.CCAGENT_MAX_CONTEXT_TOKENS;
process.env.CCAGENT_MAX_CONTEXT_TOKENS = "777777";
assert.equal(
  getContextWindowForModel("deepseek-flash", 320_000),
  777_777,
  "process override takes precedence over a profile value",
);
if (previousOverride === undefined) delete process.env.CCAGENT_MAX_CONTEXT_TOKENS;
else process.env.CCAGENT_MAX_CONTEXT_TOKENS = previousOverride;

console.log("=== proportional thresholds ===");
const window = 1_048_576;
const auto = getAutoCompactThreshold("deepseek-flash", window);
const blocking = getBlockingLimit("deepseek-flash", window);
assert.ok(auto < blocking, "automatic compaction starts before the blocking limit");
assert.ok(window - auto > 50_000, "large windows retain a meaningful safety buffer");

const warning = calculateTokenWarningState(auto, "deepseek-flash", window);
assert.equal(warning.state, "error");
assert.equal(warning.contextWindow, window);

const snapshot = buildTokenBudgetSnapshot(
  [{ role: "user", content: "hello" }],
  { model: "profile-handle", contextWindow: 320_000 },
);
assert.equal(snapshot.contextWindow, 320_000);
assert.ok(snapshot.autoCompactThreshold < snapshot.manualCompactThreshold);

console.log("=== conversation-scoped MCP discovery ===");
const search = createMcpToolSearchTool(() => true);
const echo: Tool = { name: "mcp__fixture__echo", input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } };
const unrelated: Tool = { name: "mcp__fixture__unrelated", input_schema: { type: "object", properties: {} } };
const catalogue = [toolToApiParam(search), echo, unrelated];
const result = await search.call({ query: echo.name }, { cwd: process.cwd(), mcpToolSearchCatalog: [echo, unrelated] });
assert.equal(typeof result.content, "string");
const discovered: MessageParam[] = [
  { role: "assistant", content: [{ type: "tool_use", id: "search-mcp", name: search.name, input: { query: echo.name } }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "search-mcp", content: String(result.content) + "\n\n[PostToolUse hook]\nfixture" }] },
];
assert.deepEqual(deferMcpToolDefinitions(catalogue, []).map(tool => tool.name), [search.name]);
assert.equal(deferMcpToolDefinitions(catalogue, discovered)[0], echo);
assert.match(mcpDiscoveryInstruction(deferMcpToolDefinitions(catalogue, discovered), discovered) ?? "", /mcp__fixture__echo/);
assert.equal(mcpDiscoveryInstruction(catalogue, [...discovered, { role: "user", content: "A later turn" }]), undefined);
const largeBuiltin: Tool = { name: "VerboseBuiltin", description: "long description ".repeat(4000), input_schema: { type: "object", properties: {} } };
const fittedDiscovery = fitToolDefinitionsToContext([echo, catalogue[0]!, largeBuiltin], undefined, "qwen", 32_768);
assert.equal(fittedDiscovery[0], echo, "Keep the matched MCP definition intact when shrinking the builtin menu is enough");
assert.notEqual(fittedDiscovery[2], largeBuiltin);
assert.deepEqual(deferMcpToolDefinitions([catalogue[0]!, unrelated], discovered).map(tool => tool.name), [search.name]);
assert.deepEqual(deferMcpToolDefinitions(catalogue, discovered.slice(1)).map(tool => tool.name), [search.name]);
assert.deepEqual(deferMcpToolDefinitions([echo], []), [echo]);

console.log("=== token-bounded compaction tail ===");
const smallHistory: MessageParam[] = Array.from({ length: 12 }, (_, index) => ({
  role: index % 2 === 0 ? "user" : "assistant",
  content: `message-${index}`,
}));
assert.equal(selectCompactionTail(smallHistory, 8, 2_000).length, 8);

const hugeTail: MessageParam[] = [
  ...smallHistory.slice(0, 10),
  { role: "user", content: "x".repeat(100_000) },
];
assert.equal(
  selectCompactionTail(hugeTail, 8, 2_000).length,
  0,
  "a giant recent message is summarized instead of reinserted verbatim",
);

console.log("=== proactive agent-loop compaction ===");
const testRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ccagent-context-"));
const projectDir = path.join(testRoot, "project");
const previousHome = process.env.CCAGENT_HOME;
process.env.CCAGENT_HOME = path.join(testRoot, "user-home");
const { loginForTest } = await import("./helpers/accountFixture.js");
const accountFixture = await loginForTest(process.env.CCAGENT_HOME);
await fs.mkdir(path.join(projectDir, ".ccagent"), { recursive: true });
await fs.writeFile(
  path.join(projectDir, ".ccagent", "settings.json"),
  JSON.stringify({
    models: {
      looptest: {
        protocol: "openai-chat",
        model: "loop-test-model",
        baseURL: "https://context.test/v1",
        apiKey: "${CTX_TEST_KEY}",
        contextWindow: 20_000,
      },
    },
  }),
);
// The fixture defines a provider in project settings, so grant trust to this
// isolated fixture explicitly rather than depending on the caller's state.
await trustProject(projectDir);
process.env.CTX_TEST_KEY = "test-only";

const originalFetch = globalThis.fetch;
const originalCwd = process.cwd();
let fetchCalls = 0;
let lastMainRequest: { max_tokens?: number; tools?: unknown[] } = {};
globalThis.fetch = (async (_target, options) => {
  fetchCalls++;
  if (typeof options?.body === "string") lastMainRequest = JSON.parse(options.body);
  const content = fetchCalls === 1 ? "Durable compact summary." : "Continued after compaction.";
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`,
      ));
      controller.enqueue(encoder.encode(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
        })}\n\n`,
      ));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}) as typeof fetch;

try {
  process.chdir(projectDir);
  const oversizedHistory: MessageParam[] = Array.from({ length: 31 }, (_, index) => ({
    role: index % 2 === 0 ? "user" as const : "assistant" as const,
    content: `${index}:` + "z".repeat(2_000),
  }));
  const events: string[] = [];
  const errors: string[] = [];
  const loop = query({
    messages: oversizedHistory,
    model: "looptest",
    contextWindow: 20_000,
    toolContext: { cwd: projectDir },
    maxTurns: 2,
  });
  let next = await loop.next();
  while (!next.done) {
    events.push(next.value.type);
    if (next.value.type === "error") errors.push(next.value.error.message);
    next = await loop.next();
  }

  assert.equal(fetchCalls, 2, "one summary request is followed by one normal model request");
  assert.ok(events.includes("context_compacted"), "the loop reports automatic compaction");
  assert.ok(events.includes("text"), "generation continues after compaction");
  assert.deepEqual(errors, [], "the recovered turn does not surface a blocking error");
  assert.equal(next.value.reason, "completed");
  assert.ok(next.value.state.messages.some(message => message.content === oversizedHistory.at(-1)?.content),
    "Automatic in-turn compaction preserves the latest user request verbatim");

  console.log("=== short prompts remain usable with a large default tool catalogue ===");
  const verboseTools: Tool[] = Array.from({ length: 35 }, (_, index) => ({
    name: `Tool${index}`, description: "Explain how to perform this operation. ".repeat(100),
    input_schema: { type: "object", required: ["description"], additionalProperties: false, properties: {
      description: { type: "string", description: "The value must be a literal input. ".repeat(10), enum: ["before", "after"] },
    } },
  }));
  const normalPrompt: MessageParam[] = [{ role: "user", content: "17 + 25?" }];
  const system = "System instruction. ".repeat(400);
  const contextWindow = 32_768;
  const fullEstimate = tokenCountWithEstimation(normalPrompt, { systemPrompt: system, toolDefinitions: verboseTools });
  assert.ok(fullEstimate > getBlockingLimit("looptest", contextWindow));
  const fitted = fitToolDefinitionsToContext(verboseTools, system, "looptest", contextWindow);
  assert.ok(tokenCountWithEstimation(normalPrompt, { systemPrompt: system, toolDefinitions: fitted }) < getAutoCompactThreshold("looptest", contextWindow));
  assert.equal(fitToolDefinitionsToContext(verboseTools, system, "looptest", 262_144), verboseTools);
  assert.deepEqual(fitted.map(tool => tool.name), verboseTools.map(tool => tool.name));
  assert.deepEqual(fitted[0]!.input_schema.required, ["description"]);
  const properties = fitted[0]!.input_schema.properties as Record<string, { enum?: string[] }>;
  assert.deepEqual(properties.description?.enum, ["before", "after"]);
  assert.equal(fitted[0]!.input_schema.additionalProperties, false);
  assert.ok(verboseTools[0]!.description!.length > fitted[0]!.description!.length);
  const largestCatalogue = Array.from({ length: 120 }, (_, index) => ({
    ...verboseTools[0]!, name: `Tool${index}`,
  }));
  const reducedCatalogue = fitToolDefinitionsToContext(largestCatalogue, system, "looptest", contextWindow);
  const reducedProperties = reducedCatalogue[0]!.input_schema.properties as Record<string, Record<string, unknown>>;
  assert.equal(reducedCatalogue.length, largestCatalogue.length);
  assert.deepEqual(reducedProperties.description, { type: "string", enum: ["before", "after"] });
  assert.ok(tokenCountWithEstimation(normalPrompt, { systemPrompt: system, toolDefinitions: reducedCatalogue }) < getBlockingLimit("looptest", contextWindow));
  const beforeSmall = fetchCalls;
  const small = query({ messages: normalPrompt, model: "looptest", contextWindow, systemPrompt: system,
    tools: verboseTools, toolContext: { cwd: projectDir }, maxTurns: 2 });
  let smallStep = await small.next();
  while (!smallStep.done) smallStep = await small.next();
  assert.equal(smallStep.value.reason, "completed");
  assert.equal(fetchCalls - beforeSmall, 1, "Tool metadata is reduced before any history compaction");
  assert.equal(lastMainRequest.tools?.length, verboseTools.length);

  console.log("=== output capacity respects the remaining context ===");
  const constrained = query({ messages: normalPrompt, model: "looptest", contextWindow: 12_000,
    systemPrompt: "System instruction. ".repeat(1_500), toolContext: { cwd: projectDir }, maxTurns: 2 });
  let constrainedStep = await constrained.next();
  while (!constrainedStep.done) constrainedStep = await constrained.next();
  assert.equal(constrainedStep.value.reason, "completed");
  assert.ok(lastMainRequest.max_tokens && lastMainRequest.max_tokens < 8_000 && lastMainRequest.max_tokens > 1_000);

  const singleOversized: MessageParam[] = [{ role: "user", content: "x".repeat(110_000) }];
  const beforeOversized = fetchCalls;
  const blocked = query({ messages: singleOversized, model: "looptest", contextWindow, toolContext: { cwd: projectDir }, maxTurns: 2 });
  let blockedStep = await blocked.next();
  while (!blockedStep.done) blockedStep = await blocked.next();
  assert.equal(blockedStep.value.reason, "blocking_limit");
  assert.deepEqual(blockedStep.value.state.messages, singleOversized);
  assert.equal(fetchCalls, beforeOversized, "A new oversized input is preserved rather than replaced with a lossy summary");

  console.log("=== cancellation interrupts an in-flight summary ===");
  const abort = new AbortController();
  let summaryStarted!: () => void;
  const started = new Promise<void>((resolve) => { summaryStarted = resolve; });
  let summaryAborted = false;
  globalThis.fetch = (async (_input, options) => {
    summaryStarted();
    return await new Promise<Response>((_resolve, reject) => {
      const signal = options?.signal;
      const rejectAbort = () => { summaryAborted = true; reject(new DOMException("Summary cancelled", "AbortError")); };
      if (signal?.aborted) rejectAbort(); else signal?.addEventListener("abort", rejectAbort, { once: true });
    });
  }) as typeof fetch;
  const cancelledLoop = query({ messages: oversizedHistory, model: "looptest", contextWindow: 20_000, toolContext: { cwd: projectDir }, maxTurns: 2, abortSignal: abort.signal });
  const completed = (async () => { let event = await cancelledLoop.next(); while (!event.done) event = await cancelledLoop.next(); return event.value; })();
  await started; abort.abort();
  const stopped = await Promise.race([completed, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("Compaction ignored cancellation")), 1500))]);
  assert(summaryAborted, "The summary HTTP request receives the parent abort");
  assert.equal(stopped.reason, "aborted");
} finally {
  await accountFixture.close();
  process.chdir(originalCwd);
  globalThis.fetch = originalFetch;
  delete process.env.CTX_TEST_KEY;
  if (previousHome === undefined) delete process.env.CCAGENT_HOME;
  else process.env.CCAGENT_HOME = previousHome;
  resetGlobalStateCache();
  const resolvedTmp = path.resolve(os.tmpdir());
  const resolvedRoot = path.resolve(testRoot);
  const relative = path.relative(resolvedTmp, resolvedRoot);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !path.basename(resolvedRoot).startsWith("ccagent-context-")) {
    throw new Error("Refusing to remove context fixture outside the expected temporary root");
  }
  await fs.rm(resolvedRoot, { recursive: true, force: true });
}

console.log("All context-compaction checks passed.");
