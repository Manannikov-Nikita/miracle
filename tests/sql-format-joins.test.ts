import { describe, expect, it } from "vitest";
import { formatSql } from "../src/client/sql-files";
import { formatSqlJoins } from "../src/client/sql-format-joins";
import {
  defaultSqlFormat,
  type SqlFormatPreferences,
} from "../src/client/sql-format-preferences";

function layout(sql: string, changes: Partial<SqlFormatPreferences>) {
  return formatSqlJoins(sql, "trino", { ...defaultSqlFormat, ...changes });
}

describe("SQL join layout", () => {
  const joins = [
    "SELECT a.id",
    "FROM orders a",
    "    LEFT JOIN cities c ON c.id = a.city_id",
    "    JOIN regions r USING (region_id)",
  ].join("\n");

  it("keeps the existing style until a rule is selected", () => {
    expect(layout(joins, {})).toBe(joins);
  });

  it("places the first and subsequent joins independently, including ON and USING", () => {
    expect(
      layout(joins, {
        firstJoin: "fit",
        nextJoin: "newLine",
        joinIndent: "from",
        joinCondition: "newLine",
      }),
    ).toBe(
      [
        "SELECT a.id",
        "FROM orders a LEFT JOIN cities c",
        "    ON c.id = a.city_id",
        "JOIN regions r",
        "    USING (region_id)",
      ].join("\n"),
    );
  });

  it("includes the preceding table and indent when fitting a JOIN", () => {
    const sql = "    FROM a\n        CROSS JOIN b";
    const inline = "    FROM a CROSS JOIN b";
    expect(
      layout(sql, { firstJoin: "fit", maxLineLength: inline.length }),
    ).toBe(inline);
    expect(
      layout(sql, { firstJoin: "fit", maxLineLength: inline.length - 1 }),
    ).toBe(sql);
  });

  it("aligns table names, aliases, and conditions independently", () => {
    const result = layout(joins, {
      joinIndent: "table",
      alignJoinTables: true,
      alignJoinAliases: true,
      joinCondition: "tableIndented",
    });
    expect(result).toBe(
      [
        "SELECT a.id",
        "FROM orders a",
        "     LEFT JOIN cities  c",
        "                   ON c.id = a.city_id",
        "     JOIN      regions r",
        "                   USING (region_id)",
      ].join("\n"),
    );
  });

  it("does not absorb SQL following a line comment", () => {
    const sql =
      "FROM a -- b\n    JOIN items i /* ON */ ON i.id = a.id\n    AND i.val = 'JOIN y ON x'";
    expect(layout(sql, { firstJoin: "fit", joinCondition: "newLine" })).toBe(
      sql,
    );
  });

  it("measures tab stops before moving USING", () => {
    const sql = "\tFROM t\n\t\tJOIN u\n\t\t\tUSING (id)";
    const options = {
      indent: "tab",
      tabSize: 2,
      joinCondition: "fit",
    } as const;
    expect(layout(sql, { ...options, maxLineLength: 21 })).toBe(
      "\tFROM t\n\t\tJOIN u USING (id)",
    );
    expect(layout(sql, { ...options, maxLineLength: 20 })).toBe(sql);
  });

  it("keeps ClickHouse parameter contents opaque", () => {
    const sql = "FROM a\n    JOIN b ON a.id = {join:Tuple(String, UInt64)}";
    expect(
      formatSqlJoins(sql, "clickhouse", {
        ...defaultSqlFormat,
        joinIndent: "from",
        joinCondition: "newLine",
      }),
    ).toBe("FROM a\nJOIN b\n    ON a.id = {join:Tuple(String, UInt64)}");
  });

  it.each(["duckdb", "trino", "clickhouse"] as const)(
    "respects statement boundaries and a second format pass in %s",
    (engine) => {
      const sql =
        "select a.id from orders a left join cities c on a.cid=c.id and a.n=c.n; select * from a join b on a.id=b.id";
      const options = { joinIndent: "from", joinCondition: "newLine" } as const;
      const result = formatSql(sql, engine, options);
      expect(result).toContain(
        "\nLEFT JOIN cities c\n    ON a.cid = c.id\n    AND a.n = c.n;",
      );
      expect(result).toContain("\nJOIN b\n    ON a.id = b.id");
      expect(formatSql(result, engine, options)).toBe(result);
    },
  );
});

describe("SQL subquery layout", () => {
  const query = "FROM (\n        SELECT id\n        FROM items\n    ) t";

  it("moves each parenthesis separately and realigns the whole body", () => {
    expect(
      layout(query, {
        subqueryOpening: "indented",
        subqueryBody: "fit",
        subqueryClosing: "opening",
      }),
    ).toBe("FROM\n    (SELECT id\n     FROM items\n    ) t");
    expect(
      layout(query, {
        subqueryBody: "aligned",
        subqueryClosing: "body",
      }),
    ).toBe("FROM (\n      SELECT id\n      FROM items\n      ) t");
  });

  it("honors inner spaces and never treats CTEs or quoted SQL as subqueries", () => {
    const prefix = "WITH t AS (\n    SELECT '(SELECT id)' AS s\n)\nSELECT *\n";
    expect(
      layout(prefix + query, {
        subqueryBody: "fit",
        subqueryClosing: "fit",
        spaceInsideParens: true,
      }),
    ).toBe(prefix + "FROM ( SELECT id\n       FROM items ) t");
  });
});
