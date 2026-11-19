import { useLayoutEffect, useMemo, useRef } from "react";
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
import { cellText, isNumericColumn } from "./model";
import {
  formatTableCell,
  formatTableSummary,
  summaryNames,
  tableBarPercent,
  tablePalette,
} from "./tableModel";
import "./sql-table.css";

/** Render prepared snapshot rows, including pivots and values outside DuckDB's range. */
export default function SnapshotTableGrid({
  data,
  rows,
  spec,
  onSort,
  onResize,
}: {
  data: TableViewData;
  rows: Cell[][];
  spec: TableSpec;
  onSort: (column: TableViewColumn) => void;
  onResize?: (widths: ReadonlyMap<string, number>) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const grid = useRef<GridApi<Cell[]> | undefined>(undefined);
  const callbacks = useRef({ onSort, onResize });
  callbacks.current = { onSort, onResize };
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
            definition: { id: column.id, name },
            editable: false,
            sortable: true,
            direction:
              spec.sort?.column === column.id ? spec.sort.direction : undefined,
            sort: () => callbacks.current.onSort(column),
          } satisfies SqlTableHeaderOptions,
          width: options.width ?? 160,
          minWidth: options.width ? tableColumnWidths.snapshot.min : 130,
          maxWidth: tableColumnWidths.snapshot.max,
          flex: options.width ? undefined : 1,
          pinned: index < (spec.frozenColumns ?? 0) ? "left" : null,
          wrapText: spec.wrap,
          autoHeight: spec.wrap,
          valueGetter: (p) => p.data?.[index] ?? null,
          valueFormatter: ({ value, node }) => {
            if (!node?.rowPinned)
              return formatTableCell(value, column, options).text;
            if (!Object.hasOwn(data.summaries, column.id)) return "";
            return `${summaryNames[options.summary ?? "none"]} ${formatTableSummary(value, column)}`.trim();
          },
          cellStyle: ({ value, node }) => {
            const { color } = formatTableCell(value, column, options);
            const tint = color && tablePalette[color];
            const bar =
              !node.rowPinned &&
              options.display === "bar" &&
              range &&
              value !== null
                ? tableBarPercent(value, range)
                : undefined;
            return {
              textAlign:
                options.align ?? (isNumericColumn(column) ? "right" : "left"),
              color:
                options.display === "color-text" && tint ? tint : "inherit",
              backgroundColor:
                options.display === "color-background" && tint
                  ? `color-mix(in srgb, ${tint} 20%, var(--sql-table-bg))`
                  : "transparent",
              backgroundImage:
                bar === undefined
                  ? "none"
                  : `linear-gradient(to right, color-mix(in srgb, ${tint || tablePalette.blue} 20%, transparent) ${bar}%, transparent ${bar}%)`,
            };
          },
          tooltipValueGetter: ({ value }) => cellText(value),
        };
      }),
    [data, spec.sort, spec.frozenColumns, spec.wrap],
  );
  useLayoutEffect(() => {
    if (!host.current) return;
    const api = createGrid<Cell[]>(host.current, {
      ...boardTableGridOptions,
      defaultColDef: {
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
    grid.current = api;
    return () => {
      grid.current = undefined;
      api.destroy();
    };
  }, []);
  useLayoutEffect(() => {
    grid.current?.updateGridOptions({
      columnDefs: columns,
      rowHeight:
        spec.density === "comfortable" ? 38 : boardTableGridOptions.rowHeight,
      rowData: rows,
      pinnedBottomRowData: Object.keys(data.summaries).length
        ? [data.columns.map((c) => data.summaries[c.id] ?? null)]
        : [],
    });
  }, [columns, rows, data.summaries, spec.density]);
  return (
    <div
      className="sql-table-grid"
      ref={host}
      aria-label="Таблица результата SQL"
    />
  );
}
