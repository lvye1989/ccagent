import assert from "node:assert/strict";
import { test } from "node:test";
import GeoJSON from "ol/format/GeoJSON.js";
import { fromLonLat, get, toLonLat, transform, transformExtent } from "ol/proj.js";
import { analyzeNetwork } from "../depthmapx/engine.js";
import { analyzeAxial, analyzeConvex } from "../depthmapx/graph-modes.js";
import { analyzeIsovist } from "../depthmapx/isovist.js";
import { analyzeVisibility } from "../depthmapx/visibility.js";
import { cadToGeoJson, cadToLocalMeters, cadToLonLat, calibrateCadMap, lonLatToCad, metersPerDrawingUnit, syntaxToGeoJson } from "../web/gis-geometry.js";
import { AMAP_PROJECTION, gcj02ToWgs84, registerAmapProjection, wgs84ToGcj02 } from "../web/gis-amap-coordinates.js";

const metres = 6378137;
const rad = Math.PI / 180;
const base = { cadPoints: [[0, 0], [100, 0]], mapPoints: [[0, 0], [100 / metres / rad, 0]] };
const calibration = calibrateCadMap(base);

function near(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be within ${tolerance} of ${expected}`);
}

function nearPoint(actual, expected, tolerance) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => near(value, expected[i], tolerance));
}

test("AMap uses the expected GCJ-02 shift in Beijing and preserves distant overseas coordinates", () => {
  const beijing = [116.397128, 39.916527];
  const gcj = wgs84ToGcj02(beijing);
  nearPoint(gcj, [116.403372, 39.917931], 0.0000006);
  nearPoint(gcj02ToWgs84(gcj), beijing, 1e-9);
  const paris = [2.3522, 48.8566];
  assert.deepEqual(wgs84ToGcj02(paris), paris);
  assert.deepEqual(gcj02ToWgs84(paris), paris);
});

test("OpenLayers transforms AMap coordinates, extents and multi-vertex GeoJSON round trips", () => {
  registerAmapProjection();
  const projection = get(AMAP_PROJECTION);
  assert.deepEqual(projection.getExtent(), get("EPSG:3857").getExtent());
  assert.equal(projection.canWrapX(), true);

  for (const coordinate of [[116.38617, 39.94187, 25], [121.4737, 31.2304, 0], [113.2644, 23.1291, 10], [2.3522, 48.8566, 5]]) {
    const amap = fromLonLat(coordinate, AMAP_PROJECTION);
    nearPoint(toLonLat(amap, AMAP_PROJECTION), coordinate, 1e-9);
    const wgsMercator = fromLonLat(coordinate);
    nearPoint(transform(wgsMercator, "EPSG:3857", AMAP_PROJECTION), amap, 1e-7);
    nearPoint(transform(amap, AMAP_PROJECTION, "EPSG:3857"), wgsMercator, 1e-6);
  }

  const bounds = [116.38, 39.93, 116.39, 39.94];
  const amapExtent = transformExtent(bounds, "EPSG:4326", AMAP_PROJECTION, 8);
  const [minLon, minLat, maxLon, maxLat] = transformExtent(amapExtent, AMAP_PROJECTION, "EPSG:4326", 8);
  assert.ok(minLon <= bounds[0] + 1e-9 && minLat <= bounds[1] + 1e-9);
  assert.ok(maxLon >= bounds[2] - 1e-9 && maxLat >= bounds[3] - 1e-9);

  const coordinates = [[116.385, 39.931], [116.387, 39.936], [116.388, 39.938], [116.39, 39.939]];
  const original = { type: "Feature", geometry: { type: "LineString", coordinates }, properties: { layer: "道路" } };
  const format = new GeoJSON({ featureProjection: AMAP_PROJECTION });
  const feature = format.readFeature(original);
  feature.getGeometry().getCoordinates().forEach((point, i) => nearPoint(point, fromLonLat(coordinates[i], AMAP_PROJECTION)));
  feature.getGeometry().transform(AMAP_PROJECTION, "EPSG:3857");
  feature.getGeometry().transform("EPSG:3857", AMAP_PROJECTION);
  const written = format.writeFeatureObject(feature);
  assert.deepEqual(written.properties, original.properties);
  written.geometry.coordinates.forEach((point, i) => nearPoint(point, coordinates[i]));
});

function checkPolygon(feature) {
  assert.equal(feature.geometry.type, "Polygon");
  const [ring] = feature.geometry.coordinates;
  assert.ok(ring.length >= 4);
  assert.deepEqual(ring[0], ring.at(-1));
  const [x, y] = ring[0];
  let area = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
    area += (ax - x) * (by - y) - (ay - y) * (bx - x);
  }
  assert.ok(area > 0);
}

test("fit maps both anchors using WGS84 ground scale at high latitude", () => {
  const lat = 70, lon = 15, distance = 120;
  const e2 = 0.0066943799901413165;
  const r = metres * Math.cos(lat * rad) / Math.sqrt(1 - e2 * Math.sin(lat * rad) ** 2);
  const lon2 = lon + distance / r / rad;
  const fit = calibrateCadMap({ cadPoints: [[10, 20], [130, 20]], mapPoints: [[lon, lat], [lon2, lat]] });
  near(fit.metersPerUnit, 1, 1e-8);
  assert.ok((lon2 - lon) * rad * metres > 340, "Web Mercator greatly exaggerates east-west distance at 70°N");
  assert.deepEqual(cadToLonLat([10, 20], fit), [lon, lat]);
  nearPoint(cadToLonLat([130, 20], fit), [lon2, lat]);
  near(fit.residualMeters, 0);
  assert.equal(fit.scaleErrorPercent, null);
  nearPoint(cadToLonLat([130, 20], JSON.parse(JSON.stringify(fit))), [lon2, lat]);
  nearPoint(lonLatToCad([lon2, lat], fit), [130, 20]);
});

test("locked scale rotates and locates the drawing with a second-anchor residual", () => {
  const mapPoint = [29, 54];
  const second = [29, 54.001];
  const locked = calibrateCadMap({ cadPoints: [[20, -17], [120, -17]], mapPoints: [mapPoint, second],
    mode: "locked", metersPerUnit: 1 });
  assert.equal(locked.metersPerUnit, 1);
  assert.equal(locked.sourceMetersPerUnit, 1);
  near(locked.rotationDegrees, 90, 1e-8);
  near(locked.mapBaselineMeters, 111.3056, 0.02);
  near(locked.fittedMetersPerUnit, locked.mapBaselineMeters / 100);
  near(locked.residualMeters, locked.mapBaselineMeters - 100);
  near(locked.scaleErrorPercent, 11.31, 0.02);
  nearPoint(cadToLocalMeters([120, -17], locked), [0, 100], 1e-8);
  const lonLat = cadToLonLat([120, -17], locked);
  near(lonLat[0], 29);
  assert.ok(lonLat[1] > mapPoint[1] && lonLat[1] < second[1]);
  assert.deepEqual(cadToLonLat([20, -17], locked), mapPoint);
  const other = [1030.43, 1204.88];
  nearPoint(lonLatToCad(cadToLonLat(other, locked), locked), other, 2e-9);
  nearPoint(lonLatToCad(cadToLonLat([20020, -17], locked), locked), [20020, -17], 5e-9);
  assert.equal(metersPerDrawingUnit(4), 0.001);
  assert.equal(metersPerDrawingUnit(1), 0.0254);
  assert.equal(metersPerDrawingUnit(6), 1);
  assert.equal(metersPerDrawingUnit(0), null);
  assert.equal(metersPerDrawingUnit("toString"), null);
});

test("invalid or unsuitable control points and projections are rejected", () => {
  assert.throws(() => calibrateCadMap({ ...base, mode: "locked" }), /已知的图纸单位/);
  assert.throws(() => calibrateCadMap({ ...base, mode: "locked", metersPerUnit: 0 }), /有限正数/);
  assert.throws(() => calibrateCadMap({ ...base, cadPoints: [[1, 1], [1, 1]] }), /CAD 控制点重合/);
  assert.throws(() => calibrateCadMap({ ...base, mapPoints: [[1, 1], [1, 1]] }), /地图控制点重合/);
  assert.throws(() => calibrateCadMap({ ...base, mapPoints: [[181, 1], [1, 1]] }), /经度须在/);
  assert.throws(() => calibrateCadMap({ ...base, mapPoints: [[1, 89], [1, 89.001]] }), /纬度须在/);
  assert.throws(() => calibrateCadMap({ ...base, mapPoints: [[1, 1], [1, 80]] }), /20 公里/);
  assert.throws(() => calibrateCadMap({ ...base, mapPoints: [[179.9999, 0], [-179.9999, 0]] }), /180° 经线/);
  assert.throws(() => cadToLonLat([21000, 0], calibration), /20 公里/);
  assert.throws(() => cadToLonLat([Number.NaN, 0], calibration), /无效的 CAD 坐标/);
  assert.throws(() => lonLatToCad([0, Infinity], calibration), /无效的 WGS84/);
});

test("reference CAD layers are projected as separate paths including closure", () => {
  const paths = [{ id: "A", layer: "道路", points: [[0, 0], [5, 6]] },
    { handle: "B", layer: "墙", points: [[20, 20], [22, 20], [22, 22]], closed: true }];
  const { type, features } = cadToGeoJson({ paths }, calibration);
  assert.equal(type, "FeatureCollection");
  assert.equal(features.length, 2);
  assert.equal(features[0].properties.layer, "道路");
  assert.equal(features[0].properties.kind, "cad");
  assert.equal(features[1].id, "cad-B");
  assert.equal(features[1].geometry.type, "LineString");
  assert.deepEqual(features[1].geometry.coordinates[0], features[1].geometry.coordinates.at(-1));
  assert.equal(paths[1].points.length, 3);
});

const paths = [
  { handle: "A", points: [[0, 0], [10, 0]] },
  { handle: "B", points: [[10, 0], [10, 10]] },
];
const rectangle = [[0, 0], [8, 0], [8, 4], [0, 4], [0, 0]];

test("segment and axial geometry keep each source handle and all metric/radius values", () => {
  const segments = analyzeNetwork({ paths, radii: [5, 300, null] });
  const { features } = syntaxToGeoJson({ ...segments, metadata: { layer: "道路", metersPerUnit: 0.001 } }, calibration,
    { metric: "choice", radius: 300 });
  const [line] = features;
  assert.equal(line.geometry.type, "LineString");
  assert.deepEqual(line.properties.measurements.map(item => item.radius), [5, 300, null]);
  const { layer, metric, value, radius, analysisMetersPerUnit } = line.properties;
  assert.deepEqual({ layer, metric, value, radius, analysisMetersPerUnit },
    { layer: "道路", metric: "choice", value: segments.results[1].values[0].choice, radius: 300, analysisMetersPerUnit: 0.001 });
  assert.ok("integration" in line.properties.measurements[0].values);
  assert.ok(line.properties.handles.length);
  assert.throws(() => syntaxToGeoJson(segments, calibration, { radius: 42 }), /分析半径/);

  const axial = analyzeAxial({ paths });
  const projected = syntaxToGeoJson(axial, calibration);
  assert.equal(projected.features[0].properties.kind, "axial");
  assert.deepEqual(projected.features[0].properties.measurements[0].values, axial.results[0].values[0]);
  assert.equal(projected.features[0].properties.radius, null);
});

test("visibility cells, convex surfaces, and isovists export real closed polygons", () => {
  const visibility = analyzeVisibility({ boundaries: [rectangle], obstacles: [], gridSize: 2 });
  const grid = syntaxToGeoJson(visibility, calibration);
  assert.equal(grid.features.length, visibility.cells.length);
  checkPolygon(grid.features[0]);
  assert.equal(grid.features[0].properties.value, visibility.results[0].values[0].connectivity);
  const [x, y] = visibility.cells[0].point;
  nearPoint(grid.features[0].geometry.coordinates[0][0], cadToLonLat([x - 1, y - 1], calibration));

  const convex = analyzeConvex({ polygons: [{ handle: "room", points: [...rectangle].reverse() }] });
  const [space] = syntaxToGeoJson(convex, calibration).features;
  checkPolygon(space);
  assert.equal(space.properties.kind, "convex");
  assert.deepEqual(space.properties.handles, ["room"]);

  const isovist = analyzeIsovist({ boundaries: [rectangle], obstacles: [], seed: [3, 2], maxDistance: 2 });
  const [area, origin] = syntaxToGeoJson(isovist, calibration).features;
  checkPolygon(area);
  assert.equal(area.properties.radius, 2);
  assert.equal(area.properties.value, isovist.diagnostics.area);
  assert.equal(area.properties.measurements[0].values.perimeter, isovist.diagnostics.perimeter);
  assert.equal(origin.properties.role, "observation-point");
  nearPoint(origin.geometry.coordinates, cadToLonLat([3, 2], calibration));
});
