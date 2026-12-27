import { api, evaluateVisualTable } from "../api";
import { memoryPressure, subscribeMemoryPressure } from "../memory-pressure";
import type { Cell } from "../../shared/types";
import type { TableViewData } from "../../shared/tableTypes";
import {
  VISUAL_TABLE_LIMITS,
  visualTableCalculationKey,
  type VisualTableSpec,
} from "../../shared/visual-table";

type Snapshot = {
  rows: Cell[][];
  rowIds?: string[];
  prepared?: TableViewData;
  message?: string;
};
type Entry = {
  promise: Promise<Snapshot>;
  controller: AbortController;
  refs: number;
  done: boolean;
  used: number;
  bytes?: number;
  cells?: number;
};
const cache = new Map<string, Entry>();
const queue: (() => Promise<void>)[] = [];
let running = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;
const maxIdleBytes = 8 * 1024 ** 2;
// Estimate the retained rows and strings without encoding or copying the
// snapshot. Nested objects can be arbitrarily large, so never pin them idle.
function idleWeight(rows: Cell[][], key: string) {
  let bytes = 2 * key.length;
  for (const row of rows) {
    bytes += 40 + 8 * row.length;
    for (const cell of row) {
      if (typeof cell === "string") bytes += 24 + 2 * cell.length;
      else if (cell !== null && typeof cell === "object") return Infinity;
    }
    if (bytes > maxIdleBytes) break;
  }
  return bytes;
}
function drain() {
  while (running < 2 && queue.length) {
    const job = queue.shift()!;
    running++;
    void job().finally(() => {
      running--;
      drain();
    });
  }
}
function trim() {
  const idle = [...cache.entries()]
    .filter(([, entry]) => entry.done && entry.refs === 0)
    .sort((a, b) => b[1].used - a[1].used);
  clearTimeout(expiry);
  let remaining = memoryPressure() ? 0 : maxIdleBytes;
  let cells = 120000;
  let next = Infinity;
  for (const [i, [key, item]] of idle.entries()) {
    const lifetime = item.used + 30000 - Date.now();
    const bytes = item.bytes ?? Infinity;
    const weight = item.cells ?? Infinity;
    if (i >= 2 || lifetime <= 0 || bytes > remaining || weight > cells) cache.delete(key);
    else {
      remaining -= bytes;
      cells -= weight;
      next = Math.min(next, lifetime);
    }
  }
  if (Number.isFinite(next)) expiry = setTimeout(trim, next);
}
const stopTrim = subscribeMemoryPressure(trim);
if (import.meta.hot) import.meta.hot.dispose(stopTrim);
/** Share immutable input between the plot, its settings and the table view. */
function acquireRows(
  id: string,
  load: (signal: AbortSignal) => Promise<Snapshot>,
  keepIdle = true,
) {
  let entry = cache.get(id);
  if (!entry) {
    const controller = new AbortController();
    let resolve!: (snapshot: Snapshot) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<Snapshot>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    entry = { promise, controller, refs: 0, done: false, used: Date.now() };
    const own = entry;
    cache.set(id, own);
    queue.push(async () => {
      try {
        controller.signal.throwIfAborted();
        const data = await load(controller.signal);
        if (keepIdle && !memoryPressure()) {
          own.cells = data.rows.length * (data.rows[0]?.length ?? 0);
          if (own.cells <= 120000) own.bytes = idleWeight(data.rows, id);
        }
        own.done = true;
        resolve(data);
      } catch (error) {
        if (cache.get(id) === own) cache.delete(id);
        reject(error);
      } finally {
        trim();
      }
    });
    drain();
  }
  entry.refs++;
  entry.used = Date.now();
  const own = entry;
  let released = false;
  return {
    promise: own.promise,
    release() {
      if (released) return;
      released = true;
      own.refs--;
      if (!own.refs) own.used = Date.now();
      if (!own.refs && (!own.done || !keepIdle)) {
        if (!own.done) own.controller.abort();
        if (cache.get(id) === own) cache.delete(id);
      }
      trim();
    },
  };
}

export function acquireTableSnapshot(
  id: string,
  view: "table" | "chart" = "table",
) {
  const url = `/api/result-sets/${encodeURIComponent(id)}/${view}`;
  return acquireRows(
    url,
    (signal) => api<Snapshot>(url, { signal }),
    view === "table",
  );
}

export function acquireVisualTableSnapshot(
  table: VisualTableSpec,
  { includeRowIds = false } = {},
) {
  // The compact snapshot omits row identity. Native table exports with local
  // formatting need evaluated ids, including after filtering and sorting.
  const key = visualTableCalculationKey(table);
  return acquireRows(includeRowIds ? `row-ids:${key}` : key, async (signal) => {
    const rows: Cell[][] = [];
    const rowIds: string[] | undefined = includeRowIds ? [] : undefined;
    let total: number;
    do {
      const page = await evaluateVisualTable(
        {
          table,
          offset: rows.length,
          limit: VISUAL_TABLE_LIMITS.maxPageSize,
          preferSnapshot: !includeRowIds && !rows.length,
        },
        signal,
      );
      if (!("totalRowCount" in page)) return page;
      total = page.totalRowCount;
      if (
        page.offset !== rows.length ||
        (!page.rows.length && rows.length < total)
      )
        throw new Error("Не удалось получить все строки таблицы.");
      for (const row of page.rows) {
        rowIds?.push(row.id);
        rows.push(table.columns.map((column) => row.values[column.id] ?? null));
      }
    } while (rows.length < total);
    return rowIds ? { rows, rowIds } : { rows };
  }, !includeRowIds);
}

export function acquireChartData(key: string) {
  return acquireRows(
    key,
    async (signal) => {
      const { message, ...data } = await api<
        TableViewData & { message?: string }
      >("/api/chart-data", { method: "POST", body: key, signal });
      return { rows: data.rows, prepared: data, message };
    },
    false,
  );
}
