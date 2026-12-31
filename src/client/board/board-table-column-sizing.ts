import type {
  ColDef,
  Column,
  ColumnResizedEvent,
  ColumnState,
  GridApi,
  IRowNode,
} from "ag-grid-community";
import { subscribeFonts } from "../font-preferences";
import { isDraggingTableDivider } from "./table-column-resize";
import {
  fillTableColumnWidths,
  fitTableColumnWidths,
  measureTableColumns,
  shrinkTableColumnWidths,
} from "./table-column-widths";

const measurements = new WeakMap<
  Column,
  {
    minimum: number;
    preferred: number;
    wrapped?: number;
  }
>();
// Grid minWidth would also block an explicit drag below the title width.
// Only suspend flex while the title needs the space. The marker expires
// when the grid replaces the definition or a user changes the actual width.
const heldWidths = new WeakMap<ColDef, number>();
// Fixed widths remain the authored values. Only their display changes, so
// re-opening a board, shrinking it or resizing again never compounds rounding.
const stretched = new WeakMap<ColDef, { basis: number; width: number }>();
const resizingCards = new WeakMap<HTMLElement, { fit?: () => void }>();

/** Native flex follows the pointer. Rebalance by content once the card settles. */
export function deferTableColumnFit(card: HTMLElement) {
  const pending: { fit?: () => void } = {};
  resizingCards.set(card, pending);
  return () => {
    if (resizingCards.get(card) !== pending) return;
    resizingCards.delete(card);
    pending.fit?.();
  };
}

export function preferredColumnWidth(column: Column) {
  return (
    measurements.get(column)?.preferred ??
    column.getColDef().width ??
    column.getMinWidth()
  );
}

export function minimumColumnWidth(column: Column) {
  return measurements.get(column)?.minimum ?? column.getMinWidth();
}

export function hasAutomaticWidth(column: Column) {
  return (
    !!column.getFlex() ||
    heldWidths.get(column.getColDef()) === column.getActualWidth()
  );
}

export function naturalColumnWidth(column: Column) {
  const actual = column.getActualWidth();
  const fill = stretched.get(column.getColDef());
  return fill?.width === actual ? fill.basis : actual;
}

/** Ignore spare space from flex and board fill so narrowing or hiding a
 * column can release space again. Pinned columns sit outside the flex area. */
export function tableColumnContentWidths(columns: Column[]) {
  let minimumWidth = 0;
  let preferredWidth = 0;
  let defaultWidth = 0;
  for (const column of columns) {
    if (hasAutomaticWidth(column) && !column.isPinned()) {
      const minimum = minimumColumnWidth(column);
      defaultWidth += column.getColDef().width ?? minimum;
      minimumWidth += minimum;
      preferredWidth += Math.min(
        column.getMaxWidth(),
        Math.max(minimum, preferredColumnWidth(column)),
      );
    } else {
      const width = naturalColumnWidth(column);
      minimumWidth += width;
      preferredWidth += width;
      defaultWidth += width;
    }
  }
  return { minimumWidth, preferredWidth, defaultWidth };
}

export function syncTableMinimumWidth(article: HTMLElement, host: HTMLElement, api: GridApi) {
  const node = article.parentElement;
  if (!node?.classList.contains("react-flow__node")) return;
  const property = "--board-table-content-width";
  if (host.dataset.tableScrollable !== "false") {
    node.style.removeProperty(property);
    return;
  }
  if (!host.offsetWidth || api.isDestroyed()) return;
  const chrome = Math.max(0, article.offsetWidth - host.offsetWidth);
  // Use the same natural size as fit-to-content, including values outside the viewport.
  const { defaultWidth, preferredWidth } = tableColumnContentWidths(api.getAllDisplayedColumns());
  node.style.setProperty(property, Math.ceil(Math.max(defaultWidth, preferredWidth) + chrome) + "px");
}

export function syncColumnWidth<T>(
  api: GridApi<T>,
  column: Column,
  width?: number,
) {
  const colId = column.getColId();
  if (width !== undefined) {
    heldWidths.delete(column.getColDef());
    if (column.getFlex() || width !== naturalColumnWidth(column)) {
      stretched.delete(column.getColDef());
      api.applyColumnState({ state: [{ colId, width, flex: null }] });
    }
  } else if (!hasAutomaticWidth(column)) {
    stretched.delete(column.getColDef());
    api.applyColumnState({ state: [{ colId, flex: 1 }] });
  }
}

function holdColumnWidths<T>(
  api: GridApi<T>,
  columns: Column[],
  widths: number[],
) {
  const state = columns.flatMap((column, i) => {
    const width = widths[i];
    if (!column.getFlex() && column.getActualWidth() === width) return [];
    heldWidths.set(column.getColDef(), width);
    return [{ colId: column.getColId(), flex: null, width }];
  });
  if (state.length) api.applyColumnState({ state });
}

