import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { strToU8, unzipSync, zipSync } from "fflate";
import { parseEnergyXml, WORD_NS } from "../energy/sourceDocuments.js";
import type { StoredEnergy } from "../energy/office-draft-migration.js";
import { EnergyWorkbench } from "../energy/workbench.js";
import type { EnergyChatProgress, EnergyImportProgress, EnergySnapshot } from "../energy/types.js";
import { accountHome } from "../platform/account.js";
import { startAccountFixture } from "./helpers/accountFixture.js";

const root = path.resolve(import.meta.dirname, "../..");
const temporaryParent = await realpath(os.tmpdir());
const directory = await mkdtemp(path.join(temporaryParent, "ccagent-energy-http-"));
const home = path.join(directory, "home"), workspace = path.join(directory, "办公楼 A"), other = path.join(directory, "办公楼 B");
const reportWorkspace = path.join(directory, "一键整稿验证");
const importWorkspace = path.join(directory, "调研提取进度验证");
const reportCommand = "请根据调研资料生成报告";
const readOnlyQuestion = "为什么表 3-4 的年节水量显示待核？";
const scopedRequest = "只修改第 3.3 节的技术说明";
const chapters = new Map([["p92", "p117"], ["p166", "p170"], ["p182", "p262"], ["p272", "p275"]]);
const generatedChapters: string[] = [];
const reportRawMarker = "RAW_SURVEY_NOT_FOR_REPORT";
const reportEvidenceNote = "现场复核记录表明，办公楼照明按楼层分回路计量。";
type DraftParagraph = { id: string; text: string };
function modelGate() {
  let open!: () => void;
  const pending = new Promise<void>(resolve => { open = resolve; });
  return { pending, open };
}

const firstModel = modelGate();
const secondModel = modelGate();
const firstReportBatch = modelGate();
const reportRetry = modelGate();
const lastReportBatch = modelGate();
const importCalls: string[] = [];
const firstImportEvidence = "PROGRESS_IMPORT_FIRST\n现场评估记载工程称谓为星河办公楼。";
const secondImportEvidence = "PROGRESS_IMPORT_SECOND\n总建筑面积：1200 m²";
const unsupportedReportAmount = "987654.32";
const approvedContractAmounts = "按表２－１，运维人员暂按１１人，人均年度工资及福利８４，５２０．２５元，人员费用合计９２９，７２２．７５元。表２－１合计占比为１００．００％，供热核定口径见表１－７。";
let useInvalidReportEdit = false;
let trackReportProgress = false;
let retriedContractChapter = false;
let invalidScopedEdit: "outside-section" | "removed-formula" | undefined;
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
  else if (system.includes("提取政府办公楼能源调研资料")) {
    const { evidence } = JSON.parse(String(prompt)) as { evidence: string };
    if (evidence === firstImportEvidence) {
      importCalls.push("first");
      await firstModel.pending;
      text = JSON.stringify({ facts: [{ field: "projectName", value: "星河办公楼", quote: "工程称谓为星河办公楼" }] });
    } else if (evidence === secondImportEvidence) {
      importCalls.push("second");
      await secondModel.pending;
      text = "模型返回了无效结果。";
    } else if (evidence.includes("调研回传样例")) {
      importCalls.push("structured");
    }
  } else if (system.includes("办公楼合同能源管理整稿")) {
    const { chapter, paragraphs, documents, fields } = JSON.parse(String(prompt)) as {
      chapter: { id: string }; paragraphs: DraftParagraph[]; documents: { name: string; text: string }[];
      fields: { id: string; value: string | number }[];
    };
    const paragraph = paragraphs.find(({ id }) => id === chapters.get(chapter.id));
    assert(paragraph, `Expected a writable paragraph in chapter ${chapter.id}`);
    assert(!JSON.stringify(documents).includes(reportRawMarker));
    if (chapter.id === "p92") {
      assert.match(paragraph.text, /\{\{field:baselineElectricity\}\}/u);
      assert(documents.some(document => document.name === "基准年账单.txt" && document.text.includes(reportEvidenceNote)));
    }
    generatedChapters.push(chapter.id);
    const id = useInvalidReportEdit && chapter.id === "p166" ? "p262" : paragraph.id;
    const edits = [{ id, text: `根据已上传资料复核。${paragraph.text}` }];
    if (trackReportProgress && chapter.id === "p166") {
      assert.equal(String(fields.find(field => field.id === "serviceStaff")?.value), "11");
      assert.equal(String(fields.find(field => field.id === "serviceStaffCost")?.value), "84520.25");
      assert.equal(String(fields.find(field => field.id === "serviceAnnualStaffCost")?.value), "929722.75");
      const fee = paragraphs.find(({ id }) => id === "p175");
      assert(fee);
      assert.match(fee.text, /\{\{field:serviceFee\}\}/u);
      edits[0]!.text += approvedContractAmounts;
      edits.push({ id: fee.id, text: `托管费按双方确认的数据核算。${fee.text}` });
      const review = paragraphs.find(({ id }) => id === "p173");
      assert(review);
      assert.match(review.text, /\{\{field:serviceBoundary\}\}/u);
      edits.push({ id: review.id, text: `${review.text}另收未经确认的费用${unsupportedReportAmount}元。` });
      if (system.normalize("NFKC").replaceAll(",", "").includes(unsupportedReportAmount)) {
        retriedContractChapter = true;
        await reportRetry.pending;
      } else await firstReportBatch.pending;
    }
    if (trackReportProgress && chapter.id === "p182") await lastReportBatch.pending;
    text = JSON.stringify({ paragraphs: edits, missing: [] });
  } else if (system.includes("办公楼合同能源管理只读查询")) {
    const { calculations } = JSON.parse(String(prompt)) as { calculations: [string, { value: number | null }][] };
    assert.equal(calculations.find(([id]) => id === "baselineElectricity")?.[1].value, 158000);
    text = JSON.stringify({ reply: "缺少实测雨水回用量和可替代自来水需求。",
      fields: [{ id: "projectName", value: "试图改名" }], paragraphs: [{ id: "p262", text: "试图修改正文" }] });
  } else if (system.includes("方案助手")) {
    const { selected, request, scope, paragraphs } = JSON.parse(String(prompt)) as {
      selected?: string; request: string; scope?: { title?: string; selected?: string }; paragraphs: DraftParagraph[];
    };
    if (request === scopedRequest) {
      assert.match(scope?.title ?? "", /3\.3|雨水/u);
      assert(!paragraphs.some(({ id }) => id === "p262"), "Out-of-scope paragraph was sent to the model");
      const paragraph = paragraphs.find(({ id }) => id === "p217");
      assert(paragraph);
      assert.match(paragraph.text, /\{\{field:rainSavedWater\}\}/u);
      const narrative = invalidScopedEdit === "removed-formula" ? paragraph.text.replace("{{field:rainSavedWater}}", "待核") : paragraph.text;
      const requestedEdits = [{ id: paragraph.id, text: `先复核集水条件。${narrative}` }];
      if (invalidScopedEdit === "outside-section") requestedEdits.push({ id: "p262", text: "试图改写分项汇总。" });
      text = JSON.stringify({ reply: "已更新雨水回收说明。", paragraphs: requestedEdits });
    } else {
      text = JSON.stringify({ reply: "已按要求更新实施段落。", paragraphs: [{ id: scope?.selected ?? selected, text: "先按楼层复核台账并完成样板照度测量。" }] });
    }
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

function importProgressRoute(id: string) {
  return `/api/energy/import-progress?${new URLSearchParams({ id })}`;
}

async function readImportProgress(id: string, session?: string): Promise<EnergyImportProgress | null> {
  const response = await request(importProgressRoute(id), undefined, session);
  const value = await response.text();
  assert.equal(response.status, 200, value.slice(0, 1000));
  return (JSON.parse(value) as { progress: EnergyImportProgress | null }).progress;
}

async function waitForImportModel(id: string, fileIndex: number, call: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const progress = await readImportProgress(id);
    if (progress?.phase === "model" && progress.fileIndex === fileIndex && importCalls.includes(call)) return progress;
    await delay(60);
  }
  throw new Error(`Expected active model progress for file ${fileIndex}`);
}

