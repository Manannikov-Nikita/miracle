import { afterEach, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readdirSync,
  statSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Database, migrate } from "../src/server/db";
import {
  SnapshotTables,
  snapshotPartial,
  type SnapshotResult,
} from "../src/server/snapshot-tables";
import { executeEngine } from "../src/server/connectors";
import { localDuckDBConnection } from "../src/server/local-duckdb";
import type { Cell, Column } from "../src/shared/types";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanups.splice(0)) f();
});

function fixture(quota = 1024 * 1024) {
  const root = mkdtempSync(join(tmpdir(), "miracle-snapshot-test-"));
  const db = new Database(join(root, ".miracle"));
  migrate(db, () => {});
  cleanups.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const cache = new SnapshotTables(db, quota);
  const local = {
    ...localDuckDBConnection,
    projectRoot: root,
    dataDir: db.dataDir,
    password: "",
    snapshotFiles: () => cache.files(),
  };
  const signal = new AbortController().signal;
  function seed(columns: Column[], rows: Cell[][]): SnapshotResult {
    const rowCount = rows.length;
    const byteCount = rows.reduce(
      (acc, row) => acc + Buffer.byteLength(JSON.stringify(row)),
      0,
    );
    const id = randomUUID();
    // Deliberately unavailable, so rerunning the source cannot produce a passing fixture.
    const source = {
      connectionId: randomUUID(),
      sql: "SELECT unavailable_source",
    };
    db.query(
      "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
      [id, columns, rowCount, byteCount, source],
    );
    for (let i = 0; i < rowCount; i += 500)
      db.query(
        "INSERT INTO result_chunks(result_set_id,chunk_index,rows) VALUES(?1,?2,?3)",
        [id, i / 500, rows.slice(i, i + 500)],
      );
    return {
      id,
      columns,
      rowCount,
      byteCount,
      source,
      createdAt: new Date().toISOString(),
      partial: false,
    };
  }
  const query = async (sql: string) =>
    (
      await executeEngine(
        local,
        { connectionId: local.id, sql },
        "test",
        { maxRows: 100, maxBytes: 1024 * 1024, timeoutMs: 10000 },
        signal,
        () => {},
      )
    ).rows;
  return { root, db, cache, local, seed, query, signal };
}
const column = (name: string, type: string, id = "0") => ({ name, type, id });

it("materializes an exact multi-chunk result for aggregate SQL, preserving precision and null/empty/nested cells", async () => {
  const { root, db, cache, seed, query, signal } = fixture();
  const columns = [
    column("idx", "INTEGER"),
    column("price", "DECIMAL(38,5)", "1"),
    column("id", "BIGINT", "2"),
    column("tag", "VARCHAR", "3"),
    column("tag", "array(bigint)", "4"),
  ];
  const rows = Array.from({ length: 1001 }, (_, i) => [
    i,
    "123456789012345678901234.12345",
    "9223372036854775807",
    i % 2 ? "" : null,
    [i],
  ]);
  const result = seed(columns, rows);
  const receipt = await cache.materialize(result, signal);
  expect(receipt).toMatchObject({
    resultSetId: result.id,
    rowCount: 1001,
    partial: false,
  });
  expect(await cache.materialize(result, signal)).toEqual(receipt);
  expect(
    await query(
      "SELECT count(*),sum(idx)::VARCHAR,max(price)::VARCHAR,max(id)::VARCHAR,count(tag),max(tag_2) FILTER (WHERE idx=1000) FROM " +
        receipt.table,
    ),
  ).toEqual([
    [
      "1001",
      "500500",
      "123456789012345678901234.12345",
      "9223372036854775807",
      "500",
      "[1000]",
    ],
  ]);
  expect(readdirSync(root)).toEqual([".miracle"]);
  const privateFiles = readdirSync(join(db.dataDir, "snapshot-cache-v1"));
  expect(privateFiles).toHaveLength(1);
  expect(cache.cacheBytes()).toBe(
    statSync(join(db.dataDir, "snapshot-cache-v1", privateFiles[0]!)).size,
  );
  expect(
    statSync(join(db.dataDir, "snapshot-cache-v1", privateFiles[0]!)).mode &
      0o777,
  ).toBe(0o600);
  cache.prune(Date.parse(receipt.expiresAt));
  expect(cache.cacheBytes()).toBe(0);
  expect(readdirSync(join(db.dataDir, "snapshot-cache-v1"))).toEqual([]);
  await expect(
    query("SELECT count(*) FROM " + receipt.table),
  ).rejects.toThrow();
});

