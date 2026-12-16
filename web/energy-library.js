import { renderAuditUtilityReferences } from "./audit-utility-references.js";
const panels = new WeakMap();
const displayDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeZone: "Asia/Shanghai" });
const sources = { archive: "归档资料", processing: "数据处理", products: "产品库", coefficients: "通用系数参数库", weather: "气象数据", rainfall: "降水数据" };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, action, className = "energy-button") {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function fileSize(size) {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}

function fileDetails(item) {
  const date = item.addedAt ? new Date(item.addedAt) : undefined;
  return [
    date && Number.isFinite(date.valueOf()) ? displayDate.format(date) : "",
    Number.isFinite(item.size) ? fileSize(item.size) : "",
    Number.isInteger(item.sectionCount) ? `${item.sectionCount} 段` : "",
  ].filter(Boolean).join(" · ");
}

function assetLink(sourceUrl, id, kind, label, location, downloadName) {
  if (!sourceUrl || !id) return null;
  const href = sourceUrl(id, kind, location?.locator, location?.page, Boolean(downloadName));
  if (!href) return null;
  const url = URL.parse(href, window.location.href);
  if (url?.origin !== window.location.origin || !["http:", "https:"].includes(url?.protocol)) return null;
  const link = element("a", "energy-library-link", label);
  link.href = url.href;
  if (downloadName) link.download = downloadName;
  else {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  return link;
}

function graphValue(value, unit) {
  if (value === undefined || value === null || value === "") return "待核";
  if (value === "待核" || value === "—") return value;
  return unit ? `${value} ${unit}` : String(value);
}

function retrievalLabel(index, search) {
  const retrieval = search ?? index;
  if (retrieval?.mode === "keyword") {
    return search && index?.mode === "hybrid" ? "本次回退到关键词检索" : "关键词检索";
  }
  if (retrieval?.mode !== "hybrid") return "";
  const model = retrieval.model || index?.model;
  const coverage = Number.isInteger(retrieval.indexedChunks) && Number.isInteger(retrieval.totalChunks) && retrieval.totalChunks > 0
    ? `已向量化 ${retrieval.indexedChunks}/${retrieval.totalChunks} 段` : "";
  return ["关键词 + 语义检索", model, coverage].filter(Boolean).join(" · ");
}

function createPanel(initialOptions) {
  let options = initialOptions;
  let showingGraph = false;
  let candidate = "";
  let removing = undefined;
  let lastArchiveQuery;
  let lastItems, lastResults, lastGraph, lastCalculations, lastUtilityReferences;
  const panel = element("section", "energy-library");
  panel.id = "energy-library";
  panel.setAttribute("aria-label", "数据检索");

  const header = element("header", "energy-library-header");
  const heading = element("h2", "", "数据检索");
  const actions = element("div", "energy-library-actions");
  const files = element("input");
  files.type = "file";
  files.accept = ".doc,.docx,.pdf,.xlsx,.csv,.txt,.md,.json,.png,.jpg,.jpeg";
  files.multiple = true;
  files.hidden = true;
  files.setAttribute("aria-label", "选择要归档的资料");
  files.addEventListener("change", () => {
    const selected = Array.from(files.files ?? []);
    files.value = "";
    if (selected.length) options.onUpload(selected);
  });
  const upload = button("上传并归档", () => files.click());
  const close = button("×", () => options.onClose?.(), "energy-icon-button");
  close.setAttribute("aria-label", "关闭数据检索");
  actions.append(upload, close, files);
  header.append(heading, actions);

  const navigation = element("nav", "energy-library-navigation");
  navigation.setAttribute("aria-label", "数据检索视图");
  const documents = button("归档资料", () => selectView(false));
  const relations = button("公式图谱", () => selectView(true));
  documents.setAttribute("aria-controls", "energy-library-documents");
  relations.setAttribute("aria-controls", "energy-library-graph");
  navigation.append(documents, relations);
  const status = element("p", "energy-library-status");
  status.setAttribute("role", "status");

  const archive = element("div", "energy-library-page");
  archive.id = "energy-library-documents";
  const searchForm = element("form", "energy-library-search");
  const search = element("input", "energy-library-input");
  search.type = "search";
  search.maxLength = 300;
  search.placeholder = "按名称、数据内容或用途检索";
  search.setAttribute("aria-label", "检索项目资料");
  const submitSearch = element("button", "energy-button", "搜索");
  submitSearch.type = "submit";
  const resetSearch = button("清除", () => {
    search.value = "";
    options.onSearch("");
    search.focus();
  });
  resetSearch.hidden = true;
  searchForm.addEventListener("submit", event => {
    event.preventDefault();
    if (!submitSearch.disabled) options.onSearch(search.value.trim());
  });
  searchForm.append(search, submitSearch, resetSearch);
  const content = element("div", "energy-library-content");
  const retrievalStatus = element("p", "energy-library-file-meta energy-library-retrieval-status");
  retrievalStatus.setAttribute("role", "status");
  const sourceFilter = element("select", "energy-library-input energy-library-source-filter");
  sourceFilter.setAttribute("aria-label", "筛选数据来源");
  for (const [value, label] of [["", "全部来源"], ...Object.entries(sources)]) {
    const option = element("option", "", label);
    option.value = value;
    sourceFilter.append(option);
  }
  sourceFilter.addEventListener("change", () => {
    const { items = [], results, reportedUtilityReferences } = options.record.library ?? {};
    renderDocuments(items, results, reportedUtilityReferences ?? []);
  });
  const resultSummary = element("p", "energy-library-count");
  const rows = element("ul", "energy-library-list");
  rows.setAttribute("aria-label", "项目归档资料");
  content.append(retrievalStatus, sourceFilter, resultSummary, rows);
  archive.append(searchForm, content);

  const graphPage = element("div", "energy-library-page");
  graphPage.id = "energy-library-graph";
  const graphForm = element("form", "energy-library-graph-form");
  const graphFilter = element("input", "energy-library-input");
  graphFilter.type = "search";
  graphFilter.placeholder = "按名称筛选公式";
  graphFilter.setAttribute("aria-label", "筛选公式");
  graphFilter.addEventListener("input", refreshFormulas);
  const formulas = element("select", "energy-library-input");
  formulas.setAttribute("aria-label", "选择公式");
  formulas.addEventListener("change", () => {
    candidate = formulas.value;
    submitGraph.disabled = !candidate || Boolean(options.record.library?.loading);
  });
  const submitGraph = element("button", "energy-button", "查看关系");
  submitGraph.type = "submit";
  graphForm.addEventListener("submit", event => {
    event.preventDefault();
    if (candidate && !submitGraph.disabled) options.onGraph(candidate);
  });
  graphForm.append(graphFilter, formulas, submitGraph);
  const graph = element("div", "energy-library-content energy-library-graph-content");
  graph.setAttribute("aria-label", "公式、参数和来源关系");
  graphPage.append(graphForm, graph);

  const confirm = element("dialog", "energy-library-confirm");
  const confirmHead = element("header", "energy-library-header");
  const confirmTitle = element("h2", "", "删除归档资料");
  confirmTitle.id = "energy-library-confirm-title";
  confirm.setAttribute("aria-labelledby", confirmTitle.id);
  const confirmMessage = element("p", "energy-library-confirm-message");
  confirmHead.append(confirmTitle);
  const confirmActions = element("div", "energy-library-confirm-actions");
  const cancelDelete = button("取消", () => confirm.close());
  cancelDelete.autofocus = true;
  const deleteNow = button("确认删除", () => {
    const id = removing;
    confirm.close();
    if (id && !options.record.library?.loading) options.onDelete(id);
  }, "energy-button energy-library-delete");
  confirm.addEventListener("close", () => { removing = undefined; });
  confirmActions.append(cancelDelete, deleteNow);
  confirm.append(confirmHead, confirmMessage, confirmActions);
  panel.append(header, navigation, status, archive, graphPage, confirm);

  function selectView(showGraph) {
    showingGraph = showGraph;
    documents.classList.toggle("selected", !showingGraph);
    relations.classList.toggle("selected", showingGraph);
    documents.setAttribute("aria-pressed", String(!showingGraph));
    relations.setAttribute("aria-pressed", String(showingGraph));
    archive.hidden = showingGraph;
    graphPage.hidden = !showingGraph;
  }
  selectView(false);

  function markForDeletion(item) {
    removing = item.id;
    confirmMessage.textContent = `删除《${item.name}》的归档原件和 Markdown？此资料将从数据检索中移除。`;
    confirm.showModal();
  }

  function originalRemoval(item) {
    const remove = button("删除原件", () => markForDeletion(item), "energy-button energy-quiet energy-library-delete energy-library-remove");
    remove.setAttribute("aria-label", `删除${item.name}`);
    remove.disabled = Boolean(options.record.library?.loading || options.record.library?.pending || options.record.pending);
    return remove;
  }

  function usageSwitch(id, name, enabled = true) {
    if (!options.onToggle) return undefined;
    const label = element("label", "energy-library-switch");
    const control = element("input", "energy-library-switch-control");
    control.type = "checkbox";
    control.setAttribute("role", "switch");
    control.setAttribute("aria-label", `允许 Agent 检索${name}`);
    control.checked = enabled;
    control.dataset.libraryEnabled = String(enabled);
    const track = element("span", "energy-library-switch-track");
    track.setAttribute("aria-hidden", "true");
    const description = element("span", "energy-library-switch-label", enabled ? "已启用" : "已停用");
    control.addEventListener("change", () => {
      description.textContent = control.checked ? "已启用" : "已停用";
      options.onToggle(id, control.checked);
    });
    label.append(control, track, description);
    return label;
  }

  function renderDocuments(items, results, utilityReferences = []) {
    rows.replaceChildren();
    rows.setAttribute("aria-label", results ? "数据检索结果" : "项目归档资料");
    sourceFilter.hidden = !results;
    if (results) {
      const selected = sourceFilter.value;
      const matches = selected ? results.filter(hit => (hit.collection ?? "archive") === selected) : results;
      const references = !selected || selected === "archive" ? utilityReferences : [];
      resultSummary.textContent = references.length
        ? `找到 ${references.length} 份账单参考、${matches.length} 个资料片段`
        : matches.length ? `找到 ${matches.length} 个资料片段` : "未找到匹配的资料。";
      for (const archive of references) {
        const row = element("li", "energy-library-card");
        const head = element("div", "energy-library-card-header");
        head.append(element("h3", "", archive.name));
        const toggle = usageSwitch(archive.id, archive.name, archive.enabled);
        if (toggle) head.append(toggle);
        row.append(head, renderAuditUtilityReferences(archive.references, "", (label, citation) =>
          assetLink(options.sourceUrl, archive.id, "original", label, { page: citation.page })));
        rows.append(row);
      }
      for (const hit of matches) {
        const row = element("li", "energy-library-card");
        const head = element("div", "energy-library-card-header");
        const title = element("h3", "", hit.name);
        const locator = element("p", "energy-library-locator", hit.locator);
        const excerpt = element("blockquote", "energy-library-excerpt", hit.text);
        const hitActions = element("div", "energy-library-actions");
        if (hit.collection && hit.collection !== "archive") {
          if (options.onOpenSource) hitActions.append(button("定位来源", () => options.onOpenSource(hit)));
        } else {
          const original = assetLink(options.sourceUrl, hit.documentId, "original", "核对原文", hit);
          const save = assetLink(options.sourceUrl, hit.documentId, "original", "保存原件", undefined, hit.name);
          const toggle = usageSwitch(hit.documentId, hit.name, hit.enabled);
          if (toggle) hitActions.append(toggle);
          if (original) hitActions.append(original);
          if (save) hitActions.append(save);
          hitActions.append(originalRemoval({ id: hit.documentId, name: hit.name }));
        }
        head.append(title, hitActions);
        row.append(head, locator, excerpt);
        rows.append(row);
      }
      return;
    }
    resultSummary.textContent = items.length ? `已归档 ${items.length} 份资料` : "暂无归档资料。上传资料后，Agent 可在当前任务中检索和引用。";
    for (const item of items) {
      const row = element("li", "energy-library-card");
      const head = element("div", "energy-library-card-header");
      const title = element("h3", "", item.name);
      const itemActions = element("div", "energy-library-actions");
      const original = assetLink(options.sourceUrl, item.id, "original", "原件");
      const markdown = assetLink(options.sourceUrl, item.id, "markdown", "Markdown");
      const save = assetLink(options.sourceUrl, item.id, "original", "保存原件", undefined, item.name);
      const toggle = usageSwitch(item.id, item.name, item.enabled);
      if (toggle) itemActions.append(toggle);
      if (original) itemActions.append(original);
      if (markdown) itemActions.append(markdown);
      if (save) itemActions.append(save);
      itemActions.append(originalRemoval(item));
      head.append(title, itemActions);
      row.append(head, element("p", "energy-library-file-meta", fileDetails(item)));
      if (item.warnings?.length) {
        const warnings = element("ul", "energy-library-file-warnings");
        for (const warning of item.warnings) warnings.append(element("li", "", warning));
        row.append(warnings);
      }
      rows.append(row);
    }
  }

  function refreshFormulas() {
    const query = graphFilter.value.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
    formulas.replaceChildren(element("option", "", "请选择公式"));
    formulas.firstChild.value = "";
    for (const [id, formula] of Object.entries(options.record.snapshot?.calculations ?? {})) {
      if (!`${formula.label ?? ""} ${id}`.normalize("NFKC").toLocaleLowerCase("zh-CN").includes(query)) continue;
      const label = formula.unit ? `${formula.label}（${formula.unit}）` : formula.label;
      const option = element("option", "", label);
      option.value = id;
      formulas.append(option);
    }
    formulas.value = [...formulas.options].some(option => option.value === candidate) ? candidate : "";
    submitGraph.disabled = !formulas.value || Boolean(options.record.library?.loading);
  }

  function renderGraph(data) {
    graph.replaceChildren();
    if (!data?.formula) {
      graph.append(element("p", "energy-library-count", "选择一个公式，查看当前项目的参数和来源。"));
      return;
    }
    const { formula, parameters = [] } = data;
    const root = element("article", "energy-library-node energy-library-formula-node");
    const formulaHeader = element("div", "energy-library-node-heading");
    formulaHeader.append(element("h3", "", formula.label), element("strong", "", graphValue(formula.displayValue ?? formula.value, formula.unit)));
    root.append(formulaHeader);
    if (formula.expression) root.append(element("p", "energy-library-expression", formula.expression));
    graph.append(root);
    if (!parameters.length) {
      graph.append(element("p", "energy-library-count", "当前计算路径没有可展开的项目输入参数。"));
      return;
    }
    const branches = element("ul", "energy-library-branches");
    branches.setAttribute("aria-label", "当前计算路径所用参数");
    parameters.forEach(parameter => {
      const branch = element("li", "energy-library-branch");
      const node = element("details", "energy-library-node energy-library-parameter-node");
      node.open = parameters.length <= 6;
      const summary = element("summary", "energy-library-node-heading");
      const label = element("span", "energy-library-parameter-label", parameter.label);
      const value = element("strong", "", graphValue(parameter.value, parameter.unit));
      summary.append(label, value);
      const details = element("div", "energy-library-node-content");
      if (parameter.via?.length) details.append(element("p", "energy-library-expression", `经由 ${parameter.via.join("、")}`));
      const sources = parameter.sources ?? [];
      if (sources.length) {
        const links = element("ul", "energy-library-graph-sources");
        for (const source of sources) {
          const sourceNode = element("li", "energy-library-node energy-library-source-node");
          const link = assetLink(options.sourceUrl, source.documentId, "original", source.name, source);
          sourceNode.append(link ?? element("strong", "", source.name), element("p", "energy-library-locator", source.locator));
          if (source.text) sourceNode.append(element("p", "energy-library-source-excerpt", source.text));
          links.append(sourceNode);
        }
        details.append(links);
      } else {
        details.append(element("p", "energy-library-file-meta", "暂无可定位的归档来源。"));
      }
      node.append(summary, details);
      branch.append(node);
      branches.append(branch);
    });
    graph.append(branches);
  }

  function update(nextOptions) {
    options = nextOptions;
    const { record } = options;
    const { items, results, reportedUtilityReferences, retrieval, searchRetrieval, catalogRetrieval, searchUnavailable, query = "", formulaId,
      graph: graphData, error, loading, pending, notice } = record.library ?? {};
    const busy = Boolean(loading || pending || record.pending);
    const updates = error || pending || (loading ? "正在加载数据检索…" : notice ?? "");
    if (status.textContent !== updates) status.textContent = updates;
    status.classList.toggle("energy-library-error", Boolean(error));
    upload.disabled = Boolean(busy || record.loading);
    close.hidden = !options.onClose;
    const queryChanged = query !== lastArchiveQuery;
    if (queryChanged) {
      lastArchiveQuery = query;
      search.value = query;
      sourceFilter.value = "";
    }
    submitSearch.disabled = busy;
    resetSearch.hidden = !query;
    resetSearch.disabled = busy;
    const archiveMethod = retrievalLabel(retrieval, results ? searchRetrieval : undefined);
    const catalogMethod = results && retrievalLabel(undefined, catalogRetrieval);
    const method = [archiveMethod && (catalogMethod ? `归档资料 ${archiveMethod}` : archiveMethod),
      catalogMethod && `数据目录 ${catalogMethod}`, results && searchUnavailable?.length && `${searchUnavailable.join("、")}暂不可检索`]
      .filter(Boolean).join(" · ");
    if (retrievalStatus.textContent !== method) retrievalStatus.textContent = method;
    retrievalStatus.hidden = !method;
    if (items !== lastItems || results !== lastResults || reportedUtilityReferences !== lastUtilityReferences || queryChanged) {
      lastItems = items;
      lastResults = results;
      lastUtilityReferences = reportedUtilityReferences;
      renderDocuments(items ?? [], results, reportedUtilityReferences ?? []);
    }
    for (const remove of rows.querySelectorAll(".energy-library-remove")) remove.disabled = busy;
    for (const toggle of rows.querySelectorAll(".energy-library-switch-control")) {
      toggle.disabled = busy;
      if (!busy) {
        toggle.checked = toggle.dataset.libraryEnabled === "true";
        toggle.parentElement.querySelector(".energy-library-switch-label").textContent = toggle.checked ? "已启用" : "已停用";
      }
    }
    deleteNow.disabled = busy;
    if (record.snapshot?.calculations !== lastCalculations || formulaId && !candidate) {
      lastCalculations = record.snapshot?.calculations;
      if (!candidate && formulaId) candidate = formulaId;
      refreshFormulas();
    }
    submitGraph.disabled = busy || !formulas.value;
    if (graphData !== lastGraph || !graph.hasChildNodes()) {
      lastGraph = graphData;
      renderGraph(graphData);
    }
  }

  return { panel, update };
}

export function renderEnergyLibrary(options) {
  let cached = panels.get(options.record);
  if (!cached) {
    cached = createPanel(options);
    panels.set(options.record, cached);
  }
  cached.update(options);
  return cached.panel;
}
