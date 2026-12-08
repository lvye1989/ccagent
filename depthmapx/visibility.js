const MAX_CELLS = 2400;
const MAX_CANDIDATES = 150_000;

function contains(point, polygon) {
  const [x, y] = point;
  let inside = false;
  for (let i = 1; i < polygon.length; i++) {
    const [ax, ay] = polygon[i - 1], [bx, by] = polygon[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

function box(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

function boxOverlap(a, b) {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function orientation(a, b, c) {
  const x = (b[0] - a[0]) * (c[1] - a[1]);
  const y = (b[1] - a[1]) * (c[0] - a[0]);
  return Math.abs(x - y) <= 1e-12 * (Math.abs(x) + Math.abs(y)) ? 0 : Math.sign(x - y);
}

function blocked(a, b, ray, barrier) {
  if (!barrier || !boxOverlap(ray, barrier.bounds)) return false;
  if (!barrier.edges) return blocked(a, b, ray, barrier.left) || blocked(a, b, ray, barrier.right);
  return barrier.edges.some(edge => boxOverlap(ray, edge.bounds)
    && orientation(a, b, edge.a) * orientation(a, b, edge.b) <= 0
    && orientation(edge.a, edge.b, a) * orientation(edge.a, edge.b, b) <= 0);
}

function barrierTree(edges) {
  if (!edges.length) return null;
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { bounds: edge } of edges) {
    bounds[0] = Math.min(bounds[0], edge[0]); bounds[1] = Math.min(bounds[1], edge[1]);
    bounds[2] = Math.max(bounds[2], edge[2]); bounds[3] = Math.max(bounds[3], edge[3]);
  }
  if (edges.length <= 12) return { bounds, edges };
  const axis = bounds[2] - bounds[0] >= bounds[3] - bounds[1] ? 0 : 1;
  edges.sort((a, b) => a.bounds[axis] + a.bounds[axis + 2] - b.bounds[axis] - b.bounds[axis + 2]);
  const middle = Math.floor(edges.length / 2);
  return { bounds, left: barrierTree(edges.slice(0, middle)), right: barrierTree(edges.slice(middle)) };
}

function* indices(word) {
  while (word) {
    const bit = word & -word;
    yield 31 - Math.clz32(bit);
    word ^= bit;
  }
}

function sampleGrid(boundaries, obstacles, gridSize) {
  const boundaryTree = barrierTree(boundaries.flatMap(vertices => vertices.slice(1).map((b, i) => ({
    a: vertices[i], b, bounds: box(vertices[i], b),
  }))));
  if (!boundaryTree) throw new Error("视域分析需要至少一条闭合的分析边界。");
  const walls = barrierTree([...boundaries, ...obstacles].flatMap(vertices => vertices.slice(1).map((b, i) => ({
    a: vertices[i], b, bounds: box(vertices[i], b),
  }))));
  const [x0, y0, x1, y1] = boundaryTree.bounds;
  const columns = Math.floor((x1 - x0) / gridSize + 0.5);
  const rows = Math.floor((y1 - y0) / gridSize + 0.5);
  if (!Number.isFinite(columns * rows) || columns * rows > MAX_CANDIDATES) {
    throw new Error("分析范围相对于网格间距过大。请增大间距，或缩小边界。");
  }
  const cells = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const point = [x0 + (column + 0.5) * gridSize, y0 + (row + 0.5) * gridSize];
      const inside = boundaries.reduce((isInside, polygon) => contains(point, polygon) ? !isInside : isInside, false);
      const inObstacle = obstacles.some(path => path.length > 3 && path[0][0] === path.at(-1)[0]
        && path[0][1] === path.at(-1)[1] && contains(point, path));
      if (inside && !inObstacle && !blocked(point, point, box(point, point), walls)) {
        cells.push({ id: cells.length + 1, point });
        if (cells.length > MAX_CELLS) throw new Error(`采样点超过 ${MAX_CELLS} 个。请增大网格间距，或缩小边界。`);
      }
    }
  }
  if (!cells.length) throw new Error("分析边界内没有有效采样点。请检查障碍和网格间距。");
  return { cells, walls };
}

function integration(reachable, meanDepth) {
  if (reachable < 2 || meanDepth <= 1) return null;
  const n = reachable + 1;
  const normal = 2 * (n * (Math.log2((n + 2) / 3) - 1) + 1) / ((n - 1) * (n - 2));
  return normal * (n - 2) / (2 * (meanDepth - 1));
}

export function analyzeVisibility({ boundaries, obstacles, gridSize, seed }, progress = () => {}) {
  if (!Number.isFinite(gridSize) || gridSize <= 0) throw new Error("网格间距必须是正数。");
  const { cells, walls } = sampleGrid(boundaries, obstacles, gridSize);
  const count = cells.length;
  const words = Math.ceil(count / 32);
  const graph = Array.from({ length: count }, () => new Uint32Array(words));
  const degree = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    if (i % 24 === 0) progress({ phase: "topology", completed: i, total: count, message: "构建互见关系" });
    const a = cells[i].point;
    for (let j = i + 1; j < count; j++) {
      const b = cells[j].point;
      if (blocked(a, b, box(a, b), walls)) continue;
      graph[i][j >>> 5] |= 1 << (j & 31);
      graph[j][i >>> 5] |= 1 << (i & 31);
      degree[i]++; degree[j]++;
    }
  }
  let origin = -1;
  if (seed) {
    let best = Math.SQRT2 * gridSize;
    for (let i = 0; i < count; i++) {
      const p = cells[i].point, distance = Math.hypot(p[0] - seed[0], p[1] - seed[1]);
      if (distance < best && !blocked(seed, p, box(seed, p), walls)) {
        best = distance; origin = i;
      }
    }
    if (origin < 0) throw new Error("视深起点附近找不到可见采样点。请检查起点是否在分析范围内。");
  }
  const depths = new Array(count).fill(null);
  const visited = new Uint32Array(words);
  const next = new Uint32Array(words);
  const componentIds = new Int32Array(count).fill(-1);
  let components = 0;
  const values = [];
  for (let s = 0; s < count; s++) {
    if (s % 24 === 0) progress({ phase: "analysis", completed: s, total: count, message: "计算视觉整合度" });
    const trackComponent = componentIds[s] === -1;
    const trackDepths = s === origin;
    if (trackComponent) componentIds[s] = components++;
    if (trackDepths) depths[s] = 0;
    visited.fill(0);
    visited[s >>> 5] = 1 << (s & 31);
    let frontier = graph[s].slice();
    let reachable = 0, totalDepth = 0;
    for (let depth = 1, found = true; found; depth++) {
      found = false;
      next.fill(0);
      for (let w = 0; w < words; w++) {
        if (!frontier[w]) continue;
        found = true;
        visited[w] |= frontier[w];
        for (const bit of indices(frontier[w])) {
          const j = w * 32 + bit;
          reachable++; totalDepth += depth;
          if (trackComponent) componentIds[j] = componentIds[s];
          if (trackDepths) depths[j] = depth;
          if (reachable < count - 1) for (let k = 0; k < words; k++) next[k] |= graph[j][k];
        }
      }
      if (reachable === count - 1) break;
      for (let k = 0; k < words; k++) frontier[k] = next[k] & ~visited[k];
    }
    const meanDepth = reachable ? totalDepth / reachable : null;
    values.push({ connectivity: degree[s], meanDepth, integration: integration(reachable, meanDepth), reachable });
  }
  values.forEach((value, i) => { value.stepDepth = depths[i]; });
  return {
    kind: "visibility", cells, cellSize: gridSize,
    results: [{ radius: null, values }],
    diagnostics: { gridPoints: count, componentCount: components, visibilityLinks: degree.reduce((sum, n) => sum + n, 0) / 2 },
    seedPoint: cells[origin]?.point,
  };
}
