import { metricRgb, valueRange } from "../depthmapx/dxf.js";

const PREFIX = "cadcraft-syntax-";
const METRICS = {
  integration: "角度整合度", choice: "角度选择度", nain: "标准化角度整合度（NAIN）", nach: "标准化角度选择度（NACH）",
  connectivity: "可视连通度", meanDepth: "平均视觉深度", stepDepth: "起点视觉步深",
};
const GRAPH_METRICS = {
  connectivity: "连接度", integration: "整合度（HH）", meanDepth: "平均拓扑深度", choice: "拓扑选择度", stepDepth: "起点拓扑步深",
};
const ISOVIST_METRICS = [
  ["area", "可见面积", "平方米"],
  ["perimeter", "可见范围周长", "米"],
  ["farthestDistance", "最远可视距离", "米"],
];
const GUIDES = {
  segments: {
    title: "角度线段分析",
    purpose: "按转向角度分析街段的结构可达性和穿行潜力。适用于街区、历史街巷和城市路网。",
    input: "准备道路中心线，确认图纸单位和跨层交叉。半径沿路网量取。",
    prompt: "用当前 CAD 中「道路中心线」图层做角度线段分析，按沿路网 400 米和 800 米计算，并在图纸上显示归一化角度整合度 NAIN。",
  },
  visibility: {
    title: "可视图分析（VGA）",
    purpose: "比较范围内各个网格点之间的互见关系。适用于展厅、房间、院落或街巷节点的平面视觉分析。",
    input: "准备闭合的分析边界和墙体等遮挡图层，设置网格间距。可输入起点计算视觉步深。",
    prompt: "用当前 CAD 的「分析边界」和「墙体」图层做可视图分析，网格间距 0.5 米，在图纸上显示可视连通度。",
  },
  axial: {
    title: "轴线分析",
    purpose: "通过轴线的相交关系，比较哪条轴线容易从其他轴线到达、哪条承担较多穿行。适用于用轴线表达的街巷、校园或建筑通道。",
    input: "在轴线图层上用直线绘制轴线，按实际通行关系填写跨层断开点。",
    prompt: "用当前 CAD 的「街巷轴线」图层做轴线分析，在图纸上显示连接度，并说明哪些轴线的连接度最高。",
  },
  convex: {
    title: "凸空间分析",
    purpose: "将每个凸空间作为一个节点，分析房间、院落和广场分区之间的连接及到达步数。",
    input: "每个空间用一条闭合凸多段线表示。按公共边连接，或输入门洞坐标来限定哪些空间可相通。",
    prompt: "用当前 CAD 的「凸空间」图层做凸空间分析，按公共边连接，在图纸上显示连接度，并报告彼此不连通的空间组数。",
  },
  isovist: {
    title: "单点视域分析",
    purpose: "从一个观察点计算可见区域的轮廓、面积、周长和最远视距。适用于城门口、巷口转角、入口和广场的定点观察。",
    input: "准备闭合的分析边界和遮挡线，填入位于可观察区域内的图纸坐标。可限制最大视距。",
    prompt: "在当前 CAD 中用「分析边界」与「墙体」图层做单点视域分析，观察点的图纸坐标是（120.5，80），最大视距 60 米，画出可见范围并报告可见面积和最远可视距离。",
  },
};
const FEATURE_LABELS = { segments: "路段", axial: "轴线", convex: "空间", visibility: "网格" };
const MARKS = {
  danglingGaps: { label: "疑似断点", color: "#ffbb59" },
  deadEnds: { label: "度为 1 的端点", color: "#f9e16c" },
  crossings: { label: "平面交叉", color: "#8ed6fd" },
  appliedUnlinks: { label: "已断开的跨层交叉", color: "#d794fc" },
  unmatchedUnlinks: { label: "未匹配的跨层标记", color: "#ff8ca1" },
  appliedPortals: { label: "已连接的门洞", color: "#78dfb0" },
  unmatchedPortals: { label: "未匹配的门洞", color: "#ff8ca1" },
  ambiguousPortals: { label: "连接关系不明确的门洞", color: "#ffbb59" },
};
const NO_RADIUS = "全局";
const formatValue = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 6 });
const formatCoordinate = new Intl.NumberFormat("en", { useGrouping: false, maximumSignificantDigits: 12 });

function prettyPoint(point) {
  return point.map(value => formatCoordinate.format(value)).join(", ");
}

