import { describe, expect, it } from "vitest";
import { formatPythonSql } from "../src/client/python-sql-format";
import { formatSql } from "../src/client/sql-files";
import { clickhouseFunctionSuggestions } from "../src/client/clickhouse-completion";
import { validateSql } from "../src/client/sql-diagnostics";

describe("ClickHouse GRANULARITY", () => {
  it("preserves case-sensitive columns, aliases and qualified references", () => {
    const formatted = formatSql(
      "select granularity, s.granularity as Granularity from sales s where granularity = 'day' group by granularity, s.granularity order by Granularity",
      "clickhouse",
    );
    expect(formatted).toContain("SELECT granularity,");
    expect(formatted).toContain("s.granularity AS Granularity");
    expect(formatted).toContain("WHERE granularity = 'day'");
    expect(formatted).toContain("GROUP BY granularity");
    expect(formatted).toMatch(/ORDER BY\s+Granularity$/);
    expect(formatSql(formatted, "clickhouse")).toBe(formatted);
    expect(
      validateSql(formatted, {
        engine: "clickhouse",
        tables: [
          {
            schema: "demo",
            name: "sales",
            columns: [{ name: "granularity", type: "String" }],
          },
        ],
      }),
    ).toEqual([]);
  });

  it("keeps the index clause distinct from the indexed column", () => {
    const formatted = formatSql(
      "alter table sales add index idx granularity type minmax granularity 4",
      "clickhouse",
    );
    expect(formatted).toContain("idx granularity");
    expect(formatted).toContain("GRANULARITY 4");
    expect(
      formatSql("select granularity from t", "clickhouse", {
        identifierQuotes: "quote",
      }),
    ).toContain('SELECT "granularity"');
  });
});

describe("ClickHouse aggregate combinators", () => {
  it.each([
    "sumArgMin(number, number)",
    "sumArgMax(number, number)",
    "sumArray([number, number])",
    "sumDistinct(number % 3)",
    "sumForEach([number, number])",
    "uniqIf(number, number % 2 = 0)",
    "sumMap(map('k', number))",
    "sumOrDefault(number)",
    "sumOrNull(number)",
    "countResample(0, 10, 2)(number)",
    "sumSimpleState(number)",
    "sumTuple(tuple(number, number + 1))",
    "uniqArrayIf([number], number > 0)",
    "avgOrNullIf(number, number > 0)",
    "countDistinctIf(number, number > 0)",
    "quantilesTimingIf(0.1, 0.9)(number, number > 0)",
    "quantile(0.5)(number)",
    "uniqExactIf(number, number > 0)",
    "sumIf(number, number > 0)",
    "countIf(number > 0)",
    "sumArrayIfOrNull([number], number > 0)",
    "sumState(number)",
    "sumMerge(s)",
    "sumMergeState(s)",
    "uniqArrayIfState(ids, ok)",
    "groupUniqArrayIf(10)(id, ok)",
    "quantilesTDigestIf(0.5, 0.9)(amount, ok)",
  ])("formats %s as a call and preserves its case", (expr) => {
    const input = expr.replace("(", " (").replace(")(", ") (");
    const formatted = formatSql("select " + input, "clickhouse");
    expect(formatted).toBe("SELECT " + expr);
    expect(formatSql(formatted, "clickhouse")).toBe(formatted);
  });

  it("uses the chosen call style for both lists of a parametric function", () => {
    const formatted = formatSql(
      "select quantilesIf(0.1,0.9)(x,ok), uniqIf(id,ok) from t",
      "clickhouse",
      { spaceBeforeCall: true, spaceInsideCall: true, spaceAfterComma: false },
    );
    expect(formatted).toContain("quantilesIf ( 0.1,0.9 )( x,ok )");
    expect(formatted).toContain("uniqIf ( id,ok )");
  });

  it("handles nesting, qualifications, expressions in WITH and conditions", () => {
    const formatted = formatSql(
      "with uniqIf(id, ok) as users select f(sumIf(n, ok)), db.uniqIf(id, ok) from t having countIf(active) > 0",
      "clickhouse",
    );
    for (const call of [
      "uniqIf(id, ok)",
      "sumIf(n, ok)",
      "db.uniqIf(id, ok)",
      "countIf(active)",
    ])
      expect(formatted).toContain(call);
    expect(formatted).not.toContain("uniqIf (");
  });

  it("keeps comments, literals, parameters, subqueries and DDL separate", () => {
    const formatted = formatSql(
      "select 'sumIf (x, y)', uniqIf /* x */ (n, ok), sumIf(n, {ok:UInt8}) from t where n in (1, 2) and (y > 1)",
      "clickhouse",
    );
    expect(formatted).toContain("'sumIf (x, y)'");
    expect(formatted).toContain("uniqIf /* x */ (n, ok)");
    expect(formatted).toContain("sumIf(n, {ok:UInt8})");
    expect(formatted).toContain("IN (1, 2)");
    expect(formatted).toContain("AND (y > 1)");
    expect(
      formatSql("insert into db.logIf (a, b) values (1, 2)", "clickhouse"),
    ).toContain("db.logIf (");
    expect(
      formatSql(
        "create table if not exists logMap (id int) engine = MergeTree order by id",
        "clickhouse",
      ),
    ).toContain("logMap (");
    expect(
      formatSql(
        "with preMap (a,b) as (select x,y from t) select * from preMap",
        "clickhouse",
      ),
    ).toContain("preMap (");
    expect(
      formatSql(
        "select sumIf(x, ok) over (partition by id) from t",
        "clickhouse",
      ),
    ).toContain("OVER (");
  });

  it("also formats ClickHouse SQL inside Python", () => {
    const source = 'q = """select uniqIf (id, ok), countIf (ok) from t"""';
    const edit = formatPythonSql(
      source,
      { from: 15, to: 15 },
      "clickhouse",
      {},
    );
    expect(edit?.insert).toContain("uniqIf(id, ok)");
    expect(edit?.insert).toContain("countIf(ok)");
  });

  it("offers Tuple only when available in a connected server's catalog", () => {
    const suggestions = (aggregateCombinators: string[]) =>
      clickhouseFunctionSuggestions("sumTuple", {
        functions: [{ name: "sum", isAggregate: true }],
        aggregateCombinators,
      }).map((entry) => entry.label);
    expect(suggestions(["Tuple"])).toContain("sumTuple");
    expect(suggestions(["Array"])).not.toContain("sumTuple");
  });
});
