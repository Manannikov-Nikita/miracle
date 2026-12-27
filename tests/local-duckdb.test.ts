import { DuckDBInstance } from "@duckdb/node-api";
import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, link, symlink, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPage } from "../src/server/metadata";
import { executeEngine } from "../src/server/connectors";
import {
  localDuckDBConnection,
  localTableForPath,
} from "../src/server/local-duckdb";
import { duckdbIdentifier, localTableSql } from "../src/shared/local-duckdb";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function workspace() {
  const projectRoot = await mkdtemp(join(tmpdir(), "miracle-local-db-"));
  roots.push(projectRoot);
  const c = {
    ...localDuckDBConnection,
    projectRoot,
    dataDir: join(projectRoot, ".miracle"),
    password: "",
  };
  const exec = (sql: string, schema?: string, maxRows = 100) =>
    executeEngine(
      c,
      { connectionId: c.id, sql, schema },
      "test",
      { timeoutMs: 10000, maxRows, maxBytes: 1024 * 1024 },
      new AbortController().signal,
      () => {},
    );
  return { c, exec };
}
const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'";
it("writes plain names directly and quotes ambiguous names for the installed DuckDB", async () => {
  expect(localTableSql({ schema: "analytics", name: "events" })).toBe(
    "SELECT * FROM analytics.events LIMIT 1000",
  );
  expect(localTableSql({ schema: "sales/archive", name: "Заказы" })).toBe(
    'SELECT * FROM "sales/archive".Заказы LIMIT 1000',
  );
  expect(duckdbIdentifier('order "id"')).toBe('"order ""id"""');
  const { exec } = await workspace();
  const { rows } = await exec(
    "SELECT keyword_name FROM duckdb_keywords() WHERE keyword_category IN ('reserved', 'type_function')",
    undefined,
    500,
  );
  for (const [word] of rows)
    expect(duckdbIdentifier(String(word))).toBe('"' + word + '"');
});
async function createParquet(path: string) {
  const db = await DuckDBInstance.create(":memory:");
  try {
    const con = await db.connect();
    try {
      await con.run(
        "COPY (SELECT 123 AS amount) TO " + literal(path) + " (FORMAT PARQUET)",
      );
    } finally {
      con.closeSync();
    }
  } finally {
    db.closeSync();
  }
}
it("queries the local engine before any exports and enforces result limits", async () => {
  const { exec } = await workspace();
  expect((await exec("select count(*) from range(60001)")).rows).toEqual([
    ["60001"],
  ]);
  await expect(exec("select * from range(5)", undefined, 4)).rejects.toThrow(
    "лимит",
  );
});
it("executes DDL in the per-query database and keeps external file access disabled", async () => {
  const { c, exec } = await workspace();
  expect(await exec("CREATE TABLE scratch (n INTEGER)")).toEqual({
    columns: [], rows: [], byteCount: 0,
  });
  const result = await exec("CREATE TABLE scratch AS SELECT * FROM range(3)");
  expect(result.rows).toEqual([["3"]]);
  expect((await exec("FROM range(2)")).rows).toEqual([["0"], ["1"]]);
  const path = join(c.projectRoot, "outside.csv");
  await expect(exec("COPY (SELECT 1) TO " + literal(path))).rejects.toThrow();
});
it("discovers project schemas, columns and files with literal punctuation and leaves other files isolated", async () => {
  const { c, exec } = await workspace();
  const dir = join(c.projectRoot, "exports", "sales", "2026.Q1");
  await mkdir(dir, { recursive: true });
  await createParquet(join(dir, 'March "[?].parquet'));
  await createParquet(join(c.projectRoot, "exports", "totals.parquet"));
  await createParquet(join(c.projectRoot, "private.parquet"));
  await symlink(
    join(c.projectRoot, "private.parquet"),
    join(dir, "symlink.parquet"),
  );
  await link(
    join(c.projectRoot, "private.parquet"),
    join(dir, "hardlink.parquet"),
  );
  await writeFile(join(dir, "broken.parquet"), "truncated");
  const path = 'exports/sales/2026.Q1/March "[?].parquet';
  const table = await localTableForPath(c, path);
  expect(table).toEqual({ schema: "sales/2026.Q1", name: 'March "[?]' });
  expect((await exec(localTableSql(table!))).rows).toEqual([[123]]);
  expect(
    (await exec('SELECT * FROM "March ""[?]"', table!.schema)).rows,
  ).toEqual([[123]]);
  expect((await exec("SELECT * FROM totals")).rows).toEqual([[123]]);
  const page = (kind: "schemas" | "tables" | "columns", opts = {}) =>
    readPage(c, c.id, kind, opts, new AbortController().signal);
  expect((await page("schemas")).items).toEqual([
    { schema: "main" },
    { schema: "sales" },
    { schema: table!.schema },
  ]);
  expect((await page("tables", { schema: table!.schema })).items).toEqual([
    table,
  ]);
  expect(
    (await page("columns", { ...table, table: table!.name })).items,
  ).toEqual([
    { table: table!.name, name: "amount", type: "INTEGER", position: 1 },
  ]);
  await expect(
    exec(
      "select * from read_parquet(" +
        literal(join(c.projectRoot, "private.parquet")) +
        ")",
    ),
  ).rejects.toThrow();
  expect(
    await localTableForPath(c, "exports/sales/2026.Q1/symlink.parquet"),
  ).toBeUndefined();
  expect(
    await localTableForPath(c, "exports/sales/2026.Q1/hardlink.parquet"),
  ).toBeUndefined();
  expect(
    (
      await (
        await workspace()
      ).exec("select count(*) from information_schema.tables")
    ).rows,
  ).toEqual([["0"]]);
});

it("publishes empty and intermediate directories as selectable schemas", async () => {
  const { c, exec } = await workspace();
  const root = join(c.projectRoot, "exports");
  await mkdir(join(root, "main"), { recursive: true });
  await mkdir(join(root, "sales", "daily"), { recursive: true });
  await mkdir(join(root, ".hidden"));
  await createParquet(join(root, "sales", "daily", "orders.parquet"));
  const signal = new AbortController().signal;
  expect((await readPage(c, c.id, "schemas", {}, signal)).items).toEqual([
    { schema: "main" },
    { schema: "main_2" },
    { schema: "sales" },
    { schema: "sales/daily" },
  ]);
  for (const schema of ["main_2", "sales"]) {
    expect(
      (await readPage(c, c.id, "tables", { schema }, signal)).items,
    ).toEqual([]);
    expect((await exec("SELECT current_schema()", schema)).rows).toEqual([
      [schema],
    ]);
  }
});
