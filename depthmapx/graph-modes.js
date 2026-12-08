const EPSILON = 1e-8;
const MAX_FEATURES = 10_000;
const MAX_VERTICES = 30_000;
const MAX_CONNECTIONS = 250_000;
const MAX_GEOMETRY_CHECKS = 25_000_000;
const MAX_GRAPH_CHECKS = 35_000_000;
const MAX_MARKERS = 500;

const isPoint = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const vector = (a, b) => [b[0] - a[0], b[1] - a[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const distance = (a, b) => Math.hypot(...vector(a, b));
const midpoint = (a, b) => a.map((n, axis) => n + (b[axis] - n) / 2);

function measure(items, tolerance, markers, seed) {
  if (!Array.isArray(items)) throw new Error("缺少可分析的 CAD 图元。");
  if (items.length > MAX_FEATURES) throw new Error("图元超过 10,000 个，请缩小分析范围。");
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error("连接容差须为非负米数。");
  if (!Array.isArray(markers) || markers.length > 1000 || !markers.every(isPoint)) throw new Error("请输入最多 1,000 个有效二维标记。");
  if (seed != null && !isPoint(seed)) throw new Error("分析起点须为有效二维坐标。");
  return Math.max(tolerance, EPSILON);
}

function bounds(points) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

function containsBounds(box, point, margin) {
  return point[0] >= box[0] - margin && point[0] <= box[2] + margin &&
    point[1] >= box[1] - margin && point[1] <= box[3] + margin;
}

function makeMeter() {
  let remaining = MAX_GEOMETRY_CHECKS;
  return (work = 1) => {
    remaining -= work;
    if (remaining < 0) throw new Error("几何检查超过计算上限，请缩小分析范围或简化绘图。");
  };
}

function sweep(features, axis, margin) {
  const order = features.map((_, i) => i).sort((a, b) => features[a].box[axis] - features[b].box[axis]);
  const ends = features.map(feature => feature.box[axis + 2]).sort((a, b) => a - b);
  let estimate = 0;
  let passed = 0;
  for (let i = 0; i < order.length; i++) {
    while (passed < i && ends[passed] + margin < features[order[i]].box[axis]) passed++;
    estimate += i - passed;
  }
  return { order, axis, estimate };
}

function forNearbyPairs(features, margin, meter, connect, progress) {
  const x = sweep(features, 0, margin);
  const y = sweep(features, 1, margin);
  const { order, axis } = x.estimate <= y.estimate ? x : y;
  const other = 1 - axis;
  for (let i = 0; i < order.length; i++) {
    const a = features[order[i]];
    if (i % 100 === 0) progress?.({ phase: "topology", completed: i, total: order.length });
    for (let j = i + 1; j < order.length; j++) {
      const b = features[order[j]];
      if (b.box[axis] > a.box[axis + 2] + margin) break;
      meter();
      if (b.box[other] <= a.box[other + 2] + margin && a.box[other] <= b.box[other + 2] + margin) {
        connect(order[i], order[j]);
      }
    }
  }
  progress?.({ phase: "topology", completed: order.length, total: order.length });
}

function segment(a, b) {
  const delta = vector(a, b);
  const length = Math.hypot(...delta);
  return { a, b, length, direction: delta.map(n => n / length) };
}

function pointAlong(edge, metres) {
  return edge.a.map((coordinate, axis) => coordinate + edge.direction[axis] * metres);
}

function closestPoint(point, edge) {
  return pointAlong(edge, Math.max(0, Math.min(edge.length, dot(vector(edge.a, point), edge.direction))));
}

function nearSegment(point, edge, margin) {
  return distance(point, closestPoint(point, edge)) <= margin;
}

function parallelOverlap(a, b) {
  const first = dot(vector(a.a, b.a), a.direction);
  const last = dot(vector(a.a, b.b), a.direction);
  return [Math.max(0, Math.min(first, last)), Math.min(a.length, Math.max(first, last))];
}

function axisJunction(a, b, margin) {
  const offset = vector(a.a, b.a);
  const determinant = cross(a.direction, b.direction);
  if (Math.abs(determinant) > 1e-12) {
    const alongA = cross(offset, b.direction) / determinant;
    const alongB = cross(offset, a.direction) / determinant;
    if (alongA >= 0 && alongA <= a.length && alongB >= 0 && alongB <= b.length) {
      return { point: pointAlong(a, alongA), overlaps: false };
    }
  } else if (Math.abs(cross(a.direction, offset)) <= EPSILON) {
    const [low, high] = parallelOverlap(a, b);
    if (high >= low) return { point: pointAlong(a, (low + high) / 2), overlaps: high - low > EPSILON };
  }
  let point;
  let gap = margin;
  for (const [end, edge] of [[a.a, b], [a.b, b], [b.a, a], [b.b, a]]) {
    const onEdge = closestPoint(end, edge);
    const candidate = distance(end, onEdge);
    if (candidate <= gap) {
      gap = candidate;
      point = midpoint(end, onEdge);
    }
  }
  return point && { point, overlaps: false };
}

function collectAxes(paths) {
  const segments = [];
  const seen = new Map();
  let skippedPaths = 0, duplicateAxes = 0, vertices = 0;
  for (const [index, path] of paths.entries()) {
    const points = path?.points;
    if (Array.isArray(points)) vertices += points.length;
    if (vertices > MAX_VERTICES) throw new Error("轴线顶点超过 30,000 个，请缩小分析范围。");
    if (path?.closed || !Array.isArray(points) || points.length < 2 || !points.every(isPoint)) {
      skippedPaths++;
      continue;
    }
    const [a, b] = [points[0], points.at(-1)];
    if (distance(a, b) <= EPSILON) {
      skippedPaths++;
      continue;
    }
    const edge = segment(a, b);
    if (!Number.isFinite(edge.length) || !points.every(point => nearSegment(point, edge, EPSILON))) {
      skippedPaths++;
      continue;
    }
    const key = [a.join(","), b.join(",")].sort().join(";");
    const handle = String(path.handle ?? index + 1);
    const existing = seen.get(key);
    if (existing) {
      if (!existing.handles.includes(handle)) existing.handles.push(handle);
      duplicateAxes++;
      continue;
    }
    const feature = { ...edge, id: segments.length + 1, handles: [handle], box: bounds([a, b]) };
    seen.set(key, feature);
    segments.push(feature);
  }
  if (!segments.length) throw new Error("没有可分析的轴线。请预先绘制直线或共线的开放多段线。");
  return { segments, skippedPaths, duplicateAxes };
}

function makeGraph(features) {
  const graph = features.map(() => new Set());
  let connections = 0;
  function link(i, j) {
    if (graph[i].has(j)) return;
    if (++connections > MAX_CONNECTIONS) throw new Error("轴线或空间的连接过密，请清理重叠图元或缩小分析范围。");
    graph[i].add(j);
    graph[j].add(i);
  }
  return { graph, link };
}

function nearestAxis(segs, seed, tolerance) {
  let index = -1, nearest = Infinity, ambiguous = false;
  for (let i = 0; i < segs.length; i++) {
    if (!containsBounds(segs[i].box, seed, tolerance)) continue;
    const gap = distance(seed, closestPoint(seed, segs[i]));
    if (gap > tolerance) continue;
    if (gap < nearest - EPSILON) {
      index = i;
      nearest = gap;
      ambiguous = false;
    } else if (Math.abs(gap - nearest) <= EPSILON) ambiguous = true;
  }
  if (index < 0) throw new Error("起点附近没有轴线。请填写目标轴线上的坐标。");
  if (ambiguous) throw new Error("起点同时位于多条轴线，请沿目标轴线移离交点。");
  return index;
}

function logAdd(a, b) {
  if (a === -Infinity) return b;
  const high = Math.max(a, b);
  return high + Math.log1p(Math.exp(Math.min(a, b) - high));
}

function integration(reachable, meanDepth) {
  if (reachable < 2 || meanDepth <= 1) return null;
  const n = reachable + 1;
  const diamond = 2 * (n * (Math.log2((n + 2) / 3) - 1) + 1) / ((n - 1) * (n - 2));
  return diamond * (n - 2) / (2 * (meanDepth - 1));
}

function evaluateGraph(graph, origin, progress) {
  const n = graph.length;
  const queue = new Int32Array(n);
  const component = new Uint8Array(n);
  const depth = new Int32Array(n).fill(-1);
  const sigma = new Float64Array(n);
  const delta = new Float64Array(n);
  const choice = new Float64Array(n);
  const values = new Array(n);
  let componentCount = 0, workLeft = MAX_GRAPH_CHECKS;
  let stepDepths;
  for (let source = 0; source < n; source++) {
    if (source % 100 === 0) progress?.({ phase: "analysis", completed: source, total: n });
    let totalDepth = 0;
    if (graph[source].size === 0) {
      componentCount++;
      values[source] = { connectivity: 0, integration: null, meanDepth: null, reachable: 0, totalDepth };
      if (source === origin) {
        stepDepths = new Int32Array(n).fill(-1);
        stepDepths[source] = 0;
      }
      continue;
    }
    const firstInComponent = !component[source];
    if (firstInComponent) {
      component[source] = 1;
      componentCount++;
    }
    queue[0] = source;
    depth[source] = 0;
    sigma[source] = 0;
    delta[source] = 0;
    let end = 1;
    for (let i = 0; i < end; i++) {
      const current = queue[i];
      const followingDepth = depth[current] + 1;
      workLeft -= graph[current].size;
      if (workLeft < 0) throw new Error("拓扑路径计算超过上限，请缩小分析范围。");
      for (const next of graph[current]) {
        if (depth[next] === -1) {
          depth[next] = followingDepth;
          sigma[next] = -Infinity;
          delta[next] = 0;
          queue[end++] = next;
          totalDepth += followingDepth;
          if (firstInComponent) component[next] = 1;
        }
        if (depth[next] === followingDepth) sigma[next] = logAdd(sigma[next], sigma[current]);
      }
    }
    const reachable = end - 1;
    const meanDepth = totalDepth / reachable;
    values[source] = {
      connectivity: graph[source].size, integration: integration(reachable, meanDepth), meanDepth, reachable, totalDepth,
    };
    if (source === origin) stepDepths = depth.slice();
    // Brandes accumulation. Log path counts preserve sharing in networks with many tied shortest paths.
    for (let i = end - 1; i > 0; i--) {
      const current = queue[i];
      const precedingDepth = depth[current] - 1;
      for (const previous of graph[current]) {
        if (depth[previous] === precedingDepth) delta[previous] += Math.exp(sigma[previous] - sigma[current]) * (1 + delta[current]);
      }
      choice[current] += delta[current];
    }
    for (let i = 0; i < end; i++) depth[queue[i]] = -1;
  }
  for (let i = 0; i < n; i++) {
    values[i].choice = choice[i] / 2;
    values[i].stepDepth = stepDepths?.[i] >= 0 ? stepDepths[i] : null;
  }
  progress?.({ phase: "analysis", completed: n, total: n });
  return {
    results: [{ radius: null, values }],
    diagnostics: {
      componentCount, connectionCount: graph.reduce((sum, adjacent) => sum + adjacent.size, 0) / 2,
      isolatedCount: graph.filter(adjacent => adjacent.size === 0).length,
    },
  };
}

/** One topological graph node per pre-drawn axis. Coordinates and snap tolerance are in metres. */
export function analyzeAxial({ paths, unlinks = [], tolerance = 0.05, seed }, progress) {
  const margin = measure(paths, tolerance, unlinks, seed);
  const { segments, skippedPaths, duplicateAxes } = collectAxes(paths);
  const { graph, link } = makeGraph(segments);
  const meter = makeMeter();
  const crossings = [];
  const used = new Set();
  let crossingCount = 0;
  forNearbyPairs(segments, margin, meter, (i, j) => {
    const a = segments[i], b = segments[j];
    const junction = axisJunction(a, b, margin);
    if (!junction) return;
    let unlinked = false;
    for (let k = 0; k < unlinks.length; k++) {
      meter();
      if (distance(unlinks[k], junction.point) <= margin
          || (junction.overlaps && nearSegment(unlinks[k], a, margin) && nearSegment(unlinks[k], b, margin))) {
        unlinked = true;
        used.add(k);
      }
    }
    if (unlinked) return;
    link(i, j);
    crossingCount++;
    if (crossings.length < MAX_MARKERS) crossings.push(junction.point);
  }, progress);
  const origin = seed ? nearestAxis(segments, seed, margin) : -1;
  const analysis = evaluateGraph(graph, origin, progress);
  return {
    ...analysis, kind: "axial",
    segments: segments.map(({ id, handles, a, b }) => ({ id, handles, a, b })),
    seedPoint: origin >= 0 ? closestPoint(seed, segments[origin]) : undefined, seedId: segments[origin]?.id,
    diagnostics: {
      ...analysis.diagnostics, skippedPaths, duplicateAxes, crossingCount, crossings,
      appliedUnlinks: unlinks.filter((_, i) => used.has(i)), unmatchedUnlinks: unlinks.filter((_, i) => !used.has(i)),
    },
  };
}

function collectSpace(points, meter) {
  if (!Array.isArray(points) || points.length < 4 || !points.every(isPoint) || distance(points[0], points.at(-1)) > EPSILON) {
    return null;
  }
  const vertices = [];
  for (const point of points.slice(0, -1)) {
    if (!vertices.length || distance(vertices.at(-1), point) > EPSILON) vertices.push(point);
  }
  if (vertices.length > 1 && distance(vertices[0], vertices.at(-1)) <= EPSILON) vertices.pop();
  if (vertices.length < 3 || new Set(vertices.map(point => point.join(","))).size !== vertices.length) return null;
  const start = vertices[0];
  const edges = [];
  let area = 0, momentX = 0, momentY = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i], b = vertices[(i + 1) % vertices.length];
    edges.push(segment(a, b));
    const u = vector(start, a), v = vector(start, b);
    const weight = cross(u, v);
    area += weight;
    momentX += (u[0] + v[0]) * weight;
    momentY += (u[1] + v[1]) * weight;
  }
  if (Math.abs(area) <= EPSILON * EPSILON || !Number.isFinite(area)) return null;
  const sign = Math.sign(area);
  for (const edge of edges) {
    // A convex ring keeps every vertex in the same half-plane of each directed edge.
    meter(vertices.length);
    if (vertices.some(point => sign * cross(edge.direction, vector(edge.a, point)) < -EPSILON)) return null;
  }
  return {
    point: [start[0] + momentX / (3 * area), start[1] + momentY / (3 * area)],
    points: [...vertices, start], vertices, edges, sign, box: bounds(vertices),
  };
}

