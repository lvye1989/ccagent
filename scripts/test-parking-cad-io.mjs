import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { joinParkingPaths, parkingCadPath, parkingLayerSuggestions, parkingPlanDxf, parkingCandidateDxf } from "../web/parking-cad-io.js";
import { parseParkingRanges, resolveParkingEntranceRanges, resolveParkingGates, toCenterGate } from "../web/parking-gate-input.js";
import { createParkingPreviewLayers, selectParkingPreviewLayer, deleteParkingPreviewLayers } from "../web/parking-cad-layers.js";

const root = path.join(import.meta.dirname, "..");
const drawing = path.join(root, "parking-layout", "parking-305x430m.dxf");
const cli = path.join(root, "dist", "cadcraft", "native", process.arch, "cadcraft-cli.exe");
const planId = "612e7cf6-4b1c-42b1-b958-bbeec412ffc3";
const alternative = [
  { id: "first", features: [{ kind: "stall", polygon: [[0, 0], [2, 0], [2, 4], [0, 4]] }] },
  { id: "second", features: [{ kind: "road", polygon: [[0, 0], [2, 0], [2, 4], [0, 4]] }] },
];

test("rebuilds a closed boundary assembled from CAD lines and rejects forks", () => {
  const lines = [[[0, 0], [20, 0]], [[20, 10], [20.001, 0]], [[0, 10], [0, 0]], [[20, 10], [0, 10]]]
    .map((points, index) => ({ points, handle: String(index + 1) }));
  assert.equal(joinParkingPaths(lines, 0.005)[0].points.length, 4);
  assert.throws(() => joinParkingPaths(lines.slice(1), 0.005), /断口/);
  assert.throws(() => joinParkingPaths([...lines, { points: [[20, 10], [25, 10]] }], 0.005), /分叉/);
  assert.equal(joinParkingPaths(lines.slice(0, 2), 0.005, { open: true })[0].closed, false);
  assert.deepEqual(parkingLayerSuggestions(["P-EDGE", "P-GREEN", "Other"]), { boundaryLayer: "P-EDGE", greenLayer: "P-GREEN" });
});

test("a center on a rotated drawing yields two jambs half its metric clear width away", () => {
  const boundary = [[12000, 8000], [24000, 24000], [8000, 36000], [-4000, 20000]];
  const gate = { center: [18000, 16000], widthMeters: 6, direction: "entry" };
  const [aperture] = resolveParkingGates([gate], boundary, .001);
  assert.deepEqual(aperture, { start: [16200, 13600], end: [19800, 18400], direction: "entry" });
  assert.deepEqual(toCenterGate(aperture, .001), gate);
  assert.throws(() => resolveParkingGates([aperture, gate], boundary, .001), /重叠/);
  assert.throws(() => resolveParkingGates([{ ...gate, center: [18000, 17000] }], boundary, .001), /边界/);
  assert.throws(() => resolveParkingGates([{ ...gate, widthMeters: 55 }], boundary, .001), /净宽/);
});

test("resolve approved opening intervals on a single boundary edge", () => {
  const boundary = [[0, 0], [40, 0], [40, 40], [0, 40]];
  const [range] = parseParkingRanges("10,0.01 → 35,0  7 米  仅进");
  assert.deepEqual(resolveParkingEntranceRanges([range], boundary, 1), [{ start: [10, 0], end: [35, 0], widthMeters: 7, direction: "entry" }]);
  assert.throws(() => resolveParkingEntranceRanges([{ ...range, end: [40, 15] }], boundary, 1), /边界/);
  assert.throws(() => resolveParkingEntranceRanges([{ ...range, start: [32, 0] }], boundary, 1), /净宽/);
});

