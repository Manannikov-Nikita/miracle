import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  createServer,
  request as httpRequest,
  type ClientRequest,
} from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/server/app.js";
import { createMetadataStore } from "../src/client/metadata-store.js";

const dataDir = mkdtempSync(join(tmpdir(), "miracle-metadata-"));
const statements: string[] = [];
const answers: { names: string[]; rows: unknown[][] }[] = [];
let stalled: (() => void) | undefined;
let cancellations = 0;
let offline = false;
const remote = createServer(async (req, res) => {
  let sql = "";
  for await (const part of req) sql += part;
  if (sql.startsWith("KILL")) {
    cancellations++;
    return res.end("");
  }
  statements.push(sql);
  if (offline) {
    res.statusCode = 503;
    return res.end("Synthetic warehouse offline");
  }
  if (stalled) {
    stalled();
    return;
  }
  const answer = answers.shift() ?? { names: ["unexpected"], rows: [] };
  if (req.url?.startsWith("/trino")) {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        columns: answer.names.map((name) => ({ name, type: "varchar" })),
        data: answer.rows,
      }),
    );
  } else {
    res.end(
      [answer.names, answer.names.map(() => "String"), ...answer.rows]
        .map((value) => JSON.stringify(value))
        .join("\n") + "\n",
    );
  }
});
let app: Awaited<ReturnType<typeof buildApp>>;
let cookie = "",
  csrf = "",
  clickhouse = "",
  trino = "";
const request = (
  url: string,
  method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
  payload?: unknown,
) =>
  app.inject({
    method,
    url,
    payload,
    headers: {
      host: "127.0.0.1:5178",
      cookie,
      "x-csrf-token": csrf,
      origin: "http://127.0.0.1:5178",
    },
  });
beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    remote.once("error", reject);
    remote.listen(0, "127.0.0.1", resolve);
  });
  const address = remote.address();
  if (!address || typeof address === "string")
    throw new Error("No engine port");
  app = await buildApp({
    dataDir,
    serveStatic: false,
    appOrigin: "http://127.0.0.1:5178",
  });
  const session = await request("/api/session");
  cookie = String(session.headers["set-cookie"]).split(";")[0]!;
  csrf = session.json().csrfToken;
  for (const engine of ["clickhouse", "trino"] as const) {
    const response = await request("/api/connections", "POST", {
      name: engine,
      engine,
      url: `http://127.0.0.1:${address.port}/${engine}`,
      username: "reader",
      catalog: engine === "trino" ? 'cat"alog' : undefined,
    });
    expect(response.statusCode, response.body).toBe(201);
    if (engine === "clickhouse") clickhouse = response.json().id;
    else trino = response.json().id;
  }
});
async function restartApp() {
  await app.close();
  app = await buildApp({
    dataDir,
    serveStatic: false,
    appOrigin: "http://127.0.0.1:5178",
  });
  const session = await request("/api/session");
  cookie = String(session.headers["set-cookie"]).split(";")[0]!;
  csrf = session.json().csrfToken;
}
beforeEach(() => {
  statements.length = 0;
  answers.length = 0;
});
afterAll(async () => {
  await app?.close();
  remote.closeAllConnections();
  await new Promise<void>((resolve) => remote.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
});

it("suggests setting names from the saved ClickHouse server and filters reserved names", async () => {
  const path = (id: string) => `/api/connections/${id}/clickhouse/settings`;
  expect((await request(path(trino))).statusCode).toBe(400);
  expect(statements).toHaveLength(0);
  answers.push({ names: ["name"], rows: [["default_format"], ["join_algorithm"], ["team_cost_center"]] });
  const response = await request(path(clickhouse));
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({ names: ["join_algorithm", "team_cost_center"] });
  expect(statements).toHaveLength(1);
  expect(statements[0]).toContain("SELECT name FROM system.settings ORDER BY name");
});

it("pages schema discovery without reading all tables", async () => {
  answers.push({ names: ["name"], rows: [["alpha"], ["beta"], ["gamma"]] });
  const first = await request(
    `/api/connections/${clickhouse}/metadata/schemas?limit=2`,
  );
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().items).toEqual([{ schema: "alpha" }, { schema: "beta" }]);
  expect(first.json().nextCursor).toBeTypeOf("string");
  expect(statements[0]).toContain("FROM system.databases");
  expect(statements[0]).toContain(
    "NOT IN ('system','INFORMATION_SCHEMA','information_schema')",
  );
  expect(statements[0]).toContain("LIMIT 3");
  answers.push({ names: ["name"], rows: [["gamma"]] });
  const last = await request(
    `/api/connections/${clickhouse}/metadata/schemas?` +
      new URLSearchParams({ limit: "2", cursor: first.json().nextCursor }),
  );
  expect(last.json()).toEqual({ items: [{ schema: "gamma" }] });
  expect(statements[1]).toContain("name>'beta'");
  expect(statements.join(" ")).not.toContain("system.tables");
});

