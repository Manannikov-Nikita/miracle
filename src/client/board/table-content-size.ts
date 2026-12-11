import type { GridApi } from "ag-grid-community";

export const boardTableGridDimensions = { headerHeight: 36, rowHeight: 30 } as const;

const grids = new WeakMap<HTMLElement, GridApi>();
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

/** Keep a short table flush with its last row, using the authored height as a viewport limit. */
export function observeBoardTableHeight(
  content: HTMLElement,
  elements: HTMLElement[],
  measure: (article: HTMLElement) => number | undefined,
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
    const height = measure(article);
    if (height === undefined || !article.offsetWidth) return;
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
  update();
  return () => {
    view.cancelAnimationFrame(frame);
    observer?.disconnect();
    pending.disconnect();
    node.style.removeProperty(property);
  };
}

export function registerBoardTableGrid<T>(host: HTMLElement, api: GridApi<T>) {
  grids.set(host, api);
  // The scrolling container tracks the whole page, including wrapped and virtualized rows.
  const parts = Array.from(host.querySelectorAll<HTMLElement>(
    ".ag-grid-scrolling-container, .ag-grid-pinned-top-rows, .ag-grid-pinned-bottom-rows",
  ));
  const stopObserving = observeBoardTableHeight(host, parts, article =>
    measureBoardTableContent(article)?.height,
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

/** Includes headers, summaries and virtual row spacers from the entire displayed page. */
export function measureHtmlTableContent(article: HTMLElement): TableContentSize | undefined {
  const viewport = article.querySelector<HTMLElement>(".table-view > .board-table-scroll");
  if (!viewport || viewport.getAttribute("aria-busy") === "true") return;
  const table = viewport.querySelector("table");
  const empty = viewport.querySelector<HTMLElement>(".board-loading");
  if (!table?.offsetHeight || (!empty && !table.querySelector(".table-view-row"))) return;
  // The difference includes the card chrome and any horizontal scrollbar.
  let height = table.offsetHeight + article.offsetHeight - viewport.clientHeight;
  if (empty) {
    const style = getComputedStyle(empty);
    height += empty.offsetHeight +
      (Number.parseFloat(style.marginTop) || 0) +
      (Number.parseFloat(style.marginBottom) || 0);
  }
  return {
    height: Math.ceil(height),
    width: table.offsetWidth + article.offsetWidth - viewport.clientWidth,
  };
}

/** Intrinsic size of the displayed page in unscaled board pixels. */
export function measureBoardTableContent(
  article: HTMLElement,
  targetWidth = article.offsetWidth,
  targetHeight = article.offsetHeight,
): TableContentSize | undefined {
  const grid = tableGrid(article);
  if (!grid) return measureHtmlTableContent(article);
  const api = grids.get(grid);
  if (!api || api.isDestroyed()) return;

  const columns = api.getAllDisplayedColumns();
  if (!columns.length) return;
  let minimumWidth = 0;
  let preferredWidth = 0;
  for (const column of columns) {
    const actualWidth = column.getActualWidth();
    if (column.getFlex() && !column.isPinned()) {
      const minimum = column.getMinWidth();
      const preferred = column.getColDef().width ?? minimum;
      minimumWidth += minimum;
      preferredWidth += Math.min(
        column.getMaxWidth(),
        Math.max(minimum, preferred),
      );
    } else {
      minimumWidth += actualWidth;
      preferredWidth += actualWidth;
    }
  }

  const sizes = api.getSizesForCurrentTheme();
  const rows = api.getDisplayedRowCount();
  const last = rows ? api.getDisplayedRowAtIndex(rows - 1) : undefined;
  const rowsHeight = (last?.rowTop ?? 0) + (last?.rowHeight ?? sizes.rowHeight);
  let pinnedTop = 0;
  let pinnedBottom = 0;
  api.forEachPinnedRow("top", (row) => {
    pinnedTop += row.rowHeight ?? sizes.rowHeight;
  });
  api.forEachPinnedRow("bottom", (row) => {
    pinnedBottom += row.rowHeight ?? sizes.rowHeight;
  });

  const table = grid.closest<HTMLElement>(".board-sql-table") ?? grid;
  let height = Math.max(0, article.offsetHeight - table.offsetHeight);
  // Measure fixed controls independently of how much height the grid fills.
  for (const element of table.querySelectorAll<HTMLElement>(
    `:scope > :is(${tableChrome})`,
  )) {
    height += element.offsetHeight;
  }
  const top = gridPartHeight(
    grid,
    ".ag-grid-pinned-top-rows",
    gridPartHeight(grid, ".ag-header", sizes.headerHeight) + pinnedTop,
  );
  height +=
    rowsHeight +
    top +
    gridPartHeight(grid, ".ag-grid-pinned-bottom-rows", pinnedBottom);

  const chromeWidth = Math.max(0, article.offsetWidth - grid.offsetWidth);
  const horizontalOverflow = minimumWidth + chromeWidth > targetWidth;
  const scrollbar =
    horizontalOverflow || height > targetHeight ? scrollbarWidth(grid) : 0;
  if (horizontalOverflow) height += scrollbar;
  return {
    width: Math.ceil(
      preferredWidth + chromeWidth + (height > targetHeight ? scrollbar : 0),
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
  const size = measureBoardTableContent(article);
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
      const fitted =
        measure && samePage ? measureBoardTableContent(article) : undefined;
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
