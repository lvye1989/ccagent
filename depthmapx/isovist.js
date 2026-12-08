const TAU = 2 * Math.PI;
const ANGLE_EPSILON = 1e-13;
const MAX_EDGES = 12_000;
const MAX_EVENTS = 48_000;
const MAX_PAIR_TESTS = 12_000_000;
const MAX_RAY_TESTS = 40_000_000;
const ARC_STEP = Math.PI / 90;

function cross(a, b) {
  return a[0] * b[1] - a[1] * b[0];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1];
}

function delta(a, b) {
  return [a[0] - b[0], a[1] - b[1]];
}

function norm(a) {
  return Math.hypot(...a);
}

function same(a, b, epsilon) {
  return norm(delta(a, b)) <= epsilon;
}

function angleOf(point) {
  const angle = Math.atan2(point[1], point[0]);
  return angle < 0 ? angle + TAU : angle;
}

function direction(angle) {
  return [Math.cos(angle), Math.sin(angle)];
}

function isPoint(point) {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);
}

function containsOrigin(vertices) {
  let inside = false;
  for (let i = 1; i < vertices.length; i++) {
    const [ax, ay] = vertices[i - 1], [bx, by] = vertices[i];
    if ((ay > 0) !== (by > 0) && ax - (bx - ax) * ay / (by - ay) > 0) inside = !inside;
  }
  return inside;
}

function collectEdges(paths, epsilon) {
  const edges = [];
  for (const vertices of paths) {
    for (let i = 1; i < vertices.length; i++) {
      const a = vertices[i - 1], b = vertices[i];
      const vector = delta(b, a), length = norm(vector);
      if (length <= epsilon) continue;
      if (edges.length === MAX_EDGES) throw new Error("视域边界和障碍超过 12,000 条边，请缩小范围。");
      const unit = [vector[0] / length, vector[1] / length];
      edges.push({
        id: edges.length, a, b, vector, length, unit,
        bounds: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])],
      });
    }
  }
  return edges;
}

function treeFor(edges) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { bounds: edge } of edges) {
    bounds[0] = Math.min(bounds[0], edge[0]);
    bounds[1] = Math.min(bounds[1], edge[1]);
    bounds[2] = Math.max(bounds[2], edge[2]);
    bounds[3] = Math.max(bounds[3], edge[3]);
  }
  if (edges.length <= 8) return { bounds, edges };
  const axis = bounds[2] - bounds[0] >= bounds[3] - bounds[1] ? 0 : 1;
  const middle = Math.floor(edges.length / 2);
  edges.sort((a, b) => a.bounds[axis] + a.bounds[axis + 2] - b.bounds[axis] - b.bounds[axis + 2]);
  return { bounds, left: treeFor(edges.slice(0, middle)), right: treeFor(edges.slice(middle)) };
}

function boxesMeet(a, b) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function visitBox(node, bounds, visit) {
  if (!boxesMeet(node.bounds, bounds)) return;
  if (node.edges) {
    for (const edge of node.edges) if (boxesMeet(edge.bounds, bounds)) visit(edge);
  } else {
    visitBox(node.left, bounds, visit);
    visitBox(node.right, bounds, visit);
  }
}

function crossing(a, b, epsilon) {
  const denominator = cross(a.unit, b.unit);
  if (Math.abs(denominator) <= ANGLE_EPSILON) return null;
  const between = delta(b.a, a.a);
  const alongA = cross(between, b.unit) / denominator;
  const alongB = cross(between, a.unit) / denominator;
  if (alongA <= epsilon || alongA >= a.length - epsilon ||
      alongB <= epsilon || alongB >= b.length - epsilon) return null;
  return [a.a[0] + alongA * a.unit[0], a.a[1] + alongA * a.unit[1]];
}

function addCircleAngles(edge, radius, add) {
  const projection = -dot(edge.a, edge.unit);
  const distance = Math.abs(cross(edge.a, edge.unit));
  if (distance > radius) return;
  const half = Math.sqrt((radius - distance) * (radius + distance));
  for (const offset of [projection - half, projection + half]) {
    if (offset < 0 || offset > edge.length) continue;
    add([edge.a[0] + offset * edge.unit[0], edge.a[1] + offset * edge.unit[1]]);
  }
}

