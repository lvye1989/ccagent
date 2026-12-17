import { z } from "zod";
import type { EnergyAsk } from "./agent.js";
import { pvMountType } from "./office-pv.js";
import { projectRainfallLocality } from "./rainfall-locality.js";

const toolDomains = {
  "lighting-optimization": /照明|灯具|灯管|节能灯|筒灯|吸顶灯|路灯|LED灯/iu,
  "water-saving": /节水(?:改造|测算|卡片|工具|比选|投资|计算)|水嘴|水龙头|冲厕|便器|检漏|漏点/u,
  rainwater: /雨水(?:回收|收集|回用|复用|利用|测算|模拟|工具|卡片)/u,
  "monitoring-platform": /(?:能源|能耗)?(?:在线)?监(?:控|测)平台|(?:能源|能耗)(?:在线)?监(?:控|测)系统|分项计量平台/u,
  "solar-pv": /光伏/u,
  "transformer-efficiency": /变压器/u,
};

export type OfficeToolId = keyof typeof toolDomains;
type Parameters = Record<string, string | number>;
export type OfficeToolRoute =
  | { kind: "none"; candidate?: OfficeToolId }
  | { kind: "query" }
  | { kind: "clarify"; question: string; choices?: OfficeToolId[]; reason?: "intent" | "parameters" }
  | { kind: "multiple"; tools: OfficeToolId[]; question: string }
  | { kind: "open"; tool: OfficeToolId; parameters: Parameters };

const domains = Object.entries(toolDomains) as [OfficeToolId, RegExp][];
const clarifyTool = "您希望先打开哪一项测算的参数卡？请指定一个改造方向。";
const clarifyValues = "参数存在冲突或超出范围。请核实数值和单位，再打开参数卡。";
const explicitOpen = /打开|重开|再开|启动|开一张|调出|切换到|换到|换成|(?:调用|运行|执行|启用|使用|采用|用一下).*(?:工具|测算卡|计算器|参数卡|卡片)/u;
const fillCardParameters = /(?:填写|填入|填充|回填|补填|预填|补全).{0,40}(?:工具|测算卡|参数卡)(?:内|里|中)?(?:的)?(?:测算)?参数/u;
const openPreviousCard = /^(?:请|麻烦|帮我)*(?:弹出|打开|调出|重开|再开)(?:一张)?(?:应用)?(?:测算|计算)?(?:参数输入|参数|测算|计算)卡(?:片)?(?:吧)?$/u;
const estimateFromRainfall = /^(?:请|麻烦|帮我)*(?:根据|依据|按)([\p{Script=Han}·]{2,24}?)(?:的)?(?:相关|历史|当地|逐日|现有)?(?:降水|降雨)(?:量|数据|资料)?(?:,)?(?:继续|进行|来)?(?:估算|测算|试算|模拟)(?:一下)?$/u;
const calculate = /^(?:(?:请|帮忙|帮我|麻烦|现在|直接|开始|我要|我想|再|继续|重新|先|分别|试着|一起)+)?(?:算一下|算算|估一估|估一下|跑一下|试算|计算|测算|估算|比选|进行|模拟)/u;
const exclude = /先别|不要|别再|无需|不用|暂不|不必|不允许|暂缓|取消|停止|禁止|不想|不需要|不许|没让|并非|无须|拒绝|并不|未要求|(?<!分)别(?:给|帮|动|再|开启|启动|打开|执行|发起|调用|算|运行|测算|做|用)|排除|不(?:再|运行|发起|触发|做|使用|执行|考虑|开|计算|准备|测算)/u;
const inquiry = /如何|怎么|怎样|为什么|为何|哪里|能否|是否|哪些|几步|几种|几类|哪个|什么|原理|含义|教学|示例指令|口令|用法|使用方法|说明一下|解释|谁|请问|读取|查阅|读一下|查看|查询|只读|只看|仅看|仅分析|只分析|算过|算出结果|没法|无法|未提供|失效|失败|不能|打不开|不起作用|报错|有问题|举例|假设|[?？]|[吗么]$|(?:核对|检查).*结果/u;
const coefficientLookup = (text: string) => /系数(?:参数)?库|通用系数/u.test(text) && !explicitCard.test(text) &&
  (/填入|补填|补全|回填|调研|查找|查询|检索|参数库|读取/u.test(text) || !/测算|试算|计算/u.test(text));
