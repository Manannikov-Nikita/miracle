import type {
  Column,
  ColumnResizedEvent,
  GridApi,
  IRowNode,
} from "ag-grid-community";
import { subscribeFonts } from "../font-preferences";
import {
  fitTableColumnWidths,
  measureTableColumns,
} from "./table-column-widths";

const preferredWidths = new WeakMap<Column, number>();
const wrappedWidths = new WeakMap<Column, number>();

export function preferredColumnWidth(column: Column) {
  return (
    preferredWidths.get(column) ??
    column.getColDef().width ??
    column.getMinWidth()
  );
}

function measurePage<T>(host: HTMLElement, api: GridApi<T>) {
  const automatic = api
    .getDisplayedCenterColumns()
    .filter((column) => column.getFlex());
  if (!automatic.length) return;
  const rows: IRowNode<T>[] = [];
  api.forEachNodeAfterFilterAndSort((row) => rows.push(row));
  const total = api.getPinnedBottomRow(0);
  const columns = automatic.map((column) => {
    const definition = column.getColDef();
    const header = definition.headerComponentParams;
    const value = (rowNode: IRowNode<T>) =>
      api.getCellValue({ rowNode, colKey: column, useFormatter: true }) ?? "";
    return {
      name: definition.headerName ?? "",
      controlsWidth:
        header?.reserveActions || (header?.editable && header.openAction)
          ? 48
          : header?.sortable
            ? 24
            : 0,
      *values() {
        for (const row of rows) yield value(row);
      },
      summary: total && value(total),
    };
  });
  const widths = measureTableColumns(host, columns, automatic[0].getMaxWidth());
  widths?.preferred.forEach((width, index) => {
    const column = automatic[index];
    preferredWidths.set(column, Math.max(column.getMinWidth(), width));
    if (widths.wrapped) wrappedWidths.set(column, widths.wrapped[index]);
  });
}

/** Keep AG Grid responsible for actual widths, including during manual drags.
 * Flex weights are local to the viewport and never become authored widths. */
function fitColumns<T>(api: GridApi<T>) {
  const center = api.getDisplayedCenterColumns();
  const automatic = center.filter((column) => column.getFlex());
  if (automatic.length < 2 || !preferredWidths.has(automatic[0])) return;
  // The center viewport already excludes frozen columns and the scrollbar.
  const { left, right } = api.getHorizontalPixelRange();
  if (right <= left) return;
  const fixed = center.reduce(
    (sum, column) => sum + (column.getFlex() ? 0 : column.getActualWidth()),
    0,
  );
  const widths = fitTableColumnWidths(
    right - left - fixed,
    automatic.map(preferredColumnWidth),
    automatic[0].getMinWidth(),
    automatic[0].getMaxWidth(),
    wrappedWidths.has(automatic[0])
      ? automatic.map(
          (column) => wrappedWidths.get(column) ?? preferredColumnWidth(column),
        )
      : undefined,
  );
  if (automatic.every((column, i) => column.getActualWidth() === widths[i]))
    return;
  const state = automatic.map((column, i) => ({
    colId: column.getColId(),
    flex: widths[i],
  }));
  if (state.some(({ flex }, i) => automatic[i].getFlex() !== flex))
    api.applyColumnState({ state });
}

/** Re-measure once per page or font change, never for every pointer move. */
export function observeTableColumnWidths<T>(
  host: HTMLElement,
  api: GridApi<T>,
) {
  const view = host.ownerDocument.defaultView;
  if (!view) return;
  const fit = () => {
    if (!api.isDestroyed()) fitColumns(api);
  };
  const measure = () => {
    if (api.isDestroyed()) return;
    measurePage(host, api);
    fit();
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
    view.cancelAnimationFrame(frame);
    unsubscribe();
    host.ownerDocument.fonts?.removeEventListener?.("loadingdone", measure);
    observer?.disconnect();
    if (!api.isDestroyed()) api.removeEventListener("columnResized", onResize);
  };
}
