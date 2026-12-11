import { createParkingPanel } from "./cadcraft-parking.js";
import { resolveParkingEntranceRanges, resolveParkingGates } from "./parking-gate-input.js";
import { joinParkingPaths, parkingCadPath, parkingFloorLabel, parkingLayerSuggestions, parkingPlanDxf, runParkingWorker } from "./parking-cad-io.js";
import { createParkingPreviewLayers, deleteParkingPreviewLayers, selectParkingPreviewLayer } from "./parking-cad-layers.js";

const CANDIDATE_FEATURE_LIMIT = 42_000;
const MAX_CAD_PATH_EDGES = 30_000;
const CAD_TIMEOUT_RESERVE = 30_000;
const selectionHandles = selection => selection.map(value => typeof value === "string" ? value : value?.handle).filter(Boolean);
const upper = value => String(value ?? "").toUpperCase();
function drawingPoint([x, y], { origin, metersPerUnit }) {
  return [origin[0] + x / metersPerUnit, origin[1] + y / metersPerUnit];
}

function parkingGoals(options) {
  return { total: options.total, vehicles: options.vehicleCounts, accessible: options.accessible, greenArea: options.greenArea,
    chargingInstalled: options.evInstalled, chargingReady: options.evReady, chargingFast: options.evFast,
    priority: options.preference === "greenery" ? "green" : options.preference === "internal-curbs" ? "capacity"
      : options.preference === "balanced" ? undefined : options.preference };
}
function drawingTopology({ examples, ...summary }, prepared) {
  const paths = examples.slice(0, 3).filter(path => path.length);
  return { ...summary, exampleAnchors: paths.map(path => drawingPoint(path[0], prepared)),
    examples: paths.filter(path => path.length <= 20).map(path => path.map(point => drawingPoint(point, prepared))) };
}
function diagnosticMessages(result, prepared) {
  const locations = new Map();
  for (const gate of prepared?.input.entrances ?? []) {
    locations.set(gate.id, gate.start.map((value, i) => (value + gate.end[i]) / 2));
  }
  for (const stall of [...(prepared?.input.fixedStalls ?? []), ...(prepared?.input.specialStalls ?? [])]) {
    locations.set(stall.id, stall.polygon[0]);
  }
  return [...new Set(result.diagnostics?.map(value => {
    const message = value.message ?? String(value);
    const point = value.featureIds?.map(key => locations.get(key)).find(Boolean);
    if (!point) return message;
    const location = drawingPoint(point, prepared).map(coordinate => +coordinate.toFixed(3));
    return `${message} 图纸坐标 (${location.join(", ")})`;
  }) ?? [])];
}

function resultSummary(result) {
  return {
    planId: result.planId, recommendedId: result.recommendedId, displayedInCad: Boolean(result.candidates.length), nativeLayers: result.nativeLayers,
    candidates: result.candidates.map(({ id, layoutIds, layoutCounts, metrics, orientation, diagnostics, previewLayer, interiorFillets, perimeterGreenBelt, entrances, floors, recipe, comparisonRole }) => ({
      id, layoutIds, layoutCounts, metrics, orientation, previewLayer, interiorFillets, perimeterGreenBelt, entrances, recipe, comparisonRole,
      ...(floors && { floors: floors.map(({ floor, metrics: model, recipe, requested }) => ({
        floor, recipe, requested,
        metrics: {
          total: model.total, byVehicle: model.byVehicle, retainedCount: model.retainedCount, accessible: model.accessible,
          evInstalled: model.evInstalled, evReady: model.evReady, evFast: model.evFast, evDirectBuild: model.evDirectBuild,
          connected: model.connected, minAisleWidth: model.minAisleWidth, circulation: model.circulation,
          ...(model.topology && { topology: {
            stronglyConnectedComponents: model.topology.stronglyConnectedComponents, loopRegions: model.topology.loopRegions,
            loopLaneMeters: model.topology.loopLaneMeters,
          } }),
        },
      })) }),
      diagnostics: diagnostics?.slice(0, 10),
    })),
    rules: result.rules, diagnostics: result.diagnostics.slice(0, 20), missing: result.missing, requestedTotal: result.requestedTotal,
    strategy: result.strategy, recommendation: result.recommendation, search: result.search,
    engineeringReview: result.engineeringReview?.map(({ id, title, status, missingInputs }) => ({
      id, title, status, missing: missingInputs.map(field => field.label),
    })),
  };
}

