import type { BigIntStats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { officeFallbackProfiles, projectOfficeFallbackEvidence, type OfficeFallbackEvidence } from "./office-feedback-signals.js";
import { OfficePortfolioReview } from "./office-portfolio-review.js";
import { feedbackProjectNameKey, signedFeedbackProjectKey } from "./office-project-feedback.js";

const schemeFile = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/u;
const directoryConcurrency = 4;
const maxCachedSchemes = 512;

type CachedEvidence = { version: string; evidence: Promise<OfficeFallbackEvidence | undefined> };

function recordVersion(info: BigIntStats) {
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) return;
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

/** Reads approved schemes from already-authorized task directories without loading outcomes, M&V or other assets. */
export class OfficeFallbackProfileSource {
  private readonly cached = new Map<string, CachedEvidence>();

  async profilesFor(projectName: string | undefined, directories: () => Promise<readonly string[]>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const assessed = feedbackProjectNameKey(projectName);
    if (!assessed) return [];
    const folders = await directories();
    const evidence: OfficeFallbackEvidence[] = [];
    for (let i = 0; i < folders.length; i += directoryConcurrency) {
      signal?.throwIfAborted();
      const results = await Promise.all(folders.slice(i, i + directoryConcurrency).map(folder => this.readDirectory(folder, signal)));
      evidence.push(...results.flat());
    }
    signal?.throwIfAborted();
    return officeFallbackProfiles(evidence, assessed);
  }

  private async readDirectory(directory: string, signal?: AbortSignal) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const review = new OfficePortfolioReview(directory);
    const observations: OfficeFallbackEvidence[] = [];
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (!entry.isFile() || !schemeFile.test(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      const version = await lstat(filename, { bigint: true }).then(recordVersion, () => undefined);
      if (!version) continue;
      const sample = await this.readEvidence(filename, entry.name.slice(0, -5), version, review);
      if (sample) observations.push(sample);
    }
    return observations;
  }

  private readEvidence(filename: string, id: string, version: string, review: OfficePortfolioReview) {
    const previous = this.cached.get(filename);
    if (previous?.version === version) {
      this.cached.delete(filename);
      this.cached.set(filename, previous);
      return previous.evidence;
    }
    const evidence = (async () => {
      const run = await review.read(id);
      if (recordVersion(await lstat(filename, { bigint: true })) !== version) return;
      if (!run.approval || !run.baseline.approvalFingerprint) return;
      return projectOfficeFallbackEvidence({ id, project: signedFeedbackProjectKey(run), approval: run.approval,
        baseline: { approvalFingerprint: run.baseline.approvalFingerprint, fields: run.baseline.projectData.fields } });
    })().catch(() => {
      if (this.cached.get(filename)?.evidence === evidence) this.cached.delete(filename);
      return undefined;
    });
    this.cached.delete(filename);
    this.cached.set(filename, { version, evidence });
    if (this.cached.size > maxCachedSchemes) {
      const oldest = this.cached.keys().next().value;
      if (oldest !== undefined) this.cached.delete(oldest);
    }
    return evidence;
  }
}
