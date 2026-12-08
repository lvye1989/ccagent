import { createParkingGatePicker } from "./parking-cad-picker.js";
import { toCenterGate } from "./parking-gate-input.js";

const PREFIX = "cadcraft-parking-";
const VEHICLES = {
  micro: "微型车", small: "小型车", light: "轻型车", mediumBus: "中型客车", mediumTruck: "中型货车", largeBus: "大型客车", largeTruck: "大型货车",
};
const LAYOUT_LABELS = {
  "parallel-single": "平行单排", "parallel-double": "平行双排", "perpendicular-single": "垂直单排",
  "perpendicular-double": "垂直双排", "perpendicular-staggered": "垂直错列", "perpendicular-through": "垂直贯通式",
  "perpendicular-single-forward": "垂直前进停车", "angled-60-single-reverse": "60° 倒车停车",
  "column-bays": "按柱跨排布", "edge-infill": "边界补位", "zoned-mixed": "分区混排", "preserve-existing": "保留现状车位",
};
for (const angle of [30, 45, 60]) {
  LAYOUT_LABELS[`angled-${angle}-single`] = `${angle}° 斜列`;
  LAYOUT_LABELS[`angled-${angle}-herringbone`] = `${angle}° 鱼骨式`;
}
const JURISDICTIONS = {
  CN: "全国通用", national: "全国通用", beijing: "北京", shanghai: "上海", shenzhen: "深圳", hangzhou: "杭州", nanjing: "南京",
  "CN-BJ": "北京", "CN-SH": "上海", "CN-SZ": "深圳", "CN-HZ": "杭州", "CN-NJ": "南京",
};
const MISSING_LABELS = {
  scene: "场景", use: "使用性质", city: "项目城市", boundary: "场地边界", boundaryLayer: "场地边界图层", entrances: "进出口",
  metersPerUnit: "图纸单位", regionClass: "上海公共停车分区", floor: "地下楼层", ramp: "坡道参数",
  rampLayer: "坡道中心线", siteSlopePercent: "场地坡度", accessibleAnchor: "无障碍目的地", evAnchor: "充电优先区",
  housingType: "北京住宅类型", directBuild: "北京直接建设选项", largePublicBuilding: "大型公共建筑配建选项", chargerEquipment: "充电设备尺寸",
};
const STYLES = {
  green: ["绿化", "#64c887", "#2b8d5954"],
  road: ["车道与回车区", "#89a5c1", "#52719040"],
  curb: ["路缘石", "#efa760", "transparent"],
  marking: ["出入方向", "#f3d56c", "transparent"],
  ramp: ["坡道", "#bea9e9", "#9679c345"],
  turn: ["回车区", "#b4a2ed", "#9679c341"],
  turnaround: ["回车区", "#b4a2ed", "#9679c341"],
  stall: ["普通车位", "#85dadc", "#3bb4b228"],
  fixed: ["原位保留", "#ffc674", "#e99d3c34"],
  accessible: ["无障碍", "#73b9ff", "#4d95ed52"],
  evReady: ["充电预留", "#ceabd9", "#9b62ae3e"],
  evDirect: ["充电直接建设", "#c3a5f5", "#9679c345"],
  ev: ["充电", "#70deae", "#43be8b56"],
  charging: ["充电", "#70deae", "#43be8b56"],
  evFast: ["快充", "#ee92cc", "#b6478b52"],
  charger: ["设备", "#f4df83", "#d6ae4660"],
};
const LAYER_FIELDS = {
  boundary: ["boundaryLayer", "当前所选图元"],
  "entrance-layer": ["entranceLayer", "未指定"],
  columns: ["columnLayer", "未指定"],
  grid: ["gridLayer", "未指定"],
  "fixed-layer": ["fixedLayer", "未指定"],
  "green-layer": ["greenLayer", "未指定"],
  "canopy-layer": ["treeCanopyLayer", "未指定"],
  "ramp-layer": ["rampLayer", "未指定"],
  "protected-lane": ["protectedCirculationLayer", "未指定"],
  "special-stall": ["specialStallLayer", "未指定"],
};
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const HANDLE = /^[a-f0-9]{1,16}$/i;
const CHARGING = { 预留: "ready", 实装: "installed", 快充: "fast" };
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

function option(value, text = value) {
  const node = document.createElement("option");
  node.value = String(value);
  node.textContent = text;
  return node;
}