export function createParkingRuntime({ inspect, snapshot, request, execute, lock, post, getBinding, onApplied, onVisibility, onPreviewRevision }) {
  let job, preview, applied, lastSpaceCheck = 0;
  const panel = createParkingPanel({
    onInspect: scan, onPreview: previewPlan, onApply: applyPlan, getView: overlayView,
    onReadGateBoundary: readGateBoundary, getGateView: gateView,
    onCandidateSelect: chooseCandidate, onFloorSelect: chooseFloor, onDiscard: () => discardPreview("已取消停车方案预览。"),
    onCancel: () => cancel("停车排布已取消。"),
    onInvalidate: () => {
      if (preview?.native) void discardPreview("排布条件已更新。请重新生成方案。").catch(panel.showError);
      else { cancel("停车排布条件已改变。"); preview = undefined; }
    },
    onVisibility,
  });

  function cancel(reason) {
    job?.abort(new Error(reason));
    panel.cancelGatePick?.(reason);
  }

  function clear(message, { forget = false } = {}) {
    cancel(message || "停车排布已重置。");
    if (forget || !preview?.native) preview = undefined;
    applied = undefined;
    panel.clearResult(message);
  }

  function identity(info) {
    const { frame, generation, workspace } = getBinding();
    return { frame, generation, workspace, key: info.state.key, revision: info.state.active.revision, space: info.drawing.space };
  }

  function sameDrawing(source, state) {
    const { frame, generation, workspace } = getBinding();
    return source.frame === frame && source.generation === generation && source.workspace === workspace && source.key === state.key;
  }

  async function drawingState(source, checkRevision = true) {
    const state = await snapshot();
    if (!sameDrawing(source, state) || checkRevision && source.revision !== state.active?.revision) {
      throw new Error("图纸已切换或修改。请切回原图处理已有预览，或重新生成停车方案。");
    }
    const drawing = await request("drawing.inspect", { entities: false });
    if (drawing.space !== source.space || drawing.blockEditor) throw new Error("请回到原图纸的 CAD 模型空间并重新预览。");
    return state;
  }

  const current = source => drawingState(source);

  function nativeGuard(source) {
    return async () => {
      const state = await drawingState(source, false);
      if (state.running) throw new Error("请完成正在执行的 CAD 命令后再处理停车图层。");
    };
  }

  function trackRevision(source, state, channel) {
    const previous = source.revision;
    source.revision = state.active.revision;
    if (channel) channel.revision = source.revision;
    onPreviewRevision?.(source, previous);
  }

  async function discardBeforeDrawingChange(message, channel) {
    const source = preview;
    if (!source?.native) return;
    if (channel) assertChannel(channel, source, Infinity);
    await deleteParkingPreviewLayers(execute, source.native, nativeGuard(source));
    trackRevision(source, await snapshot(), channel);
    preview = undefined;
    if (message) panel.clearResult(message);
  }

  async function discardPreview(message) {
    cancel(message);
    return lock(() => discardBeforeDrawingChange(message));
  }

  async function chooseCandidate(candidateId) {
    const source = preview;
    if (!source?.native) return;
    return lock(async () => {
      if (preview !== source) throw new Error("方案预览已更新，请重新选择。");
      await current(source);
      const displayed = !source.previewBlank && source.native.candidates.some(candidate => candidate.id === candidateId);
      source.native = await selectParkingPreviewLayer(execute, source.native, displayed ? candidateId : undefined, nativeGuard(source));
      source.selectedId = candidateId;
      trackRevision(source, await snapshot());
    });
  }

  async function chooseFloor(floor) {
    const source = preview;
    if (!source?.native || source.floor === floor) return;
    return lock(async () => {
      if (preview !== source) throw new Error("方案预览已更新，请重新选择。");
      await current(source);
      const guard = nativeGuard(source);
      const candidates = source.result.candidates.map((candidate, i) => ({
        ...candidate, ordinal: i + 1,
        features: candidate.features.filter(feature => floor == null || feature.floor === floor),
      })).filter(candidate => candidate.features.some(feature => !feature.retained && feature.kind !== "pedestrian"));
      const visible = candidates.some(candidate => candidate.id === source.selectedId) ? source.selectedId : undefined;
      if (candidates.length) {
        source.native = await createParkingPreviewLayers(execute, source.result.planId, candidates, visible, guard, source.native);
        source.previewBlank = false;
      } else {
        source.native = await selectParkingPreviewLayer(execute, source.native, undefined, guard);
        source.previewBlank = true;
      }
      source.floor = floor;
      trackRevision(source, await snapshot());
    });
  }

  function assertChannel(channel, info, deadline) {
    if (!channel) return;
    channel.abort.signal.throwIfAborted();
    if (Date.now() >= deadline || channel.frame !== info.frame || channel.generation !== info.generation ||
        channel.document !== info.key || channel.revision !== info.revision || channel.space !== info.space) {
      throw new Error("当前图纸已切换或修改，请从目标图纸旁重新发送停车指令。");
    }
  }

  async function activeInfo() {
    const info = await inspect();
    if (info.drawing.space !== "Model" || info.drawing.blockEditor) throw new Error("请在 CAD 模型空间排布停车位。");
    if (info.state.running) throw new Error("请完成或取消正在执行的 CAD 命令。");
    return info;
  }

  async function scan() {
    const info = await activeInfo();
    const { layers, state, unitsLabel, metersPerUnit, title } = info;
    const suggestions = parkingLayerSuggestions(layers);
    const selectedHandles = selectionHandles(state.selection).slice(0, 256);
    const boundaryCandidates = await closedPolylines(info);
    if (boundaryCandidates.length === 1) suggestions.boundaryHandles = [boundaryCandidates[0].handle];
    return { id: JSON.stringify([getBinding().workspace, getBinding().generation, state.key]), title, layers,
      selectedCount: state.selection.length, selectedHandles, metersPerUnit, unitsLabel, suggestions, boundaryCandidates };
  }

  async function closedPolylines(info) {
    const result = await execute("entities", { type: "Polyline", limit: 64 });
    const tolerance = 0.005 / (info.metersPerUnit || 1);
    const candidates = (result.entities ?? []).flatMap(entity => {
      const path = parkingCadPath(entity, tolerance);
      if (!path?.closed || path.points.length < 4) return [];
      const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
      for (const [x, y] of path.points) {
        lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y);
        hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y);
      }
      return { handle: entity.handle, layer: entity.layer, bounds: [lo, hi], vertexCount: path.points.length };
    });
    return result.count > 64 && candidates.length === 1 ? [] : candidates;
  }

  async function readEntities(filter, handles, signal) {
    if (handles?.length) {
      const wanted = new Set(handles.map(upper));
      const objects = [];
      for (let offset = 0; offset < handles.length; offset += 100) {
        signal.throwIfAborted();
        const batch = await execute("properties", { handles: handles.slice(offset, offset + 100) });
        objects.push(...(batch.objects ?? []).filter(entity => wanted.delete(upper(entity.handle))));
      }
      if (wanted.size) throw new Error(`CAD 图纸中找不到 ${[...wanted].slice(0, 4).join("、")} 所指的图元。`);
      return objects;
    }
    const entities = [];
    let total;
    do {
      signal.throwIfAborted();
      const page = await execute("entities", { ...filter, offset: entities.length, limit: 500 });
      if (!Array.isArray(page.entities) || !Number.isSafeInteger(page.count) || page.count > MAX_CAD_PATH_EDGES ||
          total !== undefined && total !== page.count || page.count > entities.length && !page.entities.length) {
        throw new Error("不能完整读取停车图层。请检查图纸是否改变，或将范围拆分。");
      }
      total = page.count;
      entities.push(...page.entities);
    } while (entities.length < total);
    return entities;
  }

  function geometryReader(info, signal, metersPerUnit) {
    const resolveLayer = name => {
      const layer = info.layers.find(candidate => upper(candidate) === upper(name));
      if (!layer) throw new Error(`找不到图层「${name}」。`);
      return layer;
    };
    const warnings = [], tolerance = 0.005 / metersPerUnit;
    let edges = 0;
    async function paths(role, layer, handles, filter, allowBounds = false) {
      if (!layer && !handles?.length && !filter) return [];
      let entities = await readEntities(layer ? { layer: resolveLayer(layer) } : filter, handles, signal);
      if (allowBounds) {
        const insertHandles = entities.filter(entity => /insert/i.test(entity.geometry?.type ?? entity.type) && !entity.bounds).map(entity => entity.handle);
        if (insertHandles.length) {
          const inserts = new Map((await readEntities(undefined, insertHandles, signal)).map(entity => [upper(entity.handle), entity]));
          entities = entities.map(entity => inserts.get(upper(entity.handle)) ?? entity);
        }
      }
      const paths = [];
      for (const entity of entities) {
        const type = entity.geometry?.type ?? entity.type ?? "";
        if (!handles && /^(?:m?text|dimension|hatch)$/i.test(type)) continue;
        const path = parkingCadPath(entity, tolerance, allowBounds);
        if (!path) throw new Error(`${role}包含无法用作平面轮廓的图元 ${entity.handle ?? type}。请指定直线、多段线或适用的柱轮廓。`);
        edges += path.points.length;
        if (edges > MAX_CAD_PATH_EDGES) throw new Error("停车图层超过 30,000 个几何点，请分区运行。");
        paths.push(path);
      }
      if (!paths.length) throw new Error(`${role}未找到可用图元。`);
      if (paths.some(path => path.approximate)) warnings.push(`${role}的块参照按外包轮廓避让。`);
      return paths;
    }
    function rings(paths, description) {
      try { return joinParkingPaths(paths, tolerance); }
      catch (error) { throw new Error(`${description}：${error.message}`); }
    }
    return { warnings, tolerance, paths, rings };
  }

  async function boundaryOptions(options, info) {
    const suggestions = parkingLayerSuggestions(info.layers);
    const selected = Boolean(info.state.selection.length);
    if (options.boundaryHandles?.length) return { handles: options.boundaryHandles };
    if (options.boundaryLayer) return { layer: options.boundaryLayer };
    if (selected) return { filter: { selected: true } };
    if (suggestions.boundaryLayer) return { layer: suggestions.boundaryLayer };
    const candidates = await closedPolylines(info);
    return candidates.length === 1 ? { handles: [candidates[0].handle] } : undefined;
  }

  async function boundaryGeometry(geometry, { layer, handles, filter }) {
    const { paths, rings } = geometry;
    const boundaryPaths = await paths("停车范围", layer, handles, filter);
    const boundaryRings = rings(boundaryPaths, "停车范围");
    if (boundaryRings.length !== 1) throw new Error("停车范围需要一个独立闭合边界。岛状区域请填入禁布图层。");
    return boundaryRings[0];
  }

  async function readGateBoundary(options = {}, { signal = options.signal ?? new AbortController().signal } = {}) {
    return lock(async () => {
      const info = await activeInfo(), source = identity(info);
      const metersPerUnit = options.metersPerUnit ?? info.metersPerUnit;
      if (!Number.isFinite(metersPerUnit) || metersPerUnit <= 0) throw new Error("请先确认每图纸单位对应的米数。");
      const target = await boundaryOptions(options, info);
      if (!target) throw new Error("请先选择闭合的场地边界，或指定边界图层。");
      const { points: boundary } = await boundaryGeometry(geometryReader(info, signal, metersPerUnit), target);
      await current(source);
      signal.throwIfAborted();
      return { ...source, boundary, metersPerUnit };
    });
  }

  async function gateView(source) {
    const state = await current(source);
    const view = await execute("view.get");
    return { view: { ...state.view, ...view }, canvasRect: state.canvasRect, window: state.window };
  }

  async function prepare(options, signal, channel, deadline, levelContext) {
    const info = levelContext?.info ?? await activeInfo();
    const source = identity(info);
    assertChannel(channel, source, deadline);
    const metersPerUnit = options.metersPerUnit ?? info.metersPerUnit;
    if (!levelContext && options.levels?.length) return prepareBuilding(options, { info, source, metersPerUnit }, signal, channel, deadline);
    const hasEntrances = Boolean(options.entrances?.length);
    const hasRanges = Boolean(options.entranceRanges?.length);
    const entranceLayer = hasEntrances ? undefined : options.entranceLayer ?? (hasRanges || levelContext ? undefined : parkingLayerSuggestions(info.layers).entranceLayer);
    const target = await boundaryOptions(options, info);
    const missing = [];
    if (!Number.isFinite(metersPerUnit) || metersPerUnit <= 0) missing.push("图纸比例（每图纸单位的米数）");
    if (!target) missing.push("闭合停车范围（选择图元或指定边界图层）");
    if (!entranceLayer && !hasEntrances && !hasRanges && !levelContext)
      missing.push("车辆出入口（点选固定中心、确认可开口边段，或选择标注图层）");
    if (missing.length) return { missing };
    const geometry = geometryReader(info, signal, metersPerUnit);
    const { warnings, tolerance, paths, rings } = geometry;
    const { points: boundary, handles: boundaryHandles } = await boundaryGeometry(geometry, target);
    const boundaryHandleSet = new Set(boundaryHandles.map(upper));
    const fixedBoundary = [...(options.fixedHandles ?? []), ...(options.fixedTags ?? []).map(tag => tag.handle)]
      .some(handle => boundaryHandleSet.has(upper(handle)));
    if (fixedBoundary) return { missing: ["保留车位应指向实际车位图元，不能重复使用场地边界。请沿用已确认的卡片条件，或选择独立的保留车位图元。"], invalidGeometry: true };
    const origin = levelContext?.origin ?? boundary[0];
    const toLocal = point => [(point[0] - origin[0]) * metersPerUnit, (point[1] - origin[1]) * metersPerUnit];
    const polygons = (items, label) => rings(items, label).map(item => item.points.map(toLocal));

    const gatePaths = await paths("车辆出入口", entranceLayer);
    if (gatePaths.some(gate => gate.closed || gate.points.length !== 2)) throw new Error("出入口标注图层须用直线标记开口，也可以在边界上点选中心。");
    const entries = hasEntrances ? options.entrances : gatePaths.map(gate => ({ start: gate.points[0], end: gate.points[1], direction: options.entranceDirection ?? "both" }));
    let gates, ranges;
    try {
      gates = resolveParkingGates(entries, boundary, metersPerUnit);
      ranges = resolveParkingEntranceRanges(options.entranceRanges ?? [], boundary, metersPerUnit);
    }
    catch (error) { return { missing: [error.message], invalidGeometry: true }; }
    const obstacles = [];
    for (const layer of new Set(options.obstacleLayers ?? [])) obstacles.push(...polygons(await paths("禁布区", layer, undefined, undefined, true), "禁布区"));
    const columns = polygons(await paths("柱网轮廓", options.columnLayer, undefined, undefined, true), "柱网轮廓");
    const protectedCirculation = polygons(await paths("专用车辆扫掠范围", options.protectedCirculationLayer), "专用车辆扫掠范围");
    const preserveGreen = polygons(await paths("保留绿地", options.greenLayer), "保留绿地");
    const treeCanopy = polygons(await paths("树冠投影", options.treeCanopyLayer, undefined, undefined, true), "树冠投影");
    const grid = await paths("柱网轴线", options.gridLayer);
    const orientations = grid.map(path => {
      const a = path.points[0], b = path.points.at(-1);
      return Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
    }).filter(Number.isFinite).slice(0, 16);
    const tags = new Map((options.fixedTags ?? []).map(value => [upper(value.handle), value]));
    const selectedFixed = [...new Set([...(options.fixedHandles ?? []), ...(options.fixedTags ?? []).map(tag => tag.handle)].map(upper))];
    const fixedPaths = [...await paths("保留车位", options.fixedLayer), ...await paths("保留车位", undefined, selectedFixed)];
    const fixed = rings([...new Map(fixedPaths.map(path => [upper(path.handle), path])).values()], "保留车位");
    const fixedStalls = fixed.map(item => {
      const tag = item.handles.map(handle => tags.get(upper(handle))).find(Boolean);
      return { id: item.handles.join("+"), polygon: item.points.map(toLocal), vehicle: tag?.vehicle,
        accessible: tag?.accessible, charging: tag?.charging };
    });
    const fixedIds = new Set(fixedStalls.map(stall => stall.id.split("+")).flat().map(upper));
    const specialStalls = rings(await paths("专用车辆泊位", options.specialStallLayer), "专用车辆泊位")
      .filter(item => item.handles.every(handle => !fixedIds.has(upper(handle))))
      .map(item => ({ id: item.handles.join("+"), polygon: item.points.map(toLocal), name: options.specialVehicleName }));
    const rampPaths = await paths("坡道中心线", options.rampLayer);
    const rampLines = joinParkingPaths(rampPaths, tolerance, { open: true });
    if (rampLines.length > 1 || rampLines[0]?.closed) throw new Error("坡道图层需要一条连续的开放中心线。");
    if (options.ramp && !rampLines.length) throw new Error("录入坡道尺寸后，请指定坡道中心线图层。");
    if (rampLines.length && !options.ramp) throw new Error("请补齐坡道宽度、坡度、方向和转弯条件。");
    await current(source);
    signal.throwIfAborted();
    return { source, origin, metersPerUnit, warnings, options,
      input: { boundary: boundary.map(toLocal), entrances: gates.map((gate, index) => ({ id: `gate-${index + 1}`,
        start: toLocal(gate.start), end: toLocal(gate.end), direction: gate.direction })),
      ...(ranges.length && { entranceRanges: ranges.map(({ start, end, ...range }, index) => ({
        ...range, id: `gate-range-${index + 1}`, start: toLocal(start), end: toLocal(end),
      })) }),
      obstacles, columns, orientations, preserveGreen, treeCanopy, fixedStalls, protectedCirculation, specialStalls,
      green: options.greenery, greenWidth: options.greenWidth,
      accessibleAccess: options.accessibleAnchor?.length ? toLocal(options.accessibleAnchor) : undefined,
      chargerAccess: options.evAnchor?.length ? toLocal(options.evAnchor) : undefined,
      floorSlopePercent: options.siteSlopePercent, clearHeight: options.clearHeight ?? options.ramp?.clearHeight,
      floor: options.floor, chargerEquipment: options.chargerEquipment, chargingContext: options.chargingContext,
      ramp: options.ramp && { path: rampLines[0].points.map(toLocal), width: options.ramp.clearWidth,
        slopePercent: options.ramp.slopePercent, curve: options.ramp.shape === "curved", twoWay: options.ramp.direction === "two",
        innerRadius: options.ramp.minInnerRadius, entryTransitionLength: options.ramp.bufferLength, exitTransitionLength: options.ramp.bufferLength },
      goals: parkingGoals(options),
      layoutIds: options.layoutIds },
    };
  }

  async function prepareBuilding(options, { info, source, metersPerUnit }, signal, channel, deadline) {
    if (!(metersPerUnit > 0 && Number.isFinite(metersPerUnit))) return { missing: ["图纸比例（每图纸单位的米数）"] };
    if (options.scene !== "underground" || options.levels.length < 2) return { missing: ["至少两个地下楼层及其边界图层或句柄"] };
    if (!options.rampLinks?.length) return { missing: ["连接楼层的固定坡道及两端接口"] };
    const geometry = geometryReader(info, signal, metersPerUnit);
    const { paths, rings, tolerance } = geometry;
    const levels = [], warnings = [];
    let origin;
    const toLocal = point => [(point[0] - origin[0]) * metersPerUnit, (point[1] - origin[1]) * metersPerUnit];
    for (const level of options.levels) {
      if (!level.boundaryLayer && !level.boundaryHandles?.length)
        return { missing: [`${parkingFloorLabel(level.floor)} 的闭合边界图层或句柄`] };
      const { floor, fireZoneLayer, evacuationPathLayer, evacuationExits, fireCompartmentMaxArea, evacuationMaxDistanceMeters, ...config } = level;
      const prepared = await prepare({ ...config, floor, scene: options.scene, metersPerUnit, preference: options.preference,
        chargerEquipment: options.chargerEquipment, layoutIds: options.layoutIds }, signal, channel, deadline, { info, origin });
      if (prepared.missing) return { ...prepared, missing: prepared.missing.map(message => `${parkingFloorLabel(floor)}：${message}`) };
      origin = prepared.origin;
      warnings.push(...prepared.warnings);
      const fireCompartments = rings(await paths("防火分区", fireZoneLayer), "防火分区").map(item => item.points.map(toLocal));
      const evacuationPaths = (await paths("疏散路径", evacuationPathLayer)).map(item => item.points.map(toLocal));
      levels.push({ floor, input: prepared.input, fireCompartments, fireCompartmentMaxArea, evacuationPaths, evacuationMaxDistanceMeters,
        evacuationExits: evacuationExits?.map(toLocal) });
    }
    const rampLinks = [];
    for (const { from, to, centerlineLayer, footprintLayers, ...link } of options.rampLinks) {
      const centerline = joinParkingPaths(await paths(`坡道 ${link.id} 中心线`, centerlineLayer), tolerance, { open: true });
      if (centerline.length > 1 || centerline[0]?.closed) return { missing: [`坡道 ${link.id} 应指定一条连续开放的中心线`] };
      const footprints = [];
      for (const { floor, layer } of footprintLayers ?? []) {
        for (const ring of rings(await paths(`坡道 ${link.id} 预留轮廓`, layer), "坡道预留轮廓")) {
          footprints.push({ floor, polygon: ring.points.map(toLocal) });
        }
      }
      const endpoint = ({ floor, center, approach }) => ({ floor, center: toLocal(center), approach: approach?.length ? toLocal(approach) : undefined });
      rampLinks.push({ ...link, from: endpoint(from), to: endpoint(to), path: centerline[0]?.points.map(toLocal), footprints });
    }
    await current(source);
    signal.throwIfAborted();
    return { source, origin, metersPerUnit, options, warnings: [...warnings, ...geometry.warnings],
      input: { boundary: levels[0].input.boundary, entrances: levels.flatMap(({ input }) => input.entrances), levels, rampLinks,
        goals: parkingGoals(options), chargingContext: options.chargingContext } };
  }

  async function jev(summary, source, signal) {
    if (!summary) return { source: "local" };
    try { return await post("parking/decision", summary, { workspace: source.workspace, signal }); }
    catch { signal.throwIfAborted(); return { source: "local" }; }
  }

  function drawingFeatures(features, prepared) {
    const { metersPerUnit } = prepared;
    const pointToDrawing = point => drawingPoint(point, prepared);
    const toDrawing = ring => ring.map(pointToDrawing);
    return features.map(feature => {
      const kind = feature.retained && feature.kind === "stall" ? "fixed"
        : feature.kind === "turnaround" ? "turn"
        : feature.kind === "charging" || feature.kind === "stall" && feature.charging
          ? ({ fast: "evFast", ready: "evReady", installed: "ev", direct: "evDirect" }[feature.charging] ?? "ev")
          : feature.kind === "stall" && feature.accessible ? "accessible" : feature.kind;
      return { ...feature, kind, polygon: toDrawing(feature.polygon), ...(feature.holes && { holes: feature.holes.map(toDrawing) }),
        ...(feature.strokes && { strokes: feature.strokes.map(stroke => stroke.center
          ? { ...stroke, center: pointToDrawing(stroke.center), radius: stroke.radius / metersPerUnit }
          : { from: pointToDrawing(stroke.from), to: pointToDrawing(stroke.to) }) }) };
    });
  }

  function displayMetrics(metrics, prepared) {
    return { total: metrics.total, newCount: metrics.newStalls, retainedCount: metrics.retained, byVehicle: metrics.vehicles,
      accessible: metrics.accessible, evInstalled: metrics.chargingInstalled, evReady: metrics.chargingReady,
      evFast: metrics.chargingFast ?? 0, evDirectBuild: metrics.chargingDirectBuild,
      greenArea: metrics.greenArea, routeLength: metrics.driveLength,
      minAisleWidth: metrics.minimumAisle, shortfall: metrics.shortfall, connected: metrics.connectedStalls,
      ...(metrics.circulation && { circulation: metrics.circulation }),
      ...(metrics.topology && { topology: drawingTopology(metrics.topology, prepared) }) };
  }

  async function previewPlan(options, { channel, deadline } = {}) {
    if (job) throw new Error("停车排布正在运行，请等待或取消。");
    const controller = new AbortController();
    const signal = channel ? AbortSignal.any([channel.abort.signal, controller.signal]) : controller.signal;
    const timeout = setTimeout(() => controller.abort(new Error("停车排布超时，请缩小范围或减少模板。")),
      deadline ? Math.max(0, deadline - Date.now() - 500) : 100_000);
    job = controller;
    panel.show(true);
    panel.updateProgress("正在读取停车范围和场地条件");
    try {
      const prepared = await lock(async () => {
        await discardBeforeDrawingChange(undefined, channel);
        panel.clearResult();
        panel.updateProgress("正在读取停车范围和场地条件");
        return prepare(options, signal, channel, deadline);
      });
      if (prepared.missing) {
        const result = { status: "needs_input", missing: prepared.missing, candidates: [], diagnostics: [],
          ...(prepared.invalidGeometry && { invalidGeometry: true }) };
        panel.setResult(result);
        return { ...result, displayedInCad: false };
      }
      const assessment = await runParkingWorker("assess", { options, input: prepared.input }, signal);
      panel.updateProgress("正在选择适用的排布模板");
      const strategy = await jev(assessment.summary, prepared.source, signal);
      const output = await runParkingWorker("layout", { options, input: prepared.input, strategy }, signal,
        ({ done, total }) => panel.updateProgress(`正在检查候选方案 ${done} / ${total}`));
      signal.throwIfAborted();
      const candidates = output.candidates.map(candidate => {
        const layoutCounts = {};
        for (const feature of candidate.features) {
          if (feature.kind === "stall" && feature.layoutId) layoutCounts[feature.layoutId] = (layoutCounts[feature.layoutId] || 0) + 1;
        }
        return { ...candidate, layoutCounts, metrics: { ...displayMetrics(candidate.metrics, prepared), canopyRatio: assessment.canopyRatio },
          ...(candidate.entrances && { entrances: candidate.entrances.map(({ start, end, direction }) => ({
            center: drawingPoint(start.map((value, i) => (value + end[i]) / 2), prepared),
            widthMeters: Math.hypot(end[0] - start[0], end[1] - start[1]), direction,
          })) }),
          ...(candidate.floors && { floors: candidate.floors.map(({ floor, metrics, recipe, requested }) => ({
            floor, metrics: displayMetrics(metrics, prepared), recipe, requested,
          })) }),
          ...(candidate.interiorFillets && { interiorFillets: { ...candidate.interiorFillets,
            reviews: candidate.interiorFillets.reviews?.map(review => ({ ...review, point: drawingPoint(review.point, prepared) })) } }),
          features: drawingFeatures(candidate.features, prepared), diagnostics: diagnosticMessages(candidate, prepared) };
      });
      if (candidates.some(candidate => candidate.features.length > CANDIDATE_FEATURE_LIMIT)) throw new Error("方案图元数量过多，请分区预览。");
      const targetMatches = candidates.filter(candidate => (candidate.metrics.shortfall?.total ?? 0) === 0);
      const targetPool = targetMatches.length ? targetMatches : candidates;
      const capacity = targetPool.find(candidate => candidate.comparisonRole === "capacity");
      const eligible = capacity ? targetPool.filter(candidate => candidate.metrics.total >= capacity.metrics.total) : targetPool;
      const recommendation = eligible.length > 1 ? await jev({ stage: "recommend", preference: options.preference || "balanced",
        engineeringGaps: output.engineeringReview?.filter(item => item.status === "needs_input").map(item => item.id),
        candidates: eligible.map(({ id, metrics, layoutIds, layoutCounts, alignedRows, interiorFillets, perimeterGreenBelt }, index) => {
          const { connected, shortfall, evDirectBuild, canopyRatio, topology, ...decisionMetrics } = metrics;
          if (topology) {
            const { stronglyConnectedComponents, loopRegions, loopLaneMeters } = topology;
            decisionMetrics.topology = { stronglyConnectedComponents, loopRegions, loopLaneMeters };
          }
          const { reviews, ...counts } = interiorFillets ?? {};
          return { id, metrics: decisionMetrics, layoutIds, layoutCounts, ...(interiorFillets && { interiorFillets: counts }),
            perimeterGreenBelt, localRank: index + 1, alignedRows };
        }) }, prepared.source, signal) : { source: "local" };
      const result = { planId: candidates.length ? crypto.randomUUID() : undefined, candidates,
        recommendedId: eligible.find(candidate => candidate.id === recommendation.candidateId)?.id ?? eligible[0]?.id,
        diagnostics: [...prepared.warnings, ...diagnosticMessages(output, prepared)], rules: assessment.rules,
        engineeringReview: output.engineeringReview,
        missing: assessment.missing, strategy, recommendation: recommendation.source, nativeLayers: Boolean(candidates.length), search: output.search,
        ...(output.requestedTotal !== undefined && { requestedTotal: output.requestedTotal }) };
      await lock(async () => {
        const source = { ...prepared.source, result };
        const state = await current(source);
        signal.throwIfAborted();
        if (state.running) throw new Error("请先结束正在执行的 CAD 命令。");
        if (!result.planId) return;
        panel.updateProgress("正在为每个方案建立 CAD 预览图层");
        const guard = nativeGuard(source);
        source.native = await createParkingPreviewLayers(execute, result.planId, candidates, result.recommendedId, guard);
        source.selectedId = result.recommendedId;
        preview = source;
        trackRevision(source, await snapshot(), channel);
        for (const candidate of candidates) candidate.previewLayer = source.native.candidates.find(layer => layer.id === candidate.id)?.layer;
        if (signal.aborted) {
          await discardBeforeDrawingChange();
          signal.throwIfAborted();
        }
      });
      panel.setResult(result);
      return resultSummary(result);
    } catch (error) {
      if (getBinding().visible) panel.showError(error.message || "停车排布失败。");
      throw error;
    } finally {
      clearTimeout(timeout);
      if (job === controller) job = undefined;
    }
  }

  async function applyPlan({ planId, candidateId }, { channel, deadline } = {}) {
    if (job) throw new Error("请等待排布完成后再应用方案。");
    return lock(async () => {
      if (applied?.planId === planId && applied.candidateId === candidateId) {
        await current(applied.source);
        return applied.result;
      }
      if (!preview || preview.result.planId !== planId) {
        if (!channel) throw new Error("停车预览已过期，请重新生成方案。");
        return { status: "needs_preview", displayedInCad: false,
          message: "原方案已失效。请根据当前图纸重新预览，并请用户确认新方案后再写入。" };
      }
      const source = preview, candidate = source.result.candidates.find(value => value.id === candidateId);
      if (!candidate) throw new Error("请指定此预览中的候选方案。");
      assertChannel(channel, source, deadline);
      if ((candidate.metrics.shortfall?.total ?? 0) > 0) {
        const message = "该方案仅供查看。请确认调整目标车位数并重新预览，再应用方案。";
        if (!channel) throw new Error(message);
        return { status: "target_shortfall", message, displayedInCad: true };
      }
      const dxf = parkingPlanDxf(planId, candidate.features);
      const state = await current(source);
      if (state.running) throw new Error("请完成正在执行的 CAD 命令后再应用方案。");
      assertChannel(channel, source, deadline);
      if (deadline && deadline - Date.now() <= CAD_TIMEOUT_RESERVE) throw new Error("CAD 导入操作已接近超时，请重新应用方案。");
      await discardBeforeDrawingChange(undefined, channel);
      if (channel) channel.abort.signal.throwIfAborted();
      const imported = await execute("import", { name: "parking-mode.dxf", data: dxf.data, at: [0, 0], scale: 1 });
      let updated = await snapshot();
      if (imported.imported !== dxf.count || imported.handles?.length !== dxf.count) {
        if (sameDrawing(source, updated) && source.revision !== updated.active?.revision) await execute("undo");
        preview = undefined;
        panel.clearResult("导入图元数量与预览不一致，请重新检查图纸。");
        throw new Error("导入图元数量与预览不一致。请检查当前图纸后重新生成方案。");
      }
      const importedHandles = new Set(imported.handles.map(upper));
      if (sameDrawing(source, updated) && selectionHandles(updated.selection).some(handle => importedHandles.has(upper(handle)))) {
        // CADCraft selects imported entities as a batch. Clear the highlight for layer colors and linework.
        await execute("select", { clear: true }).catch(() => {});
        updated = await snapshot();
      }
      const result = { planId, candidateId, count: imported.imported, layers: dxf.layers, displayedInCad: true };
      applied = { planId, candidateId, source: { ...source, revision: updated.active.revision }, result };
      if (channel) channel.revision = updated.active.revision;
      preview = undefined;
      panel.clearResult(`已应用方案，共写入 ${result.count} 个图元。可在 CAD 中整批撤销。`);
      onApplied?.(result);
      return result;
    });
  }

  async function overlayView() {
    const source = preview;
    if (!source || !getBinding().visible) return null;
    const state = await snapshot();
    if (preview !== source) return null;
    let matches = sameDrawing(source, state) && source.revision === state.active?.revision;
    if (matches && Date.now() - lastSpaceCheck > 600 && !state.running) {
      const drawing = await request("drawing.inspect", { entities: false });
      if (preview !== source) return null;
      matches = source.space === drawing.space && !drawing.blockEditor;
      lastSpaceCheck = Date.now();
    }
    if (!matches) {
      clear("图纸已切换或修改，请重新生成停车预览。");
      return null;
    }
    const view = await execute("view.get");
    return preview === source ? { view: { ...state.view, ...view }, canvasRect: state.canvasRect, window: state.window } : null;
  }

  return { panel, clear, cancel, scan, previewPlan, applyPlan, discardBeforeDrawingChange,
    hasNativePreview: state => Boolean(preview?.native && (!state || sameDrawing(preview, state))) };
}
