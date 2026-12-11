import { parkingCandidateDxf } from "./parking-cad-io.js";

const upper = value => String(value).toUpperCase();

async function listLayers(execute, guard) {
  await guard();
  const result = await execute("layer", {});
  if (!Array.isArray(result?.layers)) throw new Error("无法读取当前 CAD 图层。");
  return new Map(result.layers.map(layer => [upper(layer.name), layer]));
}

// Close a group before rolling it back. An empty group must never undo a prior CAD operation.
async function groupEdits(execute, guard, edit) {
  await guard();
  const { value: control } = await execute("getvar", { name: "UNDOCTL" });
  if (!Number.isInteger(control) || !(control & 1) || (control & 8)) {
    throw new Error("请启用 CAD 撤销并结束正在进行的撤销编组，再处理停车预览图层。");
  }
  await guard();
  await execute("undo", { mode: "begin" });
  let changed = false;
  try {
    const change = async (command, args) => {
      await guard();
      const result = await execute(command, args);
      changed = true;
      return result;
    };
    const result = await edit(change);
    await guard();
    await execute("undo", { mode: "end" });
    return result;
  } catch (error) {
    try {
      await guard();
      await execute("undo", { mode: "end" });
      if (changed) {
        await guard();
        await execute("undo", {});
      }
    } catch (rollback) {
      throw new Error("停车图层操作中断，请在原图纸中检查停车预览图层。", { cause: rollback });
    }
    throw error;
  }
}

function ownedLayer(layers, state, candidate, allowMissing = false) {
  const layer = layers.get(upper(candidate.layer));
  if (!layer && allowMissing) return undefined;
  if (layer?.description !== state.owner) throw new Error(`停车预览图层 ${candidate.layer} 已被修改，请检查后重新生成。`);
  return layer;
}

export async function createParkingPreviewLayers(execute, planId, candidates, selectedId, guard = () => {}, replace) {
  const dxf = parkingCandidateDxf(planId, candidates);
  if (selectedId != null && !dxf.candidates.some(candidate => candidate.id === selectedId) || dxf.candidates.some(candidate => !candidate.count)) {
    throw new Error("请提供有可绘制图元的停车预览方案。");
  }
  const existing = await listLayers(execute, guard);
  const removal = replace ? await previewRemovals(execute, replace, existing, guard) : [];
  const owned = new Set(removal.map(({ layer }) => upper(layer.name)));
  if (dxf.layers.some(layer => existing.has(layer) && !owned.has(layer))) throw new Error("停车预览图层名称已存在，请重新生成方案。");

  return groupEdits(execute, guard, async change => {
    await removePreviewLayers(change, removal);
    const imported = await change("import", { name: "parking-preview.dxf", data: dxf.data, at: [0, 0], scale: 1 });
    const handles = new Set((imported?.handles ?? []).map(upper));
    if (imported?.imported !== dxf.count || handles.size !== dxf.count) throw new Error("停车预览的导入图元数与预期不一致。");
    for (const candidate of dxf.candidates) {
      await change("layer.set", { name: candidate.layer, on: candidate.id === selectedId, locked: true, plot: false, description: dxf.owner });
    }
    const state = { owner: dxf.owner, candidates: dxf.candidates, selectedId, handles };
    const actual = await listLayers(execute, guard);
    for (const candidate of state.candidates) {
      const layer = ownedLayer(actual, state, candidate);
      if (layer.on !== (candidate.id === selectedId) || !layer.locked || layer.plot) throw new Error("CAD 未正确设置停车预览图层。");
    }
    await guard();
    await execute("select", { clear: true });
    return state;
  });
}

export async function selectParkingPreviewLayer(execute, state, selectedId, guard = () => {}) {
  const selected = state.candidates.find(candidate => candidate.id === selectedId);
  if (selectedId != null && !selected) throw new Error("请从停车预览中选择有效的方案。");
  if (selectedId === state.selectedId) return state;
  const existing = await listLayers(execute, guard);
  const changes = state.candidates.filter(candidate => ownedLayer(existing, state, candidate).on !== (candidate.id === selectedId));
  if (changes.length) await groupEdits(execute, guard, async change => {
    for (const candidate of changes) await change("layer.set", { name: candidate.layer, on: candidate.id === selectedId });
  });
  return { ...state, selectedId };
}

async function previewRemovals(execute, state, existing, guard) {
  const removal = [];
  for (const candidate of state.candidates) {
    const layer = ownedLayer(existing, state, candidate, true);
    if (!layer) continue;
    if (layer.current) throw new Error(`请切换当前图层后再移除停车预览图层 ${candidate.layer}。`);
    const handles = new Set();
    let expected;
    do {
      await guard();
      const page = await execute("entities", { layer: layer.name, offset: handles.size, limit: 500 });
      if (!Array.isArray(page?.entities) || !Number.isInteger(page.count) || page.count < 0 || page.count > candidate.count ||
        expected !== undefined && page.count !== expected || page.count > handles.size && page.entities.length === 0) {
        throw new Error(`停车预览图层 ${layer.name} 已改变，请检查该图层。`);
      }
      expected = page.count;
      for (const entity of page.entities) {
        const handle = upper(entity.handle);
        if (!state.handles.has(handle) || handles.has(handle)) throw new Error(`停车预览图层 ${layer.name} 包含未经确认的图元。`);
        handles.add(handle);
      }
    } while (handles.size < expected);
    removal.push({ layer, handles: [...handles] });
  }
  return removal;
}

async function removePreviewLayers(change, removal) {
  for (const { layer, handles } of removal) {
    if (layer.locked) await change("layer.set", { name: layer.name, locked: false });
    for (let i = 0; i < handles.length; i += 500) {
      const batch = handles.slice(i, i + 500);
      const result = await change("erase", { handles: batch });
      if (result?.erased !== batch.length) throw new Error(`无法完整移除停车预览图层 ${layer.name} 上的图元。`);
    }
    await change("layer.delete", { name: layer.name });
  }
}

export async function deleteParkingPreviewLayers(execute, state, guard = () => {}) {
  const existing = await listLayers(execute, guard);
  const removal = await previewRemovals(execute, state, existing, guard);
  if (!removal.length) return;
  await groupEdits(execute, guard, async change => {
    await removePreviewLayers(change, removal);
    const remaining = await listLayers(execute, guard);
    if (removal.some(({ layer }) => remaining.has(upper(layer.name)))) throw new Error("停车预览图层未完整移除。");
  });
}
