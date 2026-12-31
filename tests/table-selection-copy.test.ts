import { describe, expect, it } from "vitest";
import { copyTableSelection } from "../src/client/board/table-selection-copy";
import type { TableSpec } from "../src/shared/tableTypes";
import type { VisualTableRow, VisualTableSpec } from "../src/shared/visual-table";
import type { TableFormatSelection } from "../src/shared/visual-table-format";

describe("copyTableSelection", () => {
  const rows: VisualTableRow[] = [
    { id: "a", values: { name: "А", extra: "скрыто", price: 0, flag: false } },
    { id: "b", values: { name: "Б", price: 12, flag: false } },
    { id: "c", values: { name: "В", price: "2.50", flag: true } },
  ];
  const spec: VisualTableSpec = {
    version: 1,
    columns: [
      { id: "name", name: "Имя", type: "text" },
      { id: "extra", name: "Скрытый", type: "text" },
      { id: "price", name: "Цена", type: "number" },
      { id: "flag", name: "Столбец 4", type: "boolean", autoName: true },
    ],
    rows,
    edits: [],
  };
  const layout: TableSpec = {
    version: 1, sourceSchema: "example",
    columns: {
      extra: { hidden: true },
      price: { format: "currency", currency: "RUB", decimals: 0, nullText: "—" },
    },
  };
  const page = [rows[2], rows[0], { id: "__visual_totals__", values: { price: 2.5 } }];
  const copy = (selection: TableFormatSelection, table = spec) =>
    copyTableSelection(table, selection, page, layout);

  it("uses raw values, visible columns and only the displayed rows in the current order", () => {
    expect(copy({ kind: "table" })).toBe("Имя\tЦена\tСтолбец 4\nВ\t2.50\ttrue\nА\t0\tfalse");
    expect(copy({ kind: "rows", rowIds: ["c", "a"] })).toBe("В\t2.50\ttrue\nА\t0\tfalse");
    expect(copy({ kind: "row", rowId: "a" })).toBe("А\t0\tfalse");
    expect(copy({ kind: "range", rowIds: ["c", "a"], columnIds: ["name", "price"] }))
      .toBe("В\t2.50\nА\t0");
    expect(copy({ kind: "columns", columnIds: ["name", "price"] })).toBe("В\t2.50\nА\t0");
    expect(copy({ kind: "column", columnId: "flag" })).toBe("true\nfalse");
  });

  it("copies real headers only when included in the selection", () => {
    expect(copy({ kind: "headerCell", columnId: "price" })).toBe("Цена");
    expect(copy({ kind: "header" })).toBe("Имя\tЦена\tСтолбец 4");
    expect(copy({ kind: "rows", rowIds: ["c"], includeHeader: true }))
      .toBe("Имя\tЦена\tСтолбец 4\nВ\t2.50\ttrue");
    expect(copy({ kind: "range", rowIds: [], includeHeader: true, columnIds: ["name", "price"] }))
      .toBe("Имя\tЦена");
    expect(copy({ kind: "range", rowIds: ["c"], includeHeader: true, columnIds: ["price", "flag"] }))
      .toBe("Цена\tСтолбец 4\n2.50\ttrue");
  });

  it("includes the editable first row for entire columns and leaves automatic captions blank", () => {
    const plain = { ...spec, headerRow: false };
    expect(copy({ kind: "column", columnId: "flag" }, plain)).toBe("\ntrue\nfalse");
    expect(copy({ kind: "columns", columnIds: ["name", "price"] }, plain)).toBe("Имя\tЦена\nВ\t2.50\nА\t0");
    expect(copy({ kind: "table" }, plain)).toBe("Имя\tЦена\t\nВ\t2.50\ttrue\nА\t0\tfalse");
    expect(copy({ kind: "headerCell", columnId: "flag" }, plain)).toBe("");
    expect(copyTableSelection(plain, { kind: "column", columnId: "price" }, [])).toBe("Цена");
  });

  it("overlays manual changes, including nulls, without mutating the evaluated page", () => {
    const pending: VisualTableSpec = {
      ...spec,
      edits: [
        { rowId: "a", columnId: "price", value: 17 },
        { rowId: "c", columnId: "price", value: null },
        { rowId: "c", columnId: "flag", value: false },
        { rowId: "b", columnId: "name", value: "за пределами страницы" },
      ],
    };
    expect(copy({ kind: "columns", columnIds: ["price", "flag"] }, pending)).toBe("\tfalse\n17\tfalse");
    expect(copy({ kind: "cell", rowId: "c", columnId: "price" }, pending)).toBe("");
    expect(copy({ kind: "cell", rowId: "a", columnId: "price" }, pending)).toBe("17");
    expect(copy({ kind: "column", columnId: "price" })).toBe("2.50\n0");
  });

  it("quotes TSV fields but preserves the exact text of a single cell", () => {
    const note = 'a\tb\r\n"c"';
    const table: VisualTableSpec = {
      ...spec,
      columns: [{ ...spec.columns[0], name: 'Имя "А"' }, ...spec.columns.slice(1)],
      edits: [{ rowId: "c", columnId: "name", value: note }],
    };
    expect(copy({ kind: "cell", rowId: "c", columnId: "name" }, table)).toBe(note);
    expect(copy({ kind: "headerCell", columnId: "name" }, table)).toBe('Имя "А"');
    expect(copy({ kind: "range", columnIds: ["name", "price"], rowIds: ["c"], includeHeader: true }, table))
      .toBe('"Имя ""А"""\tЦена\n"a\tb\r\n""c"""\t2.50');
  });

  it.each([
    { kind: "row", rowId: "b" },
    { kind: "cell", rowId: "a", columnId: "extra" },
    { kind: "headerCell", columnId: "missing" },
    { kind: "column", columnId: "extra" },
    { kind: "rows", rowIds: ["a", "c"] },
    { kind: "rows", rowIds: ["c", "b"] },
    { kind: "columns", columnIds: ["name", "flag"] },
    { kind: "range", columnIds: ["name", "extra"], rowIds: ["c"] },
    { kind: "range", columnIds: ["name"], rowIds: ["a"], includeHeader: true },
    { kind: "range", columnIds: ["name"], rowIds: [] },
    { kind: "row", rowId: "__visual_totals__" },
  ] satisfies TableFormatSelection[])("rejects stale or empty selections %#", selection => {
    expect(copy(selection)).toBeUndefined();
  });
});
