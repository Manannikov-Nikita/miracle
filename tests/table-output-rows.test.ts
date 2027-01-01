import { expect, it } from "vitest";
import { buildTable, createTableSpec, prepareTableData } from "../src/shared/tableModel";
import type { TableSpec } from "../src/shared/tableTypes";
import type { Cell } from "../src/shared/types";

const columns = [
  { id: "region", name: "Region", type: "String" },
  { id: "kind", name: "Kind", type: "String" },
  { id: "amount", name: "Amount", type: "Int64" },
];
const base = createTableSpec(columns);
const rows: Cell[][] = [
  ["B", "cart", 2],
  ["A", "cart", 1],
  ["B", "view", 4],
  ["C", "view", 3],
];
const pivot: TableSpec = {
  ...base,
  pivot: { row: "region", column: "kind", value: "amount", aggregate: "sum" },
};
const reshape: TableSpec = {
  ...base,
  reshape: { kind: "pivot", rows: ["region"], column: "kind", value: "amount" },
};
const melt: TableSpec = {
  ...base,
  reshape: { kind: "melt", columns: ["kind", "amount"] },
};

it("keeps row IDs opt-in for every projection", () => {
  for (const spec of [base, pivot, reshape, melt]) {
    expect(buildTable(columns, rows, spec, true, true)).not.toHaveProperty("rowIds");
    const empty = buildTable(columns, [], spec, false, false, {});
    expect(empty.rowIds).toEqual([]);
    expect(empty).not.toHaveProperty("sourceRowIndexes");
  }
});

it("tracks original snapshot positions across pages, filters and sorting", () => {
  const spec: TableSpec = {
    ...base,
    filters: [{ column: "amount", op: "gte", value: "2" }],
    sort: { column: "amount", direction: "desc" },
  };
  const result = buildTable(columns, rows, spec, false, true, { offset: 200 });
  expect(result.rowIds).toEqual(["202", "203", "200"]);
  expect(result.sourceRowIndexes).toEqual([2, 3, 0]);
  const next = buildTable(columns, rows.slice(2), base, false, false, { offset: 202 });
  expect(next.rowIds).toEqual(["202", "203"]);
});

it("keeps supplied IDs for duplicate rows and hidden nesting keys", () => {
  const spec: TableSpec = {
    ...base,
    nesting: { groupBy: ["region"], column: "kind", root: "total" },
    columns: { kind: { hidden: true } },
    filters: [{ column: "region", op: "eq", value: "B" }],
    sort: { column: "amount", direction: "desc" },
  };
  const source = [rows[0], rows[1], rows[0], ["B", "total", 4]];
  const result = prepareTableData(columns, source, spec, undefined, true, false, {
    rowIds: ["first", "excluded", "second", "subtotal"],
  });
  expect(result.rows).toEqual([["B", 4], ["B", 2], ["B", 2]]);
  expect(result.rowIds).toEqual(["subtotal", "first", "second"]);
  expect(result.rowGroups?.[0]).toMatchObject({ root: 0, children: [1, 2] });
  expect(result).not.toHaveProperty("sourceRowIndexes");
});

for (const spec of [pivot, reshape]) {
  it(`tracks ${spec.pivot ? "aggregated" : "reshaped"} groups when the first matching input row changes`, () => {
    const all = buildTable(columns, rows, spec, true, false, {});
    const filtered = buildTable(columns, rows, {
      ...spec,
      filters: [{ column: "kind", op: "eq", value: "view" }],
      sort: { column: "region", direction: "desc" },
      columns: { region: { hidden: true } },
    }, true, false, { rowIds: ["one", "two", "three", "four"] });
    expect(all.rowIds).toHaveLength(3);
    expect(filtered.rowIds).toEqual([all.rowIds![2], all.rowIds![0]]);
  });
}

it("distinguishes typed pivot keys and every component of a reshape key", () => {
  const source = [1, "1", null, "null"].map((key) => [key, "cart", 1]);
  expect(new Set(buildTable(columns, source, pivot, false, false, {}).rowIds).size).toBe(4);
  const extended = [...columns, { id: "month", name: "Month", type: "String" }];
  const compound = buildTable(extended, rows.map(row => [...row, "January"]), {
    ...createTableSpec(extended),
    reshape: { kind: "pivot", rows: ["region", "kind"], column: "month", value: "amount" },
  }, false, false, {});
  expect(new Set(compound.rowIds).size).toBe(4);
});

it("tracks melted values by the original row and column across filtering and sorting", () => {
  const rowIds = ["first", "second", "third", "fourth"];
  const all = buildTable(columns, rows, melt, false, false, { rowIds });
  const subset = buildTable(columns, rows, {
    ...melt,
    filters: [{ column: "kind", op: "eq", value: "view" }],
    sort: { column: "region", direction: "desc" },
  }, false, false, { rowIds });
  expect(new Set(all.rowIds).size).toBe(8);
  expect(subset.rowIds).toEqual([6, 7, 4, 5].map(i => all.rowIds![i]));
  expect(subset).not.toHaveProperty("sourceRowIndexes");
});
