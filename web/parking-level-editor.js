import { parkingFloorLabel } from "./parking-cad-io.js";

const ROLES = [["", "选择方向"], ["both", "双向"], ["entry", "仅进"], ["exit", "仅出"]];
const CHOICES = {
  role: ROLES,
  "ramp-direction": [["both", "双向"], ["fromTo", "起始层到终止层"], ["toFrom", "终止层到起始层"]],
  shape: [["straight", "直线"], ["curved", "曲线"]],
};
const LEVEL_FIELDS = [
  ["floor", "楼层编号（B1 填 -1）", "integer", true], ["boundaryLayer", "闭合边界图层", "text"],
  ["boundaryHandles", "边界图元句柄", "list"], ["clearHeight", "最小净高（米）", "positive"],
  ["columnLayer", "柱轮廓图层", "text"], ["gridLayer", "柱网轴线图层", "text"],
  ["fixedLayer", "保留车位图层", "text"], ["fixedHandles", "保留车位句柄", "list"], ["obstacleLayers", "禁布区图层（逗号分隔）", "list"],
  ["fixedTags", "保留车位属性（每行 句柄 车型 无障碍 充电）", "tags"],
  ["entranceLayer", "本层对外开口图层", "text"], ["entranceDirection", "开口图层通行方向", "role"],
  ["entrances", "对外开口（每行 X,Y,净宽,方向）", "openings"],
  ["total", "本楼层车位数", "count"], ["accessible", "本楼层无障碍位", "count"],
  ["vehicleCounts", "本楼层车型配额（每行如 small=20）", "vehicles"],
  ["evInstalled", "本楼层实装充电位", "count"], ["evReady", "本楼层具备充电位", "count"], ["evFast", "本楼层快充位", "count"],
  ["accessibleAnchor", "本楼层无障碍目的地 X,Y", "point"], ["evAnchor", "充电优先区 X,Y", "point"],
  ["fireZoneLayer", "防火分区图层", "text"], ["fireCompartmentMaxArea", "已确认防火分区面积上限（㎡）", "positive"],
  ["evacuationPathLayer", "疏散路径图层", "text"], ["evacuationExits", "疏散出口（每行 X,Y）", "points"],
  ["evacuationMaxDistanceMeters", "已确认疏散距离上限（米）", "positive"],
];
const RAMP_FIELDS = [
  ["id", "坡道标识", "text", true], ["fromFloor", "起始楼层编号", "integer", true], ["fromCenter", "起点接口 X,Y", "point", true],
  ["fromApproach", "起点朝本层车道的参考点 X,Y", "point"], ["toFloor", "终止楼层编号", "integer", true],
  ["toCenter", "终点接口 X,Y", "point", true], ["toApproach", "终点朝本层车道的参考点 X,Y", "point"],
  ["direction", "坡道通行方向", "ramp-direction", true], ["shape", "坡道形式", "shape", true],
  ["clearWidth", "净宽（米）", "positive", true], ["clearHeight", "净高（米）", "positive", true], ["slopePercent", "纵坡（%）", "nonnegative", true],
  ["minInnerRadius", "曲线内缘半径（米）", "positive"], ["bufferLength", "起点缓坡长度（米）", "nonnegative"],
  ["exitBufferLength", "终点缓坡长度（米）", "nonnegative"], ["lengthMeters", "实测坡道长度（米）", "positive"],
  ["centerlineLayer", "坡道中心线图层", "text"], ["footprintLayers", "预留轮廓（每行 楼层:图层名）", "footprints"],
];

