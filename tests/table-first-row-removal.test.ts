import { expect, it } from "vitest";
import { removePlainFirstRow, removeTableRows } from "../src/client/board/table-first-row-removal";
import {
  createEmptyVisualTable,
  visualTableCaption,
  visualTableSpecSchema,
  type VisualTableSpec,
} from "../src/shared/visual-table";

function table(): VisualTableSpec {
  return {
    version: 1,
    headerRow: false,
    columns: [
      { id: "a", name: "Столбец 1", type: "text", autoName: true, width: 150 },
      { id: "b", name: "Город", type: "text" },
      { id: "c", name: "Район", type: "text" },
    ],
    rows: [
      { id: "one", values: { b: "Омск" } },
      { id: "two", values: { a: "Значение", b: "Томск", c: "Центр" } },
    ],
    rowOrder: ["two", "one"],
    edits: [
      { rowId: "one", columnId: "b", value: "Пермь" },
      { rowId: "two", columnId: "a", value: null },
      { rowId: "two", columnId: "c", value: "столбец 1" },
    ],
  };
}

it("promotes the first displayed row with its edits and keeps blank captions and stable IDs", () => {
  const spec = table();
  const result = removePlainFirstRow(spec)!;
  expect(result.columns.map(c => visualTableCaption(result, c))).toEqual(["", "Томск", "столбец 1"]);
  expect(result.columns[0]).toMatchObject({ autoName: true, id: "a", width: 150 });
  expect(result.columns.map(c => c.id)).toEqual(["a", "b", "c"]);
  expect(result.rows).toEqual([spec.rows![0]]);
  expect(result.rowOrder).toEqual(["one"]);
  expect(result.edits).toEqual([spec.edits[0]]);
  expect(visualTableSpecSchema.parse(result)).toEqual(result);
  expect(spec).toEqual(table());
});

it("remaps row and cell styles in place, replacing the old first row's styles", () => {
  const spec = table();
  spec.formatting = [
    { target: { kind: "header" }, style: { underline: true } },
    { target: { kind: "row", rowId: "two" }, style: { bold: true } },
    { target: { kind: "column", columnId: "b" }, style: { bold: false } },
    { target: { kind: "headerCell", columnId: "b" }, style: { italic: true } },
    { target: { kind: "cell", rowId: "two", columnId: "c" }, style: { fontSize: 24 } },
    { target: { kind: "cell", rowId: "one", columnId: "a" }, style: { bold: true } },
  ];
  expect(removePlainFirstRow(spec)?.formatting).toEqual([
    { target: { kind: "header" }, style: { bold: true } },
    spec.formatting[2],
    { target: { kind: "headerCell", columnId: "c" }, style: { fontSize: 24 } },
    spec.formatting[5],
  ]);
});

it("leaves one blank row when the last data row is promoted", () => {
  const first = removePlainFirstRow(createEmptyVisualTable())!;
  const last = removePlainFirstRow(first)!;
  expect(last.rows).toEqual([]);
  expect(last.columns.map(c => visualTableCaption(last, c))).toEqual(["", "", ""]);
  expect(removePlainFirstRow(last)).toBeUndefined();
});

it("refuses ambiguous, protected and transformed rows", () => {
  const spec = table();
  const [a, b, c] = spec.columns;
  const unsafe: Partial<VisualTableSpec>[] = [
    { headerRow: true },
    { headerRow: undefined },
    { sourceResultSetId: crypto.randomUUID(), sourceSchema: "[]" },
    { sort: { columnId: "a", direction: "asc" } },
    { filters: [{ columnId: "a", op: "isNull" }] },
    { columns: [a, { ...b, formula: "1 + 1" }, c] },
    { columns: [a, { ...b, type: "number" }, c], edits: [{ rowId: "two", columnId: "b", value: 42 }] },
    ...["томск", " с пробелами ", "x".repeat(201)].map(value => ({
      edits: [{ rowId: "two", columnId: "c", value }],
    })),
  ];
  for (const patch of unsafe) expect(removePlainFirstRow({ ...spec, ...patch })).toBeUndefined();
});