it("preserves empty schema and materializes an immutable committed prefix even when the batch grows", async () => {
  const { db, cache, seed, query, signal } = fixture();
  const cols = [column("n", "INTEGER")];
  const empty = await cache.materialize(seed(cols, []), signal);
  expect(await query("SELECT COUNT(n) FROM " + empty.table)).toEqual([["0"]]);
  const result = seed(
    cols,
    Array.from({ length: 501 }, (_, i) => [i]),
  );
  result.source.dateRange = {
    startDate: "2020-01-01",
    endDate: "2020-01-02",
    granularity: "day",
    retries: 0,
  };
  expect(snapshotPartial(db, result)).toBeNull();
  const run = randomUUID();
  db.query(
    "INSERT INTO query_runs(id,source,status,result_set_id) VALUES(?1,?2,'paused',?3)",
    [run, result.source, result.id],
  );
  expect(snapshotPartial(db, result)).toBe(true);
  const first = cache.materialize({ ...result, partial: true }, signal);
  db.query(
    "UPDATE result_chunks SET rows=?2 WHERE result_set_id=?1 AND chunk_index=1",
    [result.id, [[500], [501]]],
  );
  db.query("UPDATE result_sets SET row_count=502 WHERE id=?1", [result.id]);
  db.query("UPDATE query_runs SET status='completed' WHERE id=?1", [run]);
  const partial = await first;
  expect(partial.partial).toBe(true);
  expect(snapshotPartial(db, result)).toBe(false);
  const full = await cache.materialize({ ...result, rowCount: 502 }, signal);
  expect(full.table).not.toBe(partial.table);
  expect(await query("SELECT count(*),max(n) FROM " + partial.table)).toEqual([
    ["501", 500],
  ]);
  expect(await query("SELECT count(*),max(n) FROM " + full.table)).toEqual([
    ["502", 501],
  ]);
});

