import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = "0.21.0";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function verifiedArchive(name, checksum) {
  const cache = path.join(root, ".tmp", "cadcraft", name);
  const present = await readFile(cache).catch(() => null);
  if (present && hash(present) === checksum) return cache;
  console.log(`Downloading ${name}…`);
  const response = await fetch(`https://github.com/storytold/cadcraft/releases/download/v${version}/${name}`, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`CADCraft download failed (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== checksum) throw new Error(`CADCraft archive checksum mismatch: ${name}`);
  await mkdir(path.dirname(cache), { recursive: true });
  await writeFile(cache, bytes);
  return cache;
}

async function extract(archive, entry, destination) {
  const bytes = process.platform === "win32"
    ? execFileSync("tar.exe", ["-xOf", archive, entry], { maxBuffer: 96 * 1024 * 1024 })
    : execFileSync("unzip", ["-p", archive, entry], { maxBuffer: 96 * 1024 * 1024 });
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, bytes);
}

const web = await verifiedArchive(`cadcraft-web-${version}.zip`, "196dcb94489b088079790378ee331765d7abf4738da262563ceb08019b408ee3");
const files = [
  "index.html", "LICENSE-APACHE", "LICENSE-MIT", "NOTICE", "ATTRIBUTION.md",
  "cadcraft-web-ec8c5d445912783.js", "cadcraft-web-ec8c5d445912783_bg.wasm",
  "snippets/eframe-d31a8450ea12dfc1/inline0.js",
];
const target = path.join(root, "dist", "cadcraft");
for (const file of files) {
  await extract(web, `cadcraft-web-${version}/${file}`, path.join(target, file));
}

const nativeChecksums = {
  arm64: "54dc4c247cf8ea7dbccdbd5c454bd699a053961bcc6f9a5bad4de9f9a8a2ce6a",
  x64: "643844ba39f53e830cc950a31be0219b1768fd9ef250964ce0d417115be79ef2",
};
if (process.platform === "win32" && Object.hasOwn(nativeChecksums, process.arch)) {
  const zip = await verifiedArchive(`cadcraft-${version}-windows-${process.arch}-portable.zip`, nativeChecksums[process.arch]);
  const entries = execFileSync("tar.exe", ["-tf", zip], { encoding: "utf8" }).split(/\r?\n/);
  const entry = entries.find(name => /^(?:[\w.-]+\/)*cadcraft-cli\.exe$/i.test(name));
  if (!entry) throw new Error("CADCraft portable archive does not contain cadcraft-cli.exe");
  const platform = path.join(target, "native", process.arch);
  await extract(zip, entry, path.join(platform, "cadcraft-cli.exe"));
  for (const notice of entries.filter(name => /\/(?:ATTRIBUTION\.md|NOTICE|LICENSE-(?:MIT|APACHE)|OFL-[\w.-]+\.txt)$/.test(name))) {
    await extract(zip, notice, path.join(platform, path.posix.basename(notice)));
  }
}
