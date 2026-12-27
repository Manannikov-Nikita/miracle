import { describe, expect, it } from "vitest";
import { normalizeTrinoSql, validateSql } from "../src/server/sql.js";
import { SecretBox } from "../src/server/secrets.js";
describe("SQL statement boundaries", () => {
  it.each(["\r", "\n", "\r\n"])("ends line comments at %j before validating subsequent SQL", (newline) => {
    for (const engine of ["clickhouse", "jdbc", "trino", "duckdb"] as const) {
      expect(() => validateSql("SELECT 1; -- first" + newline + "SELECT 2", engine))
        .toThrow("Разрешён только один SQL запрос");
      expect(() => validateSql("SELECT 1; /* nested /* comment */", engine))
        .toThrow("Незакрытый SQL комментарий");
    }
  });
  it.each([
    "SELECT 1",
    "-- hi\nWITH x AS (SELECT ';delete' a) SELECT * FROM x;",
    "SHOW TABLES",
    "EXPLAIN SELECT 1",
    'SELECT "drop" FROM x',
    "SELECT * FROM system.tables;",
    "SYSTEM FLUSH LOGS",
    "SELECT name FROM SYSTEM . columns FORMAT CSV",
    "INSERT INTO x VALUES (1)",
    "WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x",
    "EXPLAIN ANALYZE DELETE FROM x",
    "SELECT * INTO OUTFILE '/tmp/a' FROM x",
    "UPDATE t SET n = 2",
    "CREATE TABLE t (n INTEGER)",
    "ALTER TABLE t ADD COLUMN v INTEGER",
    "DROP TABLE t;",
    "CALL refresh_report()",
    "GRANT SELECT ON t TO reader",
  ])("leaves operation permissions to the database: %s", (sql) => {
    for (const engine of ["clickhouse", "jdbc", "trino", "duckdb"] as const) {
      expect(() => validateSql(sql, engine)).not.toThrow();
    }
  });
  it("allows statement delimiters inside procedure bodies", () => {
    expect(() => validateSql("SELECT $$;delete$$", "clickhouse")).not.toThrow();
    expect(() => validateSql("DO $body$ BEGIN UPDATE t SET n = 1; END $body$;", "jdbc")).not.toThrow();
  });
  it.each([
    "",
    "-- comment only",
    "/* no statement */;",
    ";",
    "SELECT 1; SELECT 2",
    "SELECT 1 /*",
    "SELECT 'unclosed",
    "SELECT 1; -- ok\n DROP TABLE x",
  ])("rejects empty or ambiguous statements: %s", (sql) =>
    expect(() => validateSql(sql, "clickhouse")).toThrow(),
  );
});
describe("connection credentials", () => {
  it("encrypts with independent nonces and authenticates ciphertext", () => {
    const box = new SecretBox(Buffer.alloc(32, 7));
    const a = box.encrypt("sensitive");
    const b = box.encrypt("sensitive");
    expect(a).not.toContain("sensitive");
    expect(a).not.toBe(b);
    expect(box.decrypt(a)).toBe("sensitive");
    expect(() => box.decrypt(a.slice(0, -2) + "xx")).toThrow();
  });
});
describe('Trino statement delimiter normalization',()=>{
  it.each([
    ['SELECT 1;', 'SELECT 1'],
    ['DELETE FROM t WHERE id=2;', 'DELETE FROM t WHERE id=2'],
    ['SELECT 1; -- trailing ; comment\n', 'SELECT 1 -- trailing ; comment\n'],
    ['SELECT 1; /* trailing ; /* nested */ comment */', 'SELECT 1 /* trailing ; /* nested */ comment */'],
    ["SELECT ';' AS \"semi;column\";", "SELECT ';' AS \"semi;column\""],
    ["SELECT 'it''s;safe'; -- ;", "SELECT 'it''s;safe' -- ;"],
    ["SELECT 'backslash\\';", "SELECT 'backslash\\'"],
    ["SELECT ';' -- comment ;\n", "SELECT ';' -- comment ;\n"],
    ['SELECT 1 /* ; */', 'SELECT 1 /* ; */'],
  ])('normalizes %s without changing literals or comments',(sql,expected)=>expect(normalizeTrinoSql(sql)).toBe(expected));
  it.each(['SELECT 1; SELECT 2','SELECT 1; /* comment */ DROP TABLE x','SELECT 1;;'])('retains the single-statement boundary: %s',sql=>expect(()=>normalizeTrinoSql(sql)).toThrow());
});