it("does not publish a cancelled, corrupt, over-quota, or simultaneous write", async () => {
  const { db, cache, seed, signal } = fixture(4096);
  const result = seed(
    [column("n", "integer")],
    Array.from({ length: 501 }, () => [1]),
  );
  const controller = new AbortController();
  const pending = cache.materialize(result, controller.signal);
  await expect(cache.materialize(result, signal)).rejects.toMatchObject({
    statusCode: 429,
  });
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(cache.files()).toEqual([]);
  db.query(
    "DELETE FROM result_chunks WHERE result_set_id=?1 AND chunk_index=1",
    [result.id],
  );
  await expect(cache.materialize(result, signal)).rejects.toMatchObject({
    statusCode: 409,
  });
  await expect(
    cache.materialize({ ...result, byteCount: 4097 }, signal),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect(readdirSync(join(db.dataDir, "snapshot-cache-v1"))).toEqual([]);
});

it("aggregates an individual cell larger than an MCP page and clears derived files on restart", async () => {
  const { db, cache, seed, query, signal } = fixture();
  const result = seed([column("note", "VARCHAR")], [["x".repeat(600_000)]]);
  const receipt = await cache.materialize(result, signal);
  expect(await query("SELECT length(note) FROM " + receipt.table)).toEqual([
    ["600000"],
  ]);
  const replacement = new SnapshotTables(db, 1_000_000);
  expect(replacement.files()).toEqual([]);
  expect(readdirSync(join(db.dataDir, "snapshot-cache-v1"))).toEqual([]);
  expect(
    db.query("SELECT row_count FROM result_sets WHERE id=?1", [result.id])
      .rows[0].row_count,
  ).toBe(1);
});

it("retains unsigned arithmetic for a removed ClickHouse connection and exposes renamed columns through LIMIT 0", async () => {
  const { cache, seed, query, local, signal } = fixture();
  const result = seed(
    [
      column("", "Nullable(UInt64)"),
      column("a", "Decimal(62,2)", "1"),
      column("a", "Int8", "2"),
    ],
    [
      ["9", "9999999999999999999999999999999999999999.99", 1],
      ["10", "1.00", 2],
      ["18446744073709551615", "0.12", 3],
    ],
  );
  const receipt = await cache.materialize(result, signal);
  const empty = await executeEngine(
    local,
    {
      connectionId: local.id,
      sql: "SELECT * FROM " + receipt.table + " LIMIT 0",
    },
    "test",
    { maxRows: 5, maxBytes: 1000, timeoutMs: 10000 },
    signal,
    () => {},
  );
  expect(empty.columns.map(({ name, type }) => [name, type])).toEqual([
    ["column_1", "UBIGINT"],
    ["a", "VARCHAR"],
    ["a_2", "TINYINT"],
  ]);
  expect(
    await query(
      "SELECT max(column_1)::VARCHAR, sum(column_1)::VARCHAR, max(a) FROM " +
        receipt.table,
    ),
  ).toEqual([
    [
      "18446744073709551615",
      "18446744073709551634",
      "9999999999999999999999999999999999999999.99",
    ],
  ]);
});

it("counts the staging CSV and new Parquet alongside existing files, preserving the previous table on quota failure", async () => {
  const { cache, db, seed, signal } = fixture();
  const rows = [["small text"]];
  const columns = [column("value", "VARCHAR")];
  const a = seed(columns, rows),
    b = seed(columns, rows);
  await cache.materialize(a, signal);
  const encoded = statSync(cache.files()[0]!.path).size;
  const csvBytes = Buffer.byteLength('1,"small text"\n');
  const limited = new SnapshotTables(db, encoded * 2 + csvBytes - 1);
  const first = await limited.materialize(a, signal);
  await expect(limited.materialize(b, signal)).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(await limited.materialize(a, signal)).toEqual(first);
  expect(readdirSync(join(db.dataDir, "snapshot-cache-v1"))).toHaveLength(1);
});

it("keeps the workspace usable with an invalid cache directory and preserves unknown recovery files", async () => {
  const { db, seed, signal } = fixture();
  const directory = join(db.dataDir, "snapshot-cache-v1");
  writeFileSync(directory, "keep");
  const unavailable = new SnapshotTables(db, 50000);
  expect(unavailable.files()).toEqual([]);
  const result = seed([column("x", "INTEGER")], [[123]]);
  await expect(unavailable.materialize(result, signal)).rejects.toMatchObject({
    statusCode: 409,
  });
  expect(readFileSync(directory, "utf8")).toBe("keep");
  rmSync(directory);
  const abandoned = join(directory, "stage-" + randomUUID());
  mkdirSync(abandoned, { recursive: true });
  writeFileSync(join(abandoned, "other"), "keep");
  writeFileSync(join(abandoned, "rows.csv"), "old");
  expect(await unavailable.materialize(result, signal)).toMatchObject({
    rowCount: 1,
  });
  expect(readdirSync(abandoned)).toEqual(["other"]);
});

it("cleans only registered cache files and preserves the original snapshot", async () => {
  const { db, cache, seed, signal } = fixture();
  const initial = cache.revision;
  const result = seed([column("i", "INTEGER")], [[42]]);
  await cache.materialize(result, signal);
  const old = cache.files()[0]!;
  expect(cache.revision).not.toBe(initial);
  const keep = join(db.dataDir, "snapshot-cache-v1", "keep.parquet");
  writeFileSync(keep, "keep");
  cache.prune(Infinity);
  expect(cache.cacheBytes()).toBe(0);
  expect(() => statSync(old.path)).toThrow();
  expect(readFileSync(keep, "utf8")).toBe("keep");
  expect(
    db.query("SELECT 1 FROM result_sets WHERE id=?1", [result.id]).rowCount,
  ).toBe(1);
});
