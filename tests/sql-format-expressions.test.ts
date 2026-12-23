import { describe, expect, it } from "vitest";
import { formatSql } from "../src/client/sql-files";
import { formatSqlExpressions } from "../src/shared/sql-format/expressions";
import {
  defaultSqlFormat,
  type SqlFormatPreferences,
} from "../src/client/sql-format-preferences";

function layout(sql: string, changes: Partial<SqlFormatPreferences>) {
  return formatSqlExpressions(sql, "trino", {
    ...defaultSqlFormat,
    ...changes,
  });
}

describe("SQL expression layout", () => {
  it.each(["clickhouse", "trino", "duckdb", "jdbc"] as const)(
    "applies call spacing to keyword functions and unknown names in %s",
    (engine) => {
      const sql = "select GROUPING (platform), custom_score (id), db.score (id) + my_fn (x) from t where id in (1, 2) and (x > 0)";
      const result = formatSql(sql, engine);
      expect(result).toMatch(/GROUPING\(platform\)/i);
      expect(result).toContain("custom_score(id)");
      expect(result).toContain("db.score(id) + my_fn(x)");
      expect(result).toMatch(/IN \(1, 2\)/);
      expect(result).toMatch(/AND \(x > 0\)/);
      expect(formatSql(result, engine)).toBe(result);
      expect(formatSql(sql, engine, { spaceBeforeCall: true })).toMatch(/GROUPING \(platform\)/i);
    },
  );

  it("distinguishes projection modifiers, grouping sets, declarations and comments from calls", () => {
    const sql = "SELECT DISTINCT (a), f /* note */ (x), 'f (z)' FROM t GROUP BY GROUPING SETS ((a), ())";
    expect(layout(sql, {})).toBe(sql);
    expect(layout("WITH t (a) AS (SELECT 1) SELECT f (a) FROM t", {}))
      .toBe("WITH t (a) AS (SELECT 1) SELECT f(a) FROM t");
  });

  it("distinguishes function calls, grouping and type parameters", () => {
    const sql = "COALESCE(amount, (x + y), CAST(0 AS DECIMAL(12, 2)))";
    expect(layout(sql, {})).toBe(sql);
    expect(layout(sql, { spaceInsideParens: true })).toBe(
      "COALESCE(amount, ( x + y ), CAST(0 AS DECIMAL(12, 2)))",
    );
    expect(
      layout(sql, {
        spaceBeforeCall: true,
        spaceInsideCall: true,
        spaceBeforeComma: true,
        spaceAfterComma: false,
      }),
    ).toBe("COALESCE ( amount ,(x + y) ,CAST ( 0 AS DECIMAL(12, 2) ) )");
  });

  it("nests argument lists without treating commas in arrays or strings as separators", () => {
    const sql = "COALESCE(ROUND(a, 2), vals[1, 2], 'x,y')";
    expect(layout(sql, { argumentWrap: "chop", indent: 2 })).toBe(
      [
        "COALESCE(",
        "  ROUND(",
        "    a,",
        "    2",
        "  ),",
        "  vals[1, 2],",
        "  'x,y'",
        ")",
      ].join("\n"),
    );
  });

  it("counts the indentation of the call against the margin", () => {
    const sql = "    COALESCE(amount, 0)";
    const options = {
      argumentWrap: "ifLong",
      maxLineLength: sql.length,
    } as const;
    expect(layout(sql, options)).toBe(sql);
    expect(layout(sql, { ...options, maxLineLength: sql.length - 1 })).toBe(
      "    COALESCE(\n        amount,\n        0\n    )",
    );
  });

  it("keeps ClickHouse typed parameters, templates and comments intact", () => {
    const parameter = "{input:Map(String, Tuple(Int64, String))}";
    const comment = "/* CASE WHEN x, y THEN 1 END */";
    const result = formatSqlExpressions(
      `coalesce(${parameter}, ${comment} {{дата}}, 'x,y')`,
      "clickhouse",
      {
        ...defaultSqlFormat,
        argumentWrap: "chop",
        spaceInsideCall: true,
        spaceAfterComma: false,
        caseCollapse: true,
      },
    );
    expect(result).toContain(parameter);
    expect(result).toContain(comment + " {{дата}}");
    expect(result).toContain("'x,y'");
  });

  it("aligns THEN and optionally ELSE independently for each CASE", () => {
    const sql = "CASE\n  WHEN a THEN 1\n  WHEN b = 2 THEN 2\n  ELSE 0\nEND";
    const result = layout(sql, {
      caseAlignThen: true,
      caseAlignElse: true,
      indent: 2,
    });
    const [, first, second, fallback] = result.split("\n");
    expect(first.indexOf("THEN")).toBe(second.indexOf("THEN"));
    expect(fallback.indexOf("ELSE")).toBe(first.indexOf("THEN"));
  });

  it("uses separate indentation levels for WHEN, THEN and results", () => {
    const sql = "CASE\n  WHEN a THEN 1\n  ELSE 0\nEND";
    expect(
      layout(sql, {
        indent: 2,
        caseWrapThen: true,
        caseWrapResults: true,
        caseEnd: "when",
      }),
    ).toBe("CASE\n  WHEN a\n    THEN\n      1\n  ELSE\n    0\n  END");
    expect(layout(sql, { caseIndentWhen: false })).toBe(
      "CASE\nWHEN a THEN 1\nELSE 0\nEND",
    );
    expect(layout(sql, { caseWrapWhen: false, caseEnd: "inline" })).toBe(
      "CASE WHEN a THEN 1 ELSE 0 END",
    );
  });

  it("collapses short CASE expressions without crossing comments or literals", () => {
    const sql = "CASE\n    WHEN a THEN 'WHEN  END'\n    ELSE 0\nEND";
    const options = { caseCollapse: true };
    expect(layout(sql, options)).toBe(
      "CASE WHEN a THEN 'WHEN  END' ELSE 0 END",
    );
    expect(layout(sql, { ...options, maxLineLength: 20 })).toBe(sql);
    const comment = sql.replace("ELSE 0", "ELSE 0 -- keep this");
    expect(layout(comment, options)).toBe(comment);
  });

  it("applies expression options in the editor formatting pipeline", () => {
    const options = { spaceInsideCall: true, caseCollapse: true };
    const sql =
      "select coalesce(x, 0), case when x > 0 then 1 else 0 end from t";
    const formatted = formatSql(sql, "trino", options);
    expect(formatted).toContain("COALESCE( x, 0 )");
    expect(formatted).toContain("CASE WHEN x > 0 THEN 1 ELSE 0 END");
    expect(formatSql(formatted, "trino", options)).toBe(formatted);
  });
});
