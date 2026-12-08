import { cadUnits } from "../depthmapx/cad-geometry.js";

const RAD = Math.PI / 180;
const WGS84_A = 6378137;
const WGS84_F = 1 / 298.257223563;
const WGS84_B = WGS84_A * (1 - WGS84_F);
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const WEB_MERCATOR_MAX_LAT = 85.0511287798066;
const MAX_SITE_RADIUS_METERS = 20_000;

export function metersPerDrawingUnit(insunits) {
  return Number.isInteger(insunits) ? cadUnits(insunits).metersPerUnit : null;
}

function isPoint(point) {
  return Array.isArray(point) && point.length === 2 && Number.isFinite(point[0]) && Number.isFinite(point[1]);
}

function isMapPoint(point) {
  return isPoint(point) && Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= WEB_MERCATOR_MAX_LAT;
}

function samePoint(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}

function fromLonLat([lon, lat]) {
  const lambda = lon * RAD, phi = lat * RAD;
  const sinPhi = Math.sin(phi), cosPhi = Math.cos(phi);
  const sinLambda = Math.sin(lambda), cosLambda = Math.cos(lambda);
  const primeVertical = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinPhi ** 2);
  const up = [cosPhi * cosLambda, cosPhi * sinLambda, sinPhi];
  return {
    xyz: [primeVertical * up[0], primeVertical * up[1], primeVertical * (1 - WGS84_E2) * sinPhi],
    east: [-sinLambda, cosLambda, 0],
    north: [-sinPhi * cosLambda, -sinPhi * sinLambda, cosPhi],
    up,
  };
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function checkSiteRadius(distance, limit = MAX_SITE_RADIUS_METERS) {
  if (!Number.isFinite(distance) || distance - limit > 1e-6) {
    throw new Error("当前配准适用于局部场地，所有控制点和图形须距第一个控制点 20 公里以内。请缩小范围。");
  }
}

function checkLongitude(lon, originLon) {
  if (Math.abs(lon - originLon) > 180) throw new Error("场地跨越 180° 经线，请分开配准后再叠加。");
}

function toLocalMeters(point, frame, originLon) {
  checkLongitude(point[0], originLon);
  const target = fromLonLat(point);
  const difference = target.xyz.map((value, axis) => value - frame.xyz[axis]);
  // Allow the curvature offset near the limit while ruling out the opposite ellipsoid surface.
  checkSiteRadius(Math.hypot(...difference), 2 * MAX_SITE_RADIUS_METERS);
  const local = [dot(difference, frame.east), dot(difference, frame.north)];
  checkSiteRadius(Math.hypot(...local));
  return local;
}

/** Two-point similarity in the WGS84 local east/north tangent plane. The first pair is exact.
 * Locked mode preserves the supplied physical scale. Fit mode estimates uniform scale from both pairs.
 * The second anchor residual is in tangent-plane metres. It does not measure independent accuracy.
 */
