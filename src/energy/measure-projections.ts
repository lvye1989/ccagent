import { EnergyError } from "./energy-error.js";

export type Carrier = "electricity" | "water" | "heat" | "gas" | "cost" | "meter";
export type Field = {
  id:string; label:string; survey?:string; max:number; integer?:boolean; positive?:boolean;
  profile?:boolean; rows?:number; columns?:number; basis?:"measured"|"projected"; check?:boolean;
};
const f=(id:string,label:string,max=1e9,positive=false,survey?:string):Field=>({id,label,max,positive,survey});
const pos=(id:string,label:string,max?:number)=>f(id,label,max,true);
const count=(id:string,label:string,max=1e7)=>({...pos(id,label,max),integer:true});
const pct=(id:string,label:string)=>pos(id,label+"（%）",100);
const table=(id:string,label:string,columns:number,rows?:number):Field=>({id,label,max:1e9,profile:true,columns,rows});
const hours=pos("annualHours","适用年小时（h）",8784);
const heat=pos("heatBase","同范围归一年热量上限（GJ）");
const gas=pos("gasBase","受改造影响的年燃气量（m³）");
const extraElectricity=[f("powerPrice","项目电价（元/kWh）",1e6,false,"electricityPrice"),
  f("powerCarbon","电网排放因子（kgCO₂/kWh）",1e4,false,"electricityCarbonFactor")];
const electricity=[...extraElectricity.map(a=>({...a,id:a.id==="powerPrice"?"price":"carbon"})),
  pos("baseline","同范围基准年购电量（kWh）",1e12)];
const fuel=[f("price","燃气单价（元/m³）"),f("carbon","燃气排放因子（kgCO₂/m³）",1e4,false,"gasCarbonFactor")];
const performance=[pct("originalEff","原有效效率"),pct("newEff","改造后有效效率")];
type Output = {saving:number; extraKwh?:number};
type Projected = {
  formula:string; condition:string; fields:Field[]; carrier?:Carrier;
  compute:(values:Record<string,number>,rows:number[][])=>Output;
};
function check(ok:boolean,message:string):asserts ok {
  if(!ok)throw new EnergyError(message,422,"MEASURE_CALC");
}
function within(value:number,limit:number) {
  check(value<=limit+1e-6,"计算量超过同范围年基准，请核对工况、时长和计量范围。");
  return value;
}
function delta(before:number,after:number) {
  check(after<=before,"目标用量或强度超过原值，不能作为正向节约量。");
  return before-after;
}
function powerBands(rows:number[][],baseline:number) {
  let original=0,changed=0,time=0;
  for(const [before,after,h] of rows as [number,number,number][]) {
    check(h>0,"工况小时必须大于零。");
    original+=before*h;changed+=after*h;time+=h;
  }
  check(time<=8784,"非重叠工况年小时合计超限。");
  within(original,baseline);
  return {saving:delta(original,changed)};
}
const efficiencySaving=(base:number,oldEff:number,newEff:number)=>({saving:base*delta(newEff,oldEff)/newEff});

