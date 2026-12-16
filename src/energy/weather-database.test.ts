import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { projectRainfallLocality } from "./rainfall-locality.js";
import { calculateHeatingDegreeDays, calculateWeatherTemperatureBins, weatherDayAt, weatherHourAt, weatherPeriodBounds } from "./weather-calculations.js";
import { checkedWeatherRequest, MissingWeatherCoverageError, WeatherDatabase, type WeatherDatasetInput } from "./weather-database.js";
import { downloadHistoricalWeather } from "./weather-download.js";

const period = { startDate: "2024-02-28", endDate: "2024-03-01" };
const request = { locality: "河南省辉县市", ...period };
const { startMs, days } = weatherPeriodBounds(period);
const daily = Array.from({ length: days }, (_, index) => ({ date: weatherDayAt(startMs, index), meanTempC: [4.5, 10, 21][index]! }));
const hourly = Array.from({ length: days * 24 }, (_, index) => ({ time: weatherHourAt(startMs, index), tempC: index % 2 ? -2.7 : 5.2 }));
const input: WeatherDatasetInput = {
  ...request, latitude: 35.46, longitude: 113.8, timezone: "Asia/Shanghai", label: "逐时和逐日日均气温",
  sourceUrl: "https://example.org/dataset", downloadedAt: "2025-12-01T00:00:00.000Z", daily, hourly,
};

