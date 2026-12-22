import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { createGrid, type ColDef, type GridApi } from "ag-grid-community";
import type {
  TableSpec,
  TableViewColumn,
  TableViewData,
} from "../../shared/tableTypes";
import type { Cell } from "../../shared/types";
import { tableColumnWidths } from "../../shared/tableTypes";
import {
  boardTableGridOptions,
  userResizedColumnWidths,
} from "./board-table-grid";
import { SqlTableHeader, type SqlTableHeaderOptions } from "./SqlTableHeader";
import { registerBoardTableGrid } from "./table-content-size";
import { observeTableColumnWidths } from "./board-table-column-sizing";
import { tableHeaderHeight, tableRowHeight } from "./table-appearance";
import { isNumericColumn } from "./model";
import { tableCellDisplay, tableSummaryDisplay } from "./table-cell-display";
import { summaryNames, tableGridCellStyle } from "./tableModel";
import "./sql-table.css";

/** Render prepared snapshot rows, including pivots and values outside DuckDB's range. */
export default function SnapshotTableGrid({
  data,
  rows,
  spec,
  onSort,
  onRename,
  onResize,
}: {
  data: TableViewData;
  rows: Cell[][];
  spec: TableSpec;
  onSort: (column: TableViewColumn) => void;
  onRename?: (id: string, label: string) => boolean;
  onResize?: (widths: ReadonlyMap<string, number>) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const grid = useRef<GridApi<Cell[]> | undefined>(undefined);
  const callbacks = useRef({ onSort, onRename, onResize });
  callbacks.current = { onSort, onRename, onResize };
  const editable = Boolean(onRename);
  const columns = useMemo(
    () =>
      data.columns.map((column, index): ColDef<Cell[]> => {
        const options = column.options;
        const name = options.label || column.name;
        const range = data.ranges[column.id];
        return {
          colId: column.id,
          headerName: name,
          headerComponent: SqlTableHeader,
          headerComponentParams: {
            definition: { id: column.id, name, width: options.width },
            align: spec.appearance?.headerAlign ?? options.align,
            editable,
            rename: (name) => callbacks.current.onRename?.(column.id, name) ?? false,
            sortable: true,
            direction:
              spec.sort?.column === column.id ? spec.sort.direction : undefined,
            sort: () => callbacks.current.onSort(column),
          } satisfies SqlTableHeaderOptions,
          width: options.width ?? 160,
          minWidth: tableColumnWidths.snapshot.min,
          autoHeaderHeight: true,
          flex: options.width === undefined ? 1 : 0,
          pinned: index < (spec.frozenColumns ?? 0) ? "left" : null,
          wrapText: spec.wrap,
          autoHeight: spec.wrap,
          valueGetter: (p) => p.data?.[index] ?? null,
          valueFormatter: ({ value, node }) => {
            if (!node?.rowPinned)
              return tableCellDisplay(value, column).text;
            if (!Object.hasOwn(data.summaries, column.id)) return "";
            return `${summaryNames[options.summary ?? "none"]} ${tableSummaryDisplay(value, column)}`.trim();
          },
          cellStyle: ({ value, node }) =>
            tableGridCellStyle(
              value,
              column,
              options,
              isNumericColumn(column),
              node.rowPinned ? undefined : range,
            ),
        };
      }),
    [data, spec.sort, spec.frozenColumns, spec.wrap, spec.appearance?.headerAlign, editable],
  );
  useLayoutEffect(() => {
    if (!host.current) return;
    const api = createGrid<Cell[]>(host.current, {
      ...boardTableGridOptions,
      defaultColDef: {
        maxWidth: host.current.closest("[data-board-table-card]")
          ? undefined
          : tableColumnWidths.snapshot.max,
        cellDataType: false,
        sortable: false,
        resizable: true,
        suppressMovable: true,
        suppressHeaderMenuButton: true,
      },
      onColumnResized: (event) => {
        if (!callbacks.current.onResize) return;
        const widths = userResizedColumnWidths(
          event,
          tableColumnWidths.snapshot,
        );
        if (widths.size) callbacks.current.onResize(widths);
      },
    });
    const unregisterSize = registerBoardTableGrid(host.current, api);
    grid.current = api;
    return () => {
      unregisterSize();
      grid.current = undefined;
      api.destroy();
    };
  }, []);
  const rowHeight = tableRowHeight(spec);
  const headerHeight = tableHeaderHeight(spec);
  useLayoutEffect(() => {
    grid.current?.updateGridOptions({
      columnDefs: columns,
      rowHeight,
      headerHeight,
      rowData: rows,
      pinnedBottomRowData: Object.keys(data.summaries).length
        ? [data.columns.map((c) => data.summaries[c.id] ?? null)]
        : [],
    });
  }, [columns, rows, data.summaries, headerHeight, rowHeight]);
  useEffect(() => {
    if (host.current && grid.current)
      return observeTableColumnWidths(
        host.current,
        grid.current,
        tableColumnWidths.snapshot.max,
      );
  }, [columns, rows, data.summaries, spec.appearance]);
  return (
    <div
      className="sql-table-grid"
      ref={host}
      aria-label="Таблица результата SQL"
    />
  );
}
