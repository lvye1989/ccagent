import assert from "node:assert/strict";
import test from "node:test";
import { downloadMirrorEarthRainfall } from "./rainfall-mirror-earth.js";
import { parseRainfallRows } from "./rainwater-data.js";

const now = new Date("2026-12-11T00:00:00Z");
const signal = new AbortController().signal;
const key = "fixture-secret-key";
const place = { id: "Q393444", name: "朝阳区", latitude: 43.83061, longitude: 125.2827 };
const districts = [
  { code: "110105", admin_level: 3, name_zh: "朝阳区", full_path_zh: "北京市朝阳区", lat: 39.92, lon: 116.44, country_code: "CN" },
  { code: "220104", admin_level: 3, name_zh: "朝阳区", full_path_zh: "吉林省长春市朝阳区", lat: 43.83, lon: 125.28, country_code: "CN" },
];

function archive(year: number) {
  const time: string[] = [];
  for (let day = Date.UTC(year, 0, 1); day < Date.UTC(year + 1, 0, 1); day += 86_400_000) {
    time.push(new Date(day).toISOString().slice(0, 10));
  }
  return {
    latitude: 43.75, longitude: 125.25, timezone: "Asia/Shanghai", utc_offset_seconds: 28_800,
    daily_units: { precipitation_sum: "mm" }, daily: { time, precipitation_sum: time.map<number>(day => day === "2024-02-29" ? 2.65 : 0) },
  };
}

function fixture() {
  const calls: { url: URL; options?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, options) => {
    const url = new URL(input as URL);
    calls.push({ url, options });
    if (url.pathname === "/api/geo/v1/search") return Response.json({ items: districts });
    return Response.json(archive(Number(url.searchParams.get("start_date")!.slice(0, 4))));
  };
  return { fetcher, calls };
}

test("downloads exact mainland locality and only complete calendar years, using Beijing dates", async () => {
  const { fetcher, calls } = fixture();
  const result = await downloadMirrorEarthRainfall("吉林省长春市朝阳区", signal, fetcher, now, key);
  assert.equal(result.city, "吉林省长春市朝阳区");
  assert.match(result.location, /行政区划 220104.*ERA5 网格 43\.75000/u);
  assert.match(result.label, /ERA5.*北京时间/u);
  assert(!JSON.stringify(result).includes(key));

  const [geo, ...years] = calls;
  assert.equal(geo?.url.pathname, "/api/geo/v1/search");
  assert.deepEqual(Object.fromEntries(geo!.url.searchParams), {
    q: "朝阳区", scope: "cn", country: "CN", max_level: "3", limit: "50", fallback: "none",
  });
  assert.equal(new Headers(geo?.options?.headers).get("X-API-Key"), key);
  assert.equal(years.length, 10);
  for (const [index, { url, options }] of years.entries()) {
    assert.equal(options?.redirect, "error");
    assert.equal(url.origin + url.pathname, "https://api.mirror-earth.com/v1/archive");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      latitude: "43.83000", longitude: "125.28000", start_date: `${2016 + index}-01-01`, end_date: `${2016 + index}-12-31`,
      models: "era5", daily: "precipitation_sum", precipitation_unit: "mm", timezone: "Asia/Shanghai", apikey: key,
    });
  }
  const parsed = parseRainfallRows(result.csv);
  assert.equal(parsed.length, 3653);
  assert.equal(parsed[0]?.date, "2016-01-01");
  assert.equal(parsed.at(-1)?.date, "2025-12-31");
  assert.equal(parsed.find(row => row.date === "2024-02-29")?.mm, 2.65);
});

test("leaves unqualified same-name districts unresolved and keeps street addresses local", async () => {
  const { fetcher, calls } = fixture();
  await assert.rejects(downloadMirrorEarthRainfall("朝阳区", signal, fetcher, now, key), { code: "ENERGY_RAINFALL_AMBIGUOUS" });
  await assert.rejects(downloadMirrorEarthRainfall("吉林省长春市朝阳区人民大街100号", signal, fetcher, now, key),
    { code: "ENERGY_RAINFALL_LOCALITY", status: 400 });
  assert.deepEqual(calls.map(call => call.url.pathname), ["/api/geo/v1/search"]);
});

test("a transient archive failure retries a single year and keeps each daily observation once", async () => {
  const calls: number[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input as URL);
    const year = Number(url.searchParams.get("start_date")!.slice(0, 4));
    assert.equal(init?.method, "GET");
    assert.equal(url.searchParams.get("apikey"), key);
    const failOnce = year === 2024 && !calls.includes(year);
    calls.push(year);
    if (failOnce) return new Response("", { status: 502 });
    return Response.json(archive(year));
  };
  const result = await downloadMirrorEarthRainfall("朝阳区", signal, fetcher, now, key, place);
  assert.deepEqual(calls.sort(), [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2024, 2025]);
  assert.equal(parseRainfallRows(result.csv).length, 3653);
  assert(!JSON.stringify(result).includes(key));
});

test("rejects wrong dates, missing values, wrong units or time zone, and inconsistent grids", async () => {
  for (const damage of [
    (data: ReturnType<typeof archive>) => { data.daily.precipitation_sum[4] = -999; },
    (data: ReturnType<typeof archive>) => { data.daily.time[4] = data.daily.time[3]!; },
    (data: ReturnType<typeof archive>) => { data.daily.time.pop(); },
    (data: ReturnType<typeof archive>) => { data.daily_units.precipitation_sum = "m"; },
    (data: ReturnType<typeof archive>) => { data.timezone = "UTC"; },
    (data: ReturnType<typeof archive>) => { data.latitude += 0.25; },
  ]) {
    const fetcher: typeof fetch = async input => {
      const url = new URL(input as URL);
      if (url.pathname !== "/v1/archive") assert.fail("Verified Wikidata point should skip geocoding");
      const year = Number(url.searchParams.get("start_date")!.slice(0, 4));
      const payload = archive(year);
      if (year === 2017) damage(payload);
      return Response.json(payload);
    };
    await assert.rejects(downloadMirrorEarthRainfall("吉林省长春市朝阳区", signal, fetcher, now, key, place),
      { code: "ENERGY_RAINFALL_DATA" });
  }
});

test("keeps secrets out of provider errors and respects an already aborted download", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async input => {
    calls += 1;
    throw new Error(String(input));
  };
  await assert.rejects(downloadMirrorEarthRainfall("朝阳区", signal, fetcher, now, key, place),
    (error: Error) => error.message.startsWith("镜像地球逐日降水下载") && !String(error.stack).includes(key));
  assert.equal(calls, 2);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(downloadMirrorEarthRainfall("朝阳区", abort.signal, fetcher, now, key, place), { name: "AbortError" });
  assert.equal(calls, 2);
});
