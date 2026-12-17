import { createDataProcessingUI } from "./data-processing.js";
import { createStudyPanel } from "./energy-study.js";
import { createPortfolioPanel } from "./energy-portfolio-review.js";
import { createMvPanel } from "./energy-mv-records.js";
<<<<<<< HEAD
import { createFeedbackPanel } from "./energy-feedback.js";
=======
>>>>>>> 0f0d86f3fa3aa8a88a840056ea3a2f7c96c18f06
import { createMeasurePanel } from "./energy-measures.js";
import { createHeatSourcePanel } from "./energy-heat-source.js";
import { createWeatherPanel, datasetFileActions } from "./energy-weather.js";

// Keep one short window per control. No project values or user text are recorded.
// Queue a task after the frame callback. A second rAF can cost a full extra second
// in an occluded Chrome window. This estimates presentation, not compositor timing.
const controlTimings = new WeakMap();
const foregroundSamples = [];
function responseHistory() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem("energy-response-v1") ?? "[]");
    if (Array.isArray(parsed)) return parsed.filter(pair=>Array.isArray(pair) && pair.length===2 &&
      pair.every(n=>Number.isFinite(n) && n>=0)).slice(-100);
  } catch {}
  return foregroundSamples;
}
function showReliability(options,record) {
  const box = element("div","energy-database-scroll");
  const rows = responseHistory();
  const p95 = i => rows.map(pair=>pair[i]).sort((a,b)=>a-b)[Math.ceil(rows.length*.95)-1];
  box.append(element("p","",rows.length ? "本标签页前台操作 "+rows.length+" 次"+(rows.length<20?"（样本不足）":"")+" · 首次反馈 P95 "+p95(0)+" ms · 结果显示 P95 "+p95(1)+" ms" : "本标签页暂无前台操作样本。"));
  const status = element("p","","正在读取工具记录…");
  box.append(status);
  options.openModal("运行监测",box);
  void options.request(record,"tool-metrics").then(result=>{
    status.textContent="当前账户历史 · 成功率按有效调用统计，幂等重放单列。";
    for(const [title,archive] of [["Agent 工具",result.accountHistory],["用户确认操作",result.confirmedOperationHistory]]) {
      box.append(element("h3","",title));
      if (!archive?.available || !archive.sampleCount) {
        box.append(element("p","",archive?.available ? "暂无调用记录。" : "记录暂不可用。")); continue;
      }
      box.append(element("p","energy-database-muted",archive.from+" — "+archive.through));
      box.append(table(["工具","有效调用","成功率","P95 (ms)","重试","重放","提示"],[archive.summary,...archive.items].map(r=>[
        r.tool==="all"?"合计":r.tool,r.reliabilitySamples,r.successRate==null?"—":(100*r.successRate).toFixed(2)+"%",
        r.p95Ms==null?"—":Math.ceil(r.p95Ms),r.retries,r.idempotencyHits,
        [...(r.reliabilitySamples<100?["不足 100 次"]:[]),...r.alerts.map(a=>a==="low_success_rate"?"成功率低于 99%":"耗时偏高")].join(" · ") || "—"
      ])));
    }
  }).catch(error=>{status.textContent=error.status===403 ? "工具历史仅管理员可见。" : error.message || "监测记录读取失败";});
}
function afterFrame() {
  return new Promise(resolve => requestAnimationFrame(() => {
    // A task after the frame avoids clamped timers. Still include time waiting for the frame itself.
    if (typeof MessageChannel==="undefined") return setTimeout(()=>resolve(performance.now()),0);
    const {port1,port2}=new MessageChannel();
    port1.onmessage=()=>{
      port1.close();
      port2.close();
      resolve(performance.now());
    };
    port2.postMessage(null);
  }));
}

export function measureEnergyResponse(control) {
  if (typeof requestAnimationFrame !== "function" || document.hidden) return () => {};
  const start = performance.now();
  const feedback = afterFrame();
  const foreground = document.hasFocus();
  return () => {
    const updated = performance.now();
    void Promise.all([feedback, afterFrame()]).then(([first, ready]) => {
      if (document.hidden || !control.isConnected) return;
      const recent = controlTimings.get(control) || [];
      recent.push({ feedback: first - start, updated: updated - start, total: ready - start, foreground });
      if (recent.length > 100) recent.shift();
      controlTimings.set(control, recent);
      if (foreground && document.hasFocus()) {
        const rows = responseHistory();
        rows.push([Math.ceil(first-start),Math.ceil(ready-start)]);
        if (rows.length>100) rows.shift();
        try { sessionStorage.setItem("energy-response-v1",JSON.stringify(rows)); } catch {}
      }
      const p95 = key => Math.ceil(recent.map(row => row[key]).sort((a, b) => a - b)[Math.ceil(recent.length * 0.95) - 1]);
      const unfocused = recent.filter(row => !row.foreground).length;
      const scope = unfocused ? `（含 ${unfocused} 次非焦点窗口）` : "";
      control.title = `最近 ${recent.length} 次${scope} · 首次反馈 P95 ${p95("feedback")} ms · 数据就绪 P95 ${p95("updated")} ms · 结果显示 P95 ${p95("total")} ms`;
    });
  };
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, action, className = "energy-button") {
  const node = element("button", className, text);
  node.type = "button";
  if (action) node.addEventListener("click", action);
  return node;
}

function textField(label, { value = "", type = "text", required = false, maxLength = 200, placeholder = "" } = {}) {
  const container = element("label", "energy-database-field", label);
  const input = element(type === "textarea" ? "textarea" : "input", "energy-modal-input");
  if (type !== "textarea") input.type = type;
  else input.rows = 3;
  input.value = value;
  input.maxLength = maxLength;
  input.required = required;
  input.placeholder = placeholder;
  container.append(input);
  return { container, input };
}

function submitButton(text) {
  const submit = button(text, null, "energy-button energy-primary");
  submit.type = "submit";
  return submit;
}

function pane(title) {
  const panel = element("section", "energy-database-panel");
  panel.setAttribute("aria-label", title);
  const header = element("header", "energy-database-panel-header");
  const tools = element("div", "energy-database-actions");
  header.append(element("h2", "", title), tools);
  const status = element("p", "energy-database-status");
  status.setAttribute("role", "status");
  status.hidden = true;
  const content = element("div", "energy-database-scroll");
  panel.append(header, status, content);
  const notify = (message = "", isError = false) => {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("energy-database-error", isError);
  };
  return { panel, tools, content, notify };
}

