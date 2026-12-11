export const emptyEnergyOutline = () => ({ added: [], removed: [] });

export function isEnergyReportRequest(message) {
  const text = message.normalize("NFKC").replace(/\s+/gu, "");
  if (/\?|不要|不用|无需|先别|只读|(?:只|仅)(?:查询|修改|说明)|如何|为什么|是否|怎么/u.test(text)) return false;
  const clauses = text.replace(/[。.!]+$/u, "").split(/[,;。!]/u).filter(Boolean);
  const command = (clauses.at(-1) || "")
    .replace(/^(?:请|麻烦)?(?:让AI|用AI|AI|帮我|帮忙)?/iu, "")
    .replace(/^(?:根据|依据|按照?|结合|基于|使用)(?:我|本次|已|最新|补充|上传|现有|当前|确认|的)*(?:调研资料|调研数据|调查资料|资料|数据|模板)/u, "");
  return /^(?:重新|直接|自动|开始|确认)*(?:生成|编制|撰写|完成)(?:一份|完整的?|整份|全部|本项目的?|项目|办公楼合同能源管理|合同能源管理|前期)*(?:报告|方案|整稿|全文|正文)(?:全文|正文|初稿)?(?:吧)?$/u.test(command);
}

export function energyHeadingTitle(value) {
  return value.trim().replace(/^(?:\d+(?:[.．]\d+)*[.．、]?\s+|\d+(?:[.．]\d+)*[、．]\s*|[一二三四五六七八九十]+[、．]\s*)/u, "");
}

export function energyOutlineEntries(blocks, outline = emptyEnergyOutline(), edits = {}) {
  const additions = new Map();
  const known = new Set([...blocks.map(block => block.id), ...outline.added.map(item => item.id)]);
  for (const item of outline.added) {
    const after = known.has(item.after) ? item.after : null;
    if (!additions.has(after)) additions.set(after, []);
    additions.get(after).push(item);
  }
  const removed = new Set(outline.removed), ordered = [], seen = new Set();
  function append(block, custom = false) {
    if (seen.has(block.id)) return;
    seen.add(block.id);
    ordered.push({ block, custom, removed: removed.has(block.id) });
    appendChildren(block.id);
  }
  function appendChildren(after) {
    for (const item of additions.get(after) || []) append({ id: item.id, kind: "paragraph", style: `h${item.level}`, parts: [item.title] }, true);
  }
  appendChildren(null);
  for (const block of blocks) append(block);

  let roots = 0;
  const active = [];
  for (const entry of ordered) {
    const { block } = entry;
    if (entry.removed || block.kind !== "paragraph" || !/^h[1-3]$/.test(block.style)) continue;
    const sourceLevel = Number(block.style.slice(1));
    const baseTitle = block.parts.filter(part => typeof part === "string").join("");
    const edit = edits[block.id];
    const title = energyHeadingTitle(typeof edit === "string" ? edit : baseTitle);
    if (!title) continue;
    const appendix = !entry.custom && /^附录\s*([A-Z])(?:\s|$)/i.exec(baseTitle);
    while (active.length && active.at(-1).sourceLevel >= sourceLevel) active.pop();
    const parent = active.at(-1);
    const number = appendix ? "" : parent ? `${parent.prefix}.${++parent.children}` : String(++roots);
    const level = active.length + 1;
    active.push({ sourceLevel, prefix: appendix ? appendix[1] : number, children: 0 });
    entry.heading = { title, number, level };
  }
  return ordered;
}

export function energyHeadingText({ number, title }) {
  return number ? `${number} ${title}` : title;
}

// Order media by its location in the proposal. An attachment at a table-cell
// paragraph precedes one attached to the whole table.
export function energyExhibitOrder(entries, exhibits) {
  const anchors = new Map();
  for (const { block } of entries) {
    if (block.kind === "table") for (const row of block.rows) for (const cell of row) for (const paragraph of cell) anchors.set(paragraph.id, anchors.size);
    anchors.set(block.id, anchors.size);
  }
  for (const { after } of exhibits) if (!anchors.has(after)) anchors.set(after, anchors.size);
  return exhibits.slice().sort((left, right) => anchors.get(left.after) - anchors.get(right.after));
}

export function energyImageCaptions(entries, exhibits, titles = {}) {
  let number = 0;
  return new Map(energyExhibitOrder(entries, exhibits).flatMap(exhibit => exhibit.kind === "image"
    ? [[exhibit.id, `图${++number}-${(titles[exhibit.id] ?? exhibit.title ?? "").trim() || "图片说明"}`]] : []));
}
