import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const output = process.env.CCAGENT_MONITOR_FIX_DIR || path.dirname(fileURLToPath(import.meta.url));
const logs = path.join(output, "logs");
const stateFile = path.join(output, "collector-state.json");
const healthFile = path.join(output, "collector.json");
const reviewsFile = path.join(output, "reviews.json");
const todoFile = path.join(output, "TODO.md");
const home = process.env.CCAGENT_HOME || path.join(process.env.HOME || os.homedir(), ".ccagent");
const platformHome = process.env.CCAGENT_PLATFORM_HOME || home;
const desktopHomes = new Set([
  process.env.CCAGENT_DESKTOP_USER_DATA,
  process.env.APPDATA && path.join(process.env.APPDATA, "CCAGENT"),
].filter(Boolean));
const timeFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "medium",
});
const sessionName = /^[a-f0-9-]{36}\.jsonl$/i;
const maxLineBytes = 1024 * 1024;

function optional(read, fallback) {
  try { return read(); }
  catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function entries(directory) {
  return optional(() => fs.readdirSync(directory, { withFileTypes: true }), []);
}

function readJson(file, fallback) {
  return optional(() => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")), fallback);
}

function writeAtomic(file, content) {
  const temporary = file + ".tmp";
  fs.writeFileSync(temporary, content, "utf8");
  fs.renameSync(temporary, file);
}

function writeJson(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2) + "\n");
}

function logSources() {
  const roots = new Set([home]);
  const accounts = path.join(platformHome, "accounts");
  for (const account of entries(accounts)) {
    if (account.isDirectory() && /^[a-f0-9]{32}$/.test(account.name)) {
      roots.add(path.join(accounts, account.name));
    }
  }
  const sources = new Map();
  for (const root of roots) {
    const projects = path.join(root, "projects");
    for (const project of entries(projects)) {
      if (!project.isDirectory()) continue;
      const directory = path.join(projects, project.name);
      for (const session of entries(directory)) {
        if (session.isFile() && sessionName.test(session.name)) {
          sources.set(path.join(directory, session.name), "会话");
        }
      }
    }
  }
  for (const directory of desktopHomes) {
    sources.set(path.join(directory, "logs", "desktop.log.previous"), "桌面诊断");
    sources.set(path.join(directory, "logs", "desktop.log"), "桌面诊断");
  }
  sources.set(path.join(output, "stderr.log"), "命令行");
  return sources;
}

function sanitize(value) {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/g, "[已脱敏]")
    .replace(/\b(?:Bearer|Basic)\s+[\w.+/=_~-]+/gi, "[已脱敏]")
    .replace(/((?:api[-_ ]?key|password|secret|access[-_ ]?token|refresh[-_ ]?token|authorization|cookie)[\w-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)(?:;[^\r\n]*)?/gi, "$1[已脱敏]")
    .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{10,}|github_pat_[\w-]{10,}|AKIA[A-Z0-9]{16})\b/g, "[已脱敏]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[已脱敏]@")
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]+/gi, "$1?[已脱敏]")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .trim().slice(0, 4000);
}

function parseError(line, kind) {
  if (kind !== "会话") {
    if (!/\b(?:\w*Error|fatal|failed|failure|crash(?:ed)?|exited|exception)\b|did not (?:start|change)|报错|错误|失败|异常|崩溃/i.test(line)) return;
    const prefix = line.match(/^\[([^\]]+)\]\s*(.*)$/);
    return prefix && Number.isFinite(Date.parse(prefix[1]))
      ? { timestamp: prefix[1], message: prefix[2] }
      : { message: line };
  }

  let entry;
  try { entry = JSON.parse(line); }
  catch { return; }
  if (entry?.type === "system" && entry.level === "error" && typeof entry.message === "string") {
    return { timestamp: entry.timestamp, message: entry.message };
  }
  if (entry?.type !== "execution" || !entry.event) return;
  const event = entry.event;
  const context = { timestamp: event.timestamp, turnId: event.turnId, eventId: event.id };
  if (event.phase === "request_end" && event.status === "error") {
    const detail = event.requestError || {};
    return { ...context, message: ["模型请求失败", detail.source, detail.code, detail.httpStatus].filter(Boolean).join(" · ") };
  }
  if (event.phase === "tool_result" && (event.result?.isError || event.status === "error")) {
    return { ...context, message: `工具 ${event.toolName || "未知"} 执行失败${event.result?.executionOutcome === "unknown" ? "，结果未知" : ""}` };
  }
  if ((event.phase === "tool_result" || event.phase === "tool_settled") && event.status === "unknown") {
    return { ...context, message: `工具 ${event.toolName || "未知"} 执行结果未知` };
  }
  if (["turn_end", "web_turn_end"].includes(event.phase) && ["error", "model_error", "delivery_review_failed", "output_limit", "blocking_limit"].includes(event.status)) {
    return { ...context, message: `会话执行失败 · ${event.status}` };
  }
}