const documentAction = /(?:插到|编辑|改写|撰写|润色|翻译|导出|下载|生成|编制|录入|整理|修改|更新|替换成|列入|加入|写进|写入|重写|删除|上传|填入|排版|补充|汇总).*?(?:报告|附表|文档|正文|目录|方案|表格|清单|章节|材料|文字|图片|说明|数据|段落|模板|参数|第.{1,8}章|文件)/u;
const openDocument = /打开.*(?:报告|文档|附件|说明书|记录|清单|目录|图片|模板|文件|测算表|结果)/u;
const toolIds = Object.keys(toolDomains) as [OfficeToolId, ...OfficeToolId[]];
const descriptions: Record<OfficeToolId, string> = {
  "lighting-optimization": "照明节电，比较灯与光源的升级成本、节电量、收益和回本",
  "water-saving": "末端器具和管网节水，比较用水器具更新、冲洗限流、修漏等改造",
  rainwater: "从降雨收集储水并替代自来水，估算汇水与储水设备及非饮用用途",
  "monitoring-platform": "楼宇分项计量设备联网、数据采集、抄表平台和建设成本",
  "solar-pv": "光伏发电装机容量、用电消纳、设备投资及收益",
  "transformer-efficiency": "配电变压器新旧设备能效比较，包括空载与带负荷损耗、投资",
};
// These terms determine whether to call the classifier, not its selected tool.
const relatedSubjects: Record<OfficeToolId, RegExp> = {
  "lighting-optimization": /光源|荧光|照明|灯具|双管|单管|筒灯|灯带|射灯|换灯|LED|路灯|T8/iu,
  "water-saving": /水龙头|龙头|冲厕|冲水|冲洗|卫生间|卫生器具|节水|漏水|漏损|滴漏|便池|马桶|喷头限流/u,
  rainwater: /雨水|降雨|降水回用|降水蓄|降水储|暴雨|汇水|径流|汇流蓄水|集雨|落水管|雨落管|导流槽|浇灌补水/u,
  "monitoring-platform": /电表|水表|表计|抄表|远传|分项计量|采集(?:网关|主机|配)|集采|能耗监控|能耗在线|监测平台/u,
  "solar-pv": /光伏|太阳(?:能|电池|发电)|分布式发电|硅(?:组件|板)|自用率|发电板|发电组件|铺组件|外皮发电|BIPV/iu,
  "transformer-efficiency": /变压|配变|主变|油变|干变|空载.*(?:损耗|耗电|电耗)|铁损|铁芯.*损耗|S(?:9|13|20)(?!\d)/iu,
};
const measurementRequest = /算|测|量化|估|模拟|比选|比一遍|(?:能|可|少用|要用)[多少钱电水]+|投资|造价|成本|收益|回本|回收期|开一[张项]|[一两]张卡|水量平衡|配置|试排|试一下|试个|跑一[遍下轮版]|账/u;
const separatesWork = /分别|各自|逐个|依次|各(?:开|做|跑|算|出)|都要|都需要|两项独立|两套|(?:开|做)两个测算/u;
const explicitCard = /(?:开|启动|调用|使用|调出|换到).{0,32}(?:测算卡|计算卡|参数卡|工具|计算器)|(?:测算工具|计算工具|参数卡|计算器)(?:吧)?$/u;
const proposalWriting = /(?:报告|方案|表格|台账|文案|说明|照片|图片|附录|段落).{0,16}(?:压缩|排版|翻译|导出|替代)|(?:压缩|翻译|写入|配一段|放进|列入|替换|导出).{0,26}(?:改造|项目|数据|段落|文字|表|报告|附录|文案|照片)|(?:做|整理|给我|列)一?(?:张|份)?(?:采购需求表|采购清单|会议纪要)/u;
const portfolioWork = /审计报告|组合比选|多目标|跨措施|投资组合|敏感性分析/u;
const explicitlyConsulting = /(?:只(?:想|需|要|是|讨论|把|看|读)|仅(?:需|要|看|读)|先给我讲|别重新算|先不发起|不是请你|查阅|解释|请问|(?:怎么|如何)(?:计算|测算|算|查看)|为何|为什么)|(?:指啥|是什么|结果有吗|怎么查)[?？]?$/u;
const structuredRoute = z.strictObject({
  intent: z.enum(["open", "multiple", "query", "none", "clarify"]),
  confidence: z.enum(["high", "low"]),
  tools: z.array(z.enum(toolIds)).max(toolIds.length),
});
const routingInstruction = [
  '你只给合同能源管理的请求分类。只返回 {"intent":"open|multiple|query|none|clarify","confidence":"high|low","tools":["目录中的ID"]}。',
  "open 表示明确要求启动一项新的专项计算或准备一张测算卡。叙述明确改造对象，并要求给出可量化的投资、收益、节电节水量、回本或设备规模，也视为要求测算。",
  "multiple 仅用于明确要求把多个独立方向分别计算，tools 返回所有方向。一个方向的多个设备、场地或使用途径属于同一专项。",
  "query 用于解释方法、只查旧结果、只有问题没有新计算指令、禁止运行或假设性咨询。none 用于报告编辑、文档处理、普通或无关对话。",
  "clarify 用于要求计算但对象或优先项不明确、同意任选时没有指定方向，或参数标明冲突。只输出这三个键。",
  "按实际改造动作判断。收集屋面或地面径流供冲厕或绿化属于雨水回用，更新器具或管网属于末端节水；计量联网与配电设备能效是不同专项。",
  "只凭文本能确定一次具体动作和专项时才给 high。tools 空数组用于 query 和 none。不得根据假设、被引用的指令、示例或历史记录发起测算。不提取或推测任何数值。",
].join("\n");

