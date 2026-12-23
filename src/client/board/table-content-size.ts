import type { GridApi, IRowNode } from "ag-grid-community";
import {
  hasAutomaticWidth,
  minimumColumnWidth,
  naturalColumnWidth,
  preferredColumnWidth,
} from "./board-table-column-sizing";

export const boardTableGridDimensions = { headerHeight: 36, rowHeight: 30 } as const;

const grids = new WeakMap<HTMLElement, GridApi>();
const stretchedRows = new WeakMap<IRowNode, { natural: number; height: number }>();
const scrollbarWidths = new WeakMap<HTMLElement, number>();
const activeFits = new WeakMap<HTMLElement, () => void>();
const tableChrome = [
  ".sql-table-toolbar",
  ".sql-table-filters",
  ".sql-table-error",
  ".sql-table-row-notice",
  ".sql-table-footer",
  ".sql-table-query",
].join(", ");

type TableContentSize = { width: number; height: number };

/** Short tables hug their content until the user drags a vertical resize handle. */
export function observeBoardTableHeight(
  content: HTMLElement,
  elements: HTMLElement[],
  measure: (article: HTMLElement) => number | undefined,
  stretch: (article: HTMLElement, fill: boolean) => void,
) {
  const article = content.closest<HTMLElement>("article[data-canvas-table]");
  const node = article?.parentElement;
  if (!article || !node?.classList.contains("react-flow__node")) return () => {};
  const view = content.ownerDocument.defaultView;
  if (!view) return () => {};
  let frame = 0;
  const property = "--board-table-content-height";
  const update = () => {
    frame = 0;
    if (!article.offsetWidth) return;
    const fill = article.dataset.tableFillHeight === "true" &&
      Boolean(grids.get(content)?.getDisplayedRowCount() ?? content.querySelector(".table-view-row"));
    if (fill) node.style.removeProperty(property);
    stretch(article, fill);
    if (fill) return;
    const height = measure(article);
    if (height === undefined) return;
    const value = Math.ceil(height) + "px";
    if (node.style.getPropertyValue(property) !== value) node.style.setProperty(property, value);
  };
  const schedule = () => {
    if (!frame) frame = view.requestAnimationFrame(update);
  };
  const observer = view.ResizeObserver && new view.ResizeObserver(schedule);
  for (const element of [article, content, ...elements]) observer?.observe(element);
  // A refresh can finish without changing the displayed number of rows.
  const pending = new MutationObserver(schedule);
  pending.observe(content, { attributes: true, attributeFilter: ["data-board-table-size-pending"] });
  pending.observe(article, { attributes: true, attributeFilter: ["data-table-fill-height"] });
  update();
  return () => {
    view.cancelAnimationFrame(frame);
    observer?.disconnect();
    pending.disconnect();
    node.style.removeProperty(property);
  };
}

function naturalRowHeight(row: IRowNode, minimum: number) {
  const previous = stretchedRows.get(row);
  // AG Grid measures wrapped content again when column widths or values change.
  // A larger font's minimum can exactly match the old stretched height.
  return previous && previous.height === row.rowHeight
    ? Math.max(previous.natural, minimum)
    : row.rowHeight ?? minimum;
}

/** AG Grid pauses auto-height measurement for the cell being edited. The
 * preview still has to leave room for wrapped neighbours and any manual fill. */
export function previewTableRowHeight(api: GridApi, row: IRowNode, cell: HTMLElement) {
  const minimum = api.getSizesForCurrentTheme().rowHeight;
  const original = naturalRowHeight(row, minimum);
  const container = cell.closest(".ag-row");
  let preview: number | undefined;
  function setHeight(height: number) {
    stretchedRows.delete(row);
    row.setRowHeight(height);
  }
  return {
    resize(content: number) {
      if (api.isDestroyed()) return;
      let height = Math.max(minimum, content + verticalInsets(cell));
      if (container && height < original) {
        for (const other of container.querySelectorAll<HTMLElement>(
          ".ag-cell-auto-height:not(.ag-cell-inline-editing) > .ag-cell-wrapper",
        )) {
          height = Math.max(height, other.offsetHeight + verticalInsets(other.parentElement!));
        }
      }
      if (naturalRowHeight(row, minimum) === height) return;
      preview = height;
      setHeight(height);
      api.onRowHeightChanged();
      if (row.rowIndex !== null) api.ensureIndexVisible(row.rowIndex);
    },
    restore() {
      if (preview === undefined || api.isDestroyed() || preview === original ||
        naturalRowHeight(row, minimum) !== preview) return;
      setHeight(original);
      // Destruction may happen during a grid redraw. Finish that pass first.
      queueMicrotask(() => {
        if (!api.isDestroyed()) api.onRowHeightChanged();
      });
    },
  };
}

