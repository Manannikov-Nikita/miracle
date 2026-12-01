import { useEffect, useMemo, useRef, useState } from "react";
import type { Cell, ResultSet, TableSpec } from "../../shared/types";
import type { VisualTableSpec } from "../../shared/visual-table";
import { api } from "../api";
import { chartTableData } from "./chartTableModel";
import {
  acquireTableSnapshot,
  acquireVisualTableSnapshot,
} from "./tableSnapshot";
import {
  evaluatedVisualTableLayout,
  visualTableResultColumns,
} from "./board-sql-table";

/** Chart and inspector share immutable source rows, but prepare each card's own table settings. */
export function useChartTableData(
  result: ResultSet | null,
  table?: TableSpec,
  visibleColumns?: string[],
  mode: "chart" | "histogram" | "table" | "metadata" = "chart",
  visualTable?: VisualTableSpec,
) {
  const transformed = table !== undefined || visibleColumns !== undefined;
  const source = visualTable
    ? "visual"
    : transformed || mode === "histogram"
      ? "table"
      : mode;
  const needsRows = source !== "metadata";
  const visualKey = useMemo(
    () => visualTable && JSON.stringify(visualTable),
    [visualTable],
  );
  const resultId = visualTable ? undefined : result?.id;
  const sourceKey = visualKey ?? resultId;
  const currentGrid = useRef(visualTable);
  currentGrid.current = visualTable;
  const [snapshot, setSnapshot] = useState<{
    id: string;
    source: typeof source;
    rows: Cell[][];
  }>();
  const [failure, setFailure] = useState<{
    id: string;
    source: typeof source;
    error: Error;
  }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!needsRows || !sourceKey) return;
    const grid = currentGrid.current;
    if (source === "visual" ? !grid : !resultId) return;
    let live = true;
    setSnapshot(undefined);
    setFailure(undefined);
    const read =
      source === "visual"
        ? acquireVisualTableSnapshot(grid!)
        : source === "table"
          ? acquireTableSnapshot(resultId!)
          : undefined;
    const controller = new AbortController();
    const pending =
      read?.promise ??
      api<{ rows: Cell[][] }>(
        `/api/result-sets/${encodeURIComponent(resultId!)}/chart`,
        { signal: controller.signal },
      );
    pending
      .then(({ rows }) => {
        if (live) setSnapshot({ id: sourceKey, source, rows });
      })
      .catch((cause: unknown) => {
        if (live)
          setFailure({
            id: sourceKey,
            source,
            error: cause instanceof Error ? cause : new Error(String(cause)),
          });
      });
    return () => {
      live = false;
      controller.abort();
      read?.release();
    };
  }, [resultId, sourceKey, source, needsRows, attempt]);
  const prepared = useMemo(() => {
    if (
      (!result && !visualTable) ||
      (needsRows &&
        (!snapshot || snapshot.id !== sourceKey || snapshot.source !== source))
    )
      return null;
    try {
      return {
        data: chartTableData(
          visualTable
            ? visualTableResultColumns(visualTable, result?.columns)
            : result!.columns,
          needsRows ? (snapshot?.rows ?? []) : [],
          visualTable
            ? evaluatedVisualTableLayout(
                visualTable,
                table,
                result?.columns,
                visibleColumns,
              )
            : table,
          visibleColumns,
        ),
      };
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, [
    result,
    sourceKey,
    snapshot,
    needsRows,
    source,
    table,
    visibleColumns,
    visualTable,
  ]);
  return {
    data: prepared?.data,
    error:
      failure && failure.id === sourceKey && failure.source === source
        ? failure.error
        : undefined,
    preparationError: prepared?.error,
    retry: () => setAttempt((value) => value + 1),
  };
}
