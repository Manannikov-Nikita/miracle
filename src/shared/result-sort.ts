import { isDateColumn, isNumericColumn } from "./column-types.js";
import { dateValue } from "./date-values.js";
import { decimal, rawText } from "./tableModel.js";
import type { Cell, ResultSet } from "./types.js";

function compare<T extends string | bigint>(a: T, b: T) {
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Sort raw SQL cells before paging, preserving row references and ties. */
export function sortResultRows<Row extends Cell[]>(
  rows: Row[],
  column: ResultSet["columns"][number],
  index: number,
  direction: "asc" | "desc",
): Row[] {
  const sign = direction === "asc" ? 1 : -1;

  function byKey<T>(
    keyOf: (value: Cell) => T | null | undefined,
    compareKeys: (a: T, b: T) => number,
  ): Row[] {
    const entries: { row: Row; key: T }[] = [];
    const invalid: Row[] = [];
    const nulls: Row[] = [];
    for (const row of rows) {
      const value = row[index];
      if (value == null) {
        nulls.push(row);
        continue;
      }
      const key = keyOf(value);
      if (key == null) invalid.push(row);
      else entries.push({ row, key });
    }
    // Array.sort is stable. Reverse the comparison, never the equal groups
    // or the unparseable and null tails.
    entries.sort((a, b) => sign * compareKeys(a.key, b.key));
    return entries.map(({ row }) => row).concat(invalid, nulls);
  }

  if (isDateColumn(column)) return byKey(dateValue, compare);
  if (isNumericColumn(column)) return byKey(decimal, (a, b) => a.cmp(b));
  return byKey(rawText, compare);
}
