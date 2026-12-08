import { defineConfig } from "tsup";

export default defineConfig({
  entry: { "parking-worker": "src/cad/parking_mode/worker.ts" },
  outDir: "dist",
  format: ["esm"],
  platform: "browser",
  target: "es2022",
  bundle: true,
  noExternal: [/.*/],
  splitting: false,
  clean: false,
});