function collectAngles(edges, tree, radius, epsilon, progress) {
  // Quarter-turn anchors bound the gap size even when the range circle contains no walls.
  const angles = [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2];
  const add = point => {
    if (angles.length >= MAX_EVENTS) throw new Error("视域转折点过多，请缩小分析范围或简化障碍。");
    angles.push(angleOf(point));
  };
  let tests = 0;
  for (const [index, edge] of edges.entries()) {
    if (index % 100 === 0) progress({ phase: "topology", completed: index, total: edges.length, message: "整理视域边界与障碍" });
    add(edge.a);
    add(edge.b);
    if (radius !== undefined) addCircleAngles(edge, radius, add);
    // Two segments can exchange which one is closest only at a vertex or a crossing.
    visitBox(tree, edge.bounds, other => {
      if (other.id <= edge.id) return;
      if (++tests > MAX_PAIR_TESTS) throw new Error("视域障碍交叉过多，请缩小分析范围。");
      const point = crossing(edge, other, epsilon);
      if (point) add(point);
    });
  }
  angles.sort((a, b) => a - b);
  const unique = [0];
  for (const angle of angles) {
    if (angle - unique.at(-1) > ANGLE_EPSILON && TAU - angle > ANGLE_EPSILON) unique.push(angle);
  }
  unique.push(TAU);
  return unique;
}

function entryDistance(bounds, ray) {
  let start = 0, end = Infinity;
  for (let axis = 0; axis < 2; axis++) {
    if (ray[axis] === 0) {
      if (bounds[axis] > 0 || bounds[axis + 2] < 0) return Infinity;
      continue;
    }
    const left = bounds[axis] / ray[axis], right = bounds[axis + 2] / ray[axis];
    start = Math.max(start, Math.min(left, right));
    end = Math.min(end, Math.max(left, right));
    if (start > end) return Infinity;
  }
  return start;
}

function nearestWall(node, ray, hit, epsilon, budget) {
  if (!node.edges) {
    const left = entryDistance(node.left.bounds, ray), right = entryDistance(node.right.bounds, ray);
    const first = left <= right ? node.left : node.right;
    const second = left <= right ? node.right : node.left;
    if (Math.min(left, right) <= hit.distance) nearestWall(first, ray, hit, epsilon, budget);
    if (Math.max(left, right) <= hit.distance) nearestWall(second, ray, hit, epsilon, budget);
    return;
  }
  budget.remaining -= node.edges.length;
  if (budget.remaining < 0) throw new Error("视线计算量过大，请缩小分析范围或简化障碍。");
  for (const edge of node.edges) {
    const denominator = cross(ray, edge.unit);
    if (Math.abs(denominator) <= ANGLE_EPSILON) continue;
    const distance = cross(edge.a, edge.unit) / denominator;
    if (!(distance > epsilon && distance < hit.distance)) continue;
    const offset = cross(edge.a, ray) / denominator;
    if (offset < -epsilon || offset > edge.length + epsilon) continue;
    hit.edge = edge;
    hit.distance = distance;
  }
}

function wallPoint(edge, ray) {
  const denominator = cross(ray, edge.unit);
  if (Math.abs(denominator) <= ANGLE_EPSILON) {
    return norm(edge.a) < norm(edge.b) ? edge.a : edge.b;
  }
  const offset = cross(edge.a, ray) / denominator;
  const clamped = Math.max(0, Math.min(edge.length, offset));
  return [edge.a[0] + clamped * edge.unit[0], edge.a[1] + clamped * edge.unit[1]];
}

function radialPoint(ray, radius) {
  return [ray[0] * radius, ray[1] * radius];
}

function isStraight(a, b, c, epsilon) {
  const first = delta(b, a), second = delta(c, b);
  return dot(first, second) >= 0 && Math.abs(cross(first, second)) <= epsilon * (norm(first) + norm(second));
}

function closePolygon(polygon, epsilon) {
  if (polygon.length > 1 && same(polygon[0], polygon.at(-1), epsilon)) polygon.pop();
  while (polygon.length >= 3) {
    if (isStraight(polygon.at(-1), polygon[0], polygon[1], epsilon)) polygon.shift();
    else if (isStraight(polygon.at(-2), polygon.at(-1), polygon[0], epsilon)) polygon.pop();
    else break;
  }
  return polygon;
}

