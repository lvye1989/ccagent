import assert from "node:assert/strict";
import { withTestAccount } from "./helpers/accountFixture.js";
import { requirePlatformScope, withVerifiedPlatformRequest } from "../platform/account.js";
import { AccountError } from "../platform/accountClient.js";

const previous = process.env.CCAGENT_WEB_WORKER_TOKEN;
try {
  await withTestAccount(async fixture => {
    process.env.CCAGENT_WEB_WORKER_TOKEN = "fixture-private-worker";
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const before = fixture.counters().sessionChecks;
    const current = await fixture.nativeClient.verifiedSession();
    assert.ok(!JSON.stringify(current).includes("session_token"), "No cloud credential travels in the assertion");
    const assertedName = "Name from parent proof";
    const proof = { ...current, session: { ...current.session,
      user: { ...current.session.user, name: assertedName }, expiresAt: new Date(0).toISOString(),
    } };
    await withVerifiedPlatformRequest(encode(proof), async () => {
      const values = await Promise.all([requirePlatformScope(0), requirePlatformScope(0), requirePlatformScope()]);
      assert.ok(values.every(value => value.user.id === fixture.users[0]!.id));
      assert.ok(values.every(value => value.user.name === assertedName), "Cloud expiry does not invalidate the parent's local check");
      values[0]!.user.name = "Caller mutation";
      assert.equal(values[1]!.user.name, assertedName);
    });
    assert.ok(await fixture.nativeClient.currentAssetCheck(proof));
    assert.equal(await fixture.nativeClient.currentAssetCheck({ ...proof, checkedAt: Date.now() - 2000 }), undefined);

    for (const invalid of [
      { ...proof, checkedAt: Date.now() - 2000 },
      { ...proof, checkedAt: Date.now() + 10000 },
      { ...proof, origin: "https://wrong.example.invalid" },
      { ...proof, revision: "replaced" },
      { ...proof, sessionFile: proof.sessionFile + ".other" },
      { ...proof, session: { ...proof.session, user: { ...fixture.users[1]!, name: assertedName } } },
    ]) {
      const session = await withVerifiedPlatformRequest(encode(invalid), () => requirePlatformScope(0));
      assert.deepEqual(session.user, fixture.users[0], "Invalid assertion falls back to the locally saved login");
    }
    delete process.env.CCAGENT_WEB_WORKER_TOKEN;
    const cliSession = await withVerifiedPlatformRequest(encode(proof), () => requirePlatformScope(0));
    assert.deepEqual(cliSession.user, fixture.users[0], "CLI cannot adopt a worker assertion");
    process.env.CCAGENT_WEB_WORKER_TOKEN = "fixture-private-worker";

    let release!: () => void, detached!: ReturnType<typeof requirePlatformScope>;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const detachedProof = { ...proof, checkedAt: Date.now() };
    await withVerifiedPlatformRequest(encode(detachedProof), async () => { detached = ready.then(() => requirePlatformScope(0)); });
    release();
    assert.deepEqual((await detached).user, fixture.users[0], "Detached task cannot retain a completed request's proof");
    assert.equal(fixture.counters().sessionChecks, before, "Local request verification never performs a cloud session check");
    await fixture.nativeClient.signIn(fixture.users[0]!.email, fixture.password);
    assert.equal(await fixture.nativeClient.currentAssetCheck(current), undefined, "Credential replacement invalidates asset lease immediately");
    fixture.disable(fixture.users[0]!.id);
    await assert.rejects(fixture.nativeClient.requireSession(), (error: unknown) => error instanceof AccountError && error.status === 403);
    assert.deepEqual((await requirePlatformScope(0)).user, fixture.users[0], "Cloud denial does not discard the local login");
    const signedOutProof = await fixture.nativeClient.verifiedSession();
    await fixture.nativeClient.signOut();
    await assert.rejects(withVerifiedPlatformRequest(encode(signedOutProof), () => requirePlatformScope(0)),
      (error: unknown) => error instanceof AccountError && error.status === 401);
    console.log("PASS local request authentication: bounded proof reuse, disk binding, CLI isolation, detached tasks, cloud denial and logout");
  });
} finally {
  if (previous === undefined) delete process.env.CCAGENT_WEB_WORKER_TOKEN;
  else process.env.CCAGENT_WEB_WORKER_TOKEN = previous;
}
