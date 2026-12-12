import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { StoredEnergy } from "./office-draft-migration.js";
import { OfficeProjectWeather, projectHeatingDates } from "./office-project-weather.js";
import { WeatherDatabase, weatherTimezone, type WeatherDatasetInput, type WeatherRequest } from "./weather-database.js";

test("reads explicit local heating dates, including a cross-year season", () => {
  assert.deepEqual(projectHeatingDates("2025年11月15日—次年3月15日"), { startDate: "2025-11-15", endDate: "2026-03-15" });
  assert.deepEqual(projectHeatingDates("2025-11-15 至 2026-03-15"), { startDate: "2025-11-15", endDate: "2026-03-15" });
  assert.equal(projectHeatingDates("每年11月15日至次年3月15日"), undefined);
  assert.equal(projectHeatingDates("2025-11-15 至 2026-03-15 待核"), undefined);
});

test("offers the uncovered project period, checks scope on consent and reuses its persisted temperatures", async hooks => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "ccagent-project-weather-"));
  hooks.after(() => rm(folder, { recursive: true, force: true }));
  const database = new WeatherDatabase(path.join(folder, "weather.json"));
  const signal = new AbortController().signal;
  const ctx = { signal, assertCurrent: async () => {} };
  let projectAddress = "河南省郑州市东风路6号";
  let heatingPeriod = "2025-12-01 至 2025-12-01";
  const workbench = new OfficeProjectWeather(path.join(folder, "task"), database, async () => ({
    state: { values: { projectAddress, heatingPeriod }, conflicts: [] },
  }) as unknown as StoredEnergy);
  let calls = 0;
  const download = async (request: WeatherRequest): Promise<WeatherDatasetInput> => {
    calls++;
    assert.equal(request.locality, "河南省郑州市", "Street and building stay local");
    const { startDate } = request;
    return { ...request, latitude: 34.75, longitude: 113.65, timezone: weatherTimezone,
      label: "气象数据样本", sourceUrl: "https://example.com/weather", downloadedAt: "2026-01-01T00:00:00.000Z",
      daily: [{ date: startDate, meanTempC: 2 }],
      hourly: Array.from({ length: 24 }, (_, hour) => ({ time: `${startDate}T${String(hour).padStart(2, "0")}:00`, tempC: 2 })),
    };
  };
  const before = await workbench.overview({}, signal);
  assert.equal(before.coverage, false);
  assert.deepEqual(before.items, []);
  assert("offer" in before && before.offer);
  const { token, startDate, endDate } = before.offer;
  const period = { startDate, endDate };
  assert.equal(calls, 0);

  projectAddress = "河南省洛阳市";
  await assert.rejects(workbench.acquire(token, period, ctx, download), { code: "ENERGY_WEATHER_REQUEST_CHANGED" });
  assert.equal(calls, 0);
  projectAddress = "河南省郑州市东风路6号";

  await assert.rejects(workbench.acquire(token, period, ctx, async request => {
    const data = await download(request);
    heatingPeriod = "2025-12-02 至 2025-12-02";
    return data;
  }), { code: "ENERGY_WEATHER_REQUEST_CHANGED" });
  assert.deepEqual(await database.list(), []);
  heatingPeriod = "2025-12-01 至 2025-12-01";

  const result = await workbench.acquire(token, period, ctx, download);
  assert.equal(result.hourly.length, 24);
  assert.deepEqual((await workbench.detail(result.dataset.id, startDate, signal)).daily, [{ date: startDate, meanTempC: 2 }]);
  assert.equal((await workbench.overview({}, signal)).coverage, true);
  assert.equal((await workbench.lookup({}, signal)).status, "available");
  assert.equal((await workbench.acquire(token, period, ctx, download)).dataset.id, result.dataset.id);
  assert.equal(calls, 2, "A second acceptance reuses the complete local set");
});
