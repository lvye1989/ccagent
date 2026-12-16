import { createHash } from "node:crypto";
import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { officeEmbeddingFromEnv, type OfficeEmbedding } from "./office-library-embedding.js";
import { readOfficeRecentUtilityPdf, recentUtilityReferenceMatches, recentUtilityVerificationPending, reportedUtilityReferenceSchema,
  type ReportedUtilityReference } from "./office-survey-audit-utility-references.js";

export type OfficeLibrarySection = {
  locator: string;
  text: string;
  markdown?: string;
  fieldIds?: readonly string[];
  page?: number;
};

export type OfficeLibraryItem = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  addedAt: string;
  sectionCount: number;
  warnings?: string[];
  enabled: boolean;
};

export type OfficeLibraryHit = {
  id: number;
  documentId: string;
  name: string;
  locator: string;
  text: string;
  fieldIds: string[];
  page?: number;
  enabled: boolean;
};

type ArchiveInput = {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  sections: readonly OfficeLibrarySection[];
  warnings?: readonly string[];
  reportedUtilityReferences?: readonly ReportedUtilityReference[];
  matchFields?: (excerpt: string) => readonly string[];
};

type ItemRow = Omit<OfficeLibraryItem, "mimeType" | "addedAt" | "sectionCount" | "warnings" | "enabled"> & {
  mime_type: string;
  added_at: string;
  section_count: number;
  warnings: string;
  enabled: number;
};

type SectionRow = Omit<OfficeLibraryHit, "documentId" | "fieldIds" | "page" | "enabled"> & {
  document_id: string; fields: string; page: number | null; enabled: number;
};
type AssetRow = Pick<OfficeLibraryItem, "name"> & { mime_type: string; original: Uint8Array; markdown: string };
type SearchOptions = { limit?: number; documentId?: string; enabledOnly?: boolean; signal?: AbortSignal };
type VectorCandidate = Pick<SectionRow, "id" | "document_id" | "text" | "locator">;
export type OfficeRetrieval = { mode: "keyword" | "hybrid"; model?: string; indexedChunks?: number; totalChunks?: number };
export type OfficeRetrievalStatus = OfficeRetrieval & { indexedChunks: number; totalChunks: number };

const schema = `
  CREATE TABLE IF NOT EXISTS archive_documents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    section_count INTEGER NOT NULL,
    warnings TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
    original BLOB NOT NULL,
    markdown TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS archive_chunks (
    id INTEGER PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES archive_documents(id) ON DELETE CASCADE,
    locator TEXT NOT NULL,
    page INTEGER,
    text TEXT NOT NULL,
    fields TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS archive_document_chunks ON archive_chunks(document_id);
  CREATE TABLE IF NOT EXISTS archive_fields (
    chunk_id INTEGER NOT NULL REFERENCES archive_chunks(id) ON DELETE CASCADE,
    field_id TEXT NOT NULL,
    PRIMARY KEY(field_id, chunk_id)
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS archive_fts USING fts5(terms);
`;

const vectorSchema = `
  CREATE TABLE IF NOT EXISTS archive_vectors (
    chunk_id INTEGER PRIMARY KEY REFERENCES archive_chunks(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    vector BLOB NOT NULL
  );
`;
const libraryVectorBatch = 10;
const libraryQueryDeadline = 18_000;
const vectorWrites = new Map<string, Promise<void>>();

function normalizeVector(values: readonly number[] | undefined): Float32Array | undefined {
  if (!values?.length || values.length > 4096 || !values.every(Number.isFinite)) return;
  let squared = 0;
  for (const value of values) squared += value * value;
  const length = Math.sqrt(squared);
  if (!length || !Number.isFinite(length)) return;
  return Float32Array.from(values, value => value / length);
}

function combineRanks(keywords: OfficeLibraryHit[], semantic: OfficeLibraryHit[], limit: number) {
  const ranked = new Map<number, { item: OfficeLibraryHit; score: number }>();
  for (const results of [keywords, semantic]) {
    for (const [rank, item] of results.entries()) {
      const score = 1 / (60 + rank + 1);
      const previous = ranked.get(item.id);
      if (previous) previous.score += score;
      else ranked.set(item.id, { item, score });
    }
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, limit).map(({ item }) => item);
}

