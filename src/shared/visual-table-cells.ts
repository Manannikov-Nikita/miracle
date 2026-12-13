import { Decimal } from "decimal.js";
import { isVisualTableNumeric } from "./visual-table.js";
import type { TableColumnOptions } from "./tableTypes.js";
import { formatTableCell } from "./tableModel.js";
import type { VisualTableColumn, VisualTableScalar } from "./visual-table.js";

/** The visual table stores decimals in at most 38 digits, including at least one integer digit. */
export function isVisualTableDecimalInput(value: string): boolean {
  if (!isVisualTableNumeric(value)) return false;
  const text = value.trim();
  const number = new Decimal(text);
  if (number.isZero() && /[1-9]/.test(text.split(/e/i, 1)[0])) return false;
  return (
    number.isFinite() &&
    Math.max(1, number.e + 1) + number.decimalPlaces() <= 38
  );
}

/** Preserve exact numeric text until DuckDB assigns the storage type. */
export function parseSqlTableCell(
  raw: unknown,
  type: VisualTableColumn["type"],
): VisualTableScalar {
  if (raw === null) return null;
  const text = String(raw ?? "");
  if (type === "text") return text;
  const value = text.trim();
  if (!value) return null;
  if (type === "boolean") {
    if (["true", "да", "1"].includes(value.toLowerCase())) return true;
    if (["false", "нет", "0"].includes(value.toLowerCase())) return false;
    throw new Error(
      "Введите true / false, да / нет или оставьте ячейку пустой.",
    );
  }
  const normalized = value.replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized))
    throw new Error("Введите число или оставьте ячейку пустой.");
  if (!isVisualTableDecimalInput(normalized))
    throw new Error(
      "Введите число, которое помещается в 38 десятичных разрядов.",
    );
  return normalized;
}

export function formatSqlTableCell(
  value: unknown,
  type: VisualTableColumn["type"],
): string {
  if (value === null || value === undefined) return "—";
  if (type === "boolean")
    return value === true ? "Да" : value === false ? "Нет" : String(value);
  if (type !== "number") return String(value);
  try {
    const number = new Decimal(String(value));
    // Huge exponents should not allocate an enormous display string.
    if (!number.isFinite() || Math.abs(number.e) > 100) return String(value);
    const [integer, decimal] = number.toFixed().split(".");
    return (
      integer.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0") +
      (decimal ? `,${decimal}` : "")
    );
  } catch {
    return String(value);
  }
}

export function formatVisualTableCell(
  value: VisualTableScalar,
  column: VisualTableColumn,
  options?: TableColumnOptions,
) {
  if (
    column.type === "number" &&
    !options?.format &&
    value !== null &&
    (options?.decimals !== undefined || Math.abs(Number(value)) >= 1000)
  )
    return formatTableCell(value, column, { ...options, format: "compact" })
      .text;
  if (options) {
    const explicit = options.format && options.format !== "auto";
    const mapped = options.mappings?.some(({ value: key }) =>
      value === null ? key === null : key === String(value),
    );
    if (
      explicit ||
      mapped ||
      (value === null && options.nullText !== undefined)
    )
      return formatTableCell(value, column, options).text;
  }
  const text = formatSqlTableCell(value, column.type);
  return value === null
    ? text
    : `${options?.prefix ?? ""}${text}${options?.suffix ?? ""}`;
}
