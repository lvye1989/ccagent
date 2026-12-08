import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createCadcraftBridge, openCadcraftFile, serveCadcraftAsset } from "../src/entrypoint/webCadcraft.ts";
import { latestParkingConfirmation } from "../src/cad/parking_mode/questions.ts";
import { cadcraftTools } from "../src/tools/cadcraftTools.ts";
import { parkingCadPath } from "../web/parking-cad-io.js";
import { locate } from "../src/cad/parking_mode/geometry.ts";

const root = path.resolve(import.meta.dirname, "..");
const webRoot = path.join(root, "web");
const chrome = process.env.CCAGENT_TEST_CHROME ??
  (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/chromium");
assert(existsSync(chrome), "Set CCAGENT_TEST_CHROME to the browser executable");
assert(existsSync(path.join(root, "dist", "parking-worker.js")), "Run npm run build:parking first");

const fixture = await readFile(path.join(root, "parking-layout", "parking-305x430m.dxf"));
const replay = process.env.CCAGENT_PARKING_REPLAY && JSON.parse(await readFile(process.env.CCAGENT_PARKING_REPLAY, "utf8"));
const replayPath = "output/parking-drawing3-boundary.dxf";
const replayDrawing = replay && await readFile(path.join(root, replayPath));
const skewedBoundary = [[10, 100], [95, 80], [55, 0], [0, 26], [0, 61]];
const skewedEdges = skewedBoundary.map(([x, y], i) => {
  const [nextX, nextY] = skewedBoundary[(i + 1) % skewedBoundary.length];
  return `0\nLINE\n8\nP-EDGE\n10\n${x}\n20\n${y}\n30\n0\n11\n${nextX}\n21\n${nextY}\n31\n0\n`;
}).join("");
const skewedFixture = Buffer.from(`0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n6\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n1\n0\nLAYER\n2\nP-EDGE\n70\n0\n62\n7\n6\nCONTINUOUS\n0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${skewedEdges}0\nENDSEC\n0\nEOF\n`).toString("base64");
let exported;
const profile = await mkdtemp(path.join(os.tmpdir(), "ccagent-parking-chrome-"));
const bridge = createCadcraftBridge(profile);
const owner = { accountId: "browser-test", sessionId: "cad-browser", turnId: "cad-turn" };
const shell = (await readFile(path.join(webRoot, "index.html"), "utf8"))
  .replace(/<script\b[\s\S]*?<\/script>/gi, "")
  .replace("</body>", '<script type="module" src="/parking-fixture.js"></script></body>');
const fixtureJs = `
  import { createCadcraftUI } from '/cadcraft.js';
  const api = async (url, options) => { const r = await fetch(url, options); if (!r.ok) throw new Error(await r.text()); return r.json(); };
  const cad = createCadcraftUI({api, getWorkspace: () => 'fixture', hide: () => cad.show(false)});
  cad.show(true);
  window.openParkingFixture = (name = 'fixture.dxf') => cad.openWorkspaceDrawing(name);
  window.cadRequest = (method, params) => document.querySelector('#cadcraft-stage iframe').contentWindow.cadcraft.request(method, params);
  window.cadCommand = (command, params) => cadRequest('engine.execute', {command, params});
  let token;
  const post = (url, body) => api(url, {method: 'POST', body: JSON.stringify(body)});
  window.startCadAgent = async () => {
    token = await cad.prepareTurn();
    await post('/fixture/cad-start', {token});
    cad.startTurn(token);
  };
  window.runCadAgent = (operation) => post('/fixture/cad-operation', {token, operation});
  window.runCadTool = (name, input) => post('/fixture/cad-tool', {token, name, input});
  window.confirmGateCard = async draft => {
    const {createParkingQuestionCard} = await import('/parking-question-card.js');
    const drawing = await cad.inspectParkingDrawing();
    let answer;
    const card = createParkingQuestionCard({draft, drawing}, {
      onPick: options => cad.pickParkingGates(options), onInspect: () => cad.inspectParkingDrawing(),
      onCancel: () => {}, onSubmit: options => { answer = options; },
    });
    document.body.append(card.element);
    try {
      card.element.requestSubmit();
      if (!answer) throw new Error(card.element.querySelector('[role=status]')?.textContent || 'Parking card rejected the draft');
      return answer;
    } finally { card.dispose(); card.element.remove(); }
  };
  window.stopCadAgent = () => cad.cancelTurn();
`;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://test.local");
  try {
    if (url.pathname.startsWith("/cadcraft-assets/")) return await serveCadcraftAsset(res, url.pathname, webRoot);
    const json = value => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(value)); };
    if (url.pathname === "/api/cadcraft/file") {
      const name = url.searchParams.get("path");
      if (replayDrawing && name === replayPath) return json(await openCadcraftFile(root, name));
      if (name === "skewed.dxf") return json({ name, data: skewedFixture });
      if (name === "result.dxf" && exported) return json({ name, data: exported.data });
      return json({ name: "fixture.dxf", data: fixture.toString("base64") });
    }
    if (url.pathname === "/api/cadcraft/export") {
      let content = "";
      for await (const chunk of req) content += chunk;
      exported = JSON.parse(content);
      return json({ path: exported.path });
    }
    if (url.pathname === "/api/cadcraft/parking/decision") return json({ source: "local" });
    if (url.pathname === "/api/cadcraft/poll") return json(await bridge.poll(url.searchParams.get("token"), owner.accountId, res));
    if (["/fixture/cad-start", "/fixture/cad-operation", "/fixture/cad-tool", "/api/cadcraft/result"].includes(url.pathname)) {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (url.pathname === "/fixture/cad-start") return json({ token: bridge.start(body.token, { ...owner }) });
      if (url.pathname === "/fixture/cad-operation") return json(await bridge.command(body.token, owner.sessionId, owner.turnId, body.operation));
      if (url.pathname === "/fixture/cad-tool" && replay) {
        const tool = cadcraftTools.find(tool => tool.name === body.name);
        return json(await tool.call(body.input, {
          cwd: root,
          controlCadcraft: operation => bridge.command(body.token, owner.sessionId, owner.turnId, operation),
          getParkingConfirmation: () => latestParkingConfirmation(replay.history),
        }));
      }
      bridge.receive(body, owner.accountId);
      return json({ ok: true });
    }
    if (url.pathname === "/parking-fixture.js") { res.setHeader("Content-Type", "text/javascript"); return res.end(fixtureJs); }
    if (url.pathname === "/") { res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.end(shell); }
    const file = url.pathname.slice(1);
    if (!/^(?:depthmapx\/)?[a-z0-9.-]+$/i.test(file)) { res.writeHead(404); return res.end(); }
    const folder = file === "parking-worker.js" ? path.join(root, "dist") : file.startsWith("depthmapx/") ? root : webRoot;
    const bytes = await readFile(path.join(folder, file));
    res.setHeader("Content-Type", file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "text/javascript" : "application/octet-stream");
    res.end(bytes);
  } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = spawn(chrome, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
  "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--use-gl=angle", "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader", "--window-size=1500,1050", origin], { windowsHide: true, stdio: "ignore" });
