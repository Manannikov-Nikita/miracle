import { describe, expect, it } from "vitest";
import { formatPythonSql } from "../src/client/python-sql-format";

type Edit = NonNullable<ReturnType<typeof formatPythonSql>>;

function apply(source: string, edit: Edit) {
  return source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
}

function cursor(source: string, needle: string) {
  const from = source.indexOf(needle);
  expect(from).toBeGreaterThanOrEqual(0);
  return { from, to: from };
}

describe("SQL in Python triple-quoted strings", () => {
  it("aligns aliases from the first SQL column after inline Python code", () => {
    const source =
      '\tsql = f"""select uniqIf(id, ok) users, sum(n) as total, k cnt from {table}"""';
    const edit = formatPythonSql(
      source,
      cursor(source, "sum"),
      "clickhouse",
      {},
    )!;
    const output = apply(source, edit);
    const [first, second, third, fourth] = output.split("\n");
    expect(first).toContain('sql = f"""SELECT uniqIf(id, ok)');
    expect(first.indexOf("users")).toBe(second.indexOf("total"));
    expect(first.indexOf("users")).toBe(third.indexOf("cnt"));
    expect(fourth.indexOf("FROM")).toBe(first.indexOf("SELECT"));
    expect(fourth).toContain('FROM {table}"""');
    expect(output.slice(edit.anchor, edit.anchor + 3)).toBe("sum");
    expect(
      formatPythonSql(output, cursor(output, "sum"), "clickhouse", {}),
    ).toBeUndefined();
  });

  it("formats only the current query, keeping CRLF, Python indentation and cursor offsets", () => {
    const before = [
      'other = """select 1"""  # 📊',
      "def load():",
      '    return db.execute("""',
      "        ",
    ].join("\r\n");
    const after = '\r\n    """)\r\nprint(other)';
    const source = before + "select id,amount from sales where id=7" + after;
    const edit = formatPythonSql(
      source,
      cursor(source, "sales"),
      "duckdb",
      {},
    )!;
    const result = apply(source, edit);
    expect(result.startsWith(before + "SELECT")).toBe(true);
    expect(result.endsWith(after)).toBe(true);
    expect(result).toContain("\r\n        FROM sales");
    expect(result).not.toMatch(/(^|[^\r])\n/);
    expect(edit.anchor).toBe(edit.head);
    expect(edit.head).toBeGreaterThanOrEqual(before.length);
    expect(edit.head).toBeLessThanOrEqual(result.length - after.length);
    const again = formatPythonSql(
      result,
      cursor(result, "sales"),
      "duckdb",
      {},
    );
    expect(again ? apply(result, again) : result).toBe(result);
  });

  it("applies SQL preferences to a selected query without changing the raw string or comment", () => {
    const query = "SELECT id FROM sales WHERE id=1";
    const source = `rows = pd.read_sql(r'''${query}''', conn)  # SELECT id`;
    const from = source.indexOf(query);
    const selection = { from, to: from + query.length };
    const edit = formatPythonSql(source, selection, "trino", {
      keywordCase: "lower",
    })!;
    const result = apply(source, edit);
    expect(result).toMatch(
      /^rows = pd\.read_sql\(r'''select id\s+from sales\s+where id = 1''', conn\)  # SELECT id$/,
    );
    expect(
      formatPythonSql(source, selection, "trino", { disabled: true }),
    ).toBeUndefined();
  });

  it("preserves Python expressions in SQL identifiers and literals", () => {
    const source = `sql = f"""select id from {config['Table']} where name='{name.strip()}' -- keep me"""`;
    const edit = formatPythonSql(source, cursor(source, "id"), "trino", {})!;
    const result = apply(source, edit);
    expect(result).toContain("SELECT id");
    expect(result).toContain("FROM {config['Table']}");
    expect(result).toContain("'{name.strip()}'");
    expect(result).toContain("-- keep me");
    expect(
      formatPythonSql(source, cursor(source, "Table"), "trino", {}),
    ).toBeUndefined();
  });

  it("preserves Python str.format fields, compound names and SQL literals", () => {
    const source = `query = """select '{table}' as value, {amount:.{precision}f} from {schema}.{table}_{year:04d} where id={ids[0]}""".format(**params)`;
    const edit = formatPythonSql(source, cursor(source, "from"), "duckdb", {})!;
    const result = apply(source, edit);
    expect(result).toContain("SELECT '{table}'");
    expect(result).toContain("{amount:.{precision}f}");
    expect(result).toContain("FROM {schema}.{table}_{year:04d}");
    expect(result).toContain('WHERE id = {ids[0]}""".format(**params)');
  });

  it.each(["duckdb", "clickhouse", "trino", "jdbc"] as const)(
    "keeps Python DB-API bindings intact in %s",
    (engine) => {
      const source = `query = f"""select a from {db}.sales where id=%(user_id)s and ref=%s and dt=:day and key=:1 and n=?1 and tag={{name}}"""`;
      const edit = formatPythonSql(
        source,
        cursor(source, "sales"),
        engine,
        {},
      )!;
      const result = apply(source, edit);
      expect(result).toContain("FROM {db}.sales");
      for (const binding of [
        "%(user_id)s",
        "%s",
        ":day",
        ":1",
        "?1",
        "{{name}}",
      ])
        expect(result).toContain("= " + binding);
      expect(
        formatPythonSql(result, cursor(result, "sales"), engine, {}),
      ).toBeUndefined();
    },
  );

  it("does not mistake casts, modulo, literal text or comments for parameters", () => {
    const source = `sql = """select x::integer, n % size, '%s {table} :day' from sales where id=:id -- %(id)s"""`;
    const edit = formatPythonSql(
      source,
      cursor(source, "sales"),
      "duckdb",
      {},
    )!;
    const result = apply(source, edit);
    expect(result).toMatch(/x::integer/i);
    expect(result).toContain("n % size");
    expect(result).toContain("'%s {table} :day'");
    expect(result).toContain("WHERE id = :id -- %(id)s");
  });

  it.each([
    ['# sql = """select id from sales"""', "id"],
    ['def load():\n    """Read the report from sales."""', "report"],
    ['sql = "select id from sales"', "id"],
    ['sql = """select id from sales', "id"],
    ['sql = """select id from sales"""\nprint(sql)', "print"],
  ])("ignores non-target positions in %s", (source, needle) => {
    expect(
      formatPythonSql(source, cursor(source, needle), "trino", {}),
    ).toBeUndefined();
  });

  it("does not apply an edit across string boundaries", () => {
    const source = 'a = """select 1"""\nb = """select 2"""';
    const selection = { from: source.indexOf("1"), to: source.indexOf("2") };
    expect(formatPythonSql(source, selection, "trino", {})).toBeUndefined();
  });
});
