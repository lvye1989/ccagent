const EPSILON = 1e-8;
const ANGLE_SCALE = 1e9;
const MAX_SEGMENTS = 30_000;
const MAX_PAIR_CHECKS = 12_000_000;
const MAX_ROUTE_STEPS = 35_000_000;
const MAX_ORIGIN_LABELS = 180_000;
const MAX_DIAGNOSTIC_POINTS = 500;

const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const interpolate = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const isPoint = point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);

function makePointIndex(radius) {
  const buckets = new Map();
  const size = Math.max(radius, EPSILON);
  const cell = point => [Math.floor(point[0] / size), Math.floor(point[1] / size)];
  return {
    add(item) {
      const key = cell(item.point).join(',');
      const entries = buckets.get(key);
      if (entries) entries.push(item);
      else buckets.set(key, [item]);
    },
    find(point) {
      const [x, y] = cell(point);
      let best;
      let nearest = size;
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const candidate of buckets.get(`${x + i},${y + j}`) ?? []) {
            const gap = distance(point, candidate.point);
            if (gap <= nearest) {
              best = candidate;
              nearest = gap;
            }
          }
        }
      }
      return best;
    },
  };
}

function makeEdges(paths) {
  const edges = [];
  let zeroLengthEdges = 0;
  for (const [pathIndex, path] of paths.entries()) {
    if (!Array.isArray(path?.points) || !path.points.every(isPoint)) {
      throw new Error('道路中心线包含无效的二维坐标。');
    }
    for (let i = 1; i < path.points.length; i++) {
      const a = path.points[i - 1];
      const b = path.points[i];
      const length = distance(a, b);
      if (length <= EPSILON) {
        zeroLengthEdges++;
        continue;
      }
      if (edges.length >= MAX_SEGMENTS) throw new Error('道路中心线超过 30,000 条边。请缩小分析范围。');
      edges.push({
        a, b, length, handle: String(path.handle ?? pathIndex + 1),
        vector: subtract(b, a),
        minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]),
        minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]),
        cuts: [{ t: 0, point: a }, { t: 1, point: b }],
      });
    }
  }
  return { edges, zeroLengthEdges };
}

// Splitting an edge at a near endpoint makes the representative coordinate
// identical on both branches of a T. Gap tolerance belongs to the input model.
function placeEndpoint(point, edge, tolerance, recordGap) {
  const t = dot(subtract(point, edge.a), edge.vector) / (edge.length * edge.length);
  const projected = interpolate(edge.a, edge.b, Math.max(0, Math.min(1, t)));
  const gap = distance(point, projected);
  if (gap > tolerance) {
    recordGap(point, projected, gap);
    return;
  }
  if (t > 0 && t < 1) edge.cuts.push({ t, point });
}

function sweepAxis(edges, lower, upper, otherLower, otherUpper, margin) {
  const ordered = [...edges].sort((a, b) => a[lower] - b[lower] || a[otherLower] - b[otherLower]);
  const ends = edges.map(edge => edge[upper]).sort((a, b) => a - b);
  let passed = 0;
  let estimate = 0;
  for (let i = 0; i < ordered.length; i++) {
    while (passed < i && ends[passed] + margin < ordered[i][lower]) passed++;
    estimate += i - passed;
  }
  return { ordered, lower, upper, otherLower, otherUpper, estimate };
}