let socket, nextId = 0;

async function until(read, message, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error(message);
}

function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => { socket.removeEventListener("message", response); reject(new Error(`${method} timed out`)); }, 100_000);
    function response(event) {
      const message = JSON.parse(String(event.data));
      if (message.id !== id) return;
      clearTimeout(timeout);
      socket.removeEventListener("message", response);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
    socket.addEventListener("message", response);
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}

async function detailPaths(suffix) {
  const entities = await evaluate(`(async () => {
    const layer = (await cadCommand('layer', {})).layers.find(l => l.name.startsWith('PK_') && l.name.endsWith(${JSON.stringify(suffix)}));
    return layer ? (await cadCommand('entities', {layer: layer.name, limit: 500})).entities : [];
  })()`);
  return entities.map(entity => parkingCadPath(entity, .0001)).filter(Boolean);
}

function assertGateTips(paths, tips, tolerance, layer) {
  for (const [x, y] of tips) {
    assert(paths.some(path => path.points.some(([px, py]) => Math.hypot(x - px, y - py) <= tolerance)),
      `${layer} must meet the gate at ${x},${y}`);
  }
}

function assertBeltBreak(paths, start, end, depth, tolerance) {
  const dx = end[0] - start[0], dy = end[1] - start[1], length = Math.hypot(dx, dy);
  const at = (across, inward) => [start[0] + dx * across - dy * inward / length, start[1] + dy * across + dx * inward / length];
  const near = ([x, y], [a, b]) => Math.hypot(x - a, y - b) <= tolerance;
  assertGateTips(paths, [start, end], tolerance, "GREEN_BELT");
  const side = [-1, 1].find(sign => paths.some(path => path.points.some(p => near(p, at(0, sign * depth)))));
  assert(side, "The planted edge next to the opening must reach the full setback");
  assertGateTips(paths, [at(1, side * depth)], tolerance, "GREEN_BELT");
  for (const row of [.1, .5, .9]) for (const fraction of [.01, .5, .99]) {
    const p = at(fraction, side * row * depth);
    assert.equal(paths.filter(path => locate(p, path.points) > 0).length % 2, 0, "The opening must be clear through the whole belt");
  }
}

