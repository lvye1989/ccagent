const isPoint = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const isPositive = value => Number.isFinite(value) && value > 0;
const directions = new Set(["entry", "exit", "both"]);
const rangeDirections = { 双向: "both", 仅进: "entry", 仅出: "exit" };

export function formatParkingRanges(ranges) {
  return ranges.map(({ start, end, widthMeters, direction }) =>
    `${start.join(",")} → ${end.join(",")}  ${widthMeters} 米  ${Object.keys(rangeDirections).find(label => rangeDirections[label] === direction) ?? direction}`).join("\n");
}

export function parseParkingRanges(raw) {
  return (raw.match(/[^\r\n]+/g) ?? []).map(line => line.trim()).filter(Boolean).map((line, index) => {
    const label = /(?:双向|仅进|仅出|both|entry|exit)$/i.exec(line)?.[0];
    const direction = rangeDirections[label] ?? label?.toLowerCase();
    const values = line.slice(0, label ? -label.length : undefined).replace(/(?:米|m)\s*$/i, "")
      .split(/->|→|[\s,，]+/).filter(Boolean);
    const numbers = values.map(Number);
    if (numbers.length !== 5 || !numbers.every(Number.isFinite) || !directions.has(direction) || !(numbers[4] > 0 && numbers[4] <= 1000))
      throw new Error(`第 ${index + 1} 行请填写可开口边段的两端坐标、净宽（米）和方向。`);
    const [x1, y1, x2, y2, widthMeters] = numbers;
    if (x1 === x2 && y1 === y2) throw new Error(`第 ${index + 1} 个可开口边段需要两个不同的端点。`);
    return { start: [x1, y1], end: [x2, y2], widthMeters, direction };
  });
}

/** Centers use the drawing's coordinates. The clear width is always in metres. */
export function toCenterGate(gate, metersPerUnit) {
  if (!directions.has(gate?.direction)) throw new Error("请选择出入口的通行方向。");
  if ("center" in gate || "widthMeters" in gate) {
    if (!isPoint(gate.center) || !isPositive(gate.widthMeters)) throw new Error("请填写有效的中心点坐标和开口净宽。");
    return { center: [...gate.center], widthMeters: gate.widthMeters, direction: gate.direction };
  }
  if (!isPoint(gate.start) || !isPoint(gate.end)) throw new Error("请提供出入口中心点和净宽。");
  if (!isPositive(metersPerUnit)) throw new Error("请先确认每图纸单位对应的米数。");
  const dx = gate.end[0] - gate.start[0], dy = gate.end[1] - gate.start[1];
  const widthMeters = Math.hypot(dx, dy) * metersPerUnit;
  if (!isPositive(widthMeters)) throw new Error("出入口净宽须为正数。");
  return { center: [gate.start[0] + dx / 2, gate.start[1] + dy / 2], widthMeters, direction: gate.direction };
}

/** All distances here are drawing units. A single station determines both jambs. */
export function snapParkingGate(boundary, target, width, snapDistance, selected = []) {
  let nearest, distance = snapDistance;
  const half = width / 2;
  for (let edge = 0; edge < boundary.length; edge++) {
    const [x, y] = boundary[edge], [bx, by] = boundary[(edge + 1) % boundary.length];
    const dx = bx - x, dy = by - y, length = Math.hypot(dx, dy);
    if (length < width || !length) continue;
    const ux = dx / length, uy = dy / length;
    const along = Math.max(half, Math.min(length - half, (target[0] - x) * ux + (target[1] - y) * uy));
    const at = s => [x + ux * s, y + uy * s];
    const center = at(along);
    const gap = Math.hypot(target[0] - center[0], target[1] - center[1]);
    if (gap > distance) continue;
    distance = gap;
    const startOffset = along - half, endOffset = along + half;
    const epsilon = 16 * Number.EPSILON * Math.max(1, length, Math.abs(x), Math.abs(y));
    nearest = { edge, startOffset, endOffset, center, start: at(startOffset), end: at(endOffset),
      overlaps: selected.some(item => item.edge === edge && item.startOffset < endOffset - epsilon && item.endOffset > startOffset + epsilon) };
  }
  return nearest;
}

/** Resolve once against the active drawing before the road, curb and planting algorithms run. */
export function resolveParkingGates(entries, boundary, metersPerUnit) {
  if (!isPositive(metersPerUnit)) throw new Error("请先确认每图纸单位对应的米数。");
  const selected = [];
  return entries.map((entry, i) => {
    const gate = toCenterGate(entry, metersPerUnit);
    const snapped = snapParkingGate(boundary, gate.center, gate.widthMeters / metersPerUnit, .025 / metersPerUnit, selected);
    if (!snapped && "center" in entry) throw new Error(`第 ${i + 1} 个出入口的中心点或净宽不适合这段边界，请重新点选或调整净宽。`);
    if (snapped?.overlaps) throw new Error(`第 ${i + 1} 个出入口与已有开口重叠，请调整中心点或净宽。`);
    if (snapped) selected.push(snapped);
    // Preserve previously surveyed endpoints, including their original ordering.
    // The engine still verifies those drawings against the boundary and vehicle rules.
    const { start, end } = "center" in entry ? snapped : entry;
    return { start, end, direction: gate.direction };
  });
}

/** A proposed opening must fit within the chosen part of one straight edge. */
export function resolveParkingEntranceRanges(ranges, boundary, metersPerUnit) {
  const tolerance = .025 / metersPerUnit;
  if (!isPositive(metersPerUnit)) throw new Error("请先确认每图纸单位对应的米数。");
  return ranges.map((range, index) => {
    const { direction, widthMeters, start, end } = range;
    if (!directions.has(direction) || !isPositive(widthMeters) || !isPoint(start) || !isPoint(end))
      throw new Error(`请核对第 ${index + 1} 段可开口边段的端点、净宽和方向。`);
    let best;
    for (const [i, first] of boundary.entries()) {
      const last = boundary[(i + 1) % boundary.length];
      const length = Math.hypot(last[0] - first[0], last[1] - first[1]);
      if (length < widthMeters / metersPerUnit) continue;
      const points = [start, end].map(point => snapParkingGate([first, last], point, 0, tolerance)?.center);
      if (points.some(point => !point) || Math.hypot(points[0][0] - points[1][0], points[0][1] - points[1][1]) + 1e-8 < widthMeters / metersPerUnit) continue;
      const gap = points.reduce((sum, point, j) => sum + Math.hypot(point[0] - [start, end][j][0], point[1] - [start, end][j][1]), 0);
      if (!best || gap < best.gap) best = { points, gap };
    }
    if (!best) throw new Error(`第 ${index + 1} 段可开口边段须落在同一条边界上，并容纳完整开口净宽。`);
    return { start: best.points[0], end: best.points[1], widthMeters, direction };
  });
}