function item(row: ItemRow): OfficeLibraryItem {
  const warnings = JSON.parse(row.warnings) as string[];
  return {
    id: row.id,
    name: row.name,
    mimeType: row.mime_type,
    size: row.size,
    addedAt: row.added_at,
    sectionCount: row.section_count,
    enabled: row.enabled === 1,
    ...(warnings.length ? { warnings } : {}),
  };
}

function hit(row: SectionRow): OfficeLibraryHit {
  return {
    id: row.id,
    documentId: row.document_id,
    name: row.name,
    locator: row.locator,
    text: row.text,
    fieldIds: JSON.parse(row.fields) as string[],
    enabled: row.enabled === 1,
    ...(row.page !== null ? { page: row.page } : {}),
  };
}

function heading(text: string) {
  return text.replace(/[\r\n\t]+/gu, " ").trim();
}

export function officeLibraryId(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function searchTerms(text: string, index = false): string[] {
  const terms: string[] = [];
  const words = text.normalize("NFKC").toLowerCase().matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu);
  for (const match of words) {
    const word = match[0];
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = [...word];
      if (index || chars.length === 1) terms.push(...chars);
      for (let offset = 1; offset < chars.length; offset++) terms.push(chars[offset - 1]! + chars[offset]!);
    } else terms.push(word);
  }
  return terms;
}

function queryTerms(query: string | readonly string[]) {
  const inputs = typeof query === "string" ? [query] : query;
  // This uses generated tokens only. No caller text is interpreted as an FTS operator.
  return [...new Set(inputs.flatMap(text => searchTerms(text.slice(0, 2000))))].slice(0, 48)
    .map(term => `"${term}"`).join(" OR ");
}

function chunks(text: string) {
  // Keep complete lines for table rows and values with units. Only oversized
  // lines need hard splits, with overlap for terms near a boundary.
  const result: string[] = [];
  let paragraph = "";
  for (const line of text.split(/\r?\n/u)) {
    if (paragraph && paragraph.length + line.length > 1100) {
      result.push(paragraph);
      paragraph = "";
    }
    if (line.length > 4500) {
      const chars = [...line];
      for (let start = 0; start < chars.length; start += 1000) {
        const part = chars.slice(Math.max(0, start - 80), start + 1000).join("").trim();
        if (part) result.push(part);
      }
    } else if (paragraph || line.trim()) {
      paragraph = paragraph ? `${paragraph}\n${line}` : line;
    }
  }
  if (paragraph) result.push(paragraph);
  return result;
}

function boundedLimit(value: number) {
  return Number.isFinite(value) ? Math.min(100, Math.max(1, Math.trunc(value))) : 12;
}

function parseReferences(raw: string): ReportedUtilityReference[] {
  try {
    const result = reportedUtilityReferenceSchema.array().safeParse(JSON.parse(raw));
    return result.success ? result.data : [];
  } catch { return []; }
}

