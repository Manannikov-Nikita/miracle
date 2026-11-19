import {
  AllCommunityModule,
  ModuleRegistry,
  themeQuartz,
  type GridOptions,
} from "ag-grid-community";

ModuleRegistry.registerModules([AllCommunityModule]);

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
