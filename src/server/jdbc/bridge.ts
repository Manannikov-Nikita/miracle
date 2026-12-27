import { spawn } from "node:child_process";
import { join } from "node:path";
import type { Cell, Column, QuerySource } from "../../shared/types.js";
import {
  type EngineConnection,
  type EngineResult,
  type QueryLimits,
  type QueryRowSink,
  collector,
} from "../connectors.js";
import {
  ConnectionDiagnosticError,
  redactConnectionText,
} from "../connectionErrors.js";
import { normalizeJdbcSql } from "../sql.js";
import { jdbcClassPath } from "./drivers.js";

type MetadataMode = "test" | "schemas" | "tables" | "allTables" | "columns";
type Request = {
  mode: MetadataMode | "query";
  catalog?: string;
  schema?: string;
  table?: string;
  sql?: string;
  offset?: number;
};

const invalid = () =>
  new ConnectionDiagnosticError(
    "Некорректный ответ JDBC-драйвера.",
    "JDBC_INVALID_RESPONSE",
  );
const unavailable = () =>
  new ConnectionDiagnosticError(
    "Не удалось запустить JDBC. Установите JDK 11 или новее и проверьте JAVA_HOME или PATH.",
    "JDBC_JAVA_UNAVAILABLE",
  );

// DataInputStream reads length-prefixed UTF-8. Credentials and SQL are never
// placed on the command line, in the environment or in a temporary file.
function encodeRequest(
  c: EngineConnection,
  request: Request,
  limits: QueryLimits,
) {
  const buffers: Buffer[] = [];
  for (const field of [
    request.mode,
    c.jdbc?.driverClass,
    c.url,
    c.username,
    c.password,
    request.catalog || c.catalog,
    request.schema ||
      (request.mode === "query" || request.mode === "test" ? c.schema : ""),
    request.table,
    request.sql,
    String(Math.ceil(limits.timeoutMs / 1000)),
    String(limits.maxRows),
    String(limits.maxBytes),
    String(request.offset ?? 0),
  ]) {
    const data = Buffer.from(field || "");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    buffers.push(length, data);
  }
  return Buffer.concat(buffers);
}

async function invoke(
  c: EngineConnection,
  request: Request,
  limits: QueryLimits,
  signal: AbortSignal,
  sink?: QueryRowSink,
): Promise<EngineResult> {
  const classPath = await jdbcClassPath(c.jdbc, signal);
  signal.throwIfAborted();
  const java = process.env.JAVA_HOME
    ? join(process.env.JAVA_HOME, "bin", "java")
    : "java";
  const child = spawn(
    java,
    [
      "-Dfile.encoding=UTF-8",
      "-Djava.awt.headless=true",
      "-Xmx384m",
      "--class-path",
      classPath,
      join(import.meta.dirname, "MiracleJdbc.java"),
    ],
    {
      shell: false,
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: "en_US.UTF-8",
        JAVA_HOME: process.env.JAVA_HOME,
      },
    },
  );
  const exit = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  let force: NodeJS.Timeout | undefined;
  function stop() {
    if (force || child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    force = setTimeout(() => child.kill("SIGKILL"), 1000);
    force.unref();
  }
  signal.addEventListener("abort", stop, { once: true });
  // An early JVM exit can close the input pipe; classify via the exit and
  // protocol below. Driver stderr can contain secrets and is never forwarded.
  child.stdin.on("error", () => {});
  child.stdin.end(encodeRequest(c, request, limits));
  const result = collector(limits, sink);
  let columns: Column[] | undefined;
  let done = false;
  function accept(line: string) {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      throw invalid();
    }
    if (!Array.isArray(frame) || done) throw invalid();
    const [kind, ...data] = frame;
    if (kind === "error" && typeof data[0] === "string")
      throw new ConnectionDiagnosticError(
        redactConnectionText(data[0].replaceAll(c.url, "[JDBC URL]"), c).slice(
          0,
          2048,
        ),
        "JDBC_ERROR",
      );
    if (kind === "columns" && !columns && (data.length || request.mode === "query")) {
      columns = data.map((pair, i) => {
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          typeof pair[0] !== "string" ||
          typeof pair[1] !== "string"
        )
          throw invalid();
        return { id: String(i), name: pair[0], type: pair[1] };
      });
    } else if (kind === "row" && columns?.length && data.length === columns.length) {
      if (
        !data.every(
          (cell) =>
            cell === null ||
            typeof cell === "string" ||
            typeof cell === "boolean" ||
            Number.isFinite(cell),
        )
      )
        throw invalid();
      result.add(columns, data as Cell[]);
    } else if (kind === "done" && columns && !data.length) {
      done = true;
    } else throw invalid();
  }
  try {
    let pending = "";
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) {
      signal.throwIfAborted();
      pending += chunk;
      if (
        pending.length > Math.min(limits.maxBytes + 1024 ** 2, 64 * 1024 ** 2)
      )
        throw invalid();
      let start = 0;
      for (
        let end = pending.indexOf("\n");
        end !== -1;
        end = pending.indexOf("\n", start)
      ) {
        accept(pending.slice(start, end));
        start = end + 1;
      }
      pending = pending.slice(start);
    }
    const status = await exit;
    signal.throwIfAborted();
    if (status !== 0 || !done || !columns || pending) {
      if (!columns && status !== 0) throw unavailable();
      throw invalid();
    }
    return { columns, rows: result.rows, byteCount: result.byteCount };
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    await exit;
    clearTimeout(force);
  }
}

export function executeJdbc(
  c: EngineConnection,
  source: QuerySource,
  limits: QueryLimits,
  signal: AbortSignal,
  onCancel: (cancel: () => Promise<void>) => void,
  sink?: QueryRowSink,
) {
  const local = new AbortController();
  onCancel(async () => local.abort());
  return invoke(
    c,
    {
      mode: "query",
      sql: normalizeJdbcSql(source.sql),
      catalog: source.catalog,
      schema: source.schema,
    },
    limits,
    AbortSignal.any([
      signal,
      local.signal,
      AbortSignal.timeout(limits.timeoutMs),
    ]),
    sink,
  );
}

export async function jdbcMetadata(
  c: EngineConnection,
  mode: MetadataMode,
  scope: {
    schema?: string;
    table?: string;
    catalog?: string;
    offset?: number;
    limit?: number;
  } = {},
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(15000);
  try {
    return await invoke(
      c,
      { ...scope, mode },
      {
        timeoutMs: 15000,
        maxRows: scope.limit ?? 50000,
        maxBytes: 20 * 1024 * 1024,
      },
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
  } catch (error) {
    if (timeout.aborted)
      throw new ConnectionDiagnosticError(
        "Истекло время ожидания JDBC.",
        "CONNECTION_TIMEOUT",
      );
    throw error;
  }
}
