import { snapParkingGate } from "./parking-gate-input.js";
export { snapParkingGate };

const DIRECTIONS = new Set(["entry", "exit", "both"]);
const RING_RADIUS = 7;
const SNAP_PIXELS = 20;

function point(value) {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
}

// Match the projection used by CADCraft's plan preview, with CSS pixel coordinates.
export function parkingCadProjection(frame) {
  const rectangle = frame?.canvasRect, view = frame?.view;
  if (!Array.isArray(rectangle) || rectangle.length !== 4 || !rectangle.every(Number.isFinite)
      || !point(view?.center) || !Number.isFinite(view.height) || view.height <= 0 || rectangle[2] <= 0 || rectangle[3] <= 0) return null;
  const [left, top, width, height] = rectangle;
  const [x, y] = view.center;
  const scale = height / view.height;
  const angle = (view.twist || 0) * Math.PI / 180;
  const cosine = Math.cos(angle), sine = Math.sin(angle);
  const centerX = left + width / 2, centerY = top + height / 2;
  return {
    rectangle, scale,
    contains: ([px, py]) => px >= left && py >= top && px <= left + width && py <= top + height,
    project([cadX, cadY]) {
      const dx = cadX - x, dy = cadY - y;
      return [centerX + scale * (dx * cosine - dy * sine), centerY - scale * (dx * sine + dy * cosine)];
    },
    unproject([px, py]) {
      const dx = (px - centerX) / scale, dy = (centerY - py) / scale;
      return [x + dx * cosine + dy * sine, y - dx * sine + dy * cosine];
    },
  };
}

function coordinates(event, stage) {
  const rect = stage.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}

function circle(context, [x, y], color, radius = RING_RADIUS) {
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fillStyle = "#17242bdd";
  context.fill();
  context.strokeStyle = color;
  context.lineWidth = 2;
  context.stroke();
}