test("DXF separates formal detail layers by floor while candidate layers stay single", () => {
  const features = [-1, -2].map(floor => ({ ...alternative[0].features[0], floor, vehicle: "small" }));
  const dxf = parkingPlanDxf(planId, features);
  assert.deepEqual(dxf.layers.sort(), [
    "PK_612E7CF64B1C_B1_STALL", "PK_612E7CF64B1C_B1_STALL_CODE", "PK_612E7CF64B1C_B2_STALL", "PK_612E7CF64B1C_B2_STALL_CODE",
  ]);
  assert.match(atob(dxf.data), /B1-P001/);
  assert.match(atob(dxf.data), /B2-P001/);
  assert.equal(parkingCandidateDxf(planId, [{ id: "one", features }]).layers.length, 1);
});

test("bulk DXF numbers retained bays while omitting their existing geometry and sharing new edges", () => {
  const dxf = parkingPlanDxf(planId, [
    { kind: "stall", polygon: [[100, 50], [102, 50], [102, 55], [100, 55]] },
    { kind: "stall", polygon: [[102, 50], [104, 50], [104, 55], [102, 55]] },
    { kind: "fixed", retained: true, polygon: [[104, 50], [106, 50], [106, 55], [104, 55]] },
  ]);
  assert.equal(dxf.count, 10);
  assert.deepEqual(dxf.layers, ["PK_612E7CF64B1C_STALL_CODE", "PK_612E7CF64B1C_STALL"]);
  const text = atob(dxf.data);
  assert.doesNotMatch(text, /\n106\n/);
  assert.match(text, /\n105\n20\n52\.5\n30\n0\n40\n0\.44\n1\nP003\n/);
});

test("road DXF preserves the boundary of an inner island", () => {
  const dxf = parkingPlanDxf(planId, [{ kind: "road", polygon: [[0, 0], [10, 0], [10, 10], [0, 10]],
    holes: [[[2, 2], [2, 8], [8, 8], [8, 2]]] }]);
  assert.equal(dxf.count, 8);
  assert.deepEqual(dxf.layers, ["PK_612E7CF64B1C_ROAD"]);
  assert.match(atob(dxf.data), /10\n2\n20\n2\n30\n0\n11\n2\n21\n8/);
});

test("walking links are omitted even from older candidates, while the accessible transfer strip is plotted", () => {
  const strip = { kind: "accessible", polygon: [[1, 1], [2, 1], [2, 5], [1, 5]] };
  const link = { kind: "pedestrian", polygon: [[77, 77], [88, 77], [88, 79], [77, 79]] };
  for (const output of [parkingPlanDxf(planId, [strip, link]), parkingCandidateDxf(planId, [{ id: "a", features: [strip, link] }])]) {
    assert.equal(output.count, 4);
    assert.doesNotMatch(atob(output.data), /_WALK|\n77\n/);
  }
  assert.match(parkingPlanDxf(planId, [strip, link]).layers[0], /_ACCESS$/);
});

test("a planting bed exports as one closed measurable CAD polyline on its own detail layer", () => {
  const green = { kind: "green", polygon: [[0, 0], [8, 0], [8, 2], [0, 2]] };
  for (const output of [parkingPlanDxf(planId, [green]), parkingCandidateDxf(planId, [{ id: "p", features: [green] }])]) {
    assert.equal(output.count, 1);
    const text = atob(output.data);
    assert.match(text, /\nPOLYLINE\n/);
    assert.match(text, /70\n1\n0\nVERTEX\n/);
    assert.equal(text.match(/\nVERTEX\n/g).length, 4);
    assert.equal(output.layers.length, 1);
  }
});

test("a perimeter belt exports its outer edge and interior void as closed contours on one dedicated detail layer", () => {
  const belt = { kind: "green", plantingForm: "perimeter", polygon: [[0, 0], [30, 0], [30, 20], [0, 20]],
    holes: [[[3, 3], [3, 17], [27, 17], [27, 3]]] };
  const detail = parkingPlanDxf(planId, [belt]);
  assert.deepEqual(detail.layers, ["PK_612E7CF64B1C_GREEN_BELT"]);
  const preview = parkingCandidateDxf(planId, [{ id: "p", features: [belt] }]);
  for (const result of [detail, preview]) {
    const text = atob(result.data);
    assert.equal(result.count, 2);
    assert.equal(result.layers.length, 1);
    assert.equal(text.match(/\nPOLYLINE\n/g)?.length, 2);
    assert.equal(text.match(/70\n1\n0\nVERTEX\n/g)?.length, 2);
  }
});

