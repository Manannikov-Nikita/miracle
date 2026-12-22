import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type {
  Column,
  Engine,
  ResultSet,
  RunStatus,
} from "../shared/types.js";
import { LOCAL_DUCKDB_ID } from "../shared/local-duckdb.js";
import type { Database } from "./db.js";
import { problem } from "./project-store.js";
import { exportRowsFile, writeRowsParquet, type RowFeed } from "./query-export.js";
import type { ProjectContext } from "../shared/agents.js";
import type { QueryExportSettings } from "../shared/query-exports.js";
import { createBlockReader, resultChunkRows } from "./result-storage.js";

export interface SnapshotTableReceipt {
  connectionId: string;
  table: string;
  resultSetId: string;
  rowCount: number;
  partial: boolean | null;
  expiresAt: string;
}

export type SnapshotResult = ResultSet & { partial: boolean | null };

export function snapshotPartial(
  db: Database,
  result: ResultSet,
): boolean | null {
  if (!result.source.dateRange) return false;
  const run = db.query(
    "SELECT status FROM query_runs WHERE result_set_id=?1 LIMIT 1",
    [result.id],
  ).rows[0];
  return run ? (run.status as RunStatus) !== "completed" : null;
}

export type SnapshotFile = {
  name: string;
  path: string;
  dev: number;
  ino: number;
};
type CacheEntry = SnapshotFile & {
  receipt: SnapshotTableReceipt;
  size: number;
  expires: number;
};
const hour = 60 * 60 * 1000;
const uuidPattern = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const tableFile = new RegExp("^" + uuidPattern + "\\.parquet$");
const stageName = new RegExp("^stage-" + uuidPattern + "$");

function removeStage(stage: string) {
  for (const name of ["rows.csv", "output.parquet"])
    rmSync(join(stage, name), { force: true });
  try {
    rmdirSync(stage);
  } catch (error) {
    // Unknown files in an abandoned stage belong to the user.
    if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
  }
}

function snapshotColumns(columns: Column[]) {
  // Parquet requires names. Match by ordinal when SQL returned duplicate or blank labels.
  const used = new Set<string>();
  return columns.map((column, i) => {
    const base =
      column.name && !column.name.includes("\0")
        ? column.name
        : "column_" + (i + 1);
    let name = base;
    for (let suffix = 2; used.has(name.toLowerCase()); suffix++)
      name = base + "_" + suffix;
    used.add(name.toLowerCase());
    return { ...column, name };
  });
}

/** Private, derived files. Only this process' registered files can become DuckDB views. */
export class SnapshotTables {
  private readonly directory: string;
  private readonly entries = new Map<string, CacheEntry>();
  private writing = false;
  private recovered = false;
  private readonly quota: number;

  constructor(
    private readonly db: Database,
    quota: number,
  ) {
    this.quota = Math.min(quota, 512 * 1024 ** 2);
    this.directory = join(db.dataDir, "snapshot-cache-v1");
    try {
      this.recover();
    } catch {
      // A damaged or inaccessible derived cache must not block opening the workspace.
      // Retry on materialization so this feature reports the failure and can recover.
    }
  }

  private recover() {
    if (this.recovered) return;
    // The database lock excludes another owner. Recover only files created by this cache.
    if (existsSync(this.directory)) {
      this.ensureDirectory();
      for (const entry of readdirSync(this.directory, {
        withFileTypes: true,
      })) {
        const path = join(this.directory, entry.name);
        if (entry.isFile() && tableFile.test(entry.name)) rmSync(path);
        if (entry.isDirectory() && stageName.test(entry.name))
          removeStage(path);
      }
    }
    this.recovered = true;
  }

  private ensureDirectory() {
    if (!existsSync(this.directory)) mkdirSync(this.directory, { mode: 0o700 });
    if (!lstatSync(this.directory).isDirectory())
      throw problem(409, "Недоступен каталог временных таблиц");
  }

  prune(now = Date.now()) {
    for (const [name, entry] of this.entries) {
      if (entry.expires <= now) {
        this.ensureDirectory();
        const file = lstatSync(entry.path, { throwIfNoEntry: false });
        // Never unlink a replacement file at a former cache path.
        if (file?.isFile() && file.dev === entry.dev && file.ino === entry.ino)
          rmSync(entry.path, { force: true });
        this.entries.delete(name);
      }
    }
  }

  files(): SnapshotFile[] {
    this.prune();
    return [...this.entries.values()];
  }

  cacheBytes() {
    return [...this.entries.values()].reduce((sum, entry) => sum + entry.size, 0);
  }

