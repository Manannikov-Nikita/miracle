import { useLayoutEffect, useState, type RefObject } from "react";
import type { GridApi } from "ag-grid-community";
import type { TableFormatSelection, TableFormatTarget } from "../../shared/visual-table-format";
import { readGridId } from "./table-grid-id";

export type Cell = Extract<TableFormatTarget, { kind: "cell" | "headerCell" }>;

export function sameCell(a: Cell, b: Cell) {
  return a.columnId === b.columnId && a.kind === b.kind &&
    (a.kind === "headerCell" || (b.kind === "cell" && a.rowId === b.rowId));
}

export type TableMenuAxes = { rowIds?: string[]; columnIds?: string[]; firstRow?: boolean };

// Only explicitly selected axes can identify multiple rows or columns.
// A rectangular range can identify at most a single row or column.
export function tableMenuAxes(selection: TableFormatSelection, hit?: Cell): TableMenuAxes | undefined {
  switch (selection.kind) {
    case "table":
      return;
    case "rows":
      if (hit && (hit.kind === "headerCell" ? !selection.includeHeader : !selection.rowIds.includes(hit.rowId))) return;
      return { rowIds: selection.rowIds, firstRow: selection.includeHeader };
    case "columns":
      if (hit && !selection.columnIds.includes(hit.columnId)) return;
      return { columnIds: selection.columnIds };
    case "cell":
    case "headerCell":
      if (hit && !sameCell(selection, hit)) return;
      return selection.kind === "cell"
        ? { rowIds: [selection.rowId], columnIds: [selection.columnId] }
        : { firstRow: true, columnIds: [selection.columnId] };
    case "header":
      if (hit && hit.kind !== "headerCell") return;
      return { firstRow: true };
    case "row":
      if (hit && (hit.kind !== "cell" || hit.rowId !== selection.rowId)) return;
      return { rowIds: [selection.rowId] };
    case "column":
      if (hit && hit.columnId !== selection.columnId) return;
      return { columnIds: [selection.columnId] };
    case "range": {
      const { rowIds, columnIds, includeHeader } = selection;
      if (hit && (!columnIds.includes(hit.columnId) ||
          (hit.kind === "headerCell" ? !includeHeader : !rowIds.includes(hit.rowId)))) return;
      return {
        rowIds: !includeHeader && rowIds.length === 1 ? rowIds : undefined,
        firstRow: includeHeader && rowIds.length === 0,
        columnIds: columnIds.length === 1 ? columnIds : undefined,
      };
    }
  }
}

export function formatCellAt(element: Element): Cell | undefined {
  const cell = element.closest(".ag-cell[col-id], .ag-header-cell[col-id]");
  const columnId = readGridId(cell, "col-id");
  if (!cell || !columnId) return;
  if (cell.classList.contains("ag-header-cell")) return { kind: "headerCell", columnId };
  const rowId = readGridId(cell.closest(".ag-row:not(.ag-row-pinned)"), "row-id");
  if (rowId) return { kind: "cell", rowId, columnId };
}

// Grid shortcuts run in capture, before AG Grid and its text editors.
export function tableKeyCell(event: KeyboardEvent) {
  const target = event.target;
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      !(target instanceof Element) || target.closest(
        "input,textarea,select,button:not(.sql-table-column-name),[contenteditable]:not([contenteditable=false])," +
        "[role=textbox],[role=combobox],.ag-cell-inline-editing",
      )) return;
  return formatCellAt(target);
}

export function tableRowTarget(cell: Cell) {
  return cell.kind === "cell"
    ? { kind: "row" as const, rowId: cell.rowId }
    : { kind: "header" as const };
}

// Collect IDs from the displayed model, including cells virtualized out of
// the DOM, but never filtered rows, hidden fields or the pinned totals.
function rectangle(api: GridApi, start: Cell, end: Cell): TableFormatSelection | undefined {
  if (sameCell(start, end)) return start;
  // Captions occupy the row before the data, with no synthetic data ID.
  const first = start.kind === "headerCell" ? -1 : api.getRowNode(start.rowId)?.rowIndex;
  const last = end.kind === "headerCell" ? -1 : api.getRowNode(end.rowId)?.rowIndex;
  if (first == null || last == null) return;
  const columns = api.getAllDisplayedColumns().map(column => column.getColId());
  const from = columns.indexOf(start.columnId);
  const to = columns.indexOf(end.columnId);
  if (from < 0 || to < 0) return;
  const rowIds: string[] = [];
  for (let index = Math.max(0, Math.min(first, last)); index <= Math.max(first, last); index++) {
    const row = api.getDisplayedRowAtIndex(index);
    if (!row?.id || row.rowPinned) return;
    rowIds.push(row.id);
  }
  return {
    kind: "range", rowIds, columnIds: columns.slice(Math.min(from, to), Math.max(from, to) + 1),
    ...((first === -1 || last === -1) && { includeHeader: true }),
  };
}

export function containsSequence(visible: { id: string }[], selected: string[], fromStart = false) {
  const index = fromStart ? 0 : visible.findIndex(item => item.id === selected[0]);
  return index >= 0 && selected.every((id, i) => visible[index + i]?.id === id);
}

export type TableCellGesture = {
  api: RefObject<GridApi | undefined>;
  select: (selection: TableFormatSelection | undefined, anchor?: Cell) => void;
  dragging: boolean;
  suppressClick: boolean;
};

