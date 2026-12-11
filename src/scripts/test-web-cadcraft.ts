import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCadcraftBridge, openCadcraftFile, saveCadcraftFile } from "../entrypoint/webCadcraft.js";
import { prepareRequest } from "../services/api/providers/providerStream.js";
import { toolToApiParam } from "../tools/Tool.js";
import { cadcraftTools, type CadcraftOperation } from "../tools/cadcraftTools.js";
import { parseParkingQuestionAnswer } from "../cad/parking_mode/questions.js";

type ProviderSchema = { description?: string; properties?: Record<string, ProviderSchema>; items?: ProviderSchema | ProviderSchema[] | boolean };
type ProviderTool = { name: string; parameters: ProviderSchema; strict?: boolean };
type ProviderToolEntry = ProviderTool | { function: ProviderTool };

const parkingApiTools = cadcraftTools.filter(tool => tool.name.startsWith("CadCraftParking")).map(toolToApiParam);
const coordinateSchema = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
for (const protocol of ["openai-chat", "openai-responses"] as const) {
  const { body } = prepareRequest({ id: "cad-fixture", protocol, model: "fixture" }, {
    messages: [{ role: "user", content: "排布停车场" }], tools: parkingApiTools,
  });
  const sent = (JSON.parse(JSON.stringify(body.tools)) as ProviderToolEntry[]).map(tool => "function" in tool ? tool.function : tool);
  if (protocol === "openai-responses") {
    assert.equal(sent.find(tool => tool.name === "CadCraftParkingPreview")?.strict, false);
    assert.equal(sent.find(tool => tool.name === "CadCraftParkingQuestions")?.strict, false);
    assert.equal(sent.find(tool => tool.name === "CadCraftParkingApply")?.strict, undefined);
  }
  const preview = sent.find(tool => tool.name === "CadCraftParkingPreview")?.parameters.properties;
  const inquiry = sent.find(tool => tool.name === "CadCraftParkingQuestions")?.parameters.properties?.draft?.properties;
  assert(preview, `${protocol} must send the CAD parking tool`);
  assert(inquiry, `${protocol} must send the parking question card tool`);
  const entrance = preview.entrances?.items;
  assert(entrance && typeof entrance === "object" && !Array.isArray(entrance));
  assert.deepEqual(entrance.properties?.center, coordinateSchema);
  assert.deepEqual(Object.keys(entrance.properties ?? {}).sort(), ["center", "direction", "widthMeters"]);
  assert.deepEqual(inquiry.entrances?.items, preview.entrances?.items);
  const range = preview.entranceRanges?.items;
  assert(range && typeof range === "object" && !Array.isArray(range));
  assert.deepEqual(range.properties?.start, coordinateSchema);
  assert.deepEqual(range.properties?.end, coordinateSchema);
  const ramp = preview.rampLinks?.items;
  assert(ramp && typeof ramp === "object" && !Array.isArray(ramp));
  assert.deepEqual(ramp.properties?.from?.properties?.center, coordinateSchema);
  assert.deepEqual(ramp.properties?.to?.properties?.center, coordinateSchema);
  assert.deepEqual(inquiry.rampLinks?.items, preview.rampLinks?.items);
  const level = preview.levels?.items;
  assert(level && typeof level === "object" && !Array.isArray(level));
  assert.deepEqual(level.properties?.evacuationExits?.items, coordinateSchema);
  for (const key of ["accessibleAnchor", "evAnchor"]) {
    const anchor: ProviderSchema | undefined = preview[key];
    assert(anchor?.description);
    const { description, ...shape } = anchor;
    assert.deepEqual(shape, coordinateSchema);
  }
  assert.deepEqual(preview.vehicleCounts?.properties?.small, { type: "integer", minimum: 0, maximum: 10_000 });
}

const workspace = await mkdtemp(path.join(os.tmpdir(), "ccagent-cadcraft-test-"));
const bridge = createCadcraftBridge(workspace);
const owner = { accountId: "account-a", sessionId: "chat-a", turnId: "turn-a" };
const token = bridge.start("612e7cf6-4b1c-42b1-b958-bbeec412ffc3", owner);
const response = new EventEmitter() as unknown as ServerResponse;
const inspect = { kind: "inspect", entities: false, limit: 1 } as const;
const openTool = cadcraftTools.find(tool => tool.name === "CadCraftOpen")!;
const analysisTool = cadcraftTools.find(tool => tool.name === "SpaceSyntaxAnalyze")!;
const parkingPreview = cadcraftTools.find(tool => tool.name === "CadCraftParkingPreview")!;
const parkingApply = cadcraftTools.find(tool => tool.name === "CadCraftParkingApply")!;
const parkingRules = cadcraftTools.find(tool => tool.name === "CadCraftParkingRules")!;
const parkingQuestions = cadcraftTools.find(tool => tool.name === "CadCraftParkingQuestions")!;
const analysisContext = {
  cwd: workspace,
  controlCadcraft: (operation: CadcraftOperation) => bridge.command(token, owner.sessionId, owner.turnId, operation),
};