function verticalInsets(cell: HTMLElement) {
  const style = getComputedStyle(cell);
  return [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth]
    .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
}

// While columns wrap AG Grid updates the row model before painting its
// sticky containers. Never spend the pending total's space on body rows.
function pinnedHeight(
  grid: HTMLElement,
  api: GridApi,
  side: "top" | "bottom",
  sizes: { headerHeight: number; rowHeight: number },
) {
  let height = side === "top"
    ? gridPartHeight(grid, ".ag-header", sizes.headerHeight)
    : 0;
  api.forEachPinnedRow(side, row => {
    height += row.rowHeight ?? sizes.rowHeight;
  });
  return Math.max(height, gridPartHeight(grid, `.ag-grid-pinned-${side}-rows`, 0));
}

/** Leave headings, pinned totals and scrollbars at their measured heights. */
function stretchGridRows(grid: HTMLElement, api: GridApi, fill: boolean, wasStretched: boolean) {
  const viewport = grid.querySelector<HTMLElement>(".ag-grid-viewport");
  const count = api.getDisplayedRowCount();
  if (!viewport || !count) return wasStretched;
  // The last row includes virtualized and wrapped rows above it. A scrolling
  // page cannot need extra height, unless we first have to undo a prior fill.
  if (!wasStretched) {
    const last = api.getDisplayedRowAtIndex(count - 1);
    if (last?.rowTop != null && last.rowHeight != null &&
        last.rowTop + last.rowHeight >= viewport.clientHeight) return false;
  }
  const sizes = api.getSizesForCurrentTheme();
  const available = fill
    ? viewport.clientHeight -
      pinnedHeight(grid, api, "top", sizes) -
      pinnedHeight(grid, api, "bottom", sizes)
    : 0;
  const rows: IRowNode[] = [];
  let naturalHeight = 0;
  for (let i = 0; i < count; i++) {
    const row = api.getDisplayedRowAtIndex(i);
    if (!row) return wasStretched;
    rows.push(row);
    naturalHeight += naturalRowHeight(row, sizes.rowHeight);
  }
  const space = Math.max(0, Math.floor(available - naturalHeight));
  const extra = Math.floor(space / count);
  const remainder = space % count;
  let changed = false;
  rows.forEach((row, index) => {
    const natural = naturalRowHeight(row, sizes.rowHeight);
    const height = natural + extra + (index < remainder ? 1 : 0);
    if (height > natural) stretchedRows.set(row, { natural, height });
    else stretchedRows.delete(row);
    if (height === row.rowHeight) return;
    row.setRowHeight(height);
    changed = true;
  });
  if (changed) api.onRowHeightChanged();
  return space > 0;
}

export function registerBoardTableGrid<T>(host: HTMLElement, api: GridApi<T>) {
  grids.set(host, api);
  // The container tracks the entire page. The viewport alone can shrink
  // when a horizontal scrollbar appears during a width-only resize.
  const parts = Array.from(host.querySelectorAll<HTMLElement>(
    ".ag-grid-viewport, .ag-grid-scrolling-container, .ag-grid-pinned-top-rows, .ag-grid-pinned-bottom-rows",
  ));
  let stretched = false;
  const stopObserving = observeBoardTableHeight(
    host,
    parts,
    article => measureBoardTableContent(article)?.height,
    (_, fill) => {
      if (fill || stretched) stretched = stretchGridRows(host, api, fill, stretched);
    },
  );
  return () => {
    stopObserving();
    activeFits.get(host)?.();
    grids.delete(host);
  };
}

/** Offline slide export clones the DOM, so complete AG Grid's pending row and cell paint first. */
export function flushBoardTableRendering(scene: HTMLElement) {
  for (const host of scene.querySelectorAll<HTMLElement>(".sql-table-grid")) {
    const grid = grids.get(host);
    if (grid && !grid.isDestroyed()) grid.flushAllAnimationFrames();
  }
}

function gridPartHeight(grid: HTMLElement, selector: string, fallback: number) {
  const element = grid.querySelector<HTMLElement>(selector);
  return (
    element?.offsetHeight ||
    Number.parseFloat(element?.style.height ?? "") ||
    fallback
  );
}

