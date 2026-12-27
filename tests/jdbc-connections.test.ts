import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildApp } from "../src/server/app";
import { jdbcUrlError } from "../src/shared/jdbc";
import { normalizeJdbcSql, validateSql } from "../src/server/sql";
import {
  certificates,
  closeTls,
  compactResult,
  tlsServer,
} from "./clickhouse-fixture";

let root: string;
let app: Awaited<ReturnType<typeof buildApp>>;
const host = "127.0.0.1:5178";
let headers: Record<string, string>;
const request = (
  method: "GET" | "POST" | "PATCH",
  url: string,
  payload?: object,
) => app.inject({ method, url, headers, payload });

async function start() {
  app = await buildApp({
    dataDir: join(root, "data"),
    projectRoot: join(root, "project"),
    appOrigin: "http://" + host,
    serveStatic: false,
  });
  const session = await app.inject({ url: "/api/session", headers: { host } });
  headers = {
    host,
    cookie: String(session.headers["set-cookie"]).split(";")[0],
    "x-csrf-token": session.json().csrfToken,
  };
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "miracle-jdbc-options-"));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  mkdirSync(join(root, "project"));
  await start();
});
afterEach(async () => {
  await app?.close();
  vi.unstubAllEnvs();
  rmSync(root, { force: true, recursive: true });
});

it("upgrades v12 without touching HTTP credentials, driver options, DuckDB or Jupyter", async ({
  onTestFinished,
}) => {
  const certs = certificates();
  const { caCert, clientCert, clientKey } = certs;
  const auth: (string | undefined)[] = [];
  const fixture = await tlsServer(certs, async (req, res) => {
    for await (const _chunk of req) {
      /* consume the request */
    }
    auth.push(req.headers.authorization);
    if (req.url === "/v1/statement") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id: "test",
          columns: [{ name: "version", type: "varchar" }],
          data: [["Trino test"]],
        }),
      );
    } else res.end(compactResult);
  });
  onTestFinished(() => closeTls(fixture.server));
  for (const profile of [
    {
      engine: "clickhouse",
      database: "demo",
      clickhouse: {
        compression: true,
        requestTimeoutMs: 12000,
        tls: { caCert, clientCert, clientKey },
      },
    },
    {
      engine: "trino",
      catalog: "warehouse",
      schema: "analytics",
      trino: {
        externalAuthentication: false,
        tls: { caCert },
      },
    },
  ]) {
    const saved = await request("POST", "/api/connections", {
      ...profile,
      name: profile.engine,
      url: fixture.url,
      username: "reader",
      password: "old-secret",
    });
    expect(saved.statusCode, saved.body).toBe(201);
  }
  const notebook = await request("POST", "/api/jupyter/profiles", {
    name: "local",
    transport: "direct",
    baseUrl: "http://127.0.0.1:8888/",
    token: "old-token",
  });
  expect(notebook.statusCode).toBe(200);
  const old = (await request("GET", "/api/connections")).json();
  const profiles = (await request("GET", "/api/jupyter/profiles")).json();
  expect(old.map((c: { engine: string }) => c.engine)).toContain("duckdb");
  const encrypted = () =>
    app.miracle.db.query(
      "SELECT id,engine,url,username,password_encrypted,clickhouse_options_encrypted,trino_options_encrypted FROM connections ORDER BY id",
    ).rows;
  const before = encrypted();
  const savedNotebooks = () =>
    app.miracle.db.query(
      "SELECT key,value FROM app_settings WHERE key GLOB 'jupyter-profile:*' ORDER BY key",
    ).rows;
  const beforeNotebooks = savedNotebooks();
  expect(beforeNotebooks).toHaveLength(1);
  app.miracle.db.sqlite.exec(
    "ALTER TABLE connections DROP COLUMN jdbc_options_encrypted; PRAGMA user_version=12;",
  );
  await app.close();
  await start();
  expect(encrypted()).toEqual(before);
  expect(savedNotebooks()).toEqual(beforeNotebooks);
  expect((await request("GET", "/api/connections")).json()).toEqual(old);
  expect((await request("GET", "/api/jupyter/profiles")).json()).toEqual(
    profiles,
  );
  for (const { id, engine } of before) {
    const updated = await request("PATCH", "/api/connections/" + id, {
      name: engine + " renamed",
    });
    expect(updated.json()).toMatchObject({ id, engine, hasPassword: true });
    expect(updated.body).not.toMatch(
      /old-secret|BEGIN CERTIFICATE|BEGIN PRIVATE/,
    );
    const checked = await request(
      "POST",
      "/api/connections/" + id + "/test",
      {},
    );
    expect(checked.json(), checked.body).toEqual({
      ok: true,
      version: engine === "trino" ? "Trino test" : "9007199254740993",
    });
  }
  const expected =
    "Basic " + Buffer.from("reader:old-secret").toString("base64");
  expect(auth).toEqual([expected, expected]);
}, 30000);

const upload = (payload: Buffer, auth = headers) =>
  app.inject({
    method: "POST",
    url: "/api/jdbc/drivers",
    headers: { ...auth, "content-type": "application/octet-stream" },
    payload,
  });

