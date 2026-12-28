import {
  AllCommunityModule,
  ModuleRegistry,
  themeQuartz,
  type ColumnResizedEvent,
  type GridOptions,
  type IHeaderParams,
} from "ag-grid-community";
import { normalizeTableColumnWidth } from "../../shared/tableTypes";
import { boardTableGridDimensions } from "./table-content-size";

ModuleRegistry.registerModules([AllCommunityModule]);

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
    if (!Number.isFinite(scale) || scale <= 0 || Math.abs(scale - 1) < 0.001) return;
    start.preventDefault();
    start.stopImmediatePropagation();
    const adjacent = start.shiftKey ? api.getDisplayedColAfter(column) : null;
    const pair = adjacent?.isResizable() ? adjacent : null;
    const pairWidth = pair?.getActualWidth() ?? 0;
    const minDelta = Math.max(
      column.getMinWidth() - width,
      pair ? pairWidth - pair.getMaxWidth() : -Infinity,
    );
    const maxDelta = Math.min(
      column.getMaxWidth() - width,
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
    drag = new AbortController();
    const { signal } = drag;
    if (start.isTrusted) handle.setPointerCapture?.(start.pointerId);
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
      setWidths(false);
    };
    const finish = (commit: boolean) => {
      drag?.abort();
      drag = undefined;
      if (handle.hasPointerCapture?.(start.pointerId)) handle.releasePointerCapture(start.pointerId);
      if (!moved) return;
      if (commit && delta) setWidths(true);
      else api.applyColumnState({ state: initial });
    };
    const doc = eGridHeader.ownerDocument;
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

export function userResizedColumnWidths(
  event: ColumnResizedEvent,
  limits: { min: number; max: number },
): Map<string, number> {
  const widths = new Map<string, number>();
  // AG Grid 36 finishes a resize-handle double-click with an autosizeColumns event.
  const autoSized = event.source === "autosizeColumns";
  if (!event.finished || (event.source !== "uiColumnResized" && !autoSized)) return widths;
  // Shift-drag can resize two columns together. Neighbours resized by flex stay automatic.
  for (const column of event.columns ?? []) {
    if (event.flexColumns?.includes(column) || (autoSized && column.getFlex())) continue;
    const width = normalizeTableColumnWidth(column.getActualWidth(), limits);
    if (width !== undefined) widths.set(column.getColId(), width);
  }
  return widths;
}

export const boardTableGridOptions = {
  theme: themeQuartz.withParams({
    backgroundColor: "var(--sql-table-bg)",
    foregroundColor: "var(--sql-table-text)",
    headerBackgroundColor:
      "var(--sql-table-header-bg, var(--sql-table-raised))",
    borderColor: "var(--sql-table-border)",
    accentColor: "var(--sql-table-accent)",
    chromeBackgroundColor: "var(--sql-table-raised)",
    fontFamily: "var(--font-sans, system-ui, sans-serif)",
    fontSize: 12,
    spacing: 4,
    wrapperBorderRadius: 0,
  }),
  ...boardTableGridDimensions,
  enableCellTextSelection: true,
  animateRows: false,
  // The canvas already scales the grid. Position rows with top so WebKit
  // can paint the text at the canvas scale without nested row transforms.
  suppressRowTransform: true,
  // Applying new flex weights must not start a 200 ms slide on every drag frame.
  suppressColumnMoveAnimation: true,
  tooltipShowDelay: 300,
  localeText: { noRowsToShow: "Нет строк", loadingOoo: "Загрузка…" },
} satisfies GridOptions;