try {
  const port = await until(() => readFile(path.join(profile, "DevToolsActivePort"), "utf8").then(raw => Number(raw.split("\n")[0]), () => 0), "Chrome debug port missing");
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(page => page.url.startsWith(origin)), "CAD fixture tab missing");
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open", { signal: AbortSignal.timeout(10_000) });
  await until(() => evaluate("Boolean(window.openParkingFixture)"), "CAD UI fixture did not load");
  if (replay) {
    const call = async (name, input) => {
      const tool = await evaluate(`runCadTool(${JSON.stringify(name)}, ${JSON.stringify(input)})`);
      assert.equal(tool.isError, undefined, tool.content);
      return JSON.parse(tool.content);
    };
    await until(() => evaluate("startCadAgent().then(() => true, () => false)"), "CAD agent was not ready");
    assert.equal((await call("CadCraftParkingPreview", replay.firstOptions)).status, "needs_drawing");
    assert.equal((await call("CadCraftInspect", {})).status, "needs_drawing");
    assert.equal((await call("CadCraftParkingQuestions", {})).status, "needs_drawing");
    const opened = await call("CadCraftOpen", { path: replayPath });
    assert.equal(opened.entityCount, 1);
    const inspected = await call("CadCraftInspect", { limit: 1 });
    assert.equal(inspected.entityCount, 1);
    assert.equal(inspected.title, path.basename(replayPath));
    const raw = await evaluate(`runCadAgent(${JSON.stringify({ kind: "parkingPreview", options: replay.options })})`);
    assert.equal(raw.invalidGeometry, true);
    const changed = await call("CadCraftParkingPreview", { ...replay.options, evReady: 12 });
    assert.equal(changed.invalidGeometry, true, "A change to the confirmed demand must remain visible to the agent");
    const plan = await call("CadCraftParkingPreview", replay.options);
    assert.equal(plan.requestedTotal, 100);
    assert.equal(plan.displayedInCad, true, JSON.stringify(plan));
    assert.ok(plan.planId && plan.nativeLayers);
    if (replay.options.scene === "outdoor" && replay.options.project === "new" && replay.options.greenery !== false) {
      for (const candidate of plan.candidates) {
        assert.equal(candidate.perimeterGreenBelt.width, replay.options.greenWidth ?? 3);
        assert(candidate.perimeterGreenBelt.netArea > 0 && candidate.perimeterGreenBelt.parts > 0);
      }
    }
    if (replay.options.preference === "internal-curbs") {
      const selected = plan.candidates.find(candidate => candidate.id === plan.recommendedId);
      assert.equal(selected.interiorFillets.unresolved, 0);
      assert(selected.interiorFillets.junctions > 0 && selected.interiorFillets.ends > 0);
    }
    const drawing = await call("CadCraftInspect", { entities: false });
    assert.ok(plan.candidates.every(candidate => drawing.layers.some(layer => layer.name === candidate.previewLayer)));
    assert.ok(drawing.layers.every(layer => !layer.name.startsWith("PK_")));
    // Replay a center-only chat submission against the surveyed endpoints in the
    // old confirmation. The independent native layer coordinates are the oracle.
    const confirmed = latestParkingConfirmation(replay.history);
    if (confirmed?.entrances?.every(gate => "start" in gate) && confirmed.entrances.length) {
      const units = confirmed.metersPerUnit;
      const answer = await evaluate(`confirmGateCard(${JSON.stringify(confirmed)})`);
      assert.equal(answer.entrances.length, confirmed.entrances.length);
      for (const [i, {center, widthMeters, direction}] of answer.entrances.entries()) {
        const old = confirmed.entrances[i];
        assert.deepEqual(Object.keys(answer.entrances[i]).sort(), ["center", "direction", "widthMeters"]);
        assert.equal(direction, old.direction);
        assert(Math.hypot(...center.map((v, axis) => (v - (old.start[axis] + old.end[axis]) / 2) * units)) < .00001);
        assert(Math.abs(widthMeters - Math.hypot(old.start[0] - old.end[0], old.start[1] - old.end[1]) * units) < .00001);
      }
      const centered = await call("CadCraftParkingPreview", answer);
      assert.equal(centered.displayedInCad, true);
      await call("CadCraftParkingApply", { planId: centered.planId, candidateId: centered.recommendedId });
      const tips = confirmed.entrances.flatMap(gate => [gate.start, gate.end]);
      const belt = await detailPaths("_GREEN_BELT");
      for (const gate of confirmed.entrances) assertBeltBreak(belt, gate.start, gate.end, (confirmed.greenWidth ?? 3) / units, .002 / units);
      assertGateTips(await detailPaths("_CURB"), tips, .002 / units, "CURB");
      console.log("PASS Chrome CAD chat: center-only Drawing3 input, measured openings and curb shoulders agree");
    }
    assert.deepEqual(await readFile(path.join(root, replayPath)), replayDrawing);
    console.log("PASS Chrome CAD incident replay", JSON.stringify({
      inspected: inspected.entityCount, requested: plan.requestedTotal,
      candidates: plan.candidates.map(({ metrics }) => ({ total: metrics.total, evReady: metrics.evReady, shortfall: metrics.shortfall })),
    }));
    await evaluate("stopCadAgent()");
  }
  await evaluate("openParkingFixture()");
  assert.equal(await evaluate("cadCommand('entities',{layer:'P-EDGE',limit:5}).then(r=>r.count)"), 5);
  const original = await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)");
  await evaluate("document.getElementById('cadcraft-parking').click()");
  await until(() => evaluate("document.getElementById('cadcraft-parking-boundary')?.value === 'P-EDGE'"), "P-EDGE not picked as suggested boundary");
  const forms = await evaluate(`(() => {
    const set = (id, value) => { const field = document.getElementById('cadcraft-parking-' + id); field.value = value; field.dispatchEvent(new Event('input', {bubbles:true})); };
    set('scene', 'outdoor'); set('city','成都'); set('use', 'fleet'); set('project','new'); set('total','24');
    set('green-layer',''); set('accessible-anchor','135289.646,57406.914'); set('slope','1');
    return Object.fromEntries([...document.querySelectorAll('#cadcraft-parking-form input, #cadcraft-parking-form textarea')].map(node=>[node.id,node.placeholder]));
  })()`);
  assert.ok(forms["cadcraft-parking-entrances"] !== undefined, JSON.stringify(forms));
  await evaluate(`(() => {
    const get = id => document.getElementById('cadcraft-parking-' + id);
    get('form').requestSubmit();
  })()`);
  const missing = await until(() => evaluate("document.getElementById('cadcraft-parking-status').textContent.match(/出入口/)?.[0]"), "Missing gate was not identified");
  assert.match(missing, /出入口/);
  const applyState = "document.getElementById('cadcraft-parking-apply')";
  await evaluate(`(() => {
    const get = id => document.getElementById('cadcraft-parking-' + id);
    get('entrances').value = ${JSON.stringify("135289.646,57401.914  10 m  双向\n135395.646,57401.914  10 m  双向")};
    get('entrances').dispatchEvent(new Event('input',{bubbles:true}));
    get('form').requestSubmit();
  })()`);
  const preview = await until(() => evaluate(`(() => { const text = document.getElementById('cadcraft-parking-status').textContent;
    return (!${applyState}.hidden && !${applyState}.disabled) ? 'ready' : /没有可|未找到|失败|无有效|无法|输入格式|无障碍/.test(text) && text; })()`), "No parking preview", 85_000);
  assert.equal(preview, "ready");
  assert.match(await evaluate("document.getElementById('cadcraft-parking-rule-heading').textContent"), /全国通用/);
  const compared = "[...document.querySelectorAll('#cadcraft-parking-compare button')]";
  const previewLayers = "cadCommand('layer',{}).then(r=>r.layers.filter(l=>l.name.startsWith('PP_')).map(({name,on,locked,plot})=>({name,on,locked,plot})))";
  const countChoices = await evaluate(`${compared}.length`);
  const staged = await evaluate(previewLayers);
  assert(countChoices > 1, "The fixture should produce multiple comparable layouts");
  assert.equal(staged.length, countChoices, "Each candidate should occupy one native CAD layer");
  assert(staged.every(layer => layer.locked && !layer.plot), "Preview layers are locked and non-plotting");
  assert.equal(staged.filter(layer => layer.on).length, 1, "Only the current candidate is visible");
  assert(await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)") > original);
  const activeChoice = await evaluate(`${compared}.findIndex(button => button.getAttribute('aria-pressed') === 'true')`);
  const switchTo = (activeChoice + 1) % countChoices;
  await evaluate(`${compared}[${switchTo}].click()`);
  await until(() => evaluate(`${compared}[${switchTo}].getAttribute('aria-pressed') === 'true'`), "Preview option failed to switch");
  const switched = await evaluate(previewLayers);
  assert.equal(switched.filter(layer => layer.on).length, 1);
  assert.match(switched.find(layer => layer.on).name, new RegExp(`_${switchTo + 1}$`));
  await evaluate(`${applyState}.click()`);
  await until(() => evaluate("document.getElementById('cadcraft-parking-status').textContent.match(/已应用/)?.[0]"), "Parking application not reported");
  assert.deepEqual(await evaluate(previewLayers), [], "Application must remove all temporary candidate layers");
  const observed = await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)");
  assert(observed > original);
  assert.equal(await evaluate("cadRequest('ui.inspect').then(r=>r.session.selection.length)"), 0, "Applied layers should display without bulk selection highlight");
  await evaluate(`(() => {
    document.getElementById('cadcraft-save').click();
    document.getElementById('cadcraft-save-path').value = 'result.dxf';
    document.getElementById('cadcraft-save-form').requestSubmit();
  })()`);
  await until(() => exported?.path === "result.dxf" && exported.data, "Applied plan could not be exported");
  await until(() => evaluate("document.getElementById('cadcraft-status').textContent.includes('已保存')"), "DXF export not reported");
  await evaluate("cadCommand('undo',{})");
  assert.equal(await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)"), original);
  await evaluate("openParkingFixture('result.dxf')");
  assert.equal(await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)"), observed);
  assert.deepEqual(await evaluate(previewLayers), [], "Final DXF should not contain any candidate layer");
  assert(await evaluate("cadRequest('drawing.inspect',{entities:false}).then(r=>r.layers.some(layer=>layer.name.startsWith('PK_')))"));
  console.log(`PASS Chrome/CADCraft WASM: true boundary, missing entrance, national fallback, separate candidate layers, switched and committed all-detail output with ${observed - original} imported entities, DXF export/reopen and one undo`);

  await evaluate("openParkingFixture('skewed.dxf')");
  await until(() => evaluate("document.getElementById('cadcraft-parking-boundary')?.value === 'P-EDGE'"), "Skewed boundary not identified");
  await evaluate(`(() => {
    const get = id => document.getElementById('cadcraft-parking-' + id);
    const set = (id, value) => { get(id).value = value; get(id).dispatchEvent(new Event('input', {bubbles:true})); };
    set('total','36'); set('accessible-anchor','6,35'); set('slope','1');
    set('gate-count','2'); set('gate-width','12'); get('gate-pick').click();
  })()`);
  await until(() => evaluate("!document.getElementById('cadcraft-parking-gate-canvas').hidden"), "Visual entrance picker did not start");
  const gateCenters = [[0, 36], [37.625, 93.5]];
  for (const center of gateCenters) {
    const [x, y] = await evaluate(`(async () => {
      const { parkingCadProjection } = await import('/parking-cad-picker.js');
      const cad = await cadRequest('ui.inspect');
      const view = await cadCommand('view.get', {});
      const [x, y] = parkingCadProjection({ view: {...cad.view, ...view}, canvasRect: cad.canvasRect }).project(${JSON.stringify(center)});
      const area = document.getElementById('cadcraft-stage').getBoundingClientRect();
      return [area.left + x, area.top + y];
    })()`);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  await until(() => evaluate("document.getElementById('cadcraft-parking-gate-canvas').hidden"), "Visual entrance picker did not finish after two clicks");
  const picked = await evaluate("import('/cadcraft-parking.js').then(({parseEntrances})=>parseEntrances(document.getElementById('cadcraft-parking-entrances').value))");
  assert.equal(picked.length, gateCenters.length);
  for (const [index, gate] of picked.entries()) {
    const { center, widthMeters, direction } = gate, [x, y] = gateCenters[index];
    assert.deepEqual(Object.keys(gate).sort(), ["center", "direction", "widthMeters"]);
    assert.equal(direction, "both");
    assert.equal(widthMeters, 12);
    assert(Math.hypot(center[0] - x, center[1] - y) < 0.5, "Click should snap to the intended boundary location");
  }
  assert.equal(await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)"), 5, "Point picking must preserve the input drawing");
  await evaluate("document.getElementById('cadcraft-parking-form').requestSubmit()");
  const skewedPreview = await until(() => evaluate(`(() => {
    const text = document.getElementById('cadcraft-parking-status').textContent;
    return (!${applyState}.hidden && !${applyState}.disabled) ? 'ready' : /没有可|未找到|失败|无有效|无法|输入格式|无障碍/.test(text) && text;
  })()`), "Skewed site did not yield a checked parking plan");
  assert.equal(skewedPreview, "ready");
  await evaluate(`${applyState}.click()`);
  await until(() => evaluate("document.getElementById('cadcraft-parking-status').textContent.includes('已应用')"), "Skewed site application not reported");
  const skewed = await evaluate("cadRequest('drawing.inspect',{entities:false}).then(r=>r.layers.filter(layer => layer.name.startsWith('PK_')).map(layer=>layer.name))");
  assert(skewed.some(name => name.endsWith("_ROAD")));
  assert(skewed.some(name => name.endsWith("_STALL")));
  const belt = await detailPaths("_GREEN_BELT");
  for (const [i, { center, widthMeters }] of picked.entries()) {
    const [dx, dy] = i === 0 ? [0, 1] : [85, -20];
    const half = widthMeters / (2 * Math.hypot(dx, dy));
    const tips = [-1, 1].map(sign => [center[0] + sign * half * dx, center[1] + sign * half * dy]);
    assertBeltBreak(belt, tips[0], tips[1], 3, .002);
  }
  assert(!skewed.some(name => name.endsWith("_TURN")), "Independent engineering envelopes would reproduce the overdraw");
  await evaluate("startCadAgent()");
  const missingInputs = await evaluate("runCadAgent({kind:'parkingPreview',options:{scene:'outdoor',project:'new',use:'public'}})");
  assert.equal(missingInputs.status, "needs_input");
  assert(missingInputs.missing.some(value => value.includes("出入口")));
  const invalidPlan = await evaluate("runCadAgent({kind:'parkingApply',planId:'previous-plan',candidateId:'old-candidate'})");
  assert.equal(invalidPlan.status, "needs_preview");
  const countBeforeEdit = await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)");
  await evaluate("cadCommand('line',{points:[[3,3],[4,4]]})");
  const vertices = Array.from({length:78}, (_, index) => [index, index % 2]);
  const edit = JSON.stringify({kind:"edit",edit:{operation:"pline",vertices}});
  const outdated = await evaluate(`runCadAgent(${edit})`);
  assert.equal(outdated.status, "needs_inspect");
  assert.equal(await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)"), countBeforeEdit + 1);
  await evaluate("runCadAgent({kind:'inspect',entities:false,limit:1})");
  await evaluate(`runCadAgent(${edit})`);
  assert.equal(await evaluate("cadCommand('entities',{limit:1}).then(r=>r.count)"), countBeforeEdit + 2);
  const firstExport = await evaluate("runCadAgent({kind:'export',path:'agent-result.dxf'})");
  const secondExport = await evaluate("runCadAgent({kind:'export',path:'agent-result.dxf'})");
  assert.equal(firstExport.path, "agent-result.dxf");
  assert.equal(secondExport.path, "agent-result-2.dxf");
  await evaluate("stopCadAgent()");
  console.log("PASS Chrome/CADCraft agent: missing inputs, stale preview, stale revision recovery, 78 vertices and collision-safe DXF export");
  if (process.env.CCAGENT_PARKING_SCREENSHOT) {
    await evaluate("document.getElementById('cadcraft-parking-close').click()");
    await delay(250);
    const screenshot = await cdp("Page.captureScreenshot", { format: "png" });
    await writeFile(process.env.CCAGENT_PARKING_SCREENSHOT, Buffer.from(screenshot.data, "base64"));
  }
  console.log("PASS Chrome/CADCraft WASM: circular entrance picking, snapped gate width and center, and checked parking on skewed site");
} finally {
  try { if (socket?.readyState === WebSocket.OPEN) { socket.send(JSON.stringify({ id: ++nextId, method: "Browser.close" })); socket.close(); } }
  finally { if (browser.exitCode === null) { await Promise.race([once(browser, "exit"), delay(3_000)]); if (browser.exitCode === null) browser.kill(); } server.close(); }
}