export function calibrateCadMap({ cadPoints, mapPoints, mode = "fit", metersPerUnit: sourceScale } = {}) {
  if (!Array.isArray(cadPoints) || cadPoints.length !== 2 || !cadPoints.every(isPoint)) {
    throw new Error("请提供两个不同的 CAD 坐标，每组包含有效的 X 和 Y。");
  }
  if (!Array.isArray(mapPoints) || mapPoints.length !== 2 || !mapPoints.every(isMapPoint)) {
    throw new Error("请输入两个有效的 WGS84 经纬度。经度须在 ±180°，纬度须在 Web Mercator 的 ±85.0511° 内。");
  }
  if (mode !== "fit" && mode !== "locked") throw new Error("请选择有效的 CAD 配准比例方式。");
  if (sourceScale != null && (!Number.isFinite(sourceScale) || sourceScale <= 0)) {
    throw new Error("每个 CAD 图纸单位对应的米数须为有限正数。");
  }
  if (mode === "locked" && sourceScale == null) {
    throw new Error("锁定比例需要已知的图纸单位。请设置每个 CAD 图纸单位对应的米数，或使用两点拟合。");
  }

  const [cadOrigin, cadSecond] = cadPoints;
  const dx = cadSecond[0] - cadOrigin[0], dy = cadSecond[1] - cadOrigin[1];
  const cadBaselineUnits = Math.hypot(dx, dy);
  if (!Number.isFinite(cadBaselineUnits) || cadBaselineUnits === 0) {
    throw new Error("CAD 控制点重合或间距无效。请选择两个不同的控制点。");
  }

  const [mapOrigin, mapSecond] = mapPoints;
  const frame = fromLonLat(mapOrigin);
  const [east, north] = toLocalMeters(mapSecond, frame, mapOrigin[0]);
  const mapBaselineMeters = Math.hypot(east, north);
  if (mapBaselineMeters < 0.001) throw new Error("地图控制点重合或相距不足 1 毫米。请选择距离更远的控制点。");

  const fittedMetersPerUnit = mapBaselineMeters / cadBaselineUnits;
  const metersPerUnit = mode === "locked" ? sourceScale : fittedMetersPerUnit;
  if (!Number.isFinite(fittedMetersPerUnit) || fittedMetersPerUnit <= 0) {
    throw new Error("控制点之间无法计算有效比例。请检查 CAD 坐标和地图坐标。");
  }
  const lockedBaselineMeters = sourceScale == null ? null : cadBaselineUnits * sourceScale;
  const appliedBaselineMeters = cadBaselineUnits * metersPerUnit;
  checkSiteRadius(appliedBaselineMeters);
  if (lockedBaselineMeters != null && (!Number.isFinite(lockedBaselineMeters) || lockedBaselineMeters <= 0)) {
    throw new Error("指定的图纸比例与控制点间距无法换算为有效的米数。");
  }
  const scaleErrorPercent = sourceScale == null ? null : (fittedMetersPerUnit / sourceScale - 1) * 100;
  if (scaleErrorPercent != null && !Number.isFinite(scaleErrorPercent)) {
    throw new Error("图纸单位与控制点拟合比例相差过大。请检查单位和坐标。");
  }

  const angle = Math.atan2(north, east) - Math.atan2(dy, dx);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const calibration = {
    mode, cadOrigin: [...cadOrigin], mapOrigin: [...mapOrigin], frame, cos, sin,
    metersPerUnit, fittedMetersPerUnit, sourceMetersPerUnit: sourceScale ?? null,
    rotationDegrees: Math.atan2(sin, cos) / RAD,
    cadBaselineUnits, mapBaselineMeters, scaleErrorPercent,
    residualMeters: Math.abs(appliedBaselineMeters - mapBaselineMeters),
  };
  cadToLonLat(cadSecond, calibration);
  return calibration;
}

/** East/north metre offsets from the first map anchor, independent of Web Mercator scale. */
export function cadToLocalMeters(point, { cadOrigin, metersPerUnit, cos, sin }) {
  if (!isPoint(point)) throw new Error("图形包含无效的 CAD 坐标。");
  const dx = (point[0] - cadOrigin[0]) * metersPerUnit;
  const dy = (point[1] - cadOrigin[1]) * metersPerUnit;
  checkSiteRadius(Math.hypot(dx, dy));
  return [dx * cos - dy * sin, dx * sin + dy * cos];
}

/** Project the tangent-plane point along local up to the WGS84 ellipsoid. */
export function cadToLonLat(point, calibration) {
  const [east, north] = cadToLocalMeters(point, calibration);
  const { frame, mapOrigin } = calibration;
  if (east === 0 && north === 0) return [...mapOrigin];
  const tangent = frame.xyz.map((value, i) => value + east * frame.east[i] + north * frame.north[i]);
  const axes = [WGS84_A, WGS84_A, WGS84_B];
  const scaled = tangent.map((value, i) => value / axes[i]);
  const normal = frame.up.map((value, i) => value / axes[i]);
  // Use the near root of the line/ellipsoid intersection without cancellation.
  const a = dot(normal, normal), b = dot(scaled, normal), c = dot(scaled, scaled) - 1;
  const height = -c / (b + Math.sqrt(b * b - a * c));
  const [x, y, z] = tangent.map((value, i) => value + height * frame.up[i]);
  const lonLat = [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y) * (1 - WGS84_E2)) / RAD];
  if (!isMapPoint(lonLat)) throw new Error("投影后的图形超出地图支持的纬度范围。");
  checkLongitude(lonLat[0], mapOrigin[0]);
  return lonLat;
}

export function lonLatToCad(point, calibration) {
  if (!isMapPoint(point)) throw new Error("地图图形包含无效的 WGS84 经纬度。");
  const { frame, mapOrigin, cadOrigin, cos, sin, metersPerUnit } = calibration;
  const [east, north] = toLocalMeters(point, frame, mapOrigin[0]);
  const cadPoint = [cadOrigin[0] + (east * cos + north * sin) / metersPerUnit,
    cadOrigin[1] + (north * cos - east * sin) / metersPerUnit];
  if (!isPoint(cadPoint)) throw new Error("当前配准比例无法生成有效的 CAD 坐标。");
  return cadPoint;
}

function feature(id, type, coordinates, properties) {
  return { type: "Feature", id, geometry: { type, coordinates }, properties };
}

