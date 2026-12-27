import type {
  TableColor,
  TableViewColumn,
  TableColumnOptions,
} from "../../shared/tableTypes";
import type { Cell, Column } from "../../shared/types";
import { defaultTableColorScale } from "../../shared/tableTypes";
import {
  formatTableCell,
  tableBarPercent,
  tableRangePercent,
} from "../../shared/tableModel";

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

type TableRange = { min: string; max: string };

/** Fade both ends into the actual row fill, preserving striping and slide transparency. */
export function tableScaleTint(
  value: Cell,
  options: TableColumnOptions,
  range?: TableRange,
) {
  if (options.display !== "color-scale" || !range) return;
  const percent = tableRangePercent(value, range);
  if (percent === undefined || percent === 50) return;
  const scale = options.colorScale ?? defaultTableColorScale;
  return {
    color: percent < 50 ? scale.min : scale.max,
    amount: (Math.abs(percent - 50) / 50) * 0.4,
  };
}

export function tableCellBackground(
  value: Cell,
  options: TableColumnOptions,
  range: TableRange | undefined,
  tint?: string,
) {
  const mix =
    options.display === "color-background" && tint
      ? { color: tint, amount: 0.2 }
      : tableScaleTint(value, options, range);
  if (mix)
    return `color-mix(in srgb, ${mix.color} ${mix.amount * 100}%, var(--table-cell-background, var(--sql-table-bg, var(--table-surface, var(--board-bg, #202329)))))`;
}

export function tableValueAlignment(value: Cell, numeric: boolean) {
  return value === null ? "center" : numeric ? "right" : "left";
}

export function tableGridCellStyle(
  value: Cell,
  column: Column,
  options: TableColumnOptions,
  numeric: boolean,
  range?: TableRange,
) {
  const { color } = formatTableCell(value, column, options);
  const tint = color && tablePalette[color];
  const autoAlign = tableValueAlignment(value, numeric);
  const bar =
    options.display === "bar" && range && value !== null
      ? tableBarPercent(value, range)
      : undefined;
  return {
    textAlign: options.align ?? `var(--table-row-align, ${autoAlign})`,
    color: options.display === "color-text" && tint ? tint : "",
    backgroundColor: tableCellBackground(value, options, range, tint) ?? "",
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
