import { it, expect } from "vitest";
import { tableSpecSchema } from "../src/shared/table-schema";
import {
  createTableSpec,
  buildTable,
  snapshotTableSpec,
} from "../src/shared/tableModel";
import { nestedRows } from "../src/client/board/table-nesting";
import type { Cell, TableSpec } from "../src/shared/types";

const columns = ["date", "platform", "dau"].map((id) => ({
  id,
  name: id,
  type: id === "dau" ? "Int64" : "String",
}));
const spec: TableSpec = {
  ...createTableSpec(columns),
  nesting: { groupBy: ["date"], column: "platform", root: "total" },
};
const rows: Cell[][] = [
  ["25-10", "iOS", 25],
  ["26-10", "total", 10],
  ["25-10", "total", 50],
  ["26-10", "iOS", 10],
  ["25-10", "android", 25],
];

const dimensions = [
  columns[0],
  { id: "region", name: "region", type: "String" },
  ...columns.slice(1),
];
const hierarchy = {
  ...createTableSpec(dimensions),
  nesting: {
    groupBy: ["date", "region"],
    column: "platform",
    root: "total",
    multilevel: true,
  },
};

it("links each subtotal to its nearest parent, independently of row order", () => {
  const input = [
    ["25", "RU", "iOS", 25],
    ["25", "DE", "iOS", 10],
    ["25", "RU", "total", 50],
    ["26", "DE", "android", 12],
    ["total", "total", "total", 72],
    ["25", "total", "total", 60],
    ["25", "RU", "android", 25],
    ["26", "total", "total", 12],
  ];
  const saved = tableSpecSchema.parse(JSON.parse(JSON.stringify(hierarchy)));
  const data = buildTable(dimensions, input, saved);
  expect(data.rows).toEqual(input);
  const edges = data.rowGroups!.map(({ root, children }) => [root, children]);
  expect(edges).toEqual(
    expect.arrayContaining([
      [4, [5, 7]],
      [5, [1, 2]],
      [2, [0, 6]],
      [7, [3]],
    ]),
  );
  expect(edges).toHaveLength(4);
  expect(new Set(data.rowGroups!.map((group) => group.key))).toHaveLength(4);
  const view = nestedRows(data, new Set());
  expect(view.rows).toEqual([4, 5, 1, 2, 0, 6, 7, 3].map((i) => input[i]));
  expect(view.rows.map((row) => view.branches.get(row)?.depth)).toEqual([
    0, 1, 2, 2, 3, 3, 1, 2,
  ]);
  // Re-sorting changes row indexes, not the identity of a collapsed branch.
  const closed = data.rowGroups!.find((group) => group.root === 2)!.key;
  const sorted = buildTable(dimensions, input, {
    ...saved,
    sort: { column: "dau", direction: "desc" },
  });
  const after = nestedRows(sorted, new Set([closed]));
  expect(after.rows).toEqual([4, 5, 2, 1, 7, 3].map((i) => input[i]));
  expect(after.branches.get(input[2])).toMatchObject({ expanded: false });
});

it("keeps off-axis CUBE totals exactly once and distinguishes SQL NULL from the text NULL", () => {
  const input = [
    [null, null, null, 50],
    ["25", null, null, 50],
    ["25", "RU", null, 50],
    ["25", null, "iOS", 25],
    ["25", "RU", "iOS", 25],
    [null, "RU", null, 50],
    [null, "RU", "iOS", 25],
    ["25", "RU", "NULL", 25],
  ];
  const data = buildTable(dimensions, input, {
    ...hierarchy,
    nesting: { ...hierarchy.nesting, root: null },
  });
  const parents = Object.fromEntries(
    data.rowGroups!.map(({ root, children }) => [root, children]),
  );
  expect(parents).toEqual({ 0: [1, 5], 1: [2, 3], 2: [4, 7], 5: [6] });
  expect(nestedRows(data, new Set()).rows).toEqual(
    [0, 1, 2, 4, 7, 3, 5, 6].map((i) => input[i]),
  );
});