it("isolates driver uploads and binds a password to the driver, class, address and login", async () => {
  // ZIP signatures suffice for storage. No driver is executed by this test.
  const jar = Buffer.concat([
    Buffer.from("PK\x03\x04"),
    Buffer.alloc(40),
    Buffer.from("PK\x05\x06"),
    Buffer.alloc(18),
  ]);
  expect((await upload(jar, { host })).statusCode).toBe(401);
  expect((await upload(jar, { host, cookie: headers.cookie })).statusCode).toBe(
    403,
  );
  expect((await upload(Buffer.from("invalid"))).statusCode).toBe(400);
  const first = await upload(jar);
  expect(first.statusCode).toBe(200);
  const driver = { name: "driver.jar", sha256: first.json().sha256 };
  const draft = {
    engine: "jdbc",
    name: "warehouse",
    url: "jdbc:postgresql://db.example/db?sslmode=verify-full",
    username: "reader",
    jdbc: { jars: [driver], driverClass: "org.postgresql.Driver" },
  };
  const saved = await request("POST", "/api/connections", {
    ...draft,
    password: "jdbc-secret",
  });
  expect(saved.statusCode, saved.body).toBe(201);
  expect(saved.json()).toMatchObject({ ...draft, hasPassword: true });
  expect(saved.body).not.toContain("jdbc-secret");
  const id = saved.json().id;
  const raw = JSON.stringify(
    app.miracle.db.query("SELECT * FROM connections WHERE id=?1", [id]).rows,
  );
  for (const text of [draft.url, driver.sha256, "jdbc-secret"])
    expect(raw).not.toContain(text);
  const path = "/api/connections/" + id;
  expect(
    (await request("PATCH", path, { name: "updated" })).json(),
  ).toMatchObject({ hasPassword: true });
  for (const patch of [
    { username: "other" },
    { url: "jdbc:postgresql://other.example/db" },
    { jdbc: { jars: [driver] } },
    { jdbc: { ...draft.jdbc, jars: [{ ...driver, sha256: "1".repeat(64) }] } },
  ]) {
    const changed = await request("PATCH", path, patch);
    expect(changed.json().code).toBe("CONNECTION_PASSWORD_REQUIRED");
    const test = await request("POST", "/api/connections/test", {
      id,
      ...draft,
      ...patch,
    });
    expect(test.json().code).toBe("CONNECTION_PASSWORD_REQUIRED");
  }
  writeFileSync(
    join(root, "install", "jdbc-drivers", driver.sha256 + ".jar"),
    "changed",
  );
  expect((await request("POST", path + "/test", {})).json().code).toBe(
    "JDBC_DRIVER_MISSING",
  );
  app.miracle.db.query(
    "UPDATE connections SET jdbc_options_encrypted='invalid' WHERE id=?1",
    [id],
  );
  const list = (await request("GET", "/api/connections")).json();
  expect(list).toContainEqual(expect.objectContaining({ engine: "duckdb" }));
  expect(list).toContainEqual(expect.objectContaining({ id, url: "" }));
  expect((await request("PATCH", path, draft)).json().code).toBe(
    "CONNECTION_PASSWORD_REQUIRED",
  );
});

it("rejects malformed or mixed settings and does not accept a path as a JAR ID", async () => {
  const valid = {
    name: "DB",
    engine: "jdbc",
    username: "",
    url: "jdbc:h2:mem:demo",
  };
  const jdbc = { jars: [{ name: "driver.jar", sha256: "0".repeat(64) }] };
  for (const patch of [
    {},
    { jdbc: { jars: [] } },
    { jdbc, url: "https://example.test" },
    { jdbc: { ...jdbc, driverClass: "Driver --version" } },
    { jdbc: { jars: [{ name: "driver.jar", sha256: "../other.jar" }] } },
    { jdbc, trino: { externalAuthentication: true } },
    { jdbc, engine: "trino", url: "https://example.test" },
  ]) {
    expect(
      (await request("POST", "/api/connections", { ...valid, ...patch }))
        .statusCode,
    ).toBe(400);
  }
  for (const url of [
    "jdbc:h2:mem:test",
    "jdbc:oracle:thin:@//db:1521/service",
    "jdbc:sqlite:/tmp/file.db",
  ])
    expect(jdbcUrlError(url)).toBeUndefined();
  for (const url of [
    "jdbc:postgresql://user:pw@db/data",
    "jdbc:h2:mem:test;PASSWORD=x",
    "jdbc:mysql://db/data?pass%77ord=x",
    "jdbc:oracle:thin:user/pw@db",
  ])
    expect(jdbcUrlError(url)).toBeTruthy();
  expect(normalizeJdbcSql("SELECT ';'; -- hello")).toBe("SELECT ';' -- hello");
  expect(() => validateSql("SELECT 'x\\'", "jdbc")).not.toThrow();
  expect(() => validateSql("SELECT 'x\\'", "clickhouse")).toThrow();
  expect(() => normalizeJdbcSql("SELECT 1; SELECT 2")).toThrow();
  expect(normalizeJdbcSql("UPDATE accounts SET status=1;")).toBe("UPDATE accounts SET status=1");
});
