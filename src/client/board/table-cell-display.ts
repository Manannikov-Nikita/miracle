import type { TableViewColumn } from "../../shared/tableTypes";
import type { Cell } from "../../shared/types";
import { formatTableCell, formatTableSummary } from "./tableModel";

/** Static table cells share one representation across the board and slides. */
export function tableCellDisplay(
  value: Cell,
  column: TableViewColumn,
): ReturnType<typeof formatTableCell> {
  const { options } = column;
  if (
    typeof value === "boolean" &&
    !options.mappings?.some((entry) => entry.value === String(value))
  ) {
    const mark = value ? "☑" : "☐";
    return { text: `${options.prefix ?? ""}${mark}${options.suffix ?? ""}` };
  }
  return formatTableCell(
    value,
    column,
    value === null && options.nullText === undefined
      ? { ...options, nullText: "" }
      : options,
  );
}

export function tableSummaryDisplay(value: Cell, column: TableViewColumn) {
  return value === null
    ? (column.options.nullText ?? "")
    : formatTableSummary(value, column);
}
