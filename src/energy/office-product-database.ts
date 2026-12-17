import { regionalPrices } from "./office-regional-prices.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { energyProducts, originalLightingProducts, retrofitReferenceProducts } from "./products.js";
import { energyProductCategories, type EnergyProduct, type EnergyProductCategory } from "./types.js";

const identifier = z.string().trim().regex(/^[a-z\d][a-z\d._-]{0,63}$/iu);
const seededImages = new Set(energyProducts.map(product => product.image));
const retrofitReferencesById = new Map(retrofitReferenceProducts.map(product => [product.id, product]));
const currentReferencesById = new Map(energyProducts.map(product => [product.id, product]));
const catalogLimit = 1000;
const parameterLimit = 40;
const currentSeedVersion = 4;
const priceReferenceFields = z.object({
  price: z.string().trim().min(1).max(45).regex(/^\d+(?:\.\d+)?(?:\s*(?:—|–|~|～|至|-)\s*\d+(?:\.\d+)?)?$/u),
  unit: z.string().trim().min(1).max(40),
  pricingBasis: z.string().trim().min(1).max(1200),
  quotes: z.array(z.object({
    label: z.string().trim().min(1).max(180),
    url: z.string().trim().max(1200).url().refine(value => /^https?:\/\//iu.test(value)),
  }).strict()).max(8).default([]),
}).strict();
const productFields = z.object({
  id: identifier.optional(),
  type: z.string().trim().min(1).max(140),
  category: z.enum(energyProductCategories).optional(),
  referenceOnly: z.boolean().optional(),
  image: z.string().default("").refine(image => !image || seededImages.has(image)),
  usage: z.string().trim().max(2000).default(""),
  source: z.string().trim().max(800).default(""),
  parameters: z.array(z.object({
    label: z.string().trim().min(1).max(120),
    value: z.string().trim().min(1).max(500),
  }).strict()).max(parameterLimit).default([]),
}).strict();
const editableProduct = productFields.extend({ marketReference: priceReferenceFields.nullish() });
const storage = z.object({
  revision: z.number().int().nonnegative(),
  seedVersion: z.number().int().positive().optional(),
  items: z.array(productFields.extend({ id: identifier,
    marketReference: priceReferenceFields.extend({ userAdjusted: z.boolean().optional() }).optional(),
  })).max(catalogLimit + retrofitReferenceProducts.length),
});
const request = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), revision: z.number().int().nonnegative(), product: editableProduct }).strict(),
  z.object({ operation: z.literal("update"), revision: z.number().int().nonnegative(), id: identifier, product: editableProduct }).strict(),
  z.object({ operation: z.literal("delete"), revision: z.number().int().nonnegative(), id: identifier }).strict(),
]);
type Catalog = { regionalPrices?:typeof regionalPrices; revision: number; items: EnergyProduct[] };
type StoredCatalog = Catalog & { seedVersion: number };
type WriteContext = { signal: AbortSignal; assertCurrent: () => Promise<void> };

export class OfficeProductDatabase {
  constructor(private readonly file: string) {}

