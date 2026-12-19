const node = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
};
function button(text, click, primary = false) {
  const el = node("button", text, "energy-button" + (primary ? " energy-primary" : ""));
  el.type = "button";
  el.addEventListener("click", click);
  return el;
}
function line(label, text) {
  const el = node("p");
  el.append(node("strong", label + "　"), document.createTextNode(text));
  return el;
}
function select(label, all) {
  const el = node("select");
  el.setAttribute("aria-label", label);
  el.append(Object.assign(node("option",all), {value:""}));
  return el;
}
const group = () => node("div", undefined, "measure-actions");
const toolNames = { "water-saving":"节水改造", rainwater:"雨水回用", "lighting-optimization":"照明优化",
  "monitoring-platform":"能源监测平台", "solar-pv":"光伏", "transformer-efficiency":"变压器" };

export function createDiagnosisCard(data, { onSubmit, onCancel, onField, onComplete, onRoute, onCalculate }) {
  const el = node("section", undefined, "measure-card");
  el.setAttribute("aria-label", "改造机会诊断结果");
  const confirmed = data.status === "confirmed";
  const error = node("p", "", "energy-database-error");
  error.setAttribute("role","alert");
  const setError = message => { error.textContent = message; };
  const title = confirmed ? "已确认排查范围" : "改造机会诊断";
  el.append(node("h3", title + " · " + data.items.length + " 项"),
    node("p", [data.building, "规则 v" + data.version, "调研版本 " + data.revision].filter(Boolean).join(" · "), "measure-muted"),
    node("p",confirmed ? "已保存选择。打开参数卡后仍需复核并确认测算。" : "勾选需要继续排查的措施。可能原因需核实，选择不会签认基线、改写调研或计入收益。"));
  if (data.query.observation) el.append(line("本次描述",data.query.observation));
  if (!data.items.length) el.append(node("p","尚未匹配措施。请补充使用时段、异常设备或资源条件，也可从目录选择措施。"));
  const inputs = [];
  const actions = group();
  const sequence = node("div",undefined,"measure-sequence");
  sequence.setAttribute("aria-live","polite");
  el.append(sequence);
  let busy = false;
  const picked = () => inputs.filter(entry => entry.input.checked).map(entry => entry.item);
  const send = async (cancel, open = false) => {
    if (busy) return;
    busy = true; sync(); setError("");
    try {
      if (cancel) await onCancel();
      else await onSubmit({selected:picked().map(m=>m.code),open});
    } catch (e) { setError(e.message); }
    finally { busy = false; sync(); }
  };
  const confirm = button("确认所选措施",()=>send(false),true);
  const prepare = button("确认并打开参数卡",()=>send(false,true));
  const cancel = button("暂不确认",()=>send(true));
  function sync() {
    const chosen = picked();
    const codes=confirmed ? data.selected : chosen.map(m=>m.code);
    const order=data.plan?.order?.filter(id=>codes?.includes(id))??[];
    sequence.replaceChildren();
    if(order.length>1) {
      sequence.append(line("建议实施顺序",order.join(" → ")));
      for(const r of data.plan.rules.filter(r=>order.includes(r.before)&&order.includes(r.after))) {
        sequence.append(line(r.before+" / "+r.after+"　"+({sequence:"先后关系",increment:"需核增量",alternative:"同范围择一"})[r.kind],r.reason));
      }
    }
    confirm.disabled = busy || !chosen.length;
    cancel.disabled = prepare.disabled = busy;
    prepare.hidden = chosen.length!==1 || !chosen[0]?.card;
    if (!prepare.hidden) prepare.textContent = "确认并打开" + toolNames[chosen[0].card] + "参数卡";
    for (const {input,item} of inputs) input.disabled = busy || !!item.issue;
  }
  for (const item of data.items) {
    const row = node("article",undefined,"measure-result");
    const head = node("label");
    if (!confirmed) {
      const input = node("input"); input.type="checkbox"; input.value=item.code;
      input.addEventListener("change",sync);
      inputs.push({input,item}); head.append(input);
    }
    head.append(node("strong", item.code+"　"+item.name),node("span",item.status,"measure-badge"));
    row.append(head);
    for (const r of item.reasons) {
      row.append(line(r.source+" · "+r.rule,r.signal),line("可能原因",r.cause));
    }
    if (item.issue || item.warning) row.append(node("p",item.issue || item.warning,"measure-caution"));
    const sample=data.learning?.stats.find(s=>s.code===item.code);
    if(sample)row.append(line("选择记录",experienceLabel(sample)));
    if(item.calc?.projectedFormula)row.append(line("改造前初算",item.calc.projectedFormula));
    if(item.calc)row.append(line(item.calc.mode,item.calc.formula));
    row.append(line("建议",item.note));
    const more = node("details");
    more.append(node("summary","适用条件与取证要求 · 原文表 "+item.table),
      line("适用条件",item.conditions),line("排除条件",item.exclude),line("现场核查",item.check));
    row.append(more);
    const fields = group();
    const gaps = item.fields.filter(f=>f.state!=="已填");
    fields.append(node("strong",gaps.length ? "调研待核" : "关联字段已填，仍需核实现场条件"));
    for (const f of gaps) {
      const text = f.label + (f.state==="需核对" ? "（需核对）" : "");
      fields.append(onField ? button(text,()=>onField(f)) : node("span",text,"measure-badge"));
    }
    row.append(fields,node("small",item.capability+" · "+item.route));
    if (confirmed) {
      const next = group();
      if(onCalculate && item.calc) next.append(button("打开"+item.code+"专项测算",()=>onCalculate(item),true));
      if (onComplete && gaps.some(f=>f.state==="待补")) next.append(button("从资料补齐调研",()=>onComplete(item)));
      if (onRoute && (item.card || item.directions.length)) next.append(button(item.card ? "打开"+toolNames[item.card]+"参数卡"
        : item.code==="H-01" ? "核对气候补偿参数" : item.directions.includes("heat-source") ? "进入热源比选" : "查看多目标比选",()=>onRoute(item)));
      row.append(next);
    }
    el.append(row);
  }
  if (!confirmed) { actions.append(confirm,prepare,cancel); el.append(actions); }
  el.append(error);
  sync();
  return {element:el, setError, open(){ el.scrollIntoView?.({block:"nearest"}); }, dispose(){el.remove();}};
}