function nodeIntersections(edges, tolerance, rememberCrossing, gaps, onProgress) {
  const checkDistance = Math.max(EPSILON, tolerance);
  const reviewDistance = Math.max(checkDistance * 4, Math.min(1, checkDistance + 0.25));
  const sweepX = sweepAxis(edges, 'minX', 'maxX', 'minY', 'maxY', reviewDistance);
  const sweepY = sweepAxis(edges, 'minY', 'maxY', 'minX', 'maxX', reviewDistance);
  const { ordered, lower, upper, otherLower, otherUpper } = sweepX.estimate <= sweepY.estimate ? sweepX : sweepY;
  let comparisons = 0;
  let cutCount = edges.length * 2;
  const gapKeys = new Set();
  function recordGap(a, b, gap) {
    if (gap > reviewDistance || gaps.length >= MAX_DIAGNOSTIC_POINTS) return;
    const key = [a.join(','), b.join(',')].sort().join('|');
    if (gapKeys.has(key)) return;
    gapKeys.add(key);
    gaps.push({ a, b, distance: gap });
  }
  for (let i = 0; i < ordered.length; i++) {
    const a = ordered[i];
    if (i % 512 === 0) onProgress?.({ phase: 'topology', completed: i, total: ordered.length });
    for (let j = i + 1; j < ordered.length; j++) {
      const b = ordered[j];
      if (b[lower] > a[upper] + reviewDistance) break;
      if (++comparisons > MAX_PAIR_CHECKS) throw new Error('交叉检查超过本次计算上限。请缩小分析范围或拆分道路中心线图层。');
      if (b[otherLower] > a[otherUpper] + reviewDistance || a[otherLower] > b[otherUpper] + reviewDistance) continue;
      const denominator = cross(a.vector, b.vector);
      const previousCutCount = a.cuts.length + b.cuts.length;
      if (Math.abs(denominator) > a.length * b.length * 1e-12) {
        const between = subtract(b.a, a.a);
        const t = cross(between, b.vector) / denominator;
        const u = cross(between, a.vector) / denominator;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
          const point = interpolate(a.a, a.b, t);
          a.cuts.push({ t, point });
          b.cuts.push({ t: u, point });
          if (a.handle !== b.handle) rememberCrossing(point);
        }
      }
      if (a.handle !== b.handle) {
        placeEndpoint(a.a, b, checkDistance, recordGap);
        placeEndpoint(a.b, b, checkDistance, recordGap);
        placeEndpoint(b.a, a, checkDistance, recordGap);
        placeEndpoint(b.b, a, checkDistance, recordGap);
      }
      cutCount += a.cuts.length + b.cuts.length - previousCutCount;
      if (cutCount > MAX_SEGMENTS * 30) {
        throw new Error('检测到过多交叉或重叠线。请清理重复中心线或缩小分析范围。');
      }
    }
  }
  onProgress?.({ phase: 'topology', completed: ordered.length, total: ordered.length });
}

