import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { WEB_ASSET_MIME } from "../entrypoint/webAssets.js";
import { OfficeProductDatabase } from "./office-product-database.js";
import { energyProducts, originalLightingProducts, retrofitReferenceProducts } from "./products.js";
import { energyProductCategories, type EnergyProduct } from "./types.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ccagent-office-products-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "products.json");
  return { file, database: new OfficeProductDatabase(file) };
}

const writable = { signal: new AbortController().signal, assertCurrent: async () => {} };

function customProduct(id: string): EnergyProduct {
  return { id, type: "现场核验产品", image: "", usage: "项目应急更换用",
    source: "项目供应商书面报价 Q1", parameters: [{ label: "供应商确认单价", value: "40 元/件" }] };
}

test("the catalog covers seven retrofit categories and sources project estimates as references", async t => {
  const { database } = await fixture(t);
  const catalog = await database.list();
  assert.equal(catalog.items.length, energyProducts.length);
  assert.equal(new Set(catalog.items.map(item => item.id)).size, catalog.items.length);
  assert.deepEqual(new Set(catalog.items.map(item => item.category)), new Set(energyProductCategories));
  assert.ok(catalog.items.every(item => item.referenceOnly === true && item.source && item.parameters.length > 0));
  assert.ok(catalog.items.every(item => item.marketReference?.price && item.marketReference.unit && item.marketReference.pricingBasis &&
    item.marketReference.quotes.length > 0 && item.marketReference.quotes.every(({ url }) => new URL(url).protocol === "https:")));
  for (const { id, image } of catalog.items) {
    assert.equal(image, `/energy/product-${id.toLowerCase()}.jpg`);
    assert.equal(WEB_ASSET_MIME[image], "image/jpeg");
  }

  assert.deepEqual((await database.search("屋顶", 16, "solar-pv")).map(item => item.id),
    ["EMC-P01", "EMC-P04"]);
  assert.deepEqual((await database.search("地面 综合单价", 16, "solar-pv")).map(item => item.id), ["EMC-P02"]);
  assert.deepEqual((await database.search("建筑墙面 立面", 16, "solar-pv")).map(item => item.id), ["EMC-P03"]);
  assert.deepEqual(await database.search("热量表", 16, "solar-pv"), []);
  assert((await database.search("热量表", 16, "heating")).some(item => item.id === "EMC-H03"));
  assert((await database.search("询价规格 130.02", 16, "lighting")).some(item => item.id === "EMC-L01"));
  const [valve] = await database.search("EMC-W01", 1, "water-saving");
  assert.match(valve!.source, /辉县示例/);
  assert.match(valve!.parameters.find(item => item.label === "辉县项目试算")!.value, /500 元\/件为概算参数/);
});

test("an older catalog adds the new references without restoring deleted products or replacing local quotes", async t => {
  const { file, database } = await fixture(t);
  const legacyLight = { ...originalLightingProducts[0], category: undefined, referenceOnly: undefined };
  const collision = { ...customProduct("emc-w01"), category: "water-saving" };
  const local = customProduct("LOCAL-001");
  await writeFile(file, JSON.stringify({ revision: 4, items: [legacyLight, collision, local] }));

  const current = await database.list();
  assert.equal(current.revision, 4);
  assert.ok(!current.items.some(item => item.id === "EMC-L02"));
  assert.deepEqual(current.items.find(item => item.id === "EMC-L01"), energyProducts[0]);
  assert.deepEqual(current.items.find(item => item.id === "LOCAL-001"), local);
  assert.deepEqual(await database.search("EMC-W01", 16, "water-saving"), [collision]);

  const deleted = await database.change({ operation: "delete", revision: 4, id: "EMC-R01" }, writable);
  assert.equal(deleted.revision, 5);
  const reloaded = new OfficeProductDatabase(file);
  assert.deepEqual(await reloaded.list(), deleted);
  assert.deepEqual(await reloaded.search("EMC-R01"), []);

  await reloaded.change({ operation: "update", revision: 5, id: "EMC-L01", product: legacyLight }, writable);
  const [edited] = await reloaded.search("EMC-L01");
  assert.equal(edited!.category, undefined);
  assert.equal(edited!.referenceOnly, undefined);
  assert.deepEqual(await reloaded.search("EMC-L01", 16, "lighting"), []);
});