// The nearest segment stays fixed between consecutive angular events. Keep both
// limits at an event so hidden wedges remain separated by their radial edge.
function traceSector(edges, tree, angles, radius, epsilon, progress) {
  const polygon = [];
  const budget = { remaining: MAX_RAY_TESTS };
  const append = point => {
    if (polygon.length && same(polygon.at(-1), point, epsilon)) return;
    while (polygon.length >= 2 && isStraight(polygon.at(-2), polygon.at(-1), point, epsilon)) polygon.pop();
    polygon.push(point);
  };
  let area = 0, perimeter = 0, farthestDistance = 0, first, previous;
  for (let i = 1; i < angles.length; i++) {
    if (i % 100 === 1) progress({ phase: "analysis", completed: i - 1, total: angles.length - 1, message: "计算单点视域" });
    const startAngle = angles[i - 1], endAngle = angles[i];
    const sweep = endAngle - startAngle;
    const ray = direction((startAngle + endAngle) / 2);
    const hit = { edge: null, distance: radius ?? Infinity };
    nearestWall(tree, ray, hit, epsilon, budget);
    if (!Number.isFinite(hit.distance)) throw new Error("部分视线没有遇到边界，请检查分析边界是否闭合。");
    const startRay = direction(startAngle), endRay = direction(endAngle);
    const start = hit.edge ? wallPoint(hit.edge, startRay) : radialPoint(startRay, radius);
    const end = hit.edge ? wallPoint(hit.edge, endRay) : radialPoint(endRay, radius);
    append(start);
    if (previous) perimeter += norm(delta(previous, start));
    else first = start;
    if (hit.edge) {
      area += cross(start, end) / 2;
      perimeter += norm(delta(start, end));
    } else {
      // Keep circle metrics analytic while exporting a closely fitted polyline.
      const steps = Math.ceil(sweep / ARC_STEP);
      for (let j = 1; j < steps; j++) append(radialPoint(direction(startAngle + sweep * j / steps), radius));
      area += radius * radius * sweep / 2;
      perimeter += radius * sweep;
    }
    append(end);
    farthestDistance = Math.max(farthestDistance, norm(start), norm(end));
    previous = end;
  }
  perimeter += norm(delta(previous, first));
  closePolygon(polygon, epsilon);
  if (polygon.length < 3 || !(area > 0) || ![area, perimeter, farthestDistance].every(Number.isFinite)) {
    throw new Error("未得到有效的视域多边形，请检查图纸单位、边界和观察点。");
  }
  return { polygon, diagnostics: { area, perimeter, farthestDistance, maxDistance: radius, vertexCount: polygon.length, wallSegmentCount: edges.length } };
}

export function analyzeIsovist({ boundaries, obstacles = [], seed, maxDistance }, progress = () => {}) {
  if (!isPoint(seed)) throw new Error("单点视域需要有效的观察点坐标。");
  if (maxDistance !== undefined && (!Number.isFinite(maxDistance) || maxDistance <= 0)) {
    throw new Error("最大视距须为大于零的米数。");
  }
  if (!Array.isArray(boundaries) || !boundaries.length || !Array.isArray(obstacles) ||
      ![...boundaries, ...obstacles].every(path => Array.isArray(path) && path.length >= 2 && path.every(isPoint))) {
    throw new Error("请提供有效的闭合分析边界和遮挡线。");
  }
  const boundaryPaths = boundaries.map(path => path.map(point => delta(point, seed)));
  const obstaclePaths = obstacles.map(path => path.map(point => delta(point, seed)));
  const allPaths = [...boundaryPaths, ...obstaclePaths];
  const span = allPaths.reduce((maximum, path) => path.reduce((value, point) => Math.max(value, norm(point)), maximum), 0);
  if (!Number.isFinite(span)) throw new Error("图纸坐标过大，请检查图纸单位。");
  const epsilon = Math.max(1, span) * 32 * Number.EPSILON;
  const closed = path => path.length >= 4 && same(path[0], path.at(-1), epsilon);
  if (!boundaryPaths.every(closed)) throw new Error("单点视域的分析边界须为闭合多段线。");
  if (!boundaryPaths.reduce((inside, path) => containsOrigin(path) ? !inside : inside, false) ||
      obstaclePaths.some(path => closed(path) && containsOrigin(path))) {
    throw new Error("观察点须在分析边界内的开敞区域，且不能位于封闭遮挡物内。");
  }
  const edges = collectEdges(allPaths, epsilon);
  if (!edges.length) throw new Error("缺少有效边界。");
  if (edges.some(edge => {
    const offset = -dot(edge.a, edge.unit);
    return offset >= -epsilon && offset <= edge.length + epsilon && Math.abs(cross(edge.a, edge.unit)) <= epsilon;
  })) throw new Error("观察点位于边界或遮挡线上，请移入开敞空间。");
  if (maxDistance !== undefined && maxDistance <= epsilon) throw new Error("最大视距相对图纸范围过小。");
  const tree = treeFor(edges);
  const angles = collectAngles(edges, tree, maxDistance, epsilon, progress);
  const { polygon, diagnostics } = traceSector(edges, tree, angles, maxDistance, epsilon, progress);
  return {
    kind: "isovist", origin: [...seed], results: [], diagnostics,
    polygon: polygon.map(([x, y]) => [x + seed[0], y + seed[1]]),
  };
}
