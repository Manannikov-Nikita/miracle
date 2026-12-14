import { expect, it } from "vitest";
import {
  notebookVisualTable,
  pandasDataResource,
} from "../src/shared/notebook-table.js";
import {
  rebindVisualTableColumns,
  visualTableCalculationKey,
  visualTableSpecSchema,
  type VisualTableColumn,
} from "../src/shared/visual-table.js";

it("normalizes flags on a copy, including manual edits and filter operands", () => {
  const values = [0, "0", "0.00", 1, "1", " 1,0 ", "", null, false, true];
  const input = {
    version: 1,
    columns: [{ id: "flag", name: "Флаг", type: "boolean" }],
    rows: values.map((flag, i) => ({ id: "r" + i, values: { flag } })),
    edits: [{ rowId: "r0", columnId: "flag", value: "1" }],
    filters: [{ columnId: "flag", op: "eq", value: "0" }],
  };
  const parsed = visualTableSpecSchema.parse(input);
  expect(parsed.rows?.map((row) => row.values.flag)).toEqual([
    false,
    false,
    false,
    true,
    true,
    true,
    null,
    null,
    false,
    true,
  ]);
  expect(parsed.edits[0].value).toBe(true);
  expect(parsed.filters?.[0].value).toBe("false");
  expect(input.rows[1].values.flag).toBe("0");
  expect(input.edits[0].value).toBe("1");
  for (const flag of [2, "1.00000000000000001", "1e-500", "nope"])
    expect(
      visualTableSpecSchema.safeParse({
        ...input,
        rows: [{ id: "r0", values: { flag } }],
      }).success,
    ).toBe(false);
});

it("imports numeric and text flags from pandas only for a boolean field", () => {
  const schema = {
    fields: [
      { name: "flag", type: "boolean" },
      { name: "code", type: "string" },
    ],
  };
  const data = [1, "0", null, 0, "1"].map((flag) => ({ flag, code: "0" }));
  const source = pandasDataResource({ schema, data });
  expect(source).toBeDefined();
  const result = notebookVisualTable(source!);
  expect(result.rows?.map(({ values }) => values.c1)).toEqual([
    true,
    false,
    null,
    false,
    true,
  ]);
  expect(result.rows?.every(({ values }) => values.c2 === "0")).toBe(true);
  expect(
    pandasDataResource({ schema, data: [{ flag: 2, code: "1" }] }),
  ).toBeUndefined();
});

it("keeps expression bindings on a name swap and when a new name shadows an ID", () => {
  const before: VisualTableColumn[] = [
    { id: "a", name: "Цена", type: "number" },
    { id: "b", name: "Скидка", type: "number" },
    { id: "c", name: "Итого", type: "number", formula: 'a - "Скидка"' },
  ];
  const swapped = rebindVisualTableColumns(before, [
    { ...before[0], name: "Скидка" },
    { ...before[1], name: "Цена" },
    before[2],
  ]);
  expect(swapped[2].formula).toBe('"Скидка" - "Цена"');
  const appended = rebindVisualTableColumns(before, [
    ...before,
    { id: "d", name: "a", type: "number" },
    { id: "e", name: "Новый", type: "number", formula: "a + 1" },
  ]);
  expect(appended[2].formula).toBe('"Цена" - "Скидка"');
  expect(appended[4].formula).toBe("a + 1");
});

it("ignores resized columns but keeps a cell named width in the calculation key", () => {
  const table = visualTableSpecSchema.parse({
    version: 1,
    columns: [{ id: "width", name: "Ширина", type: "number" }],
    rows: [{ id: "r", values: { width: 10 } }],
    edits: [],
  });
  const key = visualTableCalculationKey(table);
  table.columns[0].width = 210;
  expect(visualTableCalculationKey(table)).toBe(key);
  table.rows![0].values.width = 11;
  expect(visualTableCalculationKey(table)).not.toBe(key);
});