test("preview DXF uses one CAD layer per alternative even when geometries coincide", () => {
  const dxf = parkingCandidateDxf(planId, alternative);
  assert.equal(dxf.count, 9);
  assert.deepEqual(dxf.layers, ["PP_612E7CF64B1C42B1B958BBEEC412FFC3_1", "PP_612E7CF64B1C42B1B958BBEEC412FFC3_2"]);
  assert.deepEqual(dxf.candidates.map(({ id, count }) => [id, count]), [["first", 5], ["second", 4]]);
  assert.match(atob(dxf.data), /PP_612E7CF64B1C42B1B958BBEEC412FFC3_2\n62\n4\n10/);
});

test("gate and internal returns remain native arcs in one preview layer and separate detail layers", { skip: !existsSync(cli) }, async () => {
  const features = [{ id: "gate-curb", kind: "curb", polygon: [],
    strokes: [{ center: [10014, 20008], radius: 4, startAngle: 270, endAngle: 0 }] },
    { id: "gate-mark", kind: "marking", polygon: [], strokes: [{ from: [10018, 20003], to: [10018, 20006] }] },
    { id: "junction", kind: "curb", curbRole: "junction", polygon: [],
      strokes: [{ center: [10022, 20015], radius: 2, startAngle: 90, endAngle: 180 }] }];
  const preview = parkingCandidateDxf(planId, [{ id: "candidate-A", features }]);
  const applied = parkingPlanDxf(planId, features);
  assert.equal(preview.layers.length, 1);
  assert.deepEqual(applied.layers.map(layer => layer.slice("PK_612E7CF64B1C_".length)), ["CURB", "MARK", "INT_CURB"]);
  const client = new Client({ name: "parking-arc-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: cli, args: ["mcp"] }));
  try {
    const execute = async (command, params) => {
      const result = await client.callTool({ name: "execute", arguments: { command, params } });
      assert(!result.isError, result.content[0]?.text);
      return JSON.parse(result.content[0].text);
    };
    for (const payload of [preview, applied]) {
      const imported = await execute("import", { name: "parking-gate.dxf", data: payload.data, at: [0, 0], scale: 1 });
      assert.equal(imported.imported, 3);
      const { entities } = await execute("entities", { layer: payload.layers[0], limit: 10 });
      const arc = entities.find(entity => entity.geometry.type.toLowerCase() === "arc")?.geometry;
      assert(arc);
      assert.equal(arc.radius, 4);
      assert.equal(arc.center.x, 10014);
      assert.equal(arc.center.y, 20008);
      const inner = await execute("entities", { layer: payload.layers.at(-1), limit: 10 });
      assert(inner.entities.some(entity => entity.geometry.type.toLowerCase() === "arc" && entity.geometry.radius === 2));
    }
  } finally { await client.close(); }
});

test("CAD bay codes and specialty notes have separate layers and spatially separated text in rotated drawing units", () => {
  const angle = Math.PI / 6, point = ([x, y]) => [
    30000 + 1000 * (x * Math.cos(angle) - y * Math.sin(angle)), 10000 + 1000 * (x * Math.sin(angle) + y * Math.cos(angle)),
  ];
  const polygon = offset => [[-2.5, -1.25], [2.5, -1.25], [2.5, 1.25], [-2.5, 1.25]].map(([x, y]) => point([x + offset, y]));
  const features = [
    { kind: "evReady", vehicle: "small", charging: "ready", accessible: true, polygon: polygon(0) },
    { kind: "accessible", polygon: polygon(5) }, // transfer strip
    { kind: "ev", vehicle: "small", charging: "installed", polygon: polygon(10) },
    { kind: "stall", vehicle: "small", polygon: polygon(15) },
    { kind: "evFast", vehicle: "small", retained: true, charging: "fast", polygon: polygon(20) },
  ];
  const applied = parkingPlanDxf(planId, features);
  assert(applied.layers.includes("PK_612E7CF64B1C_STALL_CODE"));
  const preview = parkingCandidateDxf(planId, [{ id: "a", features }, { id: "b", features }]);
  assert.equal(preview.layers.length, 2);
  const texts = data => [...atob(data).matchAll(/0\nTEXT\n8\n([^\n]+)\n(?:62\n\d+\n)?10\n([^\n]+)\n20\n([^\n]+)\n30\n0\n40\n([^\n]+)\n1\n([^\n]+)\n50\n([^\n]+)\n/g)]
    .map(([, layer, x, y, height, text, theta]) => ({ layer, x: +x, y: +y, height: +height, text, theta: +theta }));
  const detail = texts(applied.data);
  const codes = detail.filter(label => label.layer.endsWith("_STALL_CODE"));
  const notes = detail.filter(label => label.layer.endsWith("_LABEL"));
  assert.deepEqual(codes.map(label => label.text), ["P001", "P002", "P003", "P004"]);
  assert.deepEqual(notes.map(label => label.text), ["EV-READY / A", "EV", "EV-FAST"]);
  assert(detail.every(({ height, theta }) => height > 200 && height < 600 && theta === 30));
  assert(codes[0].x < 30000 && codes[0].y > 10000);
  assert(notes[0].x > 30000 && notes[0].y < 10000);
  assert(Math.hypot(codes[0].x - notes[0].x, codes[0].y - notes[0].y) > (codes[0].height + notes[0].height) / 2);
  assert.deepEqual(texts(preview.data).filter(label => label.layer === preview.layers[1]).map(label => label.text),
    ["P001", "EV-READY / A", "P002", "EV", "P003", "P004", "EV-FAST"]);
  if (existsSync(cli) && existsSync(drawing)) {
    const response = execFileSync(cli, ["run", drawing, "--cmd", `import ${JSON.stringify({ name: "parking-labels.dxf", data: applied.data, at: [0, 0], scale: 1 })}`,
      "--cmd", 'entities {"layer":"PK_612E7CF64B1C_STALL_CODE","limit":8}'], { encoding: "utf8", windowsHide: true });
    const info = JSON.parse(response.trim().split(/\r?\n/).at(-1));
    assert.equal(info.count, 4);
    assert(info.entities.every(entity => entity.geometry.type.toLowerCase() === "text"));
    assert(JSON.stringify(info.entities).includes("P004"));
  }
});

test("an irregular retained bay has its code inside the footprint without redrawing the original outline", () => {
  const output = parkingPlanDxf(planId, [{ kind: "fixed", retained: true,
    polygon: [[0, 0], [6, 0], [6, 1], [1, 1], [1, 6], [0, 6]] }]);
  assert.equal(output.count, 1);
  assert.deepEqual(output.layers, ["PK_612E7CF64B1C_STALL_CODE"]);
  const [match] = [...atob(output.data).matchAll(/0\nTEXT\n8\n[^\n]+\n10\n([^\n]+)\n20\n([^\n]+)\n30\n0\n40\n[^\n]+\n1\nP001\n/g)];
  assert(match);
  const [, x, y] = match.map(Number);
  assert((x > 0 && x < 6 && y > 0 && y < 1) || (x > 0 && x < 1 && y > 0 && y < 6));
});

test("real CADCraft previews switch visibility, reject unknown geometry and commit safely", { skip: !existsSync(cli) }, async () => {
  const client = new Client({ name: "parking-layer-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: cli, args: ["mcp"] }));
  try {
    const execute = async (command, params) => {
      const result = await client.callTool({ name: "execute", arguments: { command, params } });
      const reply = result.content[0]?.text;
      if (result.isError) throw new Error(reply);
      return JSON.parse(reply);
    };
    const original = await execute("line", { points: [[10, 0], [10, 4]] });
    let state = await createParkingPreviewLayers(execute, planId, alternative, "first");
    async function previews() {
      return (await execute("layer", {})).layers.filter(layer => layer.name.startsWith(state.owner));
    }
    assert.deepEqual((await previews()).map(layer => [layer.on, layer.locked, layer.plot]), [[true, true, false], [false, true, false]]);
    state = await selectParkingPreviewLayer(execute, state, "second");
    assert.deepEqual((await previews()).map(layer => layer.on), [false, true]);
    const cropped = [{ ...alternative[0], features: [{ ...alternative[0].features[0], polygon: [[50, 0], [52, 0], [52, 4], [50, 4]] }] }, alternative[1]];
    const earlierHandles = state.handles;
    state = await createParkingPreviewLayers(execute, planId, cropped, "second", undefined, state);
    assert.equal((await previews()).length, 2);
    assert.deepEqual((await previews()).map(layer => layer.on), [false, true]);
    assert([...state.handles].every(handle => !earlierHandles.has(handle)));

    const layer = state.candidates[0].layer;
    await execute("layer.set", { name: layer, locked: false, on: true });
    await execute("layer.current", { name: layer });
    const additional = await execute("line", { points: [[-20, 0], [-10, 0]] });
    await execute("layer.current", { name: "0" });
    await assert.rejects(deleteParkingPreviewLayers(execute, state), /已改变|未经确认/);
    assert.equal((await execute("entities", { layer })).count, 6);
    await execute("erase", { handles: additional.handles });

    await deleteParkingPreviewLayers(execute, state);
    assert.deepEqual(await previews(), []);
    const output = parkingPlanDxf(planId, alternative[1].features);
    const imported = await execute("import", { name: "parking-mode.dxf", data: output.data, at: [0, 0], scale: 1 });
    assert.equal(imported.imported, output.count);
    assert.deepEqual(output.layers, ["PK_612E7CF64B1C_ROAD"]);
    await execute("undo", {});
    const remaining = await execute("entities", { limit: 10 });
    assert.equal(remaining.count, 1);
    assert.equal(remaining.entities[0].handle, original.handles[0]);
    assert.deepEqual(await previews(), []);
  } finally { await client.close(); }
});

test("real CADCraft fixture retains georeferenced coordinates and supports one undo", {
  skip: !existsSync(cli) || !existsSync(drawing),
}, () => {
  assert.match(readFileSync(drawing, "utf8"), /\$INSUNITS\s+70\s+6/);
  const query = (layer) => `entities ${JSON.stringify({ layer, limit: 30 })}`;
  const run = (...commands) => execFileSync(cli, ["run", drawing, ...commands.flatMap(value => ["--cmd", value])],
    { encoding: "utf8", windowsHide: true }).trim().split(/\r?\n/).map(line => JSON.parse(line));
  const [before] = run(query("P-EDGE"));
  assert.equal(before.count, 5);
  const [ring] = joinParkingPaths(before.entities.map(entity => parkingCadPath(entity, 0.005)), 0.005);
  assert.equal(ring.points.length, 5);
  const [x, y] = ring.points[0];
  const output = parkingPlanDxf(planId, [{ kind: "stall", polygon: [[x, y], [x + 2.5, y], [x + 2.5, y + 5], [x, y + 5]] }]);
  const stalls = output.layers.find(layer => layer.endsWith("_STALL"));
  const [imported, drawn, , undone, original] = run(`import ${JSON.stringify({ name: "parking-mode.dxf", data: output.data, at: [0, 0], scale: 1 })}`,
    query(stalls), "undo {}", query(stalls), query("P-EDGE"));
  assert.equal(imported.imported, output.count);
  assert.equal(drawn.entities[0].geometry.a.x, x);
  assert.equal(drawn.entities[0].geometry.a.y, y);
  assert.equal(undone.count, 0);
  assert.equal(original.count, before.count);
});
