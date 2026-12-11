import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { parkingCatalog, resolveRules } from "../cad/parking_mode/catalog.js";
import { parkingApplyOptions, parkingConfigurationIssue, parkingOptions, parkingToolOptions, type ParkingOptions } from "../cad/parking_mode/protocol.js";
import { parkingQuestionDraft, parkingQuestionRequest, parseParkingQuestionAnswer } from "../cad/parking_mode/questions.js";
import type { Tool, ToolContext, ToolResult } from "./Tool.js";

const point = z.tuple([z.number().finite(), z.number().finite()]);
const handles = z.array(z.string().regex(/^[0-9a-f]{1,16}$/i)).min(1).max(100);
const edit = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("line"), points: z.tuple([point, point]) }),
  z.object({ operation: z.literal("pline"), vertices: z.array(point).min(2).max(2000), closed: z.boolean().optional() }),
  z.object({ operation: z.literal("circle"), center: point, radius: z.number().positive().finite() }),
  z.object({ operation: z.literal("move"), handles, from: point, to: point }),
  z.object({ operation: z.literal("erase"), handles }),
  z.object({ operation: z.literal("undo") }),
]);
const sources = ["selected", "layer", "all"] as const;
const syntaxModes = ["segments", "visibility", "axial", "convex", "isovist"] as const;
const connectionModes = ["shared", "portals"] as const;
const metrics = ["integration", "choice", "nain", "nach", "connectivity", "meanDepth", "stepDepth"] as const;
const positive = z.number().positive().finite();
const layerName = z.string().trim().min(1).max(255);
const maxRadii = 12;
const maxUnlinks = 1000;
const spaceSyntax = z.object({
  mode: z.enum(syntaxModes).default("segments"),
  source: z.enum(sources).optional(),
  layer: layerName.optional(),
  radii: z.array(positive.nullable()).min(1).max(maxRadii).optional(),
  metersPerUnit: positive.optional(),
  tolerance: z.number().finite().nonnegative().optional(),
  unlinks: z.array(point).max(maxUnlinks).optional(),
  bounds: z.tuple([point, point]).optional(),
  metric: z.enum(metrics).optional(),
  reviewOnly: z.boolean().optional(),
  boundaryLayer: layerName.optional(),
  obstacleLayers: z.array(layerName).max(100).optional(),
  gridSize: positive.optional(),
  seed: point.optional(),
  connectionMode: z.enum(connectionModes).optional(),
  portals: z.array(point).max(maxUnlinks).optional(),
  maxDistance: positive.optional(),
}).strict();

export type CadcraftOperation =
  | { kind: "inspect"; entities: boolean; limit: number }
  | { kind: "open"; path: string }
  | { kind: "edit"; edit: z.infer<typeof edit> }
  | { kind: "spaceSyntax"; options: z.infer<typeof spaceSyntax> }
  | { kind: "parkingScan" }
  | { kind: "parkingPreview"; options: ParkingOptions }
  | { kind: "parkingApply"; planId: string; candidateId: string }
  | { kind: "export"; path: string };

function parseOpenDrawing(input: Record<string, unknown>): CadcraftOperation {
  const { path } = z.object({ path: z.string().trim().min(5).max(1024) }).strict().parse(input);
  const relative = path.replaceAll("\\", "/");
  if (!/\.(?:dxf|dwg)$/i.test(relative) || relative.startsWith("/") || /[:\x00-\x1f\x7f]/.test(relative)
    || relative.split("/").some(part => part.trimEnd() === "..")) {
    throw new Error("请输入工作区内的 DXF 或 DWG 相对路径。");
  }
  return { kind: "open", path: relative };
}

function parseSpaceSyntax(input: Record<string, unknown>): CadcraftOperation {
  const options = spaceSyntax.parse(input);
  if (options.source === "layer" && !options.layer) throw new Error("请指定要分析的线图层。");
  if (options.mode === "isovist" && !options.seed) throw new Error("单点视域需要观察点的图纸坐标。");
  if (options.radii) options.radii = [...new Set(options.radii)];
  else if (options.mode === "segments") options.radii = [800];
  return { kind: "spaceSyntax", options };
}

