import type { GridApi, IRowNode } from "ag-grid-community";
import { tableRowWindow } from "./table-row-window";
import { bindTableScroll } from "../table-scroll";
import {
  syncTableMinimumWidth,
  tableColumnContentWidths,
} from "./board-table-column-sizing";

export const boardTableGridDimensions = { headerHeight: 36, rowHeight: 30 } as const;

const grids = new WeakMap<HTMLElement, GridApi>();
const stretchedRows = new WeakMap<IRowNode, { natural: number; height: number }>();
const editorHeights = new WeakMap<IRowNode, number>();
const rowLayouts = new WeakMap<GridApi, (heights: Map<IRowNode, number>) => void>();
const scrollbarWidths = new WeakMap<HTMLElement, { zoomed: boolean; width: number }>();
const activeFits = new WeakMap<HTMLElement, () => void>();
const tableChrome = [
  ".sql-table-toolbar",
  ".sql-table-filters",
  ".sql-table-error",
  ".sql-table-footer",
  ".sql-table-query",
].join(", ");

type TableContentSize = { width: number; height: number };

/** Keep the authored size separate from the space needed by a live draft. */
export function observeBoardTableHeight(
  content: HTMLElement,
  elements: HTMLElement[],
  measure: (article: HTMLElement, natural: boolean) => number | undefined,
  stretch: (article: HTMLElement, fill: boolean) => void,
) {
  const article = content.closest<HTMLElement>("article[data-canvas-table]");
  const node = article?.parentElement;
  if (!article || !node?.classList.contains("react-flow__node")) return;
  const view = content.ownerDocument.defaultView;
  if (!view) return;
  const api = grids.get(content);
  let frame = 0;
  const property = "--board-table-content-height";
  const wrappedProperty = "--board-table-wrapped-height";
  const refresh = (fill: boolean) => {
    if (!article.offsetWidth) return;
    // Auto-fit both axes without replacing the viewport saved for scrolling.
    // Always use natural row heights here so a previous fill can shrink again.
    const allRows = api && content.dataset.tableScrollable === "false";
    const limit = Number(article.dataset.tableGrowLimit);
    const grow = allRows || (limit > 0 && api && content.dataset.tableScrollable !== "true" && hasTallRows(api));
    if (!grow) node.style.removeProperty(wrappedProperty);
    if (fill && !grow) return;
    const height = measure(article, fill);
    if (height === undefined) return;
    if (grow) node.style.setProperty(wrappedProperty, Math.ceil(allRows ? height : Math.min(height, limit)) + "px");
    if (!fill) node.style.setProperty(property, Math.ceil(height) + "px");
  };
  const update = () => {
    frame = 0;
    if (!article.offsetWidth || api?.isDestroyed()) return;
    if (api) syncTableMinimumWidth(article, content, api);
    const fill = article.dataset.tableFillHeight === "true" &&
      Boolean(api?.getDisplayedRowCount() ?? content.querySelector(".table-view-row"));
    if (fill) node.style.removeProperty(property);
    stretch(article, fill);
    refresh(fill);
  };
  const schedule = () => {
    if (!frame) frame = view.requestAnimationFrame(update);
  };
  api?.addEventListener("modelUpdated", schedule);
  api?.addEventListener("columnResized", schedule);
  api?.addEventListener("displayedColumnsChanged", schedule);
  const observer = view.ResizeObserver && new view.ResizeObserver(schedule);
  for (const element of [article, content, ...elements]) observer?.observe(element);
  // A caption can wrap inside an already stretched row without changing
  // the row's outer bounds. Follow the sizing wrappers as columns enter view.
  const watchCaptions = () => {
    if (!observer || !api) return;
    for (const wrapper of content.querySelectorAll(".ag-header-cell-comp-wrapper"))
      observer.observe(wrapper);
  };
  watchCaptions();
  api?.addEventListener("virtualColumnsChanged", watchCaptions);
  // A refresh can finish without changing the displayed number of rows.
  const pending = new MutationObserver(schedule);
  pending.observe(content, {
    attributes: true,
    attributeFilter: ["data-board-table-size-pending", "data-table-scrollable", "data-plain-first-row-height"],
  });
  pending.observe(article, { attributes: true, attributeFilter: ["data-table-fill-height", "data-table-grow-limit"] });
  update();
  const disconnect = () => {
    if (api && !api.isDestroyed()) {
      api.removeEventListener("modelUpdated", schedule);
      api.removeEventListener("columnResized", schedule);
      api.removeEventListener("virtualColumnsChanged", watchCaptions);
      api.removeEventListener("displayedColumnsChanged", schedule);
    }
    view.cancelAnimationFrame(frame);
    observer?.disconnect();
    pending.disconnect();
    node.style.removeProperty(property);
    node.style.removeProperty(wrappedProperty);
    node.style.removeProperty("--board-table-content-width");
  };
  return { refresh, disconnect };
}