function parseCoordinates(text, expected, description) {
  const values = text.replace(/->|→/g, ",").split(/[,，、\s;；]+/).filter(Boolean);
  const numbers = values.map(Number);
  if (values.length !== expected || !values.every(value => NUMBER.test(value)) || !numbers.every(Number.isFinite)) {
    throw new Error(`${description}须填写${expected}个数字。`);
  }
  return numbers;
}

export function parseEntrances(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
    const directionLabel = /(?:双向|仅进|仅出|入口|出口|both|entry|exit|进|出)$/i.exec(line)?.[0]?.toLowerCase();
    const direction = ["进", "仅进", "入口", "entry"].includes(directionLabel) ? "entry" : ["出", "仅出", "出口", "exit"].includes(directionLabel) ? "exit" : "both";
    const value = (directionLabel ? line.slice(0, -directionLabel.length) : line).trim().replace(/[;；]$/, "").trim();
    const coords = value.replace(/->|→/g, ",").split(/[,，、\s;；]+/).filter(Boolean);
    // Existing drawings and saved inputs can still identify an opening by its two ends.
    if (coords.length === 4 && coords.every(number => NUMBER.test(number))) {
      const [x1, y1, x2, y2] = parseCoordinates(value, 4, `第 ${index + 1} 行出入口`);
      if (x1 === x2 && y1 === y2) throw new Error(`第 ${index + 1} 行的开口净宽须大于零。`);
      return { start: [x1, y1], end: [x2, y2], direction };
    }
    const [x, y, widthMeters] = parseCoordinates(value.replace(/(?:m|米)$/i, ""), 3, `第 ${index + 1} 行的中心 X、Y 和净宽`);
    if (widthMeters <= 0 || widthMeters > 1000) throw new Error(`第 ${index + 1} 行的净宽须大于零且不超过 1000 米。`);
    return { center: [x, y], widthMeters, direction };
  });
}

function formatCenterGates(gates) {
  const labels = { both: "双向", entry: "仅进", exit: "仅出" };
  return gates.map(gate => `${gate.center.join(",")}  ${gate.widthMeters} m  ${labels[gate.direction]}`).join("\n");
}

function parseFixedTags(text) {
  const known = new Set();
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
    const [rawHandle, ...labels] = line.split(/[,，、\s]+/);
    const handle = rawHandle.toUpperCase();
    if (!HANDLE.test(handle) || !labels.length || known.has(handle)) throw new Error(`保留车位属性第 ${index + 1} 行需要唯一的图元句柄和属性。`);
    const tag = { handle };
    for (const label of labels) {
      const vehicle = Object.entries(VEHICLES).find(([id, name]) => label === id || label === name)?.[0];
      if (vehicle && !tag.vehicle) tag.vehicle = vehicle;
      else if (label === "无障碍" && !tag.accessible) tag.accessible = true;
      else if (Object.hasOwn(CHARGING, label) && !tag.charging) tag.charging = CHARGING[label];
      else throw new Error(`保留车位属性第 ${index + 1} 行含未知或重复属性「${label}」。`);
    }
    known.add(handle);
    return tag;
  });
}

function statusText(error, defaultText) {
  return (typeof error === "string" ? error : error?.message) || defaultText;
}

function textItem(value) {
  const li = document.createElement("li");
  li.textContent = value;
  return li;
}

function addMetric(list, label, value, unit = "") {
  if (!Number.isFinite(value)) return;
  const term = document.createElement("dt"), detail = document.createElement("dd");
  term.textContent = label;
  detail.textContent = `${decimal.format(value)}${unit}`;
  list.append(term, detail);
}

function addSource(source) {
  const title = [source.name, source.clause].filter(Boolean).join(" · ");
  const li = textItem(title || source.url || "");
  try {
    const url = new URL(source.url);
    if (!["https:", "http:"].includes(url.protocol)) return li;
    const link = document.createElement("a");
    link.href = url.href;
    link.textContent = title || url.hostname;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    li.replaceChildren(link);
  } catch { /* keep the source title when there is no usable URL */ }
  return li;
}