// Projected values describe the incremental change at a fixed service level.
// Each model declares its own evidence requirement. No preset saving rates.
export const projections:Record<string,Projected>={
  "W-02":{
    condition:"已核对逐月水源、产水率、处理能力和扣除雨水后的末端需求",
    formula:"逐月取可收集水量 × 产水率、净产水能力、剩余杂用需求中的最小值，扣除处理输配用电。月间不结转。",
    fields:[table("waterMonths","按 1—12 月填写 12 行，每行可收集水量、净产水能力、剩余杂用需求（m³）",3,12),
      pct("yieldPct","产水率"),f("unitPower","每立方米产水新增用电（kWh/m³）"),...extraElectricity],
    compute:({yieldPct,unitPower},rows)=>{
      const saving=rows.reduce((s,[supply,capacity,demand])=>s+Math.min(supply!*yieldPct!/100,capacity!,demand!),0);
      return {saving,extraKwh:saving*unitPower!};
    }
  },
  "W-07":{
    condition:"已扣除必要加热和消毒时段，复热电量有试验依据",
    formula:"设备数 × 单台保温平均功率 × 可停保温时长，扣除全年新增复热电耗。",
    fields:[count("units","设备数（台）"),pos("holdKw","单台保温平均功率（kW）"),hours,f("reheat","新增复热总电量（kWh/年）")],
    compute:v=>({saving:delta(within(v.units!*v.holdKw!*v.annualHours!,v.baseline!),v.reheat!)})
  },
  "W-08":{
    condition:"已核对同负荷蒸发量、漂水损失及水质允许的浓缩倍数",
    formula:"年补水量＝蒸发量＋漂水量＋排污量。排污量＝蒸发量 ÷（浓缩倍数－1）－漂水量。按相同蒸发量取补水差。",
    fields:[pos("evap","年蒸发水量（m³）"),f("drift","年漂水及其他等浓度损失（m³）"),
      pos("oldCycles","原浓缩倍数"),pos("newCycles","目标浓缩倍数"),pos("makeup","同范围年补水上限（m³）")],
    compute:v=>{
      check(v.oldCycles!>1&&v.newCycles!>=v.oldCycles!,"浓缩倍数须大于 1，且目标不得低于原值。");
      const blow=(cycles:number)=>v.evap!/(cycles-1)-v.drift!;
      const old=blow(v.oldCycles!),target=blow(v.newCycles!);
      check(target>=0,"目标排污量为负，请复核漂水与允许的浓缩倍数。");
      within(v.evap!+old+v.drift!,v.makeup!);
      return {saving:old-target};
    }
  },
  "W-11":{
    condition:"淋浴与池体补水独立计量，已核对服务人次和必要换水量",
    formula:"年淋浴人次 × 单次节水升数 ÷ 1000 ＋ 年泳池补水差。无对应分项填 0，不含加热收益。",
    fields:[{...f("visits","年淋浴人次"),integer:true},f("oldL","原单次用水（L）"),f("newL","目标单次用水（L）"),
      f("poolOld","原年池体补水（m³）"),f("poolNew","目标年池体补水（m³）"),pos("waterBase","同范围自来水年用量（m³）")],
    compute:v=>{
      within(v.visits!*v.oldL!/1000+v.poolOld!,v.waterBase!);
      return {saving:v.visits!*delta(v.oldL!,v.newL!)/1000+delta(v.poolOld!,v.poolNew!)};
    }
  },
  "H-03":{
    condition:"已核实相同供回水条件下管段散热损失，未计入末端控温收益",
    formula:"仅计管网保温。管长 × 单位长度热损差 × 年小时 × 0.0000036 折算 GJ，水力平衡的额外收益需另行核验。",
    fields:[heat,pos("length","供回水管合计长度（m）"),pos("oldLoss","原单位散热（W/m）"),f("newLoss","保温后单位散热（W/m）"),hours],
    compute:v=>{const factor=v.length!*v.annualHours!*0.0000036;
      within(factor*v.oldLoss!,v.heatBase!);return {saving:factor*delta(v.oldLoss!,v.newLoss!)};}
  },
  "H-04":{
    condition:"已排除连续供暖区，核对节假日、值班和恢复供暖负荷",
    formula:"同气象条件下分区降载功率 × 非占用小时 × 0.0036，扣除恢复供暖额外热量。",
    fields:[heat,pos("normalKw","分区原热负荷（kW）"),f("setbackKw","降载后热负荷（kW）"),hours,f("restartGj","年恢复供暖额外热量（GJ）")],
    compute:v=>{
      within(v.normalKw!*v.annualHours!*0.0036,v.heatBase!);
      return {saving:delta(delta(v.normalKw!,v.setbackKw!)*v.annualHours!*0.0036,v.restartGj!)};
    }
  },
  "H-05":{
    condition:"已完成水力平衡，样板间与推广房间的朝向、面积和工况可比",
    formula:"可比房间数 × 样板间同气象日均节热量 × 适用供暖天数。只计分室温控增量。",
    fields:[heat,count("rooms","可比房间数"),count("days","适用供暖天数",366),pos("oldDay","样板间原日热量（MJ）"),f("newDay","试点日热量（MJ）")],
    compute:v=>{
      const factor=v.rooms!*v.days!/1000;
      within(factor*v.oldDay!,v.heatBase!);return {saving:factor*delta(v.oldDay!,v.newDay!)};
    }
  },
  "H-06":{
    condition:"已取得同负荷下换热站群控前后热表数据，未计锅炉设备增效",
    formula:"按各负荷段一次侧输入热功率差 × 对应小时合计折算 GJ。燃气锅炉本体效率另用 G-01。",
    fields:[heat,table("heatBands","每行原一次侧热功率、群控后热功率（kW）、年小时",3)],
    compute:(v,rows)=>({saving:powerBands(rows,v.heatBase!/0.0036).saving*0.0036})
  },
  "K-03":{
    condition:"已按室外湿球温度和换热能力筛选可供冷时段，冷量相同",
    formula:"可替代年冷量 ÷ 原冷站综合 COP，扣除自然冷却塔、泵及其他新增辅机用电。",
    fields:[pos("eligibleCooling","可替代年冷量（kWh 冷量）"),pos("cop","原冷站综合 COP",30),f("freeAux","自然冷却年用电（kWh）")],
    compute:v=>({saving:delta(within(v.eligibleCooling!/v.cop!,v.baseline!),v.freeAux!)})
  },
  "K-05":{
    condition:"已核对人员区舒适度、分层负荷和新风要求，风机与冷源分计",
    formula:"人员区服务不变时，按年冷负荷差 ÷ 冷源 COP 计算，扣除增加的送风用电。",
    fields:[pos("oldCooling","原年冷负荷（kWh 冷量）"),f("newCooling","分层后年冷负荷（kWh 冷量）"),pos("cop","冷源 COP",30),f("fan","年新增送风电耗（kWh）")],
    compute:v=>{
      within(v.oldCooling!/v.cop!,v.baseline!);
      return {saving:delta(delta(v.oldCooling!,v.newCooling!)/v.cop!,v.fan!)};
    }
  },
  "E-05":{
    condition:"已取得适用的力调电费规则和补偿后功率因数评估",
    formula:"年度适用电费基数 × 力调加收比例降幅。只核减加收部分，不计奖励和未经测量的谐波节电。",
    fields:[pos("eligibleBill","年度力调适用电费基数（元）"),f("oldPenalty","原加收比例（%）",100),f("newPenalty","预计加收比例（%）",100)],
    compute:v=>({saving:v.eligibleBill!*delta(v.oldPenalty!,v.newPenalty!)/100})
  },
  "E-07":{
    condition:"已核对同轴输出和实际负载点效率，不含变频调速节电",
    formula:"整组年轴输出电量 ×（1 ÷ 原效率－1 ÷ 新效率）。效率按对应负载点填写。",
    fields:[pos("shaft","整组实际轴输出功率（kW）"),hours,...performance],
    compute:v=>efficiencySaving(within(v.shaft!*v.annualHours!*100/v.originalEff!,v.baseline!),v.originalEff!,v.newEff!)
  },
  "E-08":{
    condition:"已按同步负荷校验可消纳量，排除已有回馈和反送电",
    formula:"逐时段取新增制动能量 × 回馈效率与同步可消纳电量较小值，按年重复次数汇总，扣除装置电耗。",
    fields:[table("braking","每行新增可回收制动能量、同期可消纳电量（kWh）、年次数",3),pct("regen","回馈效率"),f("aux","装置新增年电耗（kWh）")],
    compute:(v,rows)=>{
      let total=0;
      for(const [brake,load,n] of rows as [number,number,number][]) {
        check(Number.isInteger(n)&&n>0,"回馈次数应为正整数。");
        total+=Math.min(brake*v.regen!/100,load)*n;
      }
      return {saving:delta(within(total,v.baseline!),v.aux!)};
    }
  },
  "E-09":{
    condition:"已核实候梯服务水平，空驶记录不含回馈节电",
    formula:"整组待机功率差 × 待机时长 ＋ 减少空驶次数 × 单次净耗电量。",
    fields:[f("idleOld","原整组待机功率（kW）"),f("idleNew","新整组待机功率（kW）"),f("idleHours","年待机时长（h）",8784),
      {...f("avoidedTrips","年减少空驶次数"),integer:true},f("tripKwh","单次空驶净耗电（kWh）")],
    compute:v=>{
      const trips=v.avoidedTrips!*v.tripKwh!;
      within(v.idleOld!*v.idleHours!+trips,v.baseline!);
      return {saving:delta(v.idleOld!,v.idleNew!)*v.idleHours!+trips};
    }
  },
  "E-12":{
    condition:"已确认按最大需量计费，目标需量含合同下限和移峰后的次高峰",
    formula:"逐月累计（原计费需量－移峰后计费需量）× 当月需量单价，包含反弹月份，不折算节电量。",
    fields:[table("demandMonths","按 1—12 月填写 12 行，每行原计费需量、预计计费需量（kW）、单价（元/kW·月）",3,12)],
    compute:(_,rows)=>({saving:rows.reduce((s,[a,b,rate])=>s+(a!-b!)*rate!,0)})
  },
  "E-14":{
    condition:"已核实相同 IT 输出负荷下 UPS 效率，排除制冷及业务负荷变化",
    formula:"全年 UPS 有效输出电量 ×（1 ÷ 原效率－1 ÷ 新效率），不将 IT 负荷计为可切除电量。",
    fields:[pos("it","UPS 年输出电量（kWh）"),...performance],
    compute:v=>efficiencySaving(within(v.it!*100/v.originalEff!,v.baseline!),v.originalEff!,v.newEff!)
  },
  "G-01":{
    condition:"已按相同高位热值和供热输出核对回水温度、烟温与锅炉效率",
    formula:"年适用燃气量 ×（1－原效率 ÷ 改造后效率）。统一高位热值口径，扣除新增辅机电耗。",
    fields:[gas,...performance,f("aux","年新增辅机用电（kWh）"),...extraElectricity],
    compute:v=>({...efficiencySaving(v.gasBase!,v.originalEff!,v.newEff!),extraKwh:v.aux!})
  },
  "G-02":{
    condition:"已按相同菜品、分量和餐次核实样板灶具气耗",
    formula:"全年适用餐次 × 每百餐燃气用量差 ÷ 100，不计就餐人数变化。",
    fields:[gas,count("meals","年适用人餐数",1e9),pos("oldMeal","原百餐气耗（m³）"),f("newMeal","样板百餐气耗（m³）")],
    compute:v=>{
      within(v.meals!*v.oldMeal!/100,v.gasBase!);
      return {saving:v.meals!*delta(v.oldMeal!,v.newMeal!)/100};
    }
  },
  "G-03":{
    condition:"已按相同服务水平复核各负荷段的排补风量和厨房压差",
    formula:"各档排风与补风机合计输入功率差 × 年小时累加，包含降档和恢复时段，不另计空调收益。",
    fields:[table("fanBands","每行原排补风合计功率、联动合计功率（kW）、年小时",3)],
    compute:(v,rows)=>powerBands(rows,v.baseline!)
  },
  "G-04":{
    condition:"已确认自备燃气蒸汽供应及回收边界，未同时计入 W-09",
    formula:"减少蒸汽损失量 × 同范围边际制汽气耗，扣除新增回收用电。外购蒸汽不可直接折算节气。",
    fields:[gas,pos("steamLoss","可减少年蒸汽损失（t）"),pos("gasPerTon","实测边际制汽气耗（m³/t）"),f("aux","年新增用电（kWh）"),...extraElectricity],
    compute:v=>({saving:within(v.steamLoss!*v.gasPerTon!,v.gasBase!),extraKwh:v.aux!})
  },
  "G-05":{
    condition:"已核实被替代燃气量和相同冷、热服务，新增电耗含辅助设备",
    formula:"燃气直燃机改电制冷与电供热。分别按冷、热负荷除以季节 COP，加净增辅机电量。少购燃气与增购电分列。",
    carrier:"gas",fields:[gas,f("cold","年供冷量（kWh 冷量）"),f("heating","年供热量（kWh 热量）"),pos("coolCop","制冷季节 COP",30),
      pos("heatCop","供热季节 COP",30),f("aux","辅机净增电量（kWh）"),...fuel,...extraElectricity],
    compute:v=>{
      check(v.cold!+v.heating!>0,"请核实被替代的冷、热服务量。");
      return {saving:v.gasBase!,extraKwh:v.cold!/v.coolCop!+v.heating!/v.heatCop!+v.aux!};
    }
  },
  "M-02":{
    condition:"已按同朝向、使用时段和电采暖条件核查太阳得热及采光影响",
    formula:"玻璃净面积 × 制冷时段有效辐照量 × 太阳得热系数降幅 ÷ 制冷 COP，扣除采光降低和冬季增耗。",
    carrier:"electricity",fields:[...electricity,pos("glass","玻璃净面积（m²）"),pos("irradiation","制冷期窗面有效辐照量（kWh/m²）"),
      pos("oldShgc","原综合太阳得热系数",1),f("newShgc","新综合太阳得热系数",1),pos("cop","制冷 COP",30),f("penaltyKwh","年新增照明及采暖电耗（kWh）")],
    compute:v=>({saving:delta(within(v.glass!*v.irradiation!*delta(v.oldShgc!,v.newShgc!)/v.cop!,v.baseline!),v.penaltyKwh!)})
  },
  "M-04":{
    condition:"已排除必要新风量，温差与渗风量采用相同时段",
    formula:"减少的非必要渗风量 × 对应采暖温差小时数 × 空气体积热容 ÷ 1000000 折算显热 GJ。",
    fields:[heat,pos("airflow","减少的非必要渗风量（m³/h）"),pos("degreeHours","有效采暖温差小时数（K·h）"),pos("capacity","项目空气体积热容（kJ/m³·K）")],
    compute:v=>({saving:within(v.airflow!*v.degreeHours!*v.capacity!/1e6,v.heatBase!)})
  },
  "S-01":{
    condition:"已通过试点独立分表核实控制收益，已扣除其他措施覆盖时段",
    formula:"仅计控制系统独立作用时段的净功率差 × 年小时，已归入末端措施的收益不得计入。",
    carrier:"electricity",fields:[...electricity,table("controlBands","每行原整组功率、含控制系统的试点功率（kW）、独立年小时",3)],
    compute:(v,rows)=>powerBands(rows,v.baseline!)
  },
  "S-02":{
    condition:"已取得可比试点和对照组的独立费用证据，同服务强度且已剔除其他措施",
    formula:"（试点单位费用下降值－对照组单位费用下降值）× 可比年服务量。固定单价，只核独立费用，不推算物理节能。",
    fields:[pos("volume","年可比服务量（统一单位）"),pos("pilotOld","试点原单位费用（元）"),f("pilotNew","试点新单位费用（元）"),
      pos("refOld","对照组原单位费用（元）"),f("refNew","对照组新单位费用（元）")],
    compute:v=>({saving:within(v.volume!*(v.pilotOld!-v.pilotNew!-v.refOld!+v.refNew!),v.volume!*v.pilotOld!)})
  },
  "S-03":{
    condition:"已核实需求响应资格、合同按响应电量结算及独立事件基线",
    formula:"按事件累计可结算响应功率 × 小时 × 补偿单价，扣除反弹费用和考核扣款。不计为节电或需量电费。",
    fields:[table("events","每行可结算响应功率（kW）、小时、单价（元/kWh）",3),f("deduction","年度反弹费用和考核扣款（元）")],
    compute:(v,rows)=>{
      check(rows.every(row=>row[1]!>0)&&rows.reduce((s,r)=>s+r[1]!,0)<=8784,"响应小时必须为正且年累计不超限。");
      return {saving:rows.reduce((s,[kw,h,rate])=>s+kw!*h!*rate!,0)-v.deduction!};
    }
  },
  "S-04":{
    condition:"已核对签认目标、归一实绩和调试试点，已排除原方案重复收益",
    formula:"可恢复年费用以归一后实际费用超过签认目标的部分为限，且不超过独立调试试点验证的年化改善额。",
    fields:[pos("actualBill","归一实际年费用（元）"),f("targetBill","签认目标年费用（元）"),f("proven","独立试点可恢复年费用（元）")],
    compute:v=>({saving:Math.min(delta(v.actualBill!,v.targetBill!),v.proven!)})
  }
};
