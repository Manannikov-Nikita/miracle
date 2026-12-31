import type { Column, GridApi, IHeaderParams } from "ag-grid-community";
import { gridIdSelector, readGridId } from "./table-grid-id";

export type TableDividerDrag = {
  minDelta: number;
  maxDelta: number;
  preview: (delta: number) => void;
  finish: (delta: number) => void;
};

// The header and body share the same canvas drag. Grids outside the canvas
// (e.g. the expanded editor) keep resizing inside their own viewport.
type BeginDividerDrag = (columnId: string) => TableDividerDrag | undefined;
const canvasDividers = new WeakMap<Element, BeginDividerDrag>();
// The grid survives the width observer being replaced on each preview.
const draggingDividers = new WeakSet<GridApi>();

export function isDraggingTableDivider(api: GridApi) {
  return draggingDividers.has(api);
}

export function bindCanvasDividers(article: HTMLElement, begin: BeginDividerDrag) {
  canvasDividers.set(article, begin);
  return () => { canvasDividers.delete(article); };
}

function canvasDivider(handle: HTMLElement) {
  const article = handle.closest("article[data-canvas-table]");
  return article && canvasDividers.get(article);
}

function startColumnResize(
  api: GridApi,
  column: Column,
  handle: HTMLElement,
  start: PointerEvent,
  scale: number,
) {
  const width = column.getActualWidth();
  start.preventDefault();
  start.stopImmediatePropagation();
  const adjacent = start.shiftKey ? api.getDisplayedColAfter(column) : null;
  const pair = adjacent?.isResizable() ? adjacent : null;
  const divider = !start.shiftKey ? canvasDivider(handle)?.(column.getColId()) : undefined;
  const pairWidth = pair?.getActualWidth() ?? 0;
  const minDelta = Math.max(
    column.getMinWidth() - width,
    divider?.minDelta ?? -Infinity,
    pair ? pairWidth - pair.getMaxWidth() : -Infinity,
  );
  const maxDelta = Math.min(
    column.getMaxWidth() - width,
    divider?.maxDelta ?? Infinity,
    pair ? pairWidth - pair.getMinWidth() : Infinity,
  );
  const initial = (pair ? [column, pair] : [column]).map((col) => ({
    colId: col.getColId(),
    width: col.getActualWidth(),
    // applyColumnState ignores width when flex is present, even if it is zero.
    flex: col.getFlex() || null,
  }));
  let delta = 0;
  let moved = false;
  let committed = false;
  const drag = new AbortController();
  const { signal } = drag;
  if (start.isTrusted) handle.setPointerCapture?.(start.pointerId);
  handle.toggleAttribute("data-resizing-column", true);
  signal.addEventListener("abort", () => {
    if (divider) draggingDividers.delete(api);
    handle.removeAttribute("data-resizing-column");
    if (moved) divider?.finish(committed ? delta : 0);
  });
  const setWidths = (finished: boolean) => {
    const widths = [{ key: column, newWidth: width + delta }];
    if (pair) widths.push({ key: pair, newWidth: pairWidth - delta });
    api.setColumnWidths(widths, finished, "uiColumnResized");
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    const localDelta = Math.round((event.clientX - start.clientX) / scale);
    const next = Math.max(minDelta, Math.min(maxDelta, localDelta));
    if (next === delta) return;
    moved = true;
    delta = next;
    if (divider) {
      // Returning to the starting point restores the original flex widths.
      if (delta) draggingDividers.add(api);
      else draggingDividers.delete(api);
      divider.preview(delta);
    } else setWidths(false);
  };
  const finish = (commit: boolean) => {
    committed = commit;
    drag.abort();
    if (handle.hasPointerCapture?.(start.pointerId)) handle.releasePointerCapture(start.pointerId);
    if (!moved || divider) return;
    if (commit && delta) setWidths(true);
    else api.applyColumnState({ state: initial });
  };
  const doc = handle.ownerDocument;
  doc.addEventListener("pointermove", move, { signal });
  doc.addEventListener("pointerup", (event) => {
    if (event.pointerId !== start.pointerId) return;
    move(event);
    finish(true);
  }, { signal });
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === start.pointerId) finish(false);
  };
  doc.addEventListener("pointercancel", cancel, { signal });
  handle.addEventListener("lostpointercapture", cancel, { signal });
  doc.defaultView?.addEventListener("blur", () => finish(false), { signal });
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  }, { capture: true, signal });
  return drag;
}