function chatProgressRoute(id: string) {
  return `/api/energy/chat-progress?${new URLSearchParams({ id })}`;
}

async function readChatProgress(id: string, session?: string): Promise<EnergyChatProgress | null> {
  const response = await request(chatProgressRoute(id), undefined, session);
  const value = await response.text();
  assert.equal(response.status, 200, value.slice(0, 1000));
  return (JSON.parse(value) as { progress: EnergyChatProgress | null }).progress;
}

async function waitForChatProgress(id: string, predicate: (progress: EnergyChatProgress) => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const progress = await readChatProgress(id);
    if (progress && predicate(progress)) return progress;
    await delay(60);
  }
  assert.fail(`Report progress did not reach the expected stage for ${id}.`);
}

function attachment(name: string, bytes: Uint8Array) {
  return { name, data: Buffer.from(bytes).toString("base64"), mimeType: "" };
}

async function proposalDirectory(project: string) {
  const location = await realpath(project);
  const key = createHash("sha256").update(process.platform === "win32" ? location.toLowerCase() : location).digest("hex");
  return path.join(accountHome(home, account.users[0]!.id), "energy-proposals", key);
}

function surveyDoc() {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目名称</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>办公楼验证方案</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>总建筑面积</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1200 m²</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
  return zipSync({ "word/document.xml": strToU8(xml) });
}

