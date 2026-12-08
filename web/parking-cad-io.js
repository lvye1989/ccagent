import { cadPath } from "../depthmapx/cad-geometry.js";

const layerPatterns = {
  boundaryLayer: /(?:^p-edge$|boundary|site[_ -]?limit|地块边界|停车范围|用地红线|^边界$)/i,
  entranceLayer: /(?:^p-(?:access|gate)s?$|entrance|车行出入口|^出入口$)/i,
  columnLayer: /(?:column|^a[-_]cols?$|^柱$|结构柱|^柱子$)/i,
  gridLayer: /(?:^grid$|column.grid|^轴网$|^柱网$)/i,
  obstacleLayer: /(?:no[-_ ]?park|exclusion|禁布|禁停|^挡墙$)/i,
  fixedLayer: /(?:fixed[-_ ]?stall|retained[-_ ]?stall|保留车位|锁定车位)/i,
  greenLayer: /(?:preserve[-_ ]?green|^p-green$|保留绿地|保留绿化)/i,
  treeCanopyLayer: /(?:tree[-_ ]?canopy|树冠投影)/i,
  rampLayer: /(?:ramp[-_ ]?center|坡道中心)/i,
  protectedCirculationLayer: /(?:swept[-_ ]?path|车辆扫掠|消防回车)/i,
  specialStallLayer: /(?:special[-_ ]?stall|专用车辆泊位)/i,
};

export function parkingLayerSuggestions(layers) {
  return Object.fromEntries(Object.entries(layerPatterns).flatMap(([role, pattern]) => {
    const matches = layers.filter(name => pattern.test(name));
    return matches.length === 1 ? [[role, matches[0]]] : [];
  }));
}

const xy = point => Array.isArray(point) ? point.slice(0, 2) : [point?.x, point?.y];
const z = point => (Array.isArray(point) ? point[2] : point?.z) ?? 0;
const separation = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const box = ([a, b]) => [a, [b[0], a[1]], b, [a[0], b[1]]];

export function parkingCadPath(entity, tolerance, allowBounds = false) {
  const geometry = entity?.geometry;
  if (!geometry) return null;
  const type = String(geometry.type ?? entity.type).toLowerCase();
  if (type === "line" && Math.abs(z(geometry.a) - z(geometry.b)) > tolerance) return null;
  if (type === "polyline3d" || geometry.normal &&
      (Math.abs(xy(geometry.normal)[0]) > 1e-8 || Math.abs(xy(geometry.normal)[1]) > 1e-8)) return null;
  if (type === "circle" && allowBounds && geometry.radius > 0) {
    const center = xy(geometry.center);
    if (!center.every(Number.isFinite)) return null;
    const sides = 24, radius = geometry.radius / Math.cos(Math.PI / sides);
    const points = Array.from({ length: sides }, (_, i) => {
      const angle = 2 * Math.PI * i / sides;
      return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
    });
    return { handle: entity.handle, points, closed: true };
  }
  const path = cadPath(entity, tolerance);
  if (path) return path;
  if (allowBounds && /insert|mtext|text/.test(type) && entity.bounds?.length === 2) {
    const [a, b] = entity.bounds.map(xy);
    if ([...a, ...b].every(Number.isFinite) && b[0] > a[0] && b[1] > a[1]) {
      return { handle: entity.handle, points: box([a, b]), closed: true, approximate: true };
    }
  }
  return null;
}

// CAD boundaries can be individual closed polylines or separate line chains.
export function joinParkingPaths(paths, tolerance, { open = false } = {}) {
  if (!paths.length) return [];
  const complete = [], edges = [], bins = new Map();
  function junction(point) {
    const x = Math.floor(point[0] / tolerance), y = Math.floor(point[1] / tolerance);
    const matches = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const candidate of bins.get(`${x + dx},${y + dy}`) ?? []) {
        if (separation(candidate.point, point) <= tolerance) matches.push(candidate);
      }
    }
    if (matches.length > 1) throw new Error("图层存在重叠端点，请清理边界后重试。");
    if (matches.length) return matches[0];
    const key = `${x},${y}`, value = { point, edges: [] };
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(value);
    return value;
  }
  for (const path of paths) {
    const points = path.points.filter((point, index, all) => !index || separation(point, all[index - 1]) > tolerance);
    if (points.length < 2) throw new Error("存在短于图纸容差的轮廓线段。");
    if (path.closed || separation(points[0], points.at(-1)) <= tolerance) {
      if (separation(points[0], points.at(-1)) <= tolerance) points.pop();
      if (points.length < 3) throw new Error("闭合轮廓至少需要三个不同的点。");
      complete.push({ points, handles: [path.handle], closed: true });
      continue;
    }
    const start = junction(points[0]), end = junction(points.at(-1));
    const edge = { start, end, points, handle: path.handle, used: false };
    start.edges.push(edge);
    end.edges.push(edge);
    edges.push(edge);
  }
  const junctions = [...bins.values()].flat();
  if (junctions.some(node => node.edges.length > 2 || !open && node.edges.length < 2)) {
    throw new Error(open ? "中心线存在分叉。" : "轮廓有断口或分叉，请补齐后重试。");
  }
  function trace(node) {
    const first = node, points = [first.point], handles = [];
    let edge;
    while ((edge = node.edges.find(candidate => !candidate.used))) {
      edge.used = true;
      const forward = edge.start === node;
      const intermediate = edge.points.slice(1, -1);
      node = forward ? edge.end : edge.start;
      points.push(...(forward ? intermediate : intermediate.reverse()), node.point);
      handles.push(edge.handle);
    }
    const closed = node === first;
    if (closed) points.pop();
    if (points.length < (closed ? 3 : 2)) throw new Error("轮廓退化或包含重复线段。");
    complete.push({ points, handles, closed });
  }
  for (const node of junctions) if (node.edges.length === 1 && !node.edges[0].used) trace(node);
  for (const edge of edges) if (!edge.used) trace(edge.start);
  return complete;
}