function initialize(db: DatabaseSync) {
  const version = () => Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
  if (version() >= 4) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = version();
    if (current === 0) db.exec(schema);
    else if (current === 1) db.exec("ALTER TABLE archive_documents ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1))");
    // Version 3 shipped with either a vector table or billing references.
    if (current < 4) {
      db.exec(vectorSchema);
      if (!db.prepare("PRAGMA table_info(archive_documents)").all().some(column => column.name === "utility_references")) {
        db.exec("ALTER TABLE archive_documents ADD COLUMN utility_references TEXT");
      }
      db.exec("PRAGMA user_version=4");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export class OfficeLibrary {
  private readonly file: string;

  constructor(private readonly folder: string, private readonly embedding?: OfficeEmbedding | null) {
    this.file = path.join(folder, "project-library.sqlite");
  }

  private async open(create: boolean): Promise<DatabaseSync | undefined> {
    if (create) await mkdir(this.folder, { recursive: true, mode: 0o700 });
    else {
      try { await access(this.file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
    }
    // SQLite requires the node: prefix, which the bundled Node 22 target may strip from imports.
    const sqlite = process.getBuiltinModule?.("node:sqlite") as typeof import("node:sqlite") | undefined;
    if (!sqlite) throw new Error("数据检索需要支持 SQLite 的 Node.js 运行时。");
    const db = new sqlite.DatabaseSync(path.toNamespacedPath(this.file));
    try {
      db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;");
      initialize(db);
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  async add(input: ArchiveInput, signal?: AbortSignal, assertCurrent?: () => Promise<void>): Promise<OfficeLibraryItem> {
    if (!input.name.trim() || /[\\/\u0000-\u001f]/u.test(input.name) || !input.bytes.length) {
      throw new Error("数据检索资料名称或内容无效。");
    }
    const sections = input.sections.flatMap(section => {
      const locator = heading(section.locator);
      const text = section.text.trim();
      return locator && text ? [{ ...section, locator, text }] : [];
    });
    const warnings = [...new Set(input.warnings?.map(heading).filter(Boolean) ?? [])];
    if (!sections.length && !warnings.length) warnings.push("未提取到可检索的正文。");
    const id = officeLibraryId(input.bytes);
    signal?.throwIfAborted();
    const references = input.reportedUtilityReferences ?? (input.mimeType === "application/pdf"
      ? (await readOfficeRecentUtilityPdf(input.bytes, id, signal))?.references : undefined);
    const verified = references && reportedUtilityReferenceSchema.array().parse(references);
    await assertCurrent?.();
    signal?.throwIfAborted();
    const db = (await this.open(true))!;
    try {
      signal?.throwIfAborted();
      db.exec("BEGIN IMMEDIATE");
      try {
        const existing = this.find(db, id);
        const saveReferences = () => {
          if (!verified?.length) return;
          const current = db.prepare("SELECT utility_references FROM archive_documents WHERE id=?").get(id)?.utility_references;
          // Do not replace already verified archive evidence with a partial fallback.
          const previous = typeof current === "string" ? parseReferences(current) : [];
          if (previous.length && !recentUtilityVerificationPending(previous) && recentUtilityVerificationPending(verified)) return;
          db.prepare("UPDATE archive_documents SET utility_references=? WHERE id=?").run(JSON.stringify(verified), id);
          db.prepare("DELETE FROM archive_fields WHERE chunk_id IN (SELECT id FROM archive_chunks WHERE document_id=?)").run(id);
          db.prepare("UPDATE archive_chunks SET fields='[]' WHERE document_id=?").run(id);
        };
        if (existing && (existing.sectionCount || !sections.length)) {
          saveReferences();
          db.exec("COMMIT");
          return existing;
        }
        const addedAt = existing?.addedAt ?? new Date().toISOString();
        const name = existing?.name ?? input.name;
        const mimeType = existing?.mimeType ?? input.mimeType;
        const markdown = [
          `# ${heading(name)}`,
          ...warnings.map(warning => `> ${warning}`),
          ...sections.map(section => `## ${section.locator}\n\n${section.markdown?.trim() || section.text}`),
        ].join("\n\n") + "\n";
        db.prepare(`INSERT INTO archive_documents (id, name, mime_type, size, added_at, section_count, warnings, original, markdown)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE
          SET section_count=excluded.section_count, warnings=excluded.warnings, markdown=excluded.markdown`)
          .run(id, name, mimeType, input.bytes.byteLength, addedAt, sections.length, JSON.stringify(warnings), input.bytes, markdown);
        saveReferences();
        const addChunk = db.prepare("INSERT INTO archive_chunks (document_id, locator, page, text, fields) VALUES (?, ?, ?, ?, ?)");
        const addIndex = db.prepare("INSERT INTO archive_fts(rowid, terms) VALUES (?, ?)");
        const addField = db.prepare("INSERT INTO archive_fields(chunk_id, field_id) VALUES (?, ?)");
        for (const section of sections) {
          const page = section.page !== undefined && Number.isSafeInteger(section.page) && section.page > 0 ? section.page : null;
          for (const text of chunks(section.text)) {
            const fieldIds = verified?.length ? [] : [...new Set(input.matchFields?.(text) ?? section.fieldIds ?? [])];
            const { lastInsertRowid: rowId } = addChunk.run(id, section.locator, page, text, JSON.stringify(fieldIds));
            addIndex.run(rowId, searchTerms(`${name} ${section.locator} ${text}`, true).join(" "));
            for (const field of fieldIds) addField.run(rowId, field);
          }
        }
        db.exec("COMMIT");
        return { id, name, mimeType, size: input.bytes.byteLength, addedAt, sectionCount: sections.length, enabled: existing?.enabled ?? true,
          ...(warnings.length ? { warnings } : {}) };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } finally { db.close(); }
  }

  private find(db: DatabaseSync, id: string) {
    const row = db.prepare("SELECT id, name, mime_type, size, added_at, section_count, warnings, enabled FROM archive_documents WHERE id=?").get(id) as ItemRow | undefined;
    return row && item(row);
  }

  async get(id: string): Promise<OfficeLibraryItem | undefined> {
    const db = await this.open(false);
    if (!db) return;
    try { return this.find(db, id); }
    finally { db.close(); }
  }

  async list(): Promise<OfficeLibraryItem[]> {
    const db = await this.open(false);
    if (!db) return [];
    try {
      return (db.prepare("SELECT id, name, mime_type, size, added_at, section_count, warnings, enabled FROM archive_documents ORDER BY added_at DESC, name, id").all() as ItemRow[])
        .map(item);
    } finally { db.close(); }
  }

  private vectorClient() {
    return this.embedding === undefined ? officeEmbeddingFromEnv() : this.embedding ?? undefined;
  }

  private async vectorCounts(embedding?: OfficeEmbedding, documentId?: string) {
    const db = await this.open(false);
    if (!db) return { indexedChunks: 0, totalChunks: 0 };
    try {
      const row = db.prepare(`SELECT COUNT(*) AS totalChunks, COUNT(v.chunk_id) AS indexedChunks
        FROM archive_chunks c JOIN archive_documents d ON d.id=c.document_id
        LEFT JOIN archive_vectors v ON v.chunk_id=c.id AND v.model=?
        WHERE d.enabled=1 AND (? IS NULL OR d.id=?)`).get(embedding?.id ?? null, documentId ?? null, documentId ?? null);
      return { indexedChunks: Number(row?.indexedChunks ?? 0), totalChunks: Number(row?.totalChunks ?? 0) };
    } finally { db.close(); }
  }

  async retrievalStatus(): Promise<OfficeRetrievalStatus> {
    const client = this.vectorClient();
    return { mode: client ? "hybrid" : "keyword", ...(client?.model && { model: client.model }), ...await this.vectorCounts(client) };
  }

  private async indexBatch(client: OfficeEmbedding, dimensions: number, documentId: string | undefined, signal: AbortSignal) {
    const db = await this.open(false);
    if (!db) return 0;
    const target = documentId ?? null;
    let rows: VectorCandidate[];
    try {
      rows = db.prepare(`SELECT c.id, c.document_id, c.text, c.locator FROM archive_chunks c
        JOIN archive_documents d ON d.id=c.document_id
        LEFT JOIN archive_vectors v ON v.chunk_id=c.id
        WHERE d.enabled=1 AND (? IS NULL OR d.id=?) AND (v.model IS NULL OR v.model<>? OR length(v.vector)<>?)
        ORDER BY c.id LIMIT ?`).all(target, target, client.id, dimensions * 4, libraryVectorBatch) as VectorCandidate[];
    } finally { db.close(); }
    if (!rows.length) return 0;
    const vectors = await client.embed(rows.map(row => `${row.locator}\n${row.text}`.slice(0, 6000)), signal);
    signal.throwIfAborted();
    const normalized = vectors.map(normalizeVector);
    if (vectors.length !== rows.length || normalized.some(vector => vector?.length !== dimensions)) throw new Error("Invalid archive embedding batch");
    const write = await this.open(false);
    if (!write) return 0;
    try {
      const save = write.prepare(`INSERT INTO archive_vectors(chunk_id, model, vector)
        SELECT c.id, ?, ? FROM archive_chunks c JOIN archive_documents d ON d.id=c.document_id
        WHERE d.enabled=1 AND c.id=? AND c.document_id=? AND c.text=? AND c.locator=?
        ON CONFLICT(chunk_id) DO UPDATE SET model=excluded.model, vector=excluded.vector`);
      for (const [index, row] of rows.entries()) {
        const vector = normalized[index]!;
        save.run(client.id, new Uint8Array(vector.buffer), row.id, row.document_id, row.text, row.locator);
      }
      return rows.length;
    } finally { write.close(); }
  }

  private indexArchive(client: OfficeEmbedding, dimensions: number, documentId?: string) {
    const key = JSON.stringify([this.file, client.id, dimensions, documentId]);
    const pending = vectorWrites.get(key);
    if (pending) return pending;
    const signal = AbortSignal.timeout(120_000);
    let firstBatch!: () => void;
    const ready = new Promise<void>(resolve => { firstBatch = resolve; });
    vectorWrites.set(key, ready);
    void (async () => {
      let size: number;
      do {
        signal.throwIfAborted();
        // Stop if the configured provider changes while the worker is indexing.
        if (this.vectorClient()?.id !== client.id) return;
        size = await this.indexBatch(client, dimensions, documentId, signal);
        firstBatch();
      } while (size === libraryVectorBatch);
    })().catch(() => { /* The next search can retry missing vectors. */ }).finally(() => {
      firstBatch();
      vectorWrites.delete(key);
    });
    return ready;
  }

  private async vectorHits(client: OfficeEmbedding, query: Float32Array, options: SearchOptions, limit: number) {
    const db = await this.open(false);
    if (!db) return [];
    try {
      const id = options.documentId ?? null;
      const candidates = db.prepare(`SELECT c.id, c.document_id, d.name, c.locator, c.page, c.text, c.fields, d.enabled, v.vector
        FROM archive_vectors v JOIN archive_chunks c ON c.id=v.chunk_id JOIN archive_documents d ON d.id=c.document_id
        WHERE d.enabled=1 AND v.model=? AND length(v.vector)=? AND (? IS NULL OR d.id=?)`)
        .iterate(client.id, query.byteLength, id, id) as Iterable<SectionRow & { vector: Uint8Array }>;
      const ranked: { item: OfficeLibraryHit; score: number }[] = [];
      for (const row of candidates) {
        const values = new DataView(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength);
        let score = 0;
        for (let index = 0; index < query.length; index++) score += query[index]! * values.getFloat32(index * 4, true);
        if (!Number.isFinite(score) || score < 0.35 || ranked.length === limit && score <= ranked.at(-1)!.score) continue;
        ranked.push({ item: hit(row), score });
        ranked.sort((a, b) => b.score - a.score);
        if (ranked.length > limit) ranked.pop();
      }
      return ranked.map(({ item }) => item);
    } finally { db.close(); }
  }

  async search(query: string | readonly string[], options: SearchOptions = {}): Promise<OfficeLibraryHit[]> {
    return (await this.retrieve(query, options)).results;
  }

  async retrieve(query: string | readonly string[], options: SearchOptions = {}): Promise<{ results: OfficeLibraryHit[]; retrieval: OfficeRetrieval }> {
    const client = this.vectorClient();
    const text = (typeof query === "string" ? query : query.join("\n")).trim().slice(0, 2000);
    const limit = boundedLimit(options.limit ?? 12);
    const retrieval: OfficeRetrieval = { mode: "keyword", ...(client?.model && { model: client.model }) };
    let semantic: OfficeLibraryHit[] = [];
    if (client && text) {
      try {
        const signal = AbortSignal.any([AbortSignal.timeout(libraryQueryDeadline), ...(options.signal ? [options.signal] : [])]);
        let { indexedChunks, totalChunks } = await this.vectorCounts(client, options.documentId);
        if (totalChunks) {
          const vector = normalizeVector((await client.embed([text], signal))[0]);
          if (vector) {
            if (indexedChunks < totalChunks) {
              const firstBatch = this.indexArchive(client, vector.length, options.documentId);
              if (!indexedChunks) {
                await Promise.race([firstBatch, delay(6500, undefined, { signal, ref: false })]);
                ({ indexedChunks } = await this.vectorCounts(client, options.documentId));
              }
            }
            semantic = await this.vectorHits(client, vector, options, limit);
            retrieval.indexedChunks = indexedChunks;
            retrieval.totalChunks = totalChunks;
            if (indexedChunks) retrieval.mode = "hybrid";
          }
        }
      } catch { options.signal?.throwIfAborted(); }
    }
    options.signal?.throwIfAborted();
    const keywords = await this.keywordSearch(query, options, limit);
    return { results: semantic.length ? combineRanks(keywords, semantic, limit) : keywords, retrieval };
  }

  private async keywordSearch(query: string | readonly string[], options: SearchOptions, limit: number): Promise<OfficeLibraryHit[]> {
    const match = queryTerms(query);
    if (!match) return [];
    const db = await this.open(false);
    if (!db) return [];
    try {
      const select = db.prepare(`
        SELECT c.id, c.document_id, d.name, c.locator, c.page, c.text, c.fields, d.enabled
        FROM archive_fts JOIN archive_chunks c ON c.id = archive_fts.rowid
        JOIN archive_documents d ON c.document_id = d.id
        WHERE archive_fts MATCH ? AND (? IS NULL OR c.document_id = ?) AND (? = 0 OR d.enabled = 1)
        ORDER BY rank, c.id LIMIT ?
      `);
      const document = options.documentId ?? null;
      return (select.all(match, document, document, options.enabledOnly ? 1 : 0, limit) as SectionRow[]).map(hit);
    } finally { db.close(); }
  }

  async utilityReferences(query = "", options: { enabledOnly?: boolean; documentId?: string; limit?: number } = {}) {
    const db = await this.open(false);
    if (!db) return [];
    try {
      const document = options.documentId ?? null;
      const rows = db.prepare(`SELECT id, name, enabled, utility_references FROM archive_documents
        WHERE utility_references IS NOT NULL AND (? = 0 OR enabled = 1) AND (? IS NULL OR id = ?)
        ORDER BY added_at DESC, id`).iterate(options.enabledOnly ? 1 : 0, document, document);
      const matches = [];
      for (const row of rows) {
        const references = parseReferences(String(row.utility_references))
          .filter(reference => recentUtilityReferenceMatches(reference, query, String(row.name)));
        if (references.length) matches.push({ id: String(row.id), name: String(row.name), enabled: Boolean(row.enabled), references });
        if (matches.length >= boundedLimit(options.limit ?? 12)) break;
      }
      return matches;
    } finally { db.close(); }
  }

  async fieldSources(fieldIds: readonly string[], limit = 40): Promise<OfficeLibraryHit[]> {
    const ids = [...new Set(fieldIds)].slice(0, 100);
    if (!ids.length) return [];
    const db = await this.open(false);
    if (!db) return [];
    try {
      return (db.prepare(`
        SELECT c.id, c.document_id, d.name, c.locator, c.page, c.text, c.fields, d.enabled
        FROM archive_chunks c JOIN archive_documents d ON c.document_id = d.id
        WHERE d.enabled=1 AND c.id IN (SELECT f.chunk_id FROM archive_fields f WHERE f.field_id IN (${ids.map(() => "?").join(",")}))
        ORDER BY d.added_at DESC, c.id LIMIT ?
      `).all(...ids, boundedLimit(limit)) as SectionRow[]).map(hit);
    } finally { db.close(); }
  }

  async asset(id: string, kind: "original" | "markdown"): Promise<{ name: string; mimeType: string; bytes: Uint8Array } | undefined> {
    const db = await this.open(false);
    if (!db) return;
    try {
      const fields = kind === "markdown" ? "name, markdown" : "name, mime_type, original";
      const row = db.prepare(`SELECT ${fields} FROM archive_documents WHERE id=?`).get(id) as AssetRow | undefined;
      if (!row) return;
      if (kind === "markdown") return { name: `${path.parse(row.name).name}.md`, mimeType: "text/markdown; charset=utf-8", bytes: Buffer.from(row.markdown) };
      return { name: row.name, mimeType: row.mime_type, bytes: row.original };
    } finally { db.close(); }
  }

  async setEnabled(id: string, enabled: boolean): Promise<boolean> {
    const db = await this.open(false);
    if (!db) return false;
    try { return Boolean(db.prepare("UPDATE archive_documents SET enabled=? WHERE id=?").run(enabled ? 1 : 0, id).changes); }
    finally { db.close(); }
  }

  async delete(id: string): Promise<boolean> {
    const db = await this.open(false);
    if (!db) return false;
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM archive_fts WHERE rowid IN (SELECT id FROM archive_chunks WHERE document_id=?)").run(id);
        const { changes } = db.prepare("DELETE FROM archive_documents WHERE id=?").run(id);
        db.exec("COMMIT");
        return Boolean(changes);
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } finally { db.close(); }
  }
}
