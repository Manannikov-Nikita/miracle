import type { GridApi } from "ag-grid-community";
import type { TableCellRange, TableFormatSelection } from "../../shared/visual-table-format";
import { sameCell, tableKeyCell, tableMenuAxes, type TableMenuAxes } from "./table-cell-selection";

const horizontal = ["ArrowLeft", "ArrowRight"];
const vertical = ["ArrowUp", "ArrowDown"];
const bindings = (keys: string[]) =>
  keys.flatMap(key => ["Meta+Shift+" + key, "Control+Shift+" + key]).join(" ");
export const rowShortcuts = bindings(horizontal);
export const columnShortcuts = bindings(vertical);

export type TableSelectionSpan = { anchor: TableFormatSelection; target: TableFormatSelection };

export function tableDeleteShortcut(
  event: KeyboardEvent, active: TableFormatSelection | undefined,
): TableMenuAxes | { clear: TableCellRange } | undefined {
  if ((event.key !== "Delete" && event.key !== "Backspace") || event.defaultPrevented ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  const cell = tableKeyCell(event);
  if (!cell && !(event.target instanceof Element && event.target.matches(".sql-table-grid"))) return;
  // Grid focus can move before the queued cellFocused event arrives.
  const target = cell && (!active || active.kind === "cell" || active.kind === "headerCell") ? cell : active;
  if (!target) return;
  if (event.repeat || target.kind === "table") return {};
  const axes = tableMenuAxes(target, cell);
  if (!axes) return;
  // Only the table knows whether this range spans the full width or height.
  if (target.kind === "range") return { clear: target };
  if (target.kind === "cell" || target.kind === "headerCell") return {
    clear: { kind: "range", rowIds: axes.rowIds ?? [], columnIds: [target.columnId], includeHeader: axes.firstRow },
  };
  return axes;
}

// Each axis is either a list of IDs in display order or unrestricted.
// The caption sits before the first data row and has no persisted row ID.
type RowId = string | null;
function axes(target: TableFormatSelection) {
  const columns = "columnIds" in target ? target.columnIds
    : "columnId" in target ? [target.columnId] : undefined;
  const rows: RowId[] | undefined = "rowIds" in target
    ? (target.includeHeader ? [null, ...target.rowIds] : target.rowIds)
    : "rowId" in target ? [target.rowId]
    : target.kind === "header" || target.kind === "headerCell" ? [null] : undefined;
  return { rows, columns };
}

function selection(rows?: RowId[], columns?: string[]): TableFormatSelection {
  if (!rows) {
    if (!columns) return { kind: "table" };
    return columns.length === 1 ? { kind: "column", columnId: columns[0] } : { kind: "columns", columnIds: columns };
  }
  const first = rows[0];
  if (rows.length === 1) {
    if (!columns) return first === null ? { kind: "header" } : { kind: "row", rowId: first };
    if (columns.length === 1) return first === null
      ? { kind: "headerCell", columnId: columns[0] }
      : { kind: "cell", rowId: first, columnId: columns[0] };
  }
  const rowIds = rows.filter((id): id is string => id !== null);
  const includeHeader = first === null;
  return columns ? { kind: "range", rowIds, columnIds: columns, includeHeader }
    : { kind: "rows", rowIds, includeHeader };
}

// Move the edge opposite the starting cell. Reversing the arrow shrinks
// the selection until the anchor is reached, then grows the other side.
function step<T>(ids: T[], anchor: T, backwards: boolean, neighbour: (id: T) => T | undefined) {
  const moveStart = ids.length === 1 ? backwards : ids[0] !== anchor;
  if (moveStart !== backwards) return moveStart ? ids.slice(1) : ids.slice(0, -1);
  const next = neighbour(moveStart ? ids[0] : ids[ids.length - 1]);
  if (next === undefined) return ids;
  return moveStart ? [next, ...ids] : [...ids, next];
}

export function tableSelectionShortcut(
  event: KeyboardEvent,
  active: TableFormatSelection | undefined,
  previous: TableSelectionSpan | undefined,
  api: GridApi,
  headerRow: boolean,
): TableSelectionSpan | undefined {
  if (!event.shiftKey || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      [event.altKey, event.metaKey, event.ctrlKey].filter(Boolean).length !== 1) return;
  const across = horizontal.includes(event.key);
  if (!across && !vertical.includes(event.key)) return;
  // Grips and drag selections put focus on the grid. A keyboard selection
  // keeps it on the original cell, even as the opposite edge moves.
  if (!(event.target instanceof Element)) return;
  const onGrid = event.target.matches(".sql-table-grid");
  const cell = tableKeyCell(event);
  if (!onGrid && !cell) return;
  const origin = previous?.anchor;
  const sameFocus = onGrid || (cell && (origin?.kind === "cell" || origin?.kind === "headerCell") &&
    sameCell(origin, cell));
  const continuing = previous && previous.target === active && sameFocus ? previous : undefined;
  const current = continuing?.target ?? (onGrid ? active : cell);
  if (!current) return;
  const anchor = continuing?.anchor ?? current;
  let { rows, columns } = axes(current);
  if (!event.altKey) {
    // Completing the other axis of an existing row/column selects the table.
    return { anchor, target: across ? selection(rows) : selection(undefined, columns) };
  }

  const start = axes(anchor);
  const backwards = event.key === "ArrowLeft" || event.key === "ArrowUp";
  const delta = backwards ? -1 : 1;
  const scroll = event.target.closest<HTMLElement>(".sql-table-grid")?.dataset.tableScrollable !== "false";
  if (across && columns && start.columns) {
    columns = step(columns, start.columns[0], backwards, id => {
      const col = api.getColumn(id);
      if (!col) return;
      const next = backwards ? api.getDisplayedColBefore(col) : api.getDisplayedColAfter(col);
      return next?.getColId();
    });
    if (scroll) api.ensureColumnVisible(columns[0] === start.columns[0] ? columns[columns.length - 1] : columns[0]);
  } else if (!across && rows && start.rows) {
    rows = step(rows, start.rows[0], backwards, id => {
      const index = id === null ? -1 : api.getRowNode(id)?.rowIndex;
      if (index == null) return;
      const next = index + delta;
      if (next === -1 && !headerRow) return null;
      if (next < 0 || next >= api.getDisplayedRowCount()) return;
      return api.getDisplayedRowAtIndex(next)?.id;
    });
    if (scroll) {
      const end = rows[0] === start.rows[0] ? rows[rows.length - 1] : rows[0];
      const index = end === null ? 0 : api.getRowNode(end)?.rowIndex;
      if (index != null && index < api.getDisplayedRowCount()) api.ensureIndexVisible(index);
    }
  }
  return { anchor, target: selection(rows, columns) };
}
