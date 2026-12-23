import { expect, it, vi } from "vitest";
import { createSortedResultPage } from "../src/server/sorted-result-page.js";
import { sortResultRows } from "../src/shared/result-sort.js";
import type { Cell, ResultSet } from "../src/shared/types.js";

const examples: [string, Cell[]][] = [
  [
    "Decimal(38,9)",
    [
      "-1e1000",
      "1.01",
      "-1.01",
      "1",
      "-1",
      0,
      "0.000",
      null,
      "1.012",
      "-1.012",
      "bad",
      "1e-1000",
      "-1e-1000",
      "9223372036854775807",
      "9223372036854775808",
      "1.00",
      "-01.0100",
    ],
  ],
  [
    "DateTime64(9)",
    [
      "0000-01-01",
      "2026-01-01 20:00:00.000000002",
      "2026-01-01 20:00:00.000000001",
      "2026-01-01 21:00:00.000000001+01:00",
      "9999-12-31",
      null,
      "1960-05-02",
      "invalid",
    ],
  ],
  [
    "VARCHAR",
    ["Z", "🍀", "Я", "😀", "\uE000", "a", "ab", "a\0", "", null, { a: 2 }],
  ],
];
it.each(examples)(
  "reuses one projection and matches exact stable JS ordering of %s",
  async (type, values) => {
    const rows = Array.from({ length: 1507 }, (_, i) => [
      i,
      values[i % values.length],
    ]);
    const result: ResultSet = {
      id: "stored",
      rowCount: rows.length,
      byteCount: Buffer.byteLength(JSON.stringify(rows)),
      columns: [
        { id: "id", name: "order", type: "INTEGER" },
        { id: "value", name: "value", type },
      ],
      source: { sql: "select 1", connectionId: "gone" },
      createdAt: "now",
    };
    const read = vi.fn(async (_id: string, start: number, count: number) =>
      rows.slice(start, start + count),
    );
    const sorted = createSortedResultPage(read);
    try {
      for (const direction of ["asc", "desc"] as const) {
        read.mockClear();
        const pages = await Promise.all(
          [0, 500, 1000, 1500].map((offset) =>
            sorted(result, offset, 500, [{ index: 1, direction }]),
          ),
        );
        expect(pages.flat()).toEqual(
          sortResultRows(rows, result.columns[1], 1, direction),
        );
        expect(read).toHaveBeenCalledTimes(4);
        await sorted(result, 10, 4, [{ index: 1, direction }]);
        expect(read).toHaveBeenCalledTimes(4);
      }
    } finally {
      sorted.clear();
    }
  },
);
