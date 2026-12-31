import type { TableFormatSelection } from "../../shared/visual-table-format";
import { gridIdSelector, readGridId, type GridIdAttribute } from "./table-grid-id";

// Virtualization can unmount either endpoint while the middle of the range
// is still visible. Match rendered rows and columns independently by ID.
function* rendered(grid: HTMLElement, selector: string, attribute: GridIdAttribute, ids: string[]) {
  if (ids.length === 1) {
    const item = grid.querySelector(selector + gridIdSelector(attribute, ids[0]));
    if (item) yield item;
    return;
  }
  const selected = new Set(ids);
  for (const item of grid.querySelectorAll(`${selector}[${attribute}]`)) {
    if (selected.has(readGridId(item, attribute)!)) yield item;
  }
}

/** Screen coordinates, including the board's zoom and any scroll offsets. */
export function selectionBounds(grid: HTMLElement, target: TableFormatSelection) {
  if (target.kind === "table") return grid.getBoundingClientRect();
  const header = grid.querySelector(".ag-header")?.getBoundingClientRect();
  if (!header) return;
  const viewport = (grid.querySelector(".ag-grid-viewport") ?? grid).getBoundingClientRect();
  const totals = grid.querySelector(".ag-grid-pinned-bottom-rows")?.getBoundingClientRect();
  const end = totals?.height ? Math.min(totals.top, viewport.bottom) : viewport.bottom;
  const rows = "rowIds" in target ? target.rowIds : "rowId" in target ? [target.rowId] : undefined;
  const columns = "columnIds" in target ? target.columnIds : "columnId" in target ? [target.columnId] : undefined;

  const visibleTop = Math.max(grid.getBoundingClientRect().top, header.top);
  let top = visibleTop;
  let bottom = target.kind === "column" || target.kind === "columns" ? end : header.bottom;
  if (rows?.length) {
    const includeHeader = "includeHeader" in target && target.includeHeader;
    if (!includeHeader) {
      top = Infinity;
      bottom = -Infinity;
    }
    for (const row of rendered(grid, ".ag-row:not(.ag-row-pinned)", "row-id", rows)) {
      const box = row.getBoundingClientRect();
      top = Math.min(top, box.top);
      bottom = Math.max(bottom, box.bottom);
    }
    top = includeHeader ? visibleTop : Math.max(top, header.bottom, viewport.top);
    bottom = Math.min(bottom, end);
    if (bottom <= top) return;
  }

  const start = Math.max(header.left, viewport.left);
  const stop = Math.min(header.right, viewport.right);
  let left = start;
  let right = stop;
  if (columns) {
    const pinned = grid.querySelector(".ag-header .ag-grid-pinned-left-cells")?.getBoundingClientRect();
    left = Infinity;
    right = -Infinity;
    for (const heading of rendered(grid, ".ag-header-cell", "col-id", columns)) {
      const box = heading.getBoundingClientRect();
      const clipped = pinned?.width && !heading.closest(".ag-grid-pinned-left-cells")
        ? Math.max(start, pinned.right) : start;
      if (box.right <= clipped || box.left >= stop) continue;
      left = Math.min(left, Math.max(clipped, box.left));
      right = Math.max(right, Math.min(stop, box.right));
    }
  }
  if (right > left && bottom > top) return { left, top, width: right - left, height: bottom - top };
}
