import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createAmapService, isAmapFrameRequest } from "../entrypoint/webAmap.js";

const base = "http://127.0.0.1:4173";
const frame = `${base}/gis-amap.html`;
const key = "ExampleWebKeyForTests";
const securityCode = "ExampleSecurityCodeForTests";

test("AMap proxy accepts only requests originating from the local GIS map frame", () => {
  assert.equal(isAmapFrameRequest("same-origin", `${frame}?reload=1`), true);
  assert.equal(isAmapFrameRequest("cross-site", frame), false);
  assert.equal(isAmapFrameRequest("same-origin", `${base}/index.html`), false);
  assert.equal(isAmapFrameRequest("same-origin", "https://amap.example/gis-amap.html"), false);
  assert.equal(isAmapFrameRequest("same-origin", "invalid-url"), false);
});

test("AMap stores account credentials and forwards the security code solely to official HTTPS services", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "ccagent-amap-test-"));
  try {
    const credentialFile = path.join(directory, "gis-amap.json");
    const calls: URL[] = [];
    const upstream = (async (input, options) => {
      const target = new URL(String(input));
      calls.push(target);
      assert.equal(target.searchParams.get("key"), key);
      assert.deepEqual(target.searchParams.getAll("jscode"), [securityCode]);
      assert.equal(target.searchParams.has("JSCODE"), false);
      assert.deepEqual(options?.headers, { referer: `${base}/` });
      assert.equal(options?.redirect, "error");
      if (target.searchParams.has("reflected")) return Response.json({ reflected: securityCode });
      return Response.json({ map: true });
    }) satisfies typeof fetch;
    const api = createAmapService(upstream, credentialFile);
    await assert.rejects(api.save({ key }, async () => {}), { status: 400 });
    let verified = false;
    assert.deepEqual(await api.save({ key, securityCode }, async () => { verified = true; }), { configured: true, key });
    assert.equal(verified, true);
    assert.deepEqual(await createAmapService(upstream, credentialFile).config(), { configured: true, key });
    if (process.platform === "win32") {
      const protectedData = await readFile(credentialFile, "utf8");
      assert.ok(!protectedData.includes(securityCode));
      assert.equal(JSON.parse(protectedData).protection, "windows-dpapi");
    }

    const proxy = (route: string) => api.proxy(new URL(`/_AMapService${route}`, base), frame, new AbortController().signal);
    const result = await proxy(`/v4/map/styles?key=${key}&JSCODE=ignore&jscode=ignore`);
    assert.deepEqual(JSON.parse(result.body.toString()), { map: true });
    assert.equal(calls[0]?.origin, "https://webapi.amap.com");
    await proxy("/v3/geocode/geo");
    assert.equal(calls[1]?.origin, "https://restapi.amap.com");
    await assert.rejects(proxy("//invalid.test"), { status: 404 });
    await assert.rejects(proxy("/v4/map/styles?key=WrongExampleKey"), { status: 403 });
    await assert.rejects(proxy("/v4/map/styles?reflected=1"), { status: 502, message: "高德地图服务返回了无效响应。" });
    assert.equal(calls.length, 3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