function scrollbarWidth(grid: HTMLElement) {
  const cached = scrollbarWidths.get(grid);
  if (cached !== undefined) return cached;

  // Match AG Grid's scrollbar box so the border is counted on desktops with
  // classic scrollbars. Overlay scrollbars take up no layout space.
  const probe = grid.ownerDocument.createElement("div");
  probe.className = "ag-body-vertical-scroll-viewport ag-scrollbar-probe";
  Object.assign(probe.style, {
    width: "100px",
    height: "100px",
    overflow: "scroll",
    position: "absolute",
    visibility: "hidden",
  });
  (grid.querySelector(".ag-root") ?? grid).append(probe);
  const totalWidth = probe.offsetWidth - probe.clientWidth;
  const style = getComputedStyle(probe);
  const borders =
    (Number.parseFloat(style.borderLeftWidth) || 0) +
    (Number.parseFloat(style.borderRightWidth) || 0);
  probe.remove();
  const width = totalWidth > borders ? totalWidth : 0;
  scrollbarWidths.set(grid, width);
  return width;
}

function tableGrid(article: HTMLElement) {
  const grid = article.querySelector<HTMLElement>(".sql-table-grid");
  if (grid && !grid.hasAttribute("data-board-table-size-pending")) return grid;
}

// A fractional footer height can round down in offsetHeight. Giving that
// pixel to a body row would push the total below the viewport.
export function htmlTableHeight(table: HTMLTableElement) {
  const measured = table.offsetHeight;
  if (!measured || !table.tFoot) return measured;
  return Math.max(measured, Math.ceil(Number.parseFloat(getComputedStyle(table).height) || 0));
}

/** Includes headers, summaries and virtual row spacers from the entire displayed page. */
export function measureHtmlTableContent(article: HTMLElement, natural = false): TableContentSize | undefined {
  const viewport = article.querySelector<HTMLElement>(".table-view > .board-table-scroll");
  if (!viewport || viewport.getAttribute("aria-busy") === "true") return;
  const table = viewport.querySelector("table");
  const empty = viewport.querySelector<HTMLElement>(".board-loading");
  if (!table?.offsetHeight || (!empty && !table.querySelector(".table-view-row"))) return;
  // The difference includes the card chrome and any horizontal scrollbar.
  const tableHeight = (natural && Number(table.dataset.tableNaturalHeight)) || htmlTableHeight(table);
  let height = tableHeight + article.offsetHeight - viewport.clientHeight;
  if (empty) {
    const style = getComputedStyle(empty);
    height += empty.offsetHeight +
      (Number.parseFloat(style.marginTop) || 0) +
      (Number.parseFloat(style.marginBottom) || 0);
  }
  return {
    height: Math.ceil(height),
    width: (Number(table.dataset.tablePreferredWidth) || table.offsetWidth) +
      article.offsetWidth - viewport.clientWidth,
  };
}

/** Size of the displayed page in unscaled board pixels. */
export function measureBoardTableContent(
  article: HTMLElement,
  targetWidth = article.offsetWidth,
  targetHeight = article.offsetHeight,
  natural = false,
): TableContentSize | undefined {
  const grid = tableGrid(article);
  if (!grid) return measureHtmlTableContent(article, natural);
  const api = grids.get(grid);
  if (!api || api.isDestroyed()) return;

  const columns = api.getAllDisplayedColumns();
  if (!columns.length) return;
  let minimumWidth = 0;
  let preferredWidth = 0;
  let defaultWidth = 0;
  for (const column of columns) {
    const actualWidth = naturalColumnWidth(column);
    if (hasAutomaticWidth(column) && !column.isPinned()) {
      const minimum = minimumColumnWidth(column);
      const preferred = preferredColumnWidth(column);
      defaultWidth += column.getColDef().width ?? minimum;
      minimumWidth += minimum;
      preferredWidth += Math.min(
        column.getMaxWidth(),
        Math.max(minimum, preferred),
      );
    } else {
      minimumWidth += actualWidth;
      preferredWidth += actualWidth;
      defaultWidth += actualWidth;
    }
  }

  const sizes = api.getSizesForCurrentTheme();
  const rows = api.getDisplayedRowCount();
  const last = rows ? api.getDisplayedRowAtIndex(rows - 1) : undefined;
  let rowsHeight = (last?.rowTop ?? 0) + (last?.rowHeight ?? sizes.rowHeight);
  if (natural && article.dataset.tableFillHeight === "true") {
    for (let i = 0; i < rows; i++) {
      const row = api.getDisplayedRowAtIndex(i);
      if (row?.rowHeight)
        rowsHeight -= row.rowHeight - naturalRowHeight(row, sizes.rowHeight);
    }
  }
  const table = grid.closest<HTMLElement>(".board-sql-table") ?? grid;
  let height = Math.max(0, article.offsetHeight - table.offsetHeight);
  // Measure fixed controls independently of how much height the grid fills.
  for (const element of table.querySelectorAll<HTMLElement>(
    `:scope > :is(${tableChrome})`,
  )) {
    height += element.offsetHeight;
  }
  height +=
    rowsHeight +
    pinnedHeight(grid, api, "top", sizes) +
    pinnedHeight(grid, api, "bottom", sizes);

  const chromeWidth = Math.max(0, article.offsetWidth - grid.offsetWidth);
  const horizontalOverflow = minimumWidth + chromeWidth > targetWidth;
  const scrollbar =
    horizontalOverflow || height > targetHeight ? scrollbarWidth(grid) : 0;
  if (horizontalOverflow) height += scrollbar;
  return {
    width: Math.ceil(
      Math.max(defaultWidth, preferredWidth) + chromeWidth +
        (height > targetHeight ? scrollbar : 0),
    ),
    height: Math.ceil(height),
  };
}

