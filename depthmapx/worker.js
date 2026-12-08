import { analyzeNetwork } from "./engine.js";
import { analyzeVisibility } from "./visibility.js";
import { analyzeAxial, analyzeConvex } from "./graph-modes.js";
import { analyzeIsovist } from "./isovist.js";
import { analysisDxf } from "./dxf.js";

const analyzers = new Map([
  ["segments", analyzeNetwork], ["visibility", analyzeVisibility], ["axial", analyzeAxial],
  ["convex", analyzeConvex], ["isovist", analyzeIsovist],
]);

self.addEventListener("message", ({ data: { kind, input } }) => {
  try {
    const progress = update => self.postMessage({ progress: update });
    const analyze = analyzers.get(kind);
    if (!analyze && kind !== "dxf") throw new Error("未知的空间句法分析方法。");
    const result = kind === "dxf" ? analysisDxf(input.data, input.result, input.radius, input.metric)
      : analyze(input, progress);
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