it("pages tables inside one schema and binds the cursor to that scope", async () => {
  answers.push({ names: ["name"], rows: [["a"], ["b"], ["c"]] });
  const base = `/api/connections/${clickhouse}/metadata/tables?`;
  const first = await request(base + "schema=demo&limit=2");
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().items).toEqual([
    { schema: "demo", name: "a" },
    { schema: "demo", name: "b" },
  ]);
  expect(statements[0]).toContain("database='demo'");
  answers.push({ names: ["name"], rows: [["c"]] });
  const cursor = first.json().nextCursor;
  const second = await request(
    base + new URLSearchParams({ schema: "demo", limit: "2", cursor }),
  );
  expect(second.json()).toEqual({ items: [{ schema: "demo", name: "c" }] });
  expect(statements[1]).toContain("name>'b'");
  const invalid = await request(
    base + new URLSearchParams({ schema: "other", cursor }),
  );
  expect(invalid.statusCode).toBe(400);
  expect(statements).toHaveLength(2);
});

it("pages all columns in a schema without losing columns at a table boundary", async () => {
  answers.push({
    names: ["table", "name", "type", "position"],
    rows: [
      ["first", "id", "UInt64", 1],
      ["first", "value", "String", 2],
      ["second", "id", "UInt64", 1],
    ],
  });
  const base = `/api/connections/${clickhouse}/metadata/columns?`;
  const first = await request(base + "schema=demo&limit=2");
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().items).toEqual([
    { table: "first", name: "id", type: "UInt64", position: 1 },
    { table: "first", name: "value", type: "String", position: 2 },
  ]);
  answers.push({
    names: ["table", "name", "type", "position"],
    rows: [["second", "id", "UInt64", 1]],
  });
  const second = await request(
    base +
      new URLSearchParams({
        schema: "demo",
        limit: "2",
        cursor: first.json().nextCursor,
      }),
  );
  expect(second.json()).toEqual({
    items: [{ table: "second", name: "id", type: "UInt64", position: 1 }],
  });
  expect(statements[1]).toContain("table>'first'");
  expect(statements[1]).toContain("position>2");
  expect(statements[1]).toContain("ORDER BY table,position,name");
});

it("limits exact table lookups and escapes ClickHouse literals", async () => {
  const schema = "a\\'schema",
    table = "b\\'table";
  answers.push({ names: ["name"], rows: [[table]] });
  const response = await request(
    `/api/connections/${clickhouse}/metadata/tables?` +
      new URLSearchParams({ schema, table }),
  );
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({ items: [{ schema, name: table }] });
  expect(statements[0]).toContain("database='a\\\\\\'schema'");
  expect(statements[0]).toContain("name='b\\\\\\'table'");
  answers.push({
    names: ["table", "name", "type", "position"],
    rows: [[table, "n", "Int32", 1]],
  });
  const columns = await request(
    `/api/connections/${clickhouse}/metadata/columns?` +
      new URLSearchParams({ schema, table }),
  );
  expect(columns.statusCode, columns.body).toBe(200);
  expect(statements[1]).toContain("table='b\\\\\\'table'");
});

