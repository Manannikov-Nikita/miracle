import { DuckDBInstance } from "@duckdb/node-api";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  symlinkSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { exportQueryFile } from "../src/server/query-export.js";
import { queryExportDestination } from "../src/server/project-files.js";
import type { EngineConnection } from "../src/server/connectors.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function context() {
  const projectRoot = mkdtempSync(join(tmpdir(), "miracle-export-test-"));
  roots.push(projectRoot);
  return {
    projectRoot,
    dataDir: join(projectRoot, ".miracle"),
    workspaceId: "x",
    instanceId: "y",
  };
}

it("exports 50,001 ClickHouse rows with exact big integers, decimals, quoted text and NULLs", async () => {
  const ctx = context(),
    rows = 50001;
  const server = createServer((_req, res) => {
    res.write(
      '["ID","Amount","Text","Future","Nano"]\n["UInt64","Decimal(24,5)","Nullable(String)","DateTime64(6)","DateTime64(9)"]\n',
    );
    let body = "";
    for (let i = 0; i < rows; i++) {
      body +=
        JSON.stringify([
          "18446744073709551615",
          "1234567890123456789.12345",
          i === 0 ? null : i === 1 ? "" : 'a,"b"\nc',
          "2299-12-31 23:59:59.123456",
          "2024-01-01 03:04:05.123456789",
        ]) + "\n";
      if (i % 500 === 499) {
        res.write(body);
        body = "";
      }
    }
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const engine = {
      engine: "clickhouse",
      url: "http://127.0.0.1:" + port,
      username: "",
      password: "",
    } as EngineConnection;
    const source = { connectionId: "x", sql: "select 1" };
    const run = (path: string, maxRows: number, maxBytes = 16 * 1024 ** 2) =>
      exportQueryFile(
        ctx,
        engine,
        source,
        path,
        { maxRows, maxBytes, timeoutMs: 30000 },
        new AbortController().signal,
        vi.fn(),
      );
    const receipt = await run("nested/orders.parquet", rows);
    expect(receipt).toEqual({
      path: "exports/nested/orders.parquet",
      rowCount: rows,
    });
    const instance = await DuckDBInstance.create(":memory:");
    try {
      const conn = await instance.connect();
      try {
        const path = join(ctx.projectRoot, receipt.path).replaceAll("'", "''");
        const query = await conn.runAndReadAll(
          `select count(*),first(ID)::varchar,first(Amount)::varchar,count(*) filter(where Text is null),count(*) filter(where Text=''),last(Text),first(Future)::varchar,first(Nano)::varchar from read_parquet('${path}')`,
        );
        expect(query.getRows()[0]).toEqual([
          50001n,
          "18446744073709551615",
          "1234567890123456789.12345",
          1n,
          1n,
          'a,"b"\nc',
          "2299-12-31 23:59:59.123456",
          "2024-01-01 03:04:05.123456789",
        ]);
      } finally {
        conn.closeSync();
      }
    } finally {
      instance.closeSync();
    }
    await expect(run("nested/orders.parquet", rows)).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(run("overflow.parquet", 200)).rejects.toThrow();
    await expect(run("bytes.parquet", rows, 1000)).rejects.toThrow();
    expect(
      existsSync(join(ctx.projectRoot, "exports", "overflow.parquet")),
    ).toBe(false);
    expect(existsSync(join(ctx.projectRoot, "exports", "bytes.parquet"))).toBe(
      false,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30000);

it("rejects traversal, hidden, protected, and symlinked destinations", () => {
  const ctx = context();
  mkdirSync(join(ctx.projectRoot, "exports"));
  symlinkSync(tmpdir(), join(ctx.projectRoot, "exports", "outside"));
  for (const path of [
    "../out.parquet",
    "outside/out.parquet",
    "node_modules/out.parquet",
    ".private/out.parquet",
    "out.csv",
    "/out.parquet",
  ])
    expect(() => queryExportDestination(ctx, path)).toThrow();
});

it("streams a local DuckDB transformation into a second file and preserves empty schema", async () => {
  const ctx = context();
  const engine = {
    engine: "duckdb",
    projectRoot: ctx.projectRoot,
    url: "",
    username: "",
    password: "",
  } as EngineConnection;
  const run = (sql: string, path: string) =>
    exportQueryFile(
      ctx,
      engine,
      { connectionId: "x", sql },
      path,
      { maxRows: 100, maxBytes: 10000, timeoutMs: 10000 },
      new AbortController().signal,
      vi.fn(),
    );
  expect(
    await run("SELECT 17::INTEGER AS value", "source.parquet"),
  ).toMatchObject({ rowCount: 1 });
  expect(
    await run(
      "SELECT value * 2 AS doubled FROM main.source WHERE value=17",
      "transformed.parquet",
    ),
  ).toMatchObject({ rowCount: 1 });
  expect(
    await run(
      "SELECT doubled FROM main.transformed WHERE doubled <> 34",
      "empty.parquet",
    ),
  ).toMatchObject({ rowCount: 0 });
  expect(
    await run("SELECT doubled FROM main.empty", "copy.parquet"),
  ).toMatchObject({ rowCount: 0 });
});

it("consumes all Trino continuation pages and publishes one Parquet file", async () => {
  const ctx = context();
  let requests = 0;
  let url = "";
  const server = createServer((_req, res) => {
    requests++;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        requests === 1
          ? {
              columns: [
                { name: "n", type: "bigint" },
                { name: "stamp", type: "timestamp( 6 ) with  time zone" },
              ],
              data: [[1, " 2024-01-01 03:04:05.123456   +03:00 "]],
              nextUri: url + "/v1/statement/page2",
            }
          : {
              data: [
                [
                  "9223372036854775807",
                  "2024-01-01 03:04:05.123456   Europe/Moscow",
                ],
              ],
            },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const engine = {
      engine: "trino",
      url,
      username: "",
      password: "",
    } as EngineConnection;
    expect(
      await exportQueryFile(
        ctx,
        engine,
        { connectionId: "x", sql: "select 1" },
        "trino.parquet",
        { maxRows: 2, maxBytes: 200, timeoutMs: 10000 },
        new AbortController().signal,
        vi.fn(),
      ),
    ).toMatchObject({ rowCount: 2 });
    expect(requests).toBe(2);
    const db = await DuckDBInstance.create(":memory:");
    try {
      const conn = await db.connect();
      try {
        const path = join(ctx.projectRoot, "exports", "trino.parquet");
        const rows = await conn.runAndReadAll(
          "SELECT n, epoch_us(stamp) FROM read_parquet(?) ORDER BY n",
          [path],
        );
        expect(rows.getRows()).toEqual([
          [1n, 1704067445123456n],
          [9223372036854775807n, 1704067445123456n],
        ]);
      } finally {
        conn.closeSync();
      }
    } finally {
      db.closeSync();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("authenticates export requests and applies project settings independently of preview", async () => {
  const { buildApp } = await import("../src/server/app.js");
  const { LOCAL_DUCKDB_ID } = await import("../src/shared/local-duckdb.js");
  const ctx = context(),
    host = "127.0.0.1:3973",
    origin = "http://" + host;
  const app = await buildApp({
    ...ctx,
    appOrigin: origin,
    serveStatic: false,
    limits: { maxRows: 1, maxBytes: 128 },
  });
  try {
    const session = await app.inject({
      url: "/api/session",
      headers: { host },
    });
    const { csrfToken, instanceId, workspaceId } = session.json();
    const headers = {
      host,
      origin,
      cookie: String(session.headers["set-cookie"]).split(";")[0],
      "x-csrf-token": csrfToken,
      "x-miracle-instance": instanceId,
      "x-miracle-workspace": workspaceId,
    };
    const payload = {
      path: "nested/test.parquet",
      source: { connectionId: LOCAL_DUCKDB_ID, sql: "SELECT * FROM range(3)" },
    };
    const url = "/api/query-exports";
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: { host, origin },
          payload,
        })
      ).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(ctx.projectRoot, "exports"))).toBe(false);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/query-exports",
          headers,
          payload: { maxRows: 2, maxBytes: 4096 },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "POST", url, headers, payload })).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/settings/query-exports",
          headers,
          payload: { maxRows: 3, maxBytes: 4096 },
        })
      ).statusCode,
    ).toBe(200);
    const exported = await app.inject({
      method: "POST",
      url,
      headers,
      payload,
    });
    expect(exported.statusCode, exported.body).toBe(201);
    const settings = "/api/settings/query-exports";
    const configure = (exportFolder: string) =>
      app.inject({
        method: "PUT",
        url: settings,
        headers,
        payload: { maxRows: 10, maxBytes: 4096, exportFolder },
      });
    for (const unsafe of [
      "../outside",
      "/tmp",
      ".miracle",
      "node_modules/private",
    ]) {
      expect((await configure(unsafe)).statusCode).toBeGreaterThanOrEqual(400);
    }
    const configured = await configure("reports/warehouse");
    expect(configured.statusCode, configured.body).toBe(200);
    // Older clients update only the limits. They must keep the configured directory.
    const limitsOnly = await app.inject({
      method: "PUT",
      url: settings,
      headers,
      payload: { maxRows: 10, maxBytes: 4096 },
    });
    expect(limitsOnly.json().exportFolder).toBe("reports/warehouse");
    const connections = (
      await app.inject({ url: "/api/connections", headers })
    ).json();
    expect(
      connections.find((c: { id: string }) => c.id === LOCAL_DUCKDB_ID),
    ).toMatchObject({ name: "DuckDB", exportFolder: "reports/warehouse" });
    const second = await app.inject({ method: "POST", url, headers, payload });
    expect(second.json()).toMatchObject({
      path: "reports/warehouse/nested/test.parquet",
    });
    const table = await app.inject({
      url: "/api/connections/" + LOCAL_DUCKDB_ID + "/local-table",
      headers,
      query: { path: second.json().path },
    });
    expect(table.json()).toEqual({ schema: "nested", name: "test" });
    expect(
      existsSync(join(ctx.projectRoot, "exports/nested/test.parquet")),
    ).toBe(true);
    const query = await app.inject({
      method: "POST",
      url,
      headers,
      payload: {
        path: "next.parquet",
        source: {
          connectionId: LOCAL_DUCKDB_ID,
          sql: "select * from nested.test",
        },
      },
    });
    expect(query.json()).toMatchObject({
      path: "reports/warehouse/next.parquet",
      rowCount: 3,
    });
    expect(exported.json()).toEqual({
      path: "exports/nested/test.parquet",
      rowCount: 3,
    });
    expect(
      (await app.inject({ method: "POST", url, headers, payload })).statusCode,
    ).toBe(409);
  } finally {
    await app.close();
  }
});
