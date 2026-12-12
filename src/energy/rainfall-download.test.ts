import assert from "node:assert/strict";
import test from "node:test";
import { downloadHistoricalRainfall } from "./rainfall-download.js";
import { parseRainfallRows } from "./rainwater-data.js";

const now = new Date("2026-12-11T00:00:00Z");
const locationFixture = [
  { id: "Q394701", label: "朝阳区", description: "中国北京市的市辖区", latitude: 39.92038, longitude: 116.43737 },
  { id: "Q393444", label: "朝阳区", description: "中国吉林省长春市的市辖区", latitude: 43.83061, longitude: 125.28270 },
  { id: "Q837003", label: "朝阳区", description: "维基百科消歧义页", latitude: undefined, longitude: undefined },
];

function fixture(fetchRainfall?: (daily: Record<string, unknown>) => unknown) {
  const calls: URL[] = [];
  const fetcher: typeof fetch = async (input, options) => {
    const url = new URL(input as URL);
    calls.push(url);
    assert.equal(options?.redirect, "error");
    const action = url.searchParams.get("action");
    if (action === "wbsearchentities") {
      assert.equal(url.hostname, "www.wikidata.org");
      assert.equal(url.searchParams.get("search"), "朝阳区");
      return Response.json({ search: locationFixture });
    }
    if (action === "wbgetentities") {
      assert.equal(url.hostname, "www.wikidata.org");
      const ids = url.searchParams.get("ids")!.split("|");
      return Response.json({ entities: Object.fromEntries(locationFixture.filter(place => ids.includes(place.id))
        .map(({ id, latitude, longitude }) => [id, { claims: latitude === undefined ? {} : {
          P17: [{ rank: "normal", mainsnak: { datavalue: { value: { id: "Q148" } } } }],
          P625: [{ rank: "normal", mainsnak: { datavalue: { value: { latitude, longitude, globe: "http://www.wikidata.org/entity/Q2" } } } }],
        } }])) });
    }
    assert.equal(url.hostname, "power.larc.nasa.gov");
    const parameters = url.searchParams;
    assert.equal(parameters.get("time-standard"), "LST");
    assert.equal(parameters.get("parameters"), "PRECTOTCORR");
    assert.equal(parameters.get("start"), "20160101");
    assert.equal(parameters.get("end"), "20251231");
    assert.equal(parameters.get("latitude"), "43.83061");
    const daily: Record<string, unknown> = {};
    for (let day = Date.UTC(2016, 0, 1); day < Date.UTC(2026, 0, 1); day += 86_400_000) {
      const key = new Date(day).toISOString().slice(0, 10).replaceAll("-", "");
      daily[key] = key === "20240229" ? 2.35 : 0;
    }
    return Response.json({
      properties: { parameter: { PRECTOTCORR: fetchRainfall ? fetchRainfall(daily) : daily } },
      parameters: { PRECTOTCORR: { units: "mm/day" } },
      header: { time_standard: "LST" },
    });
  };
  return { fetcher, calls };
}

test("downloads only the exact province-qualified place and preserves leap dates, provider values, and provenance", async () => {
  const { fetcher, calls } = fixture();
  const result = await downloadHistoricalRainfall("吉林省长春市朝阳区", new AbortController().signal, fetcher, now, "mirror-fixture-key");
  assert.equal(result.city, "吉林省长春市朝阳区");
  assert.match(result.location, /Q393444，43\.83061° N，125\.28270° E/);
  assert.match(result.label, /NASA POWER PRECTOTCORR.*网格再分析/);
  assert.equal(result.sourceUrl, calls.at(-1)?.toString());
  assert.deepEqual(calls.map(url => url.searchParams.get("action")), ["wbsearchentities", "wbgetentities", null]);
  assert(calls.slice(0, 2).every(url => url.searchParams.get("maxlag") === "5"));
  const days = parseRainfallRows(result.csv);
  assert.equal(days.length, 3653);
  assert.equal(days[0]?.date, "2016-01-01");
  assert.equal(days.at(-1)?.date, "2025-12-31");
  assert.equal(days.find(row => row.date === "2024-02-29")?.mm, 2.35);
});

test("keeps an unqualified same-name district unresolved without contacting NASA", async () => {
  const { fetcher, calls } = fixture();
  await assert.rejects(downloadHistoricalRainfall("朝阳区", new AbortController().signal, fetcher, now, "mirror-fixture-key"),
    { code: "ENERGY_RAINFALL_AMBIGUOUS" });
  assert.equal(calls.length, 2);
  assert(calls.every(url => url.hostname === "www.wikidata.org"));
});

test("a detailed address and an aborted turn make no external calls", async () => {
  const { fetcher, calls } = fixture();
  await assert.rejects(downloadHistoricalRainfall("吉林省长春市朝阳区人民大街100号", new AbortController().signal, fetcher, now, "mirror-fixture-key"),
    { code: "ENERGY_RAINFALL_LOCALITY" });
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(downloadHistoricalRainfall("吉林省长春市朝阳区", abort.signal, fetcher, now, "mirror-fixture-key"),
    { name: "AbortError" });
  assert.deepEqual(calls, []);
});

test("rejects a missing day, negative fill value, or non-numerical record without returning a CSV", async () => {
  for (const damage of [
    (daily: Record<string, unknown>) => { delete daily["20240229"]; return daily; },
    (daily: Record<string, unknown>) => ({ ...daily, "20240229": -999 }),
    (daily: Record<string, unknown>) => ({ ...daily, "20240229": "0.00" }),
  ]) {
    const { fetcher } = fixture(damage);
    await assert.rejects(downloadHistoricalRainfall("吉林省长春市朝阳区", new AbortController().signal, fetcher, now, ""),
      { code: "ENERGY_RAINFALL_DATA" });
  }
});

