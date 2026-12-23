import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/server/app.js";
import type { Cell, Column } from "../src/shared/types.js";

const projectRoot = mkdtempSync(join(tmpdir(), "miracle-sorted-results-"));
const host = "127.0.0.1:5178";
const columns = [
  { id: "0", name: "row", type: "Int32" },
  { id: "amount-key", name: "amount", type: "Decimal(18,2)" },
];
let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp({
    dataDir: join(projectRoot, ".miracle"),
    projectRoot,
    appOrigin: `http://${host}`,
    serveStatic: false,
  });
  const session = await app.inject({ url: "/api/session", headers: { host } });
  cookie = String(session.headers["set-cookie"]).split(";")[0]!;
});
afterAll(async () => {
  await app?.close();
  rmSync(projectRoot, { recursive: true, force: true });
});

function snapshot(data: Cell[][], schema: Column[] = columns) {
  const id = randomUUID();
  const db = app.miracle.db;
  db.transaction(() => {
    db.query(
      "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
      [
        id,
        schema,
        data.length,
        Buffer.byteLength(JSON.stringify(data)),
        {
          connectionId: randomUUID(),
          sql: "SELECT * FROM unavailable",
        },
      ],
    );
    for (let offset = 0; offset < data.length; offset += 500)
      db.query(
        "INSERT INTO result_chunks(result_set_id,chunk_index,rows) VALUES(?1,?2,?3)",
        [id, offset / 500, data.slice(offset, offset + 500)],
      );
  });
  return id;
}
function read(id: string, route: string) {
  return app.inject({
    url: `/api/result-sets/${id}/${route}`,
    headers: { host, cookie },
  });
}
async function ok(id: string, route: string) {
  const response = await read(id, route);
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}

it("orders the whole stored result before paging and copies it in identical order without writing", async () => {
  const data = Array.from({ length: 1013 }, (_, i) => [
    i,
    String((17 * i) % 123),
  ]);
  const id = snapshot(data);
  const changes = () =>
    app.miracle.db.query("SELECT total_changes() AS n").rows[0].n;
  const before = changes();
  for (const direction of ["asc", "desc"] as const) {
    const query = `sort=amount-key&direction=${direction}`;
    const expected = [...data].sort(
      (a, b) => (Number(a[1]) - Number(b[1])) * (direction === "asc" ? 1 : -1),
    );
    const all = [];
    for (const offset of [0, 500, 1000, 1500]) {
      const page = await ok(id, `rows?offset=${offset}&limit=500&${query}`);
      expect(page).toMatchObject({
        offset,
        total: data.length,
        result: { id, columns },
      });
      expect(page.rows).toEqual(expected.slice(offset, offset + 500));
      all.push(...page.rows);
    }
    expect((await ok(id, `table?${query}`)).rows).toEqual(all);
  }
  expect((await ok(id, "rows?sort=0&direction=desc&limit=1")).rows).toEqual(
    data.slice(-1),
  );
  expect((await ok(id, "table")).rows).toEqual(data);
  expect((await ok(id, "rows")).rows).toEqual(data.slice(0, 500));
  expect(changes()).toBe(before);
});

it.each([12, 1510])("applies all priorities before paging and copying %i rows", async (length) => {
  const data = Array.from({ length }, (_, i) => [i % 7, i % 4 === 3 ? null : i % 4, i]);
  const id = snapshot(data, [...columns, { id: "original", name: "original", type: "Int32" }]);
  for (const dir of ["asc", "desc"]) {
    const query = `sort=amount-key&direction=desc&sort=0&direction=${dir}`;
    const expected = [...data].sort((a, b) =>
      (b[1] ?? -1) - (a[1] ?? -1) || (a[0]! - b[0]!) * (dir === "asc" ? 1 : -1));
    const offset = length > 500 ? 495 : 1;
    expect((await ok(id, `rows?offset=${offset}&limit=10&${query}`)).rows)
      .toEqual(expected.slice(offset, offset + 10));
    expect((await ok(id, `table?${query}`)).rows).toEqual(expected);
  }
});