export function createParkingPanel({ onPreview, onApply, onCancel, onInspect, getView, onInvalidate, onVisibility,
  onReadGateBoundary, getGateView, onCandidateSelect, onDiscard }) {
  const el = id => document.getElementById(`${PREFIX}${id}`);
  const trigger = document.getElementById("cadcraft-parking");
  const stage = document.getElementById("cadcraft-stage");
  const root = el("panel"), form = el("form"), canvas = el("overlay");
  const context = canvas.getContext("2d");
  const picker = createParkingGatePicker({ stage, canvas: el("gate-canvas"), notice: el("gate-notice"),
    status: el("gate-status"), cancelButton: el("gate-cancel"), readBoundary: onReadGateBoundary, getView: getGateView });
  el("layouts").replaceChildren(...Object.entries(LAYOUT_LABELS).map(([id, name]) => option(id, name)));
  const vehicleInputs = new Map(Object.entries(VEHICLES).map(([vehicle, name]) => {
    const label = document.createElement("label"), input = document.createElement("input");
    input.type = "number";
    input.step = "1";
    input.min = "0";
    label.append(name, input);
    el("vehicle-counts").append(label);
    return [vehicle, input];
  }));
  let ready = false, inspecting = 0, drawing, result, selectedId, busy, cancelled = false, applied = false;
  let timer, readingView = false, redrawToken = "";
  let pickedSource;
  let greenChoiceEdited = false;
  el("green").addEventListener("change", () => { greenChoiceEdited = true; });

  function setStatus(message = "", error = false) {
    el("status").textContent = message;
    el("status").dataset.error = String(error);
  }

  function gateSource() {
    const layer = el("boundary").value;
    return JSON.stringify([drawing?.id, layer || (drawing?.selectedHandles ?? []).slice().sort(),
      el("units").valueAsNumber || drawing?.metersPerUnit]);
  }

  function clearChangedPicks() {
    if (pickedSource && pickedSource !== gateSource()) {
      el("entrances").value = "";
      pickedSource = undefined;
      setStatus("边界或图纸单位已更改，请重新点选出入口中心。");
    }
  }

  function candidate() { return result?.candidates?.find(item => item.id === selectedId); }

  function setAvailability() {
    trigger.disabled = !ready;
    root.setAttribute("aria-busy", String(Boolean(busy)));
    for (const input of form.elements) input.disabled = !ready || Boolean(busy) || Boolean(input.closest("[hidden]"));
    if (!onReadGateBoundary || !getGateView) el("gate-pick").disabled = true;
    el("cancel").hidden = busy !== "preview" || !onCancel;
    el("cancel").disabled = cancelled;
    el("apply").disabled = !ready || Boolean(busy) || applied || !candidate();
    el("discard").hidden = !onDiscard || !result?.nativeLayers || applied;
    el("discard").disabled = !ready || Boolean(busy);
    for (const button of el("compare").querySelectorAll("button")) button.disabled = Boolean(busy);
  }

  function syncFields() {
    const scene = el("scene").value;
    const city = el("city").value, use = el("use").value;
    const underground = scene === "underground";
    const outdoor = scene === "outdoor";
    if (!greenChoiceEdited) el("green").checked = outdoor && el("project").value === "new";
    el("region-field").hidden = !(/上海|shanghai/i.test(city) && use === "public");
    el("beijing-fields").hidden = !(/北京|beijing/i.test(city) && use === "residential" && el("project").value === "new");
    el("large-public-field").hidden = !use || ["residential", "fleet", "park"].includes(use);
    el("elevation").hidden = !scene;
    el("underground-fields").hidden = !underground;
    el("ramp-radius-field").hidden = el("ramp-shape").value !== "curved";
    el("green-field").hidden = !outdoor;
    el("curb-field").hidden = !outdoor;
    el("internal-curb-field").hidden = !outdoor;
    el("preference").querySelector('[value="internal-curbs"]').disabled = !outdoor;
    if (!outdoor && el("preference").value === "internal-curbs") el("preference").value = "balanced";
    el("green-size").hidden = !outdoor || !el("green").checked;
    setAvailability();
  }

  function setDrawing(config) {
    const isNew = !drawing || drawing.id !== config.id;
    if (drawing && isNew) picker.cancel("图纸已切换，请重新点选出入口。");
    drawing = config;
    if (isNew) {
      greenChoiceEdited = false;
      pickedSource = undefined;
      for (const id of ["units", "entrances", "curb-radius", "internal-curb-radius", "accessible-anchor", "ev-anchor", "fixed-handles", "fixed-tags"]) el(id).value = "";
    }
    const layers = (config.layers || []).map(layer => typeof layer === "string" ? layer : layer.name).filter(Boolean);
    for (const [id, [key, blank]] of Object.entries(LAYER_FIELDS)) {
      const select = el(id), previous = select.value;
      const placeholder = id === "boundary" && config.selectedCount ? `${blank}（${config.selectedCount}）` : blank;
      select.replaceChildren(option("", placeholder), ...layers.map(name => option(name)));
      select.value = !isNew && (previous === "" || layers.includes(previous)) ? previous : config.suggestions?.[key] ?? "";
    }
    const selected = isNew ? [] : Array.from(el("obstacles").selectedOptions, item => item.value);
    el("obstacles").replaceChildren(...layers.map(name => {
      const item = option(name);
      item.selected = selected.includes(name);
      return item;
    }));
    const units = config.metersPerUnit;
    el("units").placeholder = units > 0 ? String(units) : "毫米图纸填 0.001";
    el("unit-hint").textContent = units > 0 ? `图纸声明每单位 ${units} 米。` : "图纸未声明单位，请填写换算值。";
    clearChangedPicks();
  }

  async function refresh() {
    if (!ready || !onInspect) return;
    const id = ++inspecting;
    try {
      const config = await onInspect();
      if (id === inspecting && ready && config) setDrawing(config);
    } catch (error) {
      if (id === inspecting && ready && !result && !busy) setStatus(statusText(error, "无法读取当前图纸。"), true);
    }
  }

  function readForm() {
    const value = id => el(id).value.trim() || undefined;
    const number = id => value(id) === undefined ? undefined : el(id).valueAsNumber;
    const coordinates = (id, label) => value(id) ? parseCoordinates(value(id), 2, label) : undefined;
    const yesNo = id => value(id) == null ? undefined : value(id) === "yes";
    const selection = id => Array.from(el(id).selectedOptions, item => item.value);
    const counts = Object.fromEntries([...vehicleInputs].filter(([, control]) => control.value !== "").map(([vehicle, control]) => [vehicle, control.valueAsNumber]));
    const underground = value("scene") === "underground";
    const outdoor = value("scene") === "outdoor";
    const entrances = parseEntrances(value("entrances") || "");
    const fixedTags = parseFixedTags(value("fixed-tags") || "");
    const fixedHandles = [...new Set([...(value("fixed-handles") || "").split(/[,，、\s]+/).filter(Boolean).map(handle => handle.toUpperCase()), ...fixedTags.map(tag => tag.handle)])];
    if (fixedHandles.some(handle => !HANDLE.test(handle))) throw new Error("保留车位图元句柄须为十六进制，例如 1A。");
    const layoutIds = selection("layouts");
    const wantsRamp = underground && ["ramp-layer", "ramp-slope", "ramp-width", "ramp-radius", "ramp-buffer"].some(value);
    const ramp = wantsRamp ? {
      slopePercent: number("ramp-slope"), clearWidth: number("ramp-width"),
      minInnerRadius: value("ramp-shape") === "curved" ? number("ramp-radius") : undefined,
      shape: value("ramp-shape"), direction: value("ramp-direction"), clearHeight: number("ramp-height"), bufferLength: number("ramp-buffer"),
    } : undefined;
    if (ramp && (!Number.isFinite(ramp.slopePercent) || !Number.isFinite(ramp.clearWidth))) throw new Error("请输入坡道纵坡和净宽。");
    if (ramp?.shape === "curved" && !Number.isFinite(ramp.minInnerRadius)) throw new Error("请输入曲线坡道内缘半径。");
    const equipment = ["charger-width", "charger-depth", "charger-clearance"].map(number);
    const chargerEquipment = equipment.some(Number.isFinite) ? { width: equipment[0], depth: equipment[1], clearOperatingDepth: equipment[2] } : undefined;
    if (chargerEquipment && (!Number.isFinite(chargerEquipment.width) || !Number.isFinite(chargerEquipment.depth))) throw new Error("请输入充电设备宽度和深度。");
    return {
      scene: value("scene"), project: value("project"), city: value("city"), use: value("use"),
      regionClass: el("region-field").hidden || !value("region") ? undefined : Number(value("region")),
      housingType: el("beijing-fields").hidden ? undefined : value("housing"), directBuild: el("beijing-fields").hidden ? undefined : yesNo("direct-build"),
      largePublicBuilding: el("large-public-field").hidden ? undefined : yesNo("large-public"),
      boundaryLayer: value("boundary"), entranceLayer: value("entrance-layer"), entranceDirection: value("entrance-direction"),
      entrances: entrances.length ? entrances : undefined,
      entranceCurbRadius: outdoor ? number("curb-radius") : undefined,
      internalCurbRadius: outdoor ? number("internal-curb-radius") : undefined,
      columnLayer: value("columns"), gridLayer: value("grid"), fixedLayer: value("fixed-layer"), fixedHandles: fixedHandles.length ? fixedHandles : undefined,
      fixedTags: fixedTags.length ? fixedTags : undefined,
      protectedCirculationLayer: value("protected-lane"), specialStallLayer: value("special-stall"), specialVehicleName: value("special-vehicle"),
      greenLayer: value("green-layer"), treeCanopyLayer: outdoor ? value("canopy-layer") : undefined, obstacleLayers: selection("obstacles"),
      rampLayer: underground ? value("ramp-layer") : undefined, floor: underground ? number("floor") : undefined, ramp,
      clearHeight: underground ? number("ramp-height") : undefined,
      siteSlopePercent: number("slope"), metersPerUnit: number("units"), total: number("total"),
      vehicleCounts: Object.keys(counts).length ? counts : undefined,
      accessible: number("accessible"), evInstalled: number("ev-installed"), evReady: number("ev-ready"), evFast: number("ev-fast"), chargerEquipment,
      greenery: outdoor && el("green").checked, greenWidth: outdoor && el("green").checked ? number("green-width") : undefined,
      greenArea: outdoor && el("green").checked ? number("green-area") : undefined, layoutIds: layoutIds.length ? layoutIds : undefined,
      preference: value("preference"), accessibleAnchor: coordinates("accessible-anchor", "无障碍目的地坐标"), evAnchor: coordinates("ev-anchor", "充电优先区坐标"),
    };
  }

  function clearCanvas() {
    redrawToken = "";
    canvas.hidden = true;
  }

  function draw(current, frame) {
    const rect = frame?.canvasRect, view = frame?.view;
    const { clientWidth: width, clientHeight: height } = stage;
    if (!context || !width || !height || !Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite) ||
        !Array.isArray(view?.center) || !view.center.every(Number.isFinite) || !(view.height > 0) || !(rect[3] > 0)) {
      clearCanvas();
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    const token = JSON.stringify([current.id, view.center, view.height, view.twist, rect, width, height, ratio]);
    if (token === redrawToken) return;
    redrawToken = token;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.hidden = false;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const [left, top, viewWidth, viewHeight] = rect;
    const scale = viewHeight / view.height;
    const angle = (view.twist || 0) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const offsetX = left + viewWidth / 2, offsetY = top + viewHeight / 2;
    const project = ([x, y]) => {
      const dx = x - view.center[0], dy = y - view.center[1];
      return [offsetX + scale * (dx * cos - dy * sin), offsetY - scale * (dx * sin + dy * cos)];
    };
    context.save();
    context.beginPath();
    context.rect(left, top, viewWidth, viewHeight);
    context.clip();
    for (const { kind, polygon: outer, holes, strokes } of current.features || []) {
      if (!Object.hasOwn(STYLES, kind)) continue;
      const [, color, fill] = STYLES[kind];
      context.beginPath();
      for (const polygon of [outer, ...(holes ?? [])]) {
        if (!polygon || polygon.length < 3) continue;
        context.moveTo(...project(polygon[0]));
        for (let index = 1; index < polygon.length; index++) context.lineTo(...project(polygon[index]));
        context.closePath();
      }
      context.fillStyle = fill;
      context.strokeStyle = color;
      context.lineWidth = kind === "fixed" ? 1.6 : 1.1;
      context.fill("evenodd");
      if (strokes) {
        context.beginPath();
        for (const segment of strokes) {
          if (segment.center) {
            const [x, y] = project(segment.center), radius = segment.radius * scale;
            const start = -angle - segment.startAngle * Math.PI / 180, end = -angle - segment.endAngle * Math.PI / 180;
            context.moveTo(x + radius * Math.cos(start), y + radius * Math.sin(start));
            context.arc(x, y, radius, start, end, true);
          } else {
            context.moveTo(...project(segment.from));
            context.lineTo(...project(segment.to));
          }
        }
      }
      context.stroke();
    }
    context.restore();
  }

  async function repaint() {
    const current = candidate();
    if (root.hidden || !current || applied || result?.nativeLayers || !el("overlay-enabled").checked) {
      clearCanvas();
      return;
    }
    if (readingView) return;
    readingView = true;
    try {
      const frame = await getView?.();
      if (current === candidate() && !root.hidden && !applied && el("overlay-enabled").checked) draw(current, frame);
    } catch { clearCanvas(); }
    finally { readingView = false; }
  }

  function syncTimer() {
    const run = !root.hidden && Boolean(candidate()) && !applied && !result?.nativeLayers && el("overlay-enabled").checked;
    if (run && timer === undefined) timer = setInterval(() => void repaint(), 125);
    if (!run && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    void repaint();
  }

  function show(visible = true) {
    if (visible === !root.hidden) return;
    root.hidden = !visible;
    if (!visible) picker.cancel();
    trigger.setAttribute("aria-expanded", String(visible));
    setAvailability();
    onVisibility?.(visible);
    if (visible) void refresh();
    syncTimer();
  }

  function select(id) {
    selectedId = id;
    const current = candidate();
    const metrics = current?.metrics || {};
    const measures = el("metrics");
    measures.replaceChildren();
    addMetric(measures, "总车位", metrics.total, " 位");
    addMetric(measures, "新增车位", metrics.newCount, " 位");
    addMetric(measures, "原位保留", metrics.retainedCount, " 位");
    for (const [vehicle, count] of Object.entries(metrics.byVehicle || {})) addMetric(measures, VEHICLES[vehicle] || vehicle, count, " 位");
    addMetric(measures, "无障碍位", metrics.accessible, " 位");
    addMetric(measures, "实装充电位", metrics.evInstalled, " 位");
    addMetric(measures, "具备或预留充电位", metrics.evReady, " 位");
    addMetric(measures, "快充位", metrics.evFast, " 位");
    addMetric(measures, "直接建设车位", metrics.evDirectBuild, " 位");
    addMetric(measures, "绿化面积", metrics.greenArea, " ㎡");
    if (current?.perimeterGreenBelt) {
      addMetric(measures, "周界绿带向内偏移", current.perimeterGreenBelt.width, " 米");
      if (Math.abs(metrics.greenArea - current.perimeterGreenBelt.netArea) > .01)
        addMetric(measures, "其中新增周界绿带", current.perimeterGreenBelt.netArea, " ㎡");
    }
    if (Number.isFinite(metrics.canopyRatio)) addMetric(measures, "树冠覆盖估算", metrics.canopyRatio * 100, "%");
    addMetric(measures, "行车距离", metrics.routeLength, " 米");
    addMetric(measures, "最窄车道", metrics.minAisleWidth, " 米");
    const fillets = current?.interiorFillets;
    if (fillets) {
      addMetric(measures, "场内交接处已倒圆", fillets.junctions, " 处");
      addMetric(measures, "车道尽端已倒圆", fillets.ends, " 处");
      if (fillets.unresolved) addMetric(measures, "受限转角待复核", fillets.unresolved, " 处");
    }
    if (result?.requestedTotal != null) addMetric(measures, "距目标还差", metrics.shortfall?.total ?? 0, " 位");
    const missing = (result?.missing || []).map(item => MISSING_LABELS[item] || item);
    const messages = [...(result?.diagnostics || []), ...(current?.diagnostics || [])]
      .map(item => typeof item === "string" ? item : item?.message).filter(Boolean);
    el("diagnostics").replaceChildren(...(missing.length ? [textItem(`待补充：${missing.join("、")}`)] : []), ...[...new Set(messages)].map(textItem));

    const labels = new Set();
    const kinds = new Set((current?.features || []).map(feature => feature.kind));
    const legend = el("legend");
    legend.replaceChildren();
    for (const [kind, [label, color]] of Object.entries(STYLES)) {
      if (!kinds.has(kind) || labels.has(label)) continue;
      labels.add(label);
      const item = textItem(label), swatch = document.createElement("i");
      swatch.style.setProperty("--parking-swatch", color);
      item.prepend(swatch);
      legend.append(item);
    }

    for (const button of el("compare").querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.id === id));
    el("apply").hidden = !current;
    el("apply").textContent = result?.nativeLayers ? "应用方案并按类型分层" : "应用所选方案";
    el("overlay-setting").hidden = !current || Boolean(result?.nativeLayers);
    setAvailability();
    clearCanvas();
    syncTimer();
  }

  async function selectPreview(id) {
    if (busy || id === selectedId) return;
    const choosingFrom = result;
    if (!choosingFrom?.nativeLayers || !onCandidateSelect) return select(id);
    busy = "selection";
    setAvailability();
    try {
      await onCandidateSelect(id);
      if (result === choosingFrom) select(id);
    } catch (error) { if (result === choosingFrom) showError(error); }
    finally {
      if (busy === "selection") busy = undefined;
      setAvailability();
    }
  }

  function setResult(output) {
    result = output;
    busy = undefined;
    applied = cancelled = false;
    show();
    const candidates = output?.candidates || [];
    const recommended = candidates.find(item => item.id === output.recommendedId);
    const choices = candidates.map((item, index) => {
      const button = document.createElement("button"), heading = document.createElement("strong"), detail = document.createElement("span");
      button.type = "button";
      button.className = "cadcraft-parking-choice";
      button.dataset.id = item.id;
      heading.textContent = `方案 ${index + 1}${item === recommended ? " · 推荐" : ""}`;
      const layouts = (item.layoutIds || []).map(layout => (LAYOUT_LABELS[layout] || layout)
        + (item.layoutCounts?.[layout] ? ` ${item.layoutCounts[layout]} 位` : ""));
      const comparable = [Number.isFinite(item.metrics?.total) && `${decimal.format(item.metrics.total)} 位`,
        Number.isFinite(item.metrics?.greenArea) && `${decimal.format(item.metrics.greenArea)} ㎡绿化`,
        Number.isFinite(item.metrics?.routeLength) && `${decimal.format(item.metrics.routeLength)} 米行车`, ...layouts];
      detail.textContent = comparable.filter(Boolean).join(" · ");
      button.append(heading, detail);
      button.addEventListener("click", () => void selectPreview(item.id));
      return button;
    });
    el("compare").replaceChildren(...choices);
    const ranking = { local: "本地校验排序", jev: "Jev 综合比较" }[output?.recommendation] || output?.recommendation;
    el("recommendation").textContent = recommended ? [`推荐方案 ${candidates.indexOf(recommended) + 1}`, ranking].filter(Boolean).join(" · ") : "";
    const missing = (output?.missing || []).map(item => MISSING_LABELS[item] || item);
    const review = output?.engineeringReview || [];
    el("review").hidden = !review.length;
    el("review-items").replaceChildren(...review.map(item => textItem(`${item.title} · ${item.missingInputs.length
      ? "待补 " + item.missingInputs.map(field => field.label).join("、") : "资料已提供，待专业复核"}`)));
    const rules = output?.rules;
    el("rules").hidden = !rules;
    const jurisdiction = JURISDICTIONS[rules?.jurisdiction] || rules?.jurisdiction;
    el("rule-heading").textContent = ["采用的规则", jurisdiction, rules?.version].filter(Boolean).join(" · ");
    el("sources").replaceChildren(...(rules?.sources || []).map(addSource));
    el("result").hidden = false;
    select((recommended || candidates[0])?.id);
    setStatus(candidates.length ? `已生成 ${candidates.length} 个方案。` : missing.length ? `待补充：${missing.join("、")}。` : "当前条件下没有可应用的方案。", !candidates.length);
  }

  function clearResult(message) {
    result = selectedId = undefined;
    applied = false;
    el("result").hidden = true;
    setAvailability();
    syncTimer();
    if (message) setStatus(message, true);
  }

  function showError(error) {
    busy = undefined;
    setAvailability();
    setStatus(statusText(error, "停车排布失败。"), true);
  }

  function updateProgress(progress) {
    busy = "preview";
    setAvailability();
    const message = typeof progress === "string" ? progress : progress?.message;
    const percent = progress?.total > 0 && Number.isFinite(progress.completed) ? ` ${Math.min(100, Math.floor(progress.completed / progress.total * 100))}%` : "";
    setStatus(`${message || "正在计算停车排布…"}${percent}`);
  }

  function invalidate() {
    if (!result) return;
    onInvalidate?.();
    clearResult();
    setStatus("排布条件已更新，请重新预览。");
  }

  async function lockSelection() {
    try {
      const selected = (await onInspect())?.selectedHandles || [];
      if (!selected.length) throw new Error("请先在画布选中现状停车位轮廓。");
      const existing = el("fixed-handles").value.split(/[,，、\s]+/).filter(Boolean);
      el("fixed-handles").value = [...new Set([...existing, ...selected])].join(" ");
      invalidate();
      setStatus(`已选取 ${selected.length} 个保留图元。`);
    } catch (error) { setStatus(statusText(error, "无法读取当前所选图元。"), true); }
  }

  async function pickGates(options = {}) {
    if (!ready || busy) throw new Error("请等待 CAD 画布就绪，再点选出入口。");
    busy = "gate-pick";
    setAvailability();
    try { return await picker.pick(options); }
    finally {
      if (busy === "gate-pick") busy = undefined;
      setAvailability();
    }
  }

  async function pickFromForm() {
    try {
      const field = el("entrances");
      const metersPerUnit = el("units").valueAsNumber || drawing?.metersPerUnit;
      const existing = parseEntrances(field.value).map(gate => toCenterGate(gate, metersPerUnit));
      const count = el("gate-count").valueAsNumber;
      if (existing.length + count > 24) throw new Error("最多可指定 24 个出入口。");
      const source = gateSource();
      const gates = await pickGates({ boundaryLayer: el("boundary").value || undefined,
        metersPerUnit, existing, count, widthMeters: el("gate-width").valueAsNumber, direction: el("gate-role").value });
      if (source !== gateSource()) throw new Error("边界或图纸单位已更改，请重新点选出入口中心。");
      field.value = formatCenterGates([...existing, ...gates]);
      pickedSource = source;
      invalidate();
      setStatus(`已添加 ${gates.length} 个出入口。`);
    } catch (error) { setStatus(statusText(error, "无法点选出入口。"), error.name !== "AbortError"); }
  }

  trigger.addEventListener("click", () => show(root.hidden));
  el("close").addEventListener("click", () => { show(false); trigger.focus(); });
  el("reload").addEventListener("click", () => void refresh());
  el("lock-selection").addEventListener("click", () => void lockSelection());
  el("gate-pick").addEventListener("click", () => void pickFromForm());
  el("overlay-enabled").addEventListener("change", syncTimer);
  el("cancel").addEventListener("click", () => {
    cancelled = true;
    setAvailability();
    onCancel?.();
  });
  form.addEventListener("input", event => {
    if (event.target === el("entrances")) pickedSource = undefined;
    syncFields();
    invalidate();
    clearChangedPicks();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!ready || busy) return;
    try {
      const options = readForm();
      clearResult();
      cancelled = false;
      updateProgress("正在读取场地并生成候选…");
      await onPreview(options);
    } catch (error) { showError(error); }
    finally { busy = undefined; setAvailability(); }
  });
  el("apply").addEventListener("click", async () => {
    const id = candidate()?.id;
    if (!ready || busy || applied || !id || !result?.planId) return;
    busy = "apply";
    setAvailability();
    setStatus("正在写入当前图纸…");
    try {
      const output = await onApply({ planId: result.planId, candidateId: id });
      applied = true;
      setStatus(Number.isFinite(output?.count) ? `已应用到图纸，共写入 ${output.count} 个图元。` : "方案已应用到图纸。");
      syncTimer();
    } catch (error) { showError(error); }
    finally { busy = undefined; setAvailability(); }
  });
  el("discard").addEventListener("click", async () => {
    const current = result;
    if (!ready || busy || applied || !current?.nativeLayers || !onDiscard) return;
    busy = "discard";
    setAvailability();
    try {
      await onDiscard();
      if (result === current) clearResult();
      setStatus("已取消方案预览。");
    } catch (error) { showError(error); }
    finally { if (busy === "discard") busy = undefined; setAvailability(); }
  });

  syncFields();
  return {
    show, visible: () => !root.hidden, refresh, setResult, clearResult, showError, updateProgress,
    pickGates, cancelGatePick: picker.cancel,
    setReady(value) {
      if (ready === value) return;
      ready = value;
      if (!ready) {
        picker.cancel();
        inspecting++;
        busy = undefined;
        clearResult();
        setStatus();
      } else if (!root.hidden) void refresh();
      setAvailability();
    },
  };
}
