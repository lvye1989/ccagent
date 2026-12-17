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

export function createDiagnosisCard(data, { onSubmit, onCancel, onField, onComplete, onRoute }) {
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
      const value=await options.request(record,"database/measures",{},payload,request.signal);
      request.signal.throwIfAborted();
      status.textContent="";
      await success(value);
    } catch(error) {
      if (!request.signal.aborted) status.textContent=error.message || "读取失败，请刷新重试。";
    } finally { if (controller===request) {controller=undefined;body.inert=false;} }
  }
  function show(value) {
    const card=createDiagnosisCard(value,{
      onSubmit: async ({selected,open})=>run({operation:"confirm",fingerprint:value.fingerprint,query:value.query,selected,accept:true},async confirmed=>{
        await options.afterLearning(record);
        if (!controller || !options.canInteract(record)) return;
        data.history=[confirmed.receipt,...data.history].slice(0,20);
        renderHistory();
        show(confirmed);
        chosen.clear(); render();
        if (open) options.measureRoute(record,confirmed.items[0],confirmed.revision);
      }),
      onCancel:()=>result.replaceChildren(),
      onField:field=>options.measureSurvey(record,field),
      onComplete:item=>options.measureComplete(record,item),
      onRoute:item=>options.measureRoute(record,item,value.revision),
    });
    result.replaceChildren(card.element); card.open();
  }
  function diagnose(input) { return run({operation:"inspect",query:input},show); }
  const start=button("诊断改造机会",()=>diagnose({observation:question.value,codes:[...chosen],...(need.value && {need:need.value})}),true);
  const clear=button("重置",()=>{ chosen.clear();need.value=system.value=query.value=question.value="";result.replaceChildren();render(); });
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
      title.append(node("strong",item.code+"　"+item.name),node("span",item.system,"measure-muted"),node("span",item.capability,"measure-badge"));
      info.append(title,line("关联需求",item.needs.join("、")),line("适用条件",item.conditions),
        line("调研数据",item.survey),line("参考判据",item.criteria));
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
    for (const item of data.history) history.append(line(new Date(item.time).toLocaleString("zh-CN"),
      item.actor+"　"+item.selected.join("、")+"　v"+item.version+"　调研版本 "+item.revision),
      button("重新核查",()=>diagnose({...item.query,codes:item.selected,need:undefined})));
  }
  function refresh() {
    result.replaceChildren();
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
  body.append(note,question,controls,status,result,history,filters,list);
  panel.append(header,body);
  return { panel, refresh, close };
}