function measurePage<T>(
  host: HTMLElement,
  api: GridApi<T>,
  preferredLimit?: number,
) {
  const automatic = api.getAllDisplayedColumns().filter(hasAutomaticWidth);
  if (!automatic.length) return;
  const rows: IRowNode<T>[] = [];
  api.forEachNodeAfterFilterAndSort((row) => rows.push(row));
  const total = api.getPinnedBottomRow(0);
  const columns = automatic.map((column) => {
    const definition = column.getColDef();
    const header = definition.headerComponentParams;
    const extraWidthEm = definition.context?.extraWidthEm;
    const format = definition.context?.getMeasureFormat?.();
    const value = (rowNode: IRowNode<T>) =>
      api.getCellValue({ rowNode, colKey: column, useFormatter: true }) ?? "";
    return {
      name: header?.manualCaption ?? definition.headerName ?? "",
      extraWidthEm: extraWidthEm ? (i: number) => extraWidthEm(rows[i].data) : undefined,
      headerFormat: format && header?.format,
      cellFormat: format ? (i: number) => rows[i].data && format(rows[i].data) : undefined,
      controlsWidth:
        (header?.reserveActions || header?.editable) && header?.openAction
          ? 48
          : header?.sortable || header?.reserveActions
            ? header.align === "center"
              ? 48
              : 24
            : 0,
      *values() {
        if (definition.context?.measureValues === false) return;
        for (const row of rows) yield value(row);
      },
      summary: total && value(total),
    };
  });
  const widths = measureTableColumns(
    host,
    columns,
    preferredLimit ?? automatic[0].getMaxWidth(),
  );
  if (!widths) return;
  const canWrapHeader = widths.wrapped && host.dataset.tableScrollable !== "false";
  widths.preferred.forEach((width, index) => {
    const column = automatic[index];
    // A scroll-free slide can grow with its captions and totals. Only a
    // fixed slide viewport needs to squeeze automatic headers into 3 lines.
    const min = column.getMinWidth();
    measurements.set(column, {
      minimum: canWrapHeader ? min : Math.max(min, widths.headers[index], widths.summaries[index]),
      preferred: Math.max(min, width),
      wrapped: widths.wrapped?.[index],
    });
  });
  // Frozen columns sit outside the flex viewport.
  if (canWrapHeader) return;
  const pinned = automatic.filter((column) => column.isPinned());
  if (pinned.length)
    holdColumnWidths(
      api,
      pinned,
      pinned.map((column) =>
        Math.max(column.getColDef().width ?? 0, minimumColumnWidth(column)),
      ),
    );
}

type CardSizing = "board" | "slide" | "scrollable-slide";

/** Project the authored widths onto the card without persisting the result.
 * Always restore fixed widths when a slide switches back to auto-growth. */
function fitCardColumns<T>(api: GridApi<T>, centerWidth: number, mode: CardSizing) {
  const columns = api.getAllDisplayedColumns();
  const shrinkToSlide = mode === "scrollable-slide";
  const leaveSpaceToFlex = mode === "board"
    ? columns.some(column => !column.isPinned() && hasAutomaticWidth(column)) &&
      columns.some(column => column.getColDef().wrapText && !hasAutomaticWidth(column))
    : columns.some(hasAutomaticWidth);
  if (mode !== "board" && columns.every(column => !column.isPinned() && hasAutomaticWidth(column)))
    return false;
  let available = centerWidth;
  const basis = columns.map((column) => {
    if (column.isPinned()) available += column.getActualWidth();
    else if (hasAutomaticWidth(column)) {
      const preferred = preferredColumnWidth(column);
      // Reserve room for a new automatic column next to manually sized ones.
      // Long values alone should not force those neighbours to shrink.
      return shrinkToSlide ? Math.min(preferred, column.getColDef().width ?? preferred) : preferred;
    }
    return naturalColumnWidth(column);
  });
  // A wide frozen column can temporarily consume the entire viewport on
  // shrink. Release the previous expansion before fitting the center.
  const compressed = shrinkToSlide
    ? shrinkTableColumnWidths(available, basis, columns.map(column => column.getMinWidth()))
    : undefined;
  const widths = compressed ?? (centerWidth > 0 && !leaveSpaceToFlex
    ? fillTableColumnWidths(available, basis) : undefined);
  const state: ColumnState[] = [];
  columns.forEach((column, i) => {
    const colId = column.getColId();
    const automatic = hasAutomaticWidth(column);
    const definition = column.getColDef();
    if (automatic && !column.isPinned()) {
      if (widths && column.getFlex() !== widths[i]) {
        heldWidths.delete(definition);
        state.push({ colId, flex: widths[i] });
      }
      return;
    }
    const width = widths?.[i] ?? basis[i];
    if (column.getActualWidth() === width) return;
    if (widths) stretched.set(definition, { basis: basis[i], width });
    else stretched.delete(definition);
    if (automatic) heldWidths.set(definition, width);
    state.push({ colId, width, flex: null });
  });
  if (state.length) api.applyColumnState({ state });
  return !!widths;
}