// A long single-line table can intentionally scroll. Extra space distributed
// by a manual resize isn't a line break and must never lock in the old height.
function hasTallRows(api: GridApi) {
  const minimum = api.getSizesForCurrentTheme().rowHeight;
  for (let i = 0; i < api.getDisplayedRowCount(); i++) {
    const row = api.getDisplayedRowAtIndex(i);
    if (row && naturalRowHeight(row, minimum) > minimum) return true;
  }
  return false;
}

function naturalRowHeight(row: IRowNode, minimum: number) {
  const previous = stretchedRows.get(row);
  // AG Grid measures wrapped content again when column widths or values change.
  // A larger font's minimum can exactly match the old stretched height.
  return previous && previous.height === row.rowHeight
    ? Math.max(previous.natural, minimum)
    : row.rowHeight ?? minimum;
}

/** A delayed native auto-height pass can still have the pre-edit value.
 * Keep its minimum in sync with the current draft and the board's fill. */
export function liveTableRowHeight(row: IRowNode, minimum: number, wrap: boolean) {
  const fill = wrap ? stretchedRows.get(row)?.height : undefined;
  return Math.max(minimum, editorHeights.get(row) ?? 0, fill ?? 0);
}

function wrappedHeight(container: Element, minimum: number) {
  let height = minimum;
  for (const wrapper of container.querySelectorAll<HTMLElement>(
    ".ag-cell-auto-height:not(.ag-cell-inline-editing) > .ag-cell-wrapper",
  )) {
    height = Math.max(height, wrapper.offsetHeight + verticalInsets(wrapper.parentElement!));
  }
  return height;
}

/** Read the natural wrappers, never the filled cell boxes. A single batch of
 * line breaks can move several rows while the total page height stays fixed. */
export function observeWrappedRows<T>(
  grid: HTMLElement,
  api: GridApi<T>,
  minimum: (row: IRowNode<T>) => number,
) {
  const selector = ".ag-cell-auto-height > .ag-cell-wrapper";
  const last = new WeakMap<Element, number>();
  const observer = new ResizeObserver(entries => {
    if (api.isDestroyed() || !grid.offsetWidth) return;
    const changed = new Map<IRowNode<T>, HTMLElement>();
    for (const { target, contentRect } of entries) {
      if (last.get(target) === contentRect.height) continue;
      last.set(target, contentRect.height);
      const container = target.closest<HTMLElement>(".ag-row[row-index]:not(.ag-row-pinned)");
      if (!container || !grid.contains(container)) continue;
      const row = api.getDisplayedRowAtIndex(Number(container.getAttribute("row-index")));
      if (row && !target.parentElement?.classList.contains("ag-cell-inline-editing"))
        changed.set(row, container);
    }
    const heights = new Map<IRowNode, number>();
    for (const [row, container] of changed) {
      const base = minimum(row);
      const height = wrappedHeight(container, Math.max(base, editorHeights.get(row) ?? 0));
      if (height !== naturalRowHeight(row, 0)) heights.set(row, height);
    }
    if (heights.size) rowLayouts.get(api)?.(heights);
  });
  // AG Grid virtualizes rows and can replace a wrapper without replacing its row.
  const watch = (node: Node, added: boolean) => {
    if (!(node instanceof HTMLElement)) return;
    const update = (wrapper: Element) => {
      if (added) observer.observe(wrapper);
      else {
        observer.unobserve(wrapper);
        last.delete(wrapper);
      }
    };
    if (node.classList.contains("ag-cell-wrapper")) update(node);
    else for (const wrapper of node.querySelectorAll(selector)) update(wrapper);
  };
  const changes = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.removedNodes) watch(node, false);
      for (const node of record.addedNodes) watch(node, true);
    }
  });
  changes.observe(grid, { childList: true, subtree: true });
  watch(grid, true);
  return () => {
    changes.disconnect();
    observer.disconnect();
  };
}