function table(columns, values) {
  const container = element("div", "energy-table-scroll");
  const table = element("table", "energy-table");
  const headings = table.createTHead().insertRow();
  for (const column of columns) {
    const cell = element("th", "", column);
    cell.scope = "col";
    headings.append(cell);
  }
  const body = table.createTBody();
  for (const valuesRow of values) {
    const row = body.insertRow();
    for (const value of valuesRow) row.insertCell().textContent = value ?? "—";
  }
  container.append(table);
  return container;
}

function loadFileData(file) {
  return new Promise((resolve, reject) => {
    const reader = new window.FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

const productCategories = {
  lighting: "照明", "water-saving": "节水", rainwater: "雨水回用", "solar-pv": "分布式光伏",
  monitoring: "计量与监测", heating: "供热", transformer: "变压器",
};

function productCategorySelect(name, emptyLabel, value = "") {
  const select = element("select", "energy-product-search");
  select.setAttribute("aria-label", name);
  for (const [id, label] of [["", emptyLabel], ...Object.entries(productCategories)]) {
    const option = element("option", "", label);
    option.value = id;
    select.append(option);
  }
  select.value = value;
  return select;
}

function createCoefficientPanel(options, record) {
  const { panel, tools, content, notify } = pane("通用系数参数库");
  const resource = "database/coefficients";
  const search = element("input", "energy-product-search");
  search.type = "search";
  search.placeholder = "搜索名称、地区、年份或来源编号";
  search.setAttribute("aria-label", search.placeholder);
  const groups = element("select", "energy-product-search");
  groups.setAttribute("aria-label", "按公式类别筛选");
  const uploaded = element("input");
  uploaded.type = "checkbox";
  const own = element("label");
  own.append(uploaded, " 仅看上传");
  const summary = element("small", "energy-database-muted");
  const filters = element("div", "energy-database-actions");
  filters.append(search, groups, own, summary);
  const file = element("input");
  file.type = "file";
  file.accept = ".xlsx,.xls,.csv,.json";
  file.hidden = true;
  const download = button("下载模板", () => {
    const lines = [["字段编号", "参数名称", "参数值", "单位", "适用范围", "来源", "来源链接"],
      ...catalog.targets.map(t => [t.id, t.label, "", t.unit, "", "", ""])];
    const csv = lines.map(row => row.map(v => '"' + v.replaceAll('"', '""') + '"').join(",")).join("\r\n");
    const link = element("a");
    link.href = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
    link.download = "通用系数参数库上传模板.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  const upload = button("上传系数", () => file.click());
  const reload = button("刷新", () => void refresh());
  const fill = button("填入调研报告", () => review(), "energy-button energy-primary");
  tools.append(file, reload, download, upload, fill);
  const help = element("details", "energy-database-block");
  help.append(element("summary", "", "使用与上传说明"),
    element("p", "", "默认系数一般无需修改。请核对地区、年份和适用条件。固定参考值后，这些字段将不再自动切换默认值，手填和自动计算的字段受保护。"),
    element("p", "", "按模板上传单表 Excel、CSV 或 JSON 对象数组，最多 2 MB、300 条。填写参数值、单位、适用范围和来源，百分数填 3 表示 3%，无量纲单位填 1。空值行跳过。"),
    element("p", "", "新增名称且留空字段编号可作为自定义参考。上传内容在本工作区各任务共享，删除库中条目不会撤回已填写的数据。"));
  const list = element("div", "energy-coefficient-list");
  const guidance = element("details", "energy-database-block");
  content.append(help, guidance, filters, list);
  let catalog, busy = false, page = 0;
  const selected = new Map();
  function controls() {
    for (const node of [reload, download, upload, fill]) node.disabled = busy || !catalog && node !== reload;
    fill.disabled ||= !selected.size;
    fill.textContent = selected.size ? "填入调研报告（" + selected.size + "）" : "填入调研报告";
  }
  function render() {
    controls();
    if (!catalog) return;
    const terms = search.value.normalize("NFKC").trim().toLowerCase().split(/\s+/u);
    const matches = catalog.items.filter(row => (!uploaded.checked || row.uploaded) && (!groups.value || groups.value === row.group) &&
      terms.every(term => Object.values(row).join(" ").normalize("NFKC").toLowerCase().includes(term)));
    const start = page * 25;
    summary.textContent = matches.length ? (start + 1) + "–" + Math.min(start + 25, matches.length) + " / " + matches.length + " 条" : "没有匹配的系数";
    list.replaceChildren();
    for (const item of matches.slice(start, start + 25)) {
      const row = element("div", "energy-coefficient-row");
      const label = element("label"), checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.disabled = Boolean(item.blocked) || busy;
      checkbox.checked = selected.get(item.field)?.id === item.id;
      checkbox.onchange = () => {
        if (checkbox.checked) selected.set(item.field, item);
        else selected.delete(item.field);
        render();
      };
      label.append(checkbox, element("strong", "", item.label));
      const detail = element("div");
      const source = element(item.url ? "a" : "span", "", item.source);
      if (item.url) { source.href = item.url; source.target = "_blank"; source.rel = "noopener noreferrer"; }
      detail.append(element("div", "", item.scope), source,
        element("small", "energy-database-muted", (item.uploaded ? "用户上传" : item.group) + " · " + item.id));
      const actions = element("div");
      actions.append(element("small", "", item.current ? "已填写 " + item.current : item.blocked ||
        (item.fallback ? "默认值 " + item.fallback : "可填入")));
      if (item.uploaded) actions.append(button("删除", () => review(item)));
      row.append(label, element("strong", "", item.value + (item.unit === "1" ? "" : " " + item.unit)), detail, actions);
      list.append(row);
    }
    const pager = element("div", "energy-database-actions");
    if (page) pager.append(button("上一页", () => { page--; render(); content.scrollTop = 0; }));
    if (start + 25 < matches.length) pager.append(button("下一页", () => { page++; render(); content.scrollTop = 0; }));
    if (selected.size) pager.append(button("清空选择", () => { selected.clear(); render(); }));
    list.append(pager);
  }
  search.oninput = groups.onchange = uploaded.onchange = () => { page = 0; render(); };
  async function refresh(message = "") {
    if (busy) return;
    busy = true;
    render();
    notify("正在读取系数…");
    try {
      catalog = await options.request(record, resource);
      guidance.hidden = !catalog.projectSpecific?.length;
      guidance.replaceChildren(element("summary", "", "需要项目依据的参数（" + (catalog.projectSpecific?.length || 0) + "）"));
      for (const item of catalog.projectSpecific || []) guidance.append(element("p", "", item.label + " · " + item.guidance));
      catalog.items.sort((a, b) => {
        const rank = row => row.uploaded ? 0 : row.recommended ? 1 : row.field === "electricityCarbonFactor" ? 4 : row.field ? 2 : 3;
        return rank(a) - rank(b);
      });
      const previous = groups.value;
      groups.replaceChildren();
      for (const group of ["", ...new Set(catalog.items.map(row => row.group))]) {
        const option = element("option", "", group || "全部类别");
        option.value = group;
        groups.append(option);
      }
      groups.value = previous;
      selected.clear();
      page = 0;
      notify(message);
    } catch (error) { catalog = null; list.replaceChildren(); notify(error.message, true); }
    finally { busy = false; render(); }
  }
  file.onchange = async () => {
    const input = file.files[0];
    file.value = "";
    if (!input || busy || !options.canInteract(record)) return;
    if (input.size > 2 * 1024 * 1024) return notify("请选择 2 MB 以内的文件。", true);
    busy = true;
    render();
    try {
      const data = await loadFileData(input);
      if (!options.canInteract(record)) return;
      const result = await options.request(record, resource, {}, { action: "upload", revision: catalog.revision, name: input.name, data });
      search.value = groups.value = "";
      uploaded.checked = true;
      busy = false;
      await refresh("已新增 " + result.changed + " 条，跳过重复 " + result.duplicates + " 条。");
    } catch (error) { notify(error.message, true); }
    finally { busy = false; render(); }
  };
  function review(remove) {
    if (busy || !options.canInteract(record)) return;
    const form = element("form", "energy-database-form");
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "alert");
    const submit = submitButton(remove ? "确认删除" : "确认填入");
    const rows = [...selected.values()];
    const { revision, taskRevision } = catalog;
    if (remove) form.append(element("p", "", "删除上传的「" + remove.label + " " + remove.value + "」？已填入的调研数据会保留。"));
    else {
      form.append(element("p", "", "将参考值填入「" + (options.getTaskTitle(record) || "当前任务") + "」。选中的默认值将固定，请确认适用范围。"));
      for (const row of rows) form.append(element("strong", "", row.label + "　" + (row.fallback ? "默认 " + row.fallback : "空白") +
        " → " + row.value + " " + row.unit), element("small", "", row.scope + " · " + row.source));
    }
    const actions = element("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), submit);
    form.append(issue, actions);
    form.onsubmit = async e => {
      e.preventDefault();
      if (busy || !options.canInteract(record)) return;
      if (!remove && record.dirty) { issue.textContent = "当前任务有未保存的编辑，请先保存再填入。"; return; }
      busy = true;
      submit.disabled = true;
      try {
        const body = remove ? { action: "remove", revision, id: remove.id }
          : { action: "fill", revision, taskRevision, ids: rows.map(row => row.id) };
        const result = await options.request(record, resource, {}, body);
        options.closeModal(form);
        busy = false;
        if (remove) await refresh("已删除上传的系数。");
        else await options.afterCoefficientFill(record, result);
      } catch (error) { issue.textContent = error.message; }
      finally { busy = false; submit.disabled = false; controls(); }
    };
    options.openModal(remove ? "删除系数" : "核对调研参数", form);
  }
  return { panel, refresh, locate(id) { search.value = id; groups.value = ""; uploaded.checked = false; return refresh(); } };
}

function createProductPanel(options, record) {
  const { panel, tools, content, notify } = pane("产品库");
  const resource = "database/products";
  const search = element("input", "energy-product-search");
  search.type = "search";
  search.setAttribute("aria-label", "搜索产品");
  search.placeholder = "搜索产品编号、类型、用途或参数";
  const category = productCategorySelect("按改造类别筛选", "全部改造类别");
  const filters = element("div", "energy-database-actions");
  filters.append(search, category);
  const list = element("div", "energy-products");
  const add = button("新增产品", () => editProduct(), "energy-button energy-primary");
  const reload = button("刷新", () => void refresh());
  tools.append(reload, add);
  const regional = element("details","study-details");
  content.append(filters, regional, list);
  let catalog, loading = false, after, focusedId;

  function render() {
    add.disabled = !catalog || loading;
    reload.disabled = loading;
    const terms = search.value.normalize("NFKC").toLowerCase().split(/[\s,，、]+/u).filter(Boolean);
    const references = (catalog?.regionalPrices ?? []).filter(r=>
      (!category.value || category.value===r.category) && terms.every(t=>Object.values(r).join(" ").normalize("NFKC").toLowerCase().includes(t)));
    regional.hidden = !references.length;
    regional.replaceChildren(element("summary","","地区成交价 · "+references.length));
    for (const r of references) {
      const line = element("div","energy-database-actions");
      const link = element("a","",r.region+" · "+r.date);
      link.href=r.url;
      link.target="_blank";
      link.rel="noopener noreferrer";
      const title = r.brand+" "+r.type+" "+r.model;
      line.append(link,element("strong","",title),element("span","",r.price+" "+r.unit),button("引用到产品库",()=>editProduct({
        type:title,category:r.category,referenceOnly:true,source:r.id,usage:r.basis,
        parameters:[{label:"品牌",value:r.brand},{label:"型号",value:r.model},{label:"成交地区",value:r.region},{label:"公告日期",value:r.date}],
        marketReference:{price:r.price,unit:r.unit,pricingBasis:r.region+" "+r.date+" "+r.basis,
          quotes:[{label:"中国政府采购网 "+r.id,url:r.url}]}
      })));
      regional.append(line,element("p","energy-database-muted",r.basis));
    }
    const matches = (catalog?.items ?? []).filter(product => {
      if (focusedId) return product.id === focusedId;
      if (category.value && product.category !== category.value) return false;
      const text = [product.id, product.type, productCategories[product.category], product.usage, product.source,
        product.marketReference?.price, product.marketReference?.unit, product.marketReference?.pricingBasis,
        ...(product.marketReference?.quotes.map(({ label }) => label) ?? []),
        ...product.parameters.flatMap(({ label, value }) => [label, value])].join("\n").normalize("NFKC").toLowerCase();
      return terms.every(term => text.includes(term));
    });
    list.replaceChildren();
    if (catalog && !matches.length && !references.length) list.append(element("p", "energy-products-empty", terms.length || category.value ? "没有匹配的产品。" : "产品库暂无记录。"));
    for (const product of matches) {
      const card = element("article", "energy-product");
      const hasIllustration = /^\/energy\/[a-z0-9._-]+\.(png|jpe?g|webp)$/i.test(product.image);
      if (hasIllustration) {
        const photo = element("img");
        photo.src = product.image;
        photo.alt = `${product.type}（类型示意）`;
        photo.loading = "lazy";
        card.append(photo);
      }
      const detail = element("div", "energy-product-detail");
      const productInfo = [product.id, productCategories[product.category], product.referenceOnly && "选型或估价参考"].filter(Boolean);
      detail.append(element("h3", "", product.type), element("span", "energy-product-id", productInfo.join(" · ")));
      if (product.marketReference) {
        const { price, unit, pricingBasis, quotes, userAdjusted } = product.marketReference;
        const reference = element("section", "energy-product-price");
        const amount = element("p", "", userAdjusted ? "用户调整单价 " : "推荐参考单价 ");
        amount.append(element("strong", "", `${price} ${unit}`));
        reference.append(amount, element("p", "energy-database-muted", pricingBasis));
        const links = element("div", "energy-product-price-sources");
        for (const quote of quotes) {
          const url = URL.parse(quote.url);
          if (!url || !["http:", "https:"].includes(url.protocol)) continue;
          const anchor = element("a", "", quote.label);
          anchor.href = url.href;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          links.append(anchor);
        }
        if (links.childElementCount) reference.append(links);
        detail.append(reference);
      }
      if (product.parameters.length) {
        const specs = element("dl", "energy-product-specs");
        for (const item of product.parameters) specs.append(element("dt", "", item.label), element("dd", "", item.value));
        detail.append(specs);
      }
      if (product.usage) detail.append(element("p", "energy-product-usage", product.usage));
      const source = product.source ?? "";
      const illustrationNote = hasIllustration && !source.includes("图片为类型示意") ? "图片为类型示意" : "";
      if (source || illustrationNote) detail.append(element("p", "energy-product-source", [source, illustrationNote].filter(Boolean).join(" · ")));
      const actions = element("div", "energy-database-actions");
      const edit = button("编辑", () => editProduct(product));
      const remove = button("删除", () => removeProduct(product));
      edit.disabled = remove.disabled = loading;
      actions.append(edit, remove);
      if (after) actions.append(button("插入方案", () => void options.onInsert(record, after, product.id), "energy-button energy-primary"));
      detail.append(actions);
      card.append(detail);
      list.append(card);
    }
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    notify("正在读取产品库…");
    render();
    try {
      catalog = await options.request(record, resource);
      if (focusedId && !catalog.items.some(item => item.id === focusedId)) {
        focusedId = undefined;
        search.value = "";
        notify("检索到的产品已变更，请在产品库中重新选择。");
      } else notify();
    } catch (error) { notify(error.message, true); }
    finally { loading = false; render(); }
  }

  function mutation(form, submit, issue, getBody) {
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (loading || !options.canInteract(record)) return;
      let body;
      try { body = getBody(); }
      catch (error) { issue.textContent = error.message; return; }
      submit.disabled = loading = true;
      issue.textContent = "";
      try {
        catalog = await options.request(record, resource, {}, body);
        options.closeModal(form);
        notify(body.operation === "delete" ? "产品已删除。" : "产品已保存。");
      } catch (error) {
        issue.textContent = error.code === "ENERGY_PRODUCT_REVISION" ? "产品库已更新。请关闭对话框、刷新后再操作。" : error.message;
      } finally {
        submit.disabled = loading = false;
        render();
      }
    });
  }

  function editProduct(product) {
    const revision = catalog.revision;
    const form = element("form", "energy-database-form");
    const id = textField("产品编号", { value: product?.id, placeholder: "留空由系统分配", maxLength: 64 });
    id.input.pattern = String.raw`[A-Za-z0-9][A-Za-z0-9._\-]{0,63}`;
    id.input.readOnly = Boolean(product?.id);
    const type = textField("产品名称或类型", { value: product?.type, required: true, maxLength: 120 });
    const group = element("label", "energy-database-field", "改造类别");
    const groupInput = productCategorySelect("改造类别", "未分类", product?.category);
    group.append(groupInput);
    const referenceOnly = element("input");
    referenceOnly.type = "checkbox";
    referenceOnly.checked = product?.referenceOnly === true;
    const referenceLabel = element("label", "energy-database-actions");
    referenceLabel.append(referenceOnly, document.createTextNode("仅供选型或估价参考"));
    const usage = textField("用途", { value: product?.usage, type: "textarea", maxLength: 1000 });
    const source = textField("来源", { value: product?.source, maxLength: 500 });
    const reference = product?.marketReference;
    const price = textField("推荐参考单价", { value: reference?.price, maxLength: 45, placeholder: "例如 120 或 100—150" });
    const priceUnit = textField("计价单位", { value: reference?.unit, maxLength: 40, placeholder: "例如 元/套" });
    const pricingBasis = textField("报价口径", { value: reference?.pricingBasis, type: "textarea", maxLength: 1200,
      placeholder: "注明规格、时间、税费，以及是否含安装等" });
    const priceSources = textField("报价来源（每行填写 名称 | 链接）", { type: "textarea", maxLength: 11_200,
      value: reference?.quotes.map(({ label, url }) => `${label} | ${url}`).join("\n") });
    const priceFields = element("div", "energy-database-form-row");
    priceFields.append(price.container, priceUnit.container);
    const specs = textField("参数（每行填写 参数名称=参数值）", { type: "textarea",
      value: product?.parameters.map(item => `${item.label}=${item.value}`).join("\n"), maxLength: 5000 });
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "status");
    const submit = submitButton("保存产品");
    const actions = element("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), submit);
    form.append(id.container, type.container, group, referenceLabel, priceFields, pricingBasis.container, priceSources.container,
      usage.container, source.container, specs.container, issue, actions);
    mutation(form, submit, issue, () => {
      const parameters = specs.input.value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map(line => {
        const equals = line.indexOf("=");
        const label = line.slice(0, equals).trim();
        const value = line.slice(equals + 1).trim();
        if (equals < 1 || !label || !value) throw new Error("请按「参数名称=参数值」逐行填写。");
        return { label, value };
      });
      const name = type.input.value.trim();
      if (!name) throw new Error("请填写产品名称或类型。");
      const amount = price.input.value.normalize("NFKC").trim().replaceAll(",", "");
      const unit = priceUnit.input.value.trim();
      const basis = pricingBasis.input.value.trim();
      const quotes = priceSources.input.value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map(line => {
        const divider = line.indexOf("|");
        const label = line.slice(0, divider).trim();
        const url = divider < 0 ? null : URL.parse(line.slice(divider + 1).trim());
        if (!label || !url || !["http:", "https:"].includes(url.protocol)) throw new Error("请按「名称 | 网页链接」逐行填写报价来源。");
        return { label, url: url.href };
      });
      if (amount && (!/^\d+(?:\.\d+)?(?:\s*(?:—|–|~|至|-)\s*\d+(?:\.\d+)?)?$/u.test(amount) || !unit || !basis)) {
        throw new Error("请输入单个价格或价格区间，并填写计价单位和报价口径。");
      }
      return { operation: product?.id ? "update" : "create", revision, ...(product?.id && { id: product.id }),
        product: { ...(id.input.value.trim() && { id: id.input.value.trim() }), type: name,
          ...(groupInput.value && { category: groupInput.value }), ...(referenceOnly.checked && { referenceOnly: true }),
          ...(amount ? { marketReference: { price: amount, unit, pricingBasis: basis, quotes } } : reference && { marketReference: null }),
          parameters, usage: usage.input.value.trim(), source: source.input.value.trim(), image: product?.image ?? "" } };
    });
    options.openModal(product?.id ? "编辑产品" : "新增产品", form);
    type.input.focus();
  }

  function removeProduct(product) {
    const revision = catalog.revision;
    const form = element("form", "energy-database-form");
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "status");
    const remove = submitButton("确认删除");
    remove.classList.add("energy-task-destructive");
    const actions = element("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), remove);
    form.append(element("p", "", `删除「${product.type}（${product.id}）」？`), issue, actions);
    mutation(form, remove, issue, () => ({ operation: "delete", id: product.id, revision }));
    options.openModal("删除产品", form);
    actions.firstElementChild.focus();
  }

  function filter() {
    focusedId = undefined;
    render();
  }
  search.addEventListener("input", filter);
  category.addEventListener("change", filter);
  return {
    panel, refresh,
    update(placement) { if (after !== placement) { after = placement; render(); } },
    locate(sourceId) {
      focusedId = sourceId;
      search.value = sourceId || "";
      category.value = "";
      return refresh();
    },
  };
}

const baselineLabels = {
  incomplete: "管理基线所需数据待补齐",
  ready: "待工程师核定",
  approved: "基线已核定",
  stale: "数据已变更，需重新核定",
};
const kindLabels = { unverified: "待核", actual: "真实", estimate: "估算", demo: "演示" };
const stamp = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" });

function downloadProjectData(data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const download = element("a");
  download.href = url;
  download.download = "合同能源项目数据包.json";
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function createBaselinePanel(options, record) {
  const { panel, tools, content, notify } = pane("项目数据包与基线核定");
  const resource = "database/baseline";
  const saveFile = button("下载项目数据包", () => downloadProjectData({ ...result.projectData,
    baseline: result.status === "approved" ? result.approved : null,
  }));
  saveFile.disabled = true;
  const reload = button("刷新", () => void refresh());
  const conflictMetrics = button("调研冲突复核统计", () => void openConflictMetrics());
  conflictMetrics.hidden = true;
  tools.append(saveFile, reload, conflictMetrics);
  let result, loading = false, signing = false;

  async function refresh() {
    if (loading || signing) return;
    conflictMetrics.hidden = !options.canViewSurveyConflictMetrics?.(record);
    loading = reload.disabled = true;
    notify("正在读取项目数据和核定版本…");
    try {
      result = await options.request(record, resource);
      notify();
      render();
    } catch (error) { notify(error.message, true); }
    finally { loading = reload.disabled = false; }
  }

  async function openConflictMetrics() {
    if (!options.canInteract(record) || !options.canViewSurveyConflictMetrics?.(record)) return;
    conflictMetrics.disabled = true;
    try {
      const metrics = await options.request(record, "survey-conflict-metrics");
      if (!options.canInteract(record) || !options.canViewSurveyConflictMetrics?.(record)) return;
      const { observedReviewEntries: observed, current } = metrics;
      const summary = element("div", "energy-database-block");
      summary.append(table(["当前工作区", "数量"], [
        ["待人工复核", current.pendingManual], ["当前自动裁决", current.automatedResolved],
        ["已记录首次处理方式", observed.manualOnlyBaseline], ["实际进入人工复核", observed.actualManualEntries],
        ["首次处理方式缺失", observed.unknownFirstDisposition],
      ]));
      const reduction = observed.reductionRate === null ? "暂无可比较记录。"
        : `按留存且记录了首次处理方式的冲突计算，人工复核入队量减少 ${new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 }).format(observed.reductionRate)}。`;
      summary.append(element("p", "energy-database-muted", reduction));
      options.openModal("调研冲突复核统计", summary);
    } catch (error) { notify(error.message, true); }
    finally { conflictMetrics.disabled = false; }
  }

  function render() {
    saveFile.disabled = !result.projectData;
    const intro = element("div", "energy-database-block");
    intro.append(element("h3", "", baselineLabels[result.status] ?? result.status));
    if (result.issues?.length) {
      const issues = element("ul", "energy-database-errors");
      for (const issue of result.diagnostics?.length ? result.diagnostics : result.issues) {
        const item = element("li", "", typeof issue === "string" ? issue : issue.message);
        if (issue.evidence?.length) {
          const evidence = element("ul");
          for (const row of issue.evidence) {
            const reading = [row.value, row.unit].filter(value => value !== undefined).join(" ");
            evidence.append(element("li", "", [row.fieldId, reading, row.source, row.sourceDate].filter(Boolean).join(" · ")));
          }
          item.append(evidence);
        }
        issues.append(item);
      }
      intro.append(issues);
    }
    const metrics = result.metrics ?? [];
    if (metrics.length) intro.append(table(["基线指标", "核定数据", "口径与来源"],
      metrics.map(metric => [metric.label, metric.value === undefined || metric.value === null ? metric.required ? "待补齐" : "未提供" : [metric.value, metric.unit].filter(value => value !== undefined).join(" "),
        [metric.method, metric.source].filter(Boolean).join(" / ")])));
    content.replaceChildren(intro);
    if (result.findings?.length) {
      const observations = element("details", "energy-database-block");
      observations.append(element("summary", "", "有来源的现状诊断"), table(["现场记录", "相关措施", "证据"], result.findings.map(finding => [
        finding.observation, result.directionOptions?.find(direction => direction.id === finding.direction)?.label ?? "工程师判断",
        [finding.evidence.source, finding.evidence.sourceDate, kindLabels[finding.evidence.kind]].filter(Boolean).join(" · "),
      ])));
      content.append(observations);
    }
    if (result.status !== "approved") renderReview(metrics);
    else {
      const selected = result.approved?.enabledDirections;
      const labels = (result.directionOptions ?? []).filter(direction => selected?.includes(direction.id)).map(direction => direction.label);
      intro.append(element("p", "energy-database-muted", labels.length ? `已启用 ${labels.join("、")}` : "待核定启用的措施方向"));
      const editReview = button("更新基线与启用方向", () => { editReview.disabled = true; renderReview(metrics); });
      intro.append(editReview);
    }
    if (result.history?.length) {
      const history = element("details", "energy-database-block");
      history.open = result.status === "approved";
      history.append(element("summary", "", "核定版本记录"),
        table(["版本", "核定人", "统计期间", "计量边界", "核定时间"], result.history.map(item => {
          const date = new Date(item.reviewedAt);
          return [item.version, item.reviewer, `${item.periodStart} 至 ${item.periodEnd}`, item.boundary,
            Number.isNaN(date.valueOf()) ? item.reviewedAt : stamp.format(date)];
        })));
      content.append(history);
    }
    const data = element("details", "energy-database-block");
    const fields = result.projectData?.fields ?? [];
    data.append(element("summary", "", `项目数据包（${fields.length} 个字段）`));
    const filter = element("input", "energy-product-search");
    filter.type = "search";
    filter.placeholder = "筛选字段、来源或填报值";
    filter.setAttribute("aria-label", "筛选项目数据包");
    const rows = element("div");
    function displayFields() {
      const term = filter.value.trim().normalize("NFKC").toLowerCase();
      const matches = fields.filter(field => [field.id, field.label, field.group, field.value, field.source]
        .some(value => String(value ?? "").normalize("NFKC").toLowerCase().includes(term)));
      rows.replaceChildren(matches.length ? table(["调研字段", "值", "单位", "来源", "来源日期", "数据性质"],
         matches.map(field => [field.label, field.value, field.unit, field.evidenceSource ?? field.source, field.sourceDate, kindLabels[field.kind] ?? field.kind]))
        : element("p", "energy-database-muted", "没有匹配的调研数据。"));
    }
    filter.addEventListener("input", displayFields);
    if (result.projectData?.conflicts?.some(conflict => conflict.resolved === undefined)) {
      data.append(element("p", "energy-database-error", "数据包有待处理的字段冲突。请在调研报告中核对。"));
    }
    data.append(filter, rows);
    displayFields();
    content.append(data);
  }

  function renderReview(metrics) {
    if (result.status === "incomplete") return;
    const available = metrics.filter(metric => metric.value !== undefined && metric.value !== null);
    const form = element("form", "energy-database-form energy-database-block");
    const reviewer = textField("核定人", { required: true, maxLength: 80, value: result.approved?.reviewer });
    const boundary = textField("计量边界", { required: true, value: result.boundary, maxLength: 500, type: "textarea",
      placeholder: "填写纳入基线的建筑、用能范围及表计" });
    const dates = element("div", "energy-database-form-row");
    const start = textField("统计期起日", { type: "date", value: result.periodStart, required: true });
    const end = textField("统计期止日", { type: "date", value: result.periodEnd, required: true });
    dates.append(start.container, end.container);
    form.append(element("h3", "", "核定基线"), reviewer.container, boundary.container, dates);
    const directions = element("fieldset", "energy-database-evidence");
    directions.append(element("legend", "", "启用措施方向"));
    const directionInputs = (result.directionOptions ?? []).map(({ id, label }) => {
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.checked = (result.approved?.enabledDirections ?? []).includes(id);
      const field = element("label");
      field.append(checkbox, document.createTextNode(` ${label}`));
      directions.append(field);
      return [id, checkbox];
    });
    if (directionInputs.length) form.append(directions);
    function evidenceRow(title, sourceValue, previous) {
      const row = element("fieldset", "energy-database-evidence");
      const source = textField("依据", { value: previous?.source ?? sourceValue, required: true, maxLength: 500 });
      const date = textField("来源日期", { type: "date", value: previous?.date, required: true });
      const kind = element("select", "energy-modal-input");
      kind.required = true;
      const label = element("label", "energy-database-field", "数据性质");
      for (const [value, text] of [["", "请选择"], ["actual", "真实"], ["estimate", "估算"], ["demo", "演示"]]) {
        const option = element("option", "", text);
        option.value = value;
        kind.append(option);
      }
      kind.value = previous?.kind ?? "";
      label.append(kind);
      row.append(element("legend", "", title), source.container, date.container, label);
      return { row, controls: { source: source.input, date: date.input, kind } };
    }
    const evidenceFields = new Map(available.map(metric => {
      const previous = result.status === "approved" ? result.approved?.evidence?.[metric.id] : undefined;
      const { row, controls } = evidenceRow(metric.label, metric.source, previous);
      form.append(row);
      return [metric.id, controls];
    }));
    const optional = element("details", "energy-database-block");
    optional.append(element("summary", "", "设备、单价和排放因子等字段的来源登记"));
    const select = element("select", "energy-modal-input");
    select.setAttribute("aria-label", "选择登记来源的字段");
    const empty = element("option", "", "请选择字段");
    empty.value = "";
    select.append(empty);
    const optionalRows = element("div", "energy-database-form");
    const availableFields = new Map((result.projectData?.fields ?? []).filter(field => !evidenceFields.has(field.id)).map(field => [field.id, field]));
    function addOptional(field, previous) {
      if (!field || evidenceFields.has(field.id)) return;
      const { row, controls } = evidenceRow(field.label, field.evidenceSource ?? field.source, previous);
      row.append(button("移除此来源", () => { evidenceFields.delete(field.id); row.remove(); }));
      evidenceFields.set(field.id, controls);
      optionalRows.append(row);
    }
    for (const field of availableFields.values()) {
      const option = element("option", "", `${field.group} · ${field.label}`);
      option.value = field.id;
      select.append(option);
      if (field.kind !== "unverified" && result.approved?.evidence?.[field.id]) addOptional(field, result.approved.evidence[field.id]);
    }
    if (availableFields.size) {
      optional.append(select, button("添加来源登记", () => addOptional(availableFields.get(select.value))), optionalRows);
      form.append(optional);
    }
    const submit = submitButton("确认并锁定基线");
    const actions = element("div", "energy-modal-actions");
    actions.append(submit);
    form.append(element("p", "energy-database-muted", "正式核定需要真实数据及对应来源日期。"), actions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (loading || signing || !options.canInteract(record)) return;
      const evidence = Object.fromEntries([...evidenceFields].map(([id, fields]) => [id, {
        source: fields.source.value.trim(), date: fields.date.value, kind: fields.kind.value,
      }]));
      submit.disabled = reload.disabled = signing = true;
      notify("正在保存核定版本…");
      try {
        result = await options.request(record, resource, {}, {
          revision: result.revision, reviewer: reviewer.input.value.trim(), boundary: boundary.input.value.trim(),
          periodStart: start.input.value, periodEnd: end.input.value, evidence,
          ...(directionInputs.length && { enabledDirections: directionInputs.filter(([, checkbox]) => checkbox.checked).map(([id]) => id) }),
        });
        notify("基线已核定。");
        render();
        await options.afterBaseline(record);
      } catch (error) { notify(error.message, true); }
      finally { submit.disabled = reload.disabled = signing = false; }
    });
    content.append(form);
  }

  return { panel, refresh };
}

const rainfallKinds = { bundled: "随平台提供", installed: "已安装", uploaded: "用户上传" };

function createRainfallPanel(options, record) {
  const { panel, tools, content, notify } = pane("降水数据");
  const resource = "database/rainfall";
  const add = button("上传降水数据", upload, "energy-button energy-primary");
  const searchForm = element("form", "energy-database-actions");
  const query = element("input", "energy-product-search");
  query.type = "search";
  query.placeholder = "按城市、地点或别名查找";
  query.setAttribute("aria-label", "查找降水数据");
  const submit = submitButton("查询");
  searchForm.append(query, submit);
  const list = element("div", "energy-database-rain-list");
  const detail = element("div", "energy-database-block");
  detail.hidden = true;
  tools.append(add);
  content.append(searchForm, list, detail);
  const pageSize = 31;
  let requestId = 0, detailId = 0;

  function closeDetail() {
    detailId++;
    detail.hidden = true;
    detail.replaceChildren();
  }

  async function refresh() {
    const id = ++requestId;
    const ready = measureEnergyResponse(submit);
    closeDetail();
    submit.disabled = true;
    notify("正在读取降水数据…");
    try {
      const { items } = await options.request(record, resource, query.value.trim() ? { query: query.value.trim() } : {});
      if (id !== requestId) return;
      notify();
      showPage(items, 0);
      ready();
    } catch (error) { if (id === requestId) notify(error.message, true); }
    finally { if (id === requestId) submit.disabled = false; }
  }

  function recordActions(item) {
    return datasetFileActions(options, record, resource, item, {
      title: `${item.location}的逐日降水记录`, canRemove: item.kind === "uploaded", refresh,
    });
  }

  function showPage(items, start) {
    const size = 24;
    const fragment = document.createDocumentFragment();
    if (!items.length) fragment.append(element("p", "energy-database-muted", "没有匹配的降水资料。"));
    if (items.length > size) {
      const pages = element("div", "energy-database-actions");
      const move = offset => { closeDetail(); showPage(items, offset); };
      const previous = button("上一页", () => move(start - size));
      const next = button("下一页", () => move(start + size));
      previous.disabled = start === 0;
      next.disabled = start + size >= items.length;
      pages.append(previous, element("span", "energy-database-muted",
        `${start + 1}–${Math.min(start + size, items.length)} / ${items.length}`), next);
      fragment.append(pages);
    }
    for (const item of items.slice(start, start + size)) {
      const row = element("article", "energy-database-rain-item");
      const meta = element("div");
      const metaText = [rainfallKinds[item.kind], item.startDate && `${item.startDate} 至 ${item.endDate}`,
        item.days !== undefined && `${item.days} 条日记录`].filter(Boolean).join(" · ");
      meta.append(element("h3", "", [item.city, item.location].filter(Boolean).join(" / ")),
        element("p", "energy-database-muted", metaText), element("p", "", item.label));
      const actions = recordActions(item);
      actions.prepend(button("查看", () => void read(item.id)));
      row.append(meta, actions);
      fragment.append(row);
    }
    list.replaceChildren(fragment);
  }

  async function read(id, year = "", offset = 0, date) {
    const request = ++detailId;
    detail.hidden = false;
    detail.replaceChildren(element("p", "", "正在读取日降水量…"));
    try {
      const result = await options.request(record, resource, { id, offset, limit: date ? 366 : pageSize, ...(year && { year }) });
      if (request !== detailId) return;
      const { item, annual, totalDays } = result;
      let { days } = result;
      if (date) {
        const index = days.findIndex(day => day.date === date);
        offset = index < 0 ? 0 : Math.floor(index / pageSize) * pageSize;
        days = days.slice(offset, offset + pageSize);
      }
      const header = element("div", "energy-database-actions");
      const filter = element("select", "energy-modal-input");
      filter.setAttribute("aria-label", "筛选降水年份");
      for (const value of ["", ...item.years]) {
        const option = element("option", "", value === "" ? "全部年份" : String(value));
        option.value = String(value);
        filter.append(option);
      }
      filter.value = String(year);
      filter.addEventListener("change", () => void read(id, filter.value));
      header.append(element("h3", "", `${item.location}日降水量`), filter, recordActions(item), button("关闭详情", closeDetail));
      detail.replaceChildren(header);
      const source = element("p", "energy-database-muted", item.label);
      const url = item.sourceUrl && URL.parse(item.sourceUrl);
      if (url && ["http:", "https:"].includes(url.protocol)) {
        const link = element("a", "energy-library-link", "查看来源");
        link.href = url.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        source.append(" ", link);
      }
      detail.append(source);
      if (annual.length) {
        const summaries = element("details");
        summaries.append(element("summary", "", "年度汇总"),
          table(["年份", "日记录", "合计（mm）", "覆盖"], annual.map(row => [row.year, row.days, row.mm, row.complete ? "全年" : "缺日"])));
        detail.append(summaries);
      }
      const daily = table(["日期", "降水（mm）"], days.map(day => [day.date, day.mm]));
      detail.append(daily);
      const located = date && daily.querySelectorAll("tbody tr")[days.findIndex(day => day.date === date)];
      if (located) {
        located.classList.add("energy-database-located-row");
        located.scrollIntoView?.({ block: "nearest" });
      }
      const controls = element("div", "energy-database-actions");
      const prev = button("上一页", () => void read(id, year, Math.max(0, offset - pageSize)));
      const next = button("下一页", () => void read(id, year, offset + pageSize));
      prev.disabled = offset === 0;
      next.disabled = offset + days.length >= totalDays;
      controls.append(prev, element("span", "energy-database-muted", totalDays ? `${offset + 1}–${offset + days.length} / ${totalDays}` : "无记录"), next);
      detail.append(controls);
    } catch (error) {
      if (request === detailId) detail.replaceChildren(element("p", "energy-database-error", error.message));
    }
  }

  function upload() {
    const form = element("form", "energy-database-form");
    const city = textField("城市", { required: true, maxLength: 100 });
    const location = textField("站点或覆盖地点", { required: true, maxLength: 150 });
    const source = textField("数据来源名称", { required: true, maxLength: 200 });
    const sourceUrl = textField("来源链接", { type: "url", maxLength: 2000 });
    const fileLabel = element("label", "energy-database-field", "日降水 CSV（列名 date,mm，日期 YYYY-MM-DD）");
    const file = element("input", "energy-modal-input");
    file.type = "file";
    file.accept = ".csv,text/csv";
    file.required = true;
    fileLabel.append(file);
    const issue = element("p", "energy-database-error");
    issue.setAttribute("role", "status");
    const save = submitButton("上传");
    const actions = element("div", "energy-modal-actions");
    actions.append(button("取消", () => options.closeModal(form)), save);
    form.append(city.container, location.container, source.container, sourceUrl.container, fileLabel, issue, actions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const selected = file.files?.[0];
      if (!selected || save.disabled || !options.canInteract(record)) return;
      save.disabled = true;
      issue.textContent = "";
      try {
        if (!selected.size || selected.size > 1024 * 1024) throw new Error("请上传不超过 1 MB 的逐日降水 CSV。");
        const fileData = await loadFileData(selected);
        if (!options.canInteract(record)) return;
        const { item } = await options.request(record, resource, {}, {
          city: city.input.value.trim(), location: location.input.value.trim(), label: source.input.value.trim(),
          ...(sourceUrl.input.value.trim() && { sourceUrl: sourceUrl.input.value.trim() }), fileName: selected.name, fileData,
        });
        options.closeModal(form);
        query.value = item.city;
        await refresh();
        void read(item.id);
      } catch (error) { issue.textContent = error.message; }
      finally { save.disabled = false; }
    });
    options.openModal("上传降水数据", form);
    city.input.focus();
  }

  searchForm.addEventListener("submit", event => { event.preventDefault(); void refresh(); });
  return {
    panel, refresh,
    async locate(sourceId, date) {
      const locatedDate = /^\d{4}-\d{2}-\d{2}$/u.test(date ?? "") ? date : undefined;
      query.value = "";
      const loading = refresh();
      if (sourceId) await Promise.all([loading, read(sourceId, locatedDate?.slice(0, 4) || "", 0, locatedDate)]);
      else await loading;
    },
    inspect({ locality, datasetId }) {
      query.value = locality ?? "";
      void refresh();
      if (datasetId) void read(datasetId);
    },
  };
}

function createProcessingPanel({ api, getWorkspace, request, canInteract, getTaskTitle, afterProcessingSend, afterProcessingImport, launchAudit }) {
  const panel = element("section", "data-processing-page");
  panel.setAttribute("aria-label", "数据处理");
  let record;
  const { open, close, workspaceChanged, updateControls } = createDataProcessingUI({ root: panel, api, getWorkspace,
    getRecord: () => record, getTaskTitle, launchAudit,
    canSend: current => Boolean(current?.taskId && request && canInteract?.(current)),
    sendToSurvey: (current, run) => request(current, "database/processing/send", { workspace: current.workspace, task: current.taskId },
      { runId: run.id, revision: run.revision }),
    onSurveySent: (current, result) => afterProcessingSend?.(current, result),
    importToLibrary: (current, run) => request(current, "database/processing/import", { workspace: current.workspace, task: current.taskId },
      { runId: run.id, revision: run.revision }),
    onLibraryImported: (current, result, message) => afterProcessingImport?.(current, result, message),
  });
  return { panel, refresh: open, locate: open, close, workspaceChanged, updateTask(current) { record = current; updateControls(); } };
}

export function createEnergyDatabasePanels(options) {
  const builders = { coefficients: createCoefficientPanel, products: createProductPanel, baseline: createBaselinePanel, rainfall: createRainfallPanel, weather: createWeatherPanel,
<<<<<<< HEAD
    study: (options,record)=>{
      const view = createStudyPanel({...options,measureResponse:measureEnergyResponse},record);
      const monitor = button("运行监测",()=>showReliability(options,record));
      monitor.title = "工具历史仅管理员可读";
      view.panel.querySelector("h2").append(" ",monitor);
      return view;
    }, heatSource: createHeatSourcePanel, portfolio: createPortfolioPanel, mv: createMvPanel, feedback: createFeedbackPanel, measures: createMeasurePanel };
=======
    study: createStudyPanel, heatSource: createHeatSourcePanel, portfolio: createPortfolioPanel, mv: createMvPanel, measures: createMeasurePanel };
>>>>>>> 0f0d86f3fa3aa8a88a840056ea3a2f7c96c18f06
  const pages = new WeakMap();
  let processing;
  function pageFor(page, record) {
    if (page === "processing") return processing ??= createProcessingPanel(options);
    let panels = pages.get(record);
    if (!panels) { panels = new Map(); pages.set(record, panels); }
    if (!panels.has(page)) panels.set(page, builders[page](options, record));
    return panels.get(page);
  }
  return {
    show(page, host, record, placement) {
      const view = pageFor(page, record);
      view.updateTask?.(record);
      view.update?.(placement);
      if (host.firstChild !== view.panel) host.replaceChildren(view.panel);
    },
    refresh(page, record, location) {
      const view = pageFor(page, record);
      return location?.sourceId && view.locate ? view.locate(location.sourceId, location.date) : view.refresh();
    },
    close(page, record) {
      if (page === "processing") processing?.close();
      else if (record) pages.get(record)?.get(page)?.close?.();
    },
    workspaceChanged: (workspace) => processing?.workspaceChanged(workspace),
    inspectRainfall: (record, result) => pageFor("rainfall", record).inspect(result),
  };
}
