import type { Objective } from "./office-objectives.js";
import { routeOfficeToolRequest } from "./office-tool-routing.js";

export type StudyIntent =
  | { kind: "none" }
  | { kind: "clarify"; question: string }
  | { kind: "study"; objective: Objective | "all" };

const decline = /无须|无需|禁止|先别|(?<!分)别(?:再|给|帮|跑|算|做|选|生成|出|执行|按|根据|用|比|对比|提|推荐|开|进行)|取消|暂停|停止|暂缓|暂不|并非|没让|不(?:需要|必|想|打算|希望|做|要|开|生成|出|跑|选|比|执行|考虑|采用|按|根据|对比|进行|推荐|允许|再|用)|排除|跳过/u;
const inquiry = /什么|为什么|为何|如何|怎样|怎么|是否|能否|哪儿|哪里|教程|例子|示例|解释|讨论|说说|聊聊|说明一下|含义|概念|定义|原理|公式|用法|区别|差异|差别|只读|只看|仅看|查看|查阅|查询|读取|复核|核对|检查|报错|失败|错误|打不开|做过|完成了|做完|出了吗|[吗么]\??$/u;
const edit = /修改|改成|改为|改到|改写|调整|调成|调到|设成|设为|设置|假设|变更|修订|更新|替换|删掉|删除|增加|添加|补充|插入|重写|润色|翻译|校对|排版|编辑|摘录|提取|总结|复述|导出|下载|打开|上传一份|目录|标题|章节|段落|第.{1,6}[章节页段]/u;
const parameters = /(?:预算|电价|水价|折现率|合同期|权重|投资上限|服务费).{0,6}\d|[<>≤≥]|(?:不超|不少|不高于|不低于|至少|最多|上限|下限).{0,4}\d/u;
const unrelated = /股票|基金|证券|债券|理财|资产配置|投资组合|保险|装修|旅游|出行|招聘|营销|销售报告|读书报告|周报|年报|会议纪要|代码|脚本|提示词|逻辑|论文/u;
const discussion = /改造前后|各年减排|合同条款|聊(?:一聊|聊|过|到|着)|在聊|提到|听说|我认为|我觉得|(?:满意|不错|挺好|很棒|真好|挺棒|挺有用)(?:的|了|啊)?$/u;

const select = /比选|优选|择优|筛选|排序|排名|打分|排个序|排一下|比一比|比一下|比较|对比|选出|选择|挑出|(?:帮我|给我)(?:选|挑)|(?:选|挑)一(?:个|套)|推荐|找出|选哪|哪(?:个|套|种|一套)(?:改造)?(?:方案|组合)/u;
const produce = /生成|编制|起草|写一份|做一份|做个|做出|给我|给出|帮我出|我要|想要|来一份|来个|提供|形成|输出|提交|出具|出(?:个|一份|份|一版|改造|方案|报告|比选)|求解|跑一下|跑一遍/u;
const proposal = /方案|组合|报告|改造建议|给我一(?:版|份|套)/u;
const portfolio = /方案|组合|多措施|各措施|各项措施|跨措施|多档位|各档位|专项比选|比选报告/u;
const comprehensive = /多目标|全部目标|所有目标|各(?:个|项|种)?目标|所有指标|各项指标|九(?:个|种)?(?:目标|导向)|9(?:个|种)?(?:目标|导向)|全目标|全部导向|多种导向/u;
const chooseGoal = "希望按哪项目标比选？可选净现值、内部收益率、回收期、总投资、减碳量或综合评分。";

