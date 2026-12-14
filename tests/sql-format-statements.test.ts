import { describe, expect, it } from "vitest";
import { formatSql } from "../src/client/sql-files";
import {
  defaultSqlFormat,
  type SqlFormatPreferences,
} from "../src/client/sql-format-preferences";
import { formatSqlStatements } from "../src/client/sql-format-statements";

function layout(sql: string, changes: Partial<SqlFormatPreferences>) {
  return formatSqlStatements(sql, "duckdb", {
    ...defaultSqlFormat,
    ...changes,
  });
}

describe("SQL DDL and data changes", () => {
  it("preserves the default dialect layout", () => {
    const sql = "CREATE TABLE t (a INT, b INT);\n\nUPDATE t SET a = 1, b = 2;";
    expect(layout(sql, {})).toBe(sql);
  });

  it("aligns independent parts of a definition and leaves expressions intact", () => {
    const sql =
      "CREATE TABLE t (id INTEGER NOT NULL DEFAULT 0, " +
      "amount DECIMAL(8, 2) NULL DEFAULT 2, UNIQUE (id, amount));";
    const options = {
      ddlAlignTypes: true,
      ddlAlignDefaults: true,
      ddlAlignNulls: true,
    };
    const result = layout(sql, options);
    const lines = result.split("\n");
    expect(lines).toHaveLength(5);
    expect(lines[1].indexOf("INTEGER")).toBe(lines[2].indexOf("DECIMAL(8, 2)"));
    expect(lines[1].indexOf("NOT NULL")).toBe(lines[2].indexOf("NULL"));
    expect(lines[1].indexOf("DEFAULT")).toBe(lines[2].indexOf("DEFAULT"));
    expect(lines[3]).toBe("    UNIQUE (id, amount)");
    expect(layout(result, options)).toBe(result);
  });

  it("measures table width including both parentheses and the terminator", () => {
    const sql = "CREATE TABLE t (id INT, x INT);";
    const options = { ddlWrap: "ifLong", maxLineLength: sql.length } as const;
    expect(layout(sql, options)).toBe(sql);
    expect(layout(sql, { ...options, maxLineLength: sql.length - 1 })).toBe(
      "CREATE TABLE t (\n    id INT,\n    x INT\n);",
    );
    expect(
      layout(sql, {
        ddlWrap: "chop",
        indent: "tab",
        tabSize: 2,
        ddlOpening: "newLine",
        ddlClosing: "sameLine",
      }),
    ).toBe("CREATE TABLE t\n(\n\tid INT,\n\tx INT);");
  });

  it("wraps constraints, ALTER instructions and view queries independently", () => {
    const sql =
      "CREATE TABLE t (id INT PRIMARY KEY, qty INT CHECK (qty > 0));\n" +
      "ALTER TABLE t ADD COLUMN a INT, ADD COLUMN b DECIMAL(7, 2);\n" +
      "CREATE VIEW v AS SELECT id\nFROM t;";
    const result = layout(sql, {
      ddlWrap: "chop",
      wrapConstraints: true,
      wrapAlter: true,
      wrapViewAs: true,
      indentViewQuery: true,
    });
    expect(result).toContain("id INT\n        PRIMARY KEY,");
    expect(result).toContain("qty INT\n        CHECK (qty > 0)");
    expect(result).toContain(
      "ALTER TABLE t\n    ADD COLUMN a INT,\n    ADD COLUMN b DECIMAL(7, 2);",
    );
    expect(result).toContain("CREATE VIEW v\nAS\n    SELECT id\n    FROM t;");
  });

  it("supports aligned and collapsed VALUES with Unicode and quoted commas", () => {
    const sql =
      "INSERT INTO\n    t (id, val)\nVALUES\n    (1, 'a,b'),\n    (23, 'Юг');";
    expect(
      layout(sql, {
        wrapInto: true,
        insertBody: "fit",
        valuesBody: "fit",
        alignValues: true,
      }),
    ).toBe("INSERT\nINTO t (id, val)\nVALUES (1,  'a,b'),\n       (23, 'Юг');");
    expect(layout(sql, { collapseValues: true })).toContain(
      "VALUES\n    (1, 'a,b'), (23, 'Юг');",
    );
    expect(layout(sql, { collapseValues: true, maxLineLength: 20 })).toBe(sql);
    expect(layout(sql, { insertWrap: "chop" })).toContain(
      "t (\n        id,\n        val\n    )\nVALUES\n    (\n        1,\n        'a,b'\n    ),",
    );
  });

  it("places the view body after AS only when the first line fits", () => {
    const sql = "CREATE VIEW sales AS\nSELECT id,\n       title\nFROM orders;";
    const header = "CREATE VIEW sales AS SELECT id,";
    const options = {
      viewBody: "fit",
      indentViewQuery: true,
      maxLineLength: header.length,
    } as const;
    expect(layout(sql, options)).toContain(header + "\n");
    const wrapped =
      "CREATE VIEW sales AS\n    SELECT id,\n           title\n    FROM orders;";
    expect(layout(sql, { ...options, maxLineLength: header.length - 1 })).toBe(
      wrapped,
    );
    expect(layout(wrapped, { viewBody: "newLine" })).toBe(sql);
    expect(
      layout("CREATE VIEW v AS SELECT 1;", {
        viewBody: "newLine",
        wrapViewAs: true,
      }),
    ).toBe("CREATE VIEW v\nAS\nSELECT 1;");
  });

  it("applies INSERT parentheses rules only around column and row lists", () => {
    const sql =
      "INSERT INTO t (a, b)\nVALUES (1, round(2.5, 1)),\n       (3, '()');";
    const result = layout(sql, {
      insertOpening: "newLine",
      insertClosing: "underOpening",
      insertSpaces: true,
    });
    expect(result).toBe(
      "INSERT INTO t\n( a, b\n)\nVALUES ( 1, round(2.5, 1)\n       ),\n       ( 3, '()'\n       );",
    );
    expect(
      layout(result, {
        insertOpening: "sameLine",
        insertClosing: "sameLine",
        insertSpaces: true,
      }),
    ).toBe(
      "INSERT INTO t ( a, b )\nVALUES ( 1, round(2.5, 1) ),\n       ( 3, '()' );",
    );
    expect(layout(sql, { insertClosing: "newLine" })).toContain(
      "t (a, b\n)\nVALUES (1, round(2.5, 1)\n),",
    );
    const query = "INSERT INTO t SELECT round(2.5, 1) FROM x;";
    expect(
      layout(query, { insertOpening: "newLine", insertSpaces: true }),
    ).toBe(query);
  });

  it("applies assignment and target rules only to the outer command after WITH", () => {
    const prefix =
      "WITH s AS (SELECT 'UPDATE SET' AS op), ids AS (SELECT id FROM s)\n";
    const sql =
      prefix +
      "UPDATE t SET x = 1, y = 2;\n" +
      prefix +
      "INSERT INTO t (id) SELECT id FROM ids;";
    expect(
      layout(sql, {
        updateBody: "newLine",
        updateWrap: "chop",
        insertOpening: "newLine",
        insertSpaces: true,
      }),
    ).toBe(
      prefix +
        "UPDATE t SET\n    x = 1,\n    y = 2;\n" +
        prefix +
        "INSERT INTO t\n( id ) SELECT id FROM ids;",
    );
  });

  it("aligns only SET assignments, leaving comparisons and subqueries untouched", () => {
    const sql =
      "UPDATE t\nSET\n    id = 1,\n    active = (x = y)\nWHERE id = 2;";
    expect(layout(sql, { updateBody: "fit", alignSet: true })).toBe(
      "UPDATE t\nSET id     = 1,\n    active = (x = y)\nWHERE id = 2;",
    );
    expect(layout(sql, { updateWrap: "ifLong" })).toBe(
      "UPDATE t\nSET\n    id = 1, active = (x = y)\nWHERE id = 2;",
    );
  });

  it("keeps commented statements intact and formats the following statement", () => {
    const unchanged = "UPDATE t SET a = 3, -- x, y\n    b = 4;";
    const sql = unchanged + "\nINSERT INTO x VALUES (1, 'a,\nb;');";
    const base = " ".repeat("INSERT INTO x VALUES ".length);
    expect(layout(sql, { updateWrap: "wrap", insertWrap: "chop" })).toBe(
      unchanged +
        "\nINSERT INTO x VALUES (\n" +
        base +
        "    1,\n" +
        base +
        "    'a,\nb;'\n" +
        base +
        ");",
    );
  });

  it("packs SET assignments to the margin without breaking templates", () => {
    const sql = "UPDATE t\nSET\n    a = 1,\n    b = 2,\n    c = {{date}};";
    expect(layout(sql, { updateWrap: "wrap", maxLineLength: 20 })).toBe(
      "UPDATE t\nSET\n    a = 1, b = 2,\n    c = {{date}};",
    );
    const parameter = "{p:Map(String, Tuple(Int32, String))}";
    const result = formatSqlStatements(
      "INSERT INTO t VALUES (" + parameter + ", x);",
      "clickhouse",
      { ...defaultSqlFormat, insertWrap: "chop" },
    );
    expect(result).toContain(parameter + ",\n");
  });

  it.each(["duckdb", "trino", "clickhouse"] as const)(
    "integrates with the %s formatter without reflowing nested commas",
    (engine) => {
      const options = { ddlWrap: "chop", ddlAlignTypes: true } as const;
      const sql = "create table t (id int, amount decimal(7,2))";
      const result = formatSql(sql, engine, options);
      expect(result).toMatch(/id +int,\n +amount +decimal *\(7, 2\)/i);
      expect(formatSql(result, engine, options)).toBe(result);
    },
  );
});