function record(line, file, kind, identity, offset) {
  const issue = parseError(line.toString("utf8").replace(/\r$/, ""), kind);
  if (!issue) return;
  const message = sanitize(issue.message);
  if (!message) return;
  const hash = createHash("sha256").update(identity);
  if (typeof issue.eventId === "string") hash.update(issue.eventId);
  else hash.update(String(offset)).update(line);
  const id = "CC-" + hash.digest("hex").slice(0, 12).toUpperCase();
  const logFile = path.join(logs, id + ".json");
  if (fs.existsSync(logFile)) return;
  const observedAt = new Date().toISOString();
  writeJson(logFile, {
    id, observedAt, timestamp: Number.isFinite(Date.parse(issue.timestamp)) ? issue.timestamp : observedAt,
    kind, source: file, message,
    ...(typeof issue.turnId === "string" && /^[\w-]{1,100}$/.test(issue.turnId) ? { turnId: issue.turnId } : {}),
  });
}

function collect(file, kind, state, baseline) {
  const handle = optional(() => fs.openSync(file, "r"), null);
  if (handle === null) return null;
  try {
    const info = fs.fstatSync(handle, { bigint: true });
    const identity = [info.dev, info.ino, info.birthtimeNs].join(":");
    const size = Number(info.size);
    const saved = state.cursors[identity];
    let offset = saved?.offset || 0;
    let drop = saved?.drop === true;
    // Start from new writes on setup. Existing diagnostic and session history stays in place.
    if (baseline) return [identity, { offset: size, drop: false }];
    if (offset > size) {
      offset = 0;
      drop = false;
    }
    if (offset === size) return [identity, { offset, drop }];

    const chunk = Buffer.alloc(Math.min(size - offset, maxLineBytes));
    const length = fs.readSync(handle, chunk, 0, chunk.length, offset);
    let start = 0;
    for (let end = chunk.indexOf(10, start); end >= 0 && end < length; end = chunk.indexOf(10, start)) {
      if (!drop) record(chunk.subarray(start, end), file, kind, identity, offset + start);
      drop = false;
      start = end + 1;
    }
    if (start === 0 && length === maxLineBytes) return [identity, { offset: offset + length, drop: true }];
    return [identity, { offset: offset + start, drop }];
  } finally {
    fs.closeSync(handle);
  }
}

function markdown(value) {
  return value.replace(/\s+/g, " ").replace(/[\\`*_[\]<>|]/g, "\\$&").slice(0, 240);
}

function updateTodo(names, reviews) {
  const items = names.map(name => readJson(path.join(logs, name))).filter(Boolean);
  items.sort((left, right) => left.timestamp.localeCompare(right.timestamp) || left.observedAt.localeCompare(right.observedAt));
  const labels = { notified: "待你决定", declined: "已拒绝" };
  const rows = items.filter(item => reviews[item.id]?.status !== "done").map(item => {
    const review = reviews[item.id];
    const status = labels[review?.status] || "待分析";
    const checked = review?.status === "declined" ? "x" : " ";
    const note = typeof review?.note === "string" ? " · " + markdown(review.note) : "";
    return `- [${checked}] [${item.id}](logs/${item.id}.json) · ${status} · ${timeFormat.format(new Date(item.timestamp))} · ${item.kind} · ${markdown(item.message)}${note}`;
  });
  writeAtomic(todoFile, [
    "# CCAGENT 修复待办",
    "",
    "时间使用北京时间。逐项在当前 Codex 聊天说明修复方案，收到对该编号的明确同意后才开始修改。",
    "",
    ...(rows.length ? rows : ["暂无待办。"]),
    "",
  ].join("\n"));
}

fs.mkdirSync(logs, { recursive: true });
const state = readJson(stateFile, { cursors: {} });
let previousTodo;
let previousHealth;
let lastHealthAt = 0;
function tick() {
  try {
    const baseline = !state.startedAt;
    const sources = logSources();
    const updates = {};
    const failures = [];
    const active = {};
    for (const [file, kind] of sources) {
      try {
        const result = collect(file, kind, state, baseline);
        if (!result) continue;
        const [identity, cursor] = result;
        if (!updates[identity] || cursor.offset > updates[identity].offset) updates[identity] = cursor;
        active[kind] = (active[kind] || 0) + 1;
      } catch (error) {
        failures.push({ kind, code: error.code || error.name });
      }
    }
    const cursors = { ...state.cursors, ...updates };
    if (baseline || JSON.stringify(cursors) !== JSON.stringify(state.cursors)) {
      const next = { startedAt: state.startedAt || new Date().toISOString(), cursors };
      writeJson(stateFile, next);
      Object.assign(state, next);
    }
    const names = fs.readdirSync(logs).filter(name => /^CC-[0-9A-F]{12}\.json$/.test(name)).sort();
    const reviews = readJson(reviewsFile, {});
    const todo = JSON.stringify([names, reviews]);
    if (todo !== previousTodo || !fs.existsSync(todoFile)) {
      updateTodo(names, reviews);
      previousTodo = todo;
    }
    const snapshot = { active, failures, incidents: names.length };
    const health = JSON.stringify(snapshot);
    if (health !== previousHealth || Date.now() - lastHealthAt >= 30_000) {
      writeJson(healthFile, { pid: process.pid, startedAt: state.startedAt, checkedAt: new Date().toISOString(), ...snapshot });
      previousHealth = health;
      lastHealthAt = Date.now();
    }
  } catch (error) {
    console.error(`CCAGENT monitor: ${error.code || error.name}`);
    process.exitCode = 1;
    if (!process.argv.includes("--once")) process.exit(1);
  }
}

tick();
if (!process.argv.includes("--once")) setInterval(tick, 2000);