function create(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

const numericKind = kind => ["integer", "positive", "nonnegative", "count"].includes(kind);
const lines = raw => raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

function coordinates(raw, label) {
  const values = raw.split(/[,，\s]+/).filter(Boolean).map(Number);
  if (values.length !== 2 || !values.every(Number.isFinite)) throw new Error(`${label}需要有效的 X、Y 坐标。`);
  return values;
}

function decode(input, label, kind) {
  const raw = input.value.trim();
  if (!raw) {
    if (input.required) throw new Error(`请填写${label}。`);
    return undefined;
  }
  if (kind === "point") return coordinates(raw, label);
  if (kind === "points") return lines(raw).map(line => coordinates(line, label));
  if (kind === "list") return raw.split(/[,，\r\n]+/).map(item => item.trim()).filter(Boolean);
  if (kind === "vehicles") {
    const counts = lines(raw).map(line => {
      const match = /^(micro|small|light|mediumBus|mediumTruck|largeBus|largeTruck)\s*[=:：]\s*(\d+)$/.exec(line);
      if (!match || Number(match[2]) > 10000) throw new Error("车型配额须按每行「车型编号=数量」填写，如 small=20。");
      return [match[1], Number(match[2])];
    });
    if (new Set(counts.map(([vehicle]) => vehicle)).size !== counts.length) throw new Error("同一楼层的车型配额不能重复。");
    return Object.fromEntries(counts);
  }
  if (kind === "tags") return lines(raw).map(line => {
    const [handle, ...flags] = line.split(/[,，\s]+/).filter(Boolean);
    if (!/^[a-f0-9]{1,16}$/i.test(handle) || !flags.length) throw new Error("请填写有效的保留车位句柄和属性，例如 1A small 无障碍。");
    const tag = { handle };
    for (const flag of flags) {
      if (/^(micro|small|light|mediumBus|mediumTruck|largeBus|largeTruck)$/.test(flag) && !tag.vehicle) tag.vehicle = flag;
      else if (flag === "无障碍" && !tag.accessible) tag.accessible = true;
      else if (/^(ready|installed|fast|direct)$/.test(flag) && !tag.charging) tag.charging = flag;
      else throw new Error(`保留车位 ${handle} 的属性「${flag}」无效或重复。`);
    }
    return tag;
  });
  if (kind === "openings") return lines(raw).map(line => {
    const [x, y, width, role, ...rest] = line.split(/[,，\s]+/).filter(Boolean);
    const direction = ROLES.find(([key, name]) => key && (key === role || name === role))?.[0];
    const widthMeters = Number(width);
    if (!direction || rest.length || !(widthMeters > 0 && widthMeters <= 1000))
      throw new Error("每行楼层对外开口须填写中心 X、Y、净宽（米）和「仅进」「仅出」或「双向」。");
    return { center: coordinates(`${x},${y}`, label), widthMeters, direction };
  });
  if (kind === "footprints") return lines(raw).map(line => {
    const match = /^\s*(-?\d+)\s*[:：]\s*(.+?)\s*$/.exec(line);
    if (!match) throw new Error("坡道预留轮廓须按每行「楼层编号:图层名」填写。");
    return { floor: Number(match[1]), layer: match[2] };
  });
  if (numericKind(kind)) {
    if (!input.checkValidity()) throw new Error(`请核对${label}。`);
    return Number(raw);
  }
  return raw;
}

function encode(kind, value) {
  if (kind === "openings") return (value ?? []).map(gate => `${gate.center?.join(",") ?? ""},${gate.widthMeters ?? ""},${gate.direction}`).join("\n");
  if (kind === "footprints") return (value ?? []).map(({ floor, layer }) => `${floor}:${layer}`).join("\n");
  if (kind === "points") return (value ?? []).map(point => point.join(",")).join("\n");
  if (kind === "vehicles") return Object.entries(value ?? {}).map(([vehicle, count]) => `${vehicle}=${count}`).join("\n");
  if (kind === "tags") return (value ?? []).map(tag => [tag.handle, tag.vehicle, tag.accessible && "无障碍", tag.charging].filter(Boolean).join(" ")).join("\n");
  return Array.isArray(value) ? value.join(",") : value ?? "";
}

/** Shared by the tool confirmation card and the CAD sidebar. */
export function mountParkingLevelEditor(container, initial = {}) {
  const levelList = create("div"), rampList = create("div");
  const addFloor = create("button", "添加地下楼层"), addRamp = create("button", "添加固定坡道");
  addFloor.type = addRamp.type = "button";
  addFloor.className = addRamp.className = "secondary-button";
  container.append(levelList, addFloor, rampList, addRamp);
  const levelRows = [], rampRows = [];
  const changed = () => container.dispatchEvent(new container.ownerDocument.defaultView.Event("change", { bubbles: true }));

  function appendRow(list, rows, specs, defaults, title) {
    const row = create("details"), fields = create("div");
    row.open = true;
    fields.className = "parking-card-fields";
    const values = [];
    for (const [key, name, kind, required] of specs) {
      const label = create("label", name), options = CHOICES[kind];
      const input = create(options ? "select" : ["openings", "points", "footprints", "vehicles", "tags"].includes(kind) ? "textarea" : "input");
      input.name = key;
      input.required = Boolean(required);
      if (options) {
        for (const [value, text] of options) {
          const option = create("option", text);
          option.value = value;
          input.append(option);
        }
      } else if (numericKind(kind)) {
        input.type = "number";
        input.step = ["integer", "count"].includes(kind) ? "1" : "any";
        if (kind !== "integer") input.min = kind === "positive" ? ".001" : "0";
      } else if (input.tagName === "TEXTAREA") { input.rows = 2; input.spellcheck = false; }
      input.value = defaults[key] == null && options ? options[0][0] : encode(kind, defaults[key]);
      label.append(input);
      fields.append(label);
      values.push({ key, input, name, kind });
    }
    const remove = create("button", "删除");
    remove.type = "button";
    remove.className = "secondary-button";
    const record = { values, defaults };
    remove.addEventListener("click", () => { rows.splice(rows.indexOf(record), 1); row.remove(); changed(); });
    row.append(create("summary", title), fields, remove);
    rows.push(record);
    list.append(row);
  }

  function addFloorRow(level) {
    appendRow(levelList, levelRows, LEVEL_FIELDS, level, `${parkingFloorLabel(level.floor)} 楼层`);
  }

  function addRampRow(ramp) {
    appendRow(rampList, rampRows, RAMP_FIELDS, { ...ramp, fromFloor: ramp.from?.floor, fromCenter: ramp.from?.center,
      fromApproach: ramp.from?.approach, toFloor: ramp.to?.floor, toCenter: ramp.to?.center, toApproach: ramp.to?.approach }, `坡道 ${ramp.id}`);
  }

  const readRows = rows => rows.map(({ defaults, values }) => ({
    ...defaults, ...Object.fromEntries(values.map(({ key, input, name, kind }) => [key, decode(input, name, kind)])),
  }));
  for (const level of initial.levels ?? []) addFloorRow(level);
  for (const ramp of initial.rampLinks ?? []) addRampRow(ramp);
  addFloor.addEventListener("click", () => {
    const current = levelRows.map(({ values }) => Number(values.find(({ key }) => key === "floor").input.value));
    addFloorRow({ floor: Math.min(0, ...current) - 1 });
    changed();
  });
  addRamp.addEventListener("click", () => {
    let next = 1;
    while (rampRows.some(({ values }) => values.find(({ key }) => key === "id").input.value === `ramp-${next}`)) next++;
    addRampRow({ id: `ramp-${next}`, direction: "both", shape: "straight" });
    changed();
  });
  return {
    active: () => levelRows.length > 0 || rampRows.length > 0,
    clear() { levelRows.length = rampRows.length = 0; levelList.replaceChildren(); rampList.replaceChildren(); },
    read() {
      if (!levelRows.length && !rampRows.length) return {};
      const levels = readRows(levelRows);
      if (levels.length < 2 || !levels.some(level => level.floor < 0)
        || levels.some(level => !level.boundaryLayer && !level.boundaryHandles?.length)
        || new Set(levels.map(level => level.floor)).size !== levels.length)
        throw new Error("多层排布需要至少两个互异楼层，含至少一个地下楼层，并各自指定闭合边界图层或句柄。");
      const floorSet = new Set(levels.map(level => level.floor));
      const rampLinks = readRows(rampRows).map(({ fromFloor, fromCenter, fromApproach, toFloor, toCenter, toApproach, ...link }) => {
        if (!floorSet.has(fromFloor) || !floorSet.has(toFloor) || fromFloor === toFloor) throw new Error(`坡道 ${link.id} 需连接两个已录入的楼层。`);
        if (!link.centerlineLayer && !link.lengthMeters) throw new Error(`坡道 ${link.id} 需提供中心线或实测长度。`);
        if (link.shape === "curved" && !link.minInnerRadius) throw new Error(`请提供坡道 ${link.id} 的曲线内缘半径。`);
        return { ...link, from: { floor: fromFloor, center: fromCenter, approach: fromApproach },
          to: { floor: toFloor, center: toCenter, approach: toApproach } };
      });
      if (!rampLinks.length || new Set(rampLinks.map(link => link.id)).size !== rampLinks.length)
        throw new Error("请填写固定坡道并为每条坡道设置唯一标识。");
      return { levels, rampLinks };
    },
  };
}

