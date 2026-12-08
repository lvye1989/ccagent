import { calibrateCadMap, lonLatToCad } from "./gis-geometry.js";
import { cadUnits } from "../depthmapx/cad-geometry.js";

export async function loadGisDemo() {
  const response = await fetch("/gis-shichahai.json");
  if (!response.ok) throw new Error("什刹海示例数据暂时无法读取。");
  const sample = await response.json();
  const [west, south, east] = sample.extent;
  const mapPoints = [[west, south], [east, south]];
  const { mapBaselineMeters } = calibrateCadMap({ cadPoints: [[0, 0], [1, 0]], mapPoints });
  const controls = {
    cadPoints: [[0, 0], [mapBaselineMeters, 0]], mapPoints, mode: "locked", metersPerUnit: 1,
  };
  const calibration = calibrateCadMap(controls);
  const paths = sample.streets.map(street => ({
    id: street.id, name: street.name, layer: "街巷中心线",
    points: street.points.map(point => lonLatToCad(point, calibration)), closed: false,
  }));
  const drawing = {
    id: "osm-shichahai-pilot", title: `${sample.title}（OpenStreetMap 示例）`,
    metersPerUnit: 1, revision: 1, paths, skipped: 0,
  };
  const radii = [400, 800], tolerance = 0.2;
  const { analyzeNetwork } = await import("../depthmapx/engine.js");
  const result = {
    ...analyzeNetwork({ paths: paths.map(path => ({ handle: path.id, points: path.points })), radii, tolerance }),
    kind: "segments", metadata: {
      title: drawing.title, mode: "segments", metric: "nain", metersPerUnit: 1, radii, tolerance,
    },
  };
  return { drawing, controls, syntax: { drawingId: drawing.id, revision: drawing.revision, result } };
}

const SAME = (a, b) => a[0] === b[0] && a[1] === b[1];

export function sketchDxf(geoJsonFeatures, toCad, metersPerUnit) {
  const units = Array.from({ length: 24 }, (_, index) => index + 1)
    .find(code => Math.abs(cadUnits(code).metersPerUnit / metersPerUnit - 1) < 1e-9) ?? 0;
  const lines = [
    0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 9, "$INSUNITS", 70, units,
    0, "ENDSEC", 0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LAYER", 5, "1",
    100, "AcDbSymbolTable", 70, 1, 0, "LAYER", 5, "2", 330, "1",
    100, "AcDbSymbolTableRecord", 100, "AcDbLayerTableRecord", 2, "GIS_SKETCH", 70, 0,
    62, 4, 6, "Continuous", 0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
  ];
  let handle = 3;
  let vertices = 0;
  for (const feature of geoJsonFeatures) {
    const { type, coordinates } = feature.geometry;
    const closed = type === "Polygon";
    const paths = closed ? coordinates : type === "LineString" ? [coordinates] : [];
    for (const original of paths) {
      const path = closed && original.length > 1 && SAME(original[0], original.at(-1)) ? original.slice(0, -1) : original;
      if (path.length < (closed ? 3 : 2)) continue;
      vertices += path.length;
      if (vertices > 30_000) throw new Error("绘制图层超过 30,000 个顶点，请分批导出。");
      lines.push(0, "LWPOLYLINE", 5, (handle++).toString(16).toUpperCase(), 100, "AcDbEntity", 8, "GIS_SKETCH",
        100, "AcDbPolyline", 90, path.length, 70, closed ? 1 : 0);
      for (const point of path) {
        const [x, y] = toCad(point);
        lines.push(10, x, 20, y);
      }
    }
  }
  if (handle === 3) throw new Error("请先在地图上绘制线或面。");
  lines.push(0, "ENDSEC", 0, "EOF", "");
  return lines.join("\r\n");
}
