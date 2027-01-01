import { linkedGridLayout } from "../../shared/linked-charts";
import { snapshotTableSpec } from "../../shared/tableModel";
import { normalizeTableColumnWidth, tableColumnWidths } from "../../shared/tableTypes";
import type { BoardNode, BoardNodeData, ResultSet } from "../../shared/types";
import { gridForBoardView } from "./board-result-view";
import {
  resolveBoardSqlTable,
  selectedTableLayout,
  storedVisualTableLayout,
  visualTableLayout,
} from "./board-sql-table";
import { TABLE_RESIZE_MAXIMUM } from "./resize-snapping";
import { shrinkTableColumnWidths } from "./table-column-widths";

export type DisplayedTableColumn = { id: string; width: number };

/** Freeze the painted widths once, before flex or board fill follows the pointer.
 * The final (possibly snapped) card width determines the entire column delta. */
export function tableEdgeResize(
  node: BoardNode,
  startWidth: number,
  target: "left" | "right" | "corner" | { columnId: string },
  displayed: readonly DisplayedTableColumn[],
  result?: ResultSet,
  supportsGrid = true,
) {
  const moving = target === "corner" ? displayed
    : target === "left" ? displayed.slice(0, 1)
    : target === "right" ? displayed.slice(-1)
    : displayed.filter(column => column.id === target.columnId);
  if (!moving.length) return;
  const { data } = node;
  const saved = data.table && result && !data.visualTable
    ? snapshotTableSpec(result.columns, data.table)
    : data.table;
  // A transformed SQL snapshot stays on its current data source throughout
  // the drag. Creating a sheet here would replace the grid under the pointer.
  const snapshotOutput = saved?.pivot || saved?.reshape || saved?.nesting;
  const grid = gridForBoardView(node, result) ??
    (result && supportsGrid && !snapshotOutput && !data.linkedTableId && !data.visualTable
      ? resolveBoardSqlTable(result, undefined, saved, data.visibleColumns)
      : undefined);
  const layout = grid
    ? visualTableLayout(grid, saved, result?.columns, data.visibleColumns)
    : result ? selectedTableLayout(result.columns, saved, data.visibleColumns) : saved;
  if (!layout) return;

  // Pivot and melt can add columns that live only in the snapshot layout.
  const gridIds = new Set(grid?.columns.map(column => column.id));
  const limits = (id: string) => gridIds.has(id) ? tableColumnWidths.visual : tableColumnWidths.snapshot;
  const widths = new Map(displayed.map(({ id, width }) =>
    [id, normalizeTableColumnWidth(width, limits(id))!],
  ));
  const output = displayed.filter(column => !gridIds.has(column.id));
  const basis = moving.map(column => column.width);
  const minimums = moving.map(column => limits(column.id).min);
  const fixed = startWidth - basis.reduce((sum, width) => sum + width, 0);
  const corner = target === "corner";
  return {
    corner,
    minimumWidth: Math.max(minimums[0], fixed + minimums.reduce((sum, width) => sum + width, 0)),
    maximumWidth: corner ? TABLE_RESIZE_MAXIMUM
      : Math.min(TABLE_RESIZE_MAXIMUM, fixed + limits(moving[0].id).max),
    apply(original: BoardNodeData, width: number): BoardNodeData {
      if (width === startWidth) return original;
      // On expansion keep automatic sizing. During compression always work
      // from the initial measurements so reversing a drag cannot drift.
      const sizes = corner ? shrinkTableColumnWidths(width - fixed, basis, minimums) : [width - fixed];
      if (!sizes) return original;
      moving.forEach(({ id }, index) => widths.set(id, normalizeTableColumnWidth(sizes[index], limits(id))!));
      const updated = grid && {
        ...grid,
        columns: grid.columns.map(column => {
          const value = widths.get(column.id);
          return value === undefined || value === column.width ? column : { ...column, width: value };
        }),
      };
      let table = layout;
      if (output.length) {
        const columns = { ...layout.columns };
        for (const { id } of output) columns[id] = { ...columns[id], width: widths.get(id) };
        table = { ...layout, columns };
      }
      if (updated && (output.length || data.linkedTableId))
        table = storedVisualTableLayout(updated, table);
      if (data.linkedTableId) {
        const local = grid && updated && linkedGridLayout(grid, updated, data.linkedView?.grid);
        return { ...original, linkedView: { table, grid: local } };
      }
      return {
        ...original,
        ...(updated && { visualTable: updated }),
        ...(updated && data.kind === "result" && { visualTableEnabled: true }),
        ...(output.length && { table }),
      };
    },
  };
}
