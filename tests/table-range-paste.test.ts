import { expect, it, vi } from "vitest";
import { evaluateVisualTable } from "../src/client/api";
import { pasteTableRange, tablePasteRows } from "../src/client/board/table-range-paste";
import {
  createEmptyVisualTable, VISUAL_TABLE_LIMITS, visualTableCaption,
  type VisualTableResult, type VisualTableSpec,
} from "../src/shared/visual-table";

vi.mock("../src/client/api", () => ({ evaluateVisualTable: vi.fn() }));

it("pastes from the first editable caption, skips hidden columns and extends the drag order", async () => {
  const spec = createEmptyVisualTable();
  const [a, hidden, c] = spec.columns;
  const [first, second] = spec.rows!;
  spec.rowOrder = [second.id, first.id];
  hidden.name = "Скрытый";
  delete hidden.autoName;
  c.type = "boolean";
  a.type = "number";
  spec.edits.push({ rowId: second.id, columnId: a.id, value: "12" });
  const anchor = { kind: "headerCell", columnId: a.id } as const;
  const matrix = [
    ["Цена", "Есть", "Код"],
    ["", "да", "0005"],
    ["2,5", "нет", "0016"],
    ["3", "1", "0017"],
  ];
  const ids = await tablePasteRows(spec, anchor, matrix.length, undefined, new AbortController().signal);
  expect(ids).toEqual(spec.rowOrder);
  const next = pasteTableRange(spec, anchor, matrix, ids, {
    version: 1, sourceSchema: "example", columns: { [hidden.id]: { hidden: true } },
  });
  expect(next.columns.map(column => visualTableCaption(next, column))).toEqual(["Цена", "Скрытый", "Есть", "Код"]);
  const code = next.columns[3];
  expect(code.type).toBe("text");
  expect(next.edits).toEqual([
    { rowId: second.id, columnId: a.id, value: null },
    { rowId: second.id, columnId: c.id, value: true },
    { rowId: second.id, columnId: code.id, value: "0005" },
    { rowId: first.id, columnId: a.id, value: "2.5" },
    { rowId: first.id, columnId: c.id, value: false },
    { rowId: first.id, columnId: code.id, value: "0016" },
  ]);
  expect(next.rows).toHaveLength(3);
  expect(next.rows![2].values).toEqual({ [a.id]: "3", [c.id]: true, [code.id]: "0017" });
  expect(next.rowOrder).toEqual([second.id, first.id, next.rows![2].id]);
  expect(spec.rows).toHaveLength(2);
  expect(spec.edits[0].value).toBe("12");
});

const source = "11111111-1111-4111-8111-111111111111";
const sql: VisualTableSpec = {
  version: 1, sourceResultSetId: source, sourceSchema: "example", edits: [],
  columns: [
    { id: "n", name: "Цена", type: "number", sourceColumnId: "n" },
    { id: "f", name: "Сумма", type: "number", formula: '"Цена" * 2' },
  ],
};
const page: VisualTableResult = {
  columns: sql.columns, sourceRowCount: 3, totalRowCount: 3, offset: 0, limit: 2,
  rows: [0, 1].map(i => ({ id: source + ":" + i, values: {} })),
  sql: "", parameters: [], summaries: {}, elapsedMs: 0,
};
const anchor = { kind: "cell", columnId: "n", rowId: page.rows[1].id } as const;

it("uses the next SQL page before growing and overrides formulas without replacing them", async () => {
  const signal = new AbortController().signal;
  const last = source + ":2";
  vi.mocked(evaluateVisualTable).mockResolvedValueOnce({
    ...page, offset: 2, rows: [{ id: last, values: {} }],
  });
  const ids = await tablePasteRows(sql, anchor, 3, page, signal);
  expect(evaluateVisualTable).toHaveBeenCalledWith({ table: sql, rangeColumns: undefined, offset: 2, limit: 1 }, signal);
  expect(ids).toEqual([anchor.rowId, last]);
  const next = pasteTableRange(sql, anchor, [["4", "5"], ["6", "7"], ["8", "9"]], ids);
  expect(next.rows).toHaveLength(1);
  expect(next.rows![0].values).toEqual({ n: "8" });
  expect(next.edits).toContainEqual({ rowId: last, columnId: "n", value: "6" });
  expect(next.edits).toContainEqual({ rowId: next.rows![0].id, columnId: "f", value: "9" });
  expect(next.columns).toEqual(sql.columns);
});

it("rejects a stale second page instead of applying two lines to one row", async () => {
  vi.mocked(evaluateVisualTable).mockResolvedValueOnce({
    ...page, offset: 2, rows: [page.rows[1]],
  });
  await expect(tablePasteRows(sql, anchor, 2, page, new AbortController().signal)).rejects.toThrow(/изменились/);
});

it("refuses growth past either limit before applying the first value", () => {
  const { columns, manualRows } = VISUAL_TABLE_LIMITS;
  expect(() => pasteTableRange(sql, anchor, [Array(columns + 1).fill("1")], [anchor.rowId])).toThrow(/столбцов/);
  expect(() => pasteTableRange(sql, anchor, Array(manualRows + 2).fill(["1"]), [anchor.rowId])).toThrow(/строк/);
  expect(sql.edits).toEqual([]);
});