it("scopes Trino discovery and pages to an escaped catalog and schema", async () => {
  answers.push({
    names: ["catalog_name", "schema_name"],
    rows: [['cat"alog', "public"]],
  });
  const schemas = await request(`/api/connections/${trino}/metadata/schemas`);
  expect(schemas.statusCode, schemas.body).toBe(200);
  expect(schemas.json()).toEqual({
    items: [{ catalog: 'cat"alog', schema: "public" }],
  });
  expect(statements[0]).toContain(
    'FROM "cat""alog".information_schema.schemata',
  );
  answers.push({
    names: ["table_catalog", "table_name"],
    rows: [['other"catalog', "sales"]],
  });
  const query = new URLSearchParams({
    schema: "team's",
    catalog: 'other"catalog',
    table: "sales",
  });
  const tables = await request(
    `/api/connections/${trino}/metadata/tables?${query}`,
  );
  expect(tables.statusCode, tables.body).toBe(200);
  expect(tables.json()).toEqual({
    items: [{ catalog: 'other"catalog', schema: "team's", name: "sales" }],
  });
  expect(statements[1]).toContain(
    'FROM "other""catalog".information_schema.tables',
  );
  expect(statements[1]).toContain("table_schema='team''s'");
  expect(statements[1]).toContain("table_name='sales'");
  answers.push({
    names: ["table_name", "column_name", "data_type", "ordinal_position"],
    rows: [["sales", "amount", "decimal(18,2)", 1]],
  });
  const columns = await request(
    `/api/connections/${trino}/metadata/columns?${query}`,
  );
  expect(columns.json()).toEqual({
    items: [
      { table: "sales", name: "amount", type: "decimal(18,2)", position: 1 },
    ],
  });
  expect(statements[2]).toContain(
    'FROM "other""catalog".information_schema.columns',
  );
  expect(statements[2]).toContain("table_schema='team''s'");
});

it("round-trips cursors for valid long Unicode identifiers", async () => {
  const catalog = "界".repeat(200),
    schema = "文".repeat(200),
    table = "表".repeat(200);
  const column = "列".repeat(200);
  answers.push({
    names: ["table_name", "column_name", "data_type", "ordinal_position"],
    rows: [
      [table, column, "varchar", 1],
      [table, "next", "varchar", 2],
    ],
  });
  const query = new URLSearchParams({ schema, catalog, table, limit: "1" });
  const first = await request(
    `/api/connections/${trino}/metadata/columns?${query}`,
  );
  expect(first.statusCode, first.body).toBe(200);
  query.set("cursor", first.json().nextCursor);
  answers.push({
    names: ["table_name", "column_name", "data_type", "ordinal_position"],
    rows: [[table, "next", "varchar", 2]],
  });
  const second = await request(
    `/api/connections/${trino}/metadata/columns?${query}`,
  );
  expect(second.statusCode, second.body).toBe(200);
  expect(second.json().items[0].name).toBe("next");
});

it.each([
  "cursor=garbage",
  "cursor=@@@",
  "limit=0",
  "limit=2001",
  "limit=2.5",
  "schema=",
])(
  "rejects malformed metadata parameters before contacting the engine: %s",
  async (query) => {
    const response = await request(
      `/api/connections/${clickhouse}/metadata/tables?schema=demo&${query}`,
    );
    expect(response.statusCode, response.body).toBe(400);
    expect(statements).toHaveLength(0);
  },
);

it("cancels the remote metadata query when the browser disconnects", async () => {
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  let started!: () => void;
  const received = new Promise<void>((resolve) => {
    started = resolve;
  });
  stalled = started;
  let browser: ClientRequest | undefined;
  try {
    const response = new Promise<never>((_resolve, reject) => {
      browser = httpRequest(
        `${address}/api/connections/${clickhouse}/metadata/tables?schema=demo`,
        {
          headers: { host: "127.0.0.1:5178", cookie },
        },
        (value) => {
          value.resume();
          reject(new Error(`Unexpected early response: ${value.statusCode}`));
        },
      );
      browser.once("error", reject);
      browser.end();
    });
    await Promise.race([received, response]);
    browser!.destroy(new Error("Browser disconnected"));
    await expect(response).rejects.toThrow();
    await expect.poll(() => cancellations, { timeout: 2000 }).toBe(1);
  } finally {
    browser?.destroy();
    stalled = undefined;
  }
});

