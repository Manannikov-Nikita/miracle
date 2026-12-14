import { api, evaluateVisualTable } from "../api";
import type { Cell } from "../../shared/types";
import {
  VISUAL_TABLE_LIMITS,
  visualTableCalculationKey,
  type VisualTableSpec,
} from "../../shared/visual-table";

type Snapshot = { rows: Cell[][] };
type Entry = {
  promise: Promise<Snapshot>;
  controller: AbortController;
  refs: number;
  done: boolean;
  used: number;
};
const cache = new Map<string, Entry>();
const queue: (() => Promise<void>)[] = [];
let running = 0;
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
  for (const [key] of idle.slice(2)) cache.delete(key);
}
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

export function acquireVisualTableSnapshot(table: VisualTableSpec) {
  return acquireRows(visualTableCalculationKey(table), async (signal) => {
    const rows: Cell[][] = [];
    let total: number;
    do {
      const page = await evaluateVisualTable(
        {
          table,
          offset: rows.length,
          limit: VISUAL_TABLE_LIMITS.maxPageSize,
          preferSnapshot: !rows.length,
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
      for (const row of page.rows)
        rows.push(table.columns.map((column) => row.values[column.id] ?? null));
    } while (rows.length < total);
    return { rows };
  });
}