  private async load(): Promise<StoredCatalog> {
    try {
      const data = storage.parse(JSON.parse(await readFile(this.file, "utf8")));
      const seedVersion = data.seedVersion ?? 1;
      if (seedVersion >= currentSeedVersion) {
        return { revision: data.revision, items: data.items, seedVersion };
      }
      let items = data.items;
      if (seedVersion < 2) {
        items = items.map(product => {
          const original = originalLightingProducts.find(seed =>
            seed.id.toLowerCase() === product.id.toLowerCase() && seed.type === product.type &&
            seed.source === product.source && seed.image === product.image && seed.usage === product.usage &&
            seed.parameters.length === product.parameters.length &&
            seed.parameters.every(({ label, value }, i) => label === product.parameters[i]?.label && value === product.parameters[i]?.value));
          return original ? { ...product, category: product.category ?? original.category,
            referenceOnly: product.referenceOnly ?? original.referenceOnly } : product;
        });
        const existingIds = new Set(items.map(product => product.id.toLowerCase()));
        // Only add entries introduced in version 2. Earlier deleted lighting entries stay deleted.
        items.push(...structuredClone(retrofitReferenceProducts.filter(product => !existingIds.has(product.id.toLowerCase()))));
      }
      if (seedVersion < 3) {
        // Backfill illustrations only for still-existing reference types.
        items = items.map(product => {
          const reference = retrofitReferencesById.get(product.id);
          return reference && !product.image && product.referenceOnly && product.type === reference.type && product.category === reference.category
            ? { ...product, image: reference.image } : product;
        });
      }
      items = items.map(product => {
        const reference = currentReferencesById.get(product.id);
        if (!reference?.marketReference || !product.referenceOnly || product.type !== reference.type || product.category !== reference.category) return product;
        const labels = new Set(product.parameters.map(({ label }) => label));
        return { ...product, marketReference: product.marketReference ?? reference.marketReference,
          parameters: [...product.parameters, ...reference.parameters.filter(({ label }) => !labels.has(label))].slice(0, parameterLimit) };
      });
      return { revision: data.revision, items, seedVersion: currentSeedVersion };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { revision: 0, items: structuredClone(energyProducts), seedVersion: currentSeedVersion };
      }
      throw new EnergyError("产品库无法读取。", 500, "ENERGY_PRODUCTS_STORAGE");
    }
  }

  async list(): Promise<Catalog> {
    const { revision, items } = await this.load();
    return { revision, items, regionalPrices };
  }

  async search(query: string, limit = 16, category?: EnergyProductCategory) {
    const terms = query.normalize("NFKC").toLowerCase().split(/[\s,，、]+/u).filter(Boolean);
    const { items } = await this.list();
    return items.filter(({ id, type, usage, source, parameters, marketReference, category: productCategory }) => {
      if (category && category !== productCategory) return false;
      const text = [id, type, usage, source, marketReference?.price, marketReference?.unit, marketReference?.pricingBasis,
        ...(marketReference?.quotes.map(({ label }) => label) ?? []), ...parameters.flatMap(({ label, value }) => [label, value])]
        .join("\n").normalize("NFKC").toLowerCase();
      return terms.every(term => text.includes(term));
    }).slice(0, limit);
  }

  async change(input: unknown, ctx: WriteContext): Promise<Catalog> {
    const parsed = request.safeParse(input);
    if (!parsed.success) throw new EnergyError("请核对产品编号、名称和参数。", 400, "ENERGY_PRODUCT_INPUT");
    const body = parsed.data;
    return withFileTransaction(this.file, async () => {
      await ctx.assertCurrent();
      ctx.signal.throwIfAborted();
      const data = await this.load();
      if (body.revision !== data.revision) throw new EnergyError("产品库已更新，请重新载入后重试。", 409, "ENERGY_PRODUCT_REVISION");
      if (body.operation === "create") {
        if (data.items.length >= catalogLimit) throw new EnergyError("产品库已达到容量上限。", 409);
        const id = body.product.id ?? randomUUID();
        if (data.items.some(product => product.id.toLowerCase() === id.toLowerCase())) {
          throw new EnergyError("该产品编号已存在。", 409, "ENERGY_PRODUCT_EXISTS");
        }
        const { marketReference, ...fields } = body.product;
        data.items.push({ ...fields, id, ...(marketReference && { marketReference: { ...marketReference, userAdjusted: true } }) });
      } else {
        const index = data.items.findIndex(product => product.id === body.id);
        if (index < 0) throw new EnergyError("未找到该产品。", 404, "ENERGY_PRODUCT_NOT_FOUND");
        if (body.operation === "delete") data.items.splice(index, 1);
        else {
          const { marketReference, ...fields } = body.product;
          const existing = data.items[index]!.marketReference;
          const selected = marketReference === undefined ? existing : marketReference;
          const adjusted = existing?.userAdjusted || (marketReference &&
            (marketReference.price !== existing?.price || marketReference.unit !== existing?.unit || marketReference.pricingBasis !== existing?.pricingBasis));
          data.items[index] = { ...fields, id: body.id, ...(selected &&
            { marketReference: { ...selected, ...(adjusted && { userAdjusted: true }) } }) };
        }
      }
      data.revision++;
      ctx.signal.throwIfAborted();
      await writeJsonAtomically(this.file, data);
      return { revision: data.revision, items: data.items, regionalPrices };
    });
  }
}