test("a full legacy catalog remains readable and editable after adding the new references", async t => {
  const { file, database } = await fixture(t);
  const items = Array.from({ length: 1000 }, (_, i) => customProduct(`LOCAL-${i}`));
  await writeFile(file, JSON.stringify({ revision: 1, items }));

  const count = items.length + retrofitReferenceProducts.length;
  assert.equal((await database.list()).items.length, count);
  const custom = { ...items[0], type: "修订后的项目产品" };
  await database.change({ operation: "update", revision: 1, id: "LOCAL-0", product: custom }, writable);
  const saved = await new OfficeProductDatabase(file).list();
  assert.equal(saved.items.length, count);
  assert.deepEqual(saved.items[0], custom);
});

test("version two references gain illustrations and market data while deleted, substituted, and user-supplied entries stay intact", async t => {
  const { file, database } = await fixture(t);
  const reference = (id: string) => retrofitReferenceProducts.find(product => product.id === id)!;
  const edited = { ...reference("EMC-P03"), image: "", usage: "本项目待复核墙面荷载及接入点。" };
  const substituted = { ...reference("EMC-W01"), image: "", type: "现场台账的独立设备" };
  const unchanged = { ...reference("EMC-R01"), image: "" };
  const custom = { ...customProduct("LOCAL-001"), image: originalLightingProducts[0]!.image };
  await writeFile(file, JSON.stringify({ revision: 8, seedVersion: 2, items: [unchanged, edited, substituted, custom] }));

  const updated = await database.list();
  assert.equal(updated.revision, 8);
  const enriched = (id: string) => energyProducts.find(product => product.id === id)!;
  assert.deepEqual(updated.items, [enriched("EMC-R01"), { ...enriched("EMC-P03"), usage: edited.usage }, substituted, custom]);
  assert.deepEqual(await database.search("EMC-R02"), []);

  const saved = await database.change({ operation: "update", revision: 8, id: edited.id, product: edited }, writable);
  assert.equal(saved.items.find(product => product.id === edited.id)?.image, "");
  assert.deepEqual(await new OfficeProductDatabase(file).list(), saved);
});

test("an existing reference accepts a project price and parameter edit, preserving both across reloads", async t => {
  const { file, database } = await fixture(t);
  const prior = retrofitReferenceProducts.find(({ id }) => id === "EMC-H02")!;
  const edited = { ...prior, parameters: [...prior.parameters, { label: "参考阀型和口径", value: "现场 DN40" }] };
  await writeFile(file, JSON.stringify({ revision: 3, seedVersion: 3, items: [edited] }));
  const [before] = (await database.list()).items;
  assert.equal(before?.parameters.find(({ label }) => label === "参考阀型和口径")?.value, "现场 DN40");
  assert(before?.marketReference?.quotes.length);
  const quote = { ...before.marketReference, price: "1860", pricingBasis: "项目书面询价，含税设备价" };
  await database.change({ operation: "update", revision: 3, id: edited.id, product: { ...before, marketReference: quote } }, writable);
  const reopened = new OfficeProductDatabase(file);
  const [after] = await reopened.search("DN40 1860");
  assert.deepEqual(after?.marketReference, { ...quote, userAdjusted: true });
  const { marketReference, ...oldClientProduct } = after!;
  await reopened.change({ operation: "update", revision: 4, id: edited.id, product: { ...oldClientProduct, usage: "项目更新" } }, writable);
  assert.deepEqual((await reopened.list()).items[0]?.marketReference, marketReference);
  await reopened.change({ operation: "update", revision: 5, id: edited.id, product: { ...oldClientProduct, marketReference: null } }, writable);
  assert.equal((await reopened.list()).items[0]?.marketReference, undefined);
});