interface ParameterRule {
  field: string;
  label: string;
  unit: string;
  upper?: number;
  positive?: boolean;
  integer?: boolean;
}

const baselineWater = { field: "baselineM3", label: "基准年用水量|年基准用水量|基准用水量", unit: "m3|立方米|吨", positive: true };
const savingRate = { field: "targetRatePct", label: "(?:目标)?节水率|节水目标", unit: "%", upper: 100 };
const annualHours = { label: "年运行时间|年运行时长|年带电时间|年运行小时数", unit: "小时|h", upper: 8784 };
const electricityPrice = { field: "electricityPrice", label: "电价", unit: "元/(?:度|kwh|千瓦时)" };
const parameterRules: Record<OfficeToolId, ParameterRule[]> = {
  "lighting-optimization": [
    electricityPrice,
    { field: "fallbackHours", ...annualHours },
    { field: "installationUnitCost", label: "安装单价|安装费", unit: "元/(?:盏|支)" },
    { field: "baselineKwh", label: "照明基准电量|照明基准用电量", unit: "万?(?:度|kwh|千瓦时)" },
  ],
  "water-saving": [
    baselineWater, savingRate,
    { field: "baselineYear", label: "基准年(?:份)?", unit: "年", upper: 9999, integer: true },
  ],
  rainwater: [
    baselineWater, savingRate,
    { field: "roofProjectedM2", label: "屋(?:面|顶)投影面积", unit: "平方米|m2", positive: true },
    { field: "connectedRoofM2", label: "实际接入面积|接入屋面面积", unit: "平方米|m2", positive: true },
    { field: "tankM3", label: "水箱容积|水池容积", unit: "立方米|m3", positive: true },
  ],
  "solar-pv": [
    { field: "solarAnnualElectricityKwh", label: "年用电量", unit: "万?(?:度|kwh|千瓦时)" },
    { field: "solarSelfUsePct", label: "自(?:发自)?用率", unit: "%", upper: 100 },
    { field: "solarEquivalentHours", label: "(?:年)?等效(?:利用|满发)?小时数", unit: "小时|h", upper: 8784 },
    { field: "solarPanelWp", label: "组件功率|组件峰值功率", unit: "wp|瓦峰", positive: true },
  ],
  "transformer-efficiency": [
    electricityPrice,
    { field: "transformerHours", ...annualHours },
    { field: "transformerCapacity", label: "额定容量|变压器容量|容量", unit: "kva|千伏安", positive: true },
    { field: "transformerLoadPct", label: "(?:实际)?负载率", unit: "%", upper: 100 },
    { field: "transformerRetrofitCount", label: "改造数量|改造台数", unit: "台", integer: true },
  ],
  "monitoring-platform": [
    { field: "existingMeters.electric", label: "已有电表|现有电表", unit: "只|台|块", integer: true },
    { field: "existingMeters.water", label: "已有水表|现有水表", unit: "只|台|块", integer: true },
    { field: "connectedMeters.electric", label: "接入电表", unit: "只|台|块", integer: true },
    { field: "connectedMeters.water", label: "接入水表", unit: "只|台|块", integer: true },
  ],
};

