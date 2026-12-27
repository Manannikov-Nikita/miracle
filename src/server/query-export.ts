import { randomUUID } from "node:crypto";
import { openDuckDB } from "./memory-budget.js";
import {
  closeSync,
  constants,
  copyFileSync,
  linkSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ProjectContext } from "../shared/agents.js";
import type { Cell, Column, QuerySource } from "../shared/types.js";
import {
  executeEngine,
  type EngineConnection,
  type QueryLimits,
} from "./connectors.js";
import { queryExportDestination } from "./project-files.js";
import { ConnectionDiagnosticError } from "./connectionErrors.js";
import { problem } from "./project-store.js";

const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const identifier = (text: string) => '"' + text.replaceAll('"', '""') + '"';
const numeric = new Map(
  Object.entries({
    int8: "TINYINT",
    uint8: "UTINYINT",
    int16: "SMALLINT",
    uint16: "USMALLINT",
    int32: "INTEGER",
    uint32: "UINTEGER",
    int64: "BIGINT",
    uint64: "UBIGINT",
    float32: "FLOAT",
    float64: "DOUBLE",
    date32: "DATE",
    bool: "BOOLEAN",
  }),
);
function parquetType(
  original: string,
  engine: EngineConnection["engine"] | undefined,
): string {
  let type = original.trim().toLowerCase().replace(/\s+/g, " ");
  while (/^(nullable|lowcardinality)\(.*\)$/.test(type))
    type = type.slice(type.indexOf("(") + 1, -1).trim();
  if ((engine === "clickhouse" || engine === undefined) && numeric.has(type))
    return numeric.get(type)!;
  if (
    /^(u?(tinyint|smallint|integer|bigint)|int|float|real|double|boolean|date|uuid|timestamp(_s|_ms|_ns)?|timestamptz)$/.test(
      type,
    )
  )
    return type.toUpperCase();
  const dec = type.match(/^(?:decimal|numeric)\((\d+),\s*(\d+)\)$/);
  if (dec && +dec[1]! <= 38 && +dec[1]! >= +dec[2]!)
    return `DECIMAL(${+dec[1]!},${+dec[2]!})`;
  const ts = type.match(/^timestamp\s*\(\s*(\d+)\s*\)( with time zone)?$/);
  if (ts && +ts[1]! <= (ts[2] ? 6 : 9))
    return ts[2] ? "TIMESTAMPTZ" : +ts[1]! > 6 ? "TIMESTAMP_NS" : "TIMESTAMP";
  if (type === "timestamp with time zone") return "TIMESTAMPTZ";
  if (type === "datetime") return "TIMESTAMP";
  const dateTime64 = type.match(/^datetime64\(\s*([0-9])\s*\)$/);
  if (dateTime64) return +dateTime64[1]! <= 6 ? "TIMESTAMP" : "TIMESTAMP_NS";
  // Preserve high precision numbers, timezone names and engine-specific values as text.
  return "VARCHAR";
}

