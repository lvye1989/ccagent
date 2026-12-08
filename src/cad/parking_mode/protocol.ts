import { z } from "zod";

// Function schemas need a single `items` schema. Preserve point tuples after validation.
const point = z.array(z.number().finite()).length(2).transform(([x, y]): [number, number] => [x!, y!]);
const layer = z.string().trim().min(1).max(255);
const handle = z.string().regex(/^[a-f0-9]{1,16}$/i);
const size = z.number().finite().positive().max(1000);
const count = z.number().int().min(0).max(10_000);
export const scenes = ["outdoor", "indoor", "underground"] as const;
export const uses = ["public", "residential", "office", "school", "hospital", "commercial", "cultural", "sports", "transport", "fleet", "park"] as const;
export const vehicleKinds = ["micro", "small", "light", "mediumBus", "mediumTruck", "largeBus", "largeTruck"] as const;
export const preferences = ["balanced", "capacity", "greenery", "circulation", "internal-curbs"] as const;
const direction = z.enum(["both", "entry", "exit"]);
const centerEntrance = z.object({ center: point, widthMeters: size, direction }).strict();
const legacyEntrance = z.object({ start: point, end: point, direction }).strict();
const entranceList = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(24).optional()
  .describe("每个开口提交一组 center（图纸坐标）、widthMeters（净宽，米）、direction（方向）。程序沿场地边界计算开口。");
const vehicleCountFields = Object.fromEntries(vehicleKinds.map(vehicle => [vehicle, count])) as Record<(typeof vehicleKinds)[number], typeof count>;

export const parkingOptions = z.object({
  scene: z.enum(scenes).describe("室外、地上室内或单层地下，使用用户确认的场景"),
  project: z.enum(["new", "retrofit", "existing"]),
  use: z.enum(uses),
  city: z.string().trim().max(80).optional().describe("项目所在地市。样本之外自动使用全国通用规则"),
  regionClass: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe("上海公共停车场的地区类别"),
  housingType: z.enum(["commercial", "saleSubsidized", "otherSubsidized"]).optional(),
  directBuild: z.boolean().optional().describe("是否采用北京住宅充电设施直接建设方案"),
  largePublicBuilding: z.boolean().optional(),
  boundaryScope: z.enum(["site", "zone"]).optional().describe("确认闭合轮廓代表整个场地或仅本次要布置的局部"),
  boundaryLayer: layer.optional(),
  boundaryHandles: z.array(handle).min(1).max(256).optional().describe("边界直线或多段线句柄。未指定图层或句柄时读取当前选择"),
  entranceLayer: layer.optional(),
  entranceDirection: direction.optional().describe("图层中所有口的角色。不同方向用 entrances 单独指定"),
  entrances: entranceList(z.union([centerEntrance, legacyEntrance])),
  entranceCurbRadius: size.optional().describe("指定室外出入口场内顺接圆弧的路缘半径，单位米。空间不足时提示复核，保持已确认的边界开口"),
  internalCurbRadius: size.optional().describe("室外场内车道交接处和尽端的指定路缘圆角半径，单位米。留空自动试配；指定值参与方案筛选"),
  obstacleLayers: z.array(layer).max(24).optional().describe("禁止停车和通行的闭合轮廓图层"),
  protectedCirculationLayer: layer.optional().describe("项目提供的半挂、铰接公交或消防专用通行与扫掠包络图层，排布时保留"),
  columnLayer: layer.optional(),
  gridLayer: layer.optional().describe("轴网直线图层，供候选方向和排位参考"),
  fixedLayer: layer.optional(),
  fixedHandles: z.array(handle).min(1).max(260).optional(),
  specialStallLayer: layer.optional().describe("按项目专用车辆模板预先确定的车位轮廓，沿用原位"),
  specialVehicleName: z.string().trim().min(1).max(50).optional(),
  fixedTags: z.array(z.object({ handle, vehicle: z.enum(vehicleKinds).optional(), accessible: z.boolean().optional(),
    charging: z.enum(["ready", "direct", "installed", "fast"]).optional() }).strict()).max(260).optional(),
  greenLayer: layer.optional(),
  treeCanopyLayer: layer.optional().describe("已有或已设计的树冠投影图层，用于估算覆盖率"),
  rampLayer: layer.optional().describe("连接车库内通道的坡道中心线图层"),
  ramp: z.object({ slopePercent: z.number().nonnegative().max(100), clearWidth: size, minInnerRadius: size.optional(),
    shape: z.enum(["straight", "curved"]), direction: z.enum(["one", "two"]), clearHeight: size.optional(),
    bufferLength: z.number().nonnegative().max(1000).optional() }).strict().optional(),
  clearHeight: size.optional().describe("停车层实际最小净高，单位米"),
  floor: z.number().int().min(-30).max(150).optional(),
  siteSlopePercent: z.number().nonnegative().max(100).optional(),
  metersPerUnit: z.number().finite().positive().max(100_000).optional(),
  total: count.optional().describe("总泊位目标含保留可用车位。省略为可用空间最大化"),
  vehicleCounts: z.object(vehicleCountFields).partial().strict().optional(),
  accessible: count.optional(),
  evInstalled: count.optional(),
  evReady: count.optional().describe("实装与预留条件的合计目标"),
  evFast: count.optional(),
  greenery: z.boolean().optional().describe("沿室外用地周界向内布置绿带，在车辆出入口断开。室外新建默认开启，改造默认保留现状"),
  greenWidth: size.optional().describe("从用地边界向内偏移的距离，单位米。默认 3 米"),
  greenArea: z.number().nonnegative().max(1e8).optional(),
  chargerEquipment: z.object({ width: size, depth: size, clearOperatingDepth: size.optional() }).strict().optional(),
  chargingContext: z.object({ fixedResidential: count.optional(), aboveB3: count.optional(), activeCharging: count.optional(),
    visitorOutdoor: count.optional(), nonCivilDefense: count.optional(), civilDefense: count.optional() }).strict().optional(),
  preference: z.enum(preferences).optional(),
  accessibleAnchor: point.optional().describe("图纸坐标，无障碍出入口或电梯厅连接点"),
  evAnchor: point.optional().describe("图纸坐标，充电分区或配电侧参考点"),
  layoutIds: z.array(z.string().regex(/^[a-z0-9_-]{1,50}$/)).min(1).max(20).optional(),
}).strict();

export type ParkingOptions = z.infer<typeof parkingOptions>;
// Publish the current card format to models; stored tool calls can still be replayed.
export const parkingToolOptions = parkingOptions.extend({ entrances: entranceList(centerEntrance) });
export const interiorFilletSummary = z.object({ junctions: count, ends: count, unresolved: count,
  arcs: z.number().int().nonnegative(), radii: z.array(size).max(64) }).strict();
export function interiorFilletCoverage({ junctions, ends, unresolved }: z.infer<typeof interiorFilletSummary>) {
  const treated = junctions + ends;
  return unresolved ? treated / (treated + unresolved) : 1;
}
export const parkingApplyOptions = z.object({
  planId: z.uuid(),
  candidateId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
}).strict();
