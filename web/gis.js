import { calibrateCadMap, cadToGeoJson, lonLatToCad, syntaxToGeoJson } from "./gis-geometry.js";

const INITIAL_CENTER = [116.3905, 39.938];
const INITIAL_ZOOM = 16;
const WEB_MERCATOR = "EPSG:3857";
const WGS84 = "EPSG:4326";
const DRAFT_NAME = "GIS 绘制图层";
const RAMP = ["#4e64cf", "#3484ce", "#1aa6a5", "#6db265", "#d0b444", "#e48b40", "#cd5544", "#b63642"];
const TOOL_HINTS = {
  line: "单击逐点绘制，双击完成线。按 Esc 退出。",
  polygon: "单击逐点绘制，回到首点或双击完成面。按 Esc 退出。",
  modify: "拖动草图顶点调整形状。按 Esc 退出。",
  poi: "按住鼠标左键拖出矩形，松开查询。按 Esc 退出。",
  a: "在地图点击与 CAD 控制点 A 对应的位置。",
  b: "在地图点击与 CAD 控制点 B 对应的位置。",
};
const METRIC_NAMES = {
  integration: "整合度", choice: "选择度", nain: "NAIN", nach: "NACH",
  connectivity: "连接度", meanDepth: "平均深度", stepDepth: "起点步深",
};

function pair(value, label) {
  const tokens = String(value).trim().split(/[\s,，]+/);
  if (tokens.length !== 2 || tokens.some(token => !token || !Number.isFinite(Number(token)))) {
    throw new Error(`请输入${label}的两个坐标，例如 0, 0。`);
  }
  return tokens.map(Number);
}

function option(value, label) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = label;
  return element;
}

function format(value, digits = 3) {
  return Number.isFinite(value) ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: digits }).format(value) : "—";
}

function range(features) {
  let min = Infinity, max = -Infinity;
  for (const feature of features) {
    const value = feature.get("value");
    if (Number.isFinite(value)) { min = Math.min(min, value); max = Math.max(max, value); }
  }
  return { min, max };
}