function interiorsOverlap(a, b, meter) {
  for (const [space, other] of [[a, b], [b, a]]) {
    for (const edge of space.edges) {
      meter(other.vertices.length);
      // Distances into this convex polygon. A supporting edge separates interiors
      // if the other polygon never extends to its inside.
      if (other.vertices.every(point => space.sign * cross(edge.direction, vector(edge.a, point)) <= EPSILON)) return false;
    }
  }
  return true;
}

function shareBoundary(a, b, margin, meter) {
  for (const first of a.edges) {
    for (const second of b.edges) {
      meter();
      if (a.sign * b.sign * dot(first.direction, second.direction) > -1 + 1e-10) continue;
      if (Math.abs(cross(first.direction, vector(first.a, second.a))) > margin
          || Math.abs(cross(first.direction, vector(first.a, second.b))) > margin) continue;
      const [low, high] = parallelOverlap(first, second);
      if (high - low > EPSILON) return true;
    }
  }
  return false;
}

function isInside(space, point) {
  return containsBounds(space.box, point, EPSILON)
    && space.edges.every(edge => space.sign * cross(edge.direction, vector(edge.a, point)) > EPSILON);
}

/** One topological node per pre-drawn convex polygon. Explicit portals use matching boundary points. */
export function analyzeConvex({ polygons, portals = [], connectionMode = "shared", tolerance = 0.05, seed }, progress) {
  const margin = measure(polygons, tolerance, portals, seed);
  if (!["shared", "portals"].includes(connectionMode)) throw new Error("请选择共享边或通行口连接方式。");
  const meter = makeMeter();
  const spaces = [];
  let rejectedPolygons = 0, vertices = 0;
  for (const [index, polygon] of polygons.entries()) {
    if (Array.isArray(polygon?.points)) vertices += polygon.points.length;
    if (vertices > MAX_VERTICES) throw new Error("凸空间轮廓超过 30,000 个顶点，请缩小分析范围。");
    const space = collectSpace(polygon?.points, meter);
    if (!space) { rejectedPolygons++; continue; }
    spaces.push({ ...space, id: spaces.length + 1, handles: [String(polygon.handle ?? index + 1)] });
  }
  if (!spaces.length) throw new Error("没有可分析的闭合凸多边形。请先将凹形空间划分为凸空间。");
  const { graph, link } = makeGraph(spaces);
  let overlapCount = 0;
  forNearbyPairs(spaces, margin, meter, (i, j) => {
    if (interiorsOverlap(spaces[i], spaces[j], meter)) {
      overlapCount++;
    } else if (connectionMode === "shared" && shareBoundary(spaces[i], spaces[j], margin, meter)) {
      link(i, j);
    }
  }, progress);
  const appliedPortals = [], unmatchedPortals = [], ambiguousPortals = [];
  for (const point of portals) {
    const candidates = [];
    for (let i = 0; i < spaces.length; i++) {
      const space = spaces[i];
      meter();
      if (!containsBounds(space.box, point, margin)) continue;
      meter(space.edges.length);
      if (space.edges.some(edge => nearSegment(point, edge, margin))) candidates.push(i);
    }
    if (candidates.length > 2) ambiguousPortals.push(point);
    else if (candidates.length < 2 || interiorsOverlap(spaces[candidates[0]], spaces[candidates[1]], meter)) unmatchedPortals.push(point);
    else {
      link(...candidates);
      appliedPortals.push(point);
    }
  }
  let origin = -1;
  if (seed) {
    const candidates = spaces.filter(space => isInside(space, seed));
    if (candidates.length !== 1) throw new Error("请把起点放在一个明确的凸空间内部，避开共享边或重叠区。");
    origin = candidates[0].id - 1;
  }
  const analysis = evaluateGraph(graph, origin, progress);
  return {
    ...analysis, kind: "convex",
    spaces: spaces.map(({ id, handles, points, point }) => ({ id, handles, points, point })),
    seedPoint: origin >= 0 ? seed : undefined, seedId: spaces[origin]?.id,
    diagnostics: { ...analysis.diagnostics, connectionMode, rejectedPolygons, overlapCount, appliedPortals, unmatchedPortals, ambiguousPortals },
  };
}
