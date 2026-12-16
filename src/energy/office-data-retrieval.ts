import path from "node:path";
import type { AuditReportProcessing } from "../services/data/audit-report-processing.js";
import { withFileTransaction } from "../utils/fileTransaction.js";
import { OfficeLibrary, officeLibraryId } from "./office-library.js";
import type { OfficeEmbedding } from "./office-library-embedding.js";
import { checkedText } from "./office-workbench-input.js";
import type { EnergyWorkbench } from "./workbench.js";

type ProcessingCatalog = Awaited<ReturnType<AuditReportProcessing["retrievalCatalog"]>>;
type CatalogHit = {
  collection: "processing" | "coefficients" | "products" | "weather" | "rainfall";
  sourceId: string;
  name: string;
  locator: string;
  text: string;
  date?: string;
};

const processingDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short" });

/** A rebuildable search index for the summaries of records held in their original stores. */
export class OfficeRetrievalCatalog {
  private readonly index: OfficeLibrary;

  constructor(private readonly folder: string, embedding?: OfficeEmbedding | null) {
    this.index = new OfficeLibrary(folder, embedding);
  }

  async search(query: string, entries: CatalogHit[], signal: AbortSignal) {
    const current = new Map(entries.map(entry => {
      const bytes = Buffer.from(JSON.stringify(entry));
      return [officeLibraryId(bytes), { entry, bytes }];
    }));
    if (!current.size) return { results: [], retrieval: await this.index.retrievalStatus() };
    await withFileTransaction(path.join(this.folder, "catalog"), async () => {
      const indexed = await this.index.list();
      const existing = new Set(indexed.map(item => item.id));
      for (const [id, { entry, bytes }] of current) {
        signal.throwIfAborted();
        if (!existing.has(id)) await this.index.add({ name: entry.collection, mimeType: "application/json", bytes,
          sections: [{ locator: entry.locator, text: `${entry.name}\n${entry.sourceId}\n${entry.text}` }] }, signal);
      }
      for (const { id } of indexed) {
        signal.throwIfAborted();
        if (!current.has(id)) await this.index.delete(id);
      }
    });
    const { results, retrieval } = await this.index.retrieve(query, { limit: 30, signal });
    const located = new Map<string, CatalogHit>();
    for (const result of results) {
      const match = current.get(result.documentId);
      if (match) located.set(result.documentId, match.entry);
    }
    return { results: [...located.values()].slice(0, 14), retrieval };
  }
}

type RetrievalWorkbench = Pick<EnergyWorkbench, "librarySearch" | "coefficients" | "products" | "rainfall" | "projectWeather" | "retrievalCatalog">;

async function catalogEntries(workbench: RetrievalWorkbench, processing: () => Promise<ProcessingCatalog>, signal: AbortSignal) {
  const sources = await Promise.allSettled([
    processing().then(items => items.map(({ id, name, date, fields }): CatalogHit => ({
      collection: "processing", sourceId: id, name, locator: `数据处理 · ${processingDate.format(new Date(date))}`,
      text: ["已完成的资料抽取记录", fields.join("、")].join("。 ").slice(0, 1000),
    }))),
    workbench.projectWeather.list(signal).then(items => items.map((item): CatalogHit => ({
      collection: "weather", sourceId: item.id, name: `${item.locality}气象数据`, date: item.startDate,
      locator: `气象数据 · ${item.startDate} 至 ${item.endDate}`, text: `${item.label}。日平均气温、逐小时室外温度、采暖气象历史记录。`,
    }))),
    workbench.rainfall.query({}, signal).then(({ items }) => (items ?? []).map((item): CatalogHit => ({
      collection: "rainfall", sourceId: item.id, name: `${item.city}降水数据`,
      locator: `降水数据 · ${item.startDate} 至 ${item.endDate}`,
      text: [item.label, item.location, ...item.aliases, "逐日降雨量、年度降水统计、雨水回用", item.years.join(" ")].join("。 ").slice(0, 1000),
    }))),
    workbench.products.list().then(({ items }) => items.map((item): CatalogHit => ({
      collection: "products", sourceId: item.id, name: item.type,
      locator: ["产品库", item.category, item.id].filter(Boolean).join(" · "),
      text: [item.usage, ...item.parameters.map(({ label, value }) => `${label} ${value}`),
        item.marketReference && `参考单价 ${item.marketReference.price} ${item.marketReference.unit}`].filter(Boolean).join("。 ").slice(0, 1000),
    }))),
    workbench.coefficients.list().then(({ items }) => items.map((item): CatalogHit => ({
      collection: "coefficients", sourceId: item.id, name: item.label,
      locator: ["通用系数参数库", item.group, item.field || "仅供参考"].join(" · "),
      text: [item.label, item.value, item.unit, item.scope, item.source, item.uploaded ? "用户上传" : "内置"].join(" "),
    }))),
  ]);
  signal.throwIfAborted();
  const names = ["数据处理", "气象数据", "降水数据", "产品库", "通用系数参数库"];
  return {
    entries: sources.flatMap(source => source.status === "fulfilled" ? source.value : []),
    unavailable: sources.flatMap((source, index) => source.status === "rejected" ? [names[index]!] : []),
  };
}

export async function searchOfficeRetrieval(workbench: RetrievalWorkbench, input: unknown, options: {
  administrator?: boolean; enabledOnly?: boolean; processing: () => Promise<ProcessingCatalog>; signal: AbortSignal;
}) {
  const query = checkedText(input, "检索词", 300);
  const { signal } = options;
  const [archive, catalog] = await Promise.all([
    workbench.librarySearch(query, options.administrator, options.enabledOnly, signal),
    catalogEntries(workbench, options.processing, signal).then(async ({ entries, unavailable }) => {
      try { return { ...await workbench.retrievalCatalog.search(query, entries, signal), unavailable }; }
      catch { signal.throwIfAborted(); return { results: [], retrieval: undefined, unavailable: [...unavailable, "资料目录索引"] }; }
    }),
  ]);
  const results = Array.from({ length: Math.max(archive.results.length, catalog.results.length) }, (_, index) =>
    [archive.results[index], catalog.results[index]]).flat().filter(hit => hit !== undefined);
  return { results, retrieval: archive.retrieval,
    catalogRetrieval: catalog.retrieval, unavailable: catalog.unavailable };
}
