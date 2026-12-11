import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { withFileTransaction, writeJsonAtomically } from "../utils/fileTransaction.js";
import { EnergyError } from "./energy-error.js";
import { energyProducts } from "./products.js";
import type { EnergyProduct } from "./types.js";

const identifier = z.string().trim().regex(/^[a-z\d][a-z\d._-]{0,63}$/iu);
const seededImages = new Set(energyProducts.map(product => product.image));
const productFields = z.object({
  id: identifier.optional(),
  type: z.string().trim().min(1).max(140),
  image: z.string().default("").refine(image => !image || seededImages.has(image)),
  usage: z.string().trim().max(2000).default(""),
  source: z.string().trim().max(800).default(""),
  parameters: z.array(z.object({
    label: z.string().trim().min(1).max(120),
    value: z.string().trim().min(1).max(500),
  }).strict()).max(40).default([]),
}).strict();
const storage = z.object({ revision: z.number().int().nonnegative(),
  items: z.array(productFields.extend({ id: identifier })).max(1000) });
const request = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), revision: z.number().int().nonnegative(), product: productFields }).strict(),
  z.object({ operation: z.literal("update"), revision: z.number().int().nonnegative(), id: identifier, product: productFields }).strict(),
  z.object({ operation: z.literal("delete"), revision: z.number().int().nonnegative(), id: identifier }).strict(),
]);
type Catalog = { revision: number; items: EnergyProduct[] };
type WriteContext = { signal: AbortSignal; assertCurrent: () => Promise<void> };

export class OfficeProductDatabase {
  constructor(private readonly file: string) {}

  async list(): Promise<Catalog> {
    try {
      return storage.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { revision: 0, items: structuredClone(energyProducts) };
      throw new EnergyError("产品库无法读取。", 500, "ENERGY_PRODUCTS_STORAGE");
    }
  }

  async search(query: string, limit = 16) {
    const terms = query.normalize("NFKC").toLowerCase().split(/[\s,，、]+/u).filter(Boolean);
    const { items } = await this.list();
    return items.filter(({ id, type, usage, source, parameters }) => {
      const text = [id, type, usage, source, ...parameters.flatMap(({ label, value }) => [label, value])]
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
      const data = await this.list();
      if (body.revision !== data.revision) throw new EnergyError("产品库已更新，请重新载入后重试。", 409, "ENERGY_PRODUCT_REVISION");
      if (body.operation === "create") {
        if (data.items.length >= 1000) throw new EnergyError("产品库已达到容量上限。", 409);
        const id = body.product.id ?? randomUUID();
        if (data.items.some(product => product.id.toLowerCase() === id.toLowerCase())) {
          throw new EnergyError("该产品编号已存在。", 409, "ENERGY_PRODUCT_EXISTS");
        }
        data.items.push({ ...body.product, id });
      } else {
        const index = data.items.findIndex(product => product.id === body.id);
        if (index < 0) throw new EnergyError("未找到该产品。", 404, "ENERGY_PRODUCT_NOT_FOUND");
        if (body.operation === "delete") data.items.splice(index, 1);
        else data.items[index] = { ...body.product, id: body.id };
      }
      data.revision++;
      ctx.signal.throwIfAborted();
      await writeJsonAtomically(this.file, data);
      return data;
    });
  }
}