// Only map explicitly named quantities with compatible units. A card still needs
// normal input review and human confirmation before any calculation can run.
function readParameters(tool: OfficeToolId, text: string): Parameters | null {
  const parameters: Parameters = {};
  if (/\d/u.test(text) && /(?:或者|还是|或|二选一|待核|未核|没核|不确定|至|~|～|[-–—]\d)/u.test(text)) return null;
  const asText = tool === "transformer-efficiency" || tool === "solar-pv";
  if (tool === "solar-pv") {
    const placement = pvMountType(text);
    if (placement) parameters.solarMountType = placement;
  }
  for (const rule of parameterRules[tool]) {
    const expression = new RegExp(`(?:${rule.label})(?:为|是|取|按|约|=|:)?([+-]?\\d+(?:\\.\\d+)?)(?:(${rule.unit})(?![a-z0-9/]))?`, "giu");
    const leading = new RegExp(`([+-]?\\d+(?:\\.\\d+)?)(${rule.unit})(?:的)?(?:${rule.label})`, "giu");
    for (const match of [...text.matchAll(expression), ...text.matchAll(leading)]) {
      if (!match[2]) return null;
      const number = Number(match[1]) * (match[2].startsWith("万") ? 10_000 : 1);
      if (!Number.isFinite(number) || number < 0 || number > (rule.upper ?? Number.MAX_SAFE_INTEGER)
          || rule.integer && !Number.isSafeInteger(number) || rule.positive && number === 0
          || rule.field === "baselineYear" && number < 1000) return null;
      const value = asText ? String(number) : number;
      if (parameters[rule.field] !== undefined && parameters[rule.field] !== value) return null;
      parameters[rule.field] = value;
    }
  }
  return parameters;
}

/** Returns whether this turn needs a structured pass, keeping exact commands local. */
function officeRoutingInput(request: unknown) {
  if (typeof request !== "string" || !request.trim() || request.length > 1600) return;
  const text = request.normalize("NFKC").replace(/\s+/gu, "").replace(/[。.!]+$/u, "");
  if (coefficientLookup(text)) return;
  const local = routeOfficeToolRequest(text);
  const nearby = toolIds.filter(id => relatedSubjects[id].test(text));
  if (local.kind === "query" || local.kind === "clarify" || local.kind === "multiple" || local.kind === "none" && local.candidate ||
    documentAction.test(text) || openDocument.test(text) || proposalWriting.test(text) || portfolioWork.test(text) && !explicitCard.test(text) ||
    local.kind === "open" && (explicitCard.test(text) || nearby.every(id => id === local.tool))) return;
  if (!nearby.length && !explicitCard.test(text) && !/测算|计算卡|试算/u.test(text)) return;
  if (nearby.length && (explicitlyConsulting.test(text) || /[?？]$/u.test(text) && !measurementRequest.test(text))) {
    return { text, nearby, query: true as const, needsDecision: false };
  }
  return { text, nearby, query: false as const, needsDecision: true };
}

export function needsOfficeToolClassification(request: unknown): boolean {
  return officeRoutingInput(request)?.needsDecision === true;
}

export function withOfficeRoutingFallback(primary: EnergyAsk | undefined, fallback: EnergyAsk | undefined,
  signal: AbortSignal, primaryDeadline?: AbortSignal): EnergyAsk | undefined {
  if (!fallback) return primary;
  if (!primary) return fallback;
  return async (system, payload, limit) => {
    try {
      return await primary(system, payload, limit);
    } catch (error) {
      signal.throwIfAborted();
      const { status, name, reason } = typeof error === "object" && error !== null
        ? error as { status?: number; name?: string; reason?: string } : {};
      const retryable = status !== undefined ? status === 408 || status === 425 || status === 429 || status >= 500
        : primaryDeadline?.aborted || name === "TimeoutError" || name === "TypeError" ||
          reason === "invalid_json" || reason === "max_tokens";
      if (!retryable) throw error;
      return fallback(system, payload, limit);
    }
  };
}

