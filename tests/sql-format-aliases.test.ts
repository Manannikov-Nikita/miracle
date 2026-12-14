import { describe, expect, it } from "vitest";
import { formatSql } from "../src/client/sql-files";

describe("SELECT alias alignment", () => {
  it.each(["duckdb", "trino", "clickhouse", "jdbc"] as const)(
    "aligns implicit aliases and mixed lists without changing AS in %s",
    (engine) => {
      const sum = engine === "clickhouse" ? "sum" : "SUM";
      const implicit = formatSql(
        "select id item, sum(amount) revenue, price + tax gross from orders",
        engine,
      );
      expect(implicit).toBe(
        [
          "SELECT id          item,",
          `       ${sum}(amount) revenue,`,
          "       price + tax gross",
          "FROM orders",
        ].join("\n"),
      );
      const mixed = formatSql(
        'select id as item, sum(amount) revenue, sku AS "Код товара" from orders',
        engine,
      );
      expect(mixed).toBe(
        [
          "SELECT id       AS item,",
          `       ${sum}(amount) revenue,`,
          '       sku      AS "Код товара"',
          "FROM orders",
        ].join("\n"),
      );
      expect(formatSql(implicit, engine)).toBe(implicit);
      expect(formatSql(mixed, engine)).toBe(mixed);
    },
  );

  it("keeps AS insertion and alignment independent", () => {
    const sql = "select id item, sum(amount) revenue from orders";
    const lower = { keywordCase: "lower", functionCase: "lower" } as const;
    expect(formatSql(sql, "trino", { ...lower, alignAliases: false })).toBe(
      "select id item,\n       sum(amount) revenue\nfrom orders",
    );
    expect(formatSql(sql, "trino", { ...lower, useAs: true })).toBe(
      "select id          as item,\n       sum(amount) as revenue\nfrom orders",
    );
  });

  it("aligns the last line of CASE and keeps each CTE and outer SELECT independent", () => {
    const sql =
      "with s as (select id item, sum(amount) revenue from orders) " +
      "select case when item > 0 then cast(item as int) else 0 end ref, revenue + 1 as total from s";
    const result = formatSql(sql, "trino");
    expect(result).toContain("s AS (SELECT id          item,");
    expect(result).toContain("SUM(amount) revenue");
    expect(result).toContain("THEN CAST(item AS int)");
    expect(result).toContain(
      "END            ref,\n       revenue + 1 AS total",
    );
    expect(formatSql(result, "trino")).toBe(result);
  });

  it("leaves modifiers, operands, multiword types, units and window names intact", () => {
    const sql =
      "select distinct a, price + tax, price::double precision, " +
      "ts::timestamp with time zone, interval 2 hours, created + interval 1 day, " +
      "sum(qty) over w, id item, sum(amount) revenue from sales window w as (partition by x)";
    const result = formatSql(sql, "duckdb");
    const baseline = formatSql(sql, "duckdb", { alignAliases: false });
    expect(result).toBe(baseline.replace("id item,", "id          item,"));
    expect(result).toContain("id          item,");
  });

  it("aligns a month alias after a ClickHouse function", () => {
    const result = formatSql(
      "select toStartOfMonth(ts) month, id item from sales",
      "clickhouse",
    );
    expect(result).toContain(
      "toStartOfMonth(ts) month,\n       id                 item",
    );
  });

  it("preserves comments, string literals, standalone aliases and disabled regions", () => {
    const sql =
      "select a /* AS inner */ x, b -- comment\nlabel, " +
      "/* sql-formatter-disable */ region     name, price cost /* sql-formatter-enable */, " +
      "sum(amount) revenue, 'AS' \"Alias AS name\" from sales -- trailing AS";
    const result = formatSql(sql, "duckdb");
    expect(result).toContain("a /* AS inner */ x,");
    expect(result).toContain("b -- comment\n       label,");
    expect(result).toContain("region     name, price cost");
    expect(result).toContain("SUM(amount)      revenue,");
    expect(result).toContain("'AS'             \"Alias AS name\"");
    expect(result).toContain("FROM sales -- trailing AS");
    expect(formatSql(result, "duckdb")).toBe(result);
  });

  it("respects inline lists, leading commas and the line limit including punctuation", () => {
    const sql = "select id identifier, sum(amount) total from t";
    const format = (maxLineLength: number) =>
      formatSql(sql, "duckdb", { maxLineLength });
    expect(format(30)).toContain("SELECT id          identifier,");
    expect(format(29)).toContain("SELECT id identifier,");
    expect(formatSql(sql, "duckdb", { selectWrap: "ifLong" })).toContain(
      "SELECT id identifier, SUM(amount) total",
    );
    expect(formatSql(sql, "duckdb", { selectComma: "before" })).toContain(
      "SELECT id          identifier\n     , SUM(amount) total",
    );
  });
});
