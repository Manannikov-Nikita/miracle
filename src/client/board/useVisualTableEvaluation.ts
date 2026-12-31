import { useEffect, useMemo, useRef, useState } from "react";
import {
  VISUAL_TABLE_LIMITS,
  visualTableCalculationKey,
  visualTableErrorMessage,
  type VisualTableResult,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { evaluateVisualTable } from "../api";

// A board can open many snapshots at once; DuckDB evaluates two tables at a time.
const waiting = new Set<() => void>();
let running = 0;
function scheduleEvaluation(evaluate: () => Promise<void>) {
  function start() {
    waiting.delete(start);
    running++;
    void evaluate().finally(() => {
      running--;
      waiting.values().next().value?.();
    });
  }
  if (running < 2) start();
  else waiting.add(start);
  return () => waiting.delete(start);
}

export async function extendVisualTablePage(
  table: VisualTableSpec,
  rangeColumns: string[] | undefined,
  page: VisualTableResult,
  count: number,
  signal: AbortSignal,
) {
  const rows = [...page.rows];
  while (rows.length < count) {
    const offset = page.offset + rows.length;
    const limit = Math.min(VISUAL_TABLE_LIMITS.maxPageSize, count - rows.length);
    const next = await evaluateVisualTable({ table, rangeColumns, offset, limit }, signal);
    signal.throwIfAborted();
    if (
      next.offset !== offset ||
      next.totalRowCount !== page.totalRowCount ||
      !next.rows.length ||
      next.rows.length > limit
    ) throw new Error("Не удалось получить все строки таблицы.");
    rows.push(...next.rows);
  }
  return { ...page, rows, limit: count };
}

/** Every mounted table owns its request; late completions never cross revisions. */
export function useVisualTableEvaluation(
  table: VisualTableSpec,
  offset: number,
  rangeColumns?: string[],
  fullRowLimit?: number,
) {
  const key = useMemo(
    () =>
      visualTableCalculationKey(table) + JSON.stringify([offset, rangeColumns]),
    [table, offset, rangeColumns],
  );
  const scope = table.sourceResultSetId ?? "manual";
  const latest = useRef(table);
  latest.current = table;
  const [last, setLast] = useState<{
    key: string;
    scope: string;
    data: VisualTableResult;
    previous?: VisualTableResult;
  }>();
  const [failure, setFailure] = useState<{
    key: string;
    message: string;
    code?: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Keep the first request independent of layout. Only unpaginated canvases
  // that exceed the first page need to request additional rows.
  const current = last?.key === key ? last.data : undefined;
  const limit = fullRowLimit ?? VISUAL_TABLE_LIMITS.pageSize;
  const wanted = current ? Math.min(limit, current.totalRowCount - offset) : 0;
  const extendTo = current && wanted > current.limit ? wanted : 0;
  useEffect(() => {
    if (current && !extendTo) {
      setBusy(false);
      setFailure(undefined);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    setFailure(undefined);
    const spec = latest.current;
    const cancelQueued = scheduleEvaluation(async () => {
      try {
        const data = current
          ? await extendVisualTablePage(spec, rangeColumns, current, extendTo, controller.signal)
          : await evaluateVisualTable(
              { table: spec, rangeColumns, offset, limit: VISUAL_TABLE_LIMITS.pageSize },
              controller.signal,
            );
        if (!controller.signal.aborted) {
          setLast(prior => {
            // Keep the first page for retries, but don't collapse a long
            // table during recalculation or if a continuation fails.
            const previous = prior?.scope === scope && prior.data.offset === data.offset
              ? prior.previous ?? prior.data
              : undefined;
            const incomplete = data.limit < data.totalRowCount - data.offset;
            return {
              key, scope, data,
              previous: incomplete && previous && previous.rows.length > data.rows.length
                ? previous
                : undefined,
            };
          });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setFailure({
            key,
            code:
              error instanceof Error &&
              "code" in error &&
              typeof error.code === "string"
                ? error.code
                : undefined,
            message: visualTableErrorMessage(error),
          });
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    });
    return () => {
      cancelQueued();
      controller.abort();
    };
  }, [key, scope, offset, attempt, current, extendTo]);
  const data = useMemo(() => {
    if (last?.scope !== scope) return;
    const page = (!current || extendTo) && last.previous ? last.previous : last.data;
    if (page.rows.length <= limit) return page;
    return { ...page, rows: page.rows.slice(0, limit), limit };
  }, [last, scope, limit, current, extendTo]);
  return {
    data,
    error: failure?.key === key ? failure.message : undefined,
    errorCode: failure?.key === key ? failure.code : undefined,
    busy,
    stale: Boolean(data && (!current || extendTo)),
    retry: () => setAttempt((value) => value + 1),
  };
}
