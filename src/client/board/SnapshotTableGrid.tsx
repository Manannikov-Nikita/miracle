import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { createGrid, type ColDef, type GridApi, type ICellRendererParams } from "ag-grid-community";
import { branchLabel, branchWidthEm, type TableBranch } from "./table-nesting";
import type {
  TableSpec,
  TableViewColumn,
  TableViewData,
} from "../../shared/tableTypes";
import type { Cell } from "../../shared/types";
import { sortPriorities } from "../../shared/table-sort";
import { tableColumnWidths } from "../../shared/tableTypes";
import {
  boardTableGridOptions,
  userResizedColumnWidths,
} from "./board-table-grid";
import { SqlTableHeader, type SqlTableHeaderOptions } from "./SqlTableHeader";
import { bindBodyColumnResize } from "./table-column-resize";
import { liveTableRowHeight, observeWrappedRows, registerBoardTableGrid } from "./table-content-size";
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
  branches,
  branchIndexes,
  onToggle,
}: {
  branches?: Map<Cell[], TableBranch>;
  branchIndexes: number[];
  onToggle?: (key: string) => void;
  data: TableViewData;
  rows: Cell[][];
  spec: TableSpec;
  onSort: (column: TableViewColumn) => void;
  onRename?: (id: string, label: string) => boolean;
  onResize?: (widths: ReadonlyMap<string, number>) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const grid = useRef<GridApi<Cell[]> | undefined>(undefined);
  const callbacks = useRef({ onSort, onRename, onResize, onToggle });
  callbacks.current = { onSort, onRename, onResize, onToggle };
  const editable = Boolean(onRename);
  const priorities = useMemo(() => sortPriorities(spec.sort), [spec.sort]);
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
            order: priorities.get(column.id),
            sort: () => callbacks.current.onSort(column),
          } satisfies SqlTableHeaderOptions,
          width: options.width ?? 160,
          minWidth: tableColumnWidths.snapshot.min,
          autoHeaderHeight: true,
          flex: options.width === undefined ? 1 : 0,
          pinned: index < (spec.frozenColumns ?? 0) ? "left" : null,
          wrapText: spec.wrap,
          autoHeight: spec.wrap,
          context: branches && index === branchIndexes[0]
            ? { extraWidthEm: (row: Cell[]) => branchWidthEm(branches.get(row)) }
            : undefined,
          cellRenderer: branches && index === branchIndexes[0]
            ? ({ data: row, valueFormatted, node }: ICellRendererParams<Cell[]>) => {
                const text = valueFormatted ?? "";
                const branch = row && !node.rowPinned ? branches.get(row) : undefined;
                const cell = document.createElement("span");
                if (branch) cell.style.setProperty("--table-branch-depth", String(branch.depth));
                if (branch?.child) {
                  const indent = document.createElement("span");
                  indent.className = "table-branch-child";
                  indent.setAttribute("aria-hidden", "true");
                  indent.textContent = "└";
                  cell.append(indent);
                } else if (branch && row) {
                  const button = document.createElement("button");
                  button.type = "button";
                  button.className = "table-branch-toggle nodrag nopan";
                  button.setAttribute("aria-expanded", String(branch.expanded));
                  button.setAttribute("aria-label", branchLabel(branch, row, data.columns, branchIndexes));
                  button.textContent = branch.expanded ? "▾" : "▸";
                  button.onclick = event => {
                    event.stopPropagation();
                    callbacks.current.onToggle?.(branch.key);
                  };
                  cell.append(button);
                }
                cell.append(text);
                return cell;
              }
            : undefined,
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
    [data, branches, branchIndexes, priorities, spec.frozenColumns, spec.wrap, spec.appearance?.headerAlign, editable],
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
    const card = host.current.closest("[data-board-table-card]");
    const unbindResize = bindBodyColumnResize(host.current, api, () =>
      !!callbacks.current.onResize && (!card || card.classList.contains("board-artifact-selected")),
    );
    grid.current = api;
    return () => {
      unbindResize();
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
      getRowHeight: spec.wrap ? ({ node }) => liveTableRowHeight(node, rowHeight, true) : undefined,
      headerHeight,
      rowData: rows,
      pinnedBottomRowData: Object.keys(data.summaries).length
        ? [data.columns.map((c) => data.summaries[c.id] ?? null)]
        : [],
    });
  }, [columns, rows, data.summaries, headerHeight, rowHeight, spec.wrap]);
  useLayoutEffect(() => {
    if (spec.wrap && host.current && grid.current)
      return observeWrappedRows(host.current, grid.current, () => rowHeight);
  }, [spec.wrap, rowHeight]);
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
