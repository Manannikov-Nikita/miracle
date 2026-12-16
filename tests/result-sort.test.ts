import { describe, expect, it } from "vitest";
import { sortResultRows } from "../src/shared/result-sort";
import { buildTable, createTableSpec } from "../src/shared/tableModel";
import type { Cell, Column } from "../src/shared/types";

const column = (type: string): Column => ({ id: "v", name: "Value", type });

describe("SQL result sorting", () => {
  it("orders exact integers without changing source rows or breaking ties", () => {
    const rows: Cell[][] = [
      ["a", "9007199254740993"],
      ["b", "9007199254740992"],
      ["c", null],
      ["d", "18446744073709551615"],
      ["e", "9007199254740993"],
      ["f", null],
    ];
    const before = structuredClone(rows);
    const sorted = sortResultRows(rows, column("Nullable(UInt64)"), 1, "desc");
    expect(sorted.map(([id]) => id)).toEqual(["d", "a", "e", "b", "c", "f"]);
    expect(sorted[0]).toBe(rows[3]);
    expect(rows).toEqual(before);
  });

  it("compares mixed numeric encodings before formatting or pagination", () => {
    const values = [
      "-2.001",
      "0.99999999999999999999",
      "1.00000000000000000001",
      1,
      "-2.01",
      "1e-10",
      10,
    ];
    const sorted = sortResultRows(
      values.map((v) => [v]),
      column("DECIMAL(38,20)"),
      0,
      "asc",
    );
    expect(sorted.flat()).toEqual([
      "-2.01",
      "-2.001",
      "1e-10",
      "0.99999999999999999999",
      1,
      "1.00000000000000000001",
      10,
    ]);
  });

  it.each(["asc", "desc"] as const)(
    "leaves invalid numbers before nulls in %s order",
    (direction) => {
      const rows = [[null], ["NaN"], [9], ["bad"], ["2"], [null]];
      const values = sortResultRows(
        rows,
        column("Double Precision"),
        0,
        direction,
      );
      expect(values.flat()).toEqual([
        ...(direction === "asc" ? ["2", 9] : [9, "2"]),
        "NaN",
        "bad",
        null,
        null,
      ]);
    },
  );

  const examples: [string, Cell[]][] = [
    [
      "DateTime64(9, 'UTC')",
      [
        "2026-02-01 00:00:00.000000002",
        "2026-02-01 03:00:00.000000001 +0300",
        "2026-02-01 00:00:00.000000001Z",
        null,
        "01.01.2026",
        "bad",
        "2025-02-29",
      ],
    ],
    ["VARCHAR", ["2", "10", "", "А", "a", "Z", null, "Ё"]],
    ["BOOLEAN", [true, null, false, true]],
    ["Array(Int64)", [[2], [10], [], null, [1, 2]]],
    ["JSON", [{ a: 2 }, { b: 1 }, { a: 10 }, null]],
  ];
  it.each(examples)("matches snapshot semantics for %s", (type, values) => {
    const columns = [column(type)];
    const rows = values.map((value) => [value]);
    for (const direction of ["asc", "desc"] as const) {
      const expected = buildTable(columns, rows, {
        ...createTableSpec(columns),
        sort: { column: "v", direction },
      });
      expect(sortResultRows(rows, columns[0], 0, direction)).toEqual(
        expected.rows,
      );
    }
  });
});
