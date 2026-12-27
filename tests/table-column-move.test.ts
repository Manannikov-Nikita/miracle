import { describe, expect, it } from "vitest";
import { moveTableColumn } from "../src/client/board/table-column-move";
import { visualTableLayout } from "../src/shared/board-table-layout";
import {
  createResultVisualTable,
  visualTableSpecSchema,
  type VisualTableSpec,
} from "../src/shared/visual-table";

describe("moving table columns", () => {
  const sheet: VisualTableSpec = {
    version: 1,
    columns: [
      { id: "a", name: "Товар", type: "text" },
      { id: "b", name: "Цена", type: "number", width: 140 },
      { id: "c", name: "Итог", type: "number", formula: '"Цена" * 2' },
    ],
    rows: [{ id: "row", values: { a: "Книга", b: 200 } }],
    edits: [],
    sort: { columnId: "b", direction: "desc" },
    formatting: [{ target: { kind: "column", columnId: "b" }, style: { bold: true } }],
  };

  it.each([
    ["a", "c", "before", "bac"],
    ["a", "c", "after", "bca"],
    ["c", "a", "before", "cab"],
    ["c", "a", "after", "acb"],
  ] as const)("moves %s relative to %s (%s) without rewriting data", (from, to, side, order) => {
    const moved = moveTableColumn(sheet, from, to, side);
    expect(sheet.columns.map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(visualTableSpecSchema.parse(moved)).toEqual({
      ...sheet,
      columns: [...order].map((id) => sheet.columns.find((column) => column.id === id)),
    });
  });

  it("ignores stale IDs, self drops and drops on the current boundary", () => {
    expect(moveTableColumn(sheet, "gone", "b", "before")).toBe(sheet);
    expect(moveTableColumn(sheet, "b", "gone", "after")).toBe(sheet);
    expect(moveTableColumn(sheet, "b", "b", "after")).toBe(sheet);
    expect(moveTableColumn(sheet, "b", "c", "before")).toBe(sheet);
    expect(moveTableColumn(sheet, "b", "a", "after")).toBe(sheet);
  });

  it("keeps SQL bindings, local edits and hidden fields across the frozen boundary", () => {
    const grid = createResultVisualTable({
      id: crypto.randomUUID(),
      columns: [
        { id: "a", name: "Товар", type: "String" },
        { id: "b", name: "Код", type: "String" },
        { id: "c", name: "Цена", type: "Int32" },
      ],
    });
    grid.edits.push({ rowId: grid.sourceResultSetId + ":0", columnId: "c", value: 42 });
    const moved = moveTableColumn(grid, "c", "a", "before");
    const layout = visualTableLayout(moved, {
      ...visualTableLayout(grid),
      frozenColumns: 1,
      columns: { b: { hidden: true } },
    });
    expect(layout.order).toEqual(["c", "a", "b"]);
    expect(layout.frozenColumns).toBe(1);
    expect(layout.columns?.b.hidden).toBe(true);
    expect(moved.columns[0].sourceColumnId).toBe("c");
    expect(moved.sourceSchema).toBe(grid.sourceSchema);
    expect(moved.edits).toEqual(grid.edits);
  });
});
