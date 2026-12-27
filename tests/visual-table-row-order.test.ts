import { describe, expect, it } from "vitest";
import { refreshedSqlCard } from "../src/server/board-sql-source";
import { evaluateVisualTable, evaluateVisualTableSnapshot } from "../src/server/visual-table";
import { applyVisualTableLayout, visualTableLayout } from "../src/shared/board-table-layout";
import type { BoardNode, ResultSet } from "../src/shared/types";
import {
  createResultVisualTable,
  insertVisualTableRow,
  moveVisualTableRow,
  visualTableSpecSchema,
  type VisualTableSpec,
} from "../src/shared/visual-table";

const result: ResultSet = {
  id: "28cbf200-a1b9-4ed3-b6ea-d0db36935476",
  columns: [{ id: "qty", name: "Количество", type: "Int64" }],
  rowCount: 3,
  byteCount: 100,
  createdAt: "2026-11-13T00:00:00.000Z",
  source: {
    connectionId: "04dfc44d-ecc6-4ce2-8d83-8403bb40fb94",
    sql: "select qty from sales",
  },
};
const source = { result, rows: [[10], [20], [30]] };
const sql = (index: number) => `${result.id}:${index}`;

function mixed() {
  const table = createResultVisualTable(result);
  table.rows = [
    { id: "1", beforeSourceIndex: 1, values: { qty: 15 } },
    { id: "tail", values: { qty: 40 } },
  ];
  return table;
}

describe("visual table row order", () => {
  it("moves in either direction without modifying the original data or recording redundant moves", () => {
    const table: VisualTableSpec = {
      version: 1,
      columns: [{ id: "qty", name: "Количество", type: "number" }],
      rows: ["a", "b", "c"].map(id => ({ id, values: { qty: 7 } })),
      edits: [],
    };
    expect(moveVisualTableRow(table, 3, "a", "b", "before")).toBe(table);
    expect(moveVisualTableRow(table, 3, "c", "b", "after")).toBe(table);
    const moved = moveVisualTableRow(table, 3, "a", "c", "after");
    expect(moved.rowOrder).toEqual(["b", "c", "a"]);
    expect(table.rowOrder).toBeUndefined();
    expect(moved.rows).toBe(table.rows);
    expect(moveVisualTableRow(moved, 3, "a", "b", "before")).toEqual(table);
  });

  it("permanently clears the drag order on sort and restores the original tie-breaker", async () => {
    const table = mixed();
    table.rows![0].values.qty = 20;
    const moved = moveVisualTableRow(table, 5, sql(1), "1", "before");
    expect(moved.rowOrder).toEqual([0, 1, "1", 2, "tail"]);
    const layout = visualTableLayout(moved);
    const sorted = applyVisualTableLayout(moved, layout, {
      ...layout, sort: { column: "qty", direction: "desc" },
    });
    expect(sorted.rowOrder).toBeUndefined();
    expect(moveVisualTableRow(sorted, 5, sql(2), sql(0), "before")).toBe(sorted);
    const page = await evaluateVisualTable({ table: sorted, source });
    expect(page.rows.map(row => row.id)).toEqual(["tail", sql(2), "1", sql(1), sql(0)]);
    const cleared = visualTableSpecSchema.parse({ ...sorted, sort: undefined });
    expect(cleared.rowOrder).toBeUndefined();
    expect(cleared.rows).toEqual(table.rows);
  });

  it("keeps edits, formulas and formatting attached to SQL row IDs across filters, pages and exports", async () => {
    const table = mixed();
    table.columns.push({ id: "total", name: "Итог", type: "number", formula: "Количество * 2" });
    table.edits = [{ rowId: sql(2), columnId: "qty", value: 60 }];
    table.formatting = [{ target: { kind: "row", rowId: sql(2) }, style: { bold: true } }];
    table.filters = [{ columnId: "qty", op: "gt", value: "15" }];
    const first = moveVisualTableRow(table, 5, sql(2), "1", "before");
    const moved = visualTableSpecSchema.parse(moveVisualTableRow(first, 5, "tail", sql(0), "after"));
    expect(moved.rowOrder).toEqual([0, "tail", 2, "1", 1]);
    expect(moved.formatting).toEqual(table.formatting);
    const page = await evaluateVisualTable({ table: moved, source, offset: 1, limit: 1 });
    expect(page.sourceRowCount).toBe(5);
    expect(page.totalRowCount).toBe(3);
    expect(page.rows[0]).toMatchObject({ id: sql(2), values: { qty: "60", total: "120" } });
    const snapshot = await evaluateVisualTableSnapshot({ table: moved, source });
    expect(snapshot.rows).toEqual([["40", "80"], ["60", "120"], ["20", "40"]]);
  });

  it("inserts next to the displayed row and prunes deleted manual IDs without renumbering SQL", () => {
    const moved = moveVisualTableRow(mixed(), 5, sql(2), "1", "before");
    const inserted = insertVisualTableRow(moved, "new", 5, { rowId: sql(2), side: "after" });
    expect(inserted.index).toBe(2);
    expect(inserted.table.rowOrder).toEqual([0, 2, "new", "1", 1, "tail"]);
    const deleted = visualTableSpecSchema.parse({
      ...inserted.table, rows: inserted.table.rows!.filter(row => row.id !== "1"),
    });
    expect(deleted.rowOrder).toEqual([0, 2, "new", 1, "tail"]);
    expect(insertVisualTableRow(deleted, "end", 5).table.rowOrder)
      .toEqual([0, 2, "new", 1, "tail", "end"]);
  });

  it("rejects duplicated, missing and out-of-range keys and incomplete snapshots", async () => {
    const table = mixed();
    for (const rowOrder of [[0, 0, 2, "1", "tail"], [0, 1, 2, "tail"], [0, 1, 3, "1", "tail"]]) {
      expect(visualTableSpecSchema.safeParse({ ...table, rowOrder }).success).toBe(false);
    }
    await expect(evaluateVisualTable({ table: { ...table, rowOrder: [0, 1, "1", "tail"] }, source }))
      .rejects.toThrow(/размеру снимка/);
  });

  it("discards order when a new SQL result replaces the snapshot", () => {
    const moved = moveVisualTableRow(mixed(), 5, sql(2), sql(0), "before");
    const node: BoardNode = {
      id: "sheet", type: "artifact", position: { x: 0, y: 0 },
      data: { kind: "result", title: "Таблица", resultSetId: result.id, visualTable: moved },
    };
    const refreshed = refreshedSqlCard(
      { schemaVersion: 1, nodes: [node], edges: [] }, node, result.columns,
      { ...result, id: "247c656b-b873-4bed-a1ad-be2388d7b235", rowCount: 2 },
    );
    expect(refreshed.data.visualTable?.rowOrder).toBeUndefined();
    expect(refreshed.data.visualTable?.rows).toEqual(moved.rows);
    expect(moved.rowOrder).toBeDefined();
  });
});
