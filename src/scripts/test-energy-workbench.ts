import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { strToU8, unzipSync, zipSync } from "fflate";
import type { EnergySnapshot } from "../energy/types.js";
import { accountHome } from "../platform/account.js";
import { startAccountFixture } from "./helpers/accountFixture.js";

const root = path.resolve(import.meta.dirname, "../..");
const temporaryParent = await realpath(os.tmpdir());
const directory = await mkdtemp(path.join(temporaryParent, "ccagent-energy-http-"));
const home = path.join(directory, "home"), workspace = path.join(directory, "办公楼 A"), other = path.join(directory, "办公楼 B");
const account = await startAccountFixture(home, { handleService: async (req, res) => {
  if (req.url !== "/v1/chat/completions" && req.url !== "/v1/audio/transcriptions") return false;
  const buffers: Buffer[] = [];
  for await (const chunk of req) buffers.push(Buffer.from(chunk));
  const payload = Buffer.concat(buffers).toString();
  if (req.url === "/v1/audio/transcriptions") {
    assert.match(payload, /name="model"[\s\S]+fixture-asr/);
    res.end(JSON.stringify({ text: "灯具总数量：7盏" }));
    return true;
  }
  const { messages } = JSON.parse(payload) as { messages: { role: string; content: string | { type: string }[] }[] };
  const system = messages.filter(message => message.role === "system").map(message => message.content).join("\n");
  const prompt = messages.filter(message => message.role === "user").at(-1)?.content;
  let text = JSON.stringify({ facts: [] });
  if (Array.isArray(prompt) && prompt.some(block => block.type === "image_url")) text = "变压器型号：S-FIX-1";
  else if (system.includes("方案助手")) {
    const { selected } = JSON.parse(String(prompt));
    text = JSON.stringify({ reply: "已按要求更新实施段落。", paragraphs: [{ id: selected, text: "先按楼层复核台账并完成样板照度测量。" }] });
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ id: "energy-test", model: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: "energy-test", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  return true;
} });

const reservation = createServer();
await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.listen(0, "127.0.0.1", resolve); });
const port = (reservation.address() as AddressInfo).port;
await new Promise<void>(resolve => reservation.close(() => resolve()));
const origin = `http://127.0.0.1:${port}`;
let app: ChildProcess | undefined;
let cookie = "", logs = "";

