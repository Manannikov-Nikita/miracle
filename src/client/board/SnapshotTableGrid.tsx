import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createGrid, type ColDef, type GridApi, type ICellRendererParams, type IRowNode } from "ag-grid-community";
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
  tableScrollOptions,
  userResizedColumnWidths,
} from "./board-table-grid";
import { SqlTableHeader, type SqlTableHeaderOptions } from "./SqlTableHeader";
import { bindBodyColumnResize } from "./table-column-resize";
import { liveTableRowHeight, observeWrappedRows, registerBoardTableGrid } from "./table-content-size";
import { observeTableColumnWidths } from "./board-table-column-sizing";
import { tableHeaderHeight, tableRowHeight, tableTextHeight } from "./table-appearance";
import { createTableFormatLookup } from "../../shared/visual-table-format";
import { formatGridCell } from "./table-format-view";
import SnapshotTableControls from "./SnapshotTableControls";
import { isNumericColumn } from "./model";
import { tableCellDisplay, tableSummaryDisplay } from "./table-cell-display";
import { summaryNames, tableGridCellStyle } from "./tableModel";
import "./sql-table.css";

/** Render prepared snapshot rows, including pivots and values outside DuckDB's range. */
export default function SnapshotTableGrid({
  data,
  rows,
  rowIds,
  formattingActive,
  scrollable,
  onChange,
  onToggleScroll,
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
  rowIds: Map<Cell[], string>;
  formattingActive: boolean;
  scrollable?: boolean;
  onChange?: (spec: TableSpec) => void;
  onToggleScroll?: () => void;
  spec: TableSpec;
  onSort: (column: TableViewColumn) => void;
  onRename?: (id: string, label: string) => boolean;
  onResize?: (widths: ReadonlyMap<string, number>) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState<HTMLElement | null>(null);
  const grid = useRef<GridApi<Cell[]> | undefined>(undefined);
  const callbacks = useRef({ onSort, onRename, onResize, onToggle, rowIds });
  callbacks.current = { onSort, onRename, onResize, onToggle, rowIds };
  const editable = Boolean(onRename);
  const format = useMemo(() => createTableFormatLookup(spec.formatting), [spec.formatting]);
  const priorities = useMemo(() => sortPriorities(spec.sort), [spec.sort]);
  const columns = useMemo(
    () =>
      data.columns.map((column, index): ColDef<Cell[]> => {
        const options = column.options;
        const name = options.label || column.name;
        const range = data.ranges[column.id];
        const header = format({ kind: "headerCell", columnId: column.id });
        const cellFormat = (row: Cell[]) =>
          format({ kind: "cell", columnId: column.id, rowId: rowIds.get(row)! });
        return {
          colId: column.id,
          headerName: name,
          headerComponent: SqlTableHeader,
          headerComponentParams: {
            definition: { id: column.id, name, width: options.width },
            align: header.textAlign ?? spec.appearance?.headerAlign ?? options.align,
            format: header,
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
          context: {
            extraWidthEm: branches && index === branchIndexes[0]
              ? (row: Cell[]) => branchWidthEm(branches.get(row)) : undefined,
            getMeasureFormat: spec.formatting?.length ? () => cellFormat : undefined,
          },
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
          cellStyle: ({ value, node, data: row }) =>
            formatGridCell(tableGridCellStyle(
              value,
              column,
              options,
              isNumericColumn(column),
              node.rowPinned ? undefined : range,
            ), node.rowPinned || !row ? format({ kind: "table" }) : cellFormat(row)),
        };
      }),
    [data, branches, branchIndexes, priorities, spec.frozenColumns, spec.wrap, spec.appearance?.headerAlign, editable, format, rowIds],
  );
  useLayoutEffect(() => {
    if (!host.current) return;
    const api = createGrid<Cell[]>(host.current, {
      ...boardTableGridOptions,
      getRowId: ({ data, rowPinned }) => rowPinned ? "__snapshot_totals__" : callbacks.current.rowIds.get(data)!,
      suppressMaxRenderedRowRestriction: true,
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
    setMounted(host.current);
    return () => {
      unbindResize();
      unregisterSize();
      grid.current = undefined;
      api.destroy();
    };
  }, []);
  useLayoutEffect(() => {
    grid.current?.updateGridOptions({
      ...tableScrollOptions(scrollable),
      rowBuffer: scrollable ? 2 : undefined,
    });
  }, [scrollable]);
  const rowHeight = tableRowHeight(spec);
  const headerHeight = data.columns.reduce((height, column) => {
    const header = format({ kind: "headerCell", columnId: column.id });
    return tableTextHeight(header.fontSize ?? spec.appearance?.headerFontSize, height, header.lineHeight);
  }, tableHeaderHeight(spec));
  const customHeight = spec.formatting?.some(({ style }) => style.fontSize || style.lineHeight);
  const minimumRowHeight = useCallback((node: IRowNode<Cell[]>) => {
    let height = rowHeight;
    if (!customHeight || !node.id) return height;
    if (node.rowPinned) {
      const style = format({ kind: "table" });
      return tableTextHeight(style.fontSize ?? spec.appearance?.rowFontSize, height, style.lineHeight);
    }
    for (const column of data.columns) {
      const style = format({ kind: "cell", columnId: column.id, rowId: node.id });
      if (style.fontSize || style.lineHeight)
        height = tableTextHeight(style.fontSize ?? spec.appearance?.rowFontSize, height, style.lineHeight);
    }
    return height;
  }, [rowHeight, customHeight, data.columns, format, spec.appearance?.rowFontSize]);
  useLayoutEffect(() => {
    grid.current?.updateGridOptions({
      columnDefs: columns,
      rowHeight,
      getRowHeight: spec.wrap || customHeight
        ? ({ node }) => liveTableRowHeight(node, minimumRowHeight(node), !!spec.wrap)
        : undefined,
      headerHeight,
    });
  }, [columns, headerHeight, rowHeight, spec.wrap, minimumRowHeight, customHeight]);
  useLayoutEffect(() => {
    grid.current?.updateGridOptions({
      rowData: rows,
      pinnedBottomRowData: Object.keys(data.summaries).length
        ? [data.columns.map((c) => data.summaries[c.id] ?? null)]
        : [],
    });
  }, [rows, data.summaries]);
  // Hiding the first grouping column can move the toggle onto an unchanged
  // value. Its renderer needs the new row objects after both grid updates.
  const treeColumn = branches ? data.columns[branchIndexes[0]]?.id : undefined;
  useLayoutEffect(() => {
    if (treeColumn) grid.current?.refreshCells({ columns: [treeColumn], force: true });
  }, [treeColumn, branches]);
  useLayoutEffect(() => {
    grid.current?.resetRowHeights();
    grid.current?.refreshCells({ force: true });
  }, [format, rowHeight, spec.wrap]);
  useLayoutEffect(() => {
    if (spec.wrap && host.current && grid.current)
      return observeWrappedRows(host.current, grid.current, minimumRowHeight);
  }, [spec.wrap, minimumRowHeight]);
  useEffect(() => {
    if (host.current && grid.current)
      return observeTableColumnWidths(
        host.current,
        grid.current,
        tableColumnWidths.snapshot.max,
      );
  }, [columns, rows, data.summaries, spec.appearance]);
  return (
    <>
      <div
        className="sql-table-grid"
        ref={host}
        tabIndex={-1}
        data-table-scrollable={scrollable}
        aria-label="Таблица результата SQL"
      />
      {mounted && formattingActive && onChange && (
        <SnapshotTableControls
          host={mounted} api={grid} rows={rows} rowIds={rowIds} columns={data.columns}
          spec={spec} format={format} onChange={onChange}
          scrollable={scrollable} onToggleScroll={onToggleScroll}
        />
      )}
    </>
  );
}
