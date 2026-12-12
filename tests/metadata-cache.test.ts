import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Database } from "../src/server/db.js";
import {
  createMetadataCache,
  metadataCacheSchema,
} from "../src/server/metadata-cache.js";

const fixtures: Array<{ db: Database; root: string }> = [];
function fixture(budget?: number) {
  const root = mkdtempSync(join(tmpdir(), "miracle-catalog-cache-"));
  const db = new Database(root);
  fixtures.push({ db, root });
  db.sqlite.exec(`
    CREATE TABLE connections(id TEXT PRIMARY KEY, label TEXT);
    INSERT INTO connections VALUES('a','1'), ('b','2');
    ${metadataCacheSchema}
  `);
  return { cache: createMetadataCache(db, budget), db };
}
afterEach(() => {
  for (const { db, root } of fixtures.splice(0)) {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("isolates identical pages between projects and connections, and retries failed pages", async () => {
  const { cache } = fixture();
  const other = fixture().cache;
  const page = async (label: string) => [label];
  const a = cache.reader("a");
  await expect(
    a.read("schemas", async () => {
      throw Error("offline");
    }),
  ).rejects.toThrow("offline");
  expect(await a.read("schemas", () => page("one"))).toEqual(["one"]);
  expect(await cache.reader("b").read("schemas", () => page("two"))).toEqual([
    "two",
  ]);
  expect(await other.reader("a").read("schemas", () => page("three"))).toEqual([
    "three",
  ]);
});

it("rejects in-flight reads after invalidation and retires a connection's pages atomically", async () => {
  const { cache, db } = fixture();
  let resolve!: (value: string[]) => void;
  const slow = cache
    .reader("a")
    .read("tables", () => new Promise<string[]>((done) => (resolve = done)));
  cache.invalidate("a");
  resolve(["old"]);
  await expect(slow).rejects.toMatchObject({ statusCode: 409 });
  expect(await cache.reader("a").read("tables", async () => ["fresh"])).toEqual(
    ["fresh"],
  );
  db.transaction(() => {
    db.sqlite.exec("UPDATE connections SET label='new' WHERE id='a'");
    expect(
      db.sqlite
        .prepare("SELECT COUNT(*) AS n FROM connection_metadata_pages")
        .get()?.n,
    ).toBe(0);
  });
});

it("expires stale pages on a long-running server and skips oversized pages", async () => {
  const { cache, db } = fixture();
  const reader = cache.reader("a");
  await reader.read("schemas", async () => ["old"]);
  db.sqlite.exec("UPDATE connection_metadata_pages SET saved_at=0");
  cache.prune();
  expect(await reader.read("schemas", async () => ["fresh"])).toEqual([
    "fresh",
  ]);
  const large = vi.fn(async () => "a".repeat(4 * 1024 * 1024));
  await reader.read("columns", large);
  await reader.read("columns", large);
  expect(large).toHaveBeenCalledTimes(2);
});

it("keeps recent catalog pages within the workspace budget", async () => {
  const { cache, db } = fixture(1024);
  const reader = cache.reader("a");
  for (let i = 0; i < 10; i++) {
    await reader.read(`page_${i}`, async () => "x".repeat(200));
  }
  const total = db.sqlite
    .prepare("SELECT COUNT(*) AS pages FROM connection_metadata_pages")
    .get();
  expect(Number(total?.pages)).toBeLessThanOrEqual(4);
  expect(Number(total?.pages)).toBeGreaterThan(0);
});

it("clears every connection and prevents pending or previously unused readers from restoring old pages", async () => {
  const { cache, db } = fixture();
  const old = cache.reader("b");
  await cache.reader("a").read("tables", async () => ["table"]);
  const revision = cache.revision;
  let resolve!: (value: string[]) => void;
  const reading = old.read(
    "schemas",
    () => new Promise<string[]>((done) => (resolve = done)),
  );
  cache.clearAll();
  expect(cache.revision).not.toBe(revision);
  resolve(["old"]);
  await expect(reading).rejects.toMatchObject({ statusCode: 409 });
  expect(db.query("SELECT 1 FROM connection_metadata_pages").rowCount).toBe(0);
  expect(await cache.reader("b").read("schemas", async () => ["new"])).toEqual([
    "new",
  ]);
});