async function run(context: ToolContext, parse: () => CadcraftOperation): Promise<ToolResult> {
  try {
    context.abortSignal?.throwIfAborted();
    const result = await controlCadcraft(context, parse());
    return { content: JSON.stringify(result) };
  } catch (error) {
    return { isError: true, content: error instanceof Error ? error.message : String(error) };
  }
}

function controlCadcraft(context: ToolContext, operation: CadcraftOperation) {
  context.abortSignal?.throwIfAborted();
  if (!context.controlCadcraft) throw new Error("请在 CCAGENT 左侧打开 CAD，从图纸旁的聊天发送指令。");
  return context.controlCadcraft(operation, context.executionScope?.turnId, context.abortSignal);
}

async function confirmParkingOptions(context: ToolContext, draft: Partial<ParkingOptions>, missing: string[] = []) {
  const scan = await controlCadcraft(context, { kind: "parkingScan" });
  if (scan && typeof scan === "object" && "status" in scan && scan.status === "needs_drawing") {
    return { ...scan, status: "needs_drawing" } as const;
  }
  if (!context.requestUserQuestion) throw new Error("停车排布确认卡需要内置 CAD 旁的聊天界面。");
  const card = parkingQuestionRequest(draft, scan, missing);
  const reply = await context.requestUserQuestion({ questions: [], parking: card });
  context.abortSignal?.throwIfAborted();
  if (!reply) return { status: "cancelled", message: "用户取消了停车条件确认。请等用户再次提出后再运行排布。" } as const;
  return { status: "confirmed", options: parseParkingQuestionAnswer(reply.answers.parking) } as const;
}

function recoverConfirmedParking(options: ParkingOptions, confirmed: ParkingOptions | undefined) {
  // A filled-in default layer can describe several roles even when the drawing
  // contains only the boundary. Require the card's explicit geometry and the
  // original request to agree on everything the user actually confirmed.
  if (!confirmed?.boundaryHandles?.length || !confirmed.entrances?.length) return;
  const { boundaryLayer, entranceLayer, fixedLayer, columnLayer, gridLayer } = options;
  if (!boundaryLayer || boundaryLayer !== entranceLayer || boundaryLayer !== fixedLayer
    || boundaryLayer !== columnLayer || boundaryLayer !== gridLayer) return;
  const { vehicleCounts, ...conditions } = confirmed;
  if (Object.keys(conditions).some(key => {
    const field = key as keyof typeof conditions;
    return !isDeepStrictEqual(conditions[field], options[field]);
  })) return;
  if (vehicleCounts) {
    const supplied = options.vehicleCounts ?? {};
    const kinds = new Set([...Object.keys(vehicleCounts), ...Object.keys(supplied)] as (keyof typeof vehicleCounts)[]);
    if ([...kinds].some(kind => (vehicleCounts[kind] ?? 0) !== (supplied[kind] ?? 0))) return;
  }
  return confirmed;
}

const coordinate = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
const positiveNumber = { type: "number", exclusiveMinimum: 0 };
const parkingRulesQuery = parkingOptions.pick({ scene: true, project: true, use: true, city: true,
  regionClass: true, housingType: true, directBuild: true, largePublicBuilding: true, floor: true }).extend({
  section: z.enum(["vehicles", "layouts", "circulation", "greenery", "charging", "accessibility", "engineeringReview"]).default("layouts"),
});
const parkingQuestions = z.object({ draft: parkingQuestionDraft.optional() }).strict();