test("reported upstream outages do not fabricate rainfall or expose HTTP details", async () => {
  const failing: typeof fetch = async () => new Response("upstream data", { status: 503 });
  await assert.rejects(downloadHistoricalRainfall("吉林省长春市朝阳区", new AbortController().signal, failing, now, ""),
    { code: "ENERGY_RAINFALL_PROVIDER", message: /Wikidata 地点检索暂未返回可用数据.*MIRROR_EARTH_API_KEY/u });
});

test("a temporary socket reset retries only the affected NASA GET and keeps the same coordinates", async () => {
  const primary = fixture();
  const nasa: URL[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input as URL);
    assert.equal(init?.method, "GET");
    if (url.hostname === "power.larc.nasa.gov") {
      nasa.push(url);
      if (nasa.length === 1) {
        throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket reset"), { code: "ECONNRESET" }) });
      }
    }
    return primary.fetcher(input, init);
  };
  const result = await downloadHistoricalRainfall("吉林省长春市朝阳区", new AbortController().signal, fetcher, now, "");
  assert.equal(nasa.length, 2);
  assert.equal(nasa[0]?.href, nasa[1]?.href);
  assert.equal(primary.calls.length, 3);
  assert.equal(parseRainfallRows(result.csv).length, 3653);
});

test("permanent failures, malformed content, and retry directives beyond the deadline do not repeat", async () => {
  for (const response of [
    new Response("denied", { status: 403 }),
    new Response("invalid JSON"),
    new Response("rate limit", { status: 429, headers: { "Retry-After": "1800" } }),
  ]) {
    let requests = 0;
    const fetcher: typeof fetch = async () => { requests++; return response; };
    await assert.rejects(downloadHistoricalRainfall("吉林省长春市朝阳区", new AbortController().signal, fetcher, now, ""),
      { code: "ENERGY_RAINFALL_PROVIDER" });
    assert.equal(requests, 1);
  }
});

test("a cancellation during backoff prevents both retry and fallback", async () => {
  const controller = new AbortController();
  let requests = 0;
  const fetcher: typeof fetch = async () => {
    requests++;
    setImmediate(() => controller.abort());
    return new Response(null, { status: 503, headers: { "Retry-After": "3" } });
  };
  await assert.rejects(downloadHistoricalRainfall("吉林省长春市朝阳区", controller.signal, fetcher, now, "mirror-fixture-key"),
    { name: "AbortError" });
  assert.equal(requests, 1);
});

test("NASA outage reuses validated coordinates and switches to one complete domestic series", async () => {
  const primary = fixture();
  const calls: URL[] = [];
  const key = "mirror-archive-test-key";
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input as URL);
    calls.push(url);
    if (url.hostname === "www.wikidata.org") {
      assert.equal(url.searchParams.has("apikey"), false);
      return primary.fetcher(input, init);
    }
    if (url.hostname === "power.larc.nasa.gov") {
      assert.equal(url.searchParams.has("apikey"), false);
      return new Response("", { status: 503 });
    }
    assert.equal(url.origin + url.pathname, "https://api.mirror-earth.com/v1/archive");
    assert.equal(url.searchParams.get("apikey"), key);
    assert.equal(url.searchParams.get("latitude"), "43.83061");
    assert.equal(url.searchParams.get("longitude"), "125.28270");
    assert.equal(url.searchParams.get("timezone"), "Asia/Shanghai");
    const start = Date.parse(url.searchParams.get("start_date")!);
    const end = Date.parse(url.searchParams.get("end_date")!);
    const time = [];
    for (let day = start; day <= end; day += 86_400_000) time.push(new Date(day).toISOString().slice(0, 10));
    return Response.json({ latitude: 43.75, longitude: 125.25, timezone: "Asia/Shanghai", utc_offset_seconds: 28_800,
      daily_units: { precipitation_sum: "mm" },
      daily: { time, precipitation_sum: time.map(date => date === "2024-02-29" ? 7.4 : 0) } });
  };
  const result = await downloadHistoricalRainfall("吉林省长春市朝阳区", new AbortController().signal, fetcher, now, key);
  assert.match(result.label, /镜像地球.*ERA5/u);
  assert(!JSON.stringify(result).includes(key));
  const days = parseRainfallRows(result.csv);
  assert.equal(days.length, 3653);
  assert.equal(days.find(row => row.date === "2024-02-29")?.mm, 7.4);
  const primaryAttempts = calls.filter(url => url.hostname === "power.larc.nasa.gov");
  assert.equal(primaryAttempts.length, 3);
  assert.equal(new Set(primaryAttempts.map(url => url.href)).size, 1);
  assert.equal(calls.filter(url => url.hostname === "api.mirror-earth.com").length, 10);
});

test("a cancelled primary request never starts the fallback", async () => {
  const controller = new AbortController();
  const calls: URL[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(new URL(input as URL));
    controller.abort();
    init?.signal?.throwIfAborted();
    throw new Error("Expected aborted signal");
  };
  await assert.rejects(downloadHistoricalRainfall("吉林省长春市朝阳区", controller.signal, fetcher, now, "mirror-fixture-key"),
    { name: "AbortError" });
  assert.deepEqual(calls.map(url => url.hostname), ["www.wikidata.org"]);
});
