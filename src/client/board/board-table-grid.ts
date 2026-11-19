import {
  AllCommunityModule,
  ModuleRegistry,
  themeQuartz,
  type ColumnResizedEvent,
  type GridOptions,
} from "ag-grid-community";
import { normalizeTableColumnWidth } from "../../shared/tableTypes";

ModuleRegistry.registerModules([AllCommunityModule]);

export function userResizedColumnWidths(
  event: ColumnResizedEvent,
  limits: { min: number; max: number },
): Map<string, number> {
  const widths = new Map<string, number>();
  if (!event.finished || event.source !== "uiColumnResized") return widths;
  // Shift-drag can resize two columns together. Neighbours resized by flex stay automatic.
  for (const column of event.columns ?? []) {
    if (event.flexColumns?.includes(column)) continue;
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
  headerHeight: 36,
  rowHeight: 30,
  enableCellTextSelection: true,
  animateRows: false,
  tooltipShowDelay: 300,
  localeText: { noRowsToShow: "Нет строк", loadingOoo: "Загрузка…" },
} satisfies GridOptions;
