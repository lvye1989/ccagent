import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export function webFingerprint(root: string) {
  const hash = createHash("sha256");
  for (const file of ["app.js", "index.html", "energy.js", "energy-database.js", "energy-study.js",
    "energy-heat-source.js", "energy-portfolio-review.js", "energy-library.js", "energy-feedback.js", "energy-rsi.js", "energy-learning.js", "energy-measures.js", "energy.css"]) {
    hash.update(file).update(readFileSync(path.join(root, file)));
  }
  return hash.digest("hex").slice(0, 16);
}

declare const __ENERGY_BUILD__: { revision: string; time: string; assets: string } | undefined;
export function webBuild(root: string) {
  if (typeof __ENERGY_BUILD__ === "undefined") return undefined;
  try { return { ...__ENERGY_BUILD__, matched: webFingerprint(root) === __ENERGY_BUILD__.assets }; }
  catch { return { ...__ENERGY_BUILD__, matched: false }; }
}
