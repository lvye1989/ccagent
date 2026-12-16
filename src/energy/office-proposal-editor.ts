import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { OfficeProductDatabase } from "./office-product-database.js";
import { officeTemplate } from "./template.js";
import { officeChatScope } from "./office-chat-intent.js";
import { officeChatParagraphText, validateOfficeChatEdit } from "./office-chat-edits.js";
import { generateOfficeReport } from "./office-report.js";
import { effectiveOfficeReportBuilding, officeReportCalculationInputs } from "./office-report-variants.js";
import { buildOfficeReportAnchorPack, selectOfficeReportAnchors } from "./office-report-anchors.js";
import { EnergyError } from "./energy-error.js";
import { searchOfficeSurvey } from "./office-survey-search.js";
import { OfficeLibrary, type OfficeLibraryHit } from "./office-library.js";
import { type StagedOfficeSurvey } from "./office-survey-staging.js";
import { currentOfficeFieldId, officeEditHash, type StoredEnergy } from "./office-draft-migration.js";
import { energyNumbers, graphicExhibit, normalizeEnergyValue, proposalAgentResult, tableFromSelection, type EnergyAsk } from "./agent.js";
import type { EnergyImage, EnergyParagraph, EnergyState, OfficeChatMode } from "./types.js";
import { fieldById, type Body, type Context, anchor, checkedText, type ChatProgressUpdate, importFields, paragraphs } from "./office-workbench-input.js";
import { evaluateEnergy, financeReportNote } from "./office-proposal-evaluation.js";
import { OfficeSurveyImport } from "./office-survey-import.js";

function paragraphText(paragraph: EnergyParagraph, state: EnergyState): string {
  const edit = state.edits[paragraph.id];
  if (typeof edit === "string") return edit;
  return (edit ?? paragraph.parts).map(part => typeof part === "string" ? part
    : state.values[part.field] || `【${fieldById.get(part.field)?.label || part.field}】`).join("");
}

function proposalDocuments(state: EnergyState, survey: Readonly<Record<string, StagedOfficeSurvey>>) {
  return state.sources.filter(source => source.status === "processed").slice(-8).reverse()
    .flatMap(source => survey[source.id]?.notes.length ? [{ name: source.name, text: survey[source.id]!.notes.join("\n").slice(0, 4500) }] : []);
}

export function archiveCitation({ documentId, name, locator, page, text }: OfficeLibraryHit) {
  return { documentId, name, locator, page, quote: text.trim().slice(0, 1000) };
}

export function unavailableReportSources(sources: EnergyState["sources"], libraryItems: readonly { id: string; enabled: boolean }[]) {
  const disabled = new Set(libraryItems.filter(item => !item.enabled).map(item => item.id));
  const known = new Set(libraryItems.map(item => item.id));
  for (const source of sources) if (source.supersededBy || source.archivedToLibrary && !known.has(source.id)) disabled.add(source.id);
  return disabled;
}

export class OfficeProposalEditor {
  constructor(private readonly webRoot: string, private readonly library: OfficeLibrary,
    private readonly products: OfficeProductDatabase, private readonly survey: OfficeSurveyImport, private readonly declaredBuildingType?: string) {}

  image(after: string, title: string, mimeType: EnergyImage["mimeType"], bytes: Buffer, staged: Map<string, Buffer>): EnergyImage {
    const assetId = createHash("sha256").update(bytes).digest("hex");
    staged.set(assetId, bytes);
    return { id: randomUUID(), after, title, kind: "image", mimeType, assetId };
  }

  async addProduct(state: EnergyState, after: string, productId: unknown, staged: Map<string, Buffer>): Promise<void> {
    const product = (await this.products.list()).items.find(item => item.id === productId);
    if (!product) throw new EnergyError("请从产品库选择产品。");
    if (product.image) {
      const bytes = await readFile(path.join(this.webRoot, product.image.slice(1)));
      state.exhibits.push(this.image(after, `${product.id} ${product.type}（类型示意）`, "image/jpeg", bytes, staged));
    }
    const market = product.marketReference;
    const marketRows = market ? [[market.userAdjusted ? "用户调整单价" : "推荐参考单价", `${market.price} ${market.unit}`],
      ["报价口径", market.pricingBasis], ...market.quotes.map(({ label, url }) => ["报价依据", `${label} ${url}`])] : [];
    state.exhibits.push({
      id: randomUUID(), after, kind: "table", title: `${product.id} ${product.type}`,
      columns: ["参数", "规格"], rows: [...product.parameters.map(item => [item.label, item.value]), ["适用范围", product.usage],
        ...(product.referenceOnly ? [["采用口径", "选型或估价参考，须按项目确认"]] : []), ...marketRows, ["来源", product.source]],
    });
    state.savedAt = null;
  }