/** AG Grid measures its native header drag in screen pixels. XYFlow scales the whole grid. */
export function bindScaledColumnResize({ api, column, eGridHeader }: IHeaderParams) {
  const handle = eGridHeader.querySelector<HTMLElement>(".ag-header-cell-resize");
  if (!handle) return;
  handle.classList.add("nodrag", "nopan");
  const listeners = new AbortController();
  let drag: AbortController | undefined;
  handle.addEventListener("pointerdown", (start) => {
    if (!start.isPrimary || start.button !== 0 || drag) return;
    const width = column.getActualWidth();
    const scale = eGridHeader.getBoundingClientRect().width / width;
    if (!Number.isFinite(scale) || scale <= 0) return;
    if (Math.abs(scale - 1) < 0.001 && (start.shiftKey || !canvasDivider(handle))) return;
    drag = startColumnResize(api, column, handle, start, scale);
    drag.signal.addEventListener("abort", () => { drag = undefined; });
  }, { capture: true, signal: listeners.signal });
  // A touch pointer also generates touchstart, which would start AG Grid's fallback drag.
  handle.addEventListener("touchstart", (event) => {
    if (drag) event.stopImmediatePropagation();
  }, { capture: true, signal: listeners.signal });
  return () => {
    listeners.abort();
    drag?.abort();
  };
}

const dividerRadius = 5;

/** Hit either side of the same divider, in screen pixels even on a zoomed canvas. */
function cellDivider(host: HTMLElement, api: GridApi, event: PointerEvent) {
  const target = event.target;
  if (!(target instanceof Element) || !host.contains(target) ||
      target.closest(".ag-header-cell-resize, .ag-cell-inline-editing, button, input, textarea, [contenteditable=true]")) return;
  // The header clips its grip at the cell edge. Cover the other side of
  // that same divider without taking over the grip's own pointer events.
  const cell = target.closest(".ag-cell[col-id], .ag-header-cell[col-id]") ??
    // At a horizontal rule the row itself can be the hit target.
    (target.closest(".ag-row") && Array.from(target.querySelectorAll(".ag-cell[col-id]"))
      .find(item => Math.abs(item.getBoundingClientRect().right - event.clientX) <= dividerRadius));
  if (!cell) return;
  const box = cell.getBoundingClientRect();
  const left = event.clientX < box.left + box.width / 2;
  const edge = left ? box.left : box.right;
  if (!box.width || Math.abs(event.clientX - edge) > Math.min(dividerRadius, box.width / 4)) return;
  const current = api.getColumn(readGridId(cell, "col-id")!);
  if (!current) return;
  const column = left ? api.getDisplayedColBefore(current) : current;
  if (!column?.isResizable() || !api.getDisplayedColAfter(column)) return;
  const rect = host.getBoundingClientRect();
  if (edge <= rect.left || edge >= rect.right) return;
  // A frozen column can hide a scrolled divider. Only use its visible boundary.
  const header = host.querySelector(".ag-header-cell" + gridIdSelector("col-id", column.getColId()));
  const bounds = header?.getBoundingClientRect();
  if (!bounds?.width || Math.abs(bounds.right - edge) > 1) return;
  const scale = bounds.width / column.getActualWidth();
  if (!Number.isFinite(scale) || scale <= 0) return;
  return { column, scale };
}

export function bindBodyColumnResize(host: HTMLElement, api: GridApi, enabled: () => boolean) {
  const listeners = new AbortController();
  const capture = { signal: listeners.signal, capture: true };
  let drag: AbortController | undefined;
  const clear = () => {
    if (!drag) host.removeAttribute("data-column-resize");
  };
  host.addEventListener("pointermove", event => {
    if (drag) return;
    if (event.buttons || event.pointerType === "touch" || !enabled()) return clear();
    host.toggleAttribute("data-column-resize", !!cellDivider(host, api, event));
  }, capture);
  host.addEventListener("pointerleave", clear, capture);
  host.addEventListener("scroll", clear, capture);
  // Capture before the grid's range selector. Capture the pointer on the
  // stable grid host, since a resized cell can disappear during virtualization.
  host.parentElement!.addEventListener("pointerdown", event => {
    if (drag || !event.isPrimary || event.button || event.pointerType === "touch" ||
        event.ctrlKey || event.metaKey || event.altKey || !enabled()) return;
    const hit = cellDivider(host, api, event);
    if (!hit) return clear();
    host.toggleAttribute("data-column-resize", true);
    drag = startColumnResize(api, hit.column, host, event, hit.scale);
    drag.signal.addEventListener("abort", () => {
      drag = undefined;
      clear();
    });
  }, capture);
  return () => {
    listeners.abort();
    drag?.abort();
    clear();
  };
}