  get revision() {
    // Entries have unique random names and immutable contents. Unlike files(),
    // checking the revision must not prune anything during a read-only scan.
    return [...this.entries.keys()].join(",");
  }

  private input(result: ResultSet, signal: AbortSignal) {
    // No credentials or live connection are required to read a snapshot.
    const engine: Engine | undefined =
      result.source.connectionId === LOCAL_DUCKDB_ID
        ? "duckdb"
        : this.db.query("SELECT engine FROM connections WHERE id=?1", [
            result.source.connectionId,
          ]).rows[0]?.engine;
    const columns = snapshotColumns(result.columns);
    const feed: RowFeed = async (append) => {
      const readBlock = createBlockReader(this.db);
      for (let offset = 0; offset < result.rowCount; offset += resultChunkRows) {
        signal.throwIfAborted();
        const expected = Math.min(resultChunkRows, result.rowCount - offset);
        let count = 0;
        for (const row of readBlock(result.id, offset, expected)) {
          append(columns, row);
          count++;
        }
        if (count !== expected) throw problem(409, "Снимок неполон или больше недоступен");
        await setImmediate();
      }
      return columns;
    };
    return { engine, feed };
  }

  async exportFile(
    context: ProjectContext,
    result: ResultSet,
    path: string,
    limits: QueryExportSettings,
    signal: AbortSignal,
    beforeWrite: (path: string) => void,
  ) {
    signal.throwIfAborted();
    if (snapshotPartial(this.db, result) !== false)
      throw problem(409, "Для экспорта нужен полностью завершённый пакет по датам.");
    if (result.rowCount > limits.maxRows || result.byteCount > limits.maxBytes)
      throw problem(422, "Размер снимка превышает лимит экспорта Parquet в настройках DuckDB.");
    const { engine, feed } = this.input(result, signal);
    return exportRowsFile(
      { ...context, exportFolder: limits.exportFolder },
      path, engine, signal, feed, beforeWrite,
    );
  }

  async materialize(
    result: SnapshotResult,
    signal: AbortSignal,
  ): Promise<SnapshotTableReceipt> {
    signal.throwIfAborted();
    this.prune();
    for (const entry of this.entries.values()) {
      if (
        entry.receipt.resultSetId === result.id &&
        entry.receipt.rowCount === result.rowCount &&
        entry.receipt.partial === result.partial
      )
        return entry.receipt;
    }
    if (this.writing)
      throw problem(
        429,
        "Уже создаётся временная таблица. Повторите после её завершения.",
      );
    const used = this.cacheBytes();
    // Every local query pins the registered descriptors. Bound their count as well as file storage.
    if (
      this.entries.size >= 64 ||
      result.byteCount > this.quota ||
      used >= this.quota
    )
      throw problem(409, "Исчерпана квота временных таблиц");
    this.recover();
    this.ensureDirectory();
    const id = randomUUID();
    const name = "miracle_result_" + id.replaceAll("-", "");
    const stage = join(this.directory, "stage-" + id);
    mkdirSync(stage, { mode: 0o700 });
    this.writing = true;
    try {
      const { engine, feed } = this.input(result, signal);
      const { parquet, rowCount } = await writeRowsParquet(
        stage, engine, signal, feed, this.quota - used,
      );
      signal.throwIfAborted();
      if (
        !this.db.query("SELECT id FROM result_sets WHERE id=?1", [result.id])
          .rowCount
      )
        throw problem(404, "Результат не найден или срок хранения истёк");
      chmodSync(parquet, 0o600);
      const { dev, ino, size } = lstatSync(parquet);
      if (used + size > this.quota)
        throw problem(409, "Исчерпана квота временных таблиц");
      const path = join(this.directory, id + ".parquet");
      const expires = Date.now() + hour;
      const receipt = {
        resultSetId: result.id,
        rowCount,
        partial: result.partial,
        connectionId: LOCAL_DUCKDB_ID,
        table: "temp.main." + name,
        expiresAt: new Date(expires).toISOString(),
      };
      renameSync(parquet, path);
      this.entries.set(name, { name, path, dev, ino, size, expires, receipt });
      return receipt;
    } catch (error) {
      signal.throwIfAborted();
      if ((error as { statusCode?: number }).statusCode) throw error;
      // Engine conversion errors may contain raw source cells and private paths.
      throw problem(
        422,
        "Не удалось преобразовать сохранённый снимок в Parquet",
      );
    } finally {
      this.writing = false;
      removeStage(stage);
    }
  }
}