// Financial perspective and discounting are separate choices. They cannot
// be inferred from the project's name or from the presence of a loan.
function goals(text: string) {
  const equity = /资本金|自有资金|自有资本|股东|股权|权益/u.test(text);
  const project = /全(?:部)?投资|总投资|项目投资|项目(?:口径|现金流|的?(?:irr|npv|净现值|内部收益率))|firr|fnpv/u.test(text);
  const projectAndEquity = equity && project;
  const npv = /npv|净现值/u.test(text);
  const irr = /irr|内部收益率|内含报酬率|内部报酬率/u.test(text);
  const payback = /回(?:款|收|本)(?:期|时间|年限|周期|速度|最?快)|收回投资|回笼周期|(?:快|早|短|久)回(?:款|本|收)|回本/u.test(text);
  const simple = /静态|不折现|未折现|不贴现/u.test(text);
  const discounted = /动态|(?<![不未])(?:折现|贴现)|(?<!不)考虑(?:资金)?时间价值/u.test(text);
  const economy = /(?:投资|投入|预算|造价|花钱)(?:额|金额|总额|费用|费用额)?(?:最(?:低|小|少|省)|越少越好|越低越好)|最(?:低|小|少|省)(?:的)?(?:总|初始|建设|前期)?(?:投资|投入|造价|预算)|最省钱|最经济|少花钱|最便宜|省钱优先|最少的钱/u.test(text);
  const carbon = /减碳|降碳|减排|低碳|碳减|碳排放量?最(?:低|少|小)|减少碳排/u.test(text);
  const balanced = /综合(?:评分|最优|排序|打分|考虑|评价|权衡|推荐|平衡|得分)|均衡|兼顾|加权评分|综合效益/u.test(text);
  const selected = new Set<Objective>();
  if (npv) selected.add(equity ? "equity_npv" : "npv");
  if (irr) selected.add(equity ? "equity_irr" : "project_irr");
  if (payback) selected.add(discounted ? "discounted_payback" : "fast_payback");
  if (economy) selected.add("economy");
  if (carbon) selected.add("carbon");
  if (balanced) selected.add("balanced");
  const both = projectAndEquity && (npv || irr) || payback && simple && discounted;
  return { selected, ambiguousRate: irr && !equity && !project, ambiguousTime: payback && !simple && !discounted, balanced, both };
}

export function studyIntent(request: string): StudyIntent {
  const text = request.normalize("NFKC").toLowerCase().replace(/\s+/gu, "").replace(/[。.!]+$/u, "")
    .replaceAll("nvp", "npv").replace(/不考虑(?:资金)?时间价值/gu, "未折现");
  const none = { kind: "none" } as const;
  if (!text || text.length > 1200 || [decline, inquiry, edit, parameters, unrelated, discussion].some(rule => rule.test(text))) return none;
  // Keep the existing single-measure tools and the general report editor in charge of their requests.
  if (routeOfficeToolRequest(text).kind === "open" && !/跨措施|多措施|全部措施/u.test(text)) return none;
  const target = goals(text);
  const all = comprehensive.test(text);
  const comparison = select.test(text);
  const output = proposal.test(text) && produce.test(text);
  const scope = portfolio.test(text);
  const directed = target.selected.size > 0 || all;
  if (!comparison && !output && !/^(?:irr|内部收益率)$/u.test(text)) return none;
  if (!scope && /(?:比较|对比).*(?:npv|irr|净现值|内部收益率)/u.test(text) && !/比选|排名|优选|排序/u.test(text)) return none;
  if (!directed && !(scope && (comparison || output && /最优|最合适/u.test(text)))) return none;
  if (/税前|净现值最(?:小|低)|(?:npv|irr|内部收益率)最(?:小|低)|回收期最长|总投资最大|减碳量最(?:小|低)/u.test(text)) {
    return { kind: "clarify", question: "当前按税后现金流比选，支持净现值和内部收益率最高、回收期最短、投资最低或减碳量最大。希望采用哪个目标？" };
  }
  if (!all && (target.both || target.selected.size > 1) && /还是|或者?/u.test(text)) {
    return { kind: "clarify", question: chooseGoal };
  }
  if (all || target.both || target.selected.size > 1 && /分别|逐个|各自|各出|各给|并列|都(?:要|做|比|跑|给)/u.test(text)) {
    return { kind: "study", objective: "all" };
  }
  if (target.balanced) return { kind: "study", objective: "balanced" };
  if (target.selected.size > 1) return { kind: "study", objective: "all" };
  if (target.ambiguousRate) return { kind: "clarify", question: "请选择“按全投资 IRR 比选”或“按资本金 IRR 比选”。" };
  if (target.ambiguousTime) return { kind: "clarify", question: "请选择“按静态回收期比选”或“按动态回收期比选”。" };
  const [objective] = target.selected;
  if (objective) return { kind: "study", objective };
  if (/最优|最合适|推荐|最大|最小|最高|最低|最快|最短|优先|roi|收益率/u.test(text)) return { kind: "clarify", question: chooseGoal };
  return { kind: "study", objective: "all" };
}
