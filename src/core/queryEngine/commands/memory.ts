/**
 * Memory command group — `/memory`.
 *
 * Extracted verbatim from queryEngine.ts; behavior is unchanged. Lists the
 * editable memory files (the AGENT.md chain + the project memdir) and opens one
 * in `$EDITOR`. The actual editor launch happens in the UI layer (it owns the
 * TTY), driven by the `open_editor` event this handler yields.
 */

import { writeFile, stat as fsStat, mkdir } from "node:fs/promises";
import { assertApplicationProtection } from "../../../permissions/applicationProtection.js";
import {
  join as joinPath,
  dirname as dirnamePath,
  relative as relativePath,
} from "node:path";
import { getAgentMdFiles } from "../../../context/claudeMd.js";
import {
  loadMemoryHeaders,
  getProjectMemoryDir,
  MEMORY_ENTRYPOINT,
} from "../../../context/memory/memdir.js";
import { getGlobalAgentMdPath } from "../../../utils/paths.js";
import { projectLearningReport } from "../../../learning/agent.js";
import { warmup, windowSize } from "../../../learning/rollout.js";
import { isSessionPersistenceEnabled } from "../../../session/storage.js";
import type { QueryEngineEvent } from "../types.js";
import type { CommandContext } from "./context.js";

interface MemoryTarget {
  label: string;
  path: string;
  exists: boolean;
  size: number;
}

function formatLearningReport(groups: Awaited<ReturnType<typeof projectLearningReport>>) {
  const lines = ["项目工具复盘 · 按任务和运行环境分组",
    "完成率按正常结束且没有未恢复的工具错误统计。一次通过率要求全程无工具错误。两项均不能证明答案正确。"];
  const percent = (rate: number) => (rate * 100).toFixed(1) + "%";
  const delta = (value: number) => (value > 0 ? "+" : "") + value.toFixed(1);
  const reasons = { validated: "连续两批验证通过", prediction: "预测误差上升", outcomes: "完成率或一次通过率下降", resources: "耗时或用量上升" };
  for (const group of groups) {
    lines.push("", `${group.intent} · ${group.scope}`);
    for (const row of group.strategies) {
      lines.push(`  ${row.strategy} 起步 · ${row.samples} 轮 · 完成率 ${percent(row.successRate)} · 一次通过率 ${percent(row.qualityRate)}`
        + ` · 平均 ${Math.round(row.meanTokens!)} tokens / ${Math.round(row.meanDurationMs!)} ms`);
      const diff = row.comparison;
      if (diff) lines.push(`    对比 ${diff.baseline} · 完成率 ${delta(diff.successDelta * 100)} 个百分点`
        + ` · 一次通过率 ${delta(diff.qualityDelta * 100)} 个百分点 · ${delta(diff.tokensDelta!)} tokens / ${delta(diff.durationDeltaMs!)} ms`);
      if (group.intent === "other") continue;
      const p = row.policy;
      const status = process.env.CCAGENT_LEARNING_AUTO === "0" ? "自动切换已暂停"
        : row.samples < warmup ? `积累样本 ${row.samples}/${warmup}`
        : p.cooldown ? `回滚冷却剩余 ${p.cooldown} 批`
        : `${p.active === "recent-v2" ? "监测" : "验证"} ${p.pending}/${windowSize}${p.wins ? " · 上批通过" : ""}`;
      lines.push(`    召回策略 ${p.effective} · r${p.revision} · ${status}`);
      if (p.latest) {
        const { baseline, candidate } = p.latest;
        lines.push(`    上批 Brier 均值（越低越好） · V1 ${((baseline.success + baseline.quality) / 2).toFixed(3)}`
          + ` · V2 ${((candidate.success + candidate.quality) / 2).toFixed(3)}`);
      }
      for (const change of p.changes) {
        lines.push(`    ${new Date(change.at).toISOString()} · r${change.revision} ${change.from} → ${change.to} · ${reasons[change.reason]}`);
      }
    }
    if (group.guidance) lines.push(group.guidance);
  }
  return lines.join("\n");
}

/**
 * Build the ordered, numbered list of editable memory targets:
 *   - global AGENT.md (always, even if missing — so it can be created)
 *   - any AGENT.md in the cwd→root chain that exists, plus the cwd AGENT.md
 *   - the project memory index (MEMORY.md) + each topic memory file
 * The index is the selector used by `/memory edit <n>`, so it must be stable.
 */