try {
  assert.deepEqual(await bridge.poll(token, "account-b", response), { done: true });
  await assert.rejects(bridge.command(token, "chat-b", owner.turnId, inspect), /目标图纸/);
  await assert.rejects(bridge.command(token, owner.sessionId, "stale-turn", inspect), /目标图纸/);

  const waiting = bridge.poll(token, owner.accountId, response);
  const inspectionStart = Date.now();
  const inspection = bridge.command(token, owner.sessionId, owner.turnId, inspect);
  const command = await waiting;
  assert.ok("id" in command && command.id);
  assert.deepEqual(command.operation, inspect);
  assert.ok(command.expiresAt >= inspectionStart + 46_000 && command.expiresAt <= Date.now() + 46_000);
  bridge.receive({ token, id: command.id, result: "wrong account" }, "account-b");
  bridge.receive({ token, id: "old-command", result: "stale" }, owner.accountId);
  bridge.receive({ token, id: command.id, result: { entities: 7 } }, owner.accountId);
  assert.deepEqual(await inspection, { entities: 7 });

  assert.equal(parkingPreview.isReadOnly(), false);
  assert.equal(parkingApply.isReadOnly(), false);
  assert.equal(parkingQuestions.isReadOnly(), true);
  const parkingProject = { scene: "outdoor", use: "public", project: "new", city: "成都" };
  const parkingOptions = { ...parkingProject, boundaryLayer: "P-EDGE",
    entrances: [{ start: [-25.5, 0], end: [-16.5, 0], direction: "both" }], accessibleAnchor: [3, 4], evAnchor: [5, 6], vehicleCounts: { small: 24 } };
  const queriedRules = await parkingRules.call({ ...parkingProject, section: "layouts" }, { cwd: workspace });
  assert(typeof queriedRules.content === "string");
  assert.equal(JSON.parse(queriedRules.content).jurisdiction, "全国通用");
  assert.equal((await parkingPreview.call({ ...parkingOptions, total: -1 }, analysisContext)).isError, true);
  for (const start of [[0], [0, 1, 2], [0, "1"], [0, Infinity]]) {
    const invalid = { ...parkingOptions, entrances: [{ ...parkingOptions.entrances[0], start }] };
    assert.equal((await parkingPreview.call(invalid, analysisContext)).isError, true);
  }
  assert.equal((await parkingPreview.call({ ...parkingOptions, vehicleCounts: { unknown: 1 } }, analysisContext)).isError, true);
  const parking = parkingPreview.call(parkingOptions, analysisContext);
  const delivery = await bridge.poll(token, owner.accountId, response);
  assert.ok("id" in delivery && delivery.id);
  assert.deepEqual(delivery.operation, { kind: "parkingPreview", options: parkingOptions });
  bridge.receive({ token, id: delivery.id, result: { candidates: [] } }, owner.accountId);
  assert.deepEqual(await parking, { content: '{"candidates":[]}' });

  const responseOptions = { ...parkingOptions, boundaryLayer: undefined, boundaryHandles: ["100"],
    entrances: [{ center: [-21, 0], widthMeters: 9, direction: "both" }],
    boundaryScope: "site", metersPerUnit: 1, total: 100, evReady: 20 };
  const ranges = { ...responseOptions, entrances: undefined, entranceRanges: [{ start: [0, 0], end: [30, 0], widthMeters: 8, direction: "both" }] };
  assert.deepEqual(parseParkingQuestionAnswer(JSON.stringify(ranges)).entranceRanges, ranges.entranceRanges);
  const levels = {
    ...parkingProject, scene: "underground", metersPerUnit: 1,
    levels: [
      { floor: -1, boundaryLayer: "B1", entrances: [{ center: [6, 0], widthMeters: 8, direction: "both" }] },
      { floor: -2, boundaryLayer: "B2" },
    ],
    rampLinks: [{ id: "R1", from: { floor: -1, center: [15, 2] }, to: { floor: -2, center: [29, 4] },
      direction: "both", clearWidth: 7, clearHeight: 2.4, slopePercent: 8, shape: "straight" }],
  };
  assert.deepEqual(parseParkingQuestionAnswer(JSON.stringify(levels)), levels);
  assert.throws(() => parseParkingQuestionAnswer(JSON.stringify({ ...levels,
    rampLinks: [{ ...levels.rampLinks[0]!, to: { floor: -3, center: [29, 4] } }] })), /两个已确认的不同楼层/);
  const scan = { id: "drawing-3", title: "Drawing3", layers: ["0"], metersPerUnit: 0.0254,
    unitsLabel: "英寸", boundaryCandidates: [{ handle: "100", layer: "0", vertexCount: 5, bounds: [[0, 0], [140, 180]] }],
    suggestions: { boundaryHandles: ["100"] } };
  const cardAnswer = parkingQuestions.call({ draft: parkingProject }, { ...analysisContext,
    requestUserQuestion: async request => {
      assert.deepEqual(request.questions, []);
      assert.equal(request.parking?.drawing.metersPerUnit, 0.0254);
      assert.deepEqual(request.parking?.drawing.boundaryCandidates, scan.boundaryCandidates);
      assert.deepEqual(request.parking?.draft, parkingProject);
      return { answers: { parking: JSON.stringify(responseOptions) } };
    },
  });
  const scanCommand = await bridge.poll(token, owner.accountId, response);
  assert.ok("id" in scanCommand && scanCommand.id);
  assert.deepEqual(scanCommand.operation, { kind: "parkingScan" });
  bridge.receive({ token, id: scanCommand.id, result: scan }, owner.accountId);
  const confirmed = await cardAnswer;
  assert(typeof confirmed.content === "string");
  assert.deepEqual(JSON.parse(confirmed.content), { status: "confirmed", options: JSON.parse(JSON.stringify(responseOptions)) });

  assert.equal(openTool.isReadOnly(), true);
  let invalidOpenCalls = 0;
  const invalidOpenContext = {
    ...analysisContext,
    controlCadcraft: async () => { invalidOpenCalls++; },
  };
  for (const name of ["预览.png", "../outside.dxf", "plans\\.. \\outside.dxf", "D:\\other.dwg", "\\\\server\\other.dxf", "/other.dxf", "plans/parking.dxf:stream"]) {
    assert.equal((await openTool.call({ path: name }, invalidOpenContext)).isError, true, name);
  }
  assert.equal(invalidOpenCalls, 0);

  assert.equal(analysisTool.isReadOnly(), true);
  assert.equal((await analysisTool.call({ source: "layer" }, analysisContext)).isError, true);
  assert.equal((await analysisTool.call({ radii: [0] }, analysisContext)).isError, true);
  const analysisStart = Date.now();
  const analysis = analysisTool.call({ layer: "道路中心线", radii: [800, 2000, null, 800], metric: "nach", tolerance: 0 }, analysisContext);
  const syntaxCommand = await bridge.poll(token, owner.accountId, response);
  assert.ok("id" in syntaxCommand && syntaxCommand.id);
  assert.deepEqual(syntaxCommand.operation, { kind: "spaceSyntax", options: {
    mode: "segments", layer: "道路中心线", radii: [800, 2000, null], metric: "nach", tolerance: 0,
  } });
  assert.ok(syntaxCommand.expiresAt >= analysisStart + 120_000 && syntaxCommand.expiresAt <= Date.now() + 120_000);
  await assert.rejects(bridge.command(token, owner.sessionId, owner.turnId, inspect), /另一项操作/);
  bridge.receive({ token, id: syntaxCommand.id, result: { segmentCount: 20 } }, owner.accountId);
  assert.deepEqual(await analysis, { content: '{"segmentCount":20}' });

  const analysisController = new AbortController();
  const vga = analysisTool.call({
    mode: "visibility", boundaryLayer: "边界", obstacleLayers: [], gridSize: 0.5, seed: [1, 2], metric: "stepDepth",
  }, { ...analysisContext,
    controlCadcraft: operation => bridge.command(token, owner.sessionId, owner.turnId, operation, analysisController.signal),
  });
  const vgaCommand = await bridge.poll(token, owner.accountId, response);
  assert.ok("id" in vgaCommand && vgaCommand.id);
  assert.deepEqual(vgaCommand.operation, { kind: "spaceSyntax", options: {
    mode: "visibility", boundaryLayer: "边界", obstacleLayers: [], gridSize: 0.5, seed: [1, 2], metric: "stepDepth",
  } });
  analysisController.abort();
  const cancelled = await vga;
  assert.equal(cancelled.isError, true);
  assert.match(String(cancelled.content), /已取消/);

  const extraModes = [
    { mode: "axial", source: "layer", layer: "轴线", seed: [20, 15], metric: "stepDepth" },
    { mode: "convex", boundaryLayer: "凸空间", connectionMode: "portals", portals: [[4, 2]], metric: "connectivity" },
    { mode: "isovist", boundaryLayer: "分析边界", obstacleLayers: ["遮挡"], seed: [2, 3], maxDistance: 10 },
  ];
  assert.equal((await analysisTool.call({ mode: "isovist", boundaryLayer: "分析边界" }, analysisContext)).isError, true);
  for (const options of extraModes) {
    const submitted = analysisTool.call(options, analysisContext);
    const delivered = await bridge.poll(token, owner.accountId, response);
    assert.ok("id" in delivered && delivered.id);
    assert.deepEqual(delivered.operation, { kind: "spaceSyntax", options });
    bridge.receive({ token, id: delivered.id, result: { mode: options.mode, displayedInCad: true } }, owner.accountId);
    assert.deepEqual(await submitted, { content: JSON.stringify({ mode: options.mode, displayedInCad: true }) });
  }

  const dxf = Buffer.from("0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n");
  const data = dxf.toString("base64");
  const saving = bridge.command(token, owner.sessionId, owner.turnId, { kind: "export", path: "修改后.dxf" });
  const save = await bridge.poll(token, owner.accountId, response);
  assert.ok("id" in save && save.id);
  assert.deepEqual(save.operation, { kind: "export" });
  bridge.receive({ token, id: save.id, result: { data } }, owner.accountId);
  assert.deepEqual(await saving, { path: "修改后.dxf", bytes: dxf.length });
  assert.deepEqual(await openCadcraftFile(workspace, "修改后.dxf"), { name: "修改后.dxf", data });
  await assert.rejects(saveCadcraftFile(workspace, "修改后.dxf", data), /已存在/);
  const renaming = bridge.command(token, owner.sessionId, owner.turnId, { kind: "export", path: "修改后.dxf" });
  const rename = await bridge.poll(token, owner.accountId, response);
  assert.ok("id" in rename && rename.id);
  bridge.receive({ token, id: rename.id, result: { data } }, owner.accountId);
  assert.deepEqual(await renaming, { path: "修改后-2.dxf", bytes: dxf.length });
  assert.deepEqual(await readFile(path.join(workspace, "修改后-2.dxf")), dxf);
  await assert.rejects(saveCadcraftFile(workspace, "../outside.dxf", data), /相对路径/);
  assert.deepEqual(await readFile(path.join(workspace, "修改后.dxf")), dxf);

  const openStart = Date.now();
  const opening = openTool.call({ path: ".\\修改后.dxf" }, analysisContext);
  const open = await bridge.poll(token, owner.accountId, response);
  assert.ok("id" in open && open.id);
  assert.deepEqual(open.operation, { kind: "open", path: "./修改后.dxf" });
  assert.ok(open.expiresAt >= openStart + 90_000 && open.expiresAt <= Date.now() + 90_000);
  const openedDrawing = await openCadcraftFile(workspace, open.operation.path);
  assert.deepEqual(openedDrawing, { name: "修改后.dxf", data });
  bridge.receive({ token, id: open.id, result: { title: openedDrawing.name, entityCount: 0 } }, owner.accountId);
  assert.deepEqual(await opening, { content: '{"title":"修改后.dxf","entityCount":0}' });

  const controller = new AbortController();
  const aborted = bridge.command(token, owner.sessionId, owner.turnId, inspect, controller.signal);
  controller.abort();
  await assert.rejects(aborted, /已取消/);
  const interrupted = bridge.command(token, owner.sessionId, owner.turnId, inspect);
  bridge.end(token);
  await assert.rejects(interrupted, /已断开/);
  assert.deepEqual(await bridge.poll(token, owner.accountId, response), { done: true });
  console.log("PASS CADCraft bridge: account and turn binding, path-based open, space syntax, stale replies, export, conflict, cancellation");
} finally {
  bridge.end(token);
  if (path.dirname(workspace) === path.resolve(os.tmpdir()) && path.basename(workspace).startsWith("ccagent-cadcraft-test-")) {
    await rm(workspace, { recursive: true, force: true });
  }
}
