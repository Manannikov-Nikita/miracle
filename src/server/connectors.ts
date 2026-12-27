import { normalizedSqlUrl } from "../shared/sql-password.js";
import { parseSqlEndpoint } from "./tlsTrust.js";
import type { SnapshotFile } from "./snapshot-tables.js";
import { clickhouseRequest } from "./clickhouseTransport.js";
import { createTrinoTransport, type TrinoResponse } from "./trinoTransport.js";
import type { TrinoAuthContext } from "./trinoAuth.js";
import {
  CONNECTION_ERROR_MAX_BYTES,
  CONNECTION_ERROR_TOO_LARGE,
  ConnectionDiagnosticError,
  connectionHttpError,
  connectionTransportError,
  redactConnectionText,
  trinoQueryError,
} from "./connectionErrors.js";
import {
  CLICKHOUSE_REQUEST_TIMEOUT_DEFAULT,
  CLICKHOUSE_REQUEST_TIMEOUT_MAX,
  CLICKHOUSE_REQUEST_TIMEOUT_MIN,
} from "../shared/clickhouse-options.js";
import { clickHouseSettingError } from "../shared/clickhouse-setting-validation.js";
import { normalizeTrinoSql } from "./sql.js";
import { parse, isLosslessNumber } from "lossless-json";
import type {
  Cell,
  Column,
  ConnectionInput,
  Engine,
  QuerySource,
} from "../shared/types.js";
export interface EngineConnection extends Omit<ConnectionInput, "engine"> {
  engine: Engine;
  projectRoot?: string;
  exportFolder?: string;
  dataDir?: string;
  snapshotFiles?: () => SnapshotFile[];
  password: string;
  /** Runtime-only credentials; never part of a connection DTO or persisted input. */
  trinoAuth?: TrinoAuthContext;
}
export interface QueryLimits {
  timeoutMs: number;
  maxRows: number;
  maxBytes: number;
}
// Reuse the canonical encoding already produced for byte accounting.
export type QueryRowSink = (columns: Column[], row: Cell[], json: string) => void;
export interface EngineResult {
  columns: Column[];
  rows: Cell[][];
  byteCount: number;
}
function normalize(value: any): any {
  if (isLosslessNumber(value)) {
    const s = value.toString();
    const n = Number(s);
    return Number.isFinite(n) &&
      String(n) === s &&
      (!Number.isInteger(n) || Number.isSafeInteger(n))
      ? n
      : s;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, normalize(v)]),
    );
  return value;
}
export function parseEngineJson(value: string): any {
  return normalize(parse(value));
}
export function validateNextUri(uri: string, base: string) {
  const u = new URL(uri);
  const b = new URL(base);
  if (
    u.origin !== b.origin ||
    u.username ||
    u.password ||
    !u.pathname.startsWith("/v1/statement/")
  )
    throw new Error("Trino returned an unsafe continuation URI");
  return u.href;
}
export function validateConnectionUrl(value: string, savedUrl?: string) {
  return normalizedSqlUrl(parseSqlEndpoint(value), savedUrl);
}
async function checked(res: TrinoResponse, connection: EngineConnection) {
  if (!res.ok) {
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    let text = "";
    try {
      if (reader) {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > CONNECTION_ERROR_MAX_BYTES) break;
          chunks.push(chunk.value);
        }
      }
      text =
        bytes > CONNECTION_ERROR_MAX_BYTES
          ? CONNECTION_ERROR_TOO_LARGE
          : Buffer.concat(chunks).toString("utf8");
    } catch {
      text = "не удалось прочитать сообщение движка";
    } finally {
      await reader?.cancel().catch(() => {});
    }
    throw connectionHttpError(connection, res.status, text);
  }
  return res;
}
export async function executeEngine(
  c: EngineConnection,
  source: QuerySource,
  id: string,
  limits: QueryLimits,
  signal: AbortSignal,
  onCancel: (cancel: () => Promise<void>) => void,
  sink?: QueryRowSink,
): Promise<EngineResult> {
  if (c.engine === "jdbc") {
    const { executeJdbc } = await import("./jdbc/bridge.js");
    return executeJdbc(c, source, limits, signal, onCancel, sink);
  }
  if (c.engine === "duckdb") {
    const { streamLocalDuckDB } = await import("./local-duckdb.js");
    const localCancel = new AbortController();
    onCancel(async () => localCancel.abort());
    const result: EngineResult = { columns: [], rows: [], byteCount: 0 };
    result.byteCount = await streamLocalDuckDB(
      c,
      source,
      limits,
      AbortSignal.any([signal, localCancel.signal]),
      (columns) => {
        result.columns = columns;
      },
      (row, json) => {
        if (sink) sink(result.columns, row, json);
        else result.rows.push(row);
      },
    );
    return result;
  }
  return c.engine === "clickhouse"
    ? clickhouse(c, source, id, limits, signal, onCancel, sink)
    : trino(c, source, limits, signal, onCancel, sink);
}
export function collector(limits: QueryLimits, sink?: QueryRowSink) {
  const rows: Cell[][] = [];
  let byteCount = 0;
  let rowCount = 0;
  return {
    rows,
    get byteCount() {
      return byteCount;
    },
    add(columns: Column[], row: Cell[]) {
      const json = JSON.stringify(row);
      byteCount += Buffer.byteLength(json);
      if (++rowCount > limits.maxRows || byteCount > limits.maxBytes)
        throw new Error(
          `Превышен лимит результата: ${limits.maxRows} строк / ${limits.maxBytes} байт`,
        );
      if (sink) sink(columns, row, json);
      else rows.push(row);
    },
  };
}
function auth(c: EngineConnection) {
  return (
    "Basic " + Buffer.from(c.username + ":" + c.password).toString("base64")
  );
}
async function clickhouse(
  c: EngineConnection,
  s: QuerySource,
  id: string,
  l: QueryLimits,
  signal: AbortSignal,
  onCancel: (c: () => Promise<void>) => void,
  sink?: QueryRowSink,
): Promise<EngineResult> {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(c.clickhouse?.settings || {})) {
    const error = clickHouseSettingError(name, value);
    if (error) throw new Error(error);
    params.set(name, value);
  }
  // Persisted connections don't necessarily pass through the request schema.
  const configured = c.clickhouse?.requestTimeoutMs ?? CLICKHOUSE_REQUEST_TIMEOUT_DEFAULT;
  if (!Number.isSafeInteger(configured) || configured < CLICKHOUSE_REQUEST_TIMEOUT_MIN ||
      configured > CLICKHOUSE_REQUEST_TIMEOUT_MAX)
    throw new ConnectionDiagnosticError("Проверьте тайм-аут ClickHouse.", "VALIDATION_ERROR");
  const timeoutMs = Math.min(l.timeoutMs, configured);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > CLICKHOUSE_REQUEST_TIMEOUT_MAX)
    throw new ConnectionDiagnosticError("Проверьте лимит времени запроса.", "VALIDATION_ERROR");
  if (c.clickhouse?.compression)
    params.set("enable_http_compression", "1");
  params.set("query_id", id);
  params.set(
    "max_execution_time",
    String(Math.ceil(timeoutMs / 1000)),
  );
  params.set("max_result_rows", String(l.maxRows));
  params.set("max_result_bytes", String(l.maxBytes));
  params.set("result_overflow_mode", "throw");
  params.set("output_format_json_quote_64bit_integers", "1");
  params.set("output_format_json_quote_decimals", "1");
  params.set("default_format", "JSONCompactEachRowWithNamesAndTypes");
  if (s.database || c.database)
    params.set("database", s.database || c.database!);
  onCancel(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let response: Awaited<ReturnType<typeof clickhouseRequest>> | undefined;
    try {
      response = await clickhouseRequest(
        c,
        undefined,
        `KILL QUERY WHERE query_id = ${quoteLiteral(id, "clickhouse")} SYNC`,
        controller.signal,
      );
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 2048) break;
      }
    } catch {
      throw new Error("Не удалось отменить запрос ClickHouse");
    } finally {
      clearTimeout(timer);
      response?.body.destroy();
      response?.response.destroy();
    }
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const requestSignal = AbortSignal.any([signal, controller.signal]);
  let response: Awaited<ReturnType<typeof clickhouseRequest>> | undefined;
  const decoder = new TextDecoder();
  let pending = "";
  let names: string[] | undefined;
  let columns: Column[] = [];
  const result = collector(l, sink);
  function line(text: string) {
    if (!text.trim()) return;
    const row = parseEngineJson(text);
    if (!Array.isArray(row)) throw new Error("Invalid ClickHouse row");
    if (!names) {
      names = row;
      return;
    }
    if (!columns.length) {
      columns = names.map((name, i) => ({
        id: String(i),
        name,
        type: String(row[i]),
      }));
      return;
    }
    result.add(columns, row);
  }
  try {
    response = await clickhouseRequest(c, params, s.sql, requestSignal);
    let decodedBytes = 0;
    for await (const value of response.body) {
      decodedBytes += value.byteLength;
      if (decodedBytes > l.maxBytes + 1024 * 1024)
        throw new Error("Слишком большой ответ ClickHouse");
      pending += decoder.decode(value, { stream: true });
      if (
        Buffer.byteLength(pending) >
        Math.min(l.maxBytes + 65536, sink ? 64 * 1024 ** 2 : Infinity)
      )
        throw new Error("Слишком большая строка результата");
      let pos;
      while ((pos = pending.indexOf("\n")) >= 0) {
        line(pending.slice(0, pos));
        pending = pending.slice(pos + 1);
      }
    }
    pending += decoder.decode();
    if (pending.trim()) line(pending);
  } catch (e) {
    if (requestSignal.aborted)
      throw connectionTransportError("ClickHouse", e, requestSignal);
    if (e instanceof ConnectionDiagnosticError) throw e;
    if (
      e instanceof Error &&
      /^(Превышен лимит|Слишком больш|ClickHouse HTTP|Не удалось подключиться|Неподдерживаемое сжатие)/.test(
        e.message,
      )
    )
      throw e;
    throw new Error(
      "Не удалось прочитать ответ ClickHouse; проверьте TLS и формат ответа",
    );
  } finally {
    clearTimeout(timer);
    response?.body.destroy();
    response?.response.destroy();
  }
  return { columns, rows: result.rows, byteCount: result.byteCount };
}
async function readLimited(res: TrinoResponse, max: number) {
  if (!res.body) throw new Error("Engine returned empty response");
  const reader = res.body.getReader();
  let total = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const r = await reader.read();
      if (r.done) break;
      total += r.value.byteLength;
      if (total > max) throw new Error("Слишком большой ответ Trino");
      chunks.push(r.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function trino(
  c: EngineConnection,
  s: QuerySource,
  l: QueryLimits,
  signal: AbortSignal,
  onCancel: (c: () => Promise<void>) => void,
  sink?: QueryRowSink,
): Promise<EngineResult> {
  // Retain only the token used by this operation for diagnostics and cancellation.
  // A concurrent settings edit or rejected request may clear the shared cache.
  const authContext = c.trinoAuth;
  const token = c.trino?.externalAuthentication
    ? authContext?.getToken()
    : undefined;
  if (token && authContext)
    c = {
      ...c,
      trinoAuth: {
        getToken: () => token,
        rejectToken: authContext.rejectToken,
      },
    };
  const headers: Record<string, string> = {
    "X-Trino-Source": "miracle",
    "X-Trino-Time-Zone": "UTC",
    "X-Trino-Session": `query_max_run_time=${Math.ceil(l.timeoutMs / 1000)}s`,
  };
  if (c.username || !c.trino?.externalAuthentication)
    headers["X-Trino-User"] = c.username || "miracle";
  if (c.password && !c.trino?.externalAuthentication)
    headers.Authorization = auth(c);
  if (s.catalog || c.catalog)
    headers["X-Trino-Catalog"] = s.catalog || c.catalog!;
  if (s.schema || c.schema) headers["X-Trino-Schema"] = s.schema || c.schema!;
  let uri: string | undefined;
  onCancel(async () => {
    if (!uri) return;
    // Cancellation can run after the query has failed and its pool was closed.
    const cancellation = createTrinoTransport(c);
    try {
      const response = await checked(
        await cancellation.request(uri, {
          method: "DELETE",
          headers,
          signal: AbortSignal.timeout(5000),
        }),
        c,
      );
      await response.body?.cancel();
    } finally {
      await cancellation.close();
    }
  });
  const transport = createTrinoTransport(c);
  try {
    let response = await checked(
      await transport.request(c.url.replace(/\/$/, "") + "/v1/statement", {
        method: "POST",
        headers,
        body: normalizeTrinoSql(s.sql),
        signal,
      }),
      c,
    );
    let columns: Column[] = [];
    const result = collector(l, sink);
    while (true) {
      const page = parseEngineJson(
        await readLimited(
          response,
          Math.min(l.maxBytes + 1024 * 1024, sink ? 64 * 1024 ** 2 : Infinity),
        ),
      );
      if (page.nextUri) uri = validateNextUri(page.nextUri, c.url);
      if (page.error) throw trinoQueryError(c, page.error);
      if (page.columns)
        columns = page.columns.map((x: any, i: number) => ({
          id: String(i),
          name: x.name,
          type: x.type,
        }));
      if (page.data) for (const row of page.data) result.add(columns, row);
      if (!page.nextUri) {
        // Some connectors return only an update count, without a result set.
        if (!columns.length && !page.data?.length && page.updateCount != null) {
          columns = [{ id: "0", name: "affected_rows", type: "bigint" }];
          result.add(columns, [page.updateCount]);
        }
        break;
      }
      response = await checked(
        await transport.request(uri!, { headers, signal }),
        c,
      );
    }
    return { columns, rows: result.rows, byteCount: result.byteCount };
  } catch (error) {
    if (error instanceof ConnectionDiagnosticError) throw error;
    throw new ConnectionDiagnosticError(
      redactConnectionText(
        error instanceof Error ? error.message : "Ошибка запроса Trino",
        c,
      ),
      "ENGINE_QUERY_ERROR",
    );
  } finally {
    await transport.close();
  }
}
export async function engineMetadata(
  c: EngineConnection,
  sql: string,
  options: { signal?: AbortSignal; maxRows?: number } = {},
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  let cancel: (() => Promise<void>) | undefined;
  try {
    signal.throwIfAborted();
    return await executeEngine(
      c,
      { connectionId: "metadata", sql },
      crypto.randomUUID(),
      {
        timeoutMs: 15000,
        maxRows: options.maxRows ?? 50000,
        maxBytes: 20 * 1024 * 1024,
      },
      signal,
      (fn) => {
        cancel = fn;
      },
    );
  } catch (e) {
    await cancel?.().catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
/** ClickHouse interprets backslash escapes; Trino follows SQL-standard quoting. */
export function quoteLiteral(
  value: string,
  engine: Engine,
) {
  const escaped =
    engine === "clickhouse"
      ? value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")
      : value.replaceAll("'", "''");
  return "'" + escaped + "'";
}
export function quoteIdentifier(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}
