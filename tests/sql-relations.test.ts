import { describe, expect, it } from "vitest";
import {
  sqlSuggestions,
  referencedSqlTables,
} from "../src/client/sql-completion";
import { sqlRelationHighlights } from "../src/client/sql-relations";
import type { Engine, SchemaTable } from "../src/shared/types";
import { cursorIn } from "./helpers/cursor";

const tables: SchemaTable[] = [
  {
    schema: "demo",
    name: "orders",
    columns: [
      { name: "id", type: "int" },
      { name: "customer_id", type: "int" },
    ],
  },
  {
    schema: "demo",
    name: "customers",
    columns: [
      { name: "id", type: "int" },
      { name: "name", type: "varchar" },
    ],
  },
];
const complete = (marked: string, engine: Engine, metadata = tables) => {
  const [sql, cursor] = cursorIn(marked);
  return sqlSuggestions(sql, sql.slice(0, cursor), metadata, { engine });
};
const colors = (sql: string, engine: Engine) =>
  sqlRelationHighlights(sql, engine).map(({ start, end, relationIndex }) => [
    sql.slice(start, end),
    relationIndex,
  ]);

describe.each<Engine>(["trino", "clickhouse"])(
  "%s relation aliases",
  (engine) => {
    it("offers aliases before metadata is available, with original identifier quotes", () => {
      const items = complete(
        'SELECT | FROM demo.orders AS "Order row" LEFT JOIN demo.customers c ON true',
        engine,
        [],
      );
      expect(items).toContainEqual(
        expect.objectContaining({
          label: "Order row",
          insertText: '"Order row"',
          detail: "demo.orders",
        }),
      );
      expect(items).toContainEqual(
        expect.objectContaining({
          label: "c",
          insertText: "c",
          detail: "demo.customers",
        }),
      );
    });

    it("qualifies joined columns, including separately aliased copies of the same table", () => {
      const items = complete(
        "SELECT * FROM orders o JOIN orders previous ON |",
        engine,
      );
      expect(
        items
          .filter((item) => item.kind === "column")
          .map((item) => item.insertText),
      ).toEqual([
        "o.id",
        "o.customer_id",
        "previous.id",
        "previous.customer_id",
      ]);
    });

    it("resolves quoted and commented JOIN qualifiers before the FROM is complete", () => {
      const items = complete(
        'SELECT "клиент" /* here */ .\n| FROM orders o LEFT JOIN demo.customers AS "клиент" ON o.id = "клиент".id',
        engine,
      );
      expect(items.map((item) => item.insertText)).toEqual(["id", "name"]);
    });

    it("completes projected or inherited columns of a joined subquery or CTE", () => {
      const query =
        "WITH recent AS (SELECT o.* FROM orders o) SELECT * FROM recent r JOIN (SELECT DISTINCT id, name AS label FROM customers) c ON ";
      expect(complete(query + "c.|", engine).map((i) => i.insertText)).toEqual([
        "id",
        "label",
      ]);
      expect(complete(query + "r.|", engine).map((i) => i.insertText)).toEqual([
        "id",
        "customer_id",
      ]);
      expect(referencedSqlTables(query, tables, { engine })).toEqual(tables);
    });

    it("offers explicit CTE column lists in a JOIN without catalog metadata", () => {
      const sql =
        "WITH people (identifier, display_name) AS (SELECT 1, 'A') SELECT * FROM people first JOIN people second ON first.identifier = second.|";
      expect(complete(sql, engine, []).map((item) => item.insertText)).toEqual([
        "identifier",
        "display_name",
      ]);
    });

    it("does not suggest a later JOIN inside an earlier ON clause", () => {
      const sql =
        "SELECT * FROM orders a JOIN customers b ON | JOIN orders later ON true";
      const inserts = complete(sql, engine).map((item) => item.insertText);
      expect(inserts).toContain("b.id");
      expect(inserts).not.toContain("later");
      expect(inserts).not.toContain("later.id");
    });

    it("uses the same palette entry for every declaration and qualifier, separating self-joins", () => {
      const sql =
        "SELECT a.id, b.name FROM demo.customers a LEFT JOIN demo.customers AS b ON a.id = b.id";
      expect(colors(sql, engine)).toEqual([
        ["a", 0],
        ["b", 1],
        ["demo", 0],
        ["customers", 0],
        ["a", 0],
        ["demo", 1],
        ["customers", 1],
        ["b", 1],
        ["a", 0],
        ["b", 1],
      ]);
    });

    it("isolates declarations in comments, strings, nested scopes and set-operation branches", () => {
      const sql =
        "SELECT a.id, (SELECT a.name FROM customers a WHERE a.id = 1), 'a.id FROM fake f' FROM orders a /* a.id */ UNION ALL SELECT a.id FROM customers a";
      expect(colors(sql, engine)).toEqual([
        ["a", 1],
        ["a", 0],
        ["customers", 0],
        ["a", 0],
        ["a", 0],
        ["orders", 1],
        ["a", 1],
        ["a", 2],
        ["customers", 2],
        ["a", 2],
      ]);
    });

    it("scopes bare table references and comma joins while ignoring FROM inside expressions", () => {
      const sql =
        "SELECT orders.id, c.name, EXTRACT(YEAR FROM c.created) FROM demo.orders, demo.customers c WHERE c.id IS DISTINCT FROM orders.id";
      expect(colors(sql, engine)).toEqual([
        ["orders", 0],
        ["c", 1],
        ["c", 1],
        ["demo", 0],
        ["orders", 0],
        ["demo", 1],
        ["customers", 1],
        ["c", 1],
        ["c", 1],
        ["orders", 0],
      ]);
    });
  },
);

it("respects ClickHouse comment and heredoc delimiters in JOIN analysis and suggestions", () => {
  const sql =
    "SELECT $tag$a.id FROM bogus$tag$ FROM orders a # JOIN fake b\n WHERE a.id";
  expect(colors(sql, "clickhouse")).toEqual([
    ["orders", 0],
    ["a", 0],
    ["a", 0],
  ]);
  expect(complete("SELECT 1 FROM orders o # o.|", "clickhouse")).toEqual([]);
});
