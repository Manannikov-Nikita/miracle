import { expect, it } from "vitest";
import { pasteTableCaptions } from "../src/client/board/table-paste-captions";
import {
  createEmptyVisualTable, visualTableCaption, visualTableSpecSchema, type VisualTableSpec,
} from "../src/shared/visual-table";

function sheet(): VisualTableSpec {
  return {
    version: 1, headerRow: false, edits: [], rows: [],
    columns: [
      { id: "price", type: "number", name: "Цена", width: 140 },
      { id: "qty", type: "number", name: "Количество" },
      { id: "cost", type: "number", name: "Сумма", formula: '"Цена" * "Количество"' },
    ],
  };
}

it("swaps names together and preserves formula references by column ID", () => {
  const spec = sheet();
  const columns = pasteTableCaptions(spec, ["qty", "price"], ["Цена", "Количество"]);
  expect(columns).toEqual([
    { ...spec.columns[0], name: "Количество" },
    { ...spec.columns[1], name: "Цена" },
    { ...spec.columns[2], formula: '"Количество" * "Цена"' },
  ]);
  expect(spec).toEqual(sheet());
  expect(visualTableSpecSchema.parse({ ...spec, columns }).columns).toEqual(columns);
});

it("keeps a blank cell hidden when a pasted name takes its internal name", () => {
  const spec = createEmptyVisualTable();
  spec.columns[2].formula = '"Столбец 2"';
  const columns = pasteTableCaptions(spec, [spec.columns[0].id], ["столбец 2"]);
  expect(columns.map(column => visualTableCaption(spec, column))).toEqual(["столбец 2", "", ""]);
  expect(columns[1]).toMatchObject({ name: "Столбец 4", autoName: true });
  expect(columns[2].formula).toBe('"Столбец 4"');
  expect(spec.columns[1].name).toBe("Столбец 2");
});

it("clears multiple captions and binds formulas to distinct internal names", () => {
  const spec = sheet();
  const columns = pasteTableCaptions(spec, ["price", "qty", "cost"], ["", "", "Столбец 1"]);
  expect(columns.map(column => visualTableCaption(spec, column))).toEqual(["", "", "Столбец 1"]);
  expect(columns[2].formula).toBe('"Столбец 2" * "Столбец 3"');
});

it("quotes new names and protects references by ID from new captions", () => {
  const spec = sheet();
  spec.columns[2].formula = 'price * "Количество"';
  const columns = pasteTableCaptions(spec, ["qty", "cost"], ['Вес "нетто"', "price"]);
  expect(columns[2].formula).toBe('"Цена" * "Вес ""нетто"""');
});

it("distinguishes an explicit default-looking caption from a blank or omitted cell", () => {
  const spec = createEmptyVisualTable();
  const ids = spec.columns.map(column => column.id);
  expect(pasteTableCaptions(spec, ids, ["", ""])).toBe(spec.columns);
  const columns = pasteTableCaptions(spec, ids, ["Столбец 1"]);
  expect(columns.map(column => visualTableCaption(spec, column))).toEqual(["Столбец 1", "", ""]);
});

it.each([
  ["Цена", "цена", /разные названия/],
  ["Объём", "сумма", /разные названия/],
  ["Объём", "А\nБ", /переносы/],
  ["Объём", "А\tБ", /табуляцию/],
  ["Объём", " пробел", /пробелы/],
  ["Объём", "я".repeat(201), /200 символов/],
] as const)("rejects an unsafe first row atomically (case %#)", (first, second, error) => {
  const spec = sheet();
  expect(() => pasteTableCaptions(spec, ["price", "qty"], [first, second])).toThrow(error);
  expect(spec).toEqual(sheet());
});

it("refuses stale target IDs and a formula that would overflow after rebinding", () => {
  const spec = sheet();
  expect(() => pasteTableCaptions(spec, ["gone"], ["a"])).toThrow(/Столбцы/);
  expect(() => pasteTableCaptions(spec, ["price", "price"], ["a", "b"])).toThrow(/Столбцы/);
  spec.columns[2].formula = Array(12).fill('"Цена"').join(" + ");
  expect(() => pasteTableCaptions(spec, ["price"], ["я".repeat(200)])).toThrow(/формула/);
});
