import assert from "node:assert/strict";
import test from "node:test";
import { prewarmHighs, solveHighs } from "./highs.js";

function solve(bound: number, signal?: AbortSignal) {
  const model = `Maximize\n obj: x\nSubject To\n limit: x <= ${bound}\nEnd`;
  return solveHighs(model, { output_flag: false, time_limit: 2 }, signal);
}

test("prewarming accepts work immediately and repeat calls keep the bounded pool", async () => {
  prewarmHighs();
  prewarmHighs();
  assert.equal((await solve(5)).ObjectiveValue, 5);
});

test("cancelling an active solve and a queued solve leaves the remaining requests isolated", async () => {
  const active = new AbortController();
  const queued = new AbortController();
  const pending = [solve(1, active.signal), solve(2), solve(3, queued.signal), solve(4)];
  active.abort();
  queued.abort();
  const [first, second, third, fourth] = await Promise.allSettled(pending);
  assert.equal(first.status, "rejected");
  assert.equal(first.reason, active.signal.reason);
  assert.equal(third.status, "rejected");
  assert.equal(third.reason, queued.signal.reason);
  assert.equal(second.status, "fulfilled");
  assert.equal(second.value.ObjectiveValue, 2);
  assert.equal(fourth.status, "fulfilled");
  assert.equal(fourth.value.ObjectiveValue, 4);
  await assert.rejects(solve(5, active.signal), { name: "AbortError" });
});

test("a saturated solver queue rejects excess work and returns only each request's own result", async () => {
  const accepted = Array.from({ length: 34 }, (_, index) => solve(index + 1));
  await assert.rejects(solve(35), { code: "ENERGY_SOLVER_BUSY" });
  const results = await Promise.all(accepted);
  results.forEach((result, index) => assert.equal(result.ObjectiveValue, index + 1));
});

test("the wall-clock deadline covers active and queued solves and the pool recovers", async context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = [solve(1), solve(2), solve(3)];
  context.mock.timers.tick(7_001);
  context.mock.timers.reset();
  await Promise.all(pending.map(request => assert.rejects(request, { code: "ENERGY_SOLVER_TIMEOUT" })));
  const recovered = await solve(8);
  assert.equal(recovered.Status, "Optimal");
  assert.equal(recovered.ObjectiveValue, 8);
});

test("invalid models surface a solver failure and never return a feasible result", async () => {
  await assert.rejects(solveHighs("invalid model", { output_flag: false }), { code: "ENERGY_SOLVER_FAILED" });
  assert.equal((await solve(40)).ObjectiveValue, 40);
});
