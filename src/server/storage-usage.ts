import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { statfsSync } from "node:fs";
import { z } from "zod";
import { storageActions, type StorageUsage } from "../shared/storage-usage.js";
import { problem, type ProjectStore } from "./project-store.js";
import { snapshotKind, type Database } from "./db.js";
import type { MetadataCache } from "./metadata-cache.js";
import type { SnapshotTables } from "./snapshot-tables.js";
import { listProjectTree } from "./project-files.js";

// Reuse the explorer's visibility and symlink rules, including a custom data
// directory inside the project. Count file lengths without opening files.
async function projectFiles(store: ProjectStore) {
  const directories = [""];
  const project = { bytes: 0, count: 0 };
  let partial = false;
  let remaining = 20_000;
  for (const path of directories) {
    if (!remaining) {
      partial = true;
      break;
    }
    try {
      const tree = await listProjectTree(store.context, path, {
        maxEntries: remaining,
      });
      partial ||= tree.truncated;
      remaining = tree.truncated ? 0 : remaining - tree.entries.length;
      for (const entry of tree.entries) {
        if (entry.kind === "directory") {
          if (directories.length < 1024) directories.push(entry.path);
          else partial = true;
        } else {
          project.bytes += entry.size!;
          project.count++;
        }
      }
    } catch {
      partial = true;
    }
  }
  return { project, partial };
}

interface StorageContext {
  store: ProjectStore;
  quotaBytes: number;
  tables: SnapshotTables;
  metadata: MetadataCache;
}

function cleanupPlan({ store, quotaBytes, tables, metadata }: StorageContext) {
  const { db, context } = store;
  const revision = (action: string) =>
    createHash("sha256").update(context.instanceId).update(action);
  const temporary = revision("temporary");
  const snapshots = {
    quotaBytes,
    pinned: { bytes: 0, count: 0 },
    active: { bytes: 0, count: 0 },
    temporary: { bytes: 0, count: 0 },
  };
  // Stream only identifiers and counters. Equal totals needn't mean equal results.
  for (const row of db.sqlite
    .prepare(
      `
      SELECT id, byte_count, ${snapshotKind} AS kind FROM result_sets ORDER BY id
    `,
    )
    .iterate()) {
    const kind = row.kind as "pinned" | "active" | "temporary";
    snapshots[kind].count++;
    snapshots[kind].bytes += Number(row.byte_count);
    if (kind === "temporary")
      temporary.update(JSON.stringify([row.id, row.byte_count]));
  }
  const { reusable, databaseBytes } = db.query(`
    SELECT (SELECT page_size FROM pragma_page_size) *
      (SELECT freelist_count FROM pragma_freelist_count) AS reusable,
      (SELECT page_size FROM pragma_page_size) *
      (SELECT page_count FROM pragma_page_count) AS databaseBytes
  `).rows[0];
  const cleanup = {
    temporary: temporary.digest("hex"),
    duckdb: revision("duckdb").update(tables.revision).digest("hex"),
    metadata: revision("metadata")
      .update(String(metadata.revision))
      .digest("hex"),
    compact: revision("compact")
      .update(JSON.stringify([reusable, databaseBytes]))
      .digest("hex"),
  };
  return {
    snapshots,
    cleanup,
    reusable,
    liveBytes: databaseBytes - reusable,
    scratchBytes: reusable ? 2 * databaseBytes : 0,
  };
}

const confirmation = z.strictObject({
  action: z.enum(storageActions),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});

function compactDatabase(db: Database, scratchBytes: number) {
  if (scratchBytes) {
    const { bavail, bsize } = statfsSync(db.dataDir);
    if (bavail * bsize < scratchBytes)
      throw problem(
        409,
        "Не хватает свободного места для временной копии базы.",
      );
    db.sqlite.exec("VACUUM");
  }
  db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}

export function cleanStorage(
  context: StorageContext,
  body: unknown,
  busy: boolean,
) {
  const { action, revision } = confirmation.parse(body);
  const {
    store: { db },
    metadata,
    tables,
  } = context;
  if (busy && action !== "metadata")
    throw problem(
      409,
      "Дождитесь завершения запросов и экспорта, затем повторите очистку.",
    );
  // One exclusive connection owns the file. No await between checking a revision
  // and acting on it. The SQL predicate and FK constraints also protect references.
  const plan = cleanupPlan(context);
  if (revision !== plan.cleanup[action])
    throw problem(
      409,
      "Состав данных изменился. Обновите отчёт и проверьте выбор ещё раз.",
    );
  switch (action) {
    case "temporary":
      db.query(`DELETE FROM result_sets WHERE ${snapshotKind} = 'temporary'`);
      break;
    case "metadata":
      metadata.clearAll();
      break;
    case "duckdb":
      tables.prune(Infinity);
      break;
    case "compact":
      compactDatabase(db, plan.scratchBytes);
      break;
  }
}

export async function getStorageUsage(
  context: StorageContext,
): Promise<StorageUsage> {
  const { store, tables } = context;
  const { db } = store;
  const { snapshots, cleanup, reusable, liveBytes, scratchBytes } =
    cleanupPlan(context);
  const cache = tables.cacheBytes();

  // octet_length reads SQLite record lengths without loading large payloads.
  // These values are for comparison only, not additional files on disk.
  const database = db.query(`
    SELECT
      (SELECT TOTAL(octet_length(bytes)) FROM board_images) +
      (SELECT TOTAL(octet_length(bytes)) FROM agent_images) AS images,
      (SELECT TOTAL(octet_length(content)) + TOTAL(octet_length(details_json)) FROM agent_messages) +
      (SELECT TOTAL(octet_length(context_json)) FROM agent_turns) AS messages,
      (SELECT TOTAL(octet_length(document)) FROM boards) +
      (SELECT TOTAL(octet_length(document)) FROM editor_documents) +
      (SELECT TOTAL(octet_length(raw_text)) FROM project_documents) +
      (SELECT TOTAL(octet_length(source)) FROM queries) AS documents,
      (SELECT TOTAL(octet_length(payload)) FROM project_events) +
      (SELECT TOTAL(octet_length(response)) FROM project_mutations) +
      (SELECT TOTAL(octet_length(source)) + TOTAL(octet_length(batch)) +
              TOTAL(octet_length(error)) FROM query_runs) AS history,
      (SELECT TOTAL(octet_length(payload)) FROM connection_metadata_pages) AS metadata
  `).rows[0];

  let partial = false;
  async function fileBytes(name: string) {
    try {
      const info = await lstat(join(db.dataDir, name));
      if (info.isFile()) return info.size;
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === "ENOENT" &&
        name !== "miracle.sqlite"
      )
        return 0;
    }
    partial = true;
    return 0;
  }
  const [files, sqlite, walBytes, ...other] = await Promise.all([
    projectFiles(store),
    fileBytes("miracle.sqlite"),
    fileBytes("miracle.sqlite-wal"),
    fileBytes("miracle.sqlite-shm"),
    fileBytes("miracle.sqlite-journal"),
    fileBytes("encryption.key"),
  ]);
  return {
    cleanup,
    compact: {
      walBytes,
      scratchBytes,
      // Some pages only exist in the WAL. Compare current files with the
      // estimated compacted database instead of adding free pages twice.
      estimatedSavings: Math.max(0, sqlite + walBytes - liveBytes),
    },
    disk: {
      project: files.project,
      database: sqlite,
      auxiliary: other.reduce((sum, bytes) => sum + bytes, walBytes),
      cache,
    },
    partial: partial || files.partial,
    snapshots,
    database: { ...database, reusable },
  };
}