function buildTopology(paths, unlinks, tolerance, onProgress) {
  const { edges, zeroLengthEdges } = makeEdges(paths);
  if (!edges.length) throw new Error('没有可分析的道路中心线。');
  const snap = makePointIndex(tolerance);
  const crossingIndex = makePointIndex(tolerance);
  const unlinkIndex = makePointIndex(tolerance);
  const unlinkMarkers = unlinks.map(point => ({ point, used: false }));
  for (const marker of unlinkMarkers) unlinkIndex.add(marker);
  function rememberCrossing(point) {
    if (crossingIndex.find(point) || unlinkIndex.find(point)) return;
    crossingIndex.add({ point });
  }
  const candidateGaps = [];
  nodeIntersections(edges, tolerance, rememberCrossing, candidateGaps, onProgress);

  const nodes = [];
  const physicalNodes = [];
  function nodeAt(point, edge) {
    let coordinate = snap.find(point);
    if (!coordinate) {
      coordinate = { point, branches: [], marker: unlinkIndex.find(point) };
      snap.add(coordinate);
      physicalNodes.push(coordinate);
    }
    // At an unlinked crossing each road keeps its own continuity. A pair of
    // separately drawn collinear halves can still connect there.
    let node = coordinate.branches.find(branch =>
      !coordinate.marker || branch.handles.has(edge.handle) ||
      Math.abs(cross(branch.vector, edge.vector)) <= branch.length * edge.length * 1e-8,
    );
    if (!node) {
      node = { id: nodes.length, point: coordinate.point, vector: edge.vector, length: edge.length, handles: new Set(), ends: [] };
      nodes.push(node);
      coordinate.branches.push(node);
    }
    node.handles.add(edge.handle);
    return node;
  }

  const segments = [];
  const unique = new Map();
  let duplicateSegments = 0;
  for (const edge of edges) {
    edge.cuts.sort((a, b) => a.t - b.t);
    let from = nodeAt(edge.cuts[0].point, edge);
    for (const cut of edge.cuts.slice(1)) {
      const to = nodeAt(cut.point, edge);
      if (from.id === to.id) continue;
      const key = `${Math.min(from.id, to.id)}:${Math.max(from.id, to.id)}`;
      const existing = unique.get(key);
      if (existing) {
        duplicateSegments++;
        existing.handles.add(edge.handle);
      } else {
        if (segments.length >= MAX_SEGMENTS) {
          throw new Error('分段后超过 30,000 条路段。请缩小分析范围。');
        }
        const length = distance(from.point, to.point);
        if (length > EPSILON) {
          const id = segments.length;
          const segment = { id, handles: new Set([edge.handle]), from, to, length };
          unique.set(key, segment);
          segments.push(segment);
          from.ends.push(id * 2);
          to.ends.push(id * 2 + 1);
        }
      }
      from = to;
    }
  }
  if (!segments.length) throw new Error('当前吸附容差使所有道路退化为点。请减小容差。');
  for (const coordinate of physicalNodes) {
    if (coordinate.marker && coordinate.branches.filter(branch => branch.ends.length).length > 1) {
      coordinate.marker.used = true;
    }
  }

  let componentCount = 0;
  const visited = new Set();
  for (const node of nodes) {
    if (!node.ends.length || visited.has(node.id)) continue;
    const stack = [node];
    visited.add(node.id);
    componentCount++;
    while (stack.length) {
      const current = stack.pop();
      for (const end of current.ends) {
        const segment = segments[end >> 1];
        const neighbor = end % 2 ? segment.from : segment.to;
        if (!visited.has(neighbor.id)) {
          visited.add(neighbor.id);
          stack.push(neighbor);
        }
      }
    }
  }
  const deadEnds = nodes.filter(node => node.ends.length === 1);
  const deadEndIndex = makePointIndex(tolerance);
  for (const node of deadEnds) deadEndIndex.add(node);
  const junctions = nodes.filter(node => node.ends.length > 2);
  const crossings = junctions.filter(node => crossingIndex.find(node.point));
  return {
    segments,
    diagnostics: {
      inputPaths: paths.length,
      inputEdges: edges.length,
      segmentCount: segments.length,
      junctionCount: junctions.length,
      componentCount,
      duplicateSegments,
      zeroLengthEdges,
      unlinkedCrossingCount: unlinkMarkers.filter(marker => marker.used).length,
      unmatchedUnlinks: unlinkMarkers.filter(marker => !marker.used).map(marker => marker.point),
      appliedUnlinks: unlinkMarkers.filter(marker => marker.used).map(marker => marker.point),
      crossingCount: crossings.length,
      crossings: crossings.slice(0, MAX_DIAGNOSTIC_POINTS).map(node => node.point),
      isolatedSegments: segments.filter(segment => segment.from.ends.length === 1 && segment.to.ends.length === 1).length,
      deadEndCount: deadEnds.length,
      deadEnds: deadEnds.slice(0, MAX_DIAGNOSTIC_POINTS).map(node => node.point),
      danglingGaps: candidateGaps.filter(gap => deadEndIndex.find(gap.a)),
    },
  };
}