function download(contents, filename, mime) {
  const url = URL.createObjectURL(new Blob([contents], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function createGisUI({ onReadCad, onReadSyntax, onDemo, onExportCad, queryPoi, saveAmapConfig, onStatus }) {
  const el = id => document.getElementById(`gis-${id}`);
  const root = el("view"), target = el("map");
  let api, map, view, mapReady, sources, layers, formatGeoJson, styles;
  let drawing, calibration, syntax, interaction, poiRequest, activeTool;
  let selectedPoi, generation = 0, drawingBusy = false, syntaxRange;
  let activeBasemap = "osm", amapFrame, amapTimeout, lastAmapView;
  const cadVisibility = new Map();
  const shown = { syntax: true, sketch: true, poi: true };

  function status(message, error = false) {
    el("status").textContent = message;
    el("status").dataset.error = String(error);
    onStatus?.(message, error);
  }

  function tileStatus(message = "") {
    const notice = el("tile-status");
    notice.textContent = message;
    notice.hidden = !message;
  }

  function createView(projection, center, zoom, useAmap) {
    const next = new api.View({
      projection, center, zoom, enableRotation: !useAmap,
      minZoom: useAmap ? 2 : 0, maxZoom: useAmap ? 20 : 23,
    });
    next.on("change:center", () => {
      if (el("basemap").value === "osm") tileStatus();
    });
    return next;
  }

  function setBasemap(provider) {
    const projection = provider === "amap" ? api.AMAP_PROJECTION : WEB_MERCATOR;
    const previous = view.getProjection().getCode();
    if (projection !== previous) {
      setTool(null);
      const center = api.transform(view.getCenter(), previous, projection);
      view.cancelAnimations();
      for (const source of Object.values(sources)) {
        for (const feature of source.getFeatures()) feature.getGeometry().transform(previous, projection);
      }
      view = createView(projection, center, view.getZoom(), provider === "amap");
      map.setView(view);
    }
    activeBasemap = provider;
    target.parentElement.dataset.basemap = provider;
    layers.base.setVisible(provider === "osm");
  }

  function syncAmapView(force = false) {
    if (!amapFrame?.contentWindow) return;
    const center = api.transform(view.getCenter(), view.getProjection(), api.AMAP_PROJECTION);
    // The SDK takes GCJ-02 longitude and latitude as its map center.
    const lonLat = api.toLonLat(center);
    const zoom = Math.max(2, Math.min(20, view.getZoom()));
    const signature = `${lonLat.join(",")},${zoom}`;
    if (!force && signature === lastAmapView) return;
    lastAmapView = signature;
    amapFrame.contentWindow.postMessage({ type: "ccagent:amap:view", center: lonLat, zoom }, location.origin);
  }

  function stopAmap() {
    clearTimeout(amapTimeout);
    amapFrame?.remove();
    amapFrame = null;
    lastAmapView = null;
  }

  function amapFailed(message, unconfigured = false) {
    stopAmap();
    if (activeBasemap === "amap") setBasemap("osm");
    el("amap-status").textContent = message;
    el("amap-retry").hidden = unconfigured;
    if (unconfigured) el("amap-credentials").open = true;
    tileStatus(activeBasemap === "osm" ? "高德地图暂未加载，当前保留 OpenStreetMap 底图。" : "高德地图暂未加载，仍可使用当前图层。");
  }

  function loadAmap() {
    stopAmap();
    if (activeBasemap === "amap") setBasemap("osm");
    el("amap-status").textContent = "正在加载高德地图…";
    el("amap-retry").hidden = true;
    tileStatus("正在加载高德地图…");
    amapFrame = document.createElement("iframe");
    amapFrame.className = "gis-amap-frame";
    amapFrame.title = "高德地图底图";
    amapFrame.setAttribute("aria-hidden", "true");
    amapFrame.tabIndex = -1;
    amapFrame.src = "./gis-amap.html";
    amapFrame.addEventListener("load", () => syncAmapView(true), { once: true });
    target.before(amapFrame);
    amapTimeout = setTimeout(() => amapFailed("高德地图加载超时，请检查网络后重试。"), 28_000);
  }

  window.addEventListener("message", event => {
    if (!amapFrame || event.origin !== location.origin || event.source !== amapFrame.contentWindow) return;
    if (event.data?.type === "ccagent:amap:error") {
      amapFailed(event.data.message || "高德地图加载失败，请检查配置。", event.data.reason === "unconfigured");
    } else if (event.data?.type === "ccagent:amap:ready") {
      clearTimeout(amapTimeout);
      setBasemap("amap");
      syncAmapView(true);
      el("amap-status").textContent = "高德地图已加载。";
      el("amap-credentials").open = false;
      tileStatus();
    }
  });

  function initialize() {
    if (mapReady) return mapReady;
    mapReady = import("./gis-ol.js").then(ol => {
      api = ol;
      const { Map: OlMap, View, TileLayer, VectorLayer, VectorSource, OSM, ScaleLine, GeoJSON,
        Style, Fill, Stroke, CircleStyle, fromLonLat, toLonLat } = ol;
      formatGeoJson = new GeoJSON();
      sources = Object.fromEntries(["cad", "syntax", "sketch", "poi", "box", "control"].map(key => [key, new VectorSource({ wrapX: false })]));
      const solid = (color, width, area) => new Style({ stroke: new Stroke({ color, width }), fill: area ? new Fill({ color: area }) : undefined });
      const dot = (color, radius) => new Style({ image: new CircleStyle({ radius, fill: new Fill({ color }), stroke: new Stroke({ color: "#fff", width: 2 }) }) });
      styles = {
        cad: solid("#0c7589", 2.1), sketch: solid("#2c865a", 2.6, "#3eac733b"),
        poi: dot("#6244b7", 5), poiSelected: dot("#3f207f", 8),
        box: solid("#6244b7", 1.8, "#7858c51d"), control: dot("#126e6d", 7), eye: dot("#b63642", 6),
        result: RAMP.map(color => solid(color, 3.1, `${color}4d`)),
        neutral: solid("#778791", 1.5, "#8a9ca32b"),
      };
      const tiles = new OSM({ maxZoom: 19, wrapX: false });
      tiles.on("tileloaderror", () => {
        if (el("basemap").value === "osm") {
          tileStatus("部分开放底图瓦片未加载，已加载的图层仍可使用。");
        }
      });
      layers = {
        base: new TileLayer({ source: tiles }),
        cad: new VectorLayer({ source: sources.cad, style: feature => cadVisibility.get(feature.get("layer")) === false ? undefined : styles.cad }),
        syntax: new VectorLayer({ source: sources.syntax, style: feature => {
          if (feature.get("role") === "observation-point") return styles.eye;
          if (feature.get("role") === "visibility-area") return styles.result[5];
          const value = feature.get("value");
          if (!Number.isFinite(value)) return styles.neutral;
          const fraction = syntaxRange?.max > syntaxRange?.min ? (value - syntaxRange.min) / (syntaxRange.max - syntaxRange.min) : 0.5;
          return styles.result[Math.min(RAMP.length - 1, Math.max(0, Math.floor(fraction * RAMP.length)))];
        } }),
        sketch: new VectorLayer({ source: sources.sketch, style: styles.sketch }),
        box: new VectorLayer({ source: sources.box, style: styles.box }),
        poi: new VectorLayer({ source: sources.poi, style: feature => feature.getId() === selectedPoi ? styles.poiSelected : styles.poi }),
        control: new VectorLayer({ source: sources.control, style: styles.control }),
      };
      view = createView(WEB_MERCATOR, fromLonLat(INITIAL_CENTER), INITIAL_ZOOM, false);
      map = new OlMap({ target, layers: Object.values(layers), view });
      map.addControl(new ScaleLine({ units: "metric" }));
      map.on("singleclick", event => {
        if (activeTool === "a" || activeTool === "b") {
          el(`map-${activeTool}`).value = toLonLat(event.coordinate, view.getProjection()).map(value => value.toFixed(7)).join(", ");
          const picked = activeTool.toUpperCase();
          setTool(null);
          updateControlMarkers();
          status(`已选取控制点 ${picked}，可对齐 CAD 图层。`);
        } else if (!activeTool) {
          const feature = map.forEachFeatureAtPixel(event.pixel, item => item, { layerFilter: layer => layer === layers.poi, hitTolerance: 4 });
          if (feature) choosePoi(feature.getId(), false);
        }
      });
      map.on("pointermove", event => {
        if (event.dragging) return;
        const [lon, lat] = toLonLat(event.coordinate, view.getProjection());
        el("location").textContent = `WGS 84  ·  ${lon.toFixed(5)}, ${lat.toFixed(5)}`;
      });
      map.on("postrender", () => syncAmapView());
      for (const event of ["addfeature", "removefeature", "clear"]) sources.sketch.on(event, updateLayers);
      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(() => map.updateSize());
        observer.observe(target);
      }
      updateLayers();
      return map;
    }).catch(error => {
      mapReady = null;
      throw error;
    });
    return mapReady;
  }

  function renderCollection(source, collection) {
    const features = formatGeoJson.readFeatures(collection, { dataProjection: WGS84, featureProjection: view.getProjection() });
    source.clear();
    source.addFeatures(features);
    return features;
  }

  function featureCounts() {
    const counts = new Map();
    for (const item of sources?.cad.getFeatures() ?? []) {
      const name = String(item.get("layer") ?? "0");
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  }

  function layerRow(label, kind, isShown, change, count) {
    const row = document.createElement("li");
    const wrapper = document.createElement("label");
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = isShown;
    toggle.addEventListener("change", () => change(toggle.checked));
    const swatch = document.createElement("i");
    swatch.className = "gis-layer-swatch";
    swatch.dataset.layerKind = kind;
    swatch.setAttribute("aria-hidden", "true");
    const title = document.createElement("span");
    title.textContent = `${label}（${count}）`;
    wrapper.append(toggle, swatch, title);
    row.append(wrapper);
    return row;
  }

  function updateLayers() {
    const rows = [];
    for (const [name, count] of featureCounts()) {
      rows.push(layerRow(`CAD · ${name}`, "cad", cadVisibility.get(name) !== false, visible => {
        cadVisibility.set(name, visible);
        layers.cad.changed();
      }, count));
    }
    for (const [kind, title] of [["syntax", "空间句法"], ["sketch", DRAFT_NAME], ["poi", "兴趣点"]]) {
      const count = sources?.[kind].getFeatures().length ?? 0;
      if (!count) continue;
      rows.push(layerRow(title, kind, shown[kind], visible => {
        shown[kind] = visible;
        layers[kind].setVisible(visible);
      }, count));
    }
    el("layer-list").replaceChildren(...rows);
    el("sketch-actions").hidden = !sources?.sketch.getFeatures().length;
    el("download-dxf").disabled = !calibration || !onExportCad;
  }

  function fit(includeQuery = true) {
    if (!map) return;
    const extent = [Infinity, Infinity, -Infinity, -Infinity];
    for (const name of includeQuery ? ["cad", "syntax", "sketch", "poi", "box"] : ["cad", "syntax"]) {
      const values = sources[name].getExtent();
      if (!values || !values.every(Number.isFinite) || !layers[name].getVisible()) continue;
      extent[0] = Math.min(extent[0], values[0]); extent[1] = Math.min(extent[1], values[1]);
      extent[2] = Math.max(extent[2], values[2]); extent[3] = Math.max(extent[3], values[3]);
    }
    map.updateSize();
    if (extent.every(Number.isFinite)) {
      view.fit(extent, { padding: [75, 34, 60, 34], maxZoom: 20 });
    } else {
      view.setCenter(api.fromLonLat(INITIAL_CENTER, view.getProjection()));
      view.setZoom(INITIAL_ZOOM);
    }
  }

  function setTool(next) {
    if (interaction) {
      interaction.abortDrawing?.();
      map.removeInteraction(interaction);
      interaction = null;
    }
    activeTool = next;
    for (const control of root.querySelectorAll("[data-gis-tool]")) {
      control.setAttribute("aria-pressed", String(control.dataset.gisTool === next));
    }
    for (const key of ["a", "b"]) el(`pick-${key}`).setAttribute("aria-pressed", String(next === key));
    el("mode-hint").hidden = !next;
    el("mode-hint").textContent = TOOL_HINTS[next] ?? "";
    target.dataset.mode = next ?? "";
    if (next === "line" || next === "polygon") {
      interaction = new api.Draw({ source: sources.sketch, type: next === "line" ? "LineString" : "Polygon", stopClick: true });
      interaction.on("drawend", event => event.feature.set("layer", DRAFT_NAME));
    } else if (next === "modify") {
      interaction = new api.Modify({ source: sources.sketch });
    } else if (next === "poi") {
      interaction = new api.DragBox({ condition: event => event.originalEvent.button === 0, minArea: 36 });
      interaction.on("boxend", () => {
        const geometry = interaction.getGeometry().clone();
        setTool(null);
        void queryGeometry(geometry);
      });
    }
    if (interaction) map.addInteraction(interaction);
  }

  function pointControl(coord, id) {
    const feature = new api.Feature({ geometry: new api.Point(api.fromLonLat(coord, view.getProjection())), kind: "control" });
    feature.setId(id);
    return feature;
  }

  function updateControlMarkers() {
    if (!sources) return;
    sources.control.clear();
    if (!drawing) return;
    for (const id of ["a", "b"]) {
      try {
        const coord = pair(el(`map-${id}`).value, "地图");
        if (Math.abs(coord[0]) <= 180 && Math.abs(coord[1]) <= 85) sources.control.addFeature(pointControl(coord, id));
      } catch { /* Incomplete control fields do not add markers. */ }
    }
  }

  function clearSyntax() {
    syntax = null;
    sources?.syntax.clear();
    el("syntax-options").hidden = true;
    el("syntax-legend").textContent = "";
    updateLayers();
  }

  function setDrawing(data, controls) {
    if (!data || !Array.isArray(data.paths) || !data.paths.length) throw new Error("当前 CAD 图纸没有可叠加的二维线图元。");
    const same = drawing?.id === data.id;
    drawing = data;
    clearSyntax();
    if (!same || controls) {
      calibration = null;
      sources.cad.clear();
      cadVisibility.clear();
      for (const key of ["cad-a", "cad-b", "map-a", "map-b"]) el(key).value = "";
      el("calibration-mode").value = data.metersPerUnit > 0 ? "locked" : "fit";
      el("meters-unit").value = data.metersPerUnit > 0 ? data.metersPerUnit : "";
      el("calibration-result").textContent = "";
    }
    el("control-fields").disabled = false;
    el("load-syntax").disabled = !calibration;
    const notes = [data.paths.length + " 条图元"];
    if (data.skipped) notes.push(`${data.skipped} 个图元未读取`);
    el("drawing-name").textContent = `${data.title ?? "当前 CAD"} · ${notes.join("，")}`;
    if (controls) {
      for (const [index, key] of ["a", "b"].entries()) {
        el(`cad-${key}`).value = controls.cadPoints[index].join(", ");
        el(`map-${key}`).value = controls.mapPoints[index].join(", ");
      }
      el("meters-unit").value = controls.metersPerUnit ?? data.metersPerUnit ?? "";
      el("calibration-mode").value = controls.mode ?? el("calibration-mode").value;
      applyCalibration();
    } else if (calibration) {
      renderCollection(sources.cad, cadToGeoJson(drawing, calibration));
    }
    updateControlMarkers();
    updateLayers();
  }

  function applyCalibration() {
    if (!drawing) throw new Error("请先读取当前 CAD 图纸。");
    const mode = el("calibration-mode").value;
    const input = el("meters-unit").value;
    if (mode === "locked" && !(Number(input) > 0)) throw new Error("请输入有效的图纸单位比例，例如图纸单位为毫米时填 0.001。");
    const next = calibrateCadMap({
      cadPoints: [pair(el("cad-a").value, "CAD 控制点 A"), pair(el("cad-b").value, "CAD 控制点 B")],
      mapPoints: [pair(el("map-a").value, "地图控制点 A"), pair(el("map-b").value, "地图控制点 B")],
      mode, metersPerUnit: input ? Number(input) : undefined,
    });
    const data = cadToGeoJson(drawing, next);
    calibration = next;
    renderCollection(sources.cad, data);
    updateControlMarkers();
    const details = [`${format(next.metersPerUnit, 8)} 米 / 图纸单位`, `旋转 ${format(next.rotationDegrees)}°`];
    if (mode === "locked") details.push(`控制点 B 偏差 ${format(next.residualMeters)} 米`);
    else {
      details.push("比例由两点拟合");
      if (Number.isFinite(next.scaleErrorPercent)) details.push(`与输入比例相差 ${format(Math.abs(next.scaleErrorPercent))}%`);
    }
    el("calibration-result").textContent = details.join(" · ");
    el("load-syntax").disabled = false;
    if (syntax) renderSyntax();
    updateLayers();
    fit(false);
    status("CAD 图层已对齐。");
  }

  function populateSyntaxOptions() {
    const radii = syntax.results ?? [];
    el("syntax-options").hidden = false;
    el("syntax-metric").parentElement.hidden = !radii.length;
    el("syntax-radius").parentElement.hidden = radii.length < 2;
    el("syntax-radius").replaceChildren(...radii.map((entry, index) =>
      option(String(index), entry.radius == null ? "全局" : `${format(entry.radius)} 米`)));
    updateSyntaxMetrics(syntax.metadata?.metric);
  }

  function updateSyntaxMetrics(preferred) {
    if (!syntax?.results?.length) return;
    const rows = syntax.results[Number(el("syntax-radius").value)]?.values ?? [];
    const keys = Object.keys(METRIC_NAMES).filter(key => rows.some(row => Number.isFinite(row?.[key])));
    el("syntax-metric").replaceChildren(...keys.map(key => option(key, METRIC_NAMES[key])));
    if (keys.includes(preferred)) el("syntax-metric").value = preferred;
  }

  function renderSyntax() {
    const metric = el("syntax-metric").value || undefined;
    const radius = syntax.results?.[Number(el("syntax-radius").value)]?.radius;
    const json = syntaxToGeoJson(syntax, calibration, { metric, radius });
    const features = renderCollection(sources.syntax, json);
    syntaxRange = range(features);
    layers.syntax.changed();
    const { min, max } = syntaxRange;
    el("syntax-legend").textContent = syntax.kind === "isovist"
      ? `可见面积 ${format(syntax.diagnostics?.area)} 平方米`
      : Number.isFinite(min) ? `${METRIC_NAMES[metric] ?? "结果"} · ${format(min)}–${format(max)}（蓝色至红色）` : "此范围内没有可着色的数值。";
    updateLayers();
  }

  function setSyntax(payload) {
    if (!drawing || !calibration) throw new Error("请先对齐 CAD 图层。");
    if (!payload) throw new Error("请先在 CAD 中运行空间句法分析。");
    if (payload.drawingId != null && (payload.drawingId !== drawing.id ||
      (drawing.revision != null && payload.revision != null && drawing.revision !== payload.revision))) {
      throw new Error("分析和地图上的 CAD 图纸版本不同，请重新读取当前 CAD 后再叠加。");
    }
    const result = payload.result ?? payload;
    if (!result?.kind) throw new Error("当前 CAD 暂无可用的空间句法结果。");
    syntax = result;
    shown.syntax = true;
    layers.syntax.setVisible(true);
    populateSyntaxOptions();
    renderSyntax();
  }

  async function loadDrawing(loader, demo = false) {
    if (drawingBusy) return;
    drawingBusy = true;
    const ticket = generation;
    el("demo").disabled = el("load-cad").disabled = true;
    status(demo ? "正在加载街区示例…" : "正在读取 CAD 图层…");
    try {
      await initialize();
      const data = await loader();
      if (ticket !== generation) return;
      if (demo) {
        clearPoi();
        setDrawing(data.drawing, data.controls);
        if (data.syntax) setSyntax(data.syntax);
        status(data.note || "街区示例已对齐。可在地图框选 POI。");
      } else {
        setDrawing(data);
        status(calibration ? "当前 CAD 图层已更新。" : "已读取 CAD 图层。请设置两组对应的控制点。");
      }
    } catch (error) {
      if (ticket === generation) status(error.message, true);
    } finally {
      if (ticket === generation) {
        drawingBusy = false;
        el("demo").disabled = !onDemo;
        el("load-cad").disabled = false;
      }
    }
  }

  function choosePoi(id, move) {
    selectedPoi = id;
    const feature = sources.poi.getFeatureById(id);
    if (!feature) return;
    if (move) {
      view.setCenter(feature.getGeometry().getCoordinates());
      if (view.getZoom() < 18) view.setZoom(18);
    }
    layers.poi.changed();
    for (const button of el("poi-results").querySelectorAll("button")) {
      button.setAttribute("aria-current", String(button.dataset.poi === String(id)));
    }
    status(`${feature.get("name")} · ${feature.get("category")}`);
  }

  function clearPoi() {
    poiRequest?.abort();
    poiRequest = null;
    selectedPoi = null;
    sources?.box.clear();
    sources?.poi.clear();
    el("poi-results").replaceChildren();
    el("poi-summary").textContent = "点击「框选 POI」，在地图拖出一个街区范围。";
    el("clear-poi").hidden = true;
    updateLayers();
  }

  async function queryGeometry(geometry) {
    clearPoi();
    sources.box.addFeature(new api.Feature(geometry));
    const bbox = api.transformExtent(geometry.getExtent(), view.getProjection(), WGS84, 8);
    const controller = new AbortController();
    poiRequest = controller;
    el("clear-poi").hidden = false;
    el("poi-summary").textContent = "正在查询选中范围的开放兴趣点…";
    status("正在查询框选区域…");
    try {
      const response = await queryPoi(bbox, controller.signal);
      if (controller.signal.aborted || poiRequest !== controller) return;
      const rows = [];
      const features = [];
      const ids = new Set();
      for (const item of response.items ?? []) {
        if (!Number.isFinite(item.lon) || !Number.isFinite(item.lat) || Math.abs(item.lon) > 180 || Math.abs(item.lat) > 85) continue;
        const id = String(item.id ?? `${item.lon},${item.lat}`);
        if (ids.has(id)) continue;
        ids.add(id);
        const name = item.name || item.type || "未命名兴趣点";
        const category = item.category || item.type || "兴趣点";
        const feature = new api.Feature({ geometry: new api.Point(api.fromLonLat([item.lon, item.lat], view.getProjection())), name, category });
        feature.setId(id);
        features.push(feature);
        const row = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "gis-point-control";
        button.dataset.poi = id;
        const title = document.createElement("strong");
        title.textContent = name;
        const subtitle = document.createElement("span");
        subtitle.textContent = category;
        button.append(title, subtitle);
        button.addEventListener("click", () => choosePoi(id, true));
        row.append(button);
        rows.push(row);
      }
      sources.poi.addFeatures(features);
      shown.poi = true;
      layers.poi.setVisible(true);
      el("poi-results").replaceChildren(...rows);
      el("poi-summary").textContent = `${features.length} 个兴趣点 · ${response.source || "OpenStreetMap"}${response.truncated ? " · 已达到返回上限" : ""}`;
      updateLayers();
      status(features.length ? "已将兴趣点叠加至地图。" : "此范围内未找到匹配的开放兴趣点。");
    } catch (error) {
      if (!controller.signal.aborted && poiRequest === controller) {
        el("poi-summary").textContent = error.message;
        status(error.message, true);
      }
    } finally {
      if (poiRequest === controller) poiRequest = null;
    }
  }

  function handle(action) {
    return async event => {
      const ticket = generation;
      try {
        await initialize();
        if (ticket === generation) await action(event);
      } catch (error) {
        if (ticket === generation) status(error.message || "GIS 操作失败。", true);
      }
    };
  }

  el("demo").disabled = !onDemo;
  el("demo").addEventListener("click", () => { if (onDemo) void loadDrawing(onDemo, true); });
  el("load-cad").addEventListener("click", () => void loadDrawing(onReadCad));
  el("load-syntax").addEventListener("click", handle(async () => {
    const ticket = generation, sourceDrawing = drawing;
    const result = await onReadSyntax();
    if (ticket !== generation || sourceDrawing !== drawing) return;
    setSyntax(result);
    status("空间句法结果已叠加到当前地图。");
  }));
  el("fit").addEventListener("click", handle(() => fit()));
  for (const button of root.querySelectorAll("[data-gis-tool]")) {
    button.addEventListener("click", handle(() => setTool(activeTool === button.dataset.gisTool ? null : button.dataset.gisTool)));
  }
  for (const key of ["a", "b"]) {
    el(`pick-${key}`).addEventListener("click", handle(() => setTool(activeTool === key ? null : key)));
    el(`map-${key}`).addEventListener("change", updateControlMarkers);
  }
  root.addEventListener("keydown", event => { if (event.key === "Escape" && activeTool) setTool(null); });
  el("basemap").addEventListener("change", handle(() => {
    const provider = el("basemap").value;
    el("amap-options").hidden = provider !== "amap";
    if (provider === "amap") loadAmap();
    else {
      stopAmap();
      setBasemap(provider);
      tileStatus();
    }
  }));
  el("amap-retry").addEventListener("click", handle(loadAmap));
  el("amap-form").addEventListener("submit", async event => {
    event.preventDefault();
    const button = el("amap-save");
    if (button.disabled) return;
    button.disabled = true;
    el("amap-status").textContent = "正在保存高德配置…";
    try {
      await saveAmapConfig({ key: el("amap-key").value.trim(), securityCode: el("amap-secret").value.trim() });
      el("amap-form").reset();
      if (el("basemap").value === "amap") loadAmap();
    } catch (error) {
      el("amap-status").textContent = error.message || "无法保存高德地图配置。";
    } finally {
      button.disabled = false;
    }
  });
  el("calibration").addEventListener("submit", event => {
    event.preventDefault();
    void handle(applyCalibration)();
  });
  el("syntax-metric").addEventListener("change", handle(renderSyntax));
  el("syntax-radius").addEventListener("change", handle(() => {
    updateSyntaxMetrics(el("syntax-metric").value);
    renderSyntax();
  }));
  el("clear-poi").addEventListener("click", clearPoi);
  el("query-view").addEventListener("click", handle(() => {
    setTool(null);
    const [west, south, east, north] = view.calculateExtent(map.getSize());
    return queryGeometry(new api.Polygon([[[west, south], [east, south], [east, north], [west, north], [west, south]]]));
  }));
  el("clear-sketch").addEventListener("click", handle(() => {
    setTool(null);
    sources.sketch.clear();
    status("GIS 草图已清空。");
  }));
  const sketch = () => JSON.parse(formatGeoJson.writeFeatures(sources.sketch.getFeatures(),
    { featureProjection: view.getProjection(), dataProjection: WGS84, decimals: 9 }));
  el("download-sketch").addEventListener("click", handle(() =>
    download(JSON.stringify(sketch()), "gis-drawing.geojson", "application/geo+json")));
  el("download-dxf").addEventListener("click", handle(async () => {
    const aligned = calibration;
    if (!aligned) throw new Error("导出 CAD DXF 前请先完成配准。");
    const dxf = await onExportCad(sketch().features, point => lonLatToCad(point, aligned), aligned.metersPerUnit);
    if (calibration !== aligned) return;
    download(dxf, "gis-drawing.dxf", "application/dxf");
  }));

  return {
    show(visible) {
      root.classList.toggle("hidden", !visible);
      if (visible) {
        void initialize().then(() => map.updateSize()).catch(error => status(error.message || "无法初始化 GIS 平台。", true));
      } else if (map) {
        setTool(null);
        if (poiRequest) {
          poiRequest.abort();
          poiRequest = null;
          el("poi-summary").textContent = "查询已暂停，可重新选择范围。";
        }
      }
    },
    visible() { return !root.classList.contains("hidden"); },
    workspaceChanged() {
      generation++;
      drawingBusy = false;
      drawing = calibration = null;
      cadVisibility.clear();
      clearSyntax();
      clearPoi();
      if (map) {
        setTool(null);
        sources.cad.clear();
        sources.control.clear();
        sources.sketch.clear();
        fit(false);
      }
      el("control-fields").disabled = true;
      el("load-syntax").disabled = true;
      el("load-cad").disabled = false;
      el("demo").disabled = !onDemo;
      el("calibration-result").textContent = "";
      el("drawing-name").textContent = "请先读取当前 CAD，或加载示例。";
      el("location").textContent = "WGS 84";
      updateLayers();
      status("");
    },
  };
}
