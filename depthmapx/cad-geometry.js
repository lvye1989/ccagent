const units = {
  1: [0.0254, "英寸"], 2: [0.3048, "英尺"], 3: [1609.344, "英里"],
  4: [0.001, "毫米"], 5: [0.01, "厘米"], 6: [1, "米"], 7: [1000, "千米"],
  8: [2.54e-8, "微英寸"], 9: [2.54e-5, "密耳"], 10: [0.9144, "码"],
  11: [1e-10, "埃"], 12: [1e-9, "纳米"], 13: [1e-6, "微米"],
  14: [0.1, "分米"], 15: [10, "十米"], 16: [100, "百米"], 17: [1e9, "吉米"],
  21: [1200 / 3937, "美国测量英尺"], 22: [100 / 3937, "美国测量英寸"],
  23: [3600 / 3937, "美国测量码"], 24: [6336000 / 3937, "美国测量英里"],
};

export function cadUnits(code) {
  const [metersPerUnit, unitsLabel] = units[code] ?? [null, "未指定"];
  return { metersPerUnit, unitsLabel };
}

function point(value) {
  const xy = Array.isArray(value) ? value.slice(0, 2) : [value?.x, value?.y];
  return xy.length === 2 && xy.every(Number.isFinite) ? xy : null;
}

function same(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}

// DXF bulge is tan(one quarter of the signed arc angle).
function addBulge(points, a, b, bulge, chordError) {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-10 || same(a, b)) return;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const offset = (1 / bulge - bulge) / 4;
  const center = [(a[0] + b[0]) / 2 - dy * offset, (a[1] + b[1]) / 2 + dx * offset];
  const radius = Math.hypot(a[0] - center[0], a[1] - center[1]);
  if (!Number.isFinite(radius)) return;
  const angle = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const sweep = 4 * Math.atan(bulge);
  const step = chordError < radius ? 2 * Math.acos(1 - chordError / radius) : Math.PI;
  const n = Math.min(180, Math.ceil(Math.abs(sweep) / Math.min(step, Math.PI / 18)));
  for (let i = 1; i < n; i++) {
    const theta = angle + sweep * i / n;
    points.push([center[0] + radius * Math.cos(theta), center[1] + radius * Math.sin(theta)]);
  }
}

export function cadPath(entity, chordError) {
  const geometry = entity?.geometry;
  if (!geometry) return null;
  const type = String(geometry.type || entity.type).toLowerCase();
  if (type === "line") {
    const a = point(geometry.a), b = point(geometry.b);
    return a && b && !same(a, b) ? { handle: entity.handle, points: [a, b], closed: false } : null;
  }
  if (!["lwpolyline", "polyline", "polyline2d", "polyline3d"].includes(type) || !Array.isArray(geometry.vertices)) return null;
  const vertices = geometry.vertices.map(vertex => point(vertex?.p ?? vertex?.point ?? vertex));
  if (vertices.length < 2 || vertices.some(vertex => !vertex)) return null;
  const closed = Boolean(geometry.closed || same(vertices[0], vertices.at(-1)));
  const points = [vertices[0]];
  const edgeCount = geometry.closed ? vertices.length : vertices.length - 1;
  for (let index = 0; index < edgeCount; index++) {
    const next = (index + 1) % vertices.length;
    addBulge(points, vertices[index], vertices[next], geometry.vertices[index].bulge, chordError);
    points.push(vertices[next]);
  }
  return { handle: entity.handle, points, closed };
}

export function scalePoint(point, factor) {
  return [point[0] * factor, point[1] * factor];
}

// Clip the road geometry, including lines with both endpoints outside the rectangle.
export function clipPaths(paths, bounds) {
  if (!bounds) return paths;
  const [first, second] = bounds;
  const lo = [Math.min(first[0], second[0]), Math.min(first[1], second[1])];
  const hi = [Math.max(first[0], second[0]), Math.max(first[1], second[1])];
  if (lo[0] === hi[0] || lo[1] === hi[1]) throw new Error("分析范围需要两个不同的角点。");
  const clipped = [];
  for (const { handle, points } of paths) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      let start = 0, end = 1;
      for (let axis = 0; axis < 2; axis++) {
        const delta = b[axis] - a[axis];
        if (delta === 0) {
          if (a[axis] < lo[axis] || a[axis] > hi[axis]) end = -1;
          continue;
        }
        const near = (lo[axis] - a[axis]) / delta;
        const far = (hi[axis] - a[axis]) / delta;
        start = Math.max(start, Math.min(near, far));
        end = Math.min(end, Math.max(near, far));
      }
      if (start < end) {
        clipped.push({ handle, points: [
          [a[0] + (b[0] - a[0]) * start, a[1] + (b[1] - a[1]) * start],
          [a[0] + (b[0] - a[0]) * end, a[1] + (b[1] - a[1]) * end],
        ] });
      }
    }
  }
  return clipped;
}