function parsePoint(text) {
  const values = text.trim().split(/[,，\s]+/).map(Number);
  if (values.length !== 2 || !values.every(Number.isFinite)) throw new Error("坐标须为一对数字，例如 120.5, 80。");
  return values;
}

function parsePoints(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(parsePoint);
}

function parseRadii(text) {
  const radii = text.trim().split(/[,，、\s]+/).filter(Boolean).map(value => /^(?:全局|n|global)$/i.test(value) ? null : Number(value));
  if (!radii.length || radii.some(radius => radius !== null && (!Number.isFinite(radius) || radius <= 0))) {
    throw new Error("请输入正数半径或「全局」，例如 800, 2000, 全局。");
  }
  const unique = [...new Set(radii)];
  if (unique.length > 12) throw new Error("一次最多计算 12 个半径。");
  return unique;
}

function makeOption(value, caption = value) {
  const option = document.createElement("option");
  option.value = String(value);
  option.textContent = caption;
  return option;
}

function rangeColor(position, alpha = 1) {
  return `rgba(${metricRgb(position).join(", ")}, ${alpha})`;
}

function radiusLabel(radius) {
  return radius == null ? NO_RADIUS : `${formatValue.format(radius)} 米`;
}

function isLinear(kind) {
  return kind === "segments" || kind === "axial";
}

function resultFeatures(result) {
  if (result.kind === "visibility") return result.cells;
  if (result.kind === "convex") return result.spaces;
  return result.segments;
}

function paintPolygon(context, project, polygon, fill, stroke) {
  context.beginPath();
  context.moveTo(...project(polygon[0]));
  for (let i = 1; i < polygon.length; i++) context.lineTo(...project(polygon[i]));
  context.closePath();
  context.fillStyle = fill;
  context.strokeStyle = stroke;
  context.lineWidth = 1.5;
  context.fill();
  context.stroke();
}

async function copyGuidePrompt(prompt) {
  try {
    await navigator.clipboard.writeText(prompt.value);
    return true;
  } catch {
    prompt.focus();
    prompt.select();
    try { return Boolean(document.execCommand?.("copy")); }
    catch { return false; }
  }
}

function buildGuides(container) {
  return new Map(Object.entries(GUIDES).map(([mode, guide]) => {
    const details = document.createElement("details");
    details.setAttribute("name", "cadcraft-syntax-method-guide");
    const summary = document.createElement("summary");
    summary.textContent = guide.title;
    const body = document.createElement("div");
    body.className = "cadcraft-syntax-guide-body";
    const purpose = document.createElement("p");
    purpose.textContent = guide.purpose;
    const input = document.createElement("p");
    input.textContent = guide.input;
    const prompt = document.createElement("textarea");
    prompt.className = "cadcraft-syntax-guide-prompt";
    prompt.rows = 3;
    prompt.readOnly = true;
    prompt.value = guide.prompt;
    prompt.setAttribute("aria-label", `${guide.title}的示例提示词`);
    const action = document.createElement("div");
    action.className = "cadcraft-syntax-guide-copy";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "mini-button";
    copy.textContent = "复制提示词";
    copy.setAttribute("aria-label", `复制${guide.title}提示词`);
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    copy.addEventListener("click", async () => {
      status.textContent = "";
      if (await copyGuidePrompt(prompt)) {
        status.textContent = "已复制";
        if (document.activeElement === prompt) copy.focus();
      } else status.textContent = "已选中提示词，可用 Ctrl+C 或 ⌘C 复制。";
    });
    action.append(copy, status);
    body.append(purpose, input, prompt, action);
    details.append(summary, body);
    container.append(details);
    return [mode, details];
  }));
}

