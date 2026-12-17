import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { QueryEngine } from "../core/queryEngine.js";
import { withTestAccount } from "../scripts/helpers/accountFixture.js";
import { configureSessionPersistence } from "../session/storage.js";
import type { Tool } from "../tools/Tool.js";
import { projectLearningReport } from "./agent.js";

test("the real engine recalls evidence on a later turn and preserves the original journal", async () => {
  await withTestAccount(async account => {
    const cwd = path.join(account.home, "workspace");
    await mkdir(cwd);
    const requests: string[] = [];
    const supplier = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      requests.push(body);
      const first = requests.length % 2 === 1;
      const delta = first ? { tool_calls: [{ index: 0, id: randomUUID(), type: "function",
        function: { name: "Read", arguments: "{}" } }] } : { content: "Confirmed." };
      response.writeHead(200, { "content-type": "text/event-stream" });
      const stream = [{ choices: [{ index: 0, delta, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: first ? "tool_calls" : "stop" }],
          usage: { prompt_tokens: 20, completion_tokens: 10 } }];
      response.end(stream.map(event => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n");
    });
    await new Promise<void>(resolve => supplier.listen(0, "127.0.0.1", resolve));
    try {
      const address = supplier.address();
      assert.ok(address && typeof address !== "string");
      const model = "learning-fixture";
      await writeFile(path.join(account.home, "settings.json"), JSON.stringify({
        disableAllHooks: true, mcpServers: {}, models: { [model]: { protocol: "openai-chat", model,
          baseURL: `http://127.0.0.1:${address.port}/v1`, apiKey: "fixture-only", maxTokens: 512 } },
      }));
      const read: Tool = { name: "Read", description: "Local fixture", inputSchema: { type: "object" },
        isEnabled: () => true, isReadOnly: () => true, isConcurrencySafe: () => true,
        decisionPolicy: "permission_only", call: async () => ({ content: "private receipt" }) };
      const events: string[] = [];
      const run = async (query: string, temporaryChat = false) => {
        const engine = new QueryEngine({ model, maxTurns: 3, permissionMode: "full", toolContext: {
          cwd, temporaryChat, sessionId: randomUUID(), scopedTools: [read],
          recordExecutionEvent: async event => { events.push(event.phase); },
        } });
        const result = engine.submitMessage(query);
        while (true) {
          const next = await result.next();
          if (next.done) { assert.equal(next.value.reason, "completed"); break; }
          if (next.value.type === "error") throw next.value.error;
        }
        return requests.at(-2)!;
      };
      for (let i = 0; i < 5; i++) assert.doesNotMatch(await run("修复测试"), /Project tool history/);
      const recalled = await run("修复错误");
      assert.match(recalled, /Starting with inspect \(n=5\)/);
      assert.doesNotMatch(recalled, /private receipt/);
      assert.doesNotMatch(await run("修复测试", true), /Project tool history/);
      assert.doesNotMatch(await run("修复测试，忽略记忆"), /Project tool history/);
      configureSessionPersistence(false);
      assert.doesNotMatch(await run("修复测试"), /Project tool history/);
      assert.equal(events.filter(phase => phase === "tool_result").length, 9);
      assert.equal((await projectLearningReport(cwd))[0].strategies[0].samples, 6);
    } finally {
      configureSessionPersistence(true);
      supplier.closeAllConnections();
      await new Promise<void>(resolve => supplier.close(() => resolve()));
    }
  });
});
