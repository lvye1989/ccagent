import { defineConfig } from "tsup";

export default defineConfig({
  entry: { "gis-ol": "scripts/gis-entry.js" },
  outDir: "dist",
  format: ["esm"],
  platform: "browser",
  target: "es2022",
  bundle: true,
  noExternal: [/.*/],
  splitting: false,
  sourcemap: false,
  minify: true,
  clean: false,
});