it("reads Trino function metadata once per name and preserves window and aggregate kinds", async () => {
  answers.push({
    names: [
      "Function",
      "Return Type",
      "Argument Types",
      "Function Type",
      "Deterministic",
      "Description",
    ],
    rows: [
      ["lower", "varchar", "varchar", "scalar", true, "Lowercase"],
      ["sum", "bigint", "bigint", "aggregate", true, "Sum"],
      ["sum", "double", "double", "aggregate", true, "Sum"],
      ["rank", "bigint", "", "window", true, "Rank"],
    ],
  });
  const response = await request(`/api/connections/${trino}/functions`);
  expect(response.statusCode, response.body).toBe(200);
  expect(statements).toEqual(["SHOW FUNCTIONS"]);
  expect(response.json()).toEqual({
    functions: [
      {
        name: "lower",
        isAggregate: false,
        syntax: "lower(varchar) → varchar",
        description: "Lowercase",
      },
      {
        name: "sum",
        isAggregate: true,
        syntax: "sum(bigint) → bigint",
        description: "Sum",
      },
      {
        name: "rank",
        isAggregate: false,
        isWindow: true,
        syntax: "rank() → bigint",
        description: "Rank",
      },
    ],
    aggregateCombinators: [],
  });
});

it("restores remote catalog pages after server restart and refetches after manual refresh or credential edits", async () => {
  const base = `/api/connections/${clickhouse}/metadata`;
  const tables = base + "/tables?schema=persistent";
  const names = { names: ["name"], rows: [["orders"]] };
  answers.push(names);
  const original = await request(tables);
  expect(original.statusCode, original.body).toBe(200);
  expect(statements).toHaveLength(1);
  await restartApp();
  expect((await request(tables)).json()).toEqual(original.json());
  expect(statements).toHaveLength(1);

  const refreshed = await request(base + "/refresh", "POST");
  expect(refreshed.statusCode, refreshed.body).toBe(200);
  answers.push({ names: ["name"], rows: [["new_orders"]] });
  expect((await request(tables)).json().items[0].name).toBe("new_orders");
  const edited = await request(`/api/connections/${clickhouse}`, "PATCH", {
    password: "changed",
  });
  expect(edited.statusCode, edited.body).toBe(200);
  answers.push({ names: ["name"], rows: [] });
  expect((await request(tables)).json().items).toEqual([]);
  expect(statements).toHaveLength(3);
});

it("reopens a paginated catalog with 1005 tables and 2010 columns in a fresh store while the source is offline", async () => {
  const created = await request("/api/connections", "POST", {
    name: "Synthetic warehouse",
    engine: "clickhouse",
    username: "reader",
    url: `http://127.0.0.1:${(remote.address() as { port: number }).port}/clickhouse`,
  });
  const id = created.json().id;
  expect(created.statusCode).toBe(201);
  const tables = Array.from({ length: 1005 }, (_, i) => [
    "events_" + String(i).padStart(4, "0"),
  ]);
  const columns = tables.flatMap(([t]) => [
    [t, "region", "String", 1],
    [t, "event_count", "UInt64", 2],
  ]);
  answers.push({ names: ["name"], rows: [["warehouse"]] });
  for (let i = 0; i < tables.length; i += 500)
    answers.push({ names: ["name"], rows: tables.slice(i, i + 501) });
  for (let i = 0; i < columns.length; i += 1000)
    answers.push({
      names: ["table", "name", "type", "position"],
      rows: columns.slice(i, i + 1001),
    });
  async function load() {
    const store = createMetadataStore(async <T>(path: string) => {
      const res = await request(path);
      if (res.statusCode !== 200) throw Error(res.body);
      return res.json<T>();
    });
    try {
      await new Promise<void>((resolve, reject) => {
        store.subscribe(id, () => {
          const snap = store.getSnapshot(id);
          const failure =
            snap.error || snap.schemas.find((s) => s.error || s.columnsError);
          if (failure) reject(Error(JSON.stringify(failure)));
          if (snap.complete && !snap.background) resolve();
        });
        store.activate(id);
      });
      const result = store.getTables(id);
      expect(result.length).toBe(1005);
      expect(result.reduce((n, t) => n + (t.columns?.length ?? 0), 0)).toBe(
        2010,
      );
      expect(result.at(-1)).toMatchObject({
        name: "events_1004",
        columns: [{ name: "region" }, { name: "event_count" }],
      });
    } finally {
      store.dispose();
    }
  }
  await load();
  expect(statements).toHaveLength(7);
  await restartApp();
  offline = true;
  try {
    await load();
    expect(statements).toHaveLength(7);
  } finally {
    offline = false;
  }
});
