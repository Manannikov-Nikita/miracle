import { expect, it } from "vitest";
import { prepareSqlTableColumnCandidate } from "../src/client/board/sql-table-column-candidate";
import type { VisualTableColumn, VisualTableScalar, VisualTableSpec } from "../src/shared/visual-table";

function manualTable(type: VisualTableColumn["type"], ...values: VisualTableScalar[]): VisualTableSpec {
  return {
    version: 1,
    columns: [
      { id: "amount", name: "Значение", type },
      { id: "city", name: "Город", type: "text" },
    ],
    rows: values.map((amount, index) => ({
      id: `row${index + 1}`,
      values: { amount, city: index === 0 ? "Москва" : "Тула" },
    })),
    edits: [],
  };
}

function changeType(spec: VisualTableSpec, type: VisualTableColumn["type"]) {
  return prepareSqlTableColumnCandidate(spec, { ...spec.columns[0], type });
}

it("keeps corrections and clears while dropping the pasted values they override", () => {
  const spec = manualTable("text", "ошибка", "удалено");
  spec.edits = [
    { rowId: "row1", columnId: "amount", value: "1,5" },
    { rowId: "row2", columnId: "amount", value: null },
    { rowId: "row1", columnId: "city", value: "Омск" },
  ];
  const before = structuredClone(spec);
  const next = changeType(spec, "number");
  expect(next.columns[0].type).toBe("number");
  expect(next.rows).toEqual([
    { id: "row1", values: { city: "Москва" } },
    { id: "row2", values: { city: "Тула" } },
  ]);
  expect(next.edits).toEqual([{ ...spec.edits[0], value: "1.5" }, ...spec.edits.slice(1)]);
  expect(spec).toEqual(before);
});

it("converts blank text to null and accepts decimal commas in manual rows", () => {
  const next = changeType(manualTable("text", "", "   ", "1,5"), "number");
  expect(next.rows!.map(row => row.values.amount)).toEqual([null, null, "1.5"]);
});

it("converts both stored and edited booleans to text", () => {
  const spec = manualTable("boolean", true, null);
  spec.edits = [{ rowId: "row2", columnId: "amount", value: false }];
  const next = changeType(spec, "text");
  expect(next.rows![0].values.amount).toBe("true");
  expect(next.edits[0].value).toBe("false");
});

it("normalizes numeric comparisons without rewriting substring searches", () => {
  const spec = manualTable("text", "1,5");
  spec.filters = [
    { columnId: "amount", op: "gte", value: "1,5" },
    { columnId: "amount", op: "contains", value: "1," },
  ];
  expect(changeType(spec, "number").filters).toEqual([
    { ...spec.filters[0], value: "1.5" },
    spec.filters[1],
  ]);
});

it("converts checkboxes and their comparison filters to zero and one together", () => {
  const spec = manualTable("boolean", false, true);
  spec.filters = [{ columnId: "amount", op: "eq", value: "false" }];
  const next = changeType(spec, "number");
  expect(next.rows!.map(row => row.values.amount)).toEqual(["0", "1"]);
  expect(next.filters?.[0].value).toBe("0");
});

it("rejects incompatible text without converting earlier cells in place", () => {
  const spec = manualTable("text", "1,5", "нет числа");
  const before = structuredClone(spec);
  expect(() => changeType(spec, "number")).toThrow();
  expect(spec).toEqual(before);
});

it("rejects incompatible edits even in rows hidden by a filter", () => {
  const spec = manualTable("text", "1", "2");
  spec.filters = [{ columnId: "city", op: "eq", value: "Москва" }];
  spec.edits = [{ rowId: "row2", columnId: "amount", value: "нет числа" }];
  const before = structuredClone(spec);
  expect(() => changeType(spec, "number")).toThrow();
  expect(spec).toEqual(before);
});
