import { useLayoutEffect, useState, type RefObject } from "react";
import type { GridApi } from "ag-grid-community";
import type { VisualTableRow } from "../../shared/visual-table";
import type { TableFormatSelection, TableFormatTarget } from "../../shared/visual-table-format";

export type Cell = Extract<TableFormatTarget, { kind: "cell" | "headerCell" }>;
type BodyCell = Extract<Cell, { kind: "cell" }>;

export function formatCellAt(element: Element): Cell | undefined {
  const cell = element.closest(".ag-cell[col-id], .ag-header-cell[col-id]");
  const columnId = cell?.getAttribute("col-id");
  if (!cell || !columnId) return;
  if (cell.classList.contains("ag-header-cell")) return { kind: "headerCell", columnId };
  const rowId = cell.closest(".ag-row:not(.ag-row-pinned)")?.getAttribute("row-id");
  if (rowId) return { kind: "cell", rowId, columnId };
}

// Collect IDs from the displayed model, including cells virtualized out of
// the DOM, but never filtered rows, hidden fields or the pinned totals.
function rectangle(api: GridApi<VisualTableRow>, start: BodyCell, end: BodyCell): TableFormatSelection | undefined {
  if (start.rowId === end.rowId && start.columnId === end.columnId) return start;
  const first = api.getRowNode(start.rowId)?.rowIndex;
  const last = api.getRowNode(end.rowId)?.rowIndex;
  if (first == null || last == null) return;
  const columns = api.getAllDisplayedColumns().map(column => column.getColId());
  const from = columns.indexOf(start.columnId);
  const to = columns.indexOf(end.columnId);
  if (from < 0 || to < 0) return;
  const rowIds: string[] = [];
  for (let index = Math.min(first, last); index <= Math.max(first, last); index++) {
    const row = api.getDisplayedRowAtIndex(index);
    if (!row?.data || row.rowPinned) return;
    rowIds.push(row.data.id);
  }
  return { kind: "range", rowIds, columnIds: columns.slice(Math.min(from, to), Math.max(from, to) + 1) };
}

export function containsSequence(visible: { id: string }[], selected: string[]) {
  const index = visible.findIndex(item => item.id === selected[0]);
  return index >= 0 && selected.every((id, i) => visible[index + i]?.id === id);
}

export type TableCellGesture = {
  api: RefObject<GridApi<VisualTableRow> | undefined>;
  select: (selection: TableFormatSelection | undefined) => void;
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
      if (!(element instanceof Element) || element.closest(".ag-cell-inline-editing, textarea, [contenteditable=true]")) return;
      const anchor = formatCellAt(element);
      if (anchor?.kind !== "cell") return;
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
        const top = Math.max(box.top, header?.bottom ?? box.top);
        const bottom = totals?.height ? Math.min(box.bottom, totals.top) : box.bottom;
        // Once the grid captures the pointer, event.target is the grid itself.
        const hit = doc.elementFromPoint?.(
          Math.max(box.left + 2, Math.min(box.right - 2, x)),
          Math.max(top + 2, Math.min(bottom - 2, y)),
        ) ?? pointer.target;
        const cell = hit instanceof Element && grid.contains(hit) ? formatCellAt(hit) : undefined;
        if (cell?.kind === "cell" && (cell.rowId !== last.rowId || cell.columnId !== last.columnId)) {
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
        if (!viewport || pointer.type !== "pointermove") return;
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
        select(commit ? selection : undefined);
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
