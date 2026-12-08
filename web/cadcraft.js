import { createSpaceSyntaxPanel } from "./space-syntax.js";
import { createParkingRuntime } from "./parking-cad-runtime.js";
import { cadPath, cadUnits, clipPaths, scalePoint } from "../depthmapx/cad-geometry.js";

const MAX_BYTES = 32 * 1024 * 1024;
const DRAWING = /\.(?:dxf|dwg)$/i;
// CADCraft's page API releases unanswered commands after 30 seconds.
const CONTROL_TIMEOUT_MS = 30_000;
const ROAD_LAYER = /道路中心|路网|road.*cent(?:er|re)|(?:^|[_ -])(?:roads?|streets?|cent(?:er|re)lines?)(?:$|[_ -])/i;
const AXIAL_LAYER = /轴线|(?:^|[_ -])(?:axial|axes)(?:$|[_ -])/i;
const MAX_GEOMETRY_EDGES = 30_000;
const GRAPH_METRICS = ["connectivity", "integration", "meanDepth", "stepDepth", "choice"];
const MODE_METRICS = {
  segments: ["integration", "choice", "nain", "nach"],
  visibility: ["connectivity", "integration", "meanDepth", "stepDepth"],
  axial: GRAPH_METRICS,
  convex: GRAPH_METRICS,
  isovist: ["isovist"],
};

function runSyntaxWorker(kind, input, signal, progress) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../depthmapx/worker.js", import.meta.url), { type: "module" });
    function finish(error, value) {
      signal.removeEventListener("abort", abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(value);
    }
    function abort() {
      finish(signal.reason instanceof Error ? signal.reason : new Error("空间句法分析已取消。"));
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = () => finish(new Error("无法载入空间句法计算模块。"));
    worker.onmessageerror = () => finish(new Error("无法读取空间句法计算结果。"));
    worker.onmessage = ({ data }) => {
      if (data.progress) progress?.(data.progress);
      else if (data.error) finish(new Error(data.error));
      else finish(null, data.result);
    };
    try { worker.postMessage({ kind, input }); }
    catch (error) { finish(error); }
  });
}

function displaySyntaxResult(result, metersPerUnit, metadata) {
  const drawingPoint = point => scalePoint(point, 1 / metersPerUnit);
  const kind = result.kind ?? "segments";
  const diagnostics = { ...result.diagnostics };
  for (const key of ["crossings", "deadEnds", "appliedUnlinks", "unmatchedUnlinks",
    "appliedPortals", "unmatchedPortals", "ambiguousPortals"]) {
    if (Array.isArray(diagnostics[key])) diagnostics[key] = diagnostics[key].map(drawingPoint);
  }
  if (diagnostics.danglingGaps) diagnostics.danglingGaps = diagnostics.danglingGaps
    .map(gap => ({ ...gap, a: drawingPoint(gap.a), b: drawingPoint(gap.b) }));
  const mapped = { ...result, kind, metadata, diagnostics };
  if (result.seedPoint) mapped.seedPoint = drawingPoint(result.seedPoint);
  if (kind === "isovist") {
    mapped.origin = drawingPoint(result.origin);
    mapped.polygon = result.polygon.map(drawingPoint);
  } else if (kind === "visibility") {
    mapped.cellSize = result.cellSize / metersPerUnit;
    mapped.cells = result.cells.map(cell => ({ ...cell, point: drawingPoint(cell.point) }));
  } else if (kind === "convex") {
    mapped.spaces = result.spaces.map(space => ({
      ...space, point: drawingPoint(space.point), points: space.points.map(drawingPoint),
    }));
  } else {
    mapped.segments = result.segments.map(segment => ({ ...segment, a: drawingPoint(segment.a), b: drawingPoint(segment.b) }));
  }
  return mapped;
}

function summarizeSyntax(result) {
  const { kind, diagnostics, metadata } = result;
  if (kind === "isovist") {
    return {
      displayedInCad: true, ...metadata, origin: result.origin,
      visibleAreaSquareMeters: diagnostics.area, perimeterMeters: diagnostics.perimeter,
      farthestVisibleDistanceMeters: diagnostics.farthestDistance, vertexCount: result.polygon.length,
    };
  }
  const features = result.cells ?? result.spaces ?? result.segments;
  const { metric } = metadata;
  const summary = {
    displayedInCad: true, ...metadata,
    featureCount: features.length,
    components: diagnostics.componentCount,
  };
  if (kind === "segments") {
    Object.assign(summary, {
      crossings: diagnostics.crossingCount, deadEnds: diagnostics.deadEndCount,
      duplicateSegments: diagnostics.duplicateSegments, appliedUnlinks: diagnostics.appliedUnlinks.length,
      unmatchedUnlinks: diagnostics.unmatchedUnlinks.length,
      reviewCrossings: diagnostics.crossings.slice(0, 6),
      possibleGaps: diagnostics.danglingGaps.slice(0, 6),
    });
  }
  if (kind === "axial" || kind === "convex") {
    Object.assign(summary, {
      connections: diagnostics.connectionCount, isolated: diagnostics.isolatedCount,
      seedId: result.seedId,
    });
    if (kind === "axial") Object.assign(summary, {
      crossings: diagnostics.crossingCount, skippedAxes: diagnostics.skippedPaths, duplicateAxes: diagnostics.duplicateAxes,
      appliedUnlinks: diagnostics.appliedUnlinks.length, unmatchedUnlinks: diagnostics.unmatchedUnlinks.slice(0, 6),
    });
    else Object.assign(summary, {
      overlaps: diagnostics.overlapCount, rejectedPolygons: diagnostics.rejectedPolygons,
      appliedPortals: diagnostics.appliedPortals.length, unmatchedPortals: diagnostics.unmatchedPortals.slice(0, 6),
      ambiguousPortals: diagnostics.ambiguousPortals.slice(0, 6),
    });
  }
  return {
    ...summary,
    results: result.results.map(entry => {
      const highest = [];
      let valid = 0;
      for (let i = 0; i < entry.values.length; i++) {
        const value = entry.values[i][metric];
        if (!Number.isFinite(value)) continue;
        valid++;
        if (highest.length < 5 || value > highest.at(-1).value) {
          highest.push({ id: features[i].id, handles: features[i].handles, point: features[i].point || features[i].a, value });
          highest.sort((a, b) => b.value - a.value);
          if (highest.length > 5) highest.pop();
        }
      }
      return { radius: entry.radius, valid, highest };
    }),
  };
}

