import { describe, expect, it } from "vitest";
import { formatPythonSql } from "../src/client/python-sql-format";
import { formatSql } from "../src/client/sql-files";
import { displayWidth } from "../src/client/sql-format-width";

describe.each(["trino", "clickhouse", "duckdb", "jdbc"] as const)(
  "%s IN lists",
  (engine) => {
    it("keeps explicit groups, even with quoted commas and nested arguments", () => {
      const source =
        "select id from sales where id not in ('a,b', coalesce(a,b), 'c',\n'd', 'e', 'f',\n'g', 'h')";
      const result = formatSql(source, engine);
      expect(result).toMatch(
        /NOT IN \(\n +'a,b', coalesce\(a, b\), 'c',\n +'d', 'e', 'f',\n +'g', 'h'\n *\)/i,
      );
      expect(formatSql(result, engine)).toBe(result);
    });

    it("packs a long or formerly vertical list to the configured width", () => {
      const values = Array.from({ length: 60 }, (_, i) => String(i + 100));
      for (const separator of [", ", ",\n"]) {
        const sql =
          "select id from t where id in (" + values.join(separator) + ")";
        const options = {
          maxLineLength: 23,
          indent: "tab",
          tabSize: 4,
        } as const;
        const result = formatSql(sql, engine, options);
        expect(result).toContain("100, 101, 102,");
        expect(result.match(/\d+/g)).toEqual(values);
        for (const line of result.split("\n"))
          expect(displayWidth(line)).toBeLessThanOrEqual(23);
        expect(formatSql(result, engine, options)).toBe(result);
      }
    });

    it("supports width-only reflow, fixed counts and one item per line", () => {
      const sql = "select * from t where id in (1, 2,\n3, 4,\n5, 6,\n7)";
      expect(formatSql(sql, engine, { inListWrap: "wrap" })).toContain(
        "IN (1, 2, 3, 4, 5, 6, 7)",
      );
      expect(formatSql(sql, engine, { inListWrap: 3 })).toMatch(
        /1, 2, 3,\n +4, 5, 6,\n +7/,
      );
      expect(formatSql(sql, engine, { inListWrap: "chop" })).toMatch(
        /1,\n +2,\n +3,/,
      );
    });

    it("preserves independent groups in subqueries and multiple statements", () => {
      const result = formatSql(
        "select * from t where x in (select a,b from u where a in (1,2,\n3,4)); select * from v where y in (1,2,3,\n4,5,6)",
        engine,
      );
      expect(result).toMatch(/SELECT a,\s+b\s+FROM u/);
      expect(result).toMatch(/1, 2,\n +3, 4/);
      expect(result).toMatch(/1, 2, 3,\n +4, 5, 6/);
      expect(formatSql(result, engine)).toBe(result);
    });
  },
);

it("keeps leading commas, tuple boundaries and ClickHouse parameters intact", () => {
  const result = formatSql(
    "select * from t where pair in ((1, 2), (3, 4), (5, 6), {p:Tuple(Int32, Int32)})",
    "clickhouse",
    { inListWrap: 2, commaPosition: "before" },
  );
  expect(result).toMatch(
    /\(1, 2\), \(3, 4\)\n\s*, \(5, 6\), \{p:Tuple\(Int32, Int32\)\}/,
  );
});

it("leaves comments, strings and disabled regions alone", () => {
  const result = formatSql(
    "select 'in (99, 98)' from t where x in (1, -- note\n2,3,4) and y in (/* keep */ 7,8,9) /* sql-formatter-disable */ and z in (5,6) /* sql-formatter-enable */",
    "trino",
    { inListWrap: "chop" },
  );
  expect(result).toContain("'in (99, 98)'");
  expect(result).toMatch(/1,\s*-- note\n\s+2/);
  expect(result).toMatch(/\/\* keep \*\/\s+7/);
  expect(result).toContain("and z in (5,6)");
});

it("uses the same rules inside Python SQL and restores interpolation", () => {
  const source =
    'q = f"""select id from sales where id in (1, 2, {number}, 4, 5, 6)"""';
  const edit = formatPythonSql(source, { from: 15, to: 15 }, "clickhouse", {
    inListWrap: 3,
  });
  expect(edit?.insert).toMatch(/1, 2, \{number\},\n +4, 5, 6/);
});