async function request(route: string, body?: unknown, session = cookie) {
  return fetch(origin + route, { redirect: "manual", method: body === undefined ? "GET" : "POST", headers: {
    ...(session && { cookie: session }), ...(body !== undefined && { origin, "content-type": "application/json", "x-ccagent-web": "1" }),
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(150_000) });
}

async function signIn(index: number) {
  const response = await request("/api/account/login", { email: account.users[index]!.email, password: account.password }, "");
  assert.equal(response.status, 200, await response.text());
  const session = response.headers.getSetCookie()[0]?.split(";", 1)[0];
  assert(session);
  return session;
}

async function snapshot(response: Response): Promise<EnergySnapshot> {
  const value = await response.text();
  assert.equal(response.status, 200, value.slice(0, 1000));
  return JSON.parse(value) as EnergySnapshot;
}

function attachment(name: string, bytes: Uint8Array) {
  return { name, data: Buffer.from(bytes).toString("base64"), mimeType: "" };
}

function surveyDoc() {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目名称</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>办公楼验证方案</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>总建筑面积</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1200 m²</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
  return zipSync({ "word/document.xml": strToU8(xml) });
}

try {
  await mkdir(workspace); await mkdir(other);
  const empty = path.join(directory, "empty.env"); await writeFile(empty, "");
  for (const user of account.users) {
    const folder = accountHome(home, user.id);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "settings.json"), JSON.stringify({ model: "fixture", modelRoles: { image: "fixture" }, models: { fixture: { protocol: "openai-chat", baseURL: account.origin + "/v1", apiKey: "fixture-key", model: "fixture" } } }));
  }
  const env: NodeJS.ProcessEnv = { ...process.env, CCAGENT_HOME: home, CCAGENT_PLATFORM_HOME: home, CCAGENT_ENV_FILE: empty,
    CCAGENT_ENERGY_ASR_URL: account.origin + "/v1/audio/transcriptions", CCAGENT_ENERGY_ASR_MODEL: "fixture-asr" };
  for (const key of ["CCAGENT_ACCOUNT_ID", "CCAGENT_AUTH_SESSION_FILE", "CCAGENT_DESKTOP_TOKEN", "CCAGENT_WEB_WORKER_TOKEN", "CCAGENT_DESKTOP_APP", "CCAGENT_MAIN_MODEL", "CCAGENT_ENERGY_ASR_KEY", "QWEN_MODEL"]) delete env[key];
  app = spawn(process.execPath, [path.join(root, "dist", "ccagent.js"), "web", "--port", String(port), "--workspace", workspace], { cwd: directory, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  for (const stream of [app.stdout, app.stderr]) stream?.on("data", chunk => { logs = (logs + chunk.toString()).slice(-5000); });
  let ready = false;
  for (let attempt = 0; attempt < 140; attempt++) {
    if (app.exitCode !== null) break;
    try { if ((await request("/api/health")).ok) { ready = true; break; } } catch { /* Wait for owned server. */ }
    await delay(100);
  }
  assert(ready, logs);
  assert.equal((await request("/api/energy")).status, 401);
  const entry = await request(`/?${new URLSearchParams({ view: "energy", workspace })}`);
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.get("location"), `/login?${new URLSearchParams({ view: "energy", workspace })}`);
  cookie = await signIn(0);
  assert.equal((await request("/energy.js")).status, 200);
  for (const asset of ["energy-finance.js", "energy-finance.css", "energy-outline.js", "split-pane.js"]) assert.equal((await request(`/${asset}`)).status, 200);
  assert.equal((await request("/energy/office-template.docx")).status, 404);
  let state = await snapshot(await request("/api/energy"));
  assert(state.template.blocks.length > 100 && state.template.fields.length > 50);
  assert.equal(state.products.length, 5);
  for (const product of state.products) assert.equal((await request(product.image)).headers.get("content-type"), "image/jpeg");
  const after = state.template.blocks.find(block => block.kind === "paragraph" && block.style === "p")!.id;
  const mutate = async (action: string, body: object) => { state = await snapshot(await request(`/api/energy/${action}`, { revision: state.state.revision, ...body })); };
  const jpg = await readFile(path.join(root, "web", "energy", "product-emc-l01.jpg"));
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(36)]);
  await mutate("import", { files: [attachment("空白调研表.txt", Buffer.from("合同能源管理项目调研模板\n项目名称\t项目的全称和简称\n数据类别\t数据项\t数值\t单位\t数据来源\n建筑信息\t总建筑面积\t17235\t㎡\t建筑图纸"))] });
  assert.deepEqual(state.state.values, {});
  assert.match(state.state.sources[0]!.detail ?? "", /填写/);
  await mutate("import", { files: [attachment("办公楼调研.docx", surveyDoc()), attachment("复核.txt", Buffer.from("总建筑面积：1300 m²\n基准年用电量：156000 kWh")), attachment("座谈.wav", wav), attachment("铭牌.jpg", jpg)] });
  assert.equal(state.state.values.projectName, "办公楼验证方案");
  assert.equal(state.state.values.buildingArea, "1200");
  assert.equal(state.state.values.lightingCount, "7");
  assert.equal(state.state.values.transformerModel, "S-FIX-1");
  const conflict = state.state.conflicts.find(row => row.field === "buildingArea");
  assert.deepEqual(conflict?.options.map(item => item.value), ["1200", "1300"]);
  await mutate("resolve", { conflictId: conflict!.id, value: "1300" });
  assert.equal(state.state.values.buildingArea, "1300");
  assert(Object.values(state.calculations).some(result => result.value === 120 && /面积/.test(result.label)));
  await mutate("media", { after, files: [attachment("现场图.jpg", jpg)] });
  await mutate("visualize", { after, selection: "改造前：1,200 kWh，改造后：600 kWh", kind: "chart" });
  const chart = state.state.exhibits.at(-1);
  assert(chart?.kind === "chart");
  assert.deepEqual(chart.rows, [["改造前", "1200"], ["改造后", "600"]]);
  await mutate("visualize", { after, selection: "| 项目 | 数量 |\n| --- | --- |\n| 平板灯 | 15 |", kind: "table" });
  await mutate("chat", { after, message: "把这段改成可执行的现场复核说明。" });
  assert.match(state.state.edits[after]!, /样板照度/);
  await mutate("product", { after, productId: "EMC-L01" });
  assert.equal(state.state.exhibits.length, 5);
  const image = state.state.exhibits.find(item => item.kind === "image")!;
  assert.equal((await request(`/api/energy/image?id=${image.assetId}`)).headers.get("content-type"), "image/jpeg");
  assert.equal((await request("/api/energy/export?format=docx")).status, 409);
  assert.equal((await request("/api/energy/finance/export?format=docx")).status, 409);
  const finance = {
    contractYears: "10", discountPct: "4.2", financeConstructionMonths: "3", financeEngineering: "36.36",
    financeOtherConstruction: "3.636", financeIncome: "21.4811333333333", financePayroll: "4.94",
    financePower: "3.78412582455926", financeUtilities: "1.3435875", financeMaintenance: "4",
  };
  const preview = await request("/api/energy/calculate", { values: { ...state.state.values, contractYears: "9" }, financeValues: finance });
  assert.equal(preview.status, 200);
  const result = await preview.json() as Pick<EnergySnapshot, "finance" | "linkedValues">;
  assert.deepEqual(result.finance.conflicts.find(item => item.id === "contractYears"), { id: "contractYears", label: "运营期", proposal: "9", finance: "10", proposalField: "contractYears" });
  assert(!Object.hasOwn(result.linkedValues, "contractYears"));
  const chapter = state.template.blocks.find(block => block.kind === "paragraph" && block.style === "h1")!.id;
  const outline = { added: [{ id: "heading-5ac6f28e-cee1-4182-865e-ccf58a9e96cb", after: chapter, level: 1, title: "测试新增章节" }], removed: [chapter] };
  await mutate("save", { confirm: true, financeValues: finance, outline, imageCaptions: { [image.id]: "已核验图片" } });
  const metric = (id: string) => state.finance.metrics.find(item => item.id === id)?.value;
  assert.equal(state.linkedValues.contractYears, "10");
  assert(Math.abs(metric("totalInvestment")! - 41.9958) < 1e-8);
  assert(Math.abs(state.calculations.totalInvestment!.value! - metric("totalInvestment")!) < 1e-8);
  assert(Number.isFinite(metric("projectNpv")));
  assert(Math.abs(state.calculations.netPresentValue!.value! - metric("projectNpv")!) < 1e-8);
  assert.deepEqual(state.state.outline, outline);
  const bytes = Buffer.from(await (await request("/api/energy/export?format=docx")).arrayBuffer());
  const files = unzipSync(bytes);
  assert.match(Buffer.from(files["word/document.xml"]!).toString(), /办公楼验证方案/);
  assert.match(Buffer.from(files["word/document.xml"]!).toString(), /样板照度/);
  assert.match(Buffer.from(files["word/document.xml"]!).toString(), /1 测试新增章节/);
  assert.match(Buffer.from(files["word/document.xml"]!).toString(), /图1-已核验图片/);
  assert(Object.keys(files).some(file => /^word\/charts\/energy-chart-\d+\.xml$/.test(file)));
  const financeWord = await request("/api/energy/finance/export?format=docx");
  assert.equal(financeWord.status, 200);
  assert.match(financeWord.headers.get("content-disposition") ?? "", /^attachment;/);
  const financeDoc = unzipSync(new Uint8Array(await financeWord.arrayBuffer()));
  assert.match(Buffer.from(financeDoc["word/document.xml"]!).toString(), /投资运营测算[\s\S]*41\.9958/);
  if (process.argv.includes("--office")) {
    const word = await request("/api/energy/export?format=doc");
    assert.equal(word.status, 200);
    assert.equal(Buffer.from(await word.arrayBuffer()).subarray(0, 8).toString("hex"), "d0cf11e0a1b11ae1");
    const pdf = await request("/api/energy/export?format=pdf");
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
    const financePdf = await request("/api/energy/finance/export?format=pdf");
    assert.equal(financePdf.status, 200);
    assert.equal(Buffer.from(await financePdf.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  }
  assert.equal((await request("/api/energy/save", { revision: state.state.revision - 1 })).status, 409);
  const persisted = await snapshot(await request("/api/energy"));
  assert.equal(persisted.state.savedAt, state.state.savedAt);
  assert.deepEqual(persisted.state.financeValues, finance);
  assert.deepEqual(persisted.state.outline, outline);
  const secondCookie = await signIn(1);
  assert.equal((await snapshot(await request("/api/energy", undefined, secondCookie))).state.revision, 0);
  assert.equal((await request(`/api/energy/image?id=${image.assetId}`, undefined, secondCookie)).status, 404);
  assert.equal((await request("/api/workspaces/select", { path: other })).status, 200);
  assert.equal((await snapshot(await request("/api/energy"))).state.revision, 0);
  console.log("PASS energy Web workbench: login/deep link, imports, finance and proposal linkage, conflicts, automatic calculations, outline and captions, Word/PDF exports, persistence, and account/workspace isolation.");
} finally {
  if (app && app.exitCode === null) {
    const owned = app;
    const closed = once(owned, "close");
    if (owned.connected) owned.send("ccagent:shutdown", () => {});
    const timer = setTimeout(() => {
      if (process.platform === "win32" && owned.pid) {
        try { execFileSync("taskkill.exe", ["/PID", String(owned.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch { owned.kill(); }
      } else owned.kill();
    }, 8000);
    try { await closed; } finally { clearTimeout(timer); }
  }
  await account.close();
  if (path.dirname(path.resolve(directory)) === temporaryParent && path.basename(directory).startsWith("ccagent-energy-http-")) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