function encodeDrawing(file) {
  if (!DRAWING.test(file.name)) throw new Error("请选择 DXF 或 DWG 图纸。");
  if (!file.size || file.size > MAX_BYTES) throw new Error("图纸大小须在 1 字节至 32 MiB 之间。");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",", 2)[1] });
    reader.onerror = () => reject(new Error("无法读取所选图纸。"));
    reader.readAsDataURL(file);
  });
}

export function createCadcraftUI({ api, getWorkspace, hide, onShowDrawing }) {
  const el = id => document.getElementById(`cadcraft-${id}`);
  const root = el("view"), stage = el("stage"), entry = el("entry");
  let frame, ready, readyTimer, frameReady, finishFrameReady, workspace, activeChannel, busy = false, dirty = false;
  let drawingGeneration = 0;
  let syntaxJob, syntaxResult, syntaxSource, syntaxLayoutChecked;
  const saved = new Map();
  const imported = new Map();
  const readyControls = [el("new"), el("local"), el("save"), el("open-form").querySelector("button"), el("save-form").querySelector("button")];
  const syntax = createSpaceSyntaxPanel({
    onAnalyze: runSpaceSyntax,
    onInspect: inspectSyntaxDrawing,
    getView: syntaxView,
    onCancel: () => syntaxJob?.abort(new Error("空间句法分析已取消。")),
    onExportDxf: exportSyntaxDxf,
    onLocate: locateSyntaxPoint,
  });
  const parking = createParkingRuntime({
    inspect: inspectSyntaxDrawing, snapshot, request, execute: (...args) => execute(...args), lock: locked, post,
    getBinding: () => ({ frame, generation: drawingGeneration, workspace, visible: !root.classList.contains("hidden") }),
    onVisibility: visible => { if (visible) syntax.show(false); },
    onPreviewRevision: (source, previous) => {
      const channel = activeChannel;
      if (channel?.frame === source.frame && channel.document === source.key && channel.revision === previous) {
        channel.revision = source.revision;
      }
      if (syntaxSource) clearSyntax("停车预览图层已更新，请重新分析。");
    },
    onApplied: result => {
      dirty = true;
      if (syntaxSource) clearSyntax("图纸已修改，请重新分析。");
      status(`已写入停车方案 · ${result.count} 个图元`);
    },
  });

  function status(message, error = false) {
    el("status").textContent = message;
    el("status").dataset.error = String(error);
  }

  async function request(method, params = {}) {
    const control = frame?.contentWindow?.cadcraft;
    if (!control || !ready) throw new Error("CADCraft 正在载入，请稍候。");
    return control.request(method, params);
  }

  const execute = (command, params = {}) => request("engine.execute", { command, params });
  function documentKey(doc) { return JSON.stringify([doc.index, doc.title, doc.path]); }
  async function snapshot() {
    const ui = await request("ui.inspect");
    const documents = ui.session?.documents ?? [];
    const active = documents.find(doc => doc.active);
    return {
      documents, active, running: ui.session?.running, selection: ui.session?.selection ?? [],
      key: active && documentKey(active), view: ui.view, canvasRect: ui.canvasRect, window: ui.window,
    };
  }

  function paint() {
    root.setAttribute("aria-busy", String(busy));
    if (frame) frame.inert = busy;
    for (const control of readyControls) control.disabled = !ready || busy;
    syntax.setReady(ready);
    parking.panel.setReady(ready);
  }

  async function locked(action) {
    if (busy) throw new Error("画布正在执行操作，请稍候。");
    busy = true;
    frame?.blur();
    paint();
    try { return await action(); }
    finally { busy = false; paint(); }
  }

  async function describeDrawing(prefix, source) {
    const doc = await request("drawing.inspect", { entities: false });
    const notes = [...(source?.readNotes || []), ...(Array.isArray(doc.readNotes) ? doc.readNotes : [])].slice(0, 3).join(" ");
    const skipped = (Number(doc.skipped?.count) || 0) + (Number(source?.skipped?.count) || 0);
    status(`${prefix} ${doc.title || "图纸"}${skipped ? ` · 跳过 ${skipped} 个记录` : ""}${notes ? ` · ${notes}` : ""}`, skipped > 0);
    return doc;
  }

  function post(action, body, options = {}) {
    const query = new URLSearchParams({ workspace: options.workspace || workspace || getWorkspace() });
    return api(`/api/cadcraft/${action}?${query}`, { method: "POST", body: JSON.stringify(body), ...(options.signal && { signal: options.signal }) });
  }

  function clearSyntax(message) {
    syntaxResult = syntaxSource = syntaxLayoutChecked = undefined;
    syntax.clearResult();
    if (message) syntax.showError(message);
  }

  async function inspectSyntaxDrawing() {
    const state = await snapshot();
    if (!state.active) throw new Error("请先打开包含分析图元的图纸。");
    const drawing = await request("drawing.inspect", { entities: false });
    const variable = await execute("getvar", { name: "INSUNITS" });
    const layers = drawing.layers.map(({ name }) => name);
    const roadLayers = layers.filter(name => ROAD_LAYER.test(name));
    const axialLayers = layers.filter(name => AXIAL_LAYER.test(name));
    return {
      id: JSON.stringify([state.key, drawing.space]), title: drawing.title,
      layers, suggestedLayer: roadLayers.length === 1 ? roadLayers[0] : undefined,
      suggestedAxialLayer: axialLayers.length === 1 ? axialLayers[0] : undefined,
      selectedCount: state.selection.length,
      ...cadUnits(Number(variable?.value ?? variable)),
      state, drawing,
    };
  }

  async function readSyntaxPaths(filter, chordError, signal) {
    const paths = [];
    let skipped = 0, offset = 0, count, edges = 0;
    do {
      signal.throwIfAborted();
      const page = await execute("entities", { ...filter, offset, limit: 500 });
      if (!Array.isArray(page?.entities) || !Number.isInteger(page.count) ||
          (count !== undefined && page.count !== count)) throw new Error("图纸已变化，请重新读取分析范围。");
      count = page.count;
      if (offset < count && !page.entities.length) throw new Error("CAD 未返回完整图元，请缩小分析范围。");
      for (const entity of page.entities) {
        const path = cadPath(entity, chordError);
        if (path) {
          edges += path.points.length - 1;
          if (edges > MAX_GEOMETRY_EDGES) throw new Error("分析几何超过 30,000 个线段，请缩小图层或选区。");
          paths.push({ ...path, layer: entity.layer ?? "0" });
        } else skipped++;
      }
      offset += page.entities.length;
    } while (offset < count);
    return { paths, skipped, edges };
  }

  function matchesSyntaxSource(expected, state) {
    return expected?.frame === frame && expected.key === state.key && expected.revision === state.active?.revision &&
      expected.generation === drawingGeneration;
  }

  async function assertSyntaxSource(expected) {
    const state = await snapshot();
    if (matchesSyntaxSource(expected, state)) {
      const drawing = await request("drawing.inspect", { entities: false });
      if (drawing.space === expected.space) return;
    }
    throw new Error("活动图纸已切换或修改，请重新分析。");
  }

  function gisDrawingId(identity) {
    return JSON.stringify([workspace, identity.generation, identity.key, identity.space]);
  }

  async function readGisDrawing() {
    if (!ready) throw new Error("请先在 CAD 工作台打开需要配准的图纸。");
    return locked(async () => {
      const { state, drawing, metersPerUnit, title } = await inspectSyntaxDrawing();
      if (drawing.space !== "Model" || drawing.blockEditor) throw new Error("请在 CAD 模型空间读取图层。");
      if (state.running) throw new Error("请结束正在进行的 CAD 命令后再读取 GIS 图层。");
      const identity = { key: state.key, revision: state.active.revision, frame, space: drawing.space, generation: drawingGeneration };
      const { paths, skipped } = await readSyntaxPaths({}, metersPerUnit ? 0.02 / metersPerUnit : 0.02, new AbortController().signal);
      await assertSyntaxSource(identity);
      if (!paths.length) throw new Error("当前图纸没有可放到地图上的直线或多段线。");
      return {
        id: gisDrawingId(identity), revision: identity.revision, title, metersPerUnit,
        paths: paths.map(path => ({ id: path.handle, layer: path.layer, points: path.points, closed: path.closed })),
        skipped: skipped + (Number(drawing.skipped?.count) || 0),
      };
    });
  }

  async function readGisSyntax() {
    if (!syntaxSource || !syntaxResult) throw new Error("请先在 CAD 工作台完成空间句法分析。");
    const source = syntaxSource, result = syntaxResult;
    await assertSyntaxSource(source);
    if (syntaxSource !== source) throw new Error("空间句法结果已变更，请重新读取。");
    return { drawingId: gisDrawingId(source), revision: source.revision, result };
  }

  async function syntaxView() {
    const source = syntaxSource;
    if (!ready || !source || root.classList.contains("hidden")) return null;
    const state = await snapshot();
    if (source !== syntaxSource) return null;
    const checkLayout = Date.now() - syntaxLayoutChecked > 600;
    let matches = matchesSyntaxSource(source, state);
    if (matches && checkLayout) {
      const drawing = await request("drawing.inspect", { entities: false });
      if (source !== syntaxSource) return null;
      matches = source.space === drawing.space;
      syntaxLayoutChecked = Date.now();
    }
    if (!matches) {
      clearSyntax("图纸已切换或修改，请重新分析。");
      if (syntax.visible()) void syntax.refresh();
      return null;
    }
    const view = await execute("view.get");
    if (source !== syntaxSource) return null;
    return { view: { ...state.view, ...view }, canvasRect: state.canvasRect, window: state.window };
  }

  async function locateSyntaxPoint(point) {
    if (!syntaxSource) return;
    await assertSyntaxSource(syntaxSource);
    const view = await execute("view.get");
    return execute("view.set", { center: point, height: view.height, ...(Number.isFinite(view.twist) && { twist: view.twist }) });
  }

  async function prepareSyntaxInput(options, expected, signal) {
    const info = await inspectSyntaxDrawing();
    const { state, drawing } = info;
    if (drawing.space !== "Model") throw new Error("请切换到 CAD 模型空间后再分析。");
    if (drawing.blockEditor || state.running) throw new Error("请结束正在进行的 CAD 命令或块编辑。");
    const identity = { key: state.key, revision: state.active.revision, frame, space: drawing.space, generation: drawingGeneration };
    if (expected && (identity.frame !== expected.frame || identity.generation !== expected.generation || identity.key !== expected.document ||
        identity.revision !== expected.revision || identity.space !== expected.space)) {
      throw new Error("当前图纸或布局已经变化，请在目标图纸旁重新发送指令。");
    }
    const metersPerUnit = options.metersPerUnit ?? info.metersPerUnit;
    if (!Number.isFinite(metersPerUnit) || metersPerUnit <= 0) {
      throw new Error("图纸单位未定义。请在分析面板设置每图纸单位对应多少米，或在对话中指定单位。");
    }
    const mode = options.mode ?? "segments";
    const allowedMetrics = MODE_METRICS[mode];
    const metric = options.metric ?? (options.seed && allowedMetrics?.includes("stepDepth") ? "stepDepth" : allowedMetrics?.[0]);
    if (!allowedMetrics?.includes(metric)) throw new Error("所选指标不适用于当前分析方式。");
    if (metric === "stepDepth" && !options.seed) throw new Error("计算步深需要指定起点的图纸坐标。");
    if (mode === "isovist" && !options.seed) throw new Error("单点视域需要指定观察点的图纸坐标。");
    const warnings = [];
    const metadata = { title: info.title, mode, metric, metersPerUnit, warnings };
    const resolveLayer = name => {
      const layer = info.layers.find(layer => layer.toUpperCase() === String(name).toUpperCase());
      if (!layer) throw new Error(name ? `图纸中找不到 ${name} 图层。` : "请指定图层。");
      return layer;
    };
    const toMeters = point => scalePoint(point, metersPerUnit);
    const seed = options.seed && toMeters(options.seed);
    const worldPaths = paths => paths.map(path => path.points.map(toMeters));
    const skippedRecordCount = Number(drawing.skipped?.count || 0) + Number(imported.get(state.key)?.skipped?.count || 0);
    if (skippedRecordCount) warnings.push(`图纸导入跳过了 ${skippedRecordCount} 条记录，请核对分析图层`);
    const progress = message => syntax.updateProgress({ message });
    if (mode === "visibility" || mode === "isovist") {
      const gridSize = options.gridSize ?? 0.5;
      if (mode === "visibility" && (!Number.isFinite(gridSize) || gridSize <= 0)) throw new Error("网格间距必须是正数。");
      const chordError = (mode === "visibility" ? gridSize / 16 : 0.01) / metersPerUnit;
      const boundaryLayer = resolveLayer(options.boundaryLayer);
      const names = [...new Set((options.obstacleLayers ?? []).map(resolveLayer))].filter(name => name !== boundaryLayer);
      progress("正在读取分析边界");
      const boundary = await readSyntaxPaths({ layer: boundaryLayer }, chordError, signal);
      const closed = boundary.paths.filter(path => path.closed && path.points.length >= 4);
      if (!closed.length) throw new Error("分析边界图层需要至少一条闭合多段线。");
      if (closed.length !== boundary.paths.length) warnings.push("边界图层中的开放线已略过");
      const obstacles = [];
      let skipped = boundary.skipped, edges = boundary.edges;
      for (const layer of names) {
        progress(`正在读取遮挡图层 ${layer}`);
        const data = await readSyntaxPaths({ layer }, chordError, signal);
        edges += data.edges;
        if (edges > MAX_GEOMETRY_EDGES) throw new Error("边界和遮挡超过 30,000 个线段，请缩小分析范围。");
        obstacles.push(...data.paths);
        skipped += data.skipped;
      }
      const parameters = mode === "isovist" ? { maxDistance: options.maxDistance } : { gridSize };
      Object.assign(metadata, { boundaryLayer, obstacleLayers: names, ...parameters, skippedEntities: skipped });
      return { mode, identity, metadata, input: {
        boundaries: worldPaths(closed), obstacles: worldPaths(obstacles), seed, ...parameters,
      } };
    }
    const tolerance = options.tolerance ?? 0.05;
    if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error("连接容差须为非负数。");
    const chordError = Math.max(tolerance, 0.01) / metersPerUnit;
    if (mode === "convex") {
      const boundaryLayer = resolveLayer(options.boundaryLayer ?? options.layer);
      const connectionMode = options.connectionMode ?? "shared";
      progress("正在读取凸空间轮廓");
      const geometry = await readSyntaxPaths({ layer: boundaryLayer }, chordError, signal);
      const closed = geometry.paths.filter(path => path.closed && path.points.length >= 4);
      if (!closed.length) throw new Error("凸空间图层需要闭合凸多段线。");
      if (connectionMode === "portals" && !options.portals?.length) warnings.push("未指定门洞，各空间按独立空间处理");
      Object.assign(metadata, {
        boundaryLayer, connectionMode, tolerance, skippedEntities: geometry.skipped + geometry.paths.length - closed.length,
      });
      return { mode, identity, metadata, input: {
        polygons: closed.map(path => ({ handle: path.handle, points: path.points.map(toMeters) })),
        portals: (options.portals ?? []).map(toMeters), connectionMode, tolerance, seed,
      } };
    }
    const axial = mode === "axial";
    const geometryLabel = axial ? "已绘轴线" : "道路中心线";
    const source = options.source ?? (options.layer ? "layer" : state.selection.length ? "selected" : "layer");
    const filter = {};
    if (source === "layer") {
      const layer = options.layer ?? (axial ? info.suggestedAxialLayer : info.suggestedLayer);
      if (!layer) throw new Error(`请指定${geometryLabel}图层，或在画布中选中对应图元后再分析。`);
      filter.layer = resolveLayer(layer);
    } else if (source === "selected") {
      if (!state.selection.length) throw new Error(`请先在 CAD 画布选中${geometryLabel}。`);
      filter.selected = true;
    }
    if (options.bounds) filter.window = options.bounds;
    progress(`正在分页读取${geometryLabel}`);
    const geometry = await readSyntaxPaths(filter, chordError, signal);
    const paths = axial ? geometry.paths : clipPaths(geometry.paths, options.bounds);
    if (!paths.length) throw new Error(`分析范围内没有可用的${geometryLabel}。`);
    const parameters = axial ? { seed } : { radii: [...new Set(options.radii ?? [800])], reviewOnly: Boolean(options.reviewOnly) };
    Object.assign(metadata, {
      source, layer: filter.layer, tolerance, bounds: options.bounds, skippedEntities: geometry.skipped,
      ...(axial ? {} : parameters),
    });
    if (options.bounds) warnings.push(axial ? "按矩形选择相交轴线，保留轴线全长" : "路网已按指定范围裁切，边界附近的指标受断面影响");
    return { mode, identity, metadata, input: {
      paths: paths.map(path => ({ ...path, points: path.points.map(toMeters) })),
      unlinks: (options.unlinks ?? []).map(toMeters),
      tolerance, ...parameters,
    } };
  }

  async function runSpaceSyntax(options, { channel, deadline } = {}) {
    if (syntaxJob) throw new Error("已有空间句法任务在运行，请等待或取消。");
    const controller = new AbortController();
    const signal = channel ? AbortSignal.any([controller.signal, channel.abort.signal]) : controller.signal;
    const timeout = deadline && setTimeout(() => controller.abort(new Error("空间句法分析超时，请缩小范围或减少半径。")),
      Math.max(0, deadline - Date.now() - 500));
    syntaxJob = controller;
    parking.panel.show(false);
    syntax.show(true);
    clearSyntax();
    syntax.updateProgress({ message: "正在读取当前图纸" });
    try {
      const { mode, identity, metadata, input } = await locked(() => prepareSyntaxInput(options, channel, signal));
      const calculated = await runSyntaxWorker(mode, input, signal, syntax.updateProgress);
      signal.throwIfAborted();
      await assertSyntaxSource(identity);
      signal.throwIfAborted();
      syntaxResult = displaySyntaxResult(calculated, metadata.metersPerUnit, metadata);
      syntaxSource = identity;
      syntaxLayoutChecked = Date.now();
      syntax.showResult(syntaxResult);
      return syntaxResult;
    } catch (error) {
      syntax.showError(error.message || "空间句法分析失败。");
      throw error;
    } finally {
      clearTimeout(timeout);
      if (syntaxJob === controller) syntaxJob = undefined;
    }
  }

  async function exportSyntaxDxf({ path, metric, radius }) {
    if (!syntaxResult || !syntaxSource) throw new Error("请先完成分析。");
    const result = syntaxResult, identity = syntaxSource, targetWorkspace = workspace;
    const snapshot = await locked(async () => {
      await assertSyntaxSource(identity);
      return execute("document.bytes", { format: "dxf", binary: false });
    });
    const data = await runSyntaxWorker("dxf", { data: snapshot.data, result, metric, radius }, new AbortController().signal);
    await assertSyntaxSource(identity);
    return post("export", { path, data }, { workspace: targetWorkspace });
  }

  function connect() {
    if (frame) return;
    drawingGeneration++;
    ready = false;
    workspace = getWorkspace();
    frameReady = new Promise(resolve => { finishFrameReady = resolve; });
    frame = document.createElement("iframe");
    frame.title = "CADCraft 绘图画布";
    frame.referrerPolicy = "no-referrer";
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-downloads");
    const query = new URLSearchParams({ host: "parent", ...(workspace && { workspace }) });
    frame.src = `/cadcraft-assets/index.html?${query}`;
    stage.append(frame);
    status("正在载入 CADCraft…");
    paint();
    readyTimer = setTimeout(() => {
      if (!ready) failFrame("CADCraft 载入超时。收起画布后，再点击左侧 CAD 重试。");
    }, 35_000);
  }

  function failFrame(message) {
    clearTimeout(readyTimer);
    finishFrameReady?.(message);
    status(message, true);
  }

  function stopChannel() {
    const channel = activeChannel;
    if (!channel) return;
    activeChannel = undefined;
    channel.abort.abort();
    if (channel.started) void post("result", { token: channel.token, close: true }, { workspace: channel.workspace }).catch(() => {});
  }

  async function runCommand(channel, command) {
    const operation = command.operation;
    const noDrawing = { status: "needs_drawing", displayedInCad: false,
      message: "CAD 当前没有活动图纸。已知工作区文件路径时，先用 CadCraftOpen 打开图纸；否则请用户选择图纸。打开后再检查或预览。" };
    if (operation.kind === "spaceSyntax" || operation.kind === "parkingPreview" || operation.kind === "parkingApply" || operation.kind === "parkingScan") {
      if (activeChannel !== channel || channel.frame !== frame || Date.now() >= command.expiresAt) {
        throw new Error("图纸连接已变更或操作已超时。");
      }
      const context = { channel, deadline: command.expiresAt };
      if (operation.kind === "parkingPreview") {
        if (!(await snapshot()).active) return noDrawing;
        return parking.previewPlan(operation.options, context);
      }
      if (operation.kind === "parkingApply") return parking.applyPlan(operation, context);
      if (operation.kind === "parkingScan") return locked(async () => {
        const state = await snapshot();
        if (!state.active) return noDrawing;
        if (state.key !== channel.document || drawingGeneration !== channel.generation) throw new Error("当前图纸已切换，请从目标图纸旁重新发送停车指令。");
        const result = await parking.scan();
        const after = await snapshot();
        if (after.key !== state.key || after.active?.revision !== state.active?.revision) throw new Error("当前图纸已变化，请重新读取停车范围。");
        channel.revision = after.active.revision;
        channel.space = "Model";
        return result;
      });
      return summarizeSyntax(await runSpaceSyntax(operation.options, context));
    }
    return locked(async () => {
      const check = () => {
        if (activeChannel !== channel || channel.frame !== frame || Date.now() >= command.expiresAt) throw new Error("图纸连接已变更或操作已超时。");
      };
      check();
      const state = await snapshot();
      check();
      if (operation.kind === "inspect" && !state.active) return noDrawing;
      if (state.key !== channel.document || drawingGeneration !== channel.generation) {
        throw new Error("当前图纸已切换。请切回原图纸或在新图纸旁重新发送指令。");
      }
      if (operation.kind === "open") {
        if (state.running) throw new Error("画布里有未完成的手动 CAD 命令，请完成或按 Esc 取消。");
        if (state.active?.revision !== channel.revision) throw new Error("当前图纸有新的修改，请在图纸旁重新发送打开指令。");
        const file = await readWorkspaceDrawing(operation.path, channel.workspace, channel.abort.signal);
        check();
        if (command.expiresAt - Date.now() <= CONTROL_TIMEOUT_MS) throw new Error("CAD 打开操作已接近超时，请重试。");
        const { state: opened, drawing } = await openDrawing(file, { preserveChannel: true });
        check();
        Object.assign(channel, { document: opened.key, revision: opened.active.revision, generation: drawingGeneration, space: drawing.space });
        return {
          path: operation.path, title: drawing.title, entityCount: drawing.entityCount,
          extents: drawing.extents, skipped: drawing.skipped, displayedInCad: true,
        };
      }
      if (!state.active) {
        throw new Error("请先打开或新建图纸。可用 CadCraftOpen 打开工作区内的 DXF 或 DWG。");
      }
      if (operation.kind === "inspect") {
        const result = await request("drawing.inspect", { entities: operation.entities, limit: operation.limit });
        channel.revision = state.active.revision;
        channel.space = result.space;
        const source = imported.get(state.key);
        return source ? { ...result, importedFrom: source } : result;
      }
      if (state.running) throw new Error("画布里有未完成的手动 CAD 命令，请完成或按 Esc 取消。");
      const drawing = await request("drawing.inspect", { entities: false });
      check();
      if (state.active.revision !== channel.revision || drawing.space !== channel.space) {
        if (operation.kind !== "edit") throw new Error("图纸或布局已被手动修改。请先重新检查图纸，再执行操作。");
        return { status: "needs_inspect", applied: false,
          message: "图纸或布局有更新。请调用 CadCraftInspect 获取当前图元和句柄，核对目标后再编辑。" };
      }
      if (command.expiresAt - Date.now() <= CONTROL_TIMEOUT_MS) throw new Error("CAD 操作已接近超时，请重新检查后再试。");
      if (operation.kind === "export") {
        if (parking.hasNativePreview(state)) throw new Error("请先应用或取消停车方案，再另存 DXF。");
        return execute("document.bytes", { format: "dxf" });
      }
      const { operation: name, ...params } = operation.edit;
      if (parking.hasNativePreview(state)) {
        await parking.discardBeforeDrawingChange("已取消停车方案预览。", channel);
        if (name === "undo") return { removedParkingPreview: true };
      }
      const result = await execute(name, params);
      channel.revision = (await snapshot()).active?.revision;
      if (syntaxSource) clearSyntax("图纸已修改，请重新分析。");
      parking.clear("图纸已修改，请重新生成停车预览。");
      dirty = true;
      status(`智能体已更新 ${state.active.title}`);
      return result;
    });
  }

  async function poll(channel) {
    const query = new URLSearchParams({ token: channel.token, workspace: channel.workspace });
    try {
      while (activeChannel === channel) {
        const command = await api(`/api/cadcraft/poll?${query}`, { signal: channel.abort.signal });
        if (command.done || activeChannel !== channel) break;
        if (!command.id) continue;
        let reply;
        try { reply = { result: await runCommand(channel, command) ?? null }; }
        catch (error) { reply = { error: error.message }; }
        if (activeChannel === channel) await post("result", { token: channel.token, id: command.id, ...reply }, { signal: channel.abort.signal, workspace: channel.workspace });
      }
    } catch (error) {
      if (activeChannel === channel) status(`CAD 智能体连接中断。${error.message}`, true);
    } finally { if (activeChannel === channel) stopChannel(); }
  }

  function uiAction(action) {
    void locked(action).catch(error => status(error.message, true));
  }

  function readWorkspaceDrawing(path, targetWorkspace = workspace, signal) {
    const query = new URLSearchParams({ path: String(path).trim(), workspace: targetWorkspace });
    return api(`/api/cadcraft/file?${query}`, { signal });
  }

  async function openWorkspaceDrawing(path) {
    const targetFrame = frame;
    if (!targetFrame) throw new Error("请先打开 CAD 工作台。");
    if (!ready) {
      const error = await frameReady;
      if (error) throw new Error(error);
    }
    if (frame !== targetFrame || root.classList.contains("hidden")) throw new Error("CAD 工作台已切换，请重新打开图纸。");
    return locked(async () => {
      if ((await snapshot()).running) throw new Error("画布里有未完成的手动 CAD 命令，请完成或按 Esc 取消。");
      const file = await readWorkspaceDrawing(path);
      if (root.classList.contains("hidden")) throw new Error("CAD 工作台已收起，请重新打开图纸。");
      return (await openDrawing(file)).drawing;
    });
  }

  async function openDrawing(file, { preserveChannel = false } = {}) {
    if (!preserveChannel) stopChannel();
    await parking.discardBeforeDrawingChange();
    await execute("open", { name: file.name, data: file.data });
    syntaxJob?.abort(new Error("已切换图纸，请重新分析。"));
    clearSyntax();
    parking.clear();
    drawingGeneration++;
    const state = await snapshot();
    if (!state.active) throw new Error("图纸未载入 CAD 画布。");
    dirty = state.documents.some(doc => doc.dirty && saved.get(documentKey(doc)) !== doc.revision);
    let drawing;
    if (file.source) {
      imported.set(state.key, file.source);
      drawing = await describeDrawing(`已将 ${file.source.name} 转为`, file.source);
    } else drawing = await describeDrawing("已打开");
    onShowDrawing?.();
    if (syntax.visible()) await syntax.refresh();
    if (parking.panel.visible()) await parking.panel.refresh();
    return { state, drawing };
  }

  entry.setAttribute("aria-pressed", "false");
  el("hide").addEventListener("click", hide);
  el("new").addEventListener("click", () => uiAction(async () => {
    stopChannel();
    await parking.discardBeforeDrawingChange();
    syntaxJob?.abort(new Error("已切换图纸，请重新分析。"));
    clearSyntax();
    parking.clear();
    await execute("new");
    drawingGeneration++;
    await describeDrawing("已创建");
    if (syntax.visible()) await syntax.refresh();
    if (parking.panel.visible()) await parking.panel.refresh();
  }));
  el("local").addEventListener("click", () => el("file").click());
  el("file").addEventListener("change", () => {
    const file = el("file").files[0];
    el("file").value = "";
    if (file) uiAction(async () => {
      const drawing = await encodeDrawing(file);
      await openDrawing(/\.dwg$/i.test(drawing.name) ? await post("import", drawing) : drawing);
    });
  });
  el("open-form").addEventListener("submit", event => {
    event.preventDefault();
    void openWorkspaceDrawing(el("path").value).catch(error => status(error.message, true));
  });
  el("save").addEventListener("click", () => {
    el("save-form").classList.toggle("hidden");
    if (!el("save-form").classList.contains("hidden")) el("save-path").focus();
  });
  el("save-form").addEventListener("submit", event => {
    event.preventDefault();
    uiAction(async () => {
      const state = await snapshot();
      if (!state.active) throw new Error("请先打开或新建图纸。");
      if (parking.hasNativePreview(state)) throw new Error("请先应用或取消停车方案，再另存 DXF。");
      const result = await execute("document.bytes", { format: "dxf" });
      const output = await post("export", { path: el("save-path").value.trim(), data: result.data });
      saved.set(state.key, state.active.revision);
      dirty = state.documents.some(doc => doc.dirty && saved.get(documentKey(doc)) !== doc.revision);
      el("save-form").classList.add("hidden");
      status(`已保存 ${output.path}`);
    });
  });
  window.addEventListener("message", event => {
    if (event.origin !== location.origin || event.source !== frame?.contentWindow) return;
    const message = event.data;
    if (message?.type === "cadcraft:ready" && frame.contentWindow.cadcraft) {
      clearTimeout(readyTimer);
      ready = true;
      finishFrameReady?.();
      status("打开或新建图纸，然后在左侧聊天中向智能体下达指令。");
      paint();
    }
    if (message?.type === "cadcraft:dirty") dirty = Boolean(message.dirty);
    if (message?.type === "cadcraft:failed") failFrame(message.error || "CADCraft 载入失败。");
    if (message?.type === "cadcraft:save") {
      if (!(message.bytes instanceof Uint8Array || message.bytes instanceof ArrayBuffer)) return;
      void (async () => {
        if (parking.hasNativePreview() && parking.hasNativePreview(await snapshot())) throw new Error("请先应用或取消停车方案，再保存图纸。");
        const url = URL.createObjectURL(new Blob([message.bytes]));
        const link = document.createElement("a");
        link.href = url;
        link.download = String(message.name || "drawing.dxf").split(/[\\/]/).at(-1);
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      })().catch(error => status(error.message, true));
    }
  });
  window.addEventListener("beforeunload", event => {
    if (dirty) { event.preventDefault(); event.returnValue = ""; }
  });
  window.addEventListener("pagehide", () => {
    syntaxJob?.abort();
    parking.cancel("CAD 页面已关闭。");
    stopChannel();
  });

  return {
    readGisDrawing,
    readGisSyntax,
    openWorkspaceDrawing,
    inspectParkingDrawing: () => locked(() => parking.scan()),
    pickParkingGates(options) {
      if (!ready || root.classList.contains("hidden")) throw new Error("请先打开当前 CAD 图纸，再点选出入口。");
      return parking.panel.pickGates(options);
    },
    cancelParkingGates: reason => parking.panel.cancelGatePick(reason),
    visible: () => !root.classList.contains("hidden"),
    show(visible) {
      root.classList.toggle("hidden", !visible);
      root.parentElement.classList.toggle("cadcraft-active", visible);
      entry.classList.toggle("selected", visible);
      entry.setAttribute("aria-pressed", String(visible));
      if (visible) connect();
      else {
        stopChannel();
        syntaxJob?.abort(new Error("已收起 CAD。"));
        syntax.show(false);
        parking.cancel("已收起 CAD。");
        parking.panel.show(false);
        if (!ready && !dirty) {
          clearTimeout(readyTimer);
          finishFrameReady?.("CAD 工作台已收起。");
          frame?.remove(); frame = undefined;
        }
      }
    },
    async prepareTurn() {
      if (root.classList.contains("hidden")) return undefined;
      if (!ready || busy) throw new Error("请等待 CAD 画布就绪后再发送指令。");
      stopChannel();
      const channel = await locked(async () => {
        const state = await snapshot();
        const drawing = state.active && await request("drawing.inspect", { entities: false });
        return { token: crypto.randomUUID(), frame, document: state.key, revision: state.active?.revision,
          space: drawing?.space, generation: drawingGeneration, workspace, abort: new AbortController(), started: false };
      });
      activeChannel = channel;
      return channel?.token;
    },
    startTurn(token) {
      if (!token || activeChannel?.token !== token) return;
      activeChannel.started = true;
      void poll(activeChannel);
    },
    cancelTurn: stopChannel,
    async beforeWorkspaceChange() {
      if (busy) { status("请等待当前 CAD 操作完成。", true); return false; }
      if (ready) {
        try {
          const { documents } = await snapshot();
          dirty = documents.some(doc => doc.dirty && saved.get(documentKey(doc)) !== doc.revision);
        } catch { /* Retain the last reported dirty state if the canvas is unavailable. */ }
      }
      return !dirty || window.confirm("此工作区的 CAD 图纸有未保存的修改。仍要离开吗？");
    },
    workspaceChanged() {
      stopChannel();
      syntaxJob?.abort(new Error("已切换工作区。"));
      clearSyntax();
      parking.clear(undefined, { forget: true });
      clearTimeout(readyTimer);
      finishFrameReady?.("工作区已切换。");
      frame?.remove();
      frame = undefined;
      ready = dirty = false;
      syntax.setReady(false);
      parking.panel.setReady(false);
      saved.clear();
      imported.clear();
      if (!root.classList.contains("hidden")) connect();
    },
  };
}