export function createMeasurePanel(options, record) {
  const panel = node("section", undefined, "energy-database-panel measure-panel");
  const header = node("header", undefined, "energy-database-panel-header");
  const body = node("div",undefined,"energy-database-scroll");
  const note = node("p","","measure-muted");
  const status = node("div","","measure-message"); status.setAttribute("role","status");
  const question = node("textarea"); question.rows=2; question.maxLength=1600;
  question.setAttribute("aria-label","现场现象与约束");
  question.placeholder="描述现场现象或限制，如夜间基础负荷偏高，已确认无分体空调";
  const need = select("改造需求","全部需求"), system=select("技术系统","全部系统");
  const query = node("input"); query.type="search"; query.placeholder="搜索编号、措施、原因或判据"; query.setAttribute("aria-label","搜索技术措施");
  const counter = node("small"), list = node("div"), result=node("div"), history=node("details");
  const chosen = new Set();
  const work=node("div"), learning=node("details",undefined,"measure-learning");
  let data, controller;
  function close() { controller?.abort(); controller=undefined; }
  async function run(payload, success) {
    if (payload && (!options.canInteract(record) || record.dirty)) {
      status.textContent="请先保存调研或方案修改，再进行诊断。"; return;
    }
    close();
    const request = controller = new AbortController();
    status.textContent="正在核对项目资料…";
    body.inert=true;
    try {
      const adminView=!payload && options.canRecordCustomerOutcome?.(record);
      const value=await options.request(record,"database/measures",adminView?{surface:"proposal"}:{},payload,request.signal);
      request.signal.throwIfAborted();
      status.textContent="";
      await success(value);
    } catch(error) {
      if (!request.signal.aborted) {
        status.textContent=error.message || "读取失败，请刷新重试。";
        status.scrollIntoView?.({block:"nearest"});
      }
    } finally { if (controller===request) {controller=undefined;body.inert=false;} }
  }
  function show(value) {
    const card=createDiagnosisCard(value,{
      onSubmit: async ({selected,open})=>run({operation:"confirm",fingerprint:value.fingerprint,query:value.query,selected,accept:true},async confirmed=>{
        await options.afterLearning(record);
        if (!controller || !options.canInteract(record)) return;
        data.history=[confirmed.receipt,...data.history].slice(0,20);
        data.revision=confirmed.revision;
        data.checks=undefined;
        work.replaceChildren();
        renderHistory();
        show(confirmed);
        chosen.clear(); render();
        if (open) options.measureRoute(record,confirmed.items[0],confirmed.revision);
      }),
      onCancel:()=>{result.replaceChildren();work.replaceChildren();},
      onCalculate:item=>openCalc(value.fingerprint,item),
      onField:field=>options.measureSurvey(record,field),
      onComplete:item=>options.measureComplete(record,item),
      onRoute:item=>options.measureRoute(record,item,value.revision),
    });
    result.replaceChildren(card.element); card.open();
  }
  function diagnose(input) { work.replaceChildren();return run({operation:"inspect",query:input},show); }
  const start=button("诊断改造机会",()=>diagnose({observation:question.value,codes:[...chosen],...(need.value && {need:need.value})}),true);
  const clear=button("重置",()=>{ chosen.clear();need.value=system.value=query.value=question.value="";result.replaceChildren();work.replaceChildren();render(); });
  function render() {
    if (!data) return;
    const terms=query.value.toLowerCase().trim().split(/\s+/);
    const rows=data.measures.filter(m=>(!system.value||m.system===system.value)&&(!need.value||m.needs.includes(need.value))&&
      terms.every(t=>[m.code,m.name,m.cause,m.signal,m.conditions,m.criteria,m.survey,m.route,
        ...data.rules.filter(r=>r.codes.includes(m.code)).map(r=>r.signal+r.cause)].join(" ").toLowerCase().includes(t)));
    counter.textContent="显示 "+rows.length+" / "+data.measures.length+" 项　已选 "+chosen.size+" 项"+(chosen.size ? "　"+[...chosen].join("、"):"");
    list.replaceChildren();
    for (const item of rows) {
      const entry = node("div",undefined,"measure-entry");
      const choose=node("input"); choose.type="checkbox"; choose.checked=chosen.has(item.code);
      choose.setAttribute("aria-label","加入诊断 "+item.code+" "+item.name);
      choose.onchange=()=>{ if(choose.checked) chosen.add(item.code); else chosen.delete(item.code);render(); };
      const info=node("details"), title=node("summary");
      const spec=data.calculators?.[item.code];
      const capability=spec?.fields.some(f=>f.basis)?"初算与实测核验":spec?.mode??item.capability;
      title.append(node("strong",item.code+"　"+item.name),node("span",item.system,"measure-muted"),node("span",capability,"measure-badge"));
      info.append(title,line("关联需求",item.needs.join("、")),line("适用条件",item.conditions),
        line("调研数据",item.survey),line("参考判据",item.criteria));
      if(spec)info.append(line("测算口径",spec.projectedFormula??spec.formula));
      for (const rule of data.rules.filter(r=>r.codes.includes(item.code))) info.append(line(rule.id,rule.signal+" → "+rule.cause));
      info.append(line("补充线索",item.signal+" → "+item.cause),line("排除条件",item.exclude),
        line("接入建议",item.note),node("small","来源　"+data.source+"　表 "+item.table+"　"+item.code),
        button("核查此项",()=>diagnose({codes:[item.code],observation:question.value})));
      entry.append(choose,info);list.append(entry);
    }
    if (!rows.length) list.append(node("p","未找到措施，请更换关键词或重置筛选。"));
  }
  function renderHistory() {
    history.replaceChildren(node("summary","本任务确认记录 · 最近 "+data.history.length+" 条"));
    for (const item of data.history) {
      history.append(line(new Date(item.time).toLocaleString("zh-CN"),
      item.actor+"　"+item.selected.join("、")+"　v"+item.version+"　调研版本 "+item.revision),
      button("重新核查",()=>diagnose({...item.query,codes:item.selected,need:undefined})));
      if(item.plan?.rules.length) {
        history.append(line("建议顺序",item.plan.order.join(" → ")));
        for(const rule of item.plan.rules)history.append(line(rule.before+" / "+rule.after,rule.reason));
      }
      const bar=group();
      for(const code of item.selected) {
        const m=data.measures.find(m=>m.code===code);
        if(data.calculators?.[code])bar.append(button(code+" 专项测算",()=>openCalc(item.fingerprint,{...m,calc:data.calculators[code],defaults:data.defaults[code]})));
        if(data.admin)bar.append(button(code+" 登记实绩",()=>openOutcome(item,code)));
      }
      history.append(bar);
    }
    displayLearning(learning,data,save,diagnose);
  }
  function refresh() {
    result.replaceChildren();
    work.replaceChildren();
    return run(undefined,value=>{
      data=value;
      note.textContent=data.source+"　v"+data.version+"　"+data.measures.length+" 项措施，"+data.rules.length+" 个典型现象。参考判据用于筛查。诊断读取已保存的调研、现场描述和所选需求，系统与关键词仅筛选目录。";
      if (need.options.length===1) {
        for (const text of new Set(data.measures.flatMap(m=>m.needs))) need.append(node("option",text));
        for (const text of new Set(data.measures.map(m=>m.system))) system.append(node("option",text));
      }
      renderHistory();
      render();
    });
  }
  query.oninput=system.onchange=need.onchange=render;
  header.append(node("h2","技术措施库"),button("刷新",refresh));
  const controls=group();controls.append(need,start,clear);
  const filters=group();filters.append(node("h3","措施目录"),system,query,counter);
  function save(payload) {
    return run({...payload,revision:data.revision},async()=>{
      await options.afterLearning(record);
      if(!controller || !options.canInteract(record))return;
      await refresh();
      history.open=true;learning.open=true;
      status.textContent="已保存。可在本任务确认记录和实绩中复核。";
      status.scrollIntoView?.({block:"nearest"});
    });
  }
  function openCalc(review,item) {
    calculationForm(work,item,review,(payload,cb)=>cb ? run({...payload,revision:data.revision},cb) : save(payload));
  }
  function openOutcome(item,code) {
    outcomeForm(work,item,code,data.estimates?.find(e=>e.review===item.fingerprint&&e.result.code===code&&e.result.mode==="初算"),save);
  }
  body.append(note,question,controls,status,result,work,history,learning,filters,list);
  panel.append(header,body);
  return { panel, refresh, close };
}