export function createParkingGatePicker({ stage, canvas, notice, status, cancelButton, readBoundary, getView }) {
  const context = canvas.getContext("2d");
  let active;

  function finish(task, value, error) {
    if (active !== task) return;
    active = undefined;
    clearInterval(task.timer);
    task.signal?.removeEventListener("abort", task.abort);
    task.controller.abort();
    canvas.hidden = notice.hidden = true;
    if (task.focus?.isConnected) task.focus.focus({ preventScroll: true });
    if (error) task.reject(error);
    else task.resolve(value);
  }

  function cancel(reason) {
    if (active) finish(active, undefined, new DOMException(reason || "已取消出入口点选。", "AbortError"));
  }

  function gateFor(task, pointer) {
    const projection = task.projection;
    if (!pointer || !projection?.contains(pointer)) return undefined;
    const boundary = task.rangeStart
      ? [task.source.boundary[task.rangeStart.edge], task.source.boundary[(task.rangeStart.edge + 1) % task.source.boundary.length]]
      : task.source.boundary;
    return snapParkingGate(boundary, projection.unproject(pointer), task.range ? 0 : task.widthMeters / task.source.metersPerUnit,
      SNAP_PIXELS / projection.scale, task.selected);
  }

  function draw(task) {
    const projection = task.projection;
    if (!projection || active !== task) return;
    const width = stage.clientWidth, height = stage.clientHeight;
    const pixelRatio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * pixelRatio), pixelHeight = Math.round(height * pixelRatio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, width, height);
    const { project, rectangle } = projection;
    context.save();
    context.beginPath();
    context.rect(...rectangle);
    context.clip();
    context.beginPath();
    const boundary = task.source.boundary;
    context.moveTo(...project(boundary[0]));
    for (const vertex of boundary.slice(1)) context.lineTo(...project(vertex));
    context.closePath();
    context.strokeStyle = "#b5e9dbb0";
    context.lineWidth = 1.25;
    context.setLineDash([4, 5]);
    context.stroke();
    context.setLineDash([]);

    function gateLine(gate, color) {
      context.beginPath();
      context.moveTo(...project(gate.start));
      context.lineTo(...project(gate.end));
      context.lineWidth = 3;
      context.strokeStyle = color;
      context.stroke();
    }
    for (const [index, gate] of task.selected.entries()) {
      const center = project(gate.center);
      gateLine(gate, "#67e8bd");
      circle(context, center, "#67e8bd", 9);
      context.fillStyle = "#f5fffa";
      context.font = "bold 11px system-ui, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(String(index + 1), ...center);
    }
    if (task.pointer && projection.contains(task.pointer)) {
      const gate = gateFor(task, task.pointer);
      const color = gate && !gate.overlaps ? "#67e8bd" : "#ffc278";
      if (gate) gateLine(task.rangeStart ? { start: task.rangeStart.center, end: gate.center } : gate, color);
      circle(context, gate ? project(gate.center) : task.pointer, color);
    }
    if (task.rangeStart) circle(context, project(task.rangeStart.center), "#67e8bd");
    context.restore();
  }

  async function refresh(task) {
    if (active !== task || task.refreshing) return;
    task.refreshing = true;
    try {
      const frame = await getView(task.source);
      if (active !== task) return;
      task.projection = parkingCadProjection(frame);
      if (!task.projection) throw new Error("当前 CAD 视图不可用于点选。请打开平面视图后重试。");
      draw(task);
    } catch (error) { finish(task, undefined, error); }
    finally { task.refreshing = false; }
  }

  function prompt(task, text) {
    status.textContent = text ?? (task.range
      ? task.rangeStart ? "在同一条边界上点选允许开口边段的终点" : "点选允许开口边段的起点"
      : `在边界上单击每个出入口的中心 · ${task.selected.length - task.existingCount}/${task.count}`);
  }

  function pick(options = {}) {
    if (!readBoundary || !getView || !context) return Promise.reject(new Error("当前 CAD 未启用点选出入口。"));
    if (active) return Promise.reject(new Error("已开始点选出入口，请完成或取消后重试。"));
    const { widthMeters = 7, count = 1, direction = "both", signal, existing = [], range = false, ...boundaryOptions } = options;
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("已取消出入口点选。", "AbortError"));
    if (!DIRECTIONS.has(direction) || !Array.isArray(existing) || !Number.isInteger(count) || count < 1 || existing.length + count > 24
        || !Number.isFinite(widthMeters) || widthMeters <= 0 || widthMeters > 1000) {
      return Promise.reject(new Error("请设置有效的出入口方向、净宽及点选数量。"));
    }
    return new Promise((resolve, reject) => {
      const task = { resolve, reject, widthMeters, count, direction, range, signal, selected: [], existingCount: existing.length, focus: document.activeElement,
        controller: new AbortController(), abort: () => cancel() };
      active = task;
      signal?.addEventListener("abort", task.abort, { once: true });
      notice.hidden = false;
      prompt(task, "正在读取停车场边界…");
      void (async () => {
        try {
          task.source = await readBoundary(boundaryOptions, { signal: task.controller.signal });
          if (active !== task) return;
          const { boundary, metersPerUnit } = task.source || {};
          if (!Array.isArray(boundary) || boundary.length < 3 || !boundary.every(point)) throw new Error("请选择可用的闭合场地边界后重试。");
          if (!(Number.isFinite(metersPerUnit) && metersPerUnit > 0)) throw new Error("请先确认图纸单位换算。");
          for (const item of existing) {
            if (!point(item.center) || !Number.isFinite(item.widthMeters) || item.widthMeters <= 0) throw new Error("请核对已录入的出入口中心和净宽。");
            const gate = snapParkingGate(boundary, item.center, item.widthMeters / metersPerUnit, .025 / metersPerUnit, task.selected);
            if (!gate || gate.overlaps) throw new Error("已录入的出入口无法在此边界上放置或有重叠，请核对中心和净宽。");
            task.selected.push(gate);
          }
          const minLength = widthMeters / metersPerUnit;
          if (!boundary.some(([x, y], i) => Math.hypot(boundary[(i + 1) % boundary.length][0] - x, boundary[(i + 1) % boundary.length][1] - y) >= minLength)) {
            throw new Error("场地边界上没有可容纳该净宽的直线段。");
          }
          await refresh(task);
          if (active !== task) return;
          canvas.hidden = false;
          canvas.focus({ preventScroll: true });
          prompt(task);
          task.timer = setInterval(() => void refresh(task), 160);
        } catch (error) { finish(task, undefined, error); }
      })();
    });
  }

  canvas.addEventListener("pointermove", event => {
    if (!active) return;
    active.pointer = coordinates(event, stage);
    draw(active);
  });
  canvas.addEventListener("pointerleave", () => {
    if (!active) return;
    active.pointer = undefined;
    draw(active);
  });
  canvas.addEventListener("click", event => {
    const task = active;
    if (!task?.projection || event.detail === 0) return;
    const gate = gateFor(task, coordinates(event, stage));
    if (task.range) {
      if (!gate) { prompt(task, "请在同一条直线边界上选择端点。"); return; }
      if (!task.rangeStart) { task.rangeStart = gate; prompt(task); draw(task); return; }
      const start = task.rangeStart.center, end = gate.center;
      if (Math.hypot(end[0] - start[0], end[1] - start[1]) * task.source.metersPerUnit + 1e-8 < task.widthMeters) {
        prompt(task, "请选择更远的终点，使边段能容纳完整净宽。");
        return;
      }
      finish(task, [{ start, end, widthMeters: task.widthMeters, direction: task.direction }]);
      return;
    }
    if (!gate || gate.overlaps) {
      prompt(task, gate?.overlaps ? "此开口与已选开口重叠，请换一个位置。" : "请点选靠近场地边界、且能够放下所设净宽的位置。");
      return;
    }
    task.selected.push(gate);
    if (task.selected.length - task.existingCount === task.count) {
      finish(task, task.selected.slice(task.existingCount).map(({ center }) => ({ center, widthMeters: task.widthMeters, direction: task.direction })));
    } else {
      prompt(task);
      draw(task);
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !active) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }, { capture: true });
  cancelButton.addEventListener("click", () => cancel());

  return { pick, cancel };
}
