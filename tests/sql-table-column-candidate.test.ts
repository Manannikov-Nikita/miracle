import { describe, expect, it } from "vitest";
import {
  columnRemovalHint,
  columnsRemovalHint,
  removeTableColumns,
} from "../src/client/board/sql-table-column-candidate";
import type { TableSpec } from "../src/shared/tableTypes";
import { createResultVisualTable, type VisualTableSpec } from "../src/shared/visual-table";
import { parseVisualTableFormula, visualFormulaDependencies } from "../src/shared/visual-table-formula";

describe("table column removal", () => {
  const sheet: VisualTableSpec = {
    version: 1,
    columns: [
      { id: "price", name: "Цена", type: "number" },
      { id: "fee", name: "Сбор", type: "number" },
      { id: "net", name: "Итого", type: "number", formula: 'price - "Сбор"' },
      { id: "tax", name: "Налог", type: "number", formula: "net * 0.1" },
      { id: "twice", name: "Двойной сбор", type: "number", formula: "[Сбор] + fee" },
    ],
    rows: [{ id: "r", values: { price: 12, fee: 3 } }],
    edits: [],
  };
  const ids = new Set(["price", "net", "tax"]);
  const layout: TableSpec = { version: 1, sourceSchema: "example" };

  it("only blocks formulas that survive the removal, resolving names and IDs before deletion", () => {
    expect(columnRemovalHint(sheet.columns, "price")).toContain("«Итого»");
    const partial = new Set(["price", "net"]);
    expect(columnsRemovalHint(sheet.columns, partial)).toBe("Перед удалением измените формулы в столбцах «Налог».");
    expect(() => removeTableColumns(sheet, partial)).toThrow(/«Налог»/);
    expect(columnsRemovalHint(sheet.columns, ids)).toBeUndefined();
    const next = removeTableColumns(sheet, ids);
    expect(next.columns.map(column => column.id)).toEqual(["fee", "twice"]);
    const formula = parseVisualTableFormula(next.columns[1].formula!, next.columns);
    expect(visualFormulaDependencies(formula)).toEqual(["fee", "fee"]);
    expect(columnRemovalHint(next.columns, "fee")).toContain("«Двойной сбор»");
  });

  it("does not retarget a deleted column name to another field's ID", () => {
    const columns = sheet.columns.map(column =>
      column.id === "price" ? { ...column, name: "fee" } : column,
    );
    expect(() => removeTableColumns({ ...sheet, columns }, ids)).toThrow(/«Двойной сбор»/);
  });

  it("cleans up hidden values, overrides, filters, sort keys and local formatting in one edit", () => {
    const spec: VisualTableSpec = {
      ...sheet,
      rows: [...sheet.rows!, { id: "filtered", values: { price: 0, fee: 1 } }],
      edits: [
        { rowId: "filtered", columnId: "tax", value: 2 },
        { rowId: "filtered", columnId: "fee", value: 4 },
      ],
      filters: [{ columnId: "net", op: "notNull" }, { columnId: "fee", op: "gt", value: "2" }],
      sort: {
        columnId: "price", direction: "desc",
        thenBy: [
          { columnId: "twice", direction: "asc" },
          { columnId: "tax", direction: "asc" },
          { columnId: "fee", direction: "desc" },
        ],
      },
      formatting: [
        { target: { kind: "column", columnId: "price" }, style: { bold: true } },
        { target: { kind: "headerCell", columnId: "net" }, style: { italic: true } },
        { target: { kind: "cell", columnId: "tax", rowId: "filtered" }, style: { fontSize: 14 } },
        { target: { kind: "row", rowId: "filtered" }, style: { bold: true } },
        { target: { kind: "column", columnId: "fee" }, style: { italic: true } },
      ],
    };
    const before = structuredClone(spec);
    const next = removeTableColumns(spec, ids, { ...layout, columns: { tax: { hidden: true } } });
    expect(next.rows).toEqual([{ id: "r", values: { fee: 3 } }, { id: "filtered", values: { fee: 1 } }]);
    expect(next.edits).toEqual(spec.edits.slice(1));
    expect(next.filters).toEqual(spec.filters!.slice(1));
    expect(next.sort).toEqual({
      columnId: "twice", direction: "asc", thenBy: [{ columnId: "fee", direction: "desc" }],
    });
    expect(next.formatting).toEqual(spec.formatting!.slice(3));
    expect(spec).toEqual(before);
  });

  it("rejects a mixed selection containing a SQL source column and removes only manual fields", () => {
    const source = createResultVisualTable({
      id: crypto.randomUUID(), columns: [{ id: "qty", name: "Количество", type: "Int32" }],
    });
    const spec = {
      ...source,
      columns: [...source.columns, ...sheet.columns.slice(0, 2)],
      edits: [{ rowId: source.sourceResultSetId + ":12", columnId: "fee", value: 4 }],
    };
    expect(() => removeTableColumns(spec, new Set(["price", "qty"]))).toThrow(/SQL/);
    expect(removeTableColumns(spec, new Set(["price", "fee"]))).toEqual(source);
  });

  it("rechecks missing fields and the last visible column at commit", () => {
    const hidden = { ...layout, columns: { fee: { hidden: true }, twice: { hidden: true } } };
    expect(columnsRemovalHint(sheet.columns, ids)).toBeUndefined();
    expect(() => removeTableColumns(sheet, ids, hidden)).toThrow(/видимый столбец/);
    expect(() => removeTableColumns(sheet, new Set(["tax", "missing"]))).toThrow(/уже удалён/);
    expect(() => removeTableColumns(sheet, new Set(sheet.columns.map(column => column.id)))).toThrow(/видимый/);
    expect(() => removeTableColumns(sheet, new Set())).toThrow(/Выберите/);
  });

  it.each([
    { ...layout, pivot: { row: "fee", column: "twice", value: "price", aggregate: "sum" } },
    { ...layout, reshape: { kind: "melt", columns: ["fee", "net"] } },
    { ...layout, reshape: { kind: "pivot", rows: ["tax"], column: "twice", value: "fee" } },
    {
      ...layout, reshape: { kind: "melt", columns: ["fee", "twice"] },
      sort: { column: "other", direction: "asc", thenBy: [{ column: "price", direction: "desc" }] },
    },
  ] satisfies TableSpec[])("protects transformed columns and output sort keys %#", transformed => {
    expect(() => removeTableColumns(sheet, ids, transformed)).toThrow(/преобразовании/);
  });
});
