import { describe, expect, it } from "vitest";
import { sqlSuggestions } from "../src/client/sql-completion";
import { validateSql } from "../src/client/sql-diagnostics";
import { sqlRelationHighlights } from "../src/client/sql-relations";
import { cursorIn } from "./helpers/cursor";

const arrays = [
  { name: "props.items", type: "Array(String)" },
  { name: "props.price", type: "Array(Decimal(10, 2))" },
];
const packed = [
  { name: "props", type: "Nested(items String, price Decimal(10, 2))" },
];
const context = { engine: "clickhouse" as const, database: "demo" };
const metadata = (columns = arrays) => ({
  ...context,
  tables: [
    { schema: "demo", name: "orders", columns },
    {
      schema: "archive",
      name: "orders",
      columns: [{ name: "id", type: "UInt64" }],
    },
  ],
});
const colors = (sql: string, columns = arrays) =>
  sqlRelationHighlights(sql, "clickhouse", metadata(columns)).map(
    ({ start, end, relationIndex }) => [sql.slice(start, end), relationIndex],
  );

describe.each([{ columns: arrays }, { columns: packed }])(
  "ClickHouse Nested ($columns.0.type)",
  ({ columns }) => {
    it("colors both parts of a known field, including array expressions and quoted names", () => {
      expect(
        colors(
          'SELECT props.items[1], arraySum("props".price), `props.items` FROM orders',
          columns,
        ),
      ).toEqual([
        ["props", 0],
        ["items", 0],
        ['"props"', 0],
        ["price", 0],
        ["`props.items`", 0],
        ["orders", 0],
      ]);
    });

    it("completes only the member after a dot with its array type", () => {
      for (const prefix of ["props.", "o.props.", "`o`.`props`."]) {
        const [sql, offset] = cursorIn(`SELECT ${prefix}| FROM orders o`);
        const items = sqlSuggestions(
          sql,
          sql.slice(0, offset),
          metadata(columns).tables,
          context,
        );
        expect(
          items.map(({ insertText, detail }) => [insertText, detail]),
        ).toEqual([
          ["items", "demo.orders · Array(String)"],
          ["price", "demo.orders · Array(Decimal(10, 2))"],
        ]);
      }
    });

    it("marks a typo only after loading a known Nested family", () => {
      const sql =
        "SELECT props.items, props.pirce, o.props.price, x.unknown FROM orders o";
      const issues = validateSql(sql, metadata(columns));
      expect(
        issues.map(({ code, start, end }) => [code, sql.slice(start, end)]),
      ).toEqual([["unknown-column", "pirce"]]);
      expect(
        validateSql(sql, {
          ...metadata(columns),
          hasLoadedColumns: () => false,
        }),
      ).toEqual([]);
    });

    it("keeps explicitly projected Nested names and types through a CTE", () => {
      const source = "WITH q AS (SELECT o.props.items FROM orders o) ";
      const statement = source + "SELECT props.items FROM q";
      expect(colors(statement, columns).slice(-3)).toEqual([
        ["props", 1],
        ["items", 1],
        ["q", 1],
      ]);
      const input = source + "SELECT q.props.";
      expect(
        sqlSuggestions(
          input + " FROM q",
          input,
          metadata(columns).tables,
          context,
        ).map(({ insertText }) => insertText),
      ).toEqual(["items"]);
    });
  },
);

it("preserves source colors in self-joins and skips ambiguous or unknown members", () => {
  expect(
    colors(
      "SELECT a.props.items, b.props.price, props.items, a.props.pirce FROM orders a JOIN orders b ON true",
    ),
  ).toEqual([
    ["a", 0],
    ["props", 0],
    ["items", 0],
    ["b", 1],
    ["props", 1],
    ["price", 1],
    ["a", 0],
    ["orders", 0],
    ["a", 0],
    ["orders", 1],
    ["b", 1],
  ]);
  const join = " FROM orders a JOIN orders b ON true";
  const complete = (input: string) =>
    sqlSuggestions(input + join, input, metadata().tables, context).map(
      ({ insertText }) => insertText,
    );
  expect(complete("SELECT props.")).toEqual([]);
  expect(complete("SELECT b.props.")).toEqual(["items", "price"]);
  expect(complete("SELECT a.")).toEqual(["props.items", "props.price"]);
});

it("keeps valid array subcolumns and regular alias references free of warnings", () => {
  expect(
    validateSql("SELECT props.size0 FROM orders", metadata(packed)),
  ).toEqual([]);
  expect(
    validateSql("SELECT o.props.items.size0 FROM orders o", metadata()),
  ).toEqual([]);
  expect(
    validateSql("SELECT props.items FROM orders props", metadata()),
  ).toEqual([]);
});

it("does not mark the parent as missing while waiting for a member after the dot", () => {
  for (const prefix of ["props.", "o.props."])
    expect(validateSql(`SELECT ${prefix} FROM orders o`, metadata())).toEqual(
      [],
    );
});

it("respects case, source database, scopes and dialect, ignoring comments and strings", () => {
  const sql =
    "SELECT props.items, Props.price, 'props.items' FROM orders /* props.price */";
  expect(colors(sql)).toEqual([
    ["props", 0],
    ["items", 0],
    ["orders", 0],
  ]);
  expect(colors("SELECT props.items FROM archive.orders")).toEqual([
    ["archive", 0],
    ["orders", 0],
  ]);
  expect(colors("SELECT props.items FROM (SELECT * FROM orders) q")).toEqual([
    ["props", 0],
    ["items", 0],
    ["orders", 1],
    ["q", 0],
  ]);
  expect(sqlRelationHighlights(sql, "trino", metadata())).toHaveLength(1);
  expect(sqlRelationHighlights(sql, "clickhouse")).toHaveLength(1);
});