function transitionsFor(segments) {
  let transitionCount = 0;
  return segments.flatMap(segment => [segment.from, segment.to].map(node => {
    const other = node === segment.from ? segment.to : segment.from;
    const incoming = subtract(node.point, other.point);
    const transitions = [];
    for (const end of node.ends) {
      const next = segments[end >> 1];
      if (next === segment) continue;
      if (++transitionCount > 600_000) throw new Error('路口连接过于密集。请检查道路容差和重复线。');
      const destination = end % 2 ? next.from : next.to;
      const outgoing = subtract(destination.point, node.point);
      const angle = Math.atan2(Math.abs(cross(incoming, outgoing)), dot(incoming, outgoing));
      transitions.push({
        state: end ^ 1,
        angle: Math.round(angle * ANGLE_SCALE / (Math.PI / 2)),
        meters: (segment.length + next.length) / 2,
      });
    }
    return transitions;
  }));
}

const byCost = (a, b) => a.angle - b.angle || a.meters - b.meters;

class MinHeap {
  items = [];

  push(item) {
    const items = this.items;
    let index = items.length;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (byCost(items[parent], item) <= 0) break;
      items[index] = items[parent];
      index = parent;
    }
    items[index] = item;
  }

  pop() {
    const items = this.items;
    const first = items[0];
    const last = items.pop();
    if (!items.length) return first;
    let index = 0;
    while (index * 2 + 1 < items.length) {
      let child = index * 2 + 1;
      if (child + 1 < items.length && byCost(items[child + 1], items[child]) < 0) child++;
      if (byCost(last, items[child]) <= 0) break;
      items[index] = items[child];
      index = child;
    }
    items[index] = last;
    return first;
  }
}

function logAdd(a, b) {
  const high = Math.max(a, b);
  return high + Math.log1p(Math.exp(Math.min(a, b) - high));
}

// For a finite radius there can be a short route with more turning and a long
// route with less turning. Retain their nondominated labels at each directed
// segment, then choose the least-angle route that fits each requested radius.
// Distance breaks angular ties. Equal-angle, equal-length paths share choice.
function searchRoutes(origin, transitions, maxMeters, budget) {
  const queue = new MinHeap();
  const labelsByState = new Map();
  const ordered = [];
  let labelCount = 0;
  function visit(state, angle, meters, previous) {
    let labels = labelsByState.get(state);
    if (!labels) {
      labels = [];
      labelsByState.set(state, labels);
    }
    for (const label of labels) {
      if (label.angle === angle && Math.abs(label.meters - meters) <= EPSILON) {
        label.previous.push(previous);
        label.logCount = logAdd(label.logCount, previous.logCount);
        return;
      }
      if (maxMeters === Infinity ? byCost(label, { angle, meters }) <= 0 :
        label.angle <= angle && label.meters <= meters) return;
    }
    for (let i = labels.length - 1; i >= 0; i--) {
      const label = labels[i];
      if (maxMeters === Infinity || (angle <= label.angle && meters <= label.meters)) {
        label.discard = true;
        labels.splice(i, 1);
      }
    }
    const label = { state, angle, meters, previous: previous ? [previous] : [], logCount: previous?.logCount ?? 0 };
    labels.push(label);
    queue.push(label);
    if (++labelCount > MAX_ORIGIN_LABELS) {
      throw new Error('路网备选路线过多。请尝试更小的分析半径或缩小范围。');
    }
  }
  visit(origin * 2, 0, 0);
  visit(origin * 2 + 1, 0, 0);
  while (queue.items.length) {
    const label = queue.pop();
    if (label.discard) continue;
    ordered.push(label);
    for (const next of transitions[label.state]) {
      if (--budget.remaining < 0) throw new Error('已达到路网分析运算上限。请缩小范围或减少半径。');
      if ((next.state >> 1) === origin) continue;
      const meters = label.meters + next.meters;
      if (meters <= maxMeters + EPSILON) visit(next.state, label.angle + next.angle, meters, label);
    }
  }
  return ordered;
}