const layerCodes = {
  stall: ["STALL", 7], accessible: ["ACCESS", 5], ev: ["EV", 6], evFast: ["EV_FAST", 6],
  evReady: ["EV_READY", 140], evDirect: ["EV_DIRECT", 150], road: ["ROAD", 4], turn: ["TURN", 30], green: ["GREEN", 3],
  perimeter: ["GREEN_BELT", 3],
  charger: ["CHARGER", 6], ramp: ["RAMP", 4],
  curb: ["CURB", 30], internalCurb: ["INT_CURB", 30], marking: ["MARK", 2], label: ["LABEL", 7],
};

const chargingLabels = { installed: "EV", ready: "EV-READY", fast: "EV-FAST", direct: "EV-DIRECT" };
const displayCharging = { ev: "installed", evReady: "ready", evFast: "fast", evDirect: "direct" };

function parkingBayLabel(feature, number) {
  // The accessible transfer strip has its own polygon and must not receive a bay number.
  const charging = feature.charging ?? displayCharging[feature.kind];
  if (!(feature.kind === "stall" || Object.hasOwn(displayCharging, feature.kind) || feature.kind === "accessible" && feature.accessible)
    || !(feature.vehicle || charging || feature.accessible) || feature.polygon?.length !== 4) return;
  const polygon = feature.polygon;
  const edges = polygon.map(([x, y], i) => [polygon[(i + 1) % 4][0] - x, polygon[(i + 1) % 4][1] - y]);
  const [dx, dy] = edges.reduce((a, b) => Math.hypot(...a) >= Math.hypot(...b) ? a : b);
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return;
  const offsets = polygon.map(([x, y]) => ((y - polygon[0][1]) * dx - (x - polygon[0][0]) * dy) / length);
  const width = Math.max(...offsets) - Math.min(...offsets);
  const flags = [chargingLabels[charging], feature.accessible ? "A" : undefined].filter(Boolean);
  const text = [`P${String(number).padStart(3, "0")}`, flags.join(" / ")].filter(Boolean).join(" ");
  const height = Math.min(width * .22, length * .77 / (text.length * .8));
  if (!(height > 0)) return;
  const center = polygon.reduce(([x, y], p) => [x + p[0] / 4, y + p[1] / 4], [0, 0]);
  let angle = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 180;
  if (angle > 90) angle += 180;
  return { text, center, height, angle };
}

function parkingLayerPrefix(planId) {
  if (!/^[a-f0-9-]{36}$/i.test(planId)) throw new Error("停车方案编号无效。");
  return planId.replaceAll("-", "").toUpperCase();
}