  async visualize(state: EnergyState, body: Body, ctx: Context): Promise<void> {
    const kind = body.kind;
    if (kind !== "table" && kind !== "chart") throw new EnergyError("请选择表格或图表。");
    const after = anchor(state, body.after);
    const selection = checkedText(body.selection, "选区文字", 12_000);
    const instruction = typeof body.instruction === "string" ? body.instruction.trim().slice(0, 1000) : "";
    const direct = !instruction ? tableFromSelection(selection) : undefined;
    const result = direct ?? await this.askRequired(ctx)(
      "把选区整理为图表数据，输出 {title,columns,rows}。行列值用字符串，第一列是项目名称。绘图时其他列是纯数字，单位放在列标题。保留原数字，空缺或矛盾不要补造，不足时返回空行。",
      { kind, selection, instruction },
    );
    state.exhibits.push(graphicExhibit(kind, after, result, selection));
    state.savedAt = null;
  }

  private askRequired(ctx: Context): EnergyAsk {
    if (!ctx.ask) throw new EnergyError("请先在 CCAGENT 设置中配置可用的主模型。", 400, "ENERGY_MODEL_REQUIRED");
    return ctx.ask;
  }

  async lookupSurvey(stored: StoredEnergy, question: string, ctx: Context, progress: ChatProgressUpdate | undefined, apply: boolean) {
    const ask = this.askRequired(ctx);
    progress?.({ phase: "searching" });
    try {
      const lookup = await (ctx.surveySearch ?? searchOfficeSurvey)({ values: stored.state.values, question, ask, model: ctx.model, signal: ctx.signal });
      const links = [...new Map(lookup.sources.map(source => [source.url, { url: source.url, title: source.title }])).values()];
      if (!apply) {
        const results = lookup.sources.map(source => `${source.label}：${source.value}`).join("\n");
        return { reply: results ? `找到以下公开资料供核对：\n${results}` : lookup.reply, links };
      }
      for (const source of lookup.sources) {
        if (!Object.hasOwn(lookup.values, source.field) || stored.state.values[source.field]?.trim()) continue;
        const field = fieldById.get(source.field);
        if (field?.classification !== "input") continue;
        const value = normalizeEnergyValue(lookup.values[source.field]!, field);
        if (value === undefined) continue;
        stored.state.values[source.field] = value;
        stored.provenance[source.field] = `联网核对 · ${source.title} · ${source.url}`;
        stored.state.savedAt = null;
      }
      return { reply: lookup.reply, links };
    } catch (error) {
      ctx.signal.throwIfAborted();
      return { reply: "联网核对暂未完成，相关字段保留待核。可稍后重试或填写原始资料。", links: [] };
    }
  }