it("follows a custom order and marker after filtering, sorting and hiding a dimension", () => {
  const input = [
    ["25", "RU", "iOS", 25],
    ["25", "RU", "Итого", 50],
    ["Итого", "RU", "Итого", 60],
    ["25", "RU", "android", 25],
    ["26", "RU", "iOS", 10],
    ["Итого", "DE", "Итого", 40],
  ];
  const data = buildTable(dimensions, input, {
    ...hierarchy,
    columns: { region: { hidden: true } },
    filters: [{ column: "region", op: "eq", value: "RU" }],
    sort: { column: "dau", direction: "desc" },
    nesting: {
      ...hierarchy.nesting,
      groupBy: ["region", "date"],
      root: "Итого",
    },
  });
  expect(data.columns.map((c) => c.id)).toEqual(["date", "platform", "dau"]);
  expect(data.rows.map((r) => r[2])).toEqual([60, 50, 25, 25, 10]);
  expect(data.rowGroups!.map(({ root, children }) => [root, children])).toEqual(
    [
      [0, [1, 4]],
      [1, [2, 3]],
    ],
  );
});

it("never guesses between duplicate subtotals or changes saved one-level grouping", () => {
  const input = [
    ["25", "total", "total", 50],
    ["25", "RU", "total", 50],
    ["25", "RU", "total", 50],
    ["25", "RU", "iOS", 25],
  ];
  const data = buildTable(dimensions, input, hierarchy);
  expect(data.rowGroups).toEqual([
    { key: expect.any(String), root: 0, children: [1, 2, 3] },
  ]);
  const legacy = {
    ...hierarchy,
    nesting: { groupBy: ["date", "region"], column: "platform", root: "total" },
  };
  expect(buildTable(dimensions, input, legacy).rowGroups).toEqual([]);
  expect(buildTable(dimensions, input, hierarchy).rows).toEqual(input);
});

it("keeps the query and its totals unchanged and independently collapses each root", () => {
  const saved = tableSpecSchema.parse(JSON.parse(JSON.stringify(spec)));
  const data = buildTable(columns, rows, saved);
  expect(data.rows).toEqual(rows);
  const expanded = nestedRows(data, new Set());
  expect(expanded.rows).toEqual([rows[1], rows[3], rows[2], rows[0], rows[4]]);
  expect(expanded.branches.get(rows[2])).toMatchObject({
    child: false,
    expanded: true,
    count: 2,
  });
  const collapsed = nestedRows(data, new Set([data.rowGroups![0].key]));
  expect(collapsed.rows).toEqual([rows[1], rows[3], rows[2]]);
  expect(collapsed.branches.get(rows[2])).toMatchObject({ expanded: false });
  expect(data.rows).toEqual(rows);
});

it("nests after sorting and filtering, retaining hidden group keys", () => {
  const data = buildTable(columns, rows, {
    ...spec,
    columns: { date: { hidden: true } },
    filters: [{ column: "date", op: "eq", value: "25-10" }],
    sort: { column: "platform", direction: "asc" },
  });
  expect(nestedRows(data, new Set()).rows).toEqual([
    ["total", 50],
    ["android", 25],
    ["iOS", 25],
  ]);
});

it("does not lose rows when roots are missing, ambiguous or filtered out", () => {
  const input = [rows[0], rows[1], rows[1], rows[3]];
  expect(nestedRows(buildTable(columns, input, spec), new Set()).rows).toEqual(
    input,
  );
  const filtered = buildTable(columns, rows, {
    ...spec,
    filters: [{ column: "platform", op: "neq", value: "total" }],
  });
  expect(filtered.rowGroups).toEqual([]);
  expect(filtered.rows).toHaveLength(3);
});

it("distinguishes a CUBE NULL from empty strings and literal NULL", () => {
  const input = [
    ["d", "", 4],
    ["d", "NULL", 1],
    ["d", null, 5],
  ];
  const data = buildTable(columns, input, {
    ...spec,
    nesting: { ...spec.nesting!, root: null },
  });
  expect(nestedRows(data, new Set()).rows).toEqual([
    input[2],
    input[0],
    input[1],
  ]);
  expect(snapshotTableSpec(columns.slice(1), spec).nesting).toBeUndefined();
  expect(
    tableSpecSchema.safeParse({
      ...spec,
      nesting: { ...spec.nesting!, groupBy: ["platform"] },
    }).success,
  ).toBe(false);
});
