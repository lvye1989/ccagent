// A sequence is conditional on selecting both measures. Never infer savings from the sequence.
type Link = { before:string; after:string; reason:string; kind:"sequence"|"increment"|"alternative" };
const links:Link[] = [];
function link(before:string, after:string, reason:string, kind:Link["kind"]="increment") {
  for (const a of before.split(" ")) for (const b of after.split(" ")) links.push({before:a,after:b,reason,kind});
}
link("W-04","W-01 W-03 W-05 W-10","先分区计量，计量本身不分摊节水量。","sequence");
link("W-03","W-05 W-01","先修漏，再按修漏后流量核实器具及降压增量。");
link("W-05","W-01","先降压，再按新水压复测单具流量。");
link("W-01","W-02 W-10","按节流后的可替代需求核算回用量。");
link("W-02","W-10","同一末端需求只能替代一次，二次回用按剩余需求计算。");
link("W-11","W-02","淋浴节水影响可回收水量，先核实节水后水源。");
link("W-08","W-02","按优化浓缩倍数后的冷却塔补水需求核算回用量。");
link("W-09","G-04","同一蒸汽凝结水回收量不得在两个系统重复计入。","alternative");
link("W-06","E-16","同一热水负荷的热泵替代方案择一。","alternative");
link("M-01 M-03 M-04","H-01 H-02 E-16","围护负荷降低后重核热源规模与运行热量。");
link("H-03","H-01 H-04 H-05","先平衡水网，再量化调节增量。");
link("H-04 H-05","H-01","按末端分时或分室调整后的热量核算。");
link("H-04","H-05","分室温控须扣除分时降载已经覆盖的时段。");
link("H-06","G-01","以群控后的同工况燃气量重算锅炉设备增效。");
link("H-01","H-02 E-16","先复核节热后的需求，再折算供热方式变化。");
link("H-02","E-16","同一负荷的供热替代路径择一。","alternative");
link("K-06","K-07","同一房间同一时段的关机或设温收益不可叠加。");
link("K-02","K-01","冷站综合电耗应扣除已计算的输配节电。");
link("K-03 K-04","K-01","按自然冷源或热回收之后的剩余冷站负荷计算。");
link("E-06","K-02 W-05 E-15","同一泵或风机的变频与联动收益需分段核实。");
link("E-07","E-06","以电机更新后的功率核算变频节电。");
link("E-09","E-08","按群控后剩余制动能量和同期负荷核算回馈。");
link("E-13","E-12","扣除储能已经削减的需量，按剩余计费峰值核算。");
link("M-02 K-05","K-03","按遮阳或分层空调后的剩余冷负荷重算免费供冷。");
link("E-02","E-03","先换灯，再按新灯实测输入功率计算缩短时长的节电。");
link("E-01","E-13","储能仅用直供以外的弃光与剩余购电量。");
link("E-11","E-02 E-03 K-01 K-06 E-10","先确定分项计量边界，平台不重复计取终端节电。","sequence");
link("E-12","S-03","同一需量事件核对电费差额与补偿结算范围。");
link("G-06","G-01 G-02 G-04","先确认燃气计量边界。","sequence");
link("S-01","S-02 S-04","管理类收益只计独立核验的增量。");
export function implementationPlan(ids: string[]) {
  const chosen = new Set(ids);
  const rules = links.filter(r=>chosen.has(r.before)&&chosen.has(r.after));
  const order:string[]=[];
  while (chosen.size) {
    const next=[...chosen].find(id=>!rules.some(r=>r.kind!=="alternative" && r.after===id && chosen.has(r.before)));
    if (!next) throw new Error("技术措施实施顺序存在循环");
    order.push(next); chosen.delete(next);
  }
  return {order,rules};
}

const rules:Record<string,[RegExp,string,string][]> = {
  commercial:[
    [/闭店后.{0,8}(?:灯|照明|亮)|非营业.{0,6}照明/u,"E-03","营业时段与公区照明时钟不一致，先扣除保安及应急照明。"],
    [/租户.{0,9}(?:分摊|混用|混表|分表)|公区.{0,6}混计/u,"E-11","租户与公区共表，先划清业主可结算边界。"],
    [/低客流.{0,8}(?:满负荷|新风)|闭店后.{0,6}新风/u,"K-04","营业客流与新风运行表不匹配，复核最低服务条件。"],
    [/闭店后.{0,8}(?:冷机|冷站)|冷站.{0,6}低负荷/u,"K-01","核对主机启停表及闭店后的独立冷负荷。"]],
  industrial:[
    [/停产.{0,8}(?:泵|风机)|泵.{0,6}空转/u,"E-06","工艺停产与输送设备运行不同步，区分生产和辅助负荷。"],
    [/蒸汽.{0,8}(?:直排|排放)|凝结水.{0,6}(?:未回收|外排)/u,"W-09","复核蒸汽平衡、可回收温度和回水品质。"],
    [/生产.{0,8}(?:混表|混计|未分项)|车间.{0,8}总表/u,"E-11","按工序分表，基准须按产量、班次和产品结构归一。"],
    [/轻载电机|电机.{0,8}(?:低负载|长期轻载|空载)/u,"E-07","电机容量与实际工况不匹配，按生产周期分档测量。"]],
  healthcare:[
    [/病区.{0,8}(?:热水|回水)|病房.{0,8}等热水/u,"W-06","核对床日和热水循环损耗，保留连续服务需求。"],
    [/医技.{0,6}混表|病区.{0,6}混计/u,"E-11","分开核对医技、普通病区和连续供电负荷。"]],
  education:[
    [/假期.{0,8}(?:亮灯|照明)|空教室.{0,5}灯/u,"E-03","按校历、晚自习及假期区分有效时长。"],
    [/宿舍.{0,8}(?:洗浴|淋浴|长流水)/u,"W-11","按在校人日复核洗浴用水和假期差异。"]],
  venue:[
    [/非赛事.{0,8}(?:亮灯|照明)|空场.{0,5}灯/u,"E-03","分开统计布展、赛事与空场照明时长。"],
    [/空场.{0,8}(?:制冷|空调)|场馆.{0,5}上热下冷/u,"K-05","复核占用区和高大空间分层温度。"]],
  office:[
    [/下班后.{0,8}(?:插座|电脑)|周末.{0,6}待机/u,"E-10","工位设备未随考勤时段关闭，剔除常供电回路。"],
    [/会议室.{0,6}(?:无人亮灯|散会后亮灯)/u,"E-03","按会议预约和实际占用时长核实缩时。"]],
};
export function buildingSignals(building:string|undefined, text:string) {
  return (rules[building??""]??[]).flatMap(([pattern,code,cause],i)=>pattern.test(text)
    ? [{code,cause,id:"BLD-"+building+"-"+(i+1)}]:[]);
}