function completedSurveyDoc() {
  const table = (rows: string[][]) => `<w:tbl>${rows.map(cells => `<w:tr>${cells.map(cell =>
    `<w:tc>${cell.split("\n").map(part => `<w:p><w:r><w:t>${part}</w:t></w:r></w:p>`).join("")}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  const header = ["数据项", "填写值", "单位", "数据来源", "字段编号"];
  const form = table([
    header,
    ["项目名称", "调研回传样例", "", "", "projectName"],
    ["总建筑面积", "1250", "㎡", "建筑图纸第 2 页", "buildingArea"],
    ["项目地址", "北门\n东侧入口", "", "", "projectAddress"],
    ["水量", "10000", "m³", "水费账单", "waterM3"],
    ["雨水目标", "3", "%", "设计文件", "waterTargetPct"],
    ["水量", "250", "m³", "现场计量", "rainEffectiveReuseM3"],
    ["水量", "270", "m³", "", "rainReplaceableDemandM3"],
    ["供水公司", "", "", "供水合同", "waterCompany"],
    ["基准年购电量", "200", "kWh", "", "baselineElectricity"],
    ["用能人数", "20", "m³", "", "occupants"],
    ["无效字段", "忽略", "", "", "unknownSurveyField"],
  ]);
  const formulaIndex = table([
    ["公式", "公式示例", "单位", "来源", "关联字段"],
    ["基准年用电量", "100", "kWh", "", "electricityKwh"],
  ]);
  const body = `<w:p><w:r><w:t>合同能源管理项目调研模板</w:t></w:r></w:p>
    <w:p><w:r><w:t>办公楼合同能源管理调研填报表</w:t></w:r></w:p>${form}${formulaIndex}`;
  return zipSync({ "word/document.xml": strToU8(`<w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`) });
}

try {
  await Promise.all([mkdir(workspace), mkdir(other), mkdir(reportWorkspace), mkdir(importWorkspace)]);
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
  assert.equal(state.template.fields.find(field => field.id === "buildingArea")?.classification, "input");
  assert.equal(state.template.fields.find(field => field.id === "baselineElectricity")?.classification, "calculated");
  assert.equal(state.products.length, 5);
  for (const product of state.products) assert.equal((await request(product.image)).headers.get("content-type"), "image/jpeg");
  const after = state.template.blocks.find(block => block.kind === "paragraph" && block.style === "p" && block.parts.every(part => typeof part === "string"))!.id;
  const mutate = async (action: string, body: object) => { state = await snapshot(await request(`/api/energy/${action}`, { revision: state.state.revision, ...body })); };
  const jpg = await readFile(path.join(root, "web", "energy", "product-emc-l01.jpg"));
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(36)]);
  await mutate("import", { files: [attachment("空白调研表.txt", Buffer.from("合同能源管理项目调研模板\n项目名称\t项目的全称和简称\n数据类别\t数据项\t数值\t单位\t数据来源\n建筑信息\t总建筑面积\t17235\t㎡\t建筑图纸"))] });
  assert.deepEqual(state.state.values, {});
  assert.match(state.state.sources[0]!.detail ?? "", /填写/);
  await mutate("import", { files: [attachment("办公楼调研.docx", surveyDoc()), attachment("复核.txt", Buffer.from("总建筑面积：1300 m²\n基准年用电量：156000 kWh\n空调类型：分体式空调")), attachment("座谈.wav", wav), attachment("铭牌.jpg", jpg)] });
  assert.equal(state.state.values.projectName, "办公楼验证方案");
  assert.equal(state.state.values.buildingArea, "1200");
  assert.equal(state.state.values.coolingType, "分体式空调");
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
  const modelEdit = state.state.edits[after];
  assert(typeof modelEdit === "string");
  assert.match(modelEdit, /样板照度/);
  await mutate("product", { after, productId: "EMC-L01" });
  assert.equal(state.state.exhibits.length, 5);
  const image = state.state.exhibits.find(item => item.kind === "image")!;
  assert.equal((await request(`/api/energy/image?id=${image.assetId}`)).headers.get("content-type"), "image/jpeg");
  assert.equal((await request("/api/energy/export?format=docx")).status, 409);
  assert.equal((await request("/api/energy/finance/export?format=docx")).status, 409);
  const finance = {
    contractYears: "10", discountPct: "4.2", financeConstructionMonths: "3",
    financeOtherConstruction: "36360", financeIncome: "214811.333333333", financePayroll: "49400",
    financePower: "37841.2582455926", financeUtilities: "13435.875", financeMaintenance: "40000",
  };
  const proposalValues = { ...state.state.values, baselineYear: "2025", waterM3: "10000", waterTargetPct: "3",
    rainEffectiveReuseM3: "180", rainReplaceableDemandM3: "125", solarCapacityKw: "10", solarEquivalentHours: "1000", solarSelfUsePct: "75",
    lamp1Count: "100", lamp1UnitCost: "80", lamp2Count: "0", lamp3Count: "0", lamp4Count: "0", lamp5Count: "0",
    lightingInstallationCost: "2000", solarInvestment: "300000", waterInvestment: "53600", monitorInvestment: "0",
    heatingInvestment: "0", transformerInvestment: "0", contingencyPct: "5" };
  assert.equal((await request("/api/energy/calculate", { values: { ...proposalValues, baselineElectricity: "999" } })).status, 400);
  const preview = await request("/api/energy/calculate", { values: { ...proposalValues, contractYears: "9" }, financeValues: finance });
  assert.equal(preview.status, 200);
  const result = await preview.json() as Pick<EnergySnapshot, "calculations" | "finance" | "linkedValues">;
  assert.deepEqual(result.finance.conflicts.find(item => item.id === "contractYears"), { id: "contractYears", label: "运营期", proposal: "9", finance: "10", proposalField: "contractYears" });
  assert(!Object.hasOwn(result.linkedValues, "contractYears"));
  assert.equal(result.calculations.solarGenerationWan?.value, 1);
  assert.equal(result.calculations.solarSelfUseWan?.value, .75);
  assert.equal(result.calculations.solarCurtailedWan?.value, .25);
  assert.equal(result.calculations.rainSavedWater?.value, 125);
  assert.equal(result.calculations.lightingInvestmentUsed?.value, 10000);
  assert.equal(result.calculations.proposalInvestmentSubtotal?.value, 363600);
  assert.equal(result.calculations.proposalTotalInvestment?.value, 381780);
  const financeEngineering = result.finance.groups.flatMap(group => group.fields).find(field => field.id === "financeEngineering");
  assert.equal(financeEngineering?.value, "363600");
  assert.equal(financeEngineering?.unit, "元");
  const chapter = state.template.blocks.find(block => block.kind === "paragraph" && block.style === "h1")!.id;
  const outline = { added: [{ id: "heading-5ac6f28e-cee1-4182-865e-ccf58a9e96cb", after: chapter, level: 1, title: "测试新增章节" }], removed: [chapter] };
  const edits = {
    ...state.state.edits,
    p117: ["现场复核用电量 ", { field: "baselineElectricity" }, " kWh。\n依据：",
      { field: "electricitySeasonalCause" }, "。"],
    "t0-r1-c1-p0": ["复核后的项目：", { field: "projectName" }],
  };
  const revision = state.state.revision;
  const invalidField = await request("/api/energy/save", {
    revision, confirm: true, edits: { ...edits, p117: ["误放字段：", { field: "buildingArea" }] },
  });
  assert.equal(invalidField.status, 400, await invalidField.text());
  await mutate("save", {
    confirm: true,
    values: { ...proposalValues, electricitySeasonalCause: "电表台账" },
    financeValues: finance, outline, edits, imageCaptions: { [image.id]: "已核验图片" },
  });
  assert.deepEqual((await snapshot(await request("/api/energy"))).state.edits, edits);
  // Only change the linked input after saving the prose, then download again.
  await mutate("save", { confirm: true, values: { ...state.state.values, electricityKwh: "160000" } });
  assert.deepEqual(state.state.edits, edits);
  const metric = (id: string) => state.finance.metrics.find(item => item.id === id)?.value;
  assert.equal(state.linkedValues.contractYears, "10");
  assert(Math.abs(metric("totalInvestment")! - 419958) < 1e-8);
  assert(Math.abs(state.calculations.totalInvestment!.value! - metric("totalInvestment")!) < 1e-8);
  assert(Number.isFinite(metric("projectNpv")));
  assert(Math.abs(state.calculations.netPresentValue!.value! - metric("projectNpv")!) < 1e-8);
  assert.deepEqual(state.state.outline, outline);
  const bytes = Buffer.from(await (await request("/api/energy/export?format=docx")).arrayBuffer());
  const files = unzipSync(bytes);
  const document = parseEnergyXml(Buffer.from(files["word/document.xml"]!).toString());
  const wordText = Array.from(document.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), run => run.textContent).join("")).join("\n");
  assert.match(wordText, /办公楼验证方案/);
  assert.match(wordText, /复核后的项目：办公楼验证方案/);
  assert.match(wordText, /现场复核用电量 160000 kWh。依据：电表台账。/);
  assert.match(wordText, /样板照度/);
  assert.match(wordText, /1 测试新增章节/);
  assert.match(wordText, /图1-已核验图片/);
  assert.match(wordText, /年自用电量＝可发电量×可消纳比例，预计0\.75万kWh/);
  assert.match(wordText, /预计年节水125m³/);
  const investmentTable = Array.from(document.getElementsByTagNameNS(WORD_NS, "tbl"), table =>
    Array.from(table.getElementsByTagNameNS(WORD_NS, "tr"), row =>
      Array.from(row.getElementsByTagNameNS(WORD_NS, "t"), run => run.textContent).join("")).join("\n"))
    .find(text => /技术措施主要工程量投资估算（元）占比/.test(text));
  assert(investmentTable, "Expected table 3-3 in proposal Word");
  assert.match(investmentTable, /照明系统优化.*10,?000(?:\.00)?/);
  assert.match(investmentTable, /381,?780(?:\.00)?/);
  assert(Object.keys(files).some(file => /^word\/charts\/energy-chart-\d+\.xml$/.test(file)));
  const financeWord = await request("/api/energy/finance/export?format=docx");
  assert.equal(financeWord.status, 200);
  assert.match(financeWord.headers.get("content-disposition") ?? "", /^attachment;/);
  const financeDoc = unzipSync(new Uint8Array(await financeWord.arrayBuffer()));
  const financeXml = Buffer.from(financeDoc["word/document.xml"]!).toString();
  assert.match(financeXml, /投资运营测算[\s\S]*419,958\.00/);
  assert.match(financeXml, /照明改造投资[\s\S]*10,000\.00/);
  assert.doesNotMatch(financeXml, /万元/);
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
  assert.deepEqual(persisted.state.edits, edits);
  assert.deepEqual(persisted.state.financeValues, finance);
  assert.deepEqual(persisted.state.outline, outline);
  const secondCookie = await signIn(1);
  assert.equal((await snapshot(await request("/api/energy", undefined, secondCookie))).state.revision, 0);
  assert.equal((await request(`/api/energy/image?id=${image.assetId}`, undefined, secondCookie)).status, 404);

  assert.equal((await request("/api/workspaces/select", { path: importWorkspace })).status, 200);
  const importId = randomUUID();
  assert.equal((await request(importProgressRoute(importId), undefined, "")).status, 401);
  assert.equal(await readImportProgress(importId), null);
  const beforeImport = (await snapshot(await request("/api/energy"))).state;
  const firstFilename = "模型抽取调研.txt";
  const secondFilename = "原始账单参数.txt";
  const importing = request("/api/energy/import", { revision: beforeImport.revision, importId, files: [
    attachment(firstFilename, Buffer.from(firstImportEvidence)), attachment(secondFilename, Buffer.from(secondImportEvidence)),
  ] });
  try {
    const first = await waitForImportModel(importId, 1, "first");
    assert.equal(first.fileName, firstFilename);
    assert.equal(first.totalFiles, 2);
    assert.equal(first.completedFiles, 0);
    assert.equal(first.filled, 0);
    assert.match(first.model ?? "", /fixture/);
    assert.equal(first.modelLocal, true);
    assert.equal(first.modelTimeoutMs, 600_000);
    assert.equal(first.chunksTotal, 1);
    assert(Number.isFinite(Date.parse(first.startedAt)) && Number.isFinite(Date.parse(first.updatedAt)));
    assert.equal(await readImportProgress(randomUUID()), null);
    const duplicate = await request("/api/energy/import", { revision: beforeImport.revision, importId,
      files: [attachment("重复提交.txt", Buffer.from("项目名称：重复提交"))],
    });
    assert.equal(duplicate.status, 409, await duplicate.text());
    assert.equal((await readImportProgress(importId))?.fileName, firstFilename);
    assert.equal((await request("/api/workspaces/select", { path: importWorkspace }, secondCookie)).status, 200);
    assert.equal(await readImportProgress(importId, secondCookie), null);
    assert.doesNotMatch(JSON.stringify(first), /PROGRESS_IMPORT_FIRST|星河办公楼|fixture-key/u);
    assert.deepEqual((await snapshot(await request("/api/energy"))).state, beforeImport);

    firstModel.open();
    const second = await waitForImportModel(importId, 2, "second");
    assert.equal(second.fileName, secondFilename);
    assert.equal(second.totalFiles, 2);
    assert.equal(second.completedFiles, 1);
    assert.equal(second.filled, 1);
    assert.equal(second.chunksTotal, 1);
    assert.deepEqual((await snapshot(await request("/api/energy"))).state, beforeImport);
    secondModel.open();

    const imported = await snapshot(await importing);
    assert.deepEqual(importCalls, ["first", "second"]);
    assert.equal(imported.state.values.projectName, "星河办公楼");
    assert.equal(imported.state.values.buildingArea, "1200");
    assert.equal(imported.state.sources.length, 2);
    assert(imported.state.sources.every(source => source.status === "processed"));
    assert.match(imported.state.sources[1]!.detail ?? "", /模型.*(?:提取|抽取)|(?:提取|抽取).*模型/u);
    const done = await readImportProgress(importId);
    assert.equal(done?.phase, "completed");
    assert.equal(done.completedFiles, 2);
    assert.equal(done.filled, 2);
    assert.doesNotMatch(JSON.stringify(done), /PROGRESS_IMPORT|星河办公楼|fixture-key/u);
  } finally {
    firstModel.open();
    secondModel.open();
    await importing.catch(() => undefined);
  }

  state = await snapshot(await request("/api/energy"));
  const structuredSurveyId = randomUUID();
  await mutate("import", { importId: structuredSurveyId, files: [attachment("调研回传样例.docx", completedSurveyDoc())] });
  assert.deepEqual(importCalls, ["first", "second"]);
  assert.equal(state.state.values.projectAddress, "北门 / 东侧入口");
  assert.equal(state.state.values.rainEffectiveReuseM3, "250");
  assert.equal(state.state.values.rainReplaceableDemandM3, "270");
  assert.equal(state.calculations.rainSavedWater?.value, 250);
  assert.equal(state.state.values.waterCompany, undefined);
  assert.equal(state.state.values.occupants, undefined);
  assert.equal(state.state.values.baselineElectricity, undefined);
  assert.equal(state.state.values.electricityKwh, undefined);
  assert.match(state.state.sources.at(-1)?.detail ?? "", /跳过 3 条/);
  const importedArea = state.state.conflicts.find(conflict => conflict.field === "buildingArea");
  assert(importedArea?.options.some(option => option.value === "1250" && /建筑图纸第 2 页/.test(option.source)));
  const structuredProgress = await readImportProgress(structuredSurveyId);
  assert.equal(structuredProgress?.phase, "completed");
  assert.equal(structuredProgress.filled, 5);

  assert.equal((await request("/api/workspaces/select", { path: other })).status, 200);
  assert.equal((await snapshot(await request("/api/energy"))).state.revision, 0);

  const draftFolder = await proposalDirectory(other);
  await mkdir(draftFolder, { recursive: true });
  const draftFile = path.join(draftFolder, "office.json");
  const legacyHeading = "heading-6cbba74c-cea7-4c5b-beb7-a8cb78aec121";
  await writeFile(draftFile, JSON.stringify({
    state: {
      revision: 12, values: { projectName: "既有方案", lamp4Name: "原普通吸顶灯", acType: "集中空调", "p279-f0": "16", "t4-r2-c3-p0-f0": "照明回路实测",
        historyElectricity1: "10.5", historyWater2: "0.86", historySalaryWan1: "3.54", solarInvestment: "36.36" },
      financeValues: { financeEngineering: "36.36", financePayroll: "4.94" },
      edits: { p98: "原建筑与设备段落", "t7-r3-c0-p0": "原运维小计说明", "t12-r4-c0-p0": "原吸顶灯备注" },
      outline: { added: [{ id: legacyHeading, after: "p98", title: "原增补标题", level: 3 }], removed: ["p112"] },
      exhibits: [{ id: "legacy-table", kind: "table", after: "t14-r8-c2-p0", title: "原投资附表", columns: ["项目", "金额"], rows: [["估算", "10"]] }],
      conflicts: [{ id: "legacy-conflict", field: "p279-f0", label: "一般故障", options: [{ value: "16", source: "调研资料" }] }],
      messages: [], sources: [], savedAt: "2025-01-02T00:00:00.000Z",
    },
    evidence: {}, provenance: { "p279-f0": "调研资料" },
  }));
  const migrated = (await snapshot(await request("/api/energy"))).state;
  assert.equal(migrated.revision, 13);
  assert.equal((await request("/api/energy/save", { revision: 12, values: { solarInvestment: "36.36" } })).status, 409);
  assert.equal(migrated.values.lamp4Name, "原普通吸顶灯");
  assert.equal(migrated.values.coolingType, "集中空调");
  assert.equal(migrated.values.normalFaultResponseHours, "16");
  assert.equal(migrated.values.electricitySplitSource2, "照明回路实测");
  assert.equal(migrated.values.historyElectricityKwh1, "105000");
  assert.equal(migrated.values.historyWaterM32, "8600");
  assert.equal(migrated.values.historySalary1, "35400");
  assert.equal(migrated.values.solarInvestment, "363600");
  assert.deepEqual(migrated.financeValues, { financeEngineering: "363600", financePayroll: "49400" });
  assert.deepEqual(migrated.edits, { p99: "原建筑与设备段落", "t12-r5-c0-p0": "原吸顶灯备注" });
  assert.deepEqual(migrated.outline, { added: [{ id: legacyHeading, after: "p99", title: "原增补标题", level: 3 }], removed: ["p116"] });
  assert.equal(migrated.exhibits[0]!.after, "t14-r9-c2-p0");
  assert.equal(migrated.conflicts[0]!.field, "normalFaultResponseHours");
  const saved = await snapshot(await request("/api/energy/save", {
    revision: migrated.revision, values: migrated.values, edits: migrated.edits, outline: migrated.outline, confirm: true,
  }));
  assert.deepEqual(saved.state.edits, migrated.edits);
  assert.deepEqual((await snapshot(await request("/api/energy"))).state.outline, migrated.outline);
  const stored = JSON.parse(await readFile(draftFile, "utf8"));
  assert.equal(stored.templateVersion, 3);
  assert.equal(stored.retiredTemplateData.edits["t7-r3-c0-p0"], "原运维小计说明");
  assert.equal(stored.provenance.normalFaultResponseHours, "调研资料");
  assert.equal((await request("/api/workspaces/select", { path: reportWorkspace })).status, 200);
  state = await snapshot(await request("/api/energy"));
  const reportBill = Buffer.from(`基准年：2025年\n基准年用电量：156000 kWh\n年用水量：10000 m³\n雨水回收目标节水率：3%\n${reportEvidenceNote}\n${reportRawMarker}`);
  await mutate("import", { files: [attachment("办公楼整稿调研.docx", surveyDoc()), attachment("基准年账单.txt", reportBill)] });
  assert.equal(state.state.values.projectName, "办公楼验证方案");
  assert.equal(state.calculations.baselineElectricity?.value, 156000);
  const reportFolder = await proposalDirectory(reportWorkspace);
  const reportDraft = path.join(reportFolder, "office.json");
  const reportStaging = path.join(reportFolder, "survey-staging");
  const reportBillId = createHash("sha256").update(reportBill).digest("hex");
  const persistedWithSurvey = await readFile(reportDraft, "utf8");
  assert(!persistedWithSurvey.includes(reportRawMarker));
  const initialReport = JSON.parse(persistedWithSurvey) as StoredEnergy;
  assert.deepEqual(initialReport.evidence, {});
  assert.deepEqual(Object.keys(initialReport.surveyBatches ?? {}).sort(), state.state.sources.map(source => source.id).sort());
  const reportBatch = path.join(reportStaging, initialReport.surveyBatches![reportBillId]!);
  const billRaw = path.join(reportBatch, `${reportBillId}.txt`);
  const billJson = path.join(reportBatch, `${reportBillId}.json`);
  assert.equal(await readFile(billRaw, "utf8"), reportBill.toString("utf8"));
  const billExtracted = JSON.parse(await readFile(billJson, "utf8"));
  assert(billExtracted.notes.includes(reportEvidenceNote));
  assert.deepEqual(billExtracted.facts.find(({ field }: { field: string }) => field === "electricityKwh"), { field: "electricityKwh", value: "156000" });
  const neighborBatch = await mkdtemp(path.join(reportStaging, "survey-"));
  const neighborEvidence = path.join(neighborBatch, "unrelated.txt");
  await writeFile(neighborEvidence, "Independent survey fixture");
  const unrelatedStaging = path.join(await proposalDirectory(importWorkspace), "survey-staging");
  const unrelatedBatches = await readdir(unrelatedStaging);
  assert(unrelatedBatches.length > 0);
  await mutate("media", { after: "p96", files: [attachment("调研照片.jpg", jpg)] });
  await mutate("save", { values: { ...state.state.values, serviceStaff: "11", serviceStaffCost: "84520.25" } });
  assert.equal(state.calculations.serviceAnnualStaffCost?.value, 929722.75);
  const surveyed = state.state;

  useInvalidReportEdit = true;
  const invalidReportId = randomUUID();
  const invalidDraft = await request("/api/energy/chat", { revision: surveyed.revision, message: reportCommand, chatId: invalidReportId });
  assert.equal(invalidDraft.status, 400, await invalidDraft.text());
  assert.equal((await readChatProgress(invalidReportId))?.phase, "failed");
  assert(generatedChapters.includes("p92") && generatedChapters.includes("p166"));
  assert.deepEqual((await snapshot(await request("/api/energy"))).state, surveyed);
  assert.equal(await readFile(billRaw, "utf8"), reportBill.toString("utf8"));
  assert.deepEqual(JSON.parse(await readFile(billJson, "utf8")), billExtracted);

  useInvalidReportEdit = false;
  generatedChapters.length = 0;
  trackReportProgress = true;
  const reportId = randomUUID();
  assert.equal((await request(chatProgressRoute(reportId), undefined, "")).status, 401);
  assert.equal(await readChatProgress(reportId), null);
  const reporting = request("/api/energy/chat", { revision: surveyed.revision, message: reportCommand, chatId: reportId });
  try {
    const opening = await waitForChatProgress(reportId, progress => progress.phase === "model" && generatedChapters.includes("p166"));
    assert.equal(opening.mode, "report");
    assert.equal(opening.totalChapters, 4);
    assert((opening.completedChapters ?? Infinity) <= 1);
    assert(opening.activeChapters?.some(chapter => /合作模式|p166/u.test(chapter)));
    assert(Number.isFinite(Date.parse(opening.startedAt)) && Number.isFinite(Date.parse(opening.updatedAt)));
    assert(!opening.retryingChapters?.length);
    assert.equal(await readChatProgress(randomUUID()), null);
    assert.equal((await request("/api/workspaces/select", { path: reportWorkspace }, secondCookie)).status, 200);
    assert.equal(await readChatProgress(reportId, secondCookie), null);
    assert.doesNotMatch(JSON.stringify(opening), /84520|987654|RAW_SURVEY|fixture-key/u);
    assert.deepEqual((await snapshot(await request("/api/energy"))).state, surveyed);

    firstReportBatch.open();
    const retrying = await waitForChatProgress(reportId, progress => progress.phase === "model" && retriedContractChapter);
    assert(retrying.retryingChapters?.some(chapter => /合作模式|p166/u.test(chapter)));
    assert.doesNotMatch(JSON.stringify(retrying), /84520|987654|RAW_SURVEY|fixture-key/u);
    reportRetry.open();

    const later = await waitForChatProgress(reportId, progress => progress.phase === "model" && generatedChapters.includes("p182"));
    assert(later.completedChapters! >= 2 && later.completedChapters! < 4);
    assert(!later.retryingChapters?.some(chapter => /合作模式|p166/u.test(chapter)));
    lastReportBatch.open();
    state = await snapshot(await reporting);
    const done = await readChatProgress(reportId);
    assert.equal(done?.phase, "completed");
    assert.equal(done.completedChapters, 4);
    assert(!done.activeChapters?.length && !done.retryingChapters?.length);
    assert.doesNotMatch(JSON.stringify(done), /84520|987654|RAW_SURVEY|fixture-key/u);
  } finally {
    firstReportBatch.open();
    reportRetry.open();
    lastReportBatch.open();
    await reporting.catch(() => undefined);
    trackReportProgress = false;
  }
  assert.deepEqual([...new Set(generatedChapters)].sort(), [...chapters.keys()].sort());
  for (const paragraph of chapters.values()) {
    const edit = state.state.edits[paragraph];
    assert.match(Array.isArray(edit) ? String(edit[0]) : edit ?? "", /^根据已上传资料复核。/u);
  }
  const generationEdit = state.state.edits.p117;
  assert(Array.isArray(generationEdit) && generationEdit.some(part => typeof part !== "string" && part.field === "baselineElectricity"));
  const contractEdit = state.state.edits.p170;
  assert(typeof contractEdit === "string");
  assert(contractEdit.normalize("NFKC").includes(approvedContractAmounts.normalize("NFKC")));
  const contractFeeEdit = state.state.edits.p175;
  assert(Array.isArray(contractFeeEdit) && contractFeeEdit.some(part => typeof part !== "string" && part.field === "serviceFee"));
  assert.equal(state.state.edits.p173, undefined);
  assert(!JSON.stringify(state.state.edits).includes(unsupportedReportAmount));
  assert.match(state.state.messages.at(-1)?.text ?? "", /待核|复核|核验/u);
  assert.deepEqual(state.state.exhibits, surveyed.exhibits);
  assert.deepEqual(state.state.sources, surveyed.sources);
  assert.deepEqual(state.state.values, surveyed.values);
  assert.deepEqual(await readdir(reportStaging), [path.basename(neighborBatch)]);
  assert.equal(await readFile(neighborEvidence, "utf8"), "Independent survey fixture");
  assert.deepEqual(await readdir(unrelatedStaging), unrelatedBatches);
  assert.deepEqual((JSON.parse(await readFile(reportDraft, "utf8")) as StoredEnergy).surveyBatches, {});
  await mutate("save", { confirm: true });
  const savedReport = state.state;
  assert(savedReport.savedAt);

  const queryId = randomUUID();
  await mutate("chat", { message: readOnlyQuestion, after: "p217", chatId: queryId, values: { ...state.state.values, electricityKwh: "158000" } });
  const queryProgress = await readChatProgress(queryId);
  assert(queryProgress?.mode === "query");
  assert.equal(queryProgress.phase, "completed");
  assert.equal(queryProgress.totalChapters, undefined);
  assert.match(state.state.messages.at(-1)?.text ?? "", /实测雨水回用量/u);
  assert.deepEqual(state.state.edits, savedReport.edits);
  assert.deepEqual(state.state.values, savedReport.values);
  assert.equal(state.state.savedAt, savedReport.savedAt);

  for (const invalid of ["outside-section", "removed-formula"] as const) {
    invalidScopedEdit = invalid;
    const onlyRain = await request("/api/energy/chat", { revision: state.state.revision, message: scopedRequest, after: "p262" });
    assert.equal(onlyRain.status, 400, await onlyRain.text());
    assert.deepEqual((await snapshot(await request("/api/energy"))).state.edits, savedReport.edits);
  }
  invalidScopedEdit = undefined;
  await mutate("chat", { message: scopedRequest, after: "p262" });
  assert.deepEqual(Object.keys(state.state.edits).filter(id => id !== "p217"), Object.keys(savedReport.edits));
  assert.equal(state.state.edits.p262, savedReport.edits.p262);
  const scopedEdit = state.state.edits.p217;
  assert(Array.isArray(scopedEdit) && scopedEdit.some(part => typeof part !== "string" && part.field === "rainSavedWater"));
  assert.match(String(scopedEdit[0]), /^先复核集水条件。/u);

  await mutate("save", { confirm: true, values: { ...state.state.values, electricityKwh: "160000" } });
  assert.equal(state.calculations.baselineElectricity?.value, 160000);
  assert.deepEqual(state.state.edits.p117, generationEdit);
  const updatedReport = await request("/api/energy/export?format=docx");
  assert.equal(updatedReport.status, 200);
  const mergedDocx = unzipSync(new Uint8Array(await updatedReport.arrayBuffer()));
  const mergedDocument = parseEnergyXml(Buffer.from(mergedDocx["word/document.xml"]!).toString());
  const mergedText = Array.from(mergedDocument.getElementsByTagNameNS(WORD_NS, "p"), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "t"), run => run.textContent).join("")).join("\n");
  assert.match(mergedText, /根据已上传资料复核。2025年用电量160000kWh/u);
  assert.match(mergedText, /先复核集水条件。/u);
  assert(mergedText.normalize("NFKC").includes(approvedContractAmounts.normalize("NFKC")));
  assert(!mergedText.normalize("NFKC").replaceAll(",", "").includes(unsupportedReportAmount));
  assert.doesNotMatch(mergedText, /\{\{field:/u);

  const timeoutWorkbench = new EnergyWorkbench(path.join(directory, "timeout-account"), importWorkspace, path.join(root, "web"));
  const mainSignal = new AbortController().signal;
  let timedModelCalls = 0;
  let timedModelSignal: AbortSignal | undefined;
  const timedImport = await timeoutWorkbench.mutate("import", {
    revision: 0,
    importId: randomUUID(),
    files: [attachment("项目调研.txt", Buffer.from("项目名称：超时保留验证")), attachment("补充台账.txt", Buffer.from("总建筑面积：1375 m²"))],
  }, {
    signal: mainSignal,
    assertCurrent: async () => {},
    importModel: {
      label: "测试本地模型", local: true, timeoutMs: 80,
      ask: signal => async () => {
        timedModelCalls++;
        timedModelSignal = signal;
        await delay(1000, undefined, { signal });
        throw new Error("Expected the model time limit to abort this request");
      },
    },
  });
  assert(timedModelCalls > 0);
  assert.equal(timedModelSignal?.aborted, true);
  assert.equal(mainSignal.aborted, false);
  assert.equal(timedImport.state.values.projectName, "超时保留验证");
  assert.equal(timedImport.state.values.buildingArea, "1375");
  assert.equal(timedImport.state.sources.length, 2);
  assert.match(timedImport.state.sources[0]!.detail ?? "", /超时/u);
  assert.deepEqual((await timeoutWorkbench.view()).state.values, timedImport.state.values);

  const verificationDirectory = process.env.CCAGENT_ENERGY_EXPORT_VERIFICATION_DIR;
  if (verificationDirectory) {
    await mkdir(verificationDirectory, { recursive: true });
    await writeFile(path.join(verificationDirectory, "proposal-inline-edits-http.docx"), bytes);
  }
  const exportFormats = process.argv.includes("--office") ? "Word/PDF exports" : "Word exports";
  console.log(`PASS energy Web workbench: login/deep link, per-file import and chapter report progress, model fallback, survey staging lifecycle, validated report numbers, scoped edits, read-only queries, formula linkage, finance, conflicts, outline and captions, ${exportFormats}, persisted template migration, and account/workspace isolation.`);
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