function csvCell(value) {
  if (value == null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const display = String(value);
  const safe = /^[=+\-@\t\r\n]/.test(display) ? `'${display}` : display;
  return `"${safe.replaceAll('"', '""')}"`;
}

const GRAPH_COLUMNS = ["连接度", "整合度（HH）", "平均拓扑深度", "拓扑选择度", "起点拓扑步深"];
const CSV_COLUMNS = {
  visibility: ["网格 ID", "X", "Y", "可视连通度", "可视整合度", "平均视觉深度", "起点视觉步深"],
  segments: ["路段 ID", "源图元句柄", "起点 X", "起点 Y", "终点 X", "终点 Y", "半径（米）", "角度整合度", "角度选择度", "NAIN", "NACH", "可达路段数", "总角深度", "平均角深度"],
  axial: ["轴线 ID", "源图元句柄", "起点 X", "起点 Y", "终点 X", "终点 Y", ...GRAPH_COLUMNS],
  convex: ["空间 ID", "源图元句柄", "代表点 X", "代表点 Y", "空间轮廓顶点（图纸坐标）", ...GRAPH_COLUMNS],
  isovist: ["轮廓顶点", "X", "Y", "观察点 X", "观察点 Y", ...ISOVIST_METRICS.map(([, label, units]) => `${label}（${units}）`)],
};

function resultRow(kind, item, value, radius) {
  if (kind === "visibility") return [item.id, ...item.point, value.connectivity, value.integration, value.meanDepth, value.stepDepth];
  const handle = item.handles?.join(" ");
  if (kind === "segments") {
    return [item.id, handle, ...item.a, ...item.b, radius ?? NO_RADIUS,
      value.integration, value.choice, value.nain, value.nach, value.reachable, value.totalDepth, value.meanDepth];
  }
  const points = kind === "convex" ? [...item.point, JSON.stringify(item.points)] : [...item.a, ...item.b];
  return [item.id, handle, ...points, value.connectivity, value.integration, value.meanDepth, value.choice, value.stepDepth];
}

function downloadCSV(result) {
  const { kind } = result;
  const rows = [CSV_COLUMNS[kind]];
  if (kind === "isovist") {
    const measures = ISOVIST_METRICS.map(([key]) => result.diagnostics?.[key]);
    result.polygon.forEach((point, i) => rows.push([i + 1, ...point, ...result.origin, ...measures]));
  } else {
    const items = resultFeatures(result);
    for (const analysis of result.results) {
      items.forEach((item, i) => rows.push(resultRow(kind, item, analysis.values[i] || {}, analysis.radius)));
    }
  }
  const csv = rows.map(row => row.map(csvCell).join(",")).join("\r\n");
  const name = (result.metadata?.title || "图纸").replace(/\.(?:dxf|dwg)$/i, "").replace(/[\\/:*?"<>|]/g, "_");
  const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-空间句法.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function createSpaceSyntaxPanel({ onAnalyze, onInspect, onCancel, onExportDxf, getView, onLocate }) {
  const el = id => document.getElementById(`${PREFIX}${id}`);
  const button = document.getElementById("cadcraft-space-syntax");
  const stage = document.getElementById("cadcraft-stage");
  const root = el("panel"), canvas = el("overlay"), context = canvas.getContext("2d");
  const guide = el("guide"), guideButton = el("help");
  const guideSections = buildGuides(guide);
  let ready = false, pending = false, result, drawing, displayed, focus, marks;
  let redrawToken = "", timer, readingView = false, inspection = 0;

  const legendGradient = `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map(position => rangeColor(position)).join(",")})`;

  function setStatus(message = "", error = false) {
    el("status").textContent = message;
    el("status").dataset.error = String(error);
  }

  function repaintAvailability() {
    button.disabled = !ready;
    for (const control of el("form").elements) {
      if (control !== guideButton && !guide.contains(control)) control.disabled = !ready || pending || Boolean(control.closest("[hidden]"));
    }
    el("cancel").hidden = !pending || !onCancel;
    el("cancel").disabled = false;
    const exportable = result?.kind === "isovist" || Number.isFinite(displayed?.min);
    el("dxf").disabled = pending || !ready || !onExportDxf || !exportable;
    el("csv").disabled = pending;
    el("add-unlink").disabled = pending;
    root.setAttribute("aria-busy", String(pending));
  }

  function showGuide(visible) {
    guide.hidden = !visible;
    guideButton.setAttribute("aria-expanded", String(visible));
    if (visible) guideSections.get(el("mode").value).open = true;
  }

  function updateMode() {
    const mode = el("mode").value;
    const linear = isLinear(mode);
    const axial = mode === "axial";
    const isovist = mode === "isovist";
    el("segments-fields").hidden = !linear;
    el("convex-fields").hidden = mode !== "convex";
    el("visibility-fields").hidden = mode !== "visibility" && !isovist;
    el("radii-fields").hidden = axial;
    el("axial-fields").hidden = !axial;
    el("source-label").textContent = axial ? "轴线来源" : "道路中心线";
    const byLayer = el("source").value === "layer";
    el("layer-field").hidden = axial || !byLayer;
    el("axial-layer-field").hidden = !axial || !byLayer;
    el("portals-field").hidden = el("connection-mode").value !== "portals";
    el("grid-field").hidden = isovist;
    el("max-distance-field").hidden = !isovist;
    el("seed-label").textContent = isovist ? "观察点（图纸坐标，必填）" : "视深起点（图纸坐标，可选）";
    el("advanced").hidden = !linear && mode !== "convex";
    el("bounds-field").hidden = !linear;
    el("unlinks-field").hidden = !linear;
    el("review").hidden = mode !== "segments";
    if (!guide.hidden) guideSections.get(mode).open = true;
    repaintAvailability();
  }

  function setDrawing(config = {}) {
    const newDrawing = (config.id ?? config.title) !== (drawing?.id ?? drawing?.title);
    if (newDrawing) {
      el("units").value = "";
      el("unlinks").value = "";
      el("bounds").value = "";
      el("seed").value = "";
      el("axial-seed").value = "";
      el("convex-seed").value = "";
      el("portals").value = "";
      el("connection-mode").value = "shared";
      el("source").value = "layer";
    }
    drawing = config;
    const layers = (config.layers || []).map(layer => typeof layer === "string" ? layer : layer.name).filter(Boolean);
    for (const [control, preferred] of [
      [el("layer"), config.suggestedLayer],
      [el("axial-layer"), config.suggestedAxialLayer ?? layers.find(name => /轴线|axial/i.test(name))],
      [el("convex-layer"), layers.find(name => /凸空间|convex/i.test(name))],
      [el("boundary"), layers.find(name => /边界|轮廓|boundary|outline/i.test(name))],
    ]) {
      const previous = newDrawing ? null : control.value;
      control.replaceChildren(makeOption("", "选择图层"), ...layers.map(name => makeOption(name)));
      control.value = layers.includes(previous) ? previous : (preferred ?? "");
    }
    const selected = newDrawing ? [] : Array.from(el("obstacles").selectedOptions, option => option.value);
    el("obstacles").replaceChildren(...layers.map(name => {
      const option = makeOption(name);
      option.selected = selected.includes(name);
      return option;
    }));
    const units = config.metersPerUnit;
    el("units").placeholder = Number.isFinite(units) && units > 0 ? String(units) : "米填 1，毫米填 0.001";
    el("units-hint").textContent = units > 0
      ? `图纸单位${config.unitsLabel ? `为${config.unitsLabel}` : `换算为 ${units} 米`}，可在此覆盖。`
      : "图纸未声明可用单位，请填写每个图纸单位对应的米数。";
    el("source").options[1].textContent = Number.isInteger(config.selectedCount)
      ? `使用所选图元（${config.selectedCount}）` : "使用所选图元";
    updateMode();
  }

  async function refresh() {
    if (!ready || !onInspect) return;
    const requestId = ++inspection;
    try {
      const config = await onInspect();
      if (requestId === inspection && ready && config) setDrawing(config);
    } catch (error) {
      if (requestId === inspection && ready && !result) setStatus(error.message || "无法读取当前图纸。", true);
    }
  }

  function readForm(reviewOnly) {
    const mode = el("mode").value;
    const metersPerUnit = el("units").value === "" ? undefined : el("units").valueAsNumber;
    if (metersPerUnit !== undefined && !(Number.isFinite(metersPerUnit) && metersPerUnit > 0)) throw new Error("请填写大于零的图纸单位换算值。");
    const seedFrom = id => el(id).value.trim() ? parsePoint(el(id).value) : undefined;
    if (mode === "visibility" || mode === "isovist") {
      const boundaryLayer = el("boundary").value;
      if (!boundaryLayer) throw new Error("请选择分析边界图层。");
      const input = { mode, boundaryLayer, metersPerUnit, seed: seedFrom("seed"),
        obstacleLayers: Array.from(el("obstacles").selectedOptions, option => option.value) };
      if (mode === "isovist") {
        if (!input.seed) throw new Error("请输入观察点的图纸坐标。");
        const distance = el("max-distance");
        if (distance.value) {
          if (!(Number.isFinite(distance.valueAsNumber) && distance.valueAsNumber > 0)) throw new Error("最大视距须大于零。");
          input.maxDistance = distance.valueAsNumber;
        }
        return input;
      }
      const gridSize = el("grid").valueAsNumber;
      if (!(Number.isFinite(gridSize) && gridSize > 0)) throw new Error("网格间距须大于零。");
      return { ...input, gridSize };
    }
    const tolerance = el("tolerance").value === "" ? undefined : el("tolerance").valueAsNumber;
    if (tolerance !== undefined && !(Number.isFinite(tolerance) && tolerance > 0)) throw new Error("连接容差须为正数。");
    if (mode === "convex") {
      const boundaryLayer = el("convex-layer").value;
      if (!boundaryLayer) throw new Error("请选择凸空间图层。");
      const connectionMode = el("connection-mode").value;
      const portals = connectionMode === "portals" ? parsePoints(el("portals").value) : undefined;
      return { mode, boundaryLayer, connectionMode, portals, metersPerUnit, tolerance, seed: seedFrom("convex-seed") };
    }
    const source = el("source").value;
    const layer = source === "layer" ? el(mode === "axial" ? "axial-layer" : "layer").value : undefined;
    if (source === "layer" && !layer) throw new Error(mode === "axial" ? "请选择轴线图层。" : "请选择道路中心线图层。");
    const bounds = parsePoints(el("bounds").value);
    if (bounds.length && bounds.length !== 2) throw new Error("分析范围需要两行对角点坐标。");
    const input = { mode, source, layer, metersPerUnit, tolerance, unlinks: parsePoints(el("unlinks").value), bounds: bounds.length ? bounds : undefined };
    if (mode === "axial") return { ...input, seed: seedFrom("axial-seed") };
    return { ...input, radii: reviewOnly ? [null] : parseRadii(el("radii").value), reviewOnly };
  }

  function clearCanvas() {
    redrawToken = "";
    canvas.hidden = true;
  }

  function clearResult() {
    result = displayed = focus = marks = undefined;
    el("result").hidden = true;
    clearCanvas();
    clearInterval(timer);
    timer = undefined;
  }

  function draw(frame) {
    const isovist = result?.kind === "isovist";
    const showPolygon = isovist && el("isovist-show").checked;
    if (!context || !frame || frame.stale || !result ||
        (isovist ? !showPolygon && !focus : !el("colors").checked && !el("markers").checked)) {
      clearCanvas();
      return;
    }
    const view = frame.view;
    const rect = frame.canvasRect;
    if (!Array.isArray(rect) || rect.length !== 4 || !Array.isArray(view?.center) || !(view.height > 0)) {
      clearCanvas();
      return;
    }
    const { clientWidth: width, clientHeight: height } = stage;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const token = JSON.stringify([view.center, view.height, view.twist, rect, width, height, ratio]);
    if (token === redrawToken) return;
    redrawToken = token;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.hidden = false;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const [left, top, viewWidth, viewHeight] = rect;
    const scale = viewHeight / view.height;
    const angle = (view.twist || 0) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const middle = [left + viewWidth / 2, top + viewHeight / 2];
    const project = ([x, y]) => {
      const dx = x - view.center[0], dy = y - view.center[1];
      return [middle[0] + scale * (dx * cos - dy * sin), middle[1] - scale * (dx * sin + dy * cos)];
    };
    context.save();
    context.beginPath();
    context.rect(left, top, viewWidth, viewHeight);
    context.clip();
    if (showPolygon && result.polygon.length >= 3) {
      paintPolygon(context, project, result.polygon, "rgba(59, 188, 205, 0.33)", "#7ee7ef");
    }
    if (displayed && el("colors").checked) {
      const { kind, items, values, min, max } = displayed;
      const shade = value => max > min ? (value - min) / (max - min) : 0.5;
      items.forEach((item, index) => {
        const value = values[index];
        if (!Number.isFinite(value)) return;
        if (kind === "visibility") {
          const point = project(item.point);
          const size = result.cellSize * scale;
          context.fillStyle = rangeColor(shade(value), 0.68);
          context.save();
          context.translate(...point);
          context.rotate(-angle);
          context.fillRect(-size / 2, -size / 2, size, size);
          context.restore();
        } else if (kind === "convex") {
          paintPolygon(context, project, item.points, rangeColor(shade(value), 0.5), rangeColor(shade(value), 0.96));
        } else {
          const start = project(item.a), end = project(item.b);
          context.strokeStyle = rangeColor(shade(value), 0.94);
          context.lineWidth = 3;
          context.lineCap = "round";
          context.beginPath();
          context.moveTo(...start);
          context.lineTo(...end);
          context.stroke();
        }
      });
    }
    if (marks && el("markers").checked) {
      for (const [kind, mark] of Object.entries(MARKS)) {
        const points = marks[kind] || [];
        if (kind === "crossings" && el("mark-kind").value !== kind) continue;
        context.fillStyle = mark.color;
        context.beginPath();
        for (const point of points) {
          const [x, y] = project(point);
          context.moveTo(x + 3, y);
          context.arc(x, y, 3, 0, 2 * Math.PI);
        }
        context.fill();
      }
      context.strokeStyle = MARKS.danglingGaps.color;
      context.lineWidth = 2;
      context.beginPath();
      for (const { a, b } of result.diagnostics?.danglingGaps || []) {
        context.moveTo(...project(a));
        context.lineTo(...project(b));
      }
      context.stroke();
    }
    const highlight = focus || (showPolygon ? result.origin : result.seedPoint);
    if (Array.isArray(highlight)) {
      const [x, y] = project(highlight);
      context.strokeStyle = "white";
      context.lineWidth = 2;
      context.beginPath();
      context.arc(x, y, 8, 0, 2 * Math.PI);
      context.stroke();
    }
    context.restore();
  }

  async function readView() {
    if (readingView || !ready || !result || !stage.getClientRects().length) return;
    readingView = true;
    const current = result;
    try {
      const frame = await getView();
      if (current === result) draw(frame);
    } catch { clearCanvas(); }
    finally { readingView = false; }
  }

  function repaint() {
    redrawToken = "";
    void readView();
  }

  function find(point) {
    focus = point;
    if (point) void Promise.resolve().then(() => onLocate?.(point)).then(repaint, error => setStatus(error.message, true));
    repaint();
  }

  function syncDisplay() {
    const analysis = result?.results?.[Number(el("result-radius").value)];
    const metric = el("metric").value;
    if (!analysis || !metric) return;
    const { kind } = result;
    const items = resultFeatures(result);
    const values = analysis.values.map(value => value?.[metric]);
    const [min, max] = valueRange(values);
    const ranking = [];
    values.forEach((value, index) => {
      if (!Number.isFinite(value)) return;
      if (ranking.length === 3 && ranking.at(-1).value >= value) return;
      ranking.push({ index, value });
      ranking.sort((a, b) => b.value - a.value);
      if (ranking.length > 3) ranking.pop();
    });
    displayed = { kind, radius: analysis.radius, metric, items, values, min, max };
    el("colorscale").style.background = max > min ? legendGradient : Number.isFinite(min) ? rangeColor(0.5) : "#e3e8ee";
    el("legend-min").textContent = Number.isFinite(min) ? formatValue.format(min) : "无可用值";
    el("legend-max").textContent = Number.isFinite(max) ? formatValue.format(max) : "";
    el("ranking").replaceChildren(...ranking.map(({ index, value }) => {
      const item = items[index];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mini-button";
      button.textContent = `定位${FEATURE_LABELS[kind]} ${item.id} · ${formatValue.format(value)}`;
      button.addEventListener("click", () => find(item.point || item.a.map((coordinate, axis) => (coordinate + item.b[axis]) / 2)));
      return button;
    }));
    repaintAvailability();
    repaint();
  }

  function refreshLocationOptions() {
    const kind = el("mark-kind").value;
    const points = marks?.[kind] || [];
    el("mark-point").replaceChildren(makeOption("", "选择坐标"), ...points.slice(0, 500).map((point, i) => makeOption(i, prettyPoint(point))));
    el("mark-point-field").hidden = !points.length;
    el("add-unlink").hidden = true;
    focus = undefined;
    repaint();
  }

  function showTopology() {
    el("diagnostics").hidden = !marks;
    if (!marks) return;
    const {
      componentCount, duplicateSegments, junctionCount, crossingCount, deadEndCount,
      connectionCount, isolatedCount, skippedPaths, duplicateAxes, rejectedPolygons, overlapCount,
    } = result.diagnostics || {};
    const kinds = Object.entries(MARKS).filter(([kind]) => marks[kind]?.length);
    el("markers-field").hidden = !kinds.length;
    const exactCounts = { crossings: crossingCount, deadEnds: deadEndCount };
    const counts = [
      Number.isInteger(componentCount) && `${componentCount} 个连通分量`,
      Number.isInteger(junctionCount) && `${junctionCount} 个路口`,
      duplicateSegments > 0 && `${duplicateSegments} 条重复线已合并`,
      Number.isInteger(connectionCount) && `${connectionCount} 对连接`,
      isolatedCount > 0 && `${isolatedCount} 个孤立单元`,
      skippedPaths > 0 && `跳过 ${skippedPaths} 条不规则轴线`,
      duplicateAxes > 0 && `${duplicateAxes} 条重复轴线已合并`,
      rejectedPolygons > 0 && `跳过 ${rejectedPolygons} 个无效或重复的凸空间`,
      overlapCount > 0 && `${overlapCount} 对空间的内部重叠`,
      kinds.some(([kind]) => exactCounts[kind] > marks[kind].length) && "各类位置最多标记 500 处",
    ].filter(Boolean);
    const legend = kinds.map(([kind, { label, color }]) => {
      const item = document.createElement("span");
      const swatch = document.createElement("i");
      swatch.style.backgroundColor = color;
      swatch.setAttribute("aria-hidden", "true");
      item.append(swatch, `${label} ${exactCounts[kind] ?? marks[kind].length} 处`);
      return item;
    });
    el("topology").replaceChildren(counts.join(" · "), ...legend);
    el("mark-kind").replaceChildren(...kinds.map(([kind, { label }]) => makeOption(kind, label)));
    el("mark-kind-field").hidden = !kinds.length;
    refreshLocationOptions();
  }

  function showIsovist(measures) {
    const pairs = ISOVIST_METRICS.flatMap(([key, label, unit]) => {
      const name = document.createElement("dt");
      name.textContent = label;
      const value = document.createElement("dd");
      value.textContent = Number.isFinite(measures[key]) ? `${formatValue.format(measures[key])} ${unit}` : "—";
      return [name, value];
    });
    const name = document.createElement("dt");
    name.textContent = "观察点";
    const value = document.createElement("dd");
    value.textContent = prettyPoint(result.origin);
    el("isovist-measures").replaceChildren(...pairs, name, value);
  }

  function showResult(output) {
    if (!output) return;
    result = output;
    focus = displayed = undefined;
    const { diagnostics = {}, metadata = {} } = output;
    const { kind } = output;
    const isovist = kind === "isovist";
    const visibility = kind === "visibility";
    if (el("mode").value !== kind) {
      el("mode").value = kind;
      updateMode();
    }
    marks = visibility || isovist ? undefined : Object.fromEntries(Object.keys(MARKS).map(kind => [kind,
      (diagnostics[kind] || []).map(point => point.a ? point.a.map((value, axis) => (value + point.b[axis]) / 2) : point)]));
    const hasMetrics = Boolean(output.results?.length);
    el("result").hidden = false;
    el("values").hidden = !hasMetrics;
    el("isovist-values").hidden = !isovist;
    el("export").hidden = !hasMetrics && !isovist;
    el("result-radius-field").hidden = kind !== "segments";
    if (isovist) showIsovist(diagnostics);
    if (hasMetrics) {
      const metrics = kind === "segments" ? { integration: METRICS.integration, choice: METRICS.choice, nain: METRICS.nain, nach: METRICS.nach }
        : visibility ? { connectivity: METRICS.connectivity, integration: "可视整合度", meanDepth: METRICS.meanDepth, stepDepth: METRICS.stepDepth }
          : GRAPH_METRICS;
      const defaultMetric = metadata.metric || metadata.defaultMetric;
      const available = Object.keys(metrics).filter(metric => metric === defaultMetric ||
        output.results.some(({ values }) => values.some(value => Number.isFinite(value?.[metric]))));
      el("result-radius").replaceChildren(...output.results.map(({ radius }, index) => makeOption(index, radiusLabel(radius))));
      const preferredRadius = output.results.findIndex(({ radius }) => metadata.radius !== undefined && metadata.radius === radius);
      el("result-radius").value = String(Math.max(preferredRadius, 0));
      el("metric").replaceChildren(...available.map(metric => makeOption(metric, metrics[metric])));
      if (available.includes(defaultMetric)) el("metric").value = defaultMetric;
      syncDisplay();
    }
    showTopology();
    const count = isovist ? output.polygon.length : resultFeatures(output).length;
    const skipped = metadata.skippedEntities ?? diagnostics.skippedEntities ?? 0;
    const warnings = Array.isArray(metadata.warnings) ? metadata.warnings : [];
    const detail = [
      skipped > 0 && `跳过 ${skipped} 个图元`,
      visibility && Number.isInteger(diagnostics.componentCount) && `${diagnostics.componentCount} 个可视连通分量`,
      visibility && Number.isInteger(diagnostics.visibilityLinks) && `${diagnostics.visibilityLinks} 对互见网格`,
      ...warnings,
    ].filter(Boolean).join("。 ");
    const units = { visibility: "个可视网格", segments: "条道路分段", axial: "条轴线", convex: "个凸空间", isovist: "个视域轮廓顶点" };
    const message = `${hasMetrics || isovist ? "分析完成" : "检查完成"} · ${count} ${units[kind]}`;
    setStatus(detail ? `${message}。${detail}` : message);
    timer ||= setInterval(readView, 150);
    repaintAvailability();
    repaint();
  }

  async function run(reviewOnly = false) {
    if (!ready || pending) return;
    try {
      const input = readForm(reviewOnly);
      clearResult();
      updateProgress({ message: "正在读取当前图纸…" });
      const output = await onAnalyze(input);
      if (output && output !== result) showResult(output);
    } catch (error) {
      setStatus(error.message || "空间句法分析失败。", true);
    } finally {
      pending = false;
      repaintAvailability();
    }
  }

  function show(visible = true) {
    if (visible === !root.hidden) return;
    root.hidden = !visible;
    button.setAttribute("aria-expanded", String(visible));
    repaintAvailability();
    if (visible) void refresh();
    repaint();
  }

  function updateProgress(progress = {}) {
    pending = true;
    repaintAvailability();
    const percent = Number.isFinite(progress.total) && progress.total > 0 && Number.isFinite(progress.completed)
      ? ` ${Math.min(100, Math.floor(progress.completed / progress.total * 100))}%` : "";
    setStatus(`${progress.message || "正在分析…"}${percent}`);
  }

  function showError(message) {
    pending = false;
    repaintAvailability();
    setStatus(message, true);
  }

  button.addEventListener("click", () => show(root.hidden));
  el("close").addEventListener("click", () => { show(false); button.focus(); });
  el("form").addEventListener("submit", event => { event.preventDefault(); void run(); });
  el("review").addEventListener("click", () => void run(true));
  el("refresh").addEventListener("click", () => void refresh());
  el("cancel").addEventListener("click", () => onCancel?.());
  guideButton.addEventListener("click", () => showGuide(guide.hidden));
  guide.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    showGuide(false);
    guideButton.focus();
  });
  el("mode").addEventListener("change", updateMode);
  el("source").addEventListener("change", updateMode);
  el("connection-mode").addEventListener("change", updateMode);
  for (const id of ["metric", "result-radius"]) el(id).addEventListener("change", syncDisplay);
  for (const id of ["colors", "markers", "isovist-show"]) el(id).addEventListener("change", repaint);
  el("isovist-locate").addEventListener("click", () => find(result?.origin));
  el("mark-kind").addEventListener("change", refreshLocationOptions);
  el("mark-point").addEventListener("change", () => {
    const index = el("mark-point").value;
    const kind = el("mark-kind").value;
    find(index === "" ? undefined : marks[kind]?.[Number(index)]);
    el("add-unlink").hidden = kind !== "crossings" || index === "";
  });
  el("add-unlink").addEventListener("click", () => {
    if (!focus) return;
    const input = el("unlinks");
    const next = prettyPoint(focus);
    const lines = input.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.includes(next)) input.value = [...lines, next].join("\n");
    el("advanced").open = true;
    setStatus("已添加跨层交叉，请重新检查或分析。");
  });
  el("csv").addEventListener("click", () => {
    if (result?.results?.length || result?.kind === "isovist") downloadCSV(result);
  });
  el("dxf").addEventListener("click", async () => {
    const path = el("dxf-path").value.trim();
    if (!path) { setStatus("请输入结果 DXF 的工作区相对路径。", true); el("dxf-path").focus(); return; }
    const output = result?.kind === "isovist" ? { metric: "isovist", radius: null } : displayed;
    if (!output || !onExportDxf) return;
    el("dxf").disabled = true;
    try {
      const { metric, radius } = output;
      const saved = await onExportDxf({ metric, radius, path });
      setStatus(`已保存 ${saved?.path || path}`);
    } catch (error) { setStatus(error.message || "无法保存结果。", true); }
    finally { repaintAvailability(); }
  });

  repaintAvailability();

  return {
    show, toggle: () => show(root.hidden), visible: () => !root.hidden, setDrawing, refresh, showResult(output) {
      pending = false;
      repaintAvailability();
      showResult(output);
    },
    updateProgress, clearResult, showError,
    setReady(value) {
      if (value === ready) return;
      ready = value;
      if (!ready) {
        pending = false;
        inspection++;
        clearResult();
        setStatus();
      } else if (!root.hidden) void refresh();
      repaintAvailability();
    },
  };
}