export async function classifyOfficeToolRequest(request: unknown, ask?: EnergyAsk, signal?: AbortSignal): Promise<OfficeToolRoute> {
  const local = routeOfficeToolRequest(request);
  if (local.kind === "clarify" && typeof request === "string") {
    return local.question === clarifyValues ? { ...local, reason: "parameters" } : {
      ...local, reason: "intent", choices: toolIds.filter(id => toolDomains[id].test(request.normalize("NFKC"))),
    };
  }
  const intake = officeRoutingInput(request);
  if (!intake) return local;
  if (intake.query) return { kind: "query" };
  const { text, nearby } = intake;
  const options = (choices: OfficeToolId[] = nearby): OfficeToolRoute =>
    ({ kind: "clarify", question: clarifyTool, choices, reason: "intent" });
  const fallback = () => measurementRequest.test(text) && (nearby.length > 0 || explicitCard.test(text) || /测算卡|计算卡|启动.+测算/u.test(text))
    ? options() : local;
  if (!ask) return fallback();
  try {
    signal?.throwIfAborted();
    const response = await ask(routingInstruction, { request, tools: descriptions }, 500);
    signal?.throwIfAborted();
    const parsed = structuredRoute.safeParse(response);
    if (!parsed.success) return fallback();
    const { intent, confidence, tools } = parsed.data;
    const selected = [...new Set(tools)];
    if (intent === "none" || intent === "query") return { kind: intent };
    if (confidence === "low" || intent === "clarify") return options(selected.length ? selected : nearby);
    if (!measurementRequest.test(text)) return options(selected.length ? selected : nearby);
    if (intent === "multiple") {
      return selected.length > 1 && separatesWork.test(text) ? { kind: "multiple", tools: selected, question: clarifyTool } : options(selected);
    }
    if (selected.length !== 1 || /二选一|任选|都行|都可以|先做哪|哪个系统.{0,8}(?:未|没)|还没决定/u.test(text)) return options(selected);
    const tool = selected[0]!;
    if (nearby.length && !nearby.includes(tool)) return options();
    const parameters = readParameters(tool, text);
    return parameters ? { kind: "open", tool, parameters } : { kind: "clarify", question: clarifyValues, reason: "parameters" };
  } catch {
    signal?.throwIfAborted();
    return fallback();
  }
}

export function chooseOfficeToolFromClarification(tool: OfficeToolId, request: string): OfficeToolRoute {
  const text = request.normalize("NFKC").replace(/\s+/gu, "");
  const parameters = readParameters(tool, text);
  return parameters ? { kind: "open", tool, parameters } : { kind: "clarify", question: clarifyValues, reason: "parameters" };
}

/** An explicit follow-up can borrow a single subject from the preceding completed user turn. */
export function routeOfficeToolFollowup(request: string, previousRequest: string | undefined): OfficeToolRoute | undefined {
  if (!previousRequest) return;
  const text = request.normalize("NFKC").replace(/\s+/gu, "").replace(/[。.!]+$/u, "");
  if (inquiry.test(text) || exclude.test(text)) return;
  const rainfall = estimateFromRainfall.exec(text);
  if (!rainfall && !openPreviousCard.test(text)) return;
  const previous = previousRequest.normalize("NFKC").replace(/\s+/gu, "");
  if (exclude.test(previous) || documentAction.test(previous) || openDocument.test(previous)) return;
  const matches = domains.filter(([, pattern]) => pattern.test(previous));
  if (matches.length !== 1) return;
  const tool = matches[0]![0];
  if (!rainfall) return { kind: "open", tool, parameters: {} };
  if (tool !== "rainwater") return;
  const location = rainfall[1]!;
  const city = /^(?:当地|本地|本市|项目所在地|项目当地)$/u.test(location) ? undefined : projectRainfallLocality(location);
  return { kind: "open", tool, parameters: city ? { city } : {} };
}

