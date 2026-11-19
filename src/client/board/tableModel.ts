import type { TableColor, TableViewColumn } from "../../shared/tableTypes";
import type { Cell } from "../../shared/types";
import { formatTableCell } from "../../shared/tableModel";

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
