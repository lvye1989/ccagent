import highsLoader, { type Highs, type InitOptions } from "highs";

declare const __CCAGENT_HIGHS_WASM__: string;

let highsPromise: Promise<Highs> | undefined;

export function getHighs(): Promise<Highs> {
  // The package shares CommonJS declarations with its callable ESM loader.
  const loadHighs = highsLoader as unknown as (options?: InitOptions & {
    instantiateWasm?: (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) => void;
  }) => Promise<Highs>;
  highsPromise ??= loadHighs(typeof __CCAGENT_HIGHS_WASM__ === "string"
    ? {
      // The installed Emscripten loader delegates to this hook before looking for an asset on disk.
      instantiateWasm(imports, receive) {
        const module = new WebAssembly.Module(Buffer.from(__CCAGENT_HIGHS_WASM__, "base64"));
        receive(new WebAssembly.Instance(module, imports));
      },
    }
    : undefined).catch(error => {
    highsPromise = undefined;
    throw error;
  });
  return highsPromise;
}
