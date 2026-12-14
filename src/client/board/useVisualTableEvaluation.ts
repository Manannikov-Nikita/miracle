import { useEffect, useMemo, useRef, useState } from "react";
import {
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

/** Every mounted table owns its request; late completions never cross revisions. */
export function useVisualTableEvaluation(
  table: VisualTableSpec,
  offset: number,
  rangeColumns?: string[],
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
  }>();
  const [failure, setFailure] = useState<{
    key: string;
    message: string;
    code?: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setFailure(undefined);
    const spec = latest.current;
    const cancelQueued = scheduleEvaluation(async () => {
      try {
        const data = await evaluateVisualTable(
          {
            table: spec,
            rangeColumns,
            offset,
            limit: 500,
          },
          controller.signal,
        );
        if (!controller.signal.aborted) setLast({ key, scope, data });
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
  }, [key, scope, offset, attempt]);
  const data = last?.scope === scope ? last.data : undefined;
  return {
    data,
    error: failure?.key === key ? failure.message : undefined,
    errorCode: failure?.key === key ? failure.code : undefined,
    busy,
    stale: Boolean(data && last?.key !== key),
    retry: () => setAttempt((value) => value + 1),
  };
}