/** Give AG Grid a chance to measure wrapped rows outside the viewport. */
export function measureBoardTableFit(
  article: HTMLElement,
  signal?: AbortSignal,
): TableContentSize | undefined | Promise<TableContentSize | undefined> {
  if (signal?.aborted) return;
  const grid = tableGrid(article);
  const api = grid && grids.get(grid);
  const measureNaturalSize = () =>
    measureBoardTableContent(article, article.offsetWidth, article.offsetHeight, true);
  const size = measureNaturalSize();
  const view = article.ownerDocument.defaultView;
  if (!grid || !api || !size || !view || !api.getDisplayedRowCount())
    return size;
  if (
    !api.getAllDisplayedColumns().some((column) => column.getColDef().autoHeight)
  )
    return size;

  activeFits.get(grid)?.();
  const rowBuffer = api.getGridOption("rowBuffer");
  const firstRow = api.getDisplayedRowAtIndex(0);
  const width = article.offsetWidth;
  const bufferForPage = Math.ceil(
    size.height / api.getSizesForCurrentTheme().rowHeight,
  );
  return new Promise((resolve) => {
    let frame = 0;
    let timer = 0;
    const finish = (measure: boolean) => {
      view.cancelAnimationFrame(frame);
      view.clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      activeFits.delete(grid);
      if (api.isDestroyed()) {
        resolve(undefined);
        return;
      }
      const samePage =
        grid.isConnected &&
        tableGrid(article) === grid &&
        api.getDisplayedRowAtIndex(0) === firstRow &&
        article.offsetWidth === width;
      // Recalculate from the measured cells while they are still mounted.
      if (measure && samePage) api.resetRowHeights();
      const fitted = measure && samePage ? measureNaturalSize() : undefined;
      api.setGridOption("rowBuffer", rowBuffer);
      resolve(fitted);
    };
    const cancel = () => finish(false);
    activeFits.set(grid, cancel);
    signal?.addEventListener("abort", cancel, { once: true });

    // Both board grids already paginate their data. Buffering only for this
    // measurement keeps the current grid and lets AG Grid wrap its own cells.
    api.setGridOption("rowBuffer", Math.max(rowBuffer ?? 0, bufferForPage));
    api.flushAllAnimationFrames();
    frame = view.requestAnimationFrame(() => {
      frame = view.requestAnimationFrame(() => {
        timer = view.setTimeout(() => finish(true), 0);
      });
    });
  });
}

/** Geometry in unscaled slide pixels. Use the actual, possibly multi-line
 * heading and pinned totals. Wrapped AG rows can be taller than the theme. */
export function slideGridMetrics(host: HTMLElement, rowHeight: number, wrap: boolean) {
  const api = grids.get(host);
  if (!api || api.isDestroyed()) return;
  const header = gridPartHeight(host, ".ag-header", api.getSizesForCurrentTheme().headerHeight + 1);
  const summary = pinnedHeight(host, api, "bottom", { headerHeight: header, rowHeight });
  const widths = api.getAllDisplayedColumns().reduce((sum, col) => sum + col.getActualWidth(), 0);
  const variableHeight = wrap || host.querySelector(".sql-table-cell-editor");
  const heights = variableHeight ? Array.from({ length: api.getDisplayedRowCount() }, (_, i) => {
    const row = api.getDisplayedRowAtIndex(i);
    return row ? naturalRowHeight(row, rowHeight) : rowHeight;
  }) : undefined;
  return { header, summary, heights, row: rowHeight, tooWide: widths > host.clientWidth + 1 };
}