it("refreshes the sort order when a date batch extends its final chunk", async () => {
  const data = Array.from({ length: 501 }, (_, i) => [i, String(i + 1)]);
  const id = snapshot(data);
  const query = "sort=amount-key&direction=asc";
  expect((await ok(id, `rows?${query}&limit=1`)).rows).toEqual([data[0]]);
  const db = app.miracle.db;
  const extra = [501, "-1"];
  db.transaction(() => {
    db.query(
      "UPDATE result_chunks SET rows=?2 WHERE result_set_id=?1 AND chunk_index=1",
      [id, [data[500], extra]],
    );
    db.query(
      "UPDATE result_sets SET row_count=502,byte_count=byte_count+12 WHERE id=?1",
      [id],
    );
  });
  expect(await ok(id, `rows?${query}&limit=1`)).toMatchObject({
    total: 502,
    rows: [extra],
  });
  expect((await ok(id, `table?${query}`)).rows).toEqual([extra, ...data]);
  expect((await ok(id, "rows?offset=500")).rows).toEqual([data[500], extra]);
});

it("sorts small snapshots by raw values before slicing the requested window", async () => {
  const id = snapshot([
    [0, "20"],
    [1, null],
    [2, "2"],
  ]);
  const query = "sort=amount-key&direction=asc";
  expect((await ok(id, `rows?${query}&offset=1&limit=1`)).rows).toEqual([
    [0, "20"],
  ]);
  expect((await ok(id, `table?${query}`)).rows).toEqual([
    [2, "2"],
    [0, "20"],
    [1, null],
  ]);
});

it("does not apply full table cell limits to a sorted page", async () => {
  const wide = Array.from({ length: 500 }, (_, i) => ({
    id: String(i),
    name: `n${i}`,
    type: "Int32",
  }));
  const data = Array.from({ length: 2001 }, (_, i) => [
    i,
    ...Array(499).fill(0),
  ]);
  const id = snapshot(data, wide);
  const query = "sort=0&direction=desc";
  expect((await read(id, `table?${query}`)).statusCode).toBe(422);
  expect((await ok(id, `rows?${query}&limit=1`)).rows).toEqual(data.slice(-1));
});

it("validates the column ID and both parameters even on empty snapshots", async () => {
  const id = snapshot([]);
  for (const route of ["rows", "table"]) {
    for (const query of [
      "sort=0",
      "direction=desc",
      "sort=amount&direction=asc",
      "sort=&direction=asc",
      "sort=0&direction=other",
      "sort=0&sort=amount-key&direction=asc",
      "sort=0&direction=asc&direction=desc",
      "sort=0&direction=asc&sort=0&direction=desc",
      "sort=0&direction=asc&sort=unknown&direction=desc",
    ]) {
      const response = await read(id, `${route}?${query}`);
      expect(response.statusCode, response.body).toBe(400);
    }
    expect((await ok(id, `${route}?sort=0&direction=asc`)).rows).toEqual([]);
  }
});

it("rejects incomplete sorted snapshots without caching the failure", async () => {
  const data = Array.from({ length: 501 }, (_, i) => [i, String(i + 1)]);
  const id = snapshot(data);
  const query = "sort=amount-key&direction=asc";
  const db = app.miracle.db;
  db.query("UPDATE result_sets SET row_count=502 WHERE id=?1", [id]);
  for (const route of ["rows", "table"])
    expect((await read(id, `${route}?${query}`)).statusCode).toBe(422);
  db.query(
    "UPDATE result_chunks SET rows=?2 WHERE result_set_id=?1 AND chunk_index=1",
    [id, [data[500], [501, "-1"]]],
  );
  expect((await ok(id, `rows?${query}&limit=1`)).rows).toEqual([[501, "-1"]]);
});
