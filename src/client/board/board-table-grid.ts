import {
  AllCommunityModule,
  ModuleRegistry,
  themeQuartz,
  type ColumnResizedEvent,
  type GridOptions,
} from "ag-grid-community";
import { normalizeTableColumnWidth } from "../../shared/tableTypes";
import { boardTableGridDimensions } from "./table-content-size";

ModuleRegistry.registerModules([AllCommunityModule]);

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

const fixedTableTheme = boardTableGridOptions.theme.withParams({ bodyScrollbarBorder: false });

export function tableScrollOptions(scrollable?: boolean) {
  return {
    theme: scrollable === false ? fixedTableTheme : boardTableGridOptions.theme,
    suppressHorizontalScroll: scrollable === false,
  };
}