function experienceLabel(s) {
  return "已确认诊断中 "+s.selected+" / "+s.shown+" 个项目选用，本任务选用 "+s.localCount+" 次"+
    (s.similar?"，同类现象选用 "+s.similar+" 个项目":"")+
    (s.medianPct==null?"，可比实绩样本不足":"，"+s.samples+" 个已审项目的年净收益兑现率中位数 "+s.medianPct+"%")+
    (s.advice?"。"+s.advice:"");
}
function money(n) {
  return n==null?"待核":Number(n).toLocaleString("zh-CN",{maximumFractionDigits:2});
}
function displayEstimate(target,r) {
  target.append(line(r.code+" · "+r.mode,r.boundary+"　来源 "+r.source),line("口径",r.detail));
  if(r.newPoints!=null)target.append(line("新增计量点位",r.newPoints+" 个"));
  if(r.annualSaving!=null)target.append(line(r.carrier==="cost"?"年度费用改善或补偿":"年减少量",money(r.annualSaving)+" "+r.unit+
    (r.extraKwh?"，另增购电 "+money(r.extraKwh)+" kWh":"")));
  target.append(line("投资 / 年运维（元）",money(r.investment)+" / "+money(r.annualOperatingCost)),
    line("年毛收益 / 年净收益（元）",money(r.annualGrossBenefit)+" / "+money(r.annualNetBenefit)),
    line("年减碳（tCO₂）",r.annualCarbonReductionTons==null?"未归因":money(r.annualCarbonReductionTons)),
    line("NPV（元） / 静态回收期",money(r.npv)+" / "+(r.paybackYears!=null?money(r.paybackYears)+" 年":r.npv==null?"待核":"无正净收益")));
  if(r.status==="计费待核")target.append(node("p","计费未确认，收益和财务指标待核。","measure-caution"));
}
function inputField(parent,label,id,type="text",value) {
  const box=node("label",label);
  const input=node(type==="textarea"?"textarea":"input");
  input.setAttribute("aria-label",label);
  input.name=id;
  if(type!=="textarea")input.type=type;
  if(type==="number"){input.step="any";input.min="0";}
  if(type!=="checkbox")input.required=true;
  if(value!=null)input.value=String(value);
  box.append(input);parent.append(box);return input;
}
function formFrame(work,title) {
  const form=node("form",undefined,"measure-card");
  form.append(node("h3",title));
  const grid=node("div",undefined,"measure-grid");
  const controls=group(),error=node("p","","measure-caution"),result=node("div");
  error.setAttribute("role","alert");
  const close=button("收起",()=>work.replaceChildren());
  controls.append(close);
  form.addEventListener("input",()=>{result.replaceChildren();error.textContent="";});
  form.addEventListener("submit",e=>e.preventDefault());
  form.append(grid,controls,error,result);work.replaceChildren(form);
  return {form,grid,controls,result,error};
}
function calculationForm(work,item,review,send) {
  const dual=item.calc.fields.some(f=>f.basis);
  const {form,grid,controls,result,error}=formFrame(work,item.code+"　"+item.name+" · "+(dual?"初算或实测核验":item.calc.mode));
  const formula=node("p",item.calc.formula);
  grid.before(formula,node("p","标注「调研」的值已预填，请逐项核实。费用为元，年末等额现金流，不含融资和税费。","measure-muted"));
  const projected=dual&&inputField(grid,"改造前初算（取消勾选切换至实测核验）","projected","checkbox");
  const fields=item.calc.fields.map(f=>{
    const initial=item.defaults?.[f.id];
    const input=inputField(grid,f.label+(initial!=null?" · 调研":""),f.id,f.check?"checkbox":f.profile?"textarea":"number",initial);
    if(f.check)input.required=true;
    else if(!f.profile){input.max=String(f.max);if(f.integer)input.step="1";}
    else if(f.rows)input.rows=Math.min(f.rows,6);
    return [f,input];
  });
  if(projected) {
    projected.checked=true;
    const toggle=()=>{
      formula.textContent=projected.checked?(item.calc.projectedFormula??item.calc.formula):item.calc.formula;
      for(const [field,input] of fields)if(field.basis){
        const hidden=field.basis!==(projected.checked?"projected":"measured");
        input.disabled=hidden;
        input.parentElement.hidden=hidden;
      }
    };
    projected.onchange=toggle;toggle();
  }
  const boundary=inputField(grid,"计量边界（设备、区域及周期）","boundary");
  const source=inputField(grid,"依据或来源编号","source");
  const same=inputField(grid,item.code==="E-13"?"已核实同服务条件、原弃光及剩余负荷":"已核实相同服务范围与工况","same","checkbox");
  same.required=true;
  const billing=item.calc.carrier==="heat"&&inputField(grid,"已核实合同、可结算热量及边际热价","billing","checkbox");
  if(billing){
    const toggle=()=>{for(const [field,input] of fields)if(["price","fixed","oldBill","powerPrice"].includes(field.id))input.required=billing.checked;};
    billing.onchange=toggle;toggle();
  }
  controls.prepend(button("预览测算",()=>{
    if(!form.reportValidity())return;
    const values={};
    for(const [field,input] of fields) {
      if(input.disabled||(!input.required&&!input.value.trim()))continue;
      if(field.check)values[field.id]=Number(input.checked);
      else if(field.profile){
        const rows=input.value.trim().split(/\r?\n/).map(row=>row.trim().split(/[,，\s]+/));
        if(rows.some(row=>row.some(c=>!c||!Number.isFinite(Number(c))))) {error.textContent="请逐行填写数字。";return;}
        values[field.id]=rows.map(row=>row.map(Number));
      } else values[field.id]=Number(input.value);
    }
    const calc={code:item.code,source:source.value,boundary:boundary.value,values,sameService:same.checked,billingConfirmed:!!billing?.checked};
    const payload={operation:"estimate",review,calc};
    void send({...payload,accept:false},response=>{
      result.replaceChildren();
      displayEstimate(result,response.result);
      result.append(button("确认保存本次测算",()=>send({...payload,accept:true}),true));
      result.scrollIntoView?.({block:"nearest"});
    });
  },true));
  form.scrollIntoView?.({block:"start"});
}
function outcomeForm(work,item,code,estimate,save) {
  const {form,grid,controls}=formFrame(work,code+"　登记核验结果");
  grid.before(node("p","仅登记完整年度、可独立归因的年净收益。请勿将组合总收益重复分给单项。"));
  const boundary=inputField(grid,"计量边界","boundary","text",estimate?.result.boundary);
  const source=inputField(grid,"实绩凭证编号","source");
  const start=inputField(grid,"核验开始日","start","date"),end=inputField(grid,"核验结束日","end","date");
  const settlement=inputField(grid,"已签认实测结算 ID（选填）","settlement");settlement.required=false;
  const predicted=inputField(grid,"预测年净收益（元）","predicted","number",estimate?.result.annualNetBenefit);
  const actual=inputField(grid,"实际年净收益（元）","actual","number");
  for(const input of [actual,predicted])input.removeAttribute("min");
  if(estimate){boundary.readOnly=true;predicted.readOnly=true;}
  const reason=inputField(grid,"现场结论、偏差原因和复用建议","reason","textarea");
  const independent=inputField(grid,"已核实独立计量及归因","independent","checkbox");independent.required=true;
  controls.prepend(button("提交学习审核",()=>{
    if(form.reportValidity())void save({operation:"outcome",evidence:{review:item.fingerprint,code,source:source.value,
      boundary:boundary.value,start:start.value,end:end.value,predicted:Number(predicted.value),actual:Number(actual.value),
      reason:reason.value,independent:true,...(settlement.value.trim()?{settlement:settlement.value.trim()}:{})}});
  },true));
  form.scrollIntoView?.({block:"start"});
}
function displayLearning(el,data,save,diagnose) {
  if(!data.learning){el.hidden=true;return;}
  el.hidden=false;
  el.replaceChildren(node("summary","专项测算与诊断学习 · "+data.learning.stats.length+" 项有记录"),
    node("p",data.learning.note,"measure-muted"));
  const checks=data.checks;
  if(checks?.order.length) {
    el.append(line("最近确认批次建议顺序",checks.order.join(" → ")));
    if(checks.issues.length)el.append(node("p","暂停合计。"+checks.issues.join("　"),"measure-caution"));
    else if(checks.annualNetBenefit!=null)el.append(line("已测算项年净收益小计（元）",money(checks.annualNetBenefit)+"，仍需方案复核"));
  }
  for(const estimate of data.estimates??[]) {
    const panel=node("details");
    panel.append(node("summary",estimate.result.code+" · "+estimate.result.mode+"　"+estimate.result.boundary+" · "+new Date(estimate.time).toLocaleString("zh-CN")));
    displayEstimate(panel,estimate.result);
    for(const f of data.calculators[estimate.input.code].fields)if(estimate.input.values[f.id]!=null)panel.append(line(f.label,f.check?"已核实":JSON.stringify(estimate.input.values[f.id])));
    el.append(panel);
  }
  el.append(node("h3","专项工具优先级"));
  const ranking=data.learning.priorities;
  if(!ranking.length)el.append(node("p","暂无已选专项，按项目选择频率积累，不预设排名。"));
  for(const r of ranking)el.append(button(r.code+" · "+data.measures.find(m=>m.code===r.code)?.name+" · "+r.selected+" 个项目",()=>diagnose({codes:[r.code]})));
  for(const stat of data.learning.stats)el.append(line(stat.code,experienceLabel(stat)));
  if(!data.admin) {
    el.append(node("p","管理员可在「编辑方案 → 数据库 → 技术措施库」登记实绩和审核样本。","measure-muted"));
    return;
  }
  el.append(node("h3","实绩学习审核"));
  if(!data.outcomes.length)el.append(node("p","请从本任务确认记录中登记实绩，审核通过后才会纳入参考。"));
  for(const e of data.outcomes) {
    const panel=node("article",undefined,"measure-result");
    panel.append(line(e.code+"　"+e.boundary,e.start+" 至 "+e.end+" · "+e.source),
      line("预测 / 实际（元）",money(e.predicted)+" / "+money(e.actual)),line("现场结论",e.reason));
    if(e.settlement)panel.append(line("结算记录",e.settlement));
    if(e.decision)panel.append(line(e.decision.approved?"已通过":"已驳回",e.decision.by+"　"+e.decision.note));
    else {
      const note=inputField(panel,"审核意见","note");
      for(const approved of [true,false])panel.append(button(approved?"通过审核":"驳回",()=>{
        if(note.reportValidity())void save({operation:"review",id:e.id,approved,note:note.value});
      },approved));
    }
    el.append(panel);
  }
}
