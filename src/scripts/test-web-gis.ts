import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createGisPoiService, GisPoiError, overpassPoiResult, parseGisBounds, type GisPilot } from "../entrypoint/webGis.js";

const shichahai = parseGisBounds("116.3868,39.9366,116.3908,39.9396");
const temple = {
  type: "node", id: 1, lon: 116.389, lat: 39.938,
  tags: { "name:zh": "历史地点", name: "Historic site", historic: "monument" },
};

test("POI accepts a street-block rectangle and rejects empty, reversed and excessive bounds", () => {
  assert.deepEqual(shichahai, [116.3868, 39.9366, 116.3908, 39.9396]);
  for (const input of [null, "116,39,,40", "117,39,116,40", "116,39,117,40", "116,-91,116.001,-90", "0.000,1,1e-2,1.001"]) {
    assert.throws(() => parseGisBounds(input), GisPoiError);
  }
});

test("OSM results normalize nodes and centers, exclude out-of-box locations and cap the result", () => {
  const courtyard = { type: "way", id: 2, center: { lon: 116.388, lat: 39.937 }, tags: { amenity: "community_centre" } };
  const result = overpassPoiResult({ elements: [temple, courtyard, { ...temple, id: 3, lat: 40.1 }] }, shichahai);
  assert.deepEqual(result.items.map(item => item.id), ["node/1", "way/2"]);
  assert.equal(result.items[0]?.name, "历史地点");
  assert.equal(result.items[1]?.category, "公共设施");
  assert.equal(overpassPoiResult({ elements: [temple, courtyard] }, shichahai, 1).truncated, true);
  assert.throws(() => overpassPoiResult({ elements: [], remark: "timeout" }, shichahai), GisPoiError);
});

test("POI uses a bounded Overpass query and caches successful lookups", async () => {
  let requests = 0;
  const query = createGisPoiService(async (input, options) => {
    requests++;
    const url = new URL(String(input));
    assert.equal(url.origin, "https://overpass.private.coffee");
    assert.match(url.searchParams.get("data") ?? "", /\(39\.936600,116\.386800,39\.939600,116\.390800\);out center 251;/);
    assert.match(String((options?.headers as Record<string, string>)["User-Agent"]), /CCAGENT GIS/);
    return Response.json({ elements: [temple] });
  });
  assert.deepEqual(await query(shichahai), await query(shichahai));
  assert.equal(requests, 1);
});

test("a throttled request uses the dated pilot snapshot only when the box is fully covered", async () => {
  const pilot = JSON.parse(await readFile(new URL("../../web/gis-shichahai.json", import.meta.url), "utf8")) as GisPilot;
  let requests = 0;
  const query = createGisPoiService(async () => { requests++; return new Response(null, { status: 429 }); }, async () => pilot);
  const result = await query(shichahai);
  assert.match(result.source, /离线节点快照/);
  assert.ok(result.items.length >= 40);
  await assert.rejects(query([116.3907, 39.9395, 116.391, 39.94]), { status: 503 });
  await assert.rejects(query(shichahai, AbortSignal.abort()));
  assert.equal(requests, 2);
});
