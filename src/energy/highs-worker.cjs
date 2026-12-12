const { parentPort, workerData } = require("node:worker_threads");

// The release bundle prepends the Emscripten CommonJS loader to this file.
// Source builds use the same loader and WASM from the installed dependency.
const loadHighs = workerData?.wasm ? module.exports : require("highs");
const options = workerData?.wasm ? {
  instantiateWasm(imports, receive) {
    const wasm = new WebAssembly.Module(Buffer.from(workerData.wasm, "base64"));
    receive(new WebAssembly.Instance(wasm, imports));
  },
} : undefined;

loadHighs(options).then(highs => {
  parentPort.on("message", ({ model, options }) => {
    parentPort.postMessage(highs.solve(model, options));
  });
});
