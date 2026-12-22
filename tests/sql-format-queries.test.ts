import { describe, expect, it } from "vitest";
import { formatSql } from "../src/client/sql-files";
import { defaultSqlFormat } from "../src/client/sql-format-preferences";
import { finishSqlLayout } from "../src/shared/sql-format/wrapping";
import {
  formatFields,
  formatSections,
} from "../src/client/components/sql-format-fields";

describe("SQL style rules", () => {
  it("makes every saved rule reachable and renders each example for all dialects", () => {
    const visible = new Set(
      formatSections.flatMap((s) => s.groups.flatMap(([, keys]) => keys)),
    );
    expect(visible).toEqual(new Set(Object.keys(defaultSqlFormat)));
    expect(visible).toEqual(new Set(Object.keys(formatFields)));
    for (const section of formatSections)
      for (const engine of ["clickhouse", "duckdb", "jdbc", "trino"] as const)
        expect(formatSql(section.example, engine).trim()).not.toBe("");
  });

  it("keeps the original buffer byte-for-byte when formatting is disabled", () => {
    const raw = "  select   'unfinished\r\n";
    expect(formatSql(raw, "trino", { disabled: true })).toBe(raw);
  });

  it("overrides just one compact clause and respects the select list threshold", () => {
    const sql =
      "select district, city from sales where qty > 1 group by district, city";
    const settings = {
      selectMaxInline: 2,
      whereBody: "newLine",
      groupWrap: "chop",
    } as const;
    const result = formatSql(sql, "trino", settings);
    expect(result).toBe(
      "SELECT district, city\nFROM sales\nWHERE\n    qty > 1\nGROUP BY district,\n    city",
    );
    expect(formatSql(result, "trino", settings)).toBe(result);
    expect(
      formatSql(sql, "trino", { ...settings, selectMaxInline: 1 }),
    ).toMatch(/SELECT district,\n +city/);
  });

  it("adds AS to implicit aliases without rewriting modifiers or window names", () => {
    const result = formatSql(
      "select distinct s.city district, sum(price) total, sum(qty) over w from sales s window w as (partition by s.city)",
      "trino",
      { useAs: true, alignAliases: false },
    );
    expect(result).toContain("SELECT DISTINCT s.city AS district,");
    expect(result).toContain("SUM(price) AS total");
    expect(result).not.toContain("OVER AS");
  });

  it("does not treat interval units as implicit aliases", () => {
    const result = formatSql(
      "select interval 3 days, t.created + interval 2 hours, 5 amount from t",
      "duckdb",
      { useAs: true },
    );
    expect(result).toMatch(/interval 3 days/i);
    expect(result).toMatch(/interval 2 hours/i);
    expect(result).toContain("5 AS amount");
  });

  it("measures operator widths before aligning THEN and protects unary minus", () => {
    const result = formatSql(
      "select case when qty >= 100 then 'a = b' when qty = 1 then 'one' else 'few' end from sales where x - -y <= z",
      "trino",
      { spaceAroundOperators: false, caseAlignThen: true },
    );
    expect(result).toContain("WHEN qty>=100 THEN 'a = b'");
    expect(result).toContain("WHEN qty=1    THEN 'one'");
    expect(result).not.toContain("x--");
    expect(result).toContain("y<=z");
  });

  it("keeps function argument spacing separate from SELECT lists", () => {
    const result = formatSql("select coalesce(a,b), c from t", "trino", {
      selectWrap: "ifLong",
      spaceAfterComma: false,
    });
    expect(result).toContain("SELECT COALESCE(a,b), c");
  });

  it("aligns sort directions only on separate lines", () => {
    const sql = "select region, qty from sales order by region asc, qty desc";
    const result = formatSql(sql, "trino", { alignOrder: true });
    expect(result).toContain("region ASC,\n    qty    DESC");
    expect(
      formatSql(sql, "trino", {
        alignOrder: true,
        orderWrap: "ifLong",
        orderBody: "fit",
      }),
    ).toContain("ORDER BY region ASC, qty DESC");
  });

  it("quotes only names and leaves reserved, complex and escaped names quoted", () => {
    const quoted = formatSql(
      "select sum(o.price) as revenue from sales o where o.city = 'Kazan' and o.dt = {{date}}",
      "trino",
      { identifierQuotes: "quote" },
    );
    expect(quoted).toContain('SUM("o"."price") AS "revenue"');
    expect(quoted).toContain("'Kazan'");
    expect(quoted).toContain("{{date}}");
    const unquoted = formatSql(
      'select "my_id", "select", "a b", "a""b" from "some_table"',
      "trino",
      { identifierQuotes: "unquote" },
    );
    expect(unquoted).toContain("SELECT my_id,");
    expect(unquoted).toContain("FROM some_table");
    for (const name of ['"select"', '"a b"', '"a""b"'])
      expect(unquoted).toContain(name);
  });

  it("decides leading commas per list and never leaves a comma alone", () => {
    const original =
      "select a\n , b\n , c\n , d,\n e from t group by a,\n b,\n c,\n d,\n e";
    const options = { commaPosition: "auto", groupWrap: "chop" } as const;
    const result = formatSql(original, "trino", options);
    expect(result.match(/^ +, /gm)).toHaveLength(4);
    expect(result).toContain("GROUP BY a,\n    b,");
    const kept = formatSql(original, "trino", {
      ...options,
      keepLineBreaks: true,
    });
    expect(kept).not.toMatch(/^\s*,\s*$/m);
  });

  it("keeps disabled snippets, block comment contents and markers in strings intact", () => {
    const protectedText =
      "/* sql-formatter-disable */\nSELECT\n    x + 1 as a,\n    price as b\nFROM\n    t;\n/* sql-formatter-enable */";
    expect(
      formatSql(protectedText, "trino", {
        selectWrap: "wrap",
        spaceAroundOperators: false,
      }),
    ).toContain(protectedText);
    const sql =
      "/*\n    -- text\n*/\n  -- real\nSELECT '--', -- first\n       field_name -- second";
    const result = finishSqlLayout(sql, sql, "trino", {
      ...defaultSqlFormat,
      commentAtFirstColumn: true,
      alignComments: true,
    });
    expect(result).toContain("/*\n    -- text\n*/\n-- real");
    const [first, second] = result.split("\n").slice(-2);
    expect(first.indexOf("-- first")).toBe(second.indexOf("-- second"));
  });
});