export const cadcraftTools: Tool[] = [
  {
    name: "CadCraftParkingRules",
    description: "读取停车排布 JSON 数据集。可查询车型、布局、通行坡道、绿化、充电、无障碍，以及 engineeringReview 工程复核所需资料、适用条件和条款。五个样本城市以外采用全国规则。",
    inputSchema: z.toJSONSchema(parkingRulesQuery, { io: "input", target: "draft-7" }) as Tool["inputSchema"],
    isEnabled: () => true,
    isReadOnly: () => true,
    maxResultSizeChars: 19_000,
    async call(input) {
      const parsed = parkingRulesQuery.safeParse(input);
      if (!parsed.success) return { content: "请提供有效的停车场场景、用途、项目类型和查询类别。", isError: true };
      const { section, ...project } = parsed.data;
      const rules = resolveRules(project);
      const data = section === "circulation" ? { aisle: rules.aisle, gates: rules.gates, heavySiteGate: rules.heavySiteGate, ramp: rules.ramp, turnarounds: rules.turnarounds }
        : section === "greenery" ? { greenery: rules.greenery, slope: rules.slope } : rules[section];
      const refs = new Set([...JSON.stringify(data).matchAll(/"source":"([^"]+)"/g)].map(match => match[1]!));
      const sources = Object.fromEntries([...refs].flatMap(ref => parkingCatalog.sources[ref] ? [[ref, parkingCatalog.sources[ref]]] : []));
      return { content: JSON.stringify({ version: rules.rulesetVersion, jurisdiction: rules.jurisdictionName, section, data, sources }) };
    },
  },
  {
    name: "CadCraftParkingScan",
    description: "识别当前 CAD 图纸中的停车范围和场地条件。返回 needs_drawing 时，先用 CadCraftOpen 打开已知路径的图纸。关键条件缺失时，使用 CadCraftParkingQuestions 以卡片集中确认。此操作仅读取图纸。",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    isEnabled: () => true,
    isReadOnly: () => true,
    call: (input, context) => run(context, () => { z.object({}).strict().parse(input); return { kind: "parkingScan" }; }),
  },
  {
    name: "CadCraftParkingQuestions",
    description: "在内置 CAD 旁的聊天中，以卡片确认出入口、泊位需求、边界范围和图纸单位。支持在画布点选固定开口或室外允许开口的边段，也可确认同图地下各层及指定坡道。把已核实的条件传入 draft，未知字段留空。用户提交后，原样用返回的 options 调用 CadCraftParkingPreview。此操作不写入图层。",
    inputSchema: z.toJSONSchema(parkingQuestions.extend({ draft: parkingToolOptions.partial().optional() }), { io: "input", target: "draft-7" }) as Tool["inputSchema"],
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => false,
    maxResultSizeChars: 16_000,
    async call(input, context) {
      const parsed = parkingQuestions.safeParse(input);
      if (!parsed.success) return { content: "请把已知停车条件填入 draft，未知项留空。", isError: true };
      try {
        return { content: JSON.stringify(await confirmParkingOptions(context, parsed.data.draft ?? {})) };
      } catch (error) {
        return { isError: true, content: error instanceof Error ? error.message : String(error) };
      }
    },
  },
  {
    name: "CadCraftParkingPreview",
    description: "按已确认条件本地搜索备选，每案写入一个临时预览图层。原样传入 CadCraftParkingQuestions 返回的 options，省略未知字段。返回 needs_drawing 时先用 CadCraftOpen 打开已知路径。省略总数表示按容量排布。总量不足的参考方案须重新确认目标并预览后应用。",
    inputSchema: z.toJSONSchema(parkingToolOptions, { io: "input", target: "draft-7" }) as Tool["inputSchema"],
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    maxResultSizeChars: 48_000,
    async call(input, context) {
      try {
        let options = parkingOptions.parse(input);
        const issue = parkingConfigurationIssue(options);
        if (issue) {
          if (!context.requestUserQuestion) return { content: JSON.stringify({ status: "needs_input", candidates: [], missing: [issue] }) };
          const confirmed = await confirmParkingOptions(context, options, [issue]);
          if (confirmed.status !== "confirmed") return { content: JSON.stringify(confirmed) };
          options = confirmed.options;
        }
        const result = await controlCadcraft(context, { kind: "parkingPreview", options });
        const response = result as { status?: string; missing?: string[]; invalidGeometry?: boolean } | null;
        if (response?.invalidGeometry) {
          const confirmed = recoverConfirmedParking(options, context.getParkingConfirmation?.());
          if (!confirmed) return { content: JSON.stringify(result) };
          const recovered = await controlCadcraft(context, { kind: "parkingPreview", options: confirmed });
          return { content: JSON.stringify(recovered) };
        }
        if (context.requestUserQuestion && response?.status === "needs_input") {
          const confirmed = await confirmParkingOptions(context, options, response.missing);
          if (confirmed.status !== "confirmed") return { content: JSON.stringify(confirmed) };
          const updated = await controlCadcraft(context, { kind: "parkingPreview", options: confirmed.options });
          return { content: JSON.stringify(updated) };
        }
        return { content: JSON.stringify(result) };
      } catch (error) {
        return { isError: true, content: error instanceof Error ? error.message : String(error) };
      }
    },
  },
  {
    name: "CadCraftParkingApply",
    description: "把用户已选定并确认写入的停车预览方案批量绘入当前 CAD。planId 和 candidateId 来自同一次 CadCraftParkingPreview。返回 needs_preview 时，重新预览并请用户确认新方案。整次导入可通过 CAD 撤销。",
    inputSchema: z.toJSONSchema(parkingApplyOptions, { io: "input", target: "draft-7" }) as Tool["inputSchema"],
    isEnabled: () => true,
    isReadOnly: () => false,
    call: (input, context) => run(context, () => ({ kind: "parkingApply", ...parkingApplyOptions.parse(input) })),
  },
  {
    name: "CadCraftOpen",
    description: "把工作区内已保存的 DXF 或 DWG 加载到当前聊天绑定的 CAD 画布并显示图纸。用户要求在 CAD 中显示新生成的图纸时，先保存 DXF 或 DWG，再调用此工具。只要 CAD 工作台已打开，就可以从无图纸的状态加载。返回画布中的图纸信息。",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      path: { type: "string", minLength: 5, maxLength: 1024, description: "工作区内已有 DXF 或 DWG 的相对路径，例如 parking-layout/parking.dxf。" },
    }, required: ["path"] },
    isEnabled: () => true,
    isReadOnly: () => true,
    call: (input, context) => run(context, () => parseOpenDrawing(input)),
  },
  {
    name: "CadCraftInspect",
    description: "读取 CCAGENT 左侧 CAD 入口中与当前聊天绑定的图纸，返回图层、数量、范围、图元句柄和坐标。返回 needs_drawing 时，先用 CadCraftOpen 打开已知路径的图纸，随后重新检查。改图前或编辑结果不确定时先检查。",
    inputSchema: { type: "object", properties: { entities: { type: "boolean" }, limit: { type: "integer", minimum: 1, maximum: 200 } } },
    isEnabled: () => true,
    isReadOnly: () => true,
    call: (input, context) => run(context, () => ({ kind: "inspect", ...z.object({
      entities: z.boolean().default(true), limit: z.number().int().min(1).max(200).default(60),
    }).parse(input) })),
  },
  {
    name: "CadCraftEdit",
    description: "编辑当前 CAD 画布。line 用 points，pline 用 vertices 和可选 closed，circle 用 center/radius，move 用 handles/from/to，erase 用 handles，undo 撤销最后一步。坐标沿用图纸单位，句柄来自 CadCraftInspect。收到 needs_inspect 时，重新检查并核对目标后再编辑。",
    inputSchema: { type: "object", properties: {
      operation: { type: "string", enum: ["line", "pline", "circle", "move", "erase", "undo"] },
      points: { type: "array", items: coordinate, minItems: 2, maxItems: 2 },
      vertices: { type: "array", items: coordinate, minItems: 2, maxItems: 2000 },
      closed: { type: "boolean" }, center: coordinate, radius: { type: "number", exclusiveMinimum: 0 },
      handles: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 100 }, from: coordinate, to: coordinate,
    }, required: ["operation"] },
    isEnabled: () => true,
    isReadOnly: () => false,
    call: (input, context) => run(context, () => ({ kind: "edit", edit: edit.parse(input) })),
  },
  {
    name: "SpaceSyntaxAnalyze",
    description: "在当前 CAD 活动图纸上运行空间句法并把结果叠加在画布，可读取未保存的几何。支持道路中心线角度线段、建筑可视图（VGA）、轴线、凸空间和单点视域。轴线使用已绘制的直轴线。凸空间使用闭合凸多段线及门洞坐标或开放共边。单点视域使用闭合边界、遮挡图层和观察点。返回分析摘要、参数和诊断。",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      mode: { type: "string", enum: syntaxModes, description: "segments 为道路中心线角度线段（默认），visibility 为网格互见可视图，axial 为轴线，convex 为凸空间，isovist 为单点视域。" },
      source: { type: "string", enum: sources, description: "道路中心线或已绘轴线的来源。selected 为 CAD 已选图元，layer 为指定图层，all 为全图可用线图元。省略时优先使用指定图层或当前选择。" },
      layer: { type: "string", description: "道路中心线或已绘轴线的 CAD 图层名。" },
      radii: { type: "array", items: { anyOf: [positiveNumber, { type: "null" }] }, minItems: 1, maxItems: maxRadii, description: "角度线段分析的米制网络半径。null 代表全局，默认为 800 米。" },
      metersPerUnit: { ...positiveNumber, description: "每个 CAD 图纸单位对应的米数。仅在已知图纸比例时覆盖图纸单位。" },
      tolerance: { type: "number", minimum: 0, description: "道路端点、轴线相交或凸空间门洞匹配的米制容差。0 禁用近距离吸附。" },
      unlinks: { type: "array", items: coordinate, maxItems: maxUnlinks, description: "立交或桥隧等重合但不相通的交点，以原 CAD 坐标 [x,y] 指定。" },
      bounds: { type: "array", items: coordinate, minItems: 2, maxItems: 2, description: "角度线段或轴线分析的矩形范围，以两个原 CAD 坐标对角点指定。轴线保留所选线的全长。" },
      metric: { type: "string", enum: metrics, description: "CAD 首选指标。角度线段用 integration、choice、nain、nach。VGA 用 connectivity、integration、meanDepth、stepDepth。轴线和凸空间用上述 VGA 指标或 choice。单点视域显示可见范围，无需设 metric。" },
      reviewOnly: { type: "boolean", description: "角度线段分析仅检查路网几何与拓扑。" },
      boundaryLayer: { type: "string", description: "可视图和单点视域的闭合边界图层，或凸空间的闭合凸多段线图层。" },
      obstacleLayers: { type: "array", items: { type: "string" }, maxItems: 100, description: "可视图或单点视域的遮挡图层。空数组表示只使用分析边界。" },
      gridSize: { ...positiveNumber, description: "可视图采样网格的步长，单位米。" },
      seed: { ...coordinate, description: "原 CAD 坐标 [x,y]。单点视域必须给定边界内的观察点。VGA、轴线、凸空间用它作为步深起点，轴线起点应落在一条轴线上，凸空间起点应落在一个空间内。" },
      connectionMode: { type: "string", enum: connectionModes, description: "凸空间连接规则。shared 把有共边的空间视为连通（默认，用于开放共边）。portals 只按提供的门洞连接，适用于共边有墙的平面。" },
      portals: { type: "array", items: coordinate, maxItems: maxUnlinks, description: "凸空间门洞的原 CAD 坐标 [x,y] 列表，每个门洞须落在两个空间的边界上或容差以内。" },
      maxDistance: { ...positiveNumber, description: "单点视域的最大观看距离，单位米。省略时由图纸边界和遮挡决定。" },
    } },
    isEnabled: () => true,
    isReadOnly: () => true,
    maxResultSizeChars: 12_000,
    call: (input, context) => run(context, () => parseSpaceSyntax(input)),
  },
  {
    name: "CadCraftExport",
    description: "把当前 CAD 画布保存到工作区内新的 DXF 文件。path 是工作区相对路径，文件夹须已存在。重名时以递增后缀另存，使用返回的实际路径交付。",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    isEnabled: () => true,
    isReadOnly: () => false,
    call: (input, context) => run(context, () => ({ kind: "export", path: z.string().trim().min(5).max(1024).parse(input.path) })),
  },
];