/** Automatic widths are local to the viewport and never become authored widths. */
function fitColumns<T>(api: GridApi<T>, resizing: boolean, mode?: CardSizing) {
  if (mode && !resizing) {
    const { left, right } = api.getHorizontalPixelRange();
    if (fitCardColumns(api, right - left, mode)) return;
  }
  const center = api.getDisplayedCenterColumns();
  const automatic = center.filter(hasAutomaticWidth);
  if (!automatic.length || !measurements.has(automatic[0])) return;
  // The center viewport already excludes frozen columns and the scrollbar.
  const { left, right } = api.getHorizontalPixelRange();
  if (right <= left) return;
  const fixed = center.reduce(
    (sum, column) =>
      sum + (hasAutomaticWidth(column) ? 0 : column.getActualWidth()),
    0,
  );
  const available = right - left - fixed;
  const minimums = automatic.map(minimumColumnWidth);
  const slide = measurements.get(automatic[0])?.wrapped !== undefined;
  if (!slide && minimums.reduce((sum, width) => sum + width, 0) > available) {
    holdColumnWidths(api, automatic, minimums);
    return;
  }
  const flexible = automatic.every((column) => column.getFlex());
  if (
    resizing &&
    flexible &&
    automatic.every((column, i) => column.getActualWidth() >= minimums[i])
  )
    return;
  const widths = fitTableColumnWidths(
    available,
    automatic.map(preferredColumnWidth),
    minimums,
    automatic[0].getMaxWidth(),
    slide
      ? automatic.map(
          (column) =>
            measurements.get(column)?.wrapped ?? preferredColumnWidth(column),
        )
      : undefined,
  );
  if (
    flexible &&
    automatic.every((column, i) => column.getActualWidth() === widths[i])
  )
    return;
  const state = automatic.map((column, i) => {
    heldWidths.delete(column.getColDef());
    return { colId: column.getColId(), flex: widths[i] };
  });
  if (state.some(({ flex }, i) => automatic[i].getFlex() !== flex))
    api.applyColumnState({ state });
}

/** Re-measure once per page or font change, never for every pointer move.
 * The authored limit bounds text measurement even on a board card where
 * the rendered width can grow beyond that limit to fill the card. */
export function observeTableColumnWidths<T>(
  host: HTMLElement,
  api: GridApi<T>,
  preferredLimit?: number,
) {
  const view = host.ownerDocument.defaultView;
  if (!view) return;
  const card = host.closest<HTMLElement>("[data-board-table-card]");
  const slide = !card && host.closest<HTMLElement>("article[data-canvas-table]");
  const fit = () => {
    // A divider preview already specifies every painted width. Fitting to
    // the previous viewport would redistribute its delta to the neighbours.
    if (api.isDestroyed() || isDraggingTableDivider(api)) return;
    const pending = card && resizingCards.get(card);
    if (pending) pending.fit = fit;
    // A side drag fixes the displayed widths. A subsequent corner drag
    // should still fill the slide card even when no flex column is left.
    const mode = card ? "board" : slide
      ? host.dataset.tableScrollable === "true" ? "scrollable-slide" : "slide"
      : undefined;
    fitColumns(api, !!pending, mode);
  };
  const measure = () => {
    if (api.isDestroyed()) return;
    measurePage(host, api, preferredLimit);
    fit();
    // A changed caption or total can release space without resizing a flex column.
    const article = host.closest<HTMLElement>("article[data-canvas-table]");
    if (article) syncTableMinimumWidth(article, host, api);
  };
  const frame = view.requestAnimationFrame(measure);
  const unsubscribe = subscribeFonts(measure);
  host.ownerDocument.fonts?.addEventListener?.("loadingdone", measure);
  const header = host.querySelector<HTMLElement>(".ag-header");
  const gridArea = host.closest<HTMLElement>(".sql-table-grid-area");
  const observer =
    view.ResizeObserver &&
    new view.ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (target === header && gridArea && header.offsetHeight)
          gridArea.style.setProperty(
            "--sql-table-measured-header-height",
            `${header.offsetHeight}px`,
          );
        if (target === host) fit();
      }
    });
  observer?.observe(host);
  if (header && gridArea) observer?.observe(header);
  const onResize = (event: ColumnResizedEvent<T>) => {
    if (event.source === "flex") fit();
  };
  api.addEventListener("columnResized", onResize);
  return () => {
    const pending = card && resizingCards.get(card);
    if (pending?.fit === fit) delete pending.fit;
    view.cancelAnimationFrame(frame);
    unsubscribe();
    host.ownerDocument.fonts?.removeEventListener?.("loadingdone", measure);
    observer?.disconnect();
    if (!api.isDestroyed()) api.removeEventListener("columnResized", onResize);
  };
}
