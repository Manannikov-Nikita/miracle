// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import { nativeBoardClipboardTarget } from "../src/client/board/clipboard";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { createEmptyVisualTable } from "../src/shared/visual-table";
import type { ResultSet } from "../src/shared/types";
import { buildTable, createTableSpec } from "../src/shared/tableModel";
import { tableSpecSchema } from "../src/shared/table-schema";
import {
  applyVisualTableLayout,
  evaluatedVisualTableLayout,
  resolveBoardSqlTable,
  savedBoardSqlTable,
  storedVisualTableLayout,
  visualTableLayout,
  visualTableResultColumns,
} from "../src/client/board/board-sql-table";

describe("editable table board contract", () => {
  it("opens styled and filtered snapshots on the editable grid without dropping hidden columns", () => {
    const result: ResultSet = {
      id: "00000000-0000-4000-8000-000000000001",
      columns: [
        { id: "category", name: "Категория", type: "String" },
        { id: "price", name: "Цена", type: "Int64" },
      ],
      rowCount: 4,
      byteCount: 200,
      createdAt: "2026-11-19T12:00:00Z",
      source: { sql: "select category, price", connectionId: "connection" },
    };
    const layout = {
      ...createTableSpec(result.columns),
      order: ["price", "category"],
      columns: { price: { label: "Стоимость", width: 184 } },
    };
    const snapshot = resolveBoardSqlTable(result, undefined, layout)!;
    expect(snapshot.headerRow).not.toBe(false);
    expect(snapshot.columns).toMatchObject([
      { id: "price", name: "Стоимость", width: 184 },
      { id: "category", name: "Категория" },
    ]);
    expect(
      resolveBoardSqlTable(result, undefined, {
        ...layout,
        sort: { column: "price", direction: "desc" },
      })?.sort,
    ).toEqual({ columnId: "price", direction: "desc" });
    const disabled = savedBoardSqlTable({
      visualTable: snapshot,
      visualTableEnabled: false,
      table: { ...layout, sort: {
        column: "category", direction: "asc", thenBy: [{ column: "price", direction: "desc" }],
      } },
    }, result);
    expect(disabled?.sort).toEqual({
      columnId: "category", direction: "asc", thenBy: [{ columnId: "price", direction: "desc" }],
    });
    expect(
      resolveBoardSqlTable(result, undefined, {
        ...layout,
        columns: {
          price: { format: "currency" },
        },
      })?.columns,
    ).toHaveLength(2);
    expect(
      resolveBoardSqlTable(result, undefined, undefined, ["price"])?.columns,
    ).toHaveLength(2);
    expect(
      resolveBoardSqlTable({ ...result, rowCount: 50_001 }),
    ).toBeUndefined();
    const authored = createEmptyVisualTable();
    expect(resolveBoardSqlTable(result, authored, layout)).toBe(authored);
    const migrated = resolveBoardSqlTable(result, undefined, {
      ...layout,
      filters: [{ column: "price", op: "neq", value: "25" }],
    })!;
    expect(migrated.filters).toEqual([
      { columnId: "price", op: "neq", value: "25", includeNull: true },
    ]);
    const refreshed = [
      { id: "price", name: "Обновлённое имя", type: "String" },
    ];
    expect(visualTableResultColumns(migrated, refreshed)[0]).toEqual(
      result.columns[1],
    );
    expect(
      savedBoardSqlTable(
        {
          visualTable: authored,
          visualTableEnabled: false,
          table: { ...layout, wrap: true },
        },
        result,
      ),
    ).toBeUndefined();
  });
  it("round-trips every sort key and updates date overrides at any priority", () => {
    const result: ResultSet = {
      id: crypto.randomUUID(),
      columns: [
        { id: "region", name: "Регион", type: "String" },
        { id: "sold", name: "Продано", type: "String" },
        { id: "created", name: "Создано", type: "Date" },
      ],
      rowCount: 2,
      byteCount: 128,
      createdAt: "2026-11-19T12:00:00Z",
      source: { sql: "select region, sold, created", connectionId: "connection" },
    };
    const layout = createTableSpec(result.columns);
    layout.columns = { sold: { dataType: "date" } };
    layout.sort = {
      column: "region", direction: "asc",
      thenBy: [{ column: "sold", direction: "desc" }, { column: "created", direction: "asc" }],
    };
    const grid = resolveBoardSqlTable(result, undefined, layout)!;
    expect(grid.sort).toEqual({
      columnId: "region", direction: "asc",
      thenBy: [
        { columnId: "sold", direction: "desc", semanticType: "date" },
        { columnId: "created", direction: "asc", semanticType: "date" },
      ],
    });
    const stored = storedVisualTableLayout(grid, layout);
    expect(stored.sort).toBeUndefined();
    expect(evaluatedVisualTableLayout(grid, stored).sort).toBeUndefined();
    const reopened = visualTableLayout(grid, stored);
    expect(reopened.sort).toEqual(layout.sort);
    expect(applyVisualTableLayout(grid, reopened, reopened)).toBe(grid);
    const changed = applyVisualTableLayout(grid, reopened, {
      ...reopened, columns: { sold: { dataType: "auto" } },
    });
    expect(changed.sort?.thenBy).toEqual([
      { columnId: "sold", direction: "desc" },
      { columnId: "created", direction: "asc", semanticType: "date" },
    ]);
    expect(savedBoardSqlTable({
      visualTable: grid, visualTableEnabled: false,
      table: { ...layout, columns: {} },
    }, result)).toBeUndefined();
  });
  it.each([
    { pivot: { row: "day", column: "region", value: "sales", aggregate: "sum" as const }, output: "pivot:string:West" },
    { reshape: { kind: "melt" as const, columns: ["sales"] }, output: "reshape:melt:value" },
  ])("keeps source priorities independent of the output sort for $output", ({ output, ...shape }) => {
    const grid = createEmptyVisualTable();
    grid.columns = [
      { id: "day", name: "Дата", type: "text" },
      { id: "region", name: "Регион", type: "text" },
      { id: "sales", name: "Продажи", type: "number" },
    ];
    grid.sort = {
      columnId: "region", direction: "desc",
      thenBy: [{ columnId: "day", direction: "asc", semanticType: "date" }],
    };
    const before = evaluatedVisualTableLayout(grid, {
      ...visualTableLayout(grid), ...shape, columns: { day: { dataType: "date" } },
    });
    const after = {
      ...before,
      order: [output, "day"],
      scrollable: false,
      formatting: [{ target: { kind: "column" as const, columnId: output }, style: { bold: true } }],
      sort: {
        column: output, direction: "desc" as const,
        thenBy: [{ column: "day", direction: "asc" as const }],
      },
    };
    const changed = applyVisualTableLayout(grid, before, after);
    expect(changed.sort).toEqual(grid.sort);
    expect(changed.columns).toEqual(grid.columns);
    expect(changed.formatting).toBeUndefined();
    const stored = storedVisualTableLayout(changed, after);
    const restored = visualTableLayout(changed, tableSpecSchema.parse(stored));
    expect(restored.order).toEqual(after.order);
    expect(restored.scrollable).toBe(false);
    expect(restored.formatting).toEqual(after.formatting);
    expect(visualTableLayout(changed, stored).sort).toEqual(after.sort);
    expect(applyVisualTableLayout(changed, after, { ...after, sort: undefined }).sort).toEqual(grid.sort);
    const resetDate = applyVisualTableLayout(changed, after, {
      ...after, columns: { day: { dataType: "auto" } },
    });
    expect(resetDate.sort).toEqual({
      columnId: "region", direction: "desc",
      thenBy: [{ columnId: "day", direction: "asc" }],
    });
    const plain = { ...after, pivot: undefined, reshape: undefined, sort: undefined };
    expect(applyVisualTableLayout(changed, after, plain).sort).toBeUndefined();
  });
  it("keeps the inspector, sheet and chart on the same fields after a formula rename, resize, sort and filter", () => {
    const grid = createEmptyVisualTable();
    grid.columns = [
      { id: "price", name: "Цена", type: "number", width: 1200 },
      { id: "double", name: "Двойная", type: "number", formula: '"Цена" * 2' },
    ];
    grid.filters = [
      { columnId: "price", op: "contains", value: "5".repeat(2500) },
    ];
    const initial = visualTableLayout(grid);
    const changed = {
      ...initial,
      wrap: true,
      columns: {
        ...initial.columns,
        price: { ...initial.columns?.price, label: "Стоимость", hidden: true },
      },
      sort: { column: "double", direction: "desc" as const },
    };
    const updated = applyVisualTableLayout(grid, initial, changed);
    expect(updated.columns[0]).toMatchObject({
      name: "Стоимость",
      width: 1200,
    });
    expect(updated.columns[1].formula).toBe('"Стоимость" * 2');
    expect(updated.sort).toEqual({ columnId: "double", direction: "desc" });
    const stored = storedVisualTableLayout(updated, changed);
    expect(tableSpecSchema.safeParse(stored).success).toBe(true);
    expect(visualTableLayout(updated, stored).columns?.price).toMatchObject({
      width: 1200,
      hidden: true,
    });
    const schema = visualTableResultColumns(updated);
    const data = buildTable(
      schema,
      [["15", "30"]],
      evaluatedVisualTableLayout(updated, stored),
    );
    expect(data.rows).toEqual([["30"]]);
    expect(data.columns.map((c) => c.name)).toEqual(["Двойная"]);
    const cleared = { ...updated, filters: undefined, sort: undefined };
    expect(visualTableLayout(cleared, changed).sort).toBeUndefined();
    expect(visualTableLayout(cleared, changed).filters).toBeUndefined();
  });
  it("creates independent editable tables at the dropped position", () => {
    const a = createToolNode(
      { kind: "table" },
      { x: 400, y: 300 },
      { id: "a" },
    )!;
    const b = createToolNode(
      { kind: "table" },
      { x: 400, y: 300 },
      { id: "b" },
    )!;
    expect(a.data.kind).toBe("table");
    expect(a.data.title).toBe("");
    expect(a.data.visualTable?.headerRow).toBe(false);
    expect(a.width).toBe(3 * 160 + 2);
    expect(a.height).toBe(93);
    expect(b.data.title).toBe("");
    const slideTable = createToolNode(
      { kind: "table" },
      { x: 400, y: 300 },
      { id: "slide-table", slideId: "slide" },
    );
    expect(slideTable.data.title).toBe("");
    expect(slideTable.data.visualTable?.headerRow).toBe(false);
    expect(slideTable.width).toBe(3 * 160);
    expect(slideTable.position.x + slideTable.width / 2).toBe(400);
    expect(slideTable.height).toBe(115);
    expect(slideTable.position.y + slideTable.height / 2).toBe(300);
    expect(a.position.x + a.width! / 2).toBe(400);
    expect(a.position.y + a.height! / 2).toBe(300);
    expect(a.data.visualTable?.rows?.length).toBeGreaterThan(0);
    expect(a.data.visualTable?.rows?.[0].id).not.toBe(
      b.data.visualTable?.rows?.[0].id,
    );
    expect(
      boardDocumentSchema.safeParse({
        schemaVersion: 1,
        nodes: [a, b],
        edges: [],
      }).success,
    ).toBe(true);
  });
  it("validates nested local cell edits rather than accepting arbitrary passthrough data", () => {
    const table = createEmptyVisualTable();
    const data = { kind: "table", title: "Local table", visualTable: table };
    const document = {
      schemaVersion: 1,
      edges: [],
      nodes: [{ id: "n", type: "artifact", position: { x: 0, y: 0 }, data }],
    };
    expect(boardDocumentSchema.safeParse(document).success).toBe(true);
    table.edits.push({
      rowId: "nonexistent",
      columnId: table.columns[0].id,
      value: "orphan",
    });
    expect(boardDocumentSchema.safeParse(document).success).toBe(false);
  });
  it("keeps cell clipboard operations within the table instead of copying the selected board node", () => {
    const table = document.createElement("div");
    table.className = "board-sql-table";
    const cell = document.createElement("div");
    cell.setAttribute("role", "gridcell");
    table.append(cell);
    expect(nativeBoardClipboardTarget(cell)).toBe(true);
  });
});
