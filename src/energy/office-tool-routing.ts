import { pvMountType } from "./office-pv.js";

const toolDomains = {
  "lighting-optimization": /照明|灯具|灯管|节能灯|筒灯|吸顶灯|路灯|LED灯/iu,
  "water-saving": /节水(?:改造|测算|卡片|工具|比选|投资|计算)|水嘴|水龙头|冲厕|便器|检漏|漏点/u,
  rainwater: /雨水(?:回收|收集|回用|利用|测算|模拟|工具|卡片)/u,
  "monitoring-platform": /(?:能源|能耗)?(?:在线)?监(?:控|测)平台|(?:能源|能耗)(?:在线)?监(?:控|测)系统|分项计量平台/u,
  "solar-pv": /光伏/u,
  "transformer-efficiency": /变压器/u,
};

export type OfficeToolId = keyof typeof toolDomains;
type Parameters = Record<string, string | number>;
export type OfficeToolRoute =
  | { kind: "none"; candidate?: OfficeToolId }
  | { kind: "query" }
  | { kind: "clarify"; question: string }
  | { kind: "multiple"; tools: OfficeToolId[]; question: string }
  | { kind: "open"; tool: OfficeToolId; parameters: Parameters };

const domains = Object.entries(toolDomains) as [OfficeToolId, RegExp][];
const clarifyTool = "您希望先打开哪一项测算的参数卡？请指定一个改造方向。";
const clarifyValues = "参数存在冲突或超出范围。请核实数值和单位，再打开参数卡。";
const explicitOpen = /打开|重开|再开|启动|开一张|调出|切换到|换到|换成|(?:调用|运行|执行|启用|使用|采用|用一下).*(?:工具|测算卡|计算器|参数卡|卡片)/u;
const calculate = /^(?:(?:请|帮忙|帮我|麻烦|现在|直接|开始|我要|我想|再|继续|重新|先|分别|试着|一起)+)?(?:算一下|算算|估一估|估一下|跑一下|试算|计算|测算|估算|比选|进行|模拟)/u;
const exclude = /先别|不要|别再|无需|不用|暂不|不必|不允许|暂缓|取消|停止|禁止|不想|不需要|不许|没让|并非|无须|拒绝|并不|未要求|(?<!分)别(?:给|帮|动|再|开启|启动|打开|执行|发起|调用|算|运行|测算|做|用)|排除|不(?:再|运行|发起|触发|做|使用|执行|考虑|开|计算|准备|测算)/u;
const inquiry = /如何|怎么|怎样|为什么|为何|哪里|能否|是否|哪些|几步|哪个|什么|原理|含义|教学|示例指令|口令|用法|使用方法|说明一下|解释|谁|请问|读取|查阅|读一下|查看|查询|只读|只看|仅看|仅分析|只分析|算过|算出结果|没法|无法|未提供|失效|失败|不能|打不开|不起作用|报错|有问题|举例|假设|[?？]|[吗么]$|(?:核对|检查).*结果/u;
const documentAction = /(?:插到|编辑|改写|撰写|润色|翻译|导出|下载|生成|编制|录入|整理|修改|更新|替换成|列入|加入|写进|写入|重写|删除|上传|填入|排版|补充|汇总).*?(?:报告|附表|文档|正文|目录|方案|表格|清单|章节|材料|文字|图片|说明|数据|段落|模板|参数|第.{1,8}章|文件)/u;
const openDocument = /打开.*(?:报告|文档|附件|说明书|记录|清单|目录|图片|模板|文件|测算表|结果)/u;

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
    for (const match of text.matchAll(expression)) {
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

/** Classify the user's words independently of the model's proposed tool call. */
export function routeOfficeToolRequest(request: unknown): OfficeToolRoute {
  if (typeof request !== "string" || !request.trim()) return { kind: "none" };
  const text = request.normalize("NFKC").replace(/[\s“”"'「」]/gu, "").replace(/[。.!]+$/u, "");
  const mentions = domains.filter(([, pattern]) => pattern.test(text));
  if (!mentions.length) return { kind: "none" };
  const clauses = text.split(/[,;。!]/u).filter(Boolean);
  // Resolve exclusions only across explicit, independent clauses. For example,
  // “打开节水工具，排除雨水回用” must never launch a rainwater calculation.
  const active = clauses.filter(clause => !exclude.test(clause));
  if (inquiry.test(text) || active.length !== clauses.length && !clauses.every(clause =>
    !exclude.test(clause) || /^(?:排除|不考虑|不做)/u.test(clause))) return { kind: "query" };
  if (documentAction.test(text) || openDocument.test(text)) return { kind: "none" };
  const command = active.join(",");
  const tools = mentions.filter(([, domain]) => domain.test(command)).map(([id]) => id);
  if (!tools.length) return { kind: "query" };
  const named = /^(?:(?:请|麻烦|帮我|直接|开始|继续|重新|现在|进行|再|换到|换成)+)?(?:照明(?:系统)?(?:改造|优化)|能源监测平台(?:系统)?|变压器(?:能效提升|改造)?|(?:分布式)?光伏(?:发电)?|雨水(?:回用|回收)|节水改造)(?:投资比选|投资优化|组合比选|(?:测算|计算)(?:工具|卡|一下)?|工具|比选工具|计算器|参数卡)(?:吧)?$/u.test(command);
  const action = named || explicitOpen.test(command) || active.some(clause => calculate.test(clause))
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
    } else {
      Object.assign(operation.inputs, { [field]: value });
      operation.sources[field] = "本次对话 · 请核对";
    }
  }
  return operation;
}