test("persist and reuse a complete temperature series without crossing locality or provenance", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "weather-data-"));
  try {
    const file = path.join(directory, "weather.json");
    const database = new WeatherDatabase(file);
    await assert.rejects(database.read(request), MissingWeatherCoverageError);
    await assert.rejects(database.save({ ...input, hourly: hourly.slice(1) }), { code: "ENERGY_WEATHER_COVERAGE" });
    await assert.rejects(database.save(input, { async assertCurrent() { throw new Error("location changed"); } }), /location changed/u);
    assert.deepEqual(await database.list(), []);

    const [saved, duplicate] = await Promise.all([
      database.save(input), database.save({ ...input, downloadedAt: "2025-12-02T00:00:00.000Z" }),
    ]);
    assert.equal(saved.id, duplicate.id);
    assert.deepEqual(await database.list(), [saved]);
    const subperiod = { startDate: "2024-02-29", endDate: "2024-02-29" };
    const reopened = new WeatherDatabase(file);
    assert.deepEqual(await reopened.read({ locality: "河南省 / 辉县市", ...subperiod }),
      { dataset: saved, daily: daily.slice(1, 2), hourly: hourly.slice(24, 48) });
    await assert.rejects(reopened.read({ ...request, locality: "辽宁省朝阳市" }), MissingWeatherCoverageError);
    await assert.rejects(reopened.read({ ...request, startDate: "2024-02-27" }), MissingWeatherCoverageError);
    await assert.rejects(reopened.save({ ...input, sourceUrl: "https://example.org/?api_key=private" }), { code: "ENERGY_WEATHER_DATA" });

    const newer = await reopened.save({ ...input, label: "第二份气温来源" });
    assert.notEqual(newer.id, saved.id);
    assert.equal((await reopened.read(request)).dataset.id, newer.id);
    assert.equal((await reopened.readDataset(saved.id, subperiod.startDate, subperiod.endDate)).dataset.id, saved.id);
    assert.doesNotMatch(await readFile(file, "utf8"), /private/u);
    assert.deepEqual(await reopened.savedDataset(newer.id), { dataset: newer, daily, hourly });
    await assert.rejects(reopened.remove(newer.id, { assertCurrent: async () => { throw Error("account changed"); } }), /account changed/u);
    assert.equal((await reopened.read(request)).dataset.id, newer.id);
    await reopened.remove(newer.id, {});
    assert.equal((await reopened.read(request)).dataset.id, saved.id);
    await assert.rejects(reopened.savedDataset(newer.id), { code: "ENERGY_WEATHER_NOT_FOUND" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("calculate separate inclusive meter periods and temperature bin hours", () => {
  const periods = [{ startDate: period.startDate, endDate: "2024-02-29" }, { startDate: period.endDate, endDate: period.endDate }];
  const results = calculateHeatingDegreeDays(daily, periods, 18);
  assert.deepEqual(results.map(result => result.heatingDegreeDays), [21.5, 0]);
  assert.deepEqual(calculateWeatherTemperatureBins(hourly), [{ temperatureC: -3, hours: 36 }, { temperatureC: 5, hours: 36 }]);
  assert.throws(() => calculateHeatingDegreeDays(daily.slice(1), periods, 18), { code: "ENERGY_WEATHER_COVERAGE" });
  assert.throws(() => calculateHeatingDegreeDays(daily, [period, ...periods], 18), { code: "ENERGY_WEATHER_HDD" });
  assert.throws(() => weatherPeriodBounds({ startDate: "2023-02-29", endDate: "2023-03-01" }), { code: "ENERGY_WEATHER_PERIOD" });
  assert.throws(() => checkedWeatherRequest({ ...request, locality: "河南省辉县市东大街88号" }), { code: "ENERGY_WEATHER_LOCALITY" });
  assert.equal(projectRainfallLocality("河南省辉县市东大街88号"), "河南省辉县市");
  assert.equal(checkedWeatherRequest({ ...request, locality: "吉林省 长春" }).locality, "吉林省 长春");
});

test("open-meteo uses the requested date bounds, Shanghai hours and customer credentials without persisting them", async () => {
  const seen: URL[] = [];
  function fetchFixture(missingHour = false): typeof fetch {
    return async input => {
      const url = new URL(String(input));
      seen.push(url);
      assert.equal(url.searchParams.has("maxlag"), false);
      if (url.searchParams.get("action") === "wbsearchentities") {
        assert.equal(url.searchParams.get("search"), "辉县市");
        return Response.json({ search: [{ id: "Q111", label: "辉县市", description: "河南省县级市" }] });
      }
      if (url.searchParams.get("action") === "wbgetentities") {
        const claim = (value: unknown) => ({ mainsnak: { datavalue: { value } } });
        return Response.json({ entities: { Q111: { claims: { P17: [claim({ id: "Q148" })], P625: [claim({ latitude: 35.46, longitude: 113.8 })] } } } });
      }
      return Response.json({
        timezone: "Asia/Shanghai", utc_offset_seconds: 28_800,
        daily_units: { temperature_2m_mean: "°C" }, hourly_units: { temperature_2m: "°C" },
        daily: { time: daily.map(({ date }) => date), temperature_2m_mean: daily.map(({ meanTempC }) => meanTempC) },
        hourly: { time: hourly.map(({ time }) => time), temperature_2m: hourly.map(({ tempC }, index) => missingHour && index === 14 ? null : tempC) },
      });
    };
  }
  const archive = await downloadHistoricalWeather(request, undefined, fetchFixture(), "sample-test-key");
  assert.deepEqual(archive.daily, daily);
  assert.deepEqual(archive.hourly, hourly);
  assert.equal(archive.timezone, "Asia/Shanghai");
  const endpoint = seen.at(-1)!;
  assert.equal(endpoint.hostname, "customer-archive-api.open-meteo.com");
  assert.equal(endpoint.searchParams.get("apikey"), "sample-test-key");
  assert.equal(endpoint.searchParams.get("timezone"), "Asia/Shanghai");
  assert.equal(endpoint.searchParams.get("models"), "era5_land");
  assert.equal(endpoint.searchParams.get("start_date"), period.startDate);
  assert.equal(endpoint.searchParams.get("end_date"), period.endDate);
  assert.equal(endpoint.searchParams.get("daily"), "temperature_2m_mean");
  assert.equal(endpoint.searchParams.get("hourly"), "temperature_2m");
  assert.equal(new URL(archive.sourceUrl).searchParams.has("apikey"), false);
  await assert.rejects(downloadHistoricalWeather(request, undefined, fetchFixture(true), ""), { code: "ENERGY_WEATHER_DATA" });
  assert.equal(seen.at(-1)?.hostname, "archive-api.open-meteo.com");
  const abort = AbortSignal.abort();
  await assert.rejects(downloadHistoricalWeather(request, abort, () => assert.fail("cancelled request made a network call")), { name: "AbortError" });
});

test("an approved weather lookup verifies the city and province in one current administrative chain", async () => {
  const wikidataCalls: string[] = [];
  const claim = (id: string) => ({ mainsnak: { datavalue: { value: { id } } } });
  const fixtures = {
    Q111: { claims: { P17: [claim("Q148")], P625: [{ mainsnak: { datavalue: { value: { latitude: 35.46, longitude: 113.8 } } } }],
      P131: [claim("Q222")] } },
    Q112: { claims: { P17: [claim("Q148")], P625: [{ mainsnak: { datavalue: { value: { latitude: 30, longitude: 110 } } } }],
      P131: [claim("Q223")] } },
    Q222: { labels: { zh: { value: "新乡市" } }, claims: { P131: [claim("Q333")] } },
    Q223: { labels: { zh: { value: "另一市" } }, claims: { P131: [claim("Q333")] } },
    Q333: { labels: { zh: { value: "河南省" } }, claims: {} },
  };
  let archiveQueries = 0;
  const fetcher: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.hostname === "www.wikidata.org") {
      assert.equal(url.searchParams.has("maxlag"), false);
      if (url.searchParams.get("action") === "wbsearchentities") {
        assert.equal(url.searchParams.get("search"), "辉县市");
        return Response.json({ search: [
          { id: "Q111", label: "辉县市", description: "中国河南省下辖县级市" },
          { id: "Q112", label: "辉县市", description: "中国河南省下辖县级市" },
        ] });
      }
      const ids = url.searchParams.get("ids")!;
      wikidataCalls.push(ids);
      return Response.json({ entities: Object.fromEntries(ids.split("|").map(id => [id, fixtures[id as keyof typeof fixtures]])) });
    }
    archiveQueries++;
    assert.equal(url.searchParams.get("latitude"), "35.46000");
    return Response.json({
      timezone: "Asia/Shanghai", utc_offset_seconds: 28_800,
      daily_units: { temperature_2m_mean: "°C" }, hourly_units: { temperature_2m: "°C" },
      daily: { time: daily.map(({ date }) => date), temperature_2m_mean: daily.map(({ meanTempC }) => meanTempC) },
      hourly: { time: hourly.map(({ time }) => time), temperature_2m: hourly.map(({ tempC }) => tempC) },
    });
  };
  const data = await downloadHistoricalWeather({ ...request, locality: "河南省新乡市辉县市" }, undefined, fetcher, "");
  assert.equal(data.locality, "河南省新乡市辉县市");
  assert.deepEqual(wikidataCalls, ["Q111|Q112", "Q222|Q223", "Q333"]);
  assert.equal(archiveQueries, 1);
  await assert.rejects(downloadHistoricalWeather({ ...request, locality: "湖北省新乡市辉县市" }, undefined, fetcher, ""), {
    code: "ENERGY_WEATHER_LOCALITY",
  });
  assert.equal(archiveQueries, 1);
});