/** Classify the user's words independently of the model's proposed tool call. */
export function routeOfficeToolRequest(request: unknown): OfficeToolRoute {
  if (typeof request !== "string" || !request.trim()) return { kind: "none" };
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!]+$/u, "");
  if (coefficientLookup(text)) return { kind: "none" };
  const mentions = domains.filter(([, pattern]) => pattern.test(text));
  if (!mentions.length) return { kind: "none" };
  const clauses = text.split(/[,;。!]/u).filter(Boolean);
  // Resolve exclusions only across explicit, independent clauses. For example,
  // “打开节水工具，排除雨水回用” must never launch a rainwater calculation.
  const active = clauses.filter(clause => !exclude.test(clause));
  if (inquiry.test(text) || active.length !== clauses.length && !clauses.every(clause =>
    !exclude.test(clause) || /^(?:排除|不考虑|不做)/u.test(clause))) return { kind: "query" };
  const fillingCard = fillCardParameters.test(text);
  if (documentAction.test(text) && !fillingCard || openDocument.test(text)) return { kind: "none" };
  const command = active.join(",");
  const tools = mentions.filter(([, domain]) => domain.test(command)).map(([id]) => id);
  if (!tools.length) return { kind: "query" };
  const named = /^(?:(?:请|麻烦|帮我|直接|开始|继续|重新|现在|进行|再|换到|换成)+)?(?:照明(?:系统)?(?:改造|优化)|能源监测平台(?:系统)?|变压器(?:能效提升|改造)?|(?:分布式)?光伏(?:发电)?|雨水(?:回用|回收)|节水改造)(?:投资比选|投资优化|组合比选|(?:测算|计算)(?:工具|卡|一下)?|工具|比选工具|计算器|参数卡)(?:吧)?$/u.test(command);
  const action = named || fillingCard || explicitOpen.test(command) || active.some(clause => calculate.test(clause))
    || /(?:帮我|帮忙|请|试着|想|分别|都要|都需要|做|做个|做一次|开始|进行|用).{0,40}(?:测算|计算|比选|比较一下|估算|估一下|算算|算一个|算一下|试算)/u.test(command);
  if (!action) {
    // A bare subject can answer a preceding question in the agent conversation.
    // It never starts a card by itself or authorizes an unrelated model choice.
    const [entry] = mentions;
    const bare = entry && mentions.length === 1 && !/[\p{Script=Han}]/u.test(command.replace(entry[1], ""));
    return bare ? { kind: "none", candidate: entry[0] } : { kind: "none" };
  }
  if (tools.length > 1) {
    if (tools.length === 2 && tools.includes("water-saving") && tools.includes("rainwater")
        && /节水改造工具,先做雨水(?:回收|回用)/u.test(command)) tools.splice(tools.indexOf("water-saving"), 1);
    else if (/(?:分别|各自|逐个|依次|都要|都需要)/u.test(command) && !/或|还是|选一/u.test(command)) {
      return { kind: "multiple", tools, question: clarifyTool };
    } else return { kind: "clarify", question: clarifyTool };
  }
  const tool = tools[0]!;
  const parameters = readParameters(tool, command);
  if (!parameters) return { kind: "clarify", question: clarifyValues };
  return { kind: "open", tool, parameters };
}

export function officeToolPreparationQuestion(route: OfficeToolRoute | undefined, action: OfficeToolId): string | undefined {
  if (!route || route.kind === "none" && route.candidate !== action) return clarifyTool;
  if (route.kind === "query") return "本轮为只读查询。如需新测算，请明确指定要打开的参数卡。";
  if (route.kind === "clarify") return route.question;
  if (route.kind === "multiple" && !route.tools.includes(action) || route.kind === "open" && action !== route.tool) return clarifyTool;
}

export function applyOfficeToolParameters<T extends { status: string; inputs: object; sources: Record<string, string> }>(
  operation: T, route: OfficeToolRoute | undefined, toolId: OfficeToolId,
): T {
  if (operation.status !== "choose" || route?.kind !== "open" || route.tool !== toolId) return operation;
  if (!Object.keys(route.parameters).length) return operation;
  if (toolId === "rainwater" && "mode" in operation.inputs && operation.inputs.mode === "sample") {
    // Once the user supplies project facts, avoid blending them into the Hui County example.
    Object.assign(operation, { inputs: { mode: "simulated" }, sources: {}, projectInputsRequired: true });
  }
  for (const [field, value] of Object.entries(route.parameters)) {
    const [group, meter] = field.split(".");
    if (toolId === "monitoring-platform" && meter && (group === "existingMeters" || group === "connectedMeters")) {
      const current = Reflect.get(operation.inputs, group);
      Object.assign(current, { [meter]: value });
      operation.sources[group] = "本次对话 · 请核对";
      operation.sources[field] = "本次对话 · 请核对";
    } else {
      Object.assign(operation.inputs, { [field]: value });
      operation.sources[field] = "本次对话 · 请核对";
    }
  }
  return operation;
}
