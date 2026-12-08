function valueRange(values) {
  let low = Infinity, high = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return [low, high];
}

const colors = [[35, 134, 221], [28, 205, 196], [230, 227, 90], [252, 142, 62], [244, 60, 90]];

export function metricRgb(t) {
  const value = Math.max(0, Math.min(1, t)) * (colors.length - 1);
  const lower = Math.min(Math.floor(value), colors.length - 2);
  return colors[lower].map((channel, i) => Math.round(channel + (colors[lower + 1][i] - channel) * (value - lower)));
}

export { valueRange };

// Extend the ASCII DXF serialized by CADCraft, keeping all original bytes outside the inserted records.
export function analysisDxf(data, result, radius, metric) {
  const isovist = result.kind === "isovist";
  const values = isovist ? [1] : result.results.find(entry => entry.radius === radius)?.values.map(row => row[metric]);
  if (!values) throw new Error("请先计算要导出的指标。");
  const [low, high] = valueRange(values);
  if (!Number.isFinite(low)) throw new Error("这个指标没有可导出的有效值。");
  const raw = atob(data);
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const groups = raw.split(/\r?\n/);
  if (groups.length % 2 === 1 && !groups.at(-1)) groups.pop();
  if (groups.length % 2 !== 0 || raw.includes("\0")) throw new Error("CADCraft 未返回可处理的文本 DXF。");
  let seed = -1, layerStart = -1, layerEnd = -1, layerCount = -1, layers = 0, layerOwner;
  let entityEnd = -1, modelOwner, maxHandle = 0n, section = "", inLayerTable = false;
  const existingLayers = new Set();
  const record = index => groups[index + 1]?.trim();
  for (let i = 0; i < groups.length; i += 2) {
    const code = Number(groups[i]);
    const value = record(i);
    if ((code === 5 || code === 105) && /^[\da-f]+$/i.test(value)) {
      const handle = BigInt(`0x${value}`);
      if (handle > maxHandle) maxHandle = handle;
    }
    if (code === 9 && value === "$HANDSEED" && Number(groups[i + 2]) === 5) seed = i + 3;
    if (code !== 0) continue;
    if (value === "SECTION") section = record(i + 2);
    if (value === "ENDSEC" && section === "ENTITIES") entityEnd = i;
    if (section !== "TABLES") continue;
    if (value === "TABLE" && record(i + 2) === "LAYER") {
      inLayerTable = true;
      layerStart = i;
      for (let j = i + 2; j < groups.length && Number(groups[j]) !== 0; j += 2) {
        if (Number(groups[j]) === 70) layerCount = j + 1;
        if (Number(groups[j]) === 5) layerOwner = record(j);
      }
    }
    if (inLayerTable && value === "LAYER") {
      layers++;
      for (let j = i + 2; j < groups.length && Number(groups[j]) !== 0; j += 2) {
        if (Number(groups[j]) === 2) existingLayers.add(record(j).toUpperCase());
      }
    }
    if (inLayerTable && value === "ENDTAB") { layerEnd = i; inLayerTable = false; }
    if (value === "BLOCK_RECORD") {
      let name, handle;
      for (let j = i + 2; j < groups.length && Number(groups[j]) !== 0; j += 2) {
        if (Number(groups[j]) === 2) name = record(j);
        if (Number(groups[j]) === 5) handle = record(j);
      }
      if (name?.toUpperCase() === "*MODEL_SPACE") modelOwner = handle;
    }
  }
  if (layerStart < 0 || layerEnd < 0 || entityEnd < 0 || !layerOwner || !modelOwner) {
    throw new Error("当前 DXF 结构缺少图层表或模型空间，无法嵌入分析图层。");
  }
  const radiusText = radius === null ? "" : `_R${String(radius).replace(/[^\d]/g, "_")}`;
  const prefix = { visibility: "VGA_", axial: "AXIAL_", convex: "CONVEX_", isovist: "ISOVIST" }[result.kind] ?? "";
  const base = `SPACE_SYNTAX_${prefix}${isovist ? "" : metric.toUpperCase()}${radiusText}`;
  let name = base;
  for (let n = 2; existingLayers.has(name); n++) name = `${base}_${n}`;
  const nextHandle = () => (++maxHandle).toString(16).toUpperCase();
  const layer = [0, "LAYER", 5, nextHandle(), 330, layerOwner, 100, "AcDbSymbolTableRecord",
    100, "AcDbLayerTableRecord", 2, name, 70, 0, 62, 7, 6, "Continuous"];
  const entities = [];
  const features = isovist ? [result] : result.cells ?? result.spaces ?? result.segments;
  const common = color => [5, nextHandle(), 330, modelOwner, 100, "AcDbEntity", 8, name, 420, color];
  const solid = (a, b, c, d, color) => entities.push(0, "SOLID", ...common(color), 100, "AcDbTrace",
    10, a[0], 20, a[1], 30, 0, 11, b[0], 21, b[1], 31, 0,
    12, c[0], 22, c[1], 32, 0, 13, d[0], 23, d[1], 33, 0);
  const fill = (polygon, center, color) => {
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      if ((a[0] - center[0]) * (b[1] - center[1]) === (a[1] - center[1]) * (b[0] - center[0])) continue;
      solid(center, a, b, b, color);
    }
  };
  for (let i = 0; i < features.length; i++) {
    if (!Number.isFinite(values[i])) continue;
    const [r, g, b] = metricRgb(high === low ? 0.5 : (values[i] - low) / (high - low));
    const color = (r << 16) | (g << 8) | b;
    if (result.kind === "visibility") {
      const half = result.cellSize / 2;
      const [x, y] = features[i].point;
      solid([x - half, y - half], [x + half, y - half], [x - half, y + half], [x + half, y + half], color);
    } else if (result.kind === "convex") {
      const { points, point } = features[i];
      fill(points, point, color);
    } else if (isovist) {
      fill(result.polygon, result.origin, color);
      entities.push(0, "LWPOLYLINE", ...common(color), 100, "AcDbPolyline", 90, result.polygon.length, 70, 1);
      for (const [x, y] of result.polygon) entities.push(10, x, 20, y);
    } else {
      const { a, b } = features[i];
      entities.push(0, "LINE", ...common(color), 100, "AcDbLine",
        10, a[0], 20, a[1], 30, 0, 11, b[0], 21, b[1], 31, 0);
    }
  }
  if (seed >= 0) groups[seed] = nextHandle();
  if (layerCount >= 0) groups[layerCount] = String(layers + 1);
  return btoa([
    groups.slice(0, layerEnd).join(eol), layer.join(eol),
    groups.slice(layerEnd, entityEnd).join(eol), entities.join(eol),
    groups.slice(entityEnd).join(eol), "",
  ].join(eol));
}
