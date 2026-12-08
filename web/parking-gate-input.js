const isPoint = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const isPositive = value => Number.isFinite(value) && value > 0;
const directions = new Set(["entry", "exit", "both"]);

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
