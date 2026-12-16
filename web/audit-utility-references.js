const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 8 });

function quantity(value, unit) {
  return Number.isFinite(Number(value)) ? `${number.format(value)} ${unit}` : String(value);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const resourceLabels = { electricity: "电量", "natural-gas": "天然气", diesel: "柴油", solar: "光伏", water: "用水量",
  "composite-energy": "综合节能", "combined-thermal": "天然气与蒸汽合列", lpg: "液化石油气",
  "energy-equivalent": "等效电量", "electricity-cost": "费用分摊", "construction-duration": "建设期", "building-area": "建筑面积", "site-area": "占地面积", "energy-intensity": "单位面积能耗" };
const reviewLabels = { "competing-reported-values": "原件口径待核", "incomplete-records": "原件注明记录不全",
  "unresolved-carrier-boundary": "介质范围待核", "shared-account": "共用账户", "draft-source": "原件草案待确认",
  "estimated-value": "原图标为估算", "highlighted-value": "原图高亮待核", "meter-scope-review": "计量范围待确认",
  "reported-unit-review": "原印单位待核" };

function renderCitations(record, citations, originalPageLink) {
  for (const citation of citations) {
    const { page, startLine, endLine, quote } = citation;
    const lines = startLine === endLine ? startLine : `${startLine}–${endLine}`;
    const location = `第 ${page} 页 · 解析文本第 ${lines} 行`;
    const label = element("p");
    label.append(originalPageLink?.(location, citation) ?? location);
    record.append(label, element("blockquote", quote));
  }
}

export function renderAuditUtilityManagement({ site, value, citations }, evidenceClass = "") {
  const detail = element("details", undefined, evidenceClass);
  detail.append(element("summary", "原报告所列管理机构"), element("p", `${site} · ${value}`));
  renderCitations(detail, citations);
  return detail;
}

export function renderAuditUtilityReferences(items, evidenceClass = "", originalPageLink) {
  const group = element("details");
  group.append(element("summary", `原件用量参考（${items.length}）`));
  for (const { kind, site, resource, period, unit, claims, observations, reportedPeriods, reviewStatus, flowLabel, meteredBoundary, sharedAccount, visualEvidence, visualChart } of items) {
    const record = element("details", undefined, evidenceClass);
    const description = resource === "electricity" && (unit === "kW" || unit === "kVA") ? ""
      : resource === "electricity-cost" && claims.some(claim => claim.basis === "reported-savings") ? "节约电费"
        : resource === "electricity-cost" && /\/kWh$/u.test(unit) ? "历史账单电价"
        : resource === "electricity-cost" && (unit === "INR" || unit === "USD" || unit === "元") ? "账单电费" : resourceLabels[resource];
    const conflict = kind === "period-comparison" ? "报告账期不一致"
      : kind === "calendar-comparison" || kind === "fiscal-comparison" ? "原表数值冲突" : reviewLabels[reviewStatus];
    const boundary = meteredBoundary?.status === "documented-subset" ? "部分计量范围"
      : meteredBoundary?.status === "unresolved" ? "计量范围待核" : "";
    const measure = unit === "units" ? "units（原表单位待核）" : unit === "万kWh" ? "万千瓦时" : unit;
    const caption = [site, period.printed, description, boundary, boundary && reviewStatus === "meter-scope-review" ? "" : conflict]
      .filter(Boolean).join(" · ");
    const amounts = claims.map(claim => `${claim.approximate ? "约 " : ""}${quantity(claim.value, measure)}`).join(" / ");
    record.append(element("summary", `${caption} · ${amounts}`));
    if (flowLabel) record.append(element("p", flowLabel));
    if (meteredBoundary) {
      const scope = element("details");
      scope.append(element("summary", "计量范围与出处"), element("p", meteredBoundary.label));
      renderCitations(scope, meteredBoundary.citations, originalPageLink);
      record.append(scope);
    }
    if (sharedAccount) record.append(element("p", `供电单位 ${sharedAccount.supplier} · 账户户名 ${sharedAccount.accountHolder}`),
      element("p", `共用电表位置 ${sharedAccount.meterSite} · 共表单位 ${sharedAccount.participants.join("、")}`));
    if (period.kind === "annualized") {
      record.append(element("p", `基于 ${period.sourceDays} 天账单的原报告年化值`));
    } else if ("days" in period) record.append(element("p", `原账单覆盖 ${period.days} 天`));
    if (period.kind === "unresolved-measure-period") record.append(element("p", "原件未列该措施的计量期间"));
    if (period.kind === "undated-annual") record.append(element("p", "案例未列出原审计所用年份"));
    if (period.kind === "partial-billing-range") {
      record.append(element("p", `原表列有 ${period.observedMonths.length} 笔账单，表列月份 ${period.observedMonths.join("、")}`));
    }
    if (observations?.length) {
      const labelled = element("ul");
      for (const { printed, value, citation } of observations) {
        labelled.append(element("li", `${printed} · ${number.format(value)} ${unit} · 第 ${citation.page} 页第 ${citation.startLine} 行`));
      }
      record.append(labelled);
    }
    for (const { label, printed, citations } of reportedPeriods ?? []) {
      record.append(element("p", `${label} · ${printed}`));
      renderCitations(record, citations, originalPageLink);
    }
    if (visualEvidence) {
      record.append(element("p", "原图图例"));
      renderCitations(record, [visualEvidence.legend], originalPageLink);
    }
    if (visualChart) {
      record.append(element("p", "从原页图表标注核对的读数"));
      renderCitations(record, [visualChart.caption], originalPageLink);
      const labels = element("ul");
      for (const { printed, value } of visualChart.labels) labels.append(element("li", `${printed} · ${quantity(value, measure)}`));
      record.append(labels);
    }
    for (const { label, value, citations, approximate } of claims) {
      record.append(element("p", `${label} · ${approximate ? "约 " : ""}${quantity(value, measure)}`));
      renderCitations(record, citations, originalPageLink);
    }
    group.append(record);
  }
  return group;
}
