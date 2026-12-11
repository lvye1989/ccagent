import { formatParkingRanges, parseParkingRanges, toCenterGate } from "./parking-gate-input.js";
import { mountParkingLevelEditor } from "./parking-level-editor.js";

const uses = [
  ["public", "公共停车场"], ["residential", "住宅配套"], ["commercial", "商业配套"], ["office", "办公"],
  ["school", "学校"], ["hospital", "医院"], ["cultural", "文化设施"], ["sports", "体育设施"],
  ["transport", "交通枢纽"], ["fleet", "车队或专用场站"], ["park", "公园"],
];
const directionLabels = { both: "双向", entry: "仅进", exit: "仅出" };
const directionOptions = Object.entries(directionLabels);

function create(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

function selectOptions(select, values, current) {
  select.replaceChildren(...values.map(([value, text]) => {
    const option = create("option", text);
    option.value = value;
    return option;
  }));
  select.value = current ?? "";
}

function labeledInput(group, label, name, input, props) {
  const wrapper = create("label", label);
  Object.assign(input, props);
  input.name = name;
  wrapper.append(input);
  group.append(wrapper);
  return input;
}

/** Render an inline interaction so the adjacent CAD canvas stays available for picking. */
export function createParkingQuestionCard(request, { onPick, onInspect, onSubmit, onCancel }) {
  const { draft = {}, missing = [] } = request;
  let drawing = request.drawing;
  let controller, busy = false, disposed = false, widthEdited = false;
  const form = create("form");
  form.className = "parking-question-card";
  form.setAttribute("aria-label", "确认停车排布条件");
  const fields = new Map();
  const status = create("p");
  status.className = "parking-card-status";
  status.setAttribute("role", "status");
  status.hidden = true;

  function report(message, error = false) {
    if (disposed) return;
    status.textContent = message;
    status.dataset.error = String(error);
    status.hidden = !message;
  }
  function section(title) {
    const fieldset = create("fieldset"), controls = create("div");
    controls.className = "parking-card-fields";
    fieldset.append(create("legend", title), controls);
    form.append(fieldset);
    return controls;
  }
  function field(group, label, name, input, props) {
    labeledInput(group, label, name, input, props);
    fields.set(name, input);
    return input;
  }
  function choice(group, label, name, choices, value, required = false) {
    const input = field(group, label, name, create("select"), { required });
    selectOptions(input, choices, value);
    return input;
  }
  function text(group, label, name, value = "", placeholder = "") {
    return field(group, label, name, create("input"), { type: "text", value, placeholder, maxLength: 80 });
  }
  function number(group, label, name, value, { min = 0, max = 10_000, step = 1, required = false, placeholder = "" } = {}) {
    return field(group, label, name, create("input"), { type: "number", value: value ?? "", min, max, step, required, placeholder });
  }
  const value = name => fields.get(name).value.trim();
  const numeric = name => value(name) ? Number(value(name)) : undefined;

  const title = create("h3", "确认停车排布条件");
  const drawingName = create("p", drawing?.title);
  drawingName.className = "parking-card-drawing";
  form.append(title, drawingName);
  if (missing.length) {
    const note = create("p", `需要补齐 ${missing.join("、")}`);
    note.className = "parking-card-note";
    form.append(note);
  }

  const road = section("车辆出入口");
  const method = choice(road, "确定方式", "gateMethod", [["layer", "使用图上标注"], ["pick", "在 CAD 画布点选"], ["coordinates", "输入中心点"]],
    draft.entrances?.length ? "coordinates" : (draft.entranceLayer || drawing?.suggestions?.entranceLayer ? "layer" : "pick"));
  const gateLayer = choice(road, "道路开口标注图层", "entranceLayer", [], "");
  const direction = choice(road, "通行方向", "entranceDirection", directionOptions, draft.entranceDirection ?? "both");
  const gateCount = number(road, "本次点选数量", "gateCount", 1, { min: 1, max: 24 });
  const gateWidth = number(road, "开口净宽（米）", "gateWidth", 7, { min: 0.1, max: 1000, step: "any" });
  const pickButton = create("button", "界面交互的方式确定");
  pickButton.className = "secondary-button";
  pickButton.type = "button";
  road.append(pickButton);
  const roadHint = create("small", "在边界上点击一次，确定一个开口的中心。");
  roadHint.className = "parking-card-wide";
  road.append(roadHint);
  const gateList = create("div");
  gateList.className = "parking-card-gates parking-card-wide";
  gateList.setAttribute("role", "group");
  gateList.setAttribute("aria-label", "已设置的出入口");
  const addGateButton = create("button", "添加出入口");
  addGateButton.type = "button";
  addGateButton.className = "secondary-button";
  road.append(gateList, addGateButton);
  const rows = [];
  const rangeSettings = create("details");
  rangeSettings.className = "parking-card-wide";
  rangeSettings.open = Boolean(draft.entranceRanges?.length);
  rangeSettings.append(create("summary", "允许开口边段（可选）"));
  const ranges = labeledInput(rangeSettings, "每行填写边段两端、净宽（米）、方向", "entranceRanges", create("textarea"), {
    rows: 2, spellcheck: false, maxLength: 6000, value: formatParkingRanges(draft.entranceRanges ?? []),
    placeholder: "10,0 → 30,0  6 米  仅进",
  });
  const pickRange = create("button", "在图纸上点选边段两端");
  pickRange.type = "button";
  pickRange.className = "secondary-button";
  rangeSettings.append(pickRange);
  road.append(rangeSettings);

  function addGateRow(gate, { picked = false } = {}) {
    const meters = numeric("metersPerUnit");
    const legacy = gate?.start && gate?.end;
    const initial = gate && toCenterGate(gate, meters > 0 ? meters : 1);
    const row = create("div");
    row.className = "parking-card-gate-row";
    const centerText = initial?.center.map(n => Number(n.toFixed(6))).join(", ") ?? "";
    const center = labeledInput(row, "中心点坐标（X, Y）", "gateCenter", create("input"), {
      type: "text", value: centerText, placeholder: "X, Y", required: true, maxLength: 80,
    });
    const width = labeledInput(row, "开口净宽（米）", "gateWidthMeters", create("input"), {
      type: "number", min: .001, max: 1000, step: "any", required: true,
    });
    const role = labeledInput(row, "进出方向", "gateDirection", create("select"));
    selectOptions(role, directionOptions, initial?.direction ?? direction.value);
    const remove = create("button", "删除");
    remove.type = "button";
    remove.className = "secondary-button";
    remove.setAttribute("aria-label", "删除此出入口");
    row.append(remove);
    const entry = { row, center, centerText, exactCenter: initial?.center, width, role, picked, legacy: legacy ? gate : undefined };
    setRowWidth(entry, legacy && !(meters > 0) ? undefined : initial?.widthMeters ?? Number(gateWidth.value));
    for (const event of ["input", "change"]) width.addEventListener(event, () => {
      entry.legacy = undefined;
      entry.exactWidth = undefined;
    });
    remove.addEventListener("click", () => {
      rows.splice(rows.indexOf(entry), 1);
      row.remove();
      syncFields();
    });
    rows.push(entry);
    gateList.append(row);
    return entry;
  }

  function setRowWidth(entry, width) {
    entry.exactWidth = width;
    entry.widthText = Number.isFinite(width) ? String(Number(width.toPrecision(12))) : "";
    entry.width.value = entry.widthText;
  }

  function readGates() {
    return rows.map(({ center, centerText, exactCenter, width, widthText, exactWidth, role }, i) => {
      const pieces = center.value.trim().split(/[,，]/).map(s => s.trim());
      const point = center.value === centerText && exactCenter ? exactCenter : pieces.map(Number);
      if (pieces.length !== 2 || pieces.some(s => !s) || !point.every(Number.isFinite))
        throw new Error(`第 ${i + 1} 个出入口需要有效的中心点坐标 X, Y。`);
      const widthMeters = width.value === widthText && exactWidth !== undefined ? exactWidth : Number(width.value);
      if (!(widthMeters > 0 && widthMeters <= 1000)) throw new Error(`请核对第 ${i + 1} 个出入口的净宽（米）。`);
      return { center: point, widthMeters, direction: role.value };
    });
  }

  const demand = section("停车需求");
  choice(demand, "场景", "scene", [["", "选择场景"], ["outdoor", "地面室外"], ["indoor", "地上室内"], ["underground", "地下"]], draft.scene, true);
  choice(demand, "停车场用途", "use", [["", "选择用途"], ...uses], draft.use, true);
  const preference = choice(demand, "方案优先目标", "preference", [["", "综合比较"], ["capacity", "车位容量"],
    ["greenery", "绿化面积"], ["circulation", "缩短进出路径"], ["internal-curbs", "内部圆角完整"]], draft.preference);
  choice(demand, "建设情况", "project", [["new", "新建"], ["retrofit", "改造"], ["existing", "既有场地"]], draft.project ?? "new", true);
  text(demand, "项目城市", "city", draft.city, "留空采用全国规则");
  number(demand, "目标车位数", "total", draft.total, { placeholder: "留空按容量排布" });
  number(demand, "无障碍车位", "accessible", draft.accessible, { placeholder: "留空按适用规则" });
  number(demand, "实装充电位", "evInstalled", draft.evInstalled, { placeholder: "留空按适用规则" });
  number(demand, "具备或预留充电位", "evReady", draft.evReady, { placeholder: "含实装车位" });
  const greenery = choice(demand, "室外绿化", "greenery", [["", "新建布置周界绿带，改造保留现状"], ["true", "沿用地边界布置绿带，出入口留空"], ["false", "仅保留现有绿地"]],
    draft.greenery == null ? "" : String(draft.greenery));
  const greenArea = number(demand, "目标绿地面积（㎡）", "greenArea", draft.greenArea, { max: 1e8, step: "any", placeholder: "留空按可用空间布置" });
  const greenWidth = number(demand, "绿带从边界向内偏移（米）", "greenWidth", draft.greenWidth,
    { min: .001, max: 1000, step: "any", placeholder: "默认 3" });
  const region = choice(demand, "上海公共停车场地区", "regionClass", [["", "选择地区"], ["1", "一类地区"], ["2", "二类地区"], ["3", "三类地区"]], draft.regionClass == null ? "" : String(draft.regionClass));
  const housing = choice(demand, "北京住宅类型", "housingType", [["", "选择类型"], ["commercial", "商品住房"], ["saleSubsidized", "出售型保障性住房"], ["otherSubsidized", "其他保障性住房"]], draft.housingType);
  const direct = choice(demand, "北京住宅充电建设", "directBuild", [["", "选择建设方式"], ["true", "直接建设"], ["false", "预留建设条件"]], draft.directBuild == null ? "" : String(draft.directBuild));

  const geometry = section("图纸范围和单位");
  choice(geometry, "布置范围", "boundaryScope", [["", "确认图框范围"], ["site", "整个场地"], ["zone", "选定局部区域"]], draft.boundaryScope, true);
  const boundary = choice(geometry, "采用的闭合边界", "boundary", [], "", true);
  const unit = number(geometry, "每图纸单位对应米数", "metersPerUnit", draft.metersPerUnit ?? drawing?.metersPerUnit,
    { min: 1e-9, max: 100_000, step: "any", required: true });
  const unitHint = create("small");
  unitHint.className = "parking-card-wide";
  geometry.append(unitHint);
  const levelSettings = create("details");
  levelSettings.className = "parking-card-wide";
  levelSettings.open = Boolean(draft.levels?.length);
  levelSettings.append(create("summary", "同一图纸的地下楼层和固定坡道"));
  geometry.append(levelSettings);
  const floorEditor = mountParkingLevelEditor(levelSettings, draft);
  const refresh = create("button", "读取画布当前选择");
  refresh.className = "secondary-button";
  refresh.type = "button";
  refresh.hidden = typeof onInspect !== "function";
  geometry.append(refresh);
  const curbSettings = create("details");
  curbSettings.className = "parking-card-curbs";
  curbSettings.open = Boolean(draft.entranceCurbRadius || draft.internalCurbRadius);
  const curbs = create("div");
  curbs.className = "parking-card-fields";
  curbSettings.append(create("summary", "路缘圆角（可选）"), curbs);
  form.append(curbSettings);
  const curbRadius = number(curbs, "出入口半径（米）", "entranceCurbRadius", draft.entranceCurbRadius,
    { min: 0.01, max: 1000, step: "any", placeholder: "留空按车型和可用空间试配" });
  const internalRadius = number(curbs, "内部路口和车道尽端半径（米）", "internalCurbRadius", draft.internalCurbRadius,
    { min: 0.001, max: 1000, step: "any", placeholder: "留空自动试配，填写后按指定值校验" });

  const actions = create("div");
  actions.className = "parking-card-actions";
  const cancel = create("button", "取消"), submit = create("button", "确认停车条件");
  cancel.type = "button";
  cancel.className = "secondary-button";
  submit.className = "primary-button";
  actions.append(cancel, submit);
  form.append(status, actions);

  const boundaries = new Map();
  function setDrawing(next, { preferSelection = false } = {}) {
    drawing = next;
    drawingName.textContent = drawing?.title ?? "";
    const layers = drawing?.layers ?? [];
    const choices = [["", "选择轮廓或图层"]];
    boundaries.clear();
    if (drawing?.selectedHandles?.length) {
      boundaries.set("selected", { boundaryHandles: drawing.selectedHandles });
      choices.push(["selected", `画布当前选择（${drawing.selectedHandles.length} 个图元）`]);
    }
    for (const [index, candidate] of (drawing?.boundaryCandidates ?? []).entries()) {
      const handles = candidate.handles ?? (candidate.handle ? [candidate.handle] : []);
      if (!handles.length) continue;
      const key = `shape-${index}`;
      boundaries.set(key, { boundaryHandles: handles });
      choices.push([key, candidate.label || `闭合轮廓 ${index + 1} · ${candidate.layer || handles[0]}`]);
    }
    if (draft.boundaryHandles?.length) {
      boundaries.set("draft", { boundaryHandles: draft.boundaryHandles });
      choices.push(["draft", "已确认的轮廓"]);
    }
    for (const layer of layers) {
      const key = `layer:${layer}`;
      boundaries.set(key, { boundaryLayer: layer });
      choices.push([key, `图层 · ${layer}`]);
    }
    const named = draft.boundaryLayer ?? drawing?.suggestions?.boundaryLayer;
    const fallback = draft.boundaryLayer && boundaries.has(`layer:${named}`) ? `layer:${named}`
      : boundaries.has("shape-0") && drawing?.boundaryCandidates?.length === 1 ? "shape-0"
      : named && boundaries.has(`layer:${named}`) ? `layer:${named}` : "";
    const target = preferSelection && boundaries.has("selected") ? "selected" : boundaries.has(boundary.value) ? boundary.value
      : draft.boundaryHandles?.length ? "draft" : draft.boundaryLayer && boundaries.has(`layer:${draft.boundaryLayer}`) ? `layer:${draft.boundaryLayer}`
      : boundaries.has("selected") ? "selected" : fallback;
    selectOptions(boundary, choices, target);
    const oldLayer = gateLayer.value || draft.entranceLayer || drawing?.suggestions?.entranceLayer;
    selectOptions(gateLayer, [["", "选择标注图层"], ...layers.map(layer => [layer, layer])], oldLayer);
    unitHint.textContent = drawing?.metersPerUnit ? `原图声明每单位 ${drawing.metersPerUnit} 米${drawing.unitsLabel ? `（${drawing.unitsLabel}）` : ""}。确认或更正后提交。`
      : "原图未声明单位。米填 1，毫米填 0.001，英寸填 0.0254。";
  }
  setDrawing(drawing);
  for (const gate of draft.entrances ?? []) addGateRow(gate);

  function syncFields() {
    const picked = method.value === "pick";
    const layer = method.value === "layer";
    const multi = value("scene") === "underground" && floorEditor.active();
    levelSettings.hidden = value("scene") !== "underground";
    for (const control of levelSettings.querySelectorAll("input,select,textarea,button")) control.disabled = levelSettings.hidden;
    road.closest("fieldset").hidden = multi;
    rangeSettings.hidden = value("scene") !== "outdoor";
    ranges.disabled = rangeSettings.hidden || multi || busy || Boolean(controller);
    pickRange.hidden = typeof onPick !== "function";
    pickRange.disabled = ranges.disabled;
    const rangePicking = !rangeSettings.hidden && rangeSettings.open;
    gateCount.closest("label").hidden = !picked;
    gateWidth.closest("label").hidden = !picked && !rangePicking;
    gateLayer.closest("label").hidden = !layer;
    gateList.hidden = layer || !rows.length;
    for (const input of gateList.querySelectorAll("input, select, button")) input.disabled = multi || layer || busy || Boolean(controller);
    addGateButton.hidden = method.value !== "coordinates";
    addGateButton.disabled = rows.length >= 24 || busy || Boolean(controller);
    direction.closest("label").hidden = !picked && !layer && !rangePicking;
    gateCount.disabled = !picked;
    gateWidth.disabled = !picked && !rangePicking;
    gateLayer.disabled = !layer;
    pickButton.hidden = !picked || typeof onPick !== "function";
    roadHint.hidden = !picked;
    greenery.closest("label").hidden = greenery.disabled = value("scene") !== "outdoor";
    curbSettings.hidden = curbRadius.disabled = internalRadius.disabled = value("scene") !== "outdoor";
    preference.querySelector('[value="internal-curbs"]').disabled = internalRadius.disabled;
    if (internalRadius.disabled && preference.value === "internal-curbs") preference.value = "";
    greenArea.closest("label").hidden = greenArea.disabled = greenery.disabled || greenery.value === "false"
      || (greenery.value === "" && value("project") !== "new");
    greenWidth.closest("label").hidden = greenWidth.disabled = greenArea.disabled;
    const beijing = /北京|beijing/i.test(value("city")) && value("use") === "residential" && value("project") === "new";
    region.closest("label").hidden = !(/上海|shanghai/i.test(value("city")) && value("use") === "public" && value("project") !== "existing");
    housing.closest("label").hidden = direct.closest("label").hidden = !beijing;
    region.disabled = region.closest("label").hidden;
    housing.disabled = direct.disabled = !beijing;
    submit.disabled = busy || Boolean(controller);
    pickButton.disabled = busy || Boolean(controller);
    refresh.disabled = busy || Boolean(controller);
    boundary.disabled = multi;
    boundary.required = !multi;
    fields.get("boundaryScope").required = !multi;
    fields.get("boundaryScope").disabled = multi;
  }
  syncFields();
  rangeSettings.addEventListener("toggle", syncFields);
  addGateButton.addEventListener("click", () => {
    const entry = addGateRow();
    syncFields();
    entry.center.focus();
  });
  method.addEventListener("change", () => {
    controller?.abort();
    if (method.value === "coordinates" && !rows.length) addGateRow();
    if (method.value === "pick") {
      for (const entry of rows.filter(entry => !entry.center.value.trim())) {
        rows.splice(rows.indexOf(entry), 1);
        entry.row.remove();
      }
    }
  });

  function boundaryInput() {
    const chosen = boundaries.get(boundary.value);
    if (!chosen) throw new Error("请先确认要布置的闭合轮廓或图层。");
    const metersPerUnit = numeric("metersPerUnit");
    if (!(metersPerUnit > 0) || !Number.isFinite(metersPerUnit)) throw new Error("请先确认图纸单位。");
    return { ...chosen, metersPerUnit };
  }

  direction.addEventListener("change", () => {
    if (!widthEdited) gateWidth.value = direction.value === "both" ? "7" : "5";
  });
  gateWidth.addEventListener("input", () => { widthEdited = true; });
  gateWidth.addEventListener("change", () => { widthEdited = true; });
  function clearGateRows() {
    rows.length = 0;
    gateList.replaceChildren();
    syncFields();
  }
  boundary.addEventListener("change", () => {
    controller?.abort();
    if (rows.length || ranges.value) {
      clearGateRows();
      ranges.value = "";
      report("范围已更改，请重新确定出入口。");
    }
  });
  unit.addEventListener("change", () => {
    controller?.abort();
    const meters = numeric("metersPerUnit");
    for (const entry of rows.filter(entry => entry.legacy))
      setRowWidth(entry, meters > 0 ? toCenterGate(entry.legacy, meters).widthMeters : undefined);
    for (const entry of rows.filter(entry => entry.picked)) {
      rows.splice(rows.indexOf(entry), 1);
      entry.row.remove();
      report("图纸单位已更改，请重新点选出入口。");
    }
  });
  form.addEventListener("input", syncFields);
  form.addEventListener("change", syncFields);
  refresh.addEventListener("click", async () => {
    try {
      const current = await onInspect();
      if (disposed) return;
      if (current?.id !== drawing?.id) throw new Error("活动图纸已切换，请在目标图纸旁重新开始排布。");
      const previous = boundaries.get(boundary.value);
      setDrawing(current, { preferSelection: true });
      if (JSON.stringify(previous) !== JSON.stringify(boundaries.get(boundary.value))) {
        clearGateRows();
        ranges.value = "";
      }
      report(current.selectedHandles?.length ? "已读取画布选择。" : "画布当前没有选中的图元。");
    } catch (error) { report(error.message, true); }
  });

  pickButton.addEventListener("click", async () => {
    try {
      const selected = boundaryInput();
      const count = numeric("gateCount"), widthMeters = numeric("gateWidth");
      if (!Number.isInteger(count) || count < 1 || count > 24 || !(widthMeters > 0)) throw new Error("请填写出入口数量及开口净宽。");
      const existing = readGates();
      if (existing.length + count > 24) throw new Error("车辆出入口最多 24 处。");
      controller = new AbortController();
      const { signal } = controller;
      syncFields();
      report("请在 CAD 场地边界上点击开口中心，按 Esc 取消。");
      const points = await onPick({ ...selected, count, widthMeters, direction: direction.value, existing, signal });
      if (disposed || signal.aborted) return;
      for (const gate of points) addGateRow(gate, { picked: true });
      report(`已记录 ${existing.length + points.length} 处出入口，可继续点选或确认。`);
    } catch (error) { report(error.name === "AbortError" ? "已取消画布点选。" : error.message, error.name !== "AbortError"); }
    finally { controller = undefined; if (!disposed) syncFields(); }
  });
  pickRange.addEventListener("click", async () => {
    try {
      const selected = boundaryInput(), existing = parseParkingRanges(ranges.value);
      if (existing.length + rows.length >= 24) throw new Error("车辆出入口最多 24 处。");
      controller = new AbortController();
      const { signal } = controller;
      syncFields();
      report("请点选同一条边界上的两端。");
      const boundaries = await onPick({ ...selected, range: true, widthMeters: numeric("gateWidth"), direction: direction.value, signal });
      if (disposed || signal.aborted) return;
      ranges.value = formatParkingRanges([...existing, ...boundaries]);
      report("已记录可开口边段。");
    } catch (error) { report(error.name === "AbortError" ? "已取消边段点选。" : error.message, error.name !== "AbortError"); }
    finally { controller = undefined; if (!disposed) syncFields(); }
  });
  cancel.addEventListener("click", () => { controller?.abort(); void onCancel(); });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || controller || !form.reportValidity()) return;
    try {
      const building = value("scene") === "underground" ? floorEditor.read() : {};
      const multi = Boolean(building.levels);
      const selected = multi ? { metersPerUnit: numeric("metersPerUnit") } : boundaryInput();
      const layer = !multi && method.value === "layer" ? gateLayer.value : undefined;
      const entries = !multi && method.value !== "layer" ? readGates() : undefined;
      const entranceRanges = value("scene") === "outdoor" ? parseParkingRanges(ranges.value) : [];
      if (!multi && !layer && !entries?.length && !entranceRanges.length) throw new Error("请选择标注图层、固定开口或允许开口的边段。");
      if ((entries?.length ?? 0) + entranceRanges.length > 24) throw new Error("车辆出入口最多 24 处。");
      const options = { ...draft, boundaryLayer: undefined, boundaryHandles: undefined, ...selected,
        boundaryScope: multi ? undefined : value("boundaryScope"), scene: value("scene"), use: value("use"), project: value("project"), city: value("city") || undefined,
        total: numeric("total"), accessible: numeric("accessible"), evInstalled: numeric("evInstalled"), evReady: numeric("evReady"),
        greenery: greenery.disabled || greenery.value === "" ? undefined : greenery.value === "true",
        greenArea: greenArea.disabled ? undefined : numeric("greenArea"),
        greenWidth: greenWidth.disabled ? undefined : numeric("greenWidth"),
        entranceLayer: layer, entrances: entries, entranceDirection: layer ? direction.value : undefined,
        entranceRanges: entranceRanges.length ? entranceRanges : undefined, levels: building.levels, rampLinks: building.rampLinks,
        entranceCurbRadius: curbRadius.disabled ? undefined : numeric("entranceCurbRadius"),
        internalCurbRadius: internalRadius.disabled ? undefined : numeric("internalCurbRadius"),
        preference: preference.value || (draft.preference === "balanced" ? "balanced" : undefined),
        regionClass: region.closest("label").hidden ? undefined : numeric("regionClass"),
        housingType: housing.closest("label").hidden ? undefined : housing.value || undefined,
        directBuild: direct.closest("label").hidden || !direct.value ? undefined : direct.value === "true",
      };
      busy = true;
      syncFields();
      report("");
      await onSubmit(options);
    } catch (error) { report(error.message, true); }
    finally { busy = false; if (!disposed) syncFields(); }
  });
  return { element: form, dispose() { disposed = true; controller?.abort(); form.remove(); } };
}