/** AG Grid pauses auto-height measurement for the cell being edited. */
export function previewTableRowHeight(api: GridApi, row: IRowNode, cell: HTMLElement) {
  const minimum = api.getSizesForCurrentTheme().rowHeight;
  const original = naturalRowHeight(row, minimum);
  const container = cell.closest(".ag-row");
  const wrapped = cell.classList.contains("ag-cell-auto-height");
  return {
    resize(content: number) {
      if (api.isDestroyed()) return;
      const draft = Math.max(wrapped ? minimum : original, content + verticalInsets(cell));
      if (editorHeights.get(row) === draft) return;
      editorHeights.set(row, draft);
      const height = wrapped && container ? wrappedHeight(container, draft) : draft;
      if (naturalRowHeight(row, minimum) === height) return;
      rowLayouts.get(api)?.(new Map([[row, height]]));
      if (row.rowIndex !== null) api.ensureIndexVisible(row.rowIndex);
    },
    restore() {
      if (!editorHeights.delete(row)) return;
      // Destruction may happen during a grid redraw. Read the actual displayed
      // value after the editor leaves, including on Escape.
      queueMicrotask(() => {
        if (api.isDestroyed() || editorHeights.has(row) || row.rowIndex === null) return;
        const height = wrapped && container?.isConnected
          ? wrappedHeight(container, minimum)
          : original;
        if (naturalRowHeight(row, minimum) !== height || cell.closest('[data-table-scrollable="false"]'))
          rowLayouts.get(api)?.(new Map([[row, height]]));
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

/** AG Grid renders the editable first row in its header even without headings.
 * Keep its authored minimum and wrapped text separate from the previous fill.
 * Only the excess is subtracted so the measured border stays in the layout. */
function plainFirstRow(grid: HTMLElement, api: GridApi, headerHeight: number) {
  const minimum = Number(grid.dataset.plainFirstRowHeight);
  if (!minimum) return;
  let natural = minimum;
  for (const column of api.getAllDisplayedColumns())
    natural = Math.max(natural, column.getAutoHeaderHeight() ?? 0);
  return { minimum, natural, extra: Math.max(0, headerHeight - natural) };
}

/** Leave real headings, pinned totals and scrollbars at their measured heights. */
function stretchGridRows(
  grid: HTMLElement,
  api: GridApi,
  fill: boolean,
  wasStretched: boolean,
  measured?: Map<IRowNode, number>,
) {
  const viewport = grid.querySelector<HTMLElement>(".ag-grid-viewport");
  const count = api.getDisplayedRowCount();
  if (!viewport) return wasStretched;
  const sizes = api.getSizesForCurrentTheme();
  const first = plainFirstRow(grid, api, sizes.headerHeight);
  if (!count) {
    if (first && sizes.headerHeight !== first.minimum) api.setGridOption("headerHeight", first.minimum);
    return false;
  }
  // The last row includes virtualized and wrapped rows above it. A scrolling
  // page cannot need extra height, unless we first have to undo a prior fill.
  if (!wasStretched && !measured) {
    const last = api.getDisplayedRowAtIndex(count - 1);
    if (last?.rowTop != null && last.rowHeight != null &&
        last.rowTop + last.rowHeight >= viewport.clientHeight) return false;
  }
  const available = fill
    ? viewport.clientHeight + (first?.extra ?? 0) -
      pinnedHeight(grid, api, "top", sizes) -
      pinnedHeight(grid, api, "bottom", sizes)
    : 0;
  const rows: { row: IRowNode; natural: number }[] = [];
  let naturalHeight = 0;
  for (let i = 0; i < count; i++) {
    const row = api.getDisplayedRowAtIndex(i);
    if (!row) return wasStretched;
    const natural = measured?.get(row) ?? naturalRowHeight(row, sizes.rowHeight);
    rows.push({ row, natural });
    naturalHeight += natural;
  }
  const space = Math.max(0, Math.floor(available - naturalHeight));
  const sharing = count + Number(!!first);
  const extra = Math.floor(space / sharing);
  const remainder = space % sharing;
  if (first) {
    const height = extra ? first.natural + extra : first.minimum;
    if (height !== sizes.headerHeight) api.setGridOption("headerHeight", height);
  }
  let changed = false;
  rows.forEach(({ row, natural }, index) => {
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
  const viewport = host.querySelector<HTMLElement>(".ag-grid-viewport");
  const stopScroll = viewport && bindTableScroll(viewport);
  const rowWindow = tableRowWindow(host, api);
  const article = host.closest<HTMLElement>("article[data-canvas-table]");
  const sizing = observeBoardTableHeight(
    host,
    parts,
    (article, natural) => measureBoardTableContent(
      article, article.offsetWidth, article.offsetHeight, natural,
    )?.height,
    (_, fill) => {
      if (fill || stretched) stretched = stretchGridRows(host, api, fill, stretched);
      rowWindow?.update();
    },
  );
  rowLayouts.set(api, heights => {
    const fill = article?.dataset.tableFillHeight === "true";
    if (fill || stretched) {
      stretched = stretchGridRows(host, api, fill, stretched, heights);
    } else {
      for (const [row, height] of heights) row.setRowHeight(height);
      api.onRowHeightChanged();
    }
    // Redistributing free space can hide a change in natural row height
    // from ResizeObserver. Resize before the editor scrolls the active row.
    if (article?.dataset.tableGrowLimit || host.dataset.tableScrollable === "false") sizing?.refresh(fill);
  });
  return () => {
    stopScroll?.();
    sizing?.disconnect();
    rowWindow?.disconnect();
    activeFits.get(host)?.();
    rowLayouts.delete(api);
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
  // Classic scrollbars may reserve a different number of layout pixels
  // when the board switches the grid between normal and 2x rendering.
  const zoomed = !!grid.closest("[data-board-zoomed-in]");
  const cached = scrollbarWidths.get(grid);
  if (cached?.zoomed === zoomed) return cached.width;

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
  scrollbarWidths.set(grid, { zoomed, width });
  return width;
}

function tableGrid(article: HTMLElement) {
  const grid = article.querySelector<HTMLElement>(".sql-table-grid");
  if (grid && !grid.hasAttribute("data-board-table-size-pending")) return grid;
}

/** Add just the hidden width. The viewport already accounts for pinned cells
 * and the vertical scrollbar, in board pixels at any canvas zoom. */
export function measureTableWidthToFit(article: HTMLElement) {
  const grid = tableGrid(article);
  if (grid?.dataset.tableScrollable === "false") return;
  const viewport = grid
    ? grid.querySelector<HTMLElement>(".ag-grid-viewport")
    : article.querySelector<HTMLElement>('.table-view > .board-table-scroll:not([aria-busy="true"])');
  if (!viewport?.clientWidth || !article.offsetWidth) return;
  const overflow = viewport.scrollWidth - viewport.clientWidth;
  if (overflow > 0) return article.offsetWidth + overflow;
}

/** Capture the painted widths, including spare space assigned by flex, in
 * unscaled canvas pixels. Partial measurements would move the wrong edge. */
export function measureTableColumnsForResize(
  article: HTMLElement,
): { id: string; width: number }[] | undefined {
  const grid = tableGrid(article);
  const columns: { id: string; width: number }[] = [];
  if (grid) {
    const api = grids.get(grid);
    if (!api || api.isDestroyed()) return;
    for (const column of api.getAllDisplayedColumns()) {
      // AG Grid may synthesize a positional ID for a presentation-only column.
      const { colId, field } = column.getColDef();
      const id = colId ?? field;
      if (!id || id !== column.getColId()) return;
      columns.push({ id, width: column.getActualWidth() });
    }
  } else {
    const headers = article.querySelectorAll<HTMLElement>(
      '.table-view > .board-table-scroll:not([aria-busy="true"]) > table > thead > tr > th',
    );
    for (const header of headers) {
      const id = header.dataset.columnId;
      if (!id) return;
      columns.push({ id, width: header.offsetWidth });
    }
  }
  if (columns.length && columns.every(({ width }) => width > 0)) return columns;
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
  const { minimumWidth, preferredWidth, defaultWidth } = tableColumnContentWidths(columns);

  const sizes = api.getSizesForCurrentTheme();
  const rows = api.getDisplayedRowCount();
  const last = rows ? api.getDisplayedRowAtIndex(rows - 1) : undefined;
  let rowsHeight = (last?.rowTop ?? 0) + (last?.rowHeight ?? sizes.rowHeight);
  if (natural && article.dataset.tableFillHeight === "true") {
    rowsHeight -= plainFirstRow(grid, api, sizes.headerHeight)?.extra ?? 0;
    for (let i = 0; i < rows; i++) {
      const row = api.getDisplayedRowAtIndex(i);
      if (row?.rowHeight)
        rowsHeight -= row.rowHeight - naturalRowHeight(row, sizes.rowHeight);
    }
  }
  const table = grid.closest<HTMLElement>(".board-sql-table") ?? grid;
  // An unselected slide can clip the grid to a page. The remaining blank
  // space belongs to pagination, not to the table's natural height.
  const slideBody = table.closest<HTMLElement>(".presentation-node-content");
  let height = slideBody ? verticalInsets(slideBody) : Math.max(0, article.offsetHeight - table.offsetHeight);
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
    grid.dataset.tableScrollable !== "false" && (horizontalOverflow || height > targetHeight)
      ? scrollbarWidth(grid) : 0;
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
  if (!grid || !api || !size || !view || !api.getDisplayedRowCount() || grid.querySelector("[data-table-window]"))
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
  const { headerHeight } = api.getSizesForCurrentTheme();
  const header = gridPartHeight(host, ".ag-header", headerHeight + 1) -
    (plainFirstRow(host, api, headerHeight)?.extra ?? 0);
  const summary = pinnedHeight(host, api, "bottom", { headerHeight: header, rowHeight });
  const variableHeight = wrap || host.hasAttribute("data-variable-row-height") ||
    host.querySelector(".sql-table-cell-editor");
  const heights = variableHeight ? Array.from({ length: api.getDisplayedRowCount() }, (_, i) => {
    const row = api.getDisplayedRowAtIndex(i);
    return row ? naturalRowHeight(row, rowHeight) : rowHeight;
  }) : undefined;
  return { header, summary, heights, row: rowHeight };
}
