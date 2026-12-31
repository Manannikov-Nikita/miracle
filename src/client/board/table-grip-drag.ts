import type { TableFormatTarget } from "../../shared/visual-table-format";
import type { InsertPosition } from "./SqlTableGridFrame";
import { readGridId } from "./table-grid-id";

export type MovableTarget = Extract<TableFormatTarget, { kind: "column" | "row" }>;

type Options = {
  grid: HTMLElement;
  layer: HTMLElement;
  grip: HTMLButtonElement;
  source: MovableTarget;
  size: number;
  onEnd: (dragged: boolean, drop?: InsertPosition) => void;
};

// Use the grid's rendered boundaries rather than a fixed row height or column
// width. Wrapped rows, pinned columns and the board zoom all affect hit testing.
function dropAt(grid: HTMLElement, source: MovableTarget, cursor: number, initial: number, min: number, max: number) {
  const column = source.kind === "column";
  const id = column ? source.columnId : source.rowId;
  const cells = grid.querySelectorAll(column
    ? ".ag-header-cell[col-id]"
    : ".ag-row[row-id]:not(.ag-row-pinned)");
  const pinnedEnd = column
    ? grid.querySelector(".ag-header .ag-grid-pinned-left-cells")?.getBoundingClientRect().right
    : undefined;
  let closest: (InsertPosition & { edge: number }) | undefined;
  let distance = Infinity;
  let ownStart: number | undefined, ownEnd: number | undefined;
  for (const cell of cells) {
    const box = cell.getBoundingClientRect();
    const start = column ? box.left : box.top;
    const end = column ? box.right : box.bottom;
    const lower = pinnedEnd && !cell.closest(".ag-grid-pinned-left-cells") ? pinnedEnd : min;
    if (end <= lower || start >= max || end <= start) continue;
    const key = readGridId(cell, column ? "col-id" : "row-id")!;
    if (key === id) {
      ownStart = start;
      ownEnd = end;
      continue;
    }
    const gap = Math.max(0, Math.max(lower, start) - cursor, cursor - end);
    if (gap >= distance) continue;
    distance = gap;
    // At the midpoint, favor swapping with the item under the pointer.
    const midpoint = (start + end) / 2;
    const before = Math.abs(cursor - midpoint) <= 1 ? cursor < initial : cursor < midpoint;
    const edge = Math.max(lower, Math.min(max, before ? start : end));
    closest = { id: key, side: before ? "before" : "after", edge };
  }
  if (ownStart !== undefined && ownEnd !== undefined &&
      (cursor >= ownStart && cursor <= ownEnd ||
        closest && closest.edge >= ownStart - 1 && closest.edge <= ownEnd + 1)) return;
  return closest;
}

export function startTableGripDrag(start: PointerEvent, {
  grid, layer, grip, source, size, onEnd,
}: Options) {
  const doc = grid.ownerDocument;
  const view = doc.defaultView!;
  const column = source.kind === "column";
  const viewport = grid.querySelector<HTMLElement>(".ag-grid-viewport");
  const controller = new AbortController();
  const { signal } = controller;
  let dragging = false;
  let frame = 0;
  let pointer = start;
  if (start.isTrusted) grip.setPointerCapture(start.pointerId);

  const draw = () => {
    frame = 0;
    const { clientX: x, clientY: y } = pointer;
    const area = grid.getBoundingClientRect();
    const bounds = layer.getBoundingClientRect();
    const header = grid.querySelector(".ag-header")?.getBoundingClientRect();
    const totals = grid.querySelector(".ag-grid-pinned-bottom-rows")?.getBoundingClientRect();
    const top = column ? area.top : Math.max(area.top, header?.bottom ?? area.top);
    const bottom = totals?.height ? totals.top : area.bottom;
    const cursor = column ? x : y;
    const min = column ? area.left : top;
    const max = column ? area.right : bottom;
    const origin = column ? bounds.left : bounds.top;
    const inside = x >= area.left - 28 && x <= area.right + 28 &&
      y >= area.top - 28 && y <= area.bottom + 28;
    const initial = column ? start.clientX : start.clientY;
    const drop = inside ? dropAt(grid, source, cursor, initial, min, max) : undefined;
    layer.dataset.moving = source.kind;
    layer.toggleAttribute("data-drop", !!drop);
    layer.style.setProperty("--move-cross", `${column ? top - bounds.top : area.left - bounds.left}px`);
    layer.style.setProperty("--move-span", `${column ? bottom - top : area.width}px`);
    layer.style.setProperty("--move-size", `${size}px`);
    layer.style.setProperty("--move-start", `${Math.max(min, Math.min(max - size, cursor - size / 2)) - origin}px`);
    if (drop) layer.style.setProperty("--move-edge", `${drop.edge - origin - 1}px`);

    // Keep virtualized destinations within reach, including while the pointer
    // is held still against a scrollable edge.
    if (inside && viewport && pointer.type === "pointermove" && grid.dataset.tableScrollable !== "false") {
      const offset = column ? "scrollLeft" : "scrollTop";
      const before = viewport[offset];
      const margin = Math.min(24, (max - min) / 4);
      if (cursor < min + margin) viewport[offset] -= 10;
      else if (cursor > max - margin) viewport[offset] += 10;
      if (before !== viewport[offset]) frame = view.requestAnimationFrame(draw);
    }
    return drop;
  };
  const cleanup = () => {
    controller.abort();
    view.cancelAnimationFrame(frame);
    if (grip.hasPointerCapture?.(start.pointerId)) grip.releasePointerCapture(start.pointerId);
    delete layer.dataset.moving;
    layer.removeAttribute("data-drop");
  };
  const finish = (drop?: InsertPosition) => {
    cleanup();
    onEnd(dragging, drop);
  };
  const update = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    pointer = event;
    if (!dragging && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) >= 4)
      dragging = true;
    if (event.type === "pointerup") {
      view.cancelAnimationFrame(frame);
      finish(dragging ? draw() : undefined);
    } else if (dragging && !frame) frame = view.requestAnimationFrame(draw);
  };
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === start.pointerId) finish();
  };
  doc.addEventListener("pointermove", update, { signal });
  doc.addEventListener("pointerup", update, { signal });
  doc.addEventListener("pointercancel", cancel, { signal });
  grip.addEventListener("lostpointercapture", cancel, { signal });
  view.addEventListener("blur", () => finish(), { signal });
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish();
  }, { capture: true, signal });
  return cleanup;
}