export async function collectMemoryTargets(cwd: string): Promise<MemoryTarget[]> {
  const stat = async (fp: string): Promise<{ exists: boolean; size: number }> => {
    try {
      const st = await fsStat(fp);
      return { exists: st.isFile(), size: st.size };
    } catch {
      return { exists: false, size: 0 };
    }
  };

  const targets: MemoryTarget[] = [];

  const agentFiles = await getAgentMdFiles(cwd);
  const globalPath = getGlobalAgentMdPath();
  const lastIdx = agentFiles.length - 1;
  for (let i = 0; i < agentFiles.length; i++) {
    const fp = agentFiles[i]!;
    const { exists, size } = await stat(fp);
    const isGlobal = fp === globalPath || i === 0;
    const isCwd = i === lastIdx;
    // Skip non-existent intermediate ancestors — only surface the global
    // file, the project (cwd) file, and any ancestor AGENT.md that exists.
    if (!exists && !isGlobal && !isCwd) continue;
    targets.push({
      label: isGlobal ? "global AGENT.md" : isCwd ? "project AGENT.md" : "AGENT.md",
      path: fp,
      exists,
      size,
    });
  }

  // Project memory dir (memdir). Don't create it just to list — only read if
  // it already exists.
  try {
    const memDir = await getProjectMemoryDir(cwd);
    const dirStat = await fsStat(memDir).catch(() => null);
    if (dirStat?.isDirectory()) {
      const entrypoint = joinPath(memDir, MEMORY_ENTRYPOINT);
      const ep = await stat(entrypoint);
      if (ep.exists) {
        targets.push({ label: "memory index (MEMORY.md)", path: entrypoint, ...ep });
      }
      const headers = await loadMemoryHeaders(cwd).catch(() => []);
      for (const h of headers) {
        const s = await stat(h.filePath);
        targets.push({ label: `memory: ${h.title}`, path: h.filePath, ...s });
      }
    }
  } catch {
    // memory dir resolution failed (e.g. no git root) — AGENT.md targets only
  }

  return targets;
}

/**
 * Stage 33: `/memory`. Lists the editable memory files (AGENT.md chain +
 * project memdir) and opens one in `$EDITOR`.
 *   - (no args) | list  → numbered list with paths + size/existence
 *   - edit <n> | <n>    → open target #n in $EDITOR (creating it if missing)
 * The actual editor launch happens in the UI layer (it owns the TTY), driven
 * by the `open_editor` event.
 */
export async function* handleMemoryCommand(
  ctx: CommandContext,
  args: string[],
): AsyncGenerator<QueryEngineEvent, { handled: boolean }> {
  const cwd = ctx.cwd;
  const first = (args[0] ?? "").toLowerCase();
  if (first === "learning") {
    if (ctx.temporaryChat || !isSessionPersistenceEnabled() || process.env.CCAGENT_LEARNING === "0") {
      yield { type: "command", kind: "info", message: "当前会话未启用经验学习。" };
      return { handled: true };
    }
    const report = await projectLearningReport(cwd).catch(() => null);
    yield { type: "command", kind: report ? "info" : "error", message: !report ? "项目经验记录不可读。"
      : report.length ? formatLearningReport(report) : "当前项目暂无工具复盘记录。" };
    return { handled: true };
  }

  const formatSize = (n: number): string =>
    n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`;

  // Resolve a selection index from either `/memory edit <n>` or `/memory <n>`.
  let editArg: string | undefined;
  if (first === "edit" || first === "open") editArg = args[1]?.trim();
  else if (first && /^\d+$/.test(first)) editArg = first;

  if (editArg !== undefined) {
    const targets = await collectMemoryTargets(cwd);
    const idx = Number(editArg);
    if (!Number.isInteger(idx) || idx < 1 || idx > targets.length) {
      yield {
        type: "command",
        kind: "error",
        message: `Invalid selection: ${editArg}. Use /memory to list (1–${targets.length}).`,
      };
      return { handled: true };
    }
    const target = targets[idx - 1]!;
    try { await assertApplicationProtection("Edit", { file_path: target.path }, ctx); }
    catch (error) {
      yield { type: "command", kind: "error", message: error instanceof Error ? error.message : String(error) };
      return { handled: true };
    }
    // Create the file (and parents) if it doesn't exist yet, so $EDITOR opens
    // on a real path. Mirrors source's writeFile({ flag: 'wx' }) priming.
    if (!target.exists) {
      try {
        await mkdir(dirnamePath(target.path), { recursive: true });
        await writeFile(target.path, "", { encoding: "utf-8", flag: "wx" }).catch(
          (e: unknown) => {
            if ((e as NodeJS.ErrnoException)?.code !== "EEXIST") throw e;
          },
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        yield { type: "command", kind: "error", message: `Cannot create ${target.path}: ${msg}` };
        return { handled: true };
      }
    }
    yield { type: "open_editor", filePath: target.path, label: target.label };
    return { handled: true };
  }

  const targets = await collectMemoryTargets(cwd);

  // `/memory list` → static text panel (used in headless / when the user
  // explicitly wants a non-interactive dump).
  if (first === "list") {
    const lines = ["Memory files", ""];
    if (targets.length === 0) {
      lines.push("(no memory files found)");
    } else {
      targets.forEach((t, i) => {
        const rel = relativePath(cwd, t.path);
        const shown = rel && !rel.startsWith("..") ? rel : t.path;
        const meta = t.exists ? formatSize(t.size) : "missing";
        lines.push(`  ${i + 1}. ${t.label}`);
        lines.push(`     ${shown}  (${meta})`);
      });
    }
    lines.push(
      "",
      "Usage: /memory edit <n>   open a file in $EDITOR (set $EDITOR or $VISUAL)",
      "       /memory learning   review tool strategies and outcomes for this project",
    );
    yield { type: "command", kind: "info", message: lines.join("\n") };
    return { handled: true };
  }

  // `/memory` (no args) → interactive picker overlay (mirrors source's
  // MemoryFileSelector). The UI owns the keyboard; selecting a row re-invokes
  // `/memory edit <n>` so the $EDITOR launch path is shared.
  yield { type: "memory_picker", items: targets };
  return { handled: true };
}
