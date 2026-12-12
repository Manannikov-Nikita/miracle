import { describe, it, expect } from "vitest";
import { formatSql, sqlFileName } from "../src/client/sql-files";
describe("SQL files and dialect formatting", () => {
  it("preserves case-sensitive ClickHouse function names", () => {
    expect(
      formatSql(
        "select toStartOfMonth(sold_at), uniqExact(region) from demo.sales",
        "clickhouse",
      ),
    ).toContain("toStartOfMonth(");
    expect(
      formatSql("select uniqExact(region) from demo.sales", "clickhouse"),
    ).toContain("uniqExact(");
  });
  it("formats ClickHouse without altering literals or comments", () => {
    const r = formatSql(
      "select toStartOfMonth(sold_at) as month,sum(amount) as revenue from demo.sales where comment='select from; -- untouched' group by month",
      "clickhouse",
    );
    expect(r).toContain("SELECT");
    expect(r).toContain("\n");
    expect(r).toContain("'select from; -- untouched'");
    expect(r).toContain("GROUP BY");
  });
  it("supports Trino expressions and preserves semantic tokens", () => {
    const r = formatSql(
      "select date_trunc('month',orderdate) as month, count(*) from tpch.tiny.orders group by 1",
      "trino",
    );
    expect(r).toContain("'month'");
    expect(r).toContain("tpch.tiny.orders");
    expect(r).toContain("COUNT(*)");
  });
  it("normalizes downloaded SQL file names without doubling extensions", () => {
    expect(sqlFileName("revenue.sql")).toBe("revenue.sql");
    expect(sqlFileName("revenue")).toBe("revenue.sql");
    expect(sqlFileName("../my/file")).toBe(".._my_file.sql");
  });
  it("does not silently replace SQL on formatting error", () => {
    expect(() => formatSql("SELECT 'unclosed", "trino")).toThrow();
  });

  it("applies case and indentation choices without forcing AS alignment", () => {
    const sql = "SELECT id AS item, SUM(amount) AS total FROM orders";
    const result = formatSql(sql, "trino", {
      indent: 2,
      keywordCase: "lower",
      functionCase: "lower",
      alignAliases: false,
    });
    expect(result).toBe(
      "select\n  id as item,\n  sum(amount) as total\nfrom\n  orders",
    );
    expect(formatSql(result, "trino")).toBe(formatSql(sql, "trino"));
  });

  it("places logical operators at line ends and removes empty lines on request", () => {
    const sql = "select id from orders where x = 1 and y = 2; select 3";
    const result = formatSql(sql, "duckdb", {
      indent: "tab",
      logicalOperatorNewline: "after",
      linesBetweenQueries: 0,
    });
    expect(result).toContain("\tx = 1 AND\n\ty = 2;\nSELECT\n\t3");
    expect(formatSql(sql, "duckdb")).toContain(
      "x = 1\n    AND y = 2;\n\n\nSELECT",
    );
  });

  it("protects ClickHouse function case even with uppercase functions enabled", () => {
    const result = formatSql(
      "select sum(n), uniqExact(id) from events",
      "clickhouse",
      {
        functionCase: "upper",
      },
    );
    expect(result).toContain("sum(n)");
    expect(result).toContain("uniqExact(id)");
    expect(result).toContain("FROM\n    events");
    const lower = formatSql("SELECT sum(N) FROM Events", "clickhouse", {
      keywordCase: "lower",
      functionCase: "lower",
    });
    expect(lower).toContain("sum(N)");
    expect(lower).toContain("from\n    Events");
  });

  it.each(["clickhouse", "trino", "duckdb"] as const)(
    "keeps unquoted date templates and quoted text intact in %s",
    (engine) => {
      const sql = "select {{date}}, {{отчёт}}, 'SELECT {{date}}; AS'";
      const result = formatSql(sql, engine, { keywordCase: "lower" });
      expect(result).toContain("    {{date}},\n    {{отчёт}},");
      expect(result).toContain("'SELECT {{date}}; AS'");
    },
  );

  it("counts indentation when wrapping arithmetic at SQL token boundaries", () => {
    const sql =
      "select gross_sales + handling_fees + shipping - campaign_discount as net_sales from sales";
    const options = { maxLineLength: 40, indent: 8 } as const;
    const original = formatSql(sql, "trino", { indent: 8 });
    expect(formatSql(sql, "trino", { ...options, maxLineLength: 0 })).toBe(
      original,
    );
    const result = formatSql(sql, "trino", options);
    expect(result).not.toBe(original);
    expect(result.split("\n").every((line) => line.length <= 40)).toBe(true);
    expect(result.replace(/\s+/g, " ")).toBe(original.replace(/\s+/g, " "));
    expect(formatSql(result, "trino", options)).toBe(result);
  });

  it.each(["clickhouse", "trino", "duckdb"] as const)(
    "fits the first CTE line at the exact margin including indentation in %s",
    (engine) => {
      const sql =
        "with report_rows as (select id from sales) select * from report_rows";
      const header = "    report_rows AS (SELECT";
      const exact = { cteBody: "fit", maxLineLength: header.length } as const;
      const result = formatSql(sql, engine, exact);
      const base = " ".repeat(header.indexOf("SELECT"));
      expect(result).toContain(`${header}\n${base}    id\n${base}FROM\n`);
      expect(formatSql(result, engine, exact)).toBe(result);
      expect(
        formatSql(sql, engine, { ...exact, maxLineLength: header.length - 1 }),
      ).toContain(
        "    report_rows AS (\n        SELECT\n            id\n        FROM\n",
      );
    },
  );

  it("places the CTE body independently of the opening parenthesis", () => {
    const sql =
      "with report_rows as (select id from sales) select * from report_rows";
    const separate = { cteParentheses: "newLine", maxLineLength: 20 } as const;
    expect(formatSql(sql, "trino", separate)).toContain(
      "report_rows AS\n    (SELECT\n         id\n     FROM\n",
    );
    expect(
      formatSql(sql, "trino", { ...separate, cteBody: "newLine" }),
    ).toContain("report_rows AS\n    (\n        SELECT\n");
    expect(formatSql(sql, "trino", { cteBody: "newLine" })).toContain(
      "report_rows AS (\n        SELECT\n",
    );
  });

  it.each([2, 4, "tab"] as const)(
    "aligns CTE clauses under SELECT with indent %s",
    (indent) => {
      const sql =
        "with daily as (select region, price * qty + tax as amount from sales " +
        "where day = {{date}} and qty > 0) select * from daily";
      const result = formatSql(sql, "trino", { indent });
      const lines = result.replace(/\t/g, "    ").split("\n");
      expect(lines[1]).toMatch(/daily AS \(SELECT$/);
      const base = " ".repeat(lines[1].indexOf("SELECT"));
      const unit = " ".repeat(indent === "tab" ? 4 : indent);
      const field = base + unit;
      expect(lines.slice(2, 9)).toEqual([
        field + "region,",
        field + "price * qty + tax AS amount",
        base + "FROM",
        field + "sales",
        base + "WHERE",
        field + "day = {{date}}",
        field + "AND qty > 0",
      ]);
      expect(lines[9]).toBe(unit + ")");
      expect(lines[10]).toBe("SELECT");
    },
  );

  it("preserves multiline literals while shifting the surrounding CTE", () => {
    const literal = "'first\n  ) FROM text\n    last'";
    const result = formatSql(
      `with daily as (select ${literal} from sales) select * from daily`,
      "trino",
    );
    const base = " ".repeat("    daily AS (".length);
    expect(result).toContain(`${literal}\n${base}FROM\n`);
  });

  it("does not join a comment between the opening parenthesis and SELECT", () => {
    const sql =
      "with daily as (\n-- keep this line\nselect id from sales) select * from daily";
    const result = formatSql(sql, "trino", { cteBody: "fit" });
    expect(result).toBe(formatSql(sql, "trino", { cteBody: "newLine" }));
    expect(result).toMatch(/-- keep this line\n +SELECT/);
  });

  it("scopes the alignment of nested and sibling CTEs to their own bodies", () => {
    const sql =
      "with daily as (with raw_sales as (select id from sales) select id from raw_sales), " +
      "totals as (select id from daily) select id, 'AS (SELECT 1)' from totals window w as (partition by id)";
    const original = formatSql(sql, "trino");
    expect(original).toContain("daily AS (WITH\n");
    expect(original).toContain("raw_sales AS (SELECT\n");
    expect(original).toContain("totals AS (SELECT\n");
    expect(formatSql(sql, "trino", { cteParentheses: "sameLine" })).toBe(
      original,
    );
    const options = { cteParentheses: "newLine" } as const;
    const result = formatSql(sql, "trino", options);
    expect(result.match(/(?:daily|raw_sales|totals) AS\n +\(/g)).toHaveLength(
      3,
    );
    for (const formatted of [original, result]) {
      const lines = formatted.split("\n");
      const nested = lines.find((line) => line.endsWith("(WITH"))!;
      const withColumn = nested.indexOf("WITH");
      const selects = lines.filter((line) => line.endsWith("(SELECT"));
      const from = lines.filter((line) => line.trim() === "FROM");
      expect(from.map((line) => line.indexOf("FROM"))).toEqual([
        selects[0].indexOf("SELECT"),
        withColumn,
        selects[1].indexOf("SELECT"),
        0,
      ]);
      expect(formatted).toContain(
        `\n${" ".repeat(withColumn + 4)}raw_sales AS`,
      );
      expect(formatted).toContain("\n    totals AS");
      expect(formatted).toContain("'AS (SELECT 1)'");
    }
    expect(result.slice(result.lastIndexOf("\nSELECT"))).toBe(
      original.slice(original.lastIndexOf("\nSELECT")),
    );
    expect(formatSql(result, "trino", options)).toBe(result);
  });

  it("keeps long literals, quoted names, comments and parameters intact", () => {
    const literal =
      "'keep this AS (SELECT value FROM source) as a single string'";
    const name = '"column with a very long name containing spaces"';
    const comment = "/* keep this AS (SELECT value FROM source) unchanged */";
    const result = formatSql(
      `select ${literal}, ${name}, {{report_day}}, {lookup:Map(String, String)} ${comment}`,
      "clickhouse",
      { maxLineLength: 40, cteParentheses: "newLine", alignAliases: false },
    );
    for (const token of [
      literal,
      name,
      comment,
      "{{report_day}}",
      "{lookup:Map(String, String)}",
    ])
      expect(result).toContain(token);
  });

  describe.each(["clickhouse", "trino"] as const)(
    "%s alias alignment",
    (engine) => {
      const call = (name: string) =>
        engine === "trino" ? name.toUpperCase() : name;

      it("aligns AS and alias starts after the longest SELECT expression", () => {
        const result = formatSql(
          "select id as identifier, sum(amount) as revenue, count(*) as order_count from orders",
          engine,
        );
        expect(result).toBe(
          [
            "SELECT",
            "    id          AS identifier,",
            `    ${call("sum")}(amount) AS revenue,`,
            `    ${call("count")}(*)    AS order_count`,
            "FROM",
            "    orders",
          ].join("\n"),
        );
        expect(formatSql(result, engine)).toBe(result);
      });

      it("keeps each CTE and outer SELECT alignment independent", () => {
        const result = formatSql(
          "with sales as (select id as item, sum(amount) as total from orders group by id) select item as identifier, total * 2 as doubled from sales as src",
          engine,
        );
        const base = " ".repeat("    sales AS (".length);
        expect(result).toContain(`\n${base}    id          AS item,`);
        expect(result).toContain(
          `\n${base}    ${call("sum")}(amount) AS total`,
        );
        expect(result).toContain(`\n${base}GROUP BY\n${base}    id\n`);
        expect(result).toContain("    item      AS identifier,");
        expect(result).toContain("    total * 2 AS doubled");
        expect(result).toContain("    sales AS src");
        expect(formatSql(result, engine)).toBe(result);
      });

      it("preserves AS in CAST, strings, comments and quoted aliases", () => {
        const result = formatSql(
          "select 'AS untouched' as label, cast(amount as decimal(10,2)) as amount_value, id /* AS inner */ as \"alias AS text\" from orders as src -- AS trailing",
          engine,
        );
        expect(result).toContain("'AS untouched'");
        expect(result).toContain(`${call("cast")}(amount AS decimal(10, 2))`);
        expect(result).toContain("/* AS inner */");
        expect(result).toContain('AS "alias AS text"');
        expect(result).toContain("    orders AS src -- AS trailing");
        const columns = [
          "AS label",
          "AS amount_value",
          'AS "alias AS text"',
        ].map((alias) => {
          const line = result
            .split("\n")
            .find((value) => value.includes(alias));
          expect(line).toBeDefined();
          return line!.indexOf(alias);
        });
        expect(new Set(columns).size).toBe(1);
        expect(formatSql(result, engine)).toBe(result);
      });

      it("uses independent alias columns for UNION branches", () => {
        const result = formatSql(
          "select id as identifier, sum(amount) as revenue from orders union all select x as first_value, y + 1 as second_value from other_orders",
          engine,
        );
        expect(result).toContain("    id          AS identifier,");
        expect(result).toContain(`    ${call("sum")}(amount) AS revenue`);
        expect(result).toContain("\nUNION ALL\nSELECT\n");
        expect(result).toContain("    x     AS first_value,");
        expect(result).toContain("    y + 1 AS second_value");
        expect(formatSql(result, engine)).toBe(result);
      });

      it("aligns multiline CASE aliases without changing an inner CAST", () => {
        const result = formatSql(
          "select id as identifier, case when amount > 10 then cast(amount as decimal(10,2)) else 0 end as category, sum(amount) as revenue from orders",
          engine,
        );
        expect(result).toContain("    id          AS identifier,");
        expect(result).toContain("    END         AS category,");
        expect(result).toContain(`    ${call("sum")}(amount) AS revenue`);
        expect(result).toContain(
          `THEN ${call("cast")}(amount AS decimal(10, 2))`,
        );
        expect(formatSql(result, engine)).toBe(result);
      });

      it("does not share an alias column across separate statements", () => {
        const result = formatSql(
          "select id as identifier, sum(amount) as revenue from orders; select x as first_value, y + 1 as second_value from other_orders;",
          engine,
        );
        expect(result).toContain("    id          AS identifier,");
        expect(result).toContain(`    ${call("sum")}(amount) AS revenue`);
        expect(result).toContain("    x     AS first_value,");
        expect(result).toContain("    y + 1 AS second_value");
        expect(formatSql(result, engine)).toBe(result);
      });
    },
  );
});