function accumulateOrigin(origin, ordered, result) {
  const maxMeters = result.radius ?? Infinity;
  const targets = new Map();
  for (const label of ordered) {
    const segment = label.state >> 1;
    label.incoming = 0;
    label.targetWeight = 0;
    if (segment === origin || label.meters > maxMeters + EPSILON || label.discard) continue;
    const best = targets.get(segment);
    if (!best || label.angle < best[0].angle ||
        (label.angle === best[0].angle && label.meters < best[0].meters - EPSILON)) {
      targets.set(segment, [label]);
    } else if (label.angle === best[0].angle && Math.abs(label.meters - best[0].meters) <= EPSILON) {
      best.push(label);
    }
  }
  const metrics = result.values[origin];
  metrics.reachable = targets.size;
  for (const labels of targets.values()) {
    metrics.totalDepth += labels[0].angle / ANGLE_SCALE;
    const logCount = labels.map(label => label.logCount).reduce(logAdd);
    for (const label of labels) label.targetWeight = Math.exp(label.logCount - logCount);
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    const label = ordered[i];
    const segment = label.state >> 1;
    if (segment === origin) continue;
    result.values[segment].choice += label.incoming / 2;
    const weight = label.incoming + label.targetWeight;
    for (const previous of label.previous) {
      previous.incoming += weight * Math.exp(previous.logCount - label.logCount);
    }
  }
}

function simulate(segments, radii, onProgress) {
  const results = radii.map(radius => ({
    radius,
    values: segments.map(() => ({ reachable: 0, totalDepth: 0, choice: 0 })),
  }));
  const finite = results.filter(result => result.radius !== null);
  const global = results.find(result => result.radius === null);
  const groups = [finite, global ? [global] : []].filter(group => group.length);
  const transitions = transitionsFor(segments);
  const budget = { remaining: MAX_ROUTE_STEPS };
  const total = segments.length * groups.length;
  let completed = 0;
  for (const group of groups) {
    const maxMeters = Math.max(...group.map(result => result.radius ?? Infinity));
    for (let origin = 0; origin < segments.length; origin++) {
      if (completed % 16 === 0) onProgress?.({ phase: 'analysis', completed, total });
      const ordered = searchRoutes(origin, transitions, maxMeters, budget);
      for (const result of group) accumulateOrigin(origin, ordered, result);
      completed++;
    }
  }
  onProgress?.({ phase: 'analysis', completed, total });
  for (const result of results) {
    for (const metric of result.values) {
      const { reachable, totalDepth, choice } = metric;
      metric.meanDepth = reachable ? totalDepth / reachable : null;
      metric.integration = totalDepth > 0 ? reachable * reachable / totalDepth : null;
      metric.nain = reachable ? Math.pow(reachable, 1.2) / (totalDepth + 2) : null;
      metric.nach = reachable ? Math.log1p(choice) / Math.log(totalDepth + 3) : null;
    }
  }
  return results;
}

/**
 * Analyze straight road centerline paths, with all coordinates and radii in
 * meters. Null radius means global. A 90-degree turn is one angular unit.
 * Each destination contributes equally, with the origin excluded.
 */
export function analyzeNetwork(input, onProgress) {
  const { paths, unlinks = [], radii = [800, 2000], tolerance = 0.05, reviewOnly = false } = input;
  if (!Array.isArray(paths) || !paths.length) throw new Error('请先选择道路中心线。');
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('吸附容差必须为非负米数。');
  if (!Array.isArray(unlinks) || !unlinks.every(isPoint)) throw new Error('跨层断开点须为有效的二维坐标。');
  if (!Array.isArray(radii) || !radii.length || radii.length > 12 ||
      !radii.every(radius => radius === null || (Number.isFinite(radius) && radius > 0))) {
    throw new Error('请输入最多 12 个大于零的半径，或选择全局分析。');
  }
  const { segments, diagnostics } = buildTopology(paths, unlinks, tolerance, onProgress);
  const results = reviewOnly ? [] : simulate(segments, [...new Set(radii)], onProgress);
  return {
    segments: segments.map(segment => ({
      id: segment.id, handles: [...segment.handles], a: segment.from.point, b: segment.to.point,
    })),
    results,
    diagnostics,
  };
}
