import type {
  TableColor,
  TableViewColumn,
  TableColumnOptions,
} from "../../shared/tableTypes";
import type { Cell, Column } from "../../shared/types";
import { formatTableCell, tableBarPercent } from "../../shared/tableModel";

export * from "../../shared/tableModel";

export const tablePalette: Record<TableColor, string> = {
  green: "#91cbb3",
  yellow: "#e7bd7e",
  red: "#ef9c9c",
  blue: "#91b5ff",
  purple: "#c5a4eb",
};
export const summaryNames = {
  sum: "Σ",
  avg: "Среднее",
  min: "Мин",
  max: "Макс",
  count: "Кол-во",
  none: "",
};

export function tableGridCellStyle(
  value: Cell,
  column: Column,
  options: TableColumnOptions,
  numeric: boolean,
  range?: { min: string; max: string },
) {
  const { color } = formatTableCell(value, column, options);
  const tint = color && tablePalette[color];
  const autoAlign = value === null ? "center" : numeric ? "right" : "left";
  const bar =
    options.display === "bar" && range && value !== null
      ? tableBarPercent(value, range)
      : undefined;
  return {
    textAlign: options.align ?? `var(--table-row-align, ${autoAlign})`,
    color: options.display === "color-text" && tint ? tint : "",
    backgroundColor:
      options.display === "color-background" && tint
        ? `color-mix(in srgb, ${tint} 20%, var(--table-cell-background, var(--sql-table-bg)))`
        : "",
    backgroundImage:
      bar === undefined
        ? "none"
        : `linear-gradient(to right, color-mix(in srgb, ${tint || tablePalette.blue} 20%, transparent) ${bar}%, transparent ${bar}%)`,
  };
}

export function formatTableSummary(value: Cell, column: TableViewColumn) {
  const options = column.options;
  return formatTableCell(value, column, {
    ...options,
    mappings: [],
    ...(options.summary === "count"
      ? { format: "number", decimals: 0, prefix: "", suffix: "" }
      : {}),
  }).text;
}
