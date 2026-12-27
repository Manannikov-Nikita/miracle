import { createHash } from "node:crypto";
import { openDuckDB } from "./memory-budget.js";
import { constants } from "node:fs";
import { lstat, open, readdir, type FileHandle } from "node:fs/promises";
import { explorerPath } from "./project-files.js";
import { join } from "node:path";
import type { Cell, Column, QuerySource } from "../shared/types.js";
import { DEFAULT_EXPORT_FOLDER } from "../shared/query-exports.js";
import { LOCAL_DUCKDB_ID } from "../shared/local-duckdb.js";
import type { EngineConnection, QueryLimits } from "./connectors.js";
import { quoteIdentifier, quoteLiteral } from "./connectors.js";
import { validateSql } from "./sql.js";

export const localDuckDBConnection = {
  id: LOCAL_DUCKDB_ID,
  name: "DuckDB",
  engine: "duckdb" as const,
  url: "",
  username: "",
  schema: "main",
  hasPassword: false,
};

const literal = (text: string) => quoteLiteral(text, "duckdb");
function uniqueName(preferred: string, used: Set<string>) {
  if (preferred.length > 190)
    preferred =
      preferred.slice(0, 170) +
      "_" +
      createHash("sha256").update(preferred).digest("hex").slice(0, 16);
  let name = preferred;
  for (let suffix = 2; used.has(name.toLowerCase()); suffix++)
    name = preferred + "_" + suffix;
  used.add(name.toLowerCase());
  return name;
}
type FileContext = { projectRoot: string; dataDir: string; exportFolder?: string };
type ProjectTable = {
  path: string;
  schema: string | null;
  name: string;
  dev: number;
  ino: number;
};
async function projectCatalog(context: FileContext, signal: AbortSignal) {
  const files: ProjectTable[] = [];
  const schemas: string[] = [];
  const usedSchemaNames = new Set([
    "main",
    "information_schema",
    "pg_catalog",
    "memory",
    "temp",
    "system",
  ]);
  async function visit(relative: string) {
    signal.throwIfAborted();
    const root = context.exportFolder ?? DEFAULT_EXPORT_FOLDER;
    const relativeDir = relative ? root + "/" + relative : root;
    let dir;
    try {
      dir = explorerPath(context, relativeDir, true);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === "ENOENT" ||
        (error as { statusCode?: number }).statusCode === 403
      )
        return;
      throw error;
    }
    const entries = (await readdir(dir, { withFileTypes: true })).sort(
      (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    const schema = relative ? uniqueName(relative, usedSchemaNames) : "main";
    if (relative) schemas.push(schema);
    const tables = new Set<string>();
    for (const entry of entries) {
      signal.throwIfAborted();
      if (
        entry.name.startsWith(".") ||
        /[\\\u0000-\u001f\u007f]/.test(entry.name)
      )
        continue;
      if (entry.isDirectory())
        await visit(relative ? relative + "/" + entry.name : entry.name);
      else if (entry.isFile() && /\.parquet$/i.test(entry.name)) {
        const path = relativeDir + "/" + entry.name;
        const absolute = join(dir, entry.name);
        const info = await lstat(absolute).catch(() => undefined);
        if (!info?.isFile() || info.nlink !== 1) continue;
        files.push({
          path,
          dev: info.dev,
          ino: info.ino,
          schema,
          name: uniqueName(entry.name.slice(0, -8), tables),
        });
      }
    }
  }
  await visit("");
  return { files, schemas };
}

export async function localTableForPath(context: FileContext, path: string) {
  const { files } = await projectCatalog(context, AbortSignal.timeout(15000));
  const file = files.find((file) => file.path === path);
  if (!file?.schema) return undefined;
  return { schema: file.schema, name: file.name };
}

async function pinTable(context: FileContext, file: ProjectTable) {
  // DuckDB only receives a descriptor of the file we checked. This also makes
  // literal filenames containing DuckDB glob characters unambiguous.
  const path =
    file.schema === null ? file.path : explorerPath(context, file.path);
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (
      stat.isFile() &&
      stat.nlink === 1 &&
      stat.dev === file.dev &&
      stat.ino === file.ino &&
      (file.schema === null || explorerPath(context, file.path) === path)
    )
      return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
}
export async function streamLocalDuckDB(
  engine: EngineConnection,
  source: QuerySource,
  limits: QueryLimits,
  signal: AbortSignal,
  onColumns: (columns: Column[]) => void | Promise<void>,
  onRow: (row: Cell[], json: string) => void | Promise<void>,
) {
  if (!engine.projectRoot) throw new Error("Не задана папка проекта DuckDB");
  validateSql(source.sql, "duckdb");
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(limits.timeoutMs),
  ]);
  const context = {
    projectRoot: engine.projectRoot,
    exportFolder: engine.exportFolder,
    dataDir: engine.dataDir ?? join(engine.projectRoot, ".miracle"),
  };
  const { files, schemas } = await projectCatalog(context, deadline);
  for (const file of engine.snapshotFiles?.() ?? [])
    files.push({ ...file, schema: null });
  // Listing the built-in connection should not load the native engine.
  const { instance: db, close } = await openDuckDB(256, deadline, {
    max_temp_directory_size: "0B",
    autoinstall_known_extensions: "false",
    autoload_known_extensions: "false",
    allow_unsigned_extensions: "false",
  });
  try {
    const { ResultReturnType } = await import("@duckdb/node-api");
    const con = await db.connect();
    const opened: { file: ProjectTable; handle: FileHandle; path: string }[] =
      [];
    const interrupt = () => con.interrupt();
    deadline.addEventListener("abort", interrupt, { once: true });
    try {
      deadline.throwIfAborted();
      await con.run("LOAD parquet");
      for (const file of files) {
        deadline.throwIfAborted();
        let handle;
        try {
          handle = await pinTable(context, file);
        } catch (error) {
          if (
            ["ENOENT", "ELOOP", "EACCES"].includes(
              (error as NodeJS.ErrnoException).code ?? "",
            ) ||
            (error as { statusCode?: number }).statusCode === 403
          )
            continue;
          throw error;
        }
        if (handle) opened.push({ file, handle, path: "/dev/fd/" + handle.fd });
      }
      if (opened.length)
        await con.run(
          "SET allowed_paths=[" +
            opened.map((f) => literal(f.path)).join(",") +
            "]",
        );
      await con.run("SET enable_external_access=false");
      for (const schema of schemas) {
        deadline.throwIfAborted();
        await con.run("CREATE SCHEMA " + quoteIdentifier(schema));
      }
      for (const { file, path } of opened) {
        deadline.throwIfAborted();
        try {
          await con.run(
            (file.schema === null
              ? "CREATE TEMP VIEW "
              : "CREATE VIEW " + quoteIdentifier(file.schema) + ".") +
              quoteIdentifier(file.name) +
              " AS SELECT * FROM read_parquet(" +
              literal(path) +
              ", hive_partitioning=false)",
          );
        } catch (error) {
          deadline.throwIfAborted();
          if (!/Invalid Input Error|IO Error/.test(String(error))) throw error;
        }
      }
      if (source.schema)
        await con.run("SET schema=" + literal(quoteIdentifier(source.schema)));
      await con.run("SET lock_configuration=true");
      const statements = await con.extractStatements(source.sql);
      if (statements.count !== 1)
        throw new Error("Разрешён только один SQL запрос");
      const statement = await statements.prepare(0);
      deadline.throwIfAborted();
      const result = await statement.stream();
      try {
        // DDL may expose an internal Success column despite returning no data.
        // Keep DuckDB's native Count for changes and result sets for RETURNING.
        if (result.returnType === ResultReturnType.NOTHING) {
          await onColumns([]);
          return 0;
        }
        await onColumns(
          result.columnNames().map((name, i) => ({
            id: String(i),
            name,
            type: result.columnType(i).toString(),
          })),
        );
        let count = 0,
          bytes = 0;
        for await (const chunk of result.yieldRowsJson()) {
          for (const row of chunk) {
            deadline.throwIfAborted();
            const json = JSON.stringify(row);
            bytes += Buffer.byteLength(json);
            if (++count > limits.maxRows || bytes > limits.maxBytes)
              throw new Error(
                `Превышен лимит результата: ${limits.maxRows} строк / ${limits.maxBytes} байт`,
              );
            const write = onRow(row as Cell[], json);
            if (write) await write;
          }
        }
        return bytes;
      } finally {
        result.closeSync();
      }
    } finally {
      deadline.removeEventListener("abort", interrupt);
      con.closeSync();
      await Promise.all(opened.map(({ handle }) => handle.close()));
    }
  } finally {
    close();
  }
}