  async chat(stored: StoredEnergy, message: string, mode: OfficeChatMode, selected: string | undefined, ctx: Context, staged: Map<string, Buffer>, progress?: ChatProgressUpdate): Promise<string> {
    const { state, provenance } = stored;
    const ask = this.askRequired(ctx);
    const dependencies = new Map<string, Set<string>>();
    const building = mode === "report" ? effectiveOfficeReportBuilding(undefined, this.declaredBuildingType, state.values.facilityUse) : undefined;
    const { calculations, finance, linkedValues, projectDefaults } = evaluateEnergy(officeReportCalculationInputs(state.values, building), state.financeValues, dependencies);
    const defaultedFields = new Set(Object.keys(projectDefaults).filter(id => !state.values[id]?.trim()));
    const metrics = finance.metrics.map(metric => ({ ...metric, id: `finance.${metric.id}`, source: "投资运营测算" }));
    const libraryItems = await this.library.list();
    const disabled = unavailableReportSources(state.sources, libraryItems);
    if (mode === "report") {
      const searchable = libraryItems.some(item => item.enabled && item.sectionCount > 0);
      if (!searchable && !state.sources.some(source => source.status === "processed") && !importFields.some(field => state.values[field.id]?.trim())) {
        throw new EnergyError("请先填写调研报告或上传本项目的调研资料，再生成报告。", 400, "ENERGY_REPORT_SOURCES");
      }
      const hashes = Object.fromEntries(Object.entries(stored.reportParagraphHashes ?? {}).filter(([id, hash]) =>
        state.edits[id] !== undefined && officeEditHash(state.edits[id]) === hash));
      const regenerate = new Set(Object.keys(hashes));
      const previousSignatures = Object.fromEntries(Object.entries(stored.reportNarrativeSignatures ?? {}).filter(([id]) =>
        !stored.reportParagraphHashes?.[id] || regenerate.has(id)));
      const survey = await this.survey.loadSurvey(stored, disabled);
      const result = await generateOfficeReport({ request: message, state, survey, calculations, linkedValues, defaultedFields, provenance, building,
        selections: stored.surveyFieldSelections, dependencies, metrics, regenerate, previousSignatures, ask, signal: ctx.signal,
        searchLibrary: searchable ? async terms => (await this.library.search(terms, { limit: 6, enabledOnly: true }))
          .filter(hit => !disabled.has(hit.documentId)).map(archiveCitation) : undefined,
        onProgress: details => progress?.({ phase: "model", ...details }) })
        .catch((error: unknown) => {
          ctx.signal.throwIfAborted();
          throw new EnergyError(error instanceof Error ? error.message : "整稿生成失败，请重试。", 400, "ENERGY_REPORT_GENERATION");
        });
      if (Object.keys(result.edits).length || result.reset.length) {
        for (const id of result.reset) { delete state.edits[id]; delete hashes[id]; }
        Object.assign(state.edits, result.edits);
        state.savedAt = null;
      }
      if (JSON.stringify(result.evidence) !== JSON.stringify(state.reportEvidence ?? [])) {
        state.reportEvidence = result.evidence;
        state.savedAt = null;
      }
      stored.reportParagraphHashes = { ...hashes, ...Object.fromEntries(Object.entries(result.edits).map(([id, edit]) => [id, officeEditHash(edit)])) };
      stored.reportNarrativeSignatures = result.signatures;
      if (result.checks.length) {
        stored.reportNarrativeChecks = [...(stored.reportNarrativeChecks ?? []).slice(-29), { generatedAt: new Date().toISOString(), checks: result.checks }];
      }
      for (const id of new Set([...Object.keys(survey), ...disabled])) {
        if (survey[id]) (stored.surveyDocuments ??= {})[id] = survey[id]!;
        if (stored.surveyBatches) delete stored.surveyBatches[id];
        delete stored.evidence[id];
      }
      return `${result.reply}\n\n${financeReportNote(finance)}`;
    }
    const survey = await this.survey.loadSurvey(stored, disabled);
    const values = { ...state.values, ...linkedValues };
    for (const [id, result] of Object.entries(calculations)) {
      delete values[id];
      const shown = result.displayValue ?? (result.value !== null ? String(result.value) : undefined);
      if (shown !== undefined) values[id] = shown;
    }
    const scope = officeChatScope(officeTemplate, state, message, selected);
    const calcEntries = Object.entries(calculations);
    const context = { request: message, selected, recent: state.messages.slice(-8) };
    if (mode === "query") {
      progress?.({ phase: "model" });
      const pack = buildOfficeReportAnchorPack({ values: state.values, calculations, linkedValues, defaultedFields, provenance,
        conflicts: state.conflicts, sources: state.sources, selections: stored.surveyFieldSelections, survey, dependencies, metrics });
      const anchors = selectOfficeReportAnchors(pack, { fields: [...importFields.map(({ id }) => id), ...metrics.map(({ id }) => id)], evidenceLimit: 12 });
      const anchoredValues = Object.fromEntries(Object.values(pack.facts).flatMap(({ id, value }) => value == null ? [] : [[id, String(value)]]));
      const answer = await ask(
        "你是办公楼合同能源管理只读查询助手。以 anchors 中的项目事实、计算依据和调研摘录回答问题，输出 {reply}。说明核算依据、公式、当前结果与缺少的输入；冲突或缺少依据的结论列为待核。仅回答问题。",
        { ...context, anchors,
          paragraphs: (scope?.title ? scope.paragraphs : []).map(paragraph => ({ id: paragraph.id,
            text: paragraphText(paragraph, { ...state, values: anchoredValues }) })),
          calculations: calcEntries.map(([id, calculation]) => [id, pack.facts[id]?.status === "conflict" ? { ...calculation, value: null, displayValue: undefined } : calculation]) },
      );
      return proposalAgentResult.pick({ reply: true }).parse(answer).reply;
    }
    if (!scope) throw new EnergyError("未定位到要修改的内容，请指定章节、表格，或先在侧栏选中段落。", 400, "ENERGY_CHAT_SCOPE");
    const documents = proposalDocuments(state, survey);
    const allowedFields = scope.title ? new Set(scope.paragraphs.flatMap(paragraph => paragraph.parts.flatMap(part => typeof part === "string" ? []
      : [part.field, ...(calculations[part.field]?.missing ?? [])]))) : undefined;
    const writableFields = importFields.filter(field => !allowedFields || allowedFields.has(field.id));
    const paragraphTargets = new Map(scope.paragraphs.map(paragraph => [paragraph.id, paragraph]));
    const draft = scope.paragraphs.map(paragraph => ({ id: paragraph.id, text: officeChatParagraphText(paragraph, state.edits[paragraph.id]) }));
    const catalog = (await this.products.list()).items.map(({ id, type, parameters, usage, category, source, referenceOnly, marketReference }) =>
      ({ id, type, parameters, usage, category, source, referenceOnly, marketReference }));
    progress?.({ phase: "model" });
    const response = proposalAgentResult.parse(await ask(
      "你是办公楼合同能源管理方案助手。仅修改本次请求明确指定的内容。输出 {reply,fields:[{id,value}],paragraphs:[{id,text}],products:[{after,productId}],graphics:[{after,kind,title,columns,rows}]}。资料须可核验，缺项列为待核。优先填现有输入字段，自动计算通过输入值联动。修改段落时原样保留每个 {{field:字段ID}} 及其原有顺序，相关结果由模块显示，避免写死数字。只返回实际有修改的段落、字段和插图。产品仅用库 ID，按报告的现场条件筛选并保留来源。参考条目只用于选型或估价，投资须有项目确认报价。图表使用已有数字。",
      { ...context, documents, scope: { title: scope.title, selected }, fields: writableFields.map(field => [field.id, field.label, field.unit, values[field.id]]), paragraphs: draft,
        calculations: calcEntries.filter(([, value]) => value.value !== null), products: catalog }, 6500,
    ));
    const calculatedValues = Object.values(calculations).flatMap(result => result.value === null ? [] : [result.value]);
    const graphicEvidence = [message, ...Object.values(values), ...documents.map(document => document.text), ...calculatedValues, ...draft.map(item => item.text)].join("\n");
    const numericEvidence = energyNumbers(graphicEvidence);
    const outOfScope = () => new EnergyError("模型返回的修改超出了指定范围，请明确要修改的章节或字段后重试。", 400, "ENERGY_CHAT_SCOPE");
    const fields = response.fields.map(field => {
      const definition = fieldById.get(currentOfficeFieldId(field.id));
      if (!definition) throw new EnergyError("模型返回了无法定位的方案字段，请重试。");
      if (definition.classification === "calculated") throw new EnergyError(`「${definition.label}」是自动计算项，请提供其输入数据。`, 400, "ENERGY_CALCULATED_FIELD");
      if (allowedFields && !allowedFields.has(definition.id)) throw outOfScope();
      const value = field.value ? normalizeEnergyValue(field.value, definition) : "";
      if (value === undefined || (definition.unit && value && [...energyNumbers(value)].some(number => !numericEvidence.has(number)))) throw new EnergyError(`「${definition.label}」缺少可核验数值，请在对话或资料中提供。`);
      return { id: definition.id, value };
    });
    const edits = response.paragraphs.map(({ id, text }) => {
      const paragraph = paragraphTargets.get(id);
      if (!paragraph) throw outOfScope();
      try { return [id, validateOfficeChatEdit(paragraph, state.edits[id], text)] as const; }
      catch (error) { throw new EnergyError((error as Error).message, 400, "ENERGY_EDIT"); }
    });
    if ([...response.graphics, ...response.products].some(item => !scope.anchors.has(item.after))) throw outOfScope();
    const graphics = response.graphics.map(graphic => graphicExhibit(graphic.kind, graphic.after, graphic, graphicEvidence));
    for (const product of response.products) await this.addProduct(state, product.after, product.productId, staged);
    if (response.fields.length || response.paragraphs.length || graphics.length) state.savedAt = null;
    for (const field of fields) {
      state.values[field.id] = field.value;
      provenance[field.id] = "对话修改";
    }
    for (const [id, edit] of edits) state.edits[id] = edit;
    state.exhibits.push(...graphics);
    return response.reply;
  }
}
