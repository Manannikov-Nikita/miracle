import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app";
import { executeEngine, type EngineConnection } from "../src/server/connectors";
import type { MetadataColumn, MetadataPage } from "../src/shared/metadata";
import type { Connection, QueryRun, ResultPage } from "../src/shared/types";

// Opt in with JDK 11+ on PATH or in JAVA_HOME and a trusted H2 2.x driver:
// MIRACLE_TEST_JDBC_JAR=/absolute/path/to/h2.jar npm test -- tests/jdbc-integration.test.ts
// The driver runs locally. No downloads, network database or persistent H2 files.
const jarPath = process.env.MIRACLE_TEST_JDBC_JAR;

it.runIf(!!jarPath)(
  "uploads a JDBC driver and uses H2 for discovery, saved queries and streaming",
  async () => {
    if (!jarPath || !isAbsolute(jarPath))
      throw new Error(
        "MIRACLE_TEST_JDBC_JAR must be an absolute path to the H2 driver.",
      );
    const root = await mkdtemp(join(tmpdir(), "miracle-jdbc-"));
    const projectRoot = join(root, "project");
    const host = "127.0.0.1:3001";
    vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
    let server: Awaited<ReturnType<typeof buildApp>> | undefined;
    try {
      await mkdir(projectRoot);
      const app = await buildApp({
        projectRoot,
        dataDir: join(projectRoot, ".miracle"),
        encryptionKey: randomBytes(32),
        appOrigin: `http://${host}`,
        limits: { timeoutMs: 20000 },
      });
      server = app;
      const session = await app.inject({
        url: "/api/session",
        headers: { host },
      });
      expect(session.statusCode).toBe(200);
      const headers = {
        host,
        cookie: session.headers["set-cookie"]!.toString().split(";")[0],
        "x-csrf-token": session.json().csrfToken,
      };
      async function request<T>(url: string, payload?: object, status = 200) {
        const reply = await app.inject({
          method: payload ? "POST" : "GET",
          url,
          headers,
          payload,
        });
        expect(reply.statusCode, reply.body).toBe(status);
        return reply.json<T>();
      }

      const jar = await readFile(jarPath);
      const upload = await app.inject({
        method: "POST",
        url: "/api/jdbc/drivers",
        headers: { ...headers, "content-type": "application/octet-stream" },
        payload: jar,
      });
      expect(upload.statusCode, upload.body).toBe(200);
      const sha256 = createHash("sha256").update(jar).digest("hex");
      expect(upload.json()).toEqual({ sha256 });
      const jars = [{ name: "h2.jar", sha256 }];
      const draft = {
        engine: "jdbc",
        name: "H2",
        url: "jdbc:h2:mem:miracle_jdbc",
        username: "sa",
        password: "jdbc-test-password",
        jdbc: { jars },
      } satisfies EngineConnection;
      const test = await request("/api/connections/test", draft);
      expect(test).toMatchObject({
        ok: true,
        version: expect.stringMatching(/^H2 2\./),
      });
      const explicit = {
        ...draft,
        jdbc: { jars, driverClass: "org.h2.Driver" },
      };
      const saved = await request<Connection>(
        "/api/connections",
        explicit,
        201,
      );
      expect(saved).toMatchObject({ jdbc: explicit.jdbc, hasPassword: true });
      expect(JSON.stringify(saved)).not.toContain(draft.password);
      const base = `/api/connections/${saved.id}`;
      expect(await request(`${base}/test`, {})).toEqual(test);

      // H2's system catalog is present in every new in-memory connection.
      const schemas = await request<MetadataPage<{ schema: string }>>(
        `${base}/metadata/schemas`,
      );
      expect(schemas.items).toContainEqual({ schema: "INFORMATION_SCHEMA" });
      const tables = await request<MetadataPage<{ name: string }>>(
        `${base}/metadata/tables?schema=INFORMATION_SCHEMA`,
      );
      expect(tables.items.map((item) => item.name)).toContain("TABLES");
      const columns = `${base}/metadata/columns?schema=INFORMATION_SCHEMA&table=TABLES&limit=1`;
      const first = await request<MetadataPage<MetadataColumn>>(columns);
      expect(first.items).toEqual([
        expect.objectContaining({
          table: "TABLES",
          name: "TABLE_CATALOG",
          position: 1,
        }),
      ]);
      expect(first.nextCursor).toBeTruthy();
      const second = await request<MetadataPage<MetadataColumn>>(
        `${columns}&cursor=${first.nextCursor}`,
      );
      expect(second.items).toEqual([
        expect.objectContaining({
          table: "TABLES",
          name: "TABLE_SCHEMA",
          position: 2,
        }),
      ]);

      const run = await request<QueryRun>(
        "/api/query-runs",
        {
          connectionId: saved.id,
          sql: `SELECT CAST(9007199254740993 AS BIGINT), CAST(12.3400 AS DECIMAL(20,4)),
                     TRUE, CAST(NULL AS INTEGER), 'Привет 😀' || CHAR(10) || 'SQL', X'00FF';`,
        },
        202,
      );
      const finished = await vi.waitFor(
        async () => {
          const current = await request<QueryRun>(`/api/query-runs/${run.id}`);
          expect(current.status).not.toBe("running");
          return current;
        },
        { timeout: 25000, interval: 100 },
      );
      expect(finished.status, finished.error).toBe("completed");
      const page = await request<ResultPage>(
        `/api/result-sets/${finished.resultSetId}/rows`,
      );
      expect(page.rows).toEqual([
        ["9007199254740993", "12.3400", true, null, "Привет 😀\nSQL", "AP8="],
      ]);

      let count = 0;
      const streamed = await executeEngine(
        draft,
        {
          connectionId: saved.id,
          sql: "SELECT X FROM SYSTEM_RANGE(1, 2000) ORDER BY X",
        },
        "h2-stream",
        { timeoutMs: 20000, maxRows: 2000, maxBytes: 1024 * 1024 },
        new AbortController().signal,
        () => {},
        (_, row) => {
          expect(row[0]).toBe(++count);
        },
      );
      expect(count).toBe(2000);
      expect(streamed.columns[0].name).toBe("X");
      expect(streamed.rows).toEqual([]);
      expect(streamed.byteCount).toBeGreaterThan(0);

      // Each invocation has a fresh in-memory H2 database. The primary key also
      // catches an accidental second execution of the same INSERT.
      const write = await executeEngine(
        { ...draft, url: draft.url + ";INIT=CREATE TABLE changes(id INT PRIMARY KEY)" },
        { connectionId: saved.id, sql: "INSERT INTO changes VALUES (1), (2);" },
        "h2-insert",
        { timeoutMs: 20000, maxRows: 100, maxBytes: 1024 },
        new AbortController().signal,
        () => {},
      );
      expect(write.columns).toEqual([{ id: "0", name: "affected_rows", type: "BIGINT" }]);
      expect(write.rows).toEqual([[2]]);

      // The raw H2 exception names the invalid setting. It must not be forwarded.
      const failure = await request(
        "/api/connections/test",
        {
          ...explicit,
          url: draft.url + ";PRIVATE_TEST_SETTING=1",
        },
        400,
      );
      expect(failure).toMatchObject({ code: "JDBC_ERROR" });
      for (const secret of [draft.password, draft.url, "PRIVATE_TEST_SETTING"])
        expect(JSON.stringify(failure)).not.toContain(secret);
    } finally {
      try {
        await server?.close();
      } finally {
        vi.unstubAllEnvs();
        await rm(root, { recursive: true, force: true });
      }
    }
  },
  120000,
);