function collection(features) {
  return { type: "FeatureCollection", features };
}

function polygonRing(points, project) {
  if (!Array.isArray(points) || points.length < 3 || !points.every(isPoint)) {
    throw new Error("分析面缺少有效的 CAD 边界坐标。");
  }
  const ring = samePoint(points[0], points.at(-1)) ? points.slice(0, -1) : [...points];
  const [x, y] = ring[0];
  let area = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
    area += (ax - x) * (by - y) - (ay - y) * (bx - x);
  }
  if (!Number.isFinite(area) || area === 0) throw new Error("分析面面积为零或无效，请检查 CAD 边界。");
  if (area < 0) ring.reverse();
  const projected = ring.map(project);
  projected.push([...projected[0]]);
  return projected;
}

export function cadToGeoJson(drawing, calibration) {
  const features = drawing.paths.map(({ id, handle, layer, points, closed }, index) => {
    const coordinates = points.map(point => cadToLonLat(point, calibration));
    if (coordinates.length < 2) throw new Error("图纸线段缺少有效的端点坐标。");
    if (closed && !samePoint(coordinates[0], coordinates.at(-1))) coordinates.push([...coordinates[0]]);
    const pathId = id ?? handle ?? index + 1;
    return feature(`cad-${pathId}`, "LineString", coordinates, { kind: "cad", id: pathId, layer, handle, closed: Boolean(closed) });
  });
  return collection(features);
}

const defaultMetric = { segments: "integration", axial: "connectivity", visibility: "connectivity", convex: "connectivity" };

/** Properties keep the original CAD measures, including values for radii not currently displayed. */
export function syntaxToGeoJson(result, calibration, selection = {}) {
  const project = point => cadToLonLat(point, calibration);
  const kind = result.kind ?? "segments";
  const metadata = result.metadata ?? {};
  const layer = metadata.layer ?? metadata.boundaryLayer ?? null;
  const analysisMetersPerUnit = metadata.metersPerUnit ?? null;
  if (kind === "isovist") {
    const { area, perimeter, farthestDistance, maxDistance } = result.diagnostics ?? {};
    const values = { area: area ?? null, perimeter: perimeter ?? null, farthestDistance: farthestDistance ?? null };
    const radius = maxDistance ?? metadata.maxDistance ?? null;
    const properties = { kind, layer, analysisMetersPerUnit, metric: "isovist", radius, value: values.area, measurements: [{ radius, values }] };
    return collection([
      feature("isovist-area", "Polygon", [polygonRing(result.polygon, project)], { ...properties, id: "area", role: "visibility-area" }),
      feature("isovist-origin", "Point", project(result.origin), { ...properties, id: "origin", role: "observation-point" }),
    ]);
  }

  const metric = selection.metric ?? metadata.metric ?? defaultMetric[kind];
  const analysisResults = result.results ?? [];
  const radius = selection.radius === undefined ? analysisResults[0]?.radius ?? null : selection.radius;
  const selected = analysisResults.findIndex(entry => entry.radius === radius);
  if (selected === -1 && analysisResults.length) throw new Error("空间句法结果中没有所选分析半径。");
  const propertiesFor = (item, index) => {
    const measurements = analysisResults.map(entry => ({ radius: entry.radius, values: entry.values[index] ?? {} }));
    const value = measurements[selected]?.values[metric];
    return {
      kind, id: item.id ?? index + 1, layer, analysisMetersPerUnit, metric, radius,
      handles: item.handles ?? [], value: Number.isFinite(value) ? value : null, measurements,
    };
  };
  if (kind === "segments" || kind === "axial") {
    return collection(result.segments.map((segment, index) => {
      const properties = propertiesFor(segment, index);
      return feature(`${kind}-${properties.id}`, "LineString", [project(segment.a), project(segment.b)], properties);
    }));
  }
  if (kind === "visibility") {
    const half = result.cellSize / 2;
    if (!Number.isFinite(half) || half <= 0) throw new Error("可视图的网格间距无效。");
    return collection(result.cells.map((cell, index) => {
      const [x, y] = cell.point;
      const corners = [[x - half, y - half], [x + half, y - half], [x + half, y + half], [x - half, y + half]];
      const properties = propertiesFor(cell, index);
      return feature(`visibility-${properties.id}`, "Polygon", [polygonRing(corners, project)], properties);
    }));
  }
  if (kind === "convex") {
    return collection(result.spaces.map((space, index) => {
      const properties = propertiesFor(space, index);
      return feature(`convex-${properties.id}`, "Polygon", [polygonRing(space.points, project)], properties);
    }));
  }
  throw new Error("这个空间句法结果类型暂时无法叠加到地图。");
}