/** While dragging, only repaint the outline. The grid and its formatting
 * controls need the full rectangle once, on release. */
export function useTableCellRange(grid: HTMLElement, gesture: RefObject<TableCellGesture>) {
  const [preview, setPreview] = useState<TableFormatSelection>();
  useLayoutEffect(() => {
    const state = gesture.current;
    const { api, select } = state;
    const doc = grid.ownerDocument;
    const view = doc.defaultView!;
    let cancel: (() => void) | undefined;

    const start = (down: PointerEvent) => {
      if (down.button || down.pointerType === "touch" || down.altKey || down.metaKey || down.ctrlKey || down.shiftKey) return;
      state.suppressClick = false;
      const element = down.target;
      if (!(element instanceof Element) ||
          element.closest(".ag-cell-inline-editing, textarea, [contenteditable]:not([contenteditable=false]), .ag-header-cell-resize, .sql-table-column-action")) return;
      const anchor = formatCellAt(element);
      const plainFirstRow = !!grid.closest("[data-plain-first-row]");
      if (!anchor || (anchor.kind === "headerCell" && !plainFirstRow)) return;
      cancel?.();
      // Capture stable IDs before the grid can replace the cell on focus.
      select(anchor);
      const viewport = grid.querySelector<HTMLElement>(".ag-grid-viewport");
      const listeners = new AbortController();
      const capture = { signal: listeners.signal, capture: true };
      let pointer = down;
      let last = anchor;
      let selection: TableFormatSelection = anchor;
      let frame = 0;
      const update = () => {
        frame = 0;
        if (!api.current) return;
        const { clientX: x, clientY: y } = pointer;
        const box = (viewport ?? grid).getBoundingClientRect();
        const header = grid.querySelector(".ag-header")?.getBoundingClientRect();
        const totals = grid.querySelector(".ag-grid-pinned-bottom-rows")?.getBoundingClientRect();
        const top = plainFirstRow
          ? grid.getBoundingClientRect().top
          : Math.max(box.top, header?.bottom ?? box.top);
        const bottom = totals?.height ? Math.min(box.bottom, totals.top) : box.bottom;
        // Once the grid captures the pointer, event.target is the grid itself.
        const hit = doc.elementFromPoint?.(
          Math.max(box.left + 2, Math.min(box.right - 2, x)),
          Math.max(top + 2, Math.min(bottom - 2, y)),
        ) ?? pointer.target;
        const cell = hit instanceof Element && grid.contains(hit) ? formatCellAt(hit) : undefined;
        if (cell && (cell.kind === "cell" || plainFirstRow) && !sameCell(cell, last)) {
          const next = rectangle(api.current, anchor, cell);
          if (next) {
            if (!state.dragging) {
              state.dragging = true;
              if (pointer.type === "pointermove" && pointer.isTrusted) grid.setPointerCapture(down.pointerId);
            }
            last = cell;
            selection = next;
            if (pointer.type === "pointermove") setPreview(next);
          }
        }
        if (!viewport || pointer.type !== "pointermove" || grid.dataset.tableScrollable === "false") return;
        const delta = (p: number, min: number, max: number) => {
          const margin = Math.min(16, (max - min) / 4);
          return p < min + margin ? -10 : p > max - margin ? 10 : 0;
        };
        const { scrollLeft, scrollTop } = viewport;
        viewport.scrollLeft += delta(x, box.left, box.right);
        viewport.scrollTop += delta(y, top, bottom);
        if (scrollLeft !== viewport.scrollLeft || scrollTop !== viewport.scrollTop)
          frame = view.requestAnimationFrame(update);
      };
      const clear = () => {
        listeners.abort();
        view.cancelAnimationFrame(frame);
        if (grid.hasPointerCapture?.(down.pointerId)) grid.releasePointerCapture(down.pointerId);
        if (state.dragging) setPreview(undefined);
        state.dragging = false;
        cancel = undefined;
      };
      cancel = clear;
      const finish = (commit: boolean) => {
        const moved = state.dragging;
        clear();
        if (!moved) return;
        state.suppressClick = true;
        api.current?.clearFocusedCell();
        grid.focus({ preventScroll: true });
        select(commit ? selection : undefined, anchor);
      };
      const move = (event: PointerEvent) => {
        if (event.pointerId !== down.pointerId) return;
        if (!state.dragging && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 4) {
          if (event.type === "pointerup") finish(true);
          return;
        }
        pointer = event;
        if (event.type === "pointerup") {
          view.cancelAnimationFrame(frame);
          update();
          finish(true);
        } else if (!frame) frame = view.requestAnimationFrame(update);
      };
      const abort = (event: PointerEvent) => {
        if (event.pointerId === down.pointerId) finish(false);
      };
      grid.addEventListener("selectstart", event => event.preventDefault(), capture);
      doc.addEventListener("pointermove", move, capture);
      doc.addEventListener("pointerup", move, capture);
      doc.addEventListener("pointercancel", abort, capture);
      grid.addEventListener("lostpointercapture", abort, capture);
      view.addEventListener("blur", () => finish(false), { signal: listeners.signal });
      doc.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }, capture);
    };
    grid.addEventListener("pointerdown", start, true);
    return () => {
      cancel?.();
      state.suppressClick = false;
      grid.removeEventListener("pointerdown", start, true);
    };
  }, [grid, gesture]);
  return preview;
}
