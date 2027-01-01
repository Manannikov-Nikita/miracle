import { useEffect, useMemo, useRef, useState } from "react";
import type { Cell, ChartSpec, ResultSet, TableSpec } from "../../shared/types";
import type { TableViewData } from "../../shared/tableTypes";
import {
  visualTableCalculationKey,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { chartTableData } from "./chartTableModel";
import {
  acquireTableSnapshot,
  acquireChartData,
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
  spec?: ChartSpec,
) {
  const query =
    spec?.analysis &&
    JSON.stringify({
      kind: spec.kind,
      heatmapLayout: spec.heatmapLayout,
      x: spec.x,
      y: spec.y,
      series: spec.series,
      labelColumn: spec.labelColumn,
      ganttProgress: spec.ganttProgress,
      countRows: spec.countRows,
      analysis: spec.analysis,
    });
  const remote = useMemo(
    () =>
      query && (result || visualTable)
        ? JSON.stringify({
            resultSetId: visualTable
              ? visualTable.sourceResultSetId
              : result?.id,
            visualTable: visualTable && {
              ...visualTable,
              columns: visualTable.columns.map(
                ({ width, ...column }) => column,
              ),
            },
            table,
            visibleColumns,
            query: JSON.parse(query),
          })
        : undefined,
    [query, visualTable, result, table, visibleColumns],
  );
  const transformed = table !== undefined || visibleColumns !== undefined;
  const source = remote
    ? "prepared"
    : visualTable
      ? "visual"
      : transformed || mode === "histogram"
        ? "table"
        : mode;
  const needsRows = source !== "metadata";
  const visualKey = useMemo(
    () =>
      !remote && visualTable
        ? visualTableCalculationKey(visualTable)
        : undefined,
    [remote, visualTable],
  );
  const resultId = visualTable ? undefined : result?.id;
  const sourceKey = remote ?? visualKey ?? resultId;
  const currentGrid = useRef(visualTable);
  currentGrid.current = visualTable;
  const [snapshot, setSnapshot] = useState<{
    id: string;
    source: typeof source;
    rows: Cell[][];
    prepared?: TableViewData;
    message?: string;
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
    if (!remote && (source === "visual" ? !grid : !resultId)) return;
    let live = true;
    setSnapshot(undefined);
    setFailure(undefined);
    const read = remote
      ? acquireChartData(remote)
      : source === "visual"
        ? acquireVisualTableSnapshot(grid!)
        : acquireTableSnapshot(
            resultId!,
            source === "table" ? "table" : "chart",
          );
    read.promise
      .then((response) => {
        if (live) setSnapshot({ id: sourceKey, source, ...response });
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
      read.release();
    };
  }, [resultId, sourceKey, source, needsRows, attempt, remote]);
  const prepared = useMemo(() => {
    if (
      (!result && !visualTable) ||
      (needsRows &&
        (!snapshot || snapshot.id !== sourceKey || snapshot.source !== source))
    )
      return null;
    try {
      if (snapshot?.prepared && source === "prepared")
        return { data: snapshot.prepared, message: snapshot.message };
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
          false,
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
    message: prepared?.message,
    error:
      failure && failure.id === sourceKey && failure.source === source
        ? failure.error
        : undefined,
    preparationError: prepared?.error,
    retry: () => setAttempt((value) => value + 1),
  };
}