function publish(
  context: ProjectContext,
  path: string,
  file: string,
  beforeWrite?: (path: string) => void,
) {
  const target = queryExportDestination(context, path, beforeWrite);
  try {
    try {
      linkSync(file, target.absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      const sibling = join(
        dirname(target.absolute),
        ".miracle-export-" + randomUUID() + ".tmp",
      );
      try {
        copyFileSync(file, sibling, constants.COPYFILE_EXCL);
        linkSync(
          sibling,
          queryExportDestination(context, path, beforeWrite).absolute,
        );
      } finally {
        rmSync(sibling, { force: true });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw problem(409, "Файл уже существует");
    throw error;
  }
  return target.path;
}

export async function exportQueryFile(
  context: ProjectContext & { exportFolder?: string },
  connection: EngineConnection,
  source: QuerySource,
  path: string,
  limits: QueryLimits,
  signal: AbortSignal,
  onCancel: (fn: () => Promise<void>) => void,
  beforeWrite?: (path: string) => void,
) {
  return exportRowsFile(context, path, connection.engine, signal, async (append) => {
    const effective = { ...limits };
    const tightened = new Set<string>();
    let receivedRows = false;
    for (;;) {
      signal.throwIfAborted();
      try {
        const result = await executeEngine(
          connection, source, randomUUID(), effective, signal, onCancel,
          (columns, row) => {
            receivedRows = true;
            append(columns, row);
          },
        );
        if (!result.columns.length)
          throw problem(400, "Команда выполнена без таблицы. Файл Parquet не создан.");
        return result.columns;
      } catch (error) {
        // ClickHouse rejects excessive HTTP settings before returning any rows.
        // Retry only that refusal, once per limit, retaining both server and
        // local enforcement. A query error or a partial stream is final.
        if (receivedRows || connection.engine !== "clickhouse" || !(error instanceof ConnectionDiagnosticError))
          throw error;
        const match = /^ClickHouse HTTP (?:400|500): Code: 452\. DB::Exception: Setting (max_result_rows|max_result_bytes) shouldn't be greater than ([1-9]\d*)\. \(SETTING_CONSTRAINT_VIOLATION\)/.exec(error.details ?? "");
        if (!match || tightened.has(match[1])) throw error;
        const key = match[1] === "max_result_rows" ? "maxRows" : "maxBytes";
        const cap = Number(match[2]);
        if (!Number.isSafeInteger(cap) || cap >= effective[key]) throw error;
        tightened.add(match[1]);
        effective[key] = cap;
      }
    }
  }, beforeWrite);
}

export type RowFeed = (
  append: (columns: Column[], row: Cell[]) => void,
) => Promise<Column[]>;

export async function exportRowsFile(
  context: ProjectContext & { exportFolder?: string },
  path: string,
  engine: EngineConnection["engine"] | undefined,
  signal: AbortSignal,
  feed: RowFeed,
  beforeWrite?: (path: string) => void,
) {
  queryExportDestination(context, path, beforeWrite);
  const directory = mkdtempSync(join(tmpdir(), "miracle-query-export-"));
  try {
    const { parquet, rowCount } = await writeRowsParquet(
      directory, engine, signal, feed,
    );
    signal.throwIfAborted();
    return { path: publish(context, path, parquet, beforeWrite), rowCount };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Convert ordered rows into a typed Parquet file in a caller-owned private directory. */
export async function writeRowsParquet(
  directory: string,
  engine: EngineConnection["engine"] | undefined,
  signal: AbortSignal,
  feed: RowFeed,
  diskBudget?: number,
) {
  const csv = join(directory, "rows.csv"),
    parquet = join(directory, "output.parquet");
  let rowCount = 0;
  let columns: Column[];
  const fd = openSync(csv, "wx", 0o600);
  let buffer = "";
  let csvBytes = 0;
  const flush = () => {
    csvBytes += Buffer.byteLength(buffer);
    if (diskBudget !== undefined && csvBytes > diskBudget)
      throw problem(409, "Исчерпана квота временных таблиц");
    writeFileSync(fd, buffer);
    buffer = "";
  };
  const append = (cols: Column[], row: Cell[]) => {
    if (!cols.length || row.length !== cols.length)
      throw problem(400, "Некорректная строка результата");
    // A prefix keeps a row containing only NULL distinct from an empty line.
    buffer +=
      "1," +
      row
        .map((value) =>
          value === null
            ? ""
            : '"' +
              (typeof value === "object"
                ? JSON.stringify(value)
                : String(value)
              ).replaceAll('"', '""') +
              '"',
        )
        .join(",") +
      "\n";
    if (buffer.length >= 65536) flush();
    rowCount++;
  };
  try {
    columns = await feed(append);
    if (buffer) flush();
  } finally {
    closeSync(fd);
  }
  signal.throwIfAborted();
  if (!columns.length) throw problem(400, "Запрос не вернул столбцы");
  const names = new Set<string>();
  for (const column of columns) {
    const key = column.name.toLowerCase();
    if (!key || key.includes("\0") || names.has(key))
      throw problem(
        400,
        "Для экспорта задайте уникальные непустые имена столбцов через AS",
      );
    names.add(key);
  }
  const { instance, close } = await openDuckDB(256, signal, {
    threads: diskBudget === undefined ? "2" : "1",
    ...(diskBudget === undefined ? {} : { max_temp_directory_size: "0B" }),
  });
  try {
    const db = await instance.connect();
    const interrupt = () => db.interrupt();
    signal.addEventListener("abort", interrupt, { once: true });
    try {
      signal.throwIfAborted();
      const fields = columns.map((column, i) => {
        const type = parquetType(column.type, engine);
        let value = rowCount ? "c" + i : "NULL";
        if (engine === "trino" && type === "TIMESTAMPTZ") {
          // Trino separates numeric offsets and IANA zone names with a space.
          // DuckDB expects a numeric offset directly after the clock time.
          value = `regexp_replace(regexp_replace(trim(${value}), '[[:space:]]+', ' ', 'g'), ' ([+-][0-9]{2}:[0-9]{2})$', '\\1')`;
        }
        return `CAST(${value} AS ${type}) AS ${identifier(column.name)}`;
      });
      const schema = ["prefix", ...columns.map((_, i) => "c" + i)]
        .map((c) => `${literal(c)}:'VARCHAR'`)
        .join(",");
      const from = rowCount
        ? `FROM read_csv(${literal(csv)},columns={${schema}},auto_detect=false,header=false,delim=',',quote='"',escape='"',allow_quoted_nulls=false,parallel=false,max_line_size=67108864)`
        : "WHERE false";
      const copy = `COPY (SELECT ${fields.join(",")} ${from}) TO `;
      if (diskBudget !== undefined) {
        // Count encoded bytes without allocating an output file. Both passes read the
        // same private CSV with the same single-threaded encoding and row group order.
        const stats = await db.runAndReadAll(
          copy + literal(devNull) + " (FORMAT PARQUET, RETURN_STATS)",
        );
        const size = stats.getRowObjects()[0]?.file_size_bytes;
        if (typeof size !== "bigint" || size > BigInt(diskBudget - csvBytes))
          throw problem(409, "Исчерпана квота временных таблиц");
        signal.throwIfAborted();
      }
      await db.run(copy + literal(parquet) + " (FORMAT PARQUET)");
    } finally {
      signal.removeEventListener("abort", interrupt);
      db.closeSync();
    }
  } finally {
    close();
  }
  signal.throwIfAborted();
  return { parquet, rowCount };
}