it("removes a selection before promoting the first survivor in display order", () => {
  const spec = table();
  spec.rows![1].values.b = " нельзя обрезать ";
  spec.rows!.push({ id: "three", values: { b: "Казань" } }, { id: "four", values: {} });
  spec.rowOrder = ["two", "four", "three", "one"];
  spec.edits.push({ rowId: "three", columnId: "b", value: "Самара" });
  spec.formatting = [
    { target: { kind: "header" }, style: { italic: true } },
    { target: { kind: "row", rowId: "two" }, style: { bold: true } },
    { target: { kind: "cell", rowId: "four", columnId: "a" }, style: { underline: true } },
    { target: { kind: "row", rowId: "three" }, style: { fontSize: 24 } },
    { target: { kind: "column", columnId: "b" }, style: { bold: false } },
    { target: { kind: "cell", rowId: "three", columnId: "b" }, style: { bold: true } },
    { target: { kind: "row", rowId: "one" }, style: { italic: true } },
  ];
  const before = structuredClone(spec);
  expect(removeTableRows(spec, new Set(["four"]), true)).toBeUndefined();
  const result = removeTableRows(spec, new Set(["two", "four"]), true)!;
  expect(result.columns.map(c => visualTableCaption(result, c))).toEqual(["", "Самара", ""]);
  expect(result.rows).toEqual([spec.rows![0]]);
  expect(result.rowOrder).toEqual(["one"]);
  expect(result.edits).toEqual([spec.edits[0]]);
  expect(result.formatting).toEqual([
    { target: { kind: "header" }, style: { fontSize: 24 } },
    spec.formatting[4],
    { target: { kind: "headerCell", columnId: "b" }, style: { bold: true } },
    spec.formatting[6],
  ]);
  expect(spec).toEqual(before);
});

it("preserves sorting and filters when deleting manual rows by ID", () => {
  const spec = table();
  delete spec.rowOrder;
  spec.rows!.push({ id: "three", values: {} });
  spec.sort = { columnId: "b", direction: "desc" };
  spec.filters = [{ columnId: "a", op: "isNull" }];
  spec.formatting = [{ target: { kind: "row", rowId: "two" }, style: { bold: true } }];
  const ids = new Set(["two", "three"]);
  expect(removeTableRows(spec, ids, true)).toBeUndefined();
  const result = removeTableRows(spec, ids, false)!;
  expect(result.rows).toEqual([spec.rows![0]]);
  expect(result.edits).toEqual([spec.edits[0]]);
  expect(result.formatting).toBeUndefined();
  expect(result.sort).toEqual(spec.sort);
  expect(result.filters).toEqual(spec.filters);
});

it("rejects missing and SQL IDs atomically, retaining numeric snapshot positions", () => {
  const spec = table();
  spec.sourceResultSetId = crypto.randomUUID();
  spec.sourceSchema = "[]";
  spec.rowOrder = [1, "two", 0, "one"];
  const source = spec.sourceResultSetId + ":0";
  spec.edits.push({ rowId: source, columnId: "b", value: "Киров" });
  const before = structuredClone(spec);
  for (const id of ["missing", source])
    expect(removeTableRows(spec, new Set(["one", id]), false)).toBeUndefined();
  expect(removeTableRows(spec, new Set(["two"]), true)).toBeUndefined();
  expect(spec).toEqual(before);
  const result = removeTableRows(spec, new Set(["one", "two"]), false)!;
  expect(result.rowOrder).toEqual([1, 0]);
  expect(result.edits).toEqual([spec.edits.at(-1)]);
});

it("allows deleting the entire body but preserves the first row when there is no replacement", () => {
  const spec = table();
  const ids = new Set(["one", "two"]);
  expect(removeTableRows(spec, new Set(), false)).toBeUndefined();
  expect(removeTableRows(spec, new Set(), true)).toEqual(removePlainFirstRow(spec));
  expect(removeTableRows(spec, ids, true)).toBeUndefined();
  expect(removeTableRows({ ...spec, headerRow: true }, ids, false)).toEqual({
    ...spec, headerRow: true, rows: [], rowOrder: [], edits: [],
  });
  expect(removeTableRows(spec, ids, false)).toEqual({
    ...spec, rows: [], rowOrder: [], edits: [],
  });
});