function parkingDxf(items, layerFor) {
  const layers = new Map(), lines = [], seen = new Set();
  const format = number => {
    if (!Number.isFinite(number)) throw new Error("方案中包含无效 CAD 坐标。");
    return String(Number(number.toFixed(8)));
  };
  const counts = items.map((item, index) => {
    const before = lines.length;
    let bayNumber = 0;
    for (const feature of item.features) {
      let definition = layerCodes[feature.kind];
      if (feature.kind === "curb" && feature.curbRole) definition = layerCodes.internalCurb;
      if (feature.kind === "green" && feature.plantingForm === "perimeter") definition = layerCodes.perimeter;
      if (!definition || feature.retained) continue;
      const { layer, color, entityColor } = layerFor(definition, index);
      const entityColorGroup = entityColor === undefined ? "" : `62\n${entityColor}\n`;
      const bay = parkingBayLabel(feature, bayNumber + 1);
      if (bay) {
        bayNumber++;
        const label = layerFor(layerCodes.label, index), [x, y] = bay.center.map(format);
        const ink = label.entityColor === undefined ? "" : `62\n${label.entityColor}\n`;
        layers.set(label.layer, label.color);
        lines.push(`0\nTEXT\n8\n${label.layer}\n${ink}10\n${x}\n20\n${y}\n30\n0\n40\n${format(bay.height)}\n1\n${bay.text}\n50\n${format(bay.angle)}\n72\n1\n73\n2\n11\n${x}\n21\n${y}\n31\n0\n`);
      }
      // Each planted component has a closed outer polyline and a reverse-wound
      // closed polyline for each hole. Both keep the original drawing units.
      if (feature.kind === "green" && feature.polygon.length >= 3) {
        layers.set(layer, color);
        for (const ring of [feature.polygon, ...(feature.holes ?? [])]) {
          const vertices = ring.map(([x, y]) => `0\nVERTEX\n8\n${layer}\n10\n${format(x)}\n20\n${format(y)}\n30\n0\n`).join("");
          lines.push(`0\nPOLYLINE\n8\n${layer}\n${entityColorGroup}66\n1\n10\n0\n20\n0\n30\n0\n70\n1\n${vertices}0\nSEQEND\n8\n${layer}\n`);
        }
        continue;
      }
      const drawLine = (from, to) => {
        const [ax, ay] = from.map(format), [bx, by] = to.map(format);
        const a = `${ax},${ay}`, b = `${bx},${by}`;
        if (a === b) return;
        const edge = a < b ? `${layer}:${a}:${b}` : `${layer}:${b}:${a}`;
        if (seen.has(edge)) return;
        seen.add(edge);
        layers.set(layer, color);
        lines.push(`0\nLINE\n8\n${layer}\n${entityColorGroup}10\n${ax}\n20\n${ay}\n30\n0\n11\n${bx}\n21\n${by}\n31\n0\n`);
      };
      if (feature.strokes) {
        for (const stroke of feature.strokes) {
          if (!stroke.center) { drawLine(stroke.from, stroke.to); continue; }
          const [x, y] = stroke.center.map(format);
          const radius = format(stroke.radius), start = format(stroke.startAngle), end = format(stroke.endAngle);
          if (stroke.radius <= 0 || start === end) throw new Error("方案包含无效的路缘圆弧。");
          layers.set(layer, color);
          lines.push(`0\nARC\n8\n${layer}\n${entityColorGroup}10\n${x}\n20\n${y}\n30\n0\n40\n${radius}\n50\n${start}\n51\n${end}\n`);
        }
      } else for (const points of [feature.polygon, ...(feature.holes ?? [])]) {
        for (let i = 0; i < points.length; i++) drawLine(points[i], points[(i + 1) % points.length]);
      }
    }
    return lines.length - before;
  });
  if (!lines.length) throw new Error("此方案没有可新增的图元。");
  const table = [...layers].map(([name, color]) => `0\nLAYER\n2\n${name}\n70\n0\n62\n${color}\n6\nCONTINUOUS\n`).join("");
  const dxf = `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n${layers.size}\n${table}0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${lines.join("")}0\nENDSEC\n0\nEOF\n`;
  if (dxf.length > 32 * 1024 * 1024) throw new Error("方案图元超过 CAD 单次导入大小，请分区运行。");
  return { data: btoa(dxf), count: lines.length, layers: [...layers.keys()], counts };
}

export function parkingPlanDxf(planId, features) {
  const prefix = `PK_${parkingLayerPrefix(planId).slice(0, 12)}_`;
  const { data, count, layers } = parkingDxf([{ features }], ([suffix, color]) => ({ layer: prefix + suffix, color }));
  return { data, count, layers };
}

export function parkingCandidateDxf(planId, candidates) {
  if (!candidates.length || candidates.length > 3 || new Set(candidates.map(candidate => candidate.id)).size !== candidates.length) {
    throw new Error("停车预览需要一至三个可区分的候选方案。");
  }
  const prefix = `PP_${parkingLayerPrefix(planId)}`;
  const names = candidates.map((_, index) => `${prefix}_${index + 1}`);
  const { data, count, layers, counts } = parkingDxf(candidates, ([, color], index) => ({ layer: names[index], color: 7, entityColor: color }));
  return { data, count, layers, owner: prefix, candidates: candidates.map(({ id }, index) => ({ id, layer: names[index], count: counts[index] })) };
}

export function runParkingWorker(kind, payload, signal, onProgress) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker("/parking-worker.js", { type: "module", name: "CAD parking" });
    function finish(error, result) {
      signal.removeEventListener("abort", abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(result);
    }
    const abort = () => finish(signal.reason ?? new Error("停车排布已取消。"));
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = () => finish(new Error("停车排布模块加载失败。"));
    worker.onmessageerror = () => finish(new Error("停车排布结果读取失败。"));
    worker.onmessage = ({ data }) => {
      if (data.progress) onProgress?.(data.progress);
      else if (data.error) finish(new Error(data.error));
      else finish(null, data.result);
    };
    try { worker.postMessage({ kind, ...payload }); }
    catch (error) { finish(error); }
  });
}
