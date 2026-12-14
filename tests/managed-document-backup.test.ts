import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { buildApp } from "../src/server/app.js";
import {
  backupWorkspace,
  restoreWorkspace,
} from "../src/server/maintenance.js";

const projects: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
function project() {
  const path = mkdtempSync(join(tmpdir(), "miracle-managed-backup-"));
  projects.push(path);
  return path;
}
async function start(
  projectRoot: string,
  dataDir = join(projectRoot, ".miracle"),
) {
  const host = "127.0.0.1:5182";
  const origin = "http://" + host;
  const app = await buildApp({
    projectRoot,
    dataDir,
    appOrigin: origin,
    serveStatic: false,
  });
  apps.push(app);
  const session = await app.inject({ url: "/api/session", headers: { host } });
  const headers = {
    host,
    origin,
    cookie: String(session.headers["set-cookie"]).split(";")[0],
    "x-csrf-token": session.json().csrfToken,
  };
  async function request(
    method: "GET" | "POST",
    url: string,
    payload?: Record<string, unknown>,
  ) {
    const response = await app.inject({ method, url, headers, payload });
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response.json();
  }
  return { app, request };
}
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const path of projects.splice(0))
    rmSync(path, { recursive: true, force: true });
});

it.each([10, 11])(
  "recovers offline native edits from schema %i and preserves colliding destination files with custom storage",
  async (version) => {
    const source = project(),
      sourceData = join(project(), "storage");
    const { app, request } = await start(source, sourceData);
    const connectionId = (await request("GET", "/api/connections"))[0].id;
    const sql = await request("POST", "/api/queries", {
      name: "Costs",
      connectionId,
      sql: "select 1",
    });
    const board = await request("POST", "/api/boards", { name: "Plan" });
    const unchanged = await request("POST", "/api/queries", {
      name: "Sales",
      connectionId,
      sql: "select 42",
    });
    await app.close();
    if (version === 10) {
      const historical = new DatabaseSync(join(sourceData, "miracle.sqlite"));
      try {
        historical.exec(`ALTER TABLE connections DROP COLUMN jdbc_options_encrypted;
        DROP TRIGGER IF EXISTS clear_connection_metadata;
        DROP TABLE connection_metadata_pages;
        DROP TABLE markdown_result_refs;
        PRAGMA user_version=10;`);
      } finally {
        historical.close();
      }
    }
    const sqlPath = "queries/Costs.sql",
      boardPath = "boards/Plan.board.json",
      salesPath = "queries/Sales.sql";
    const nativeSql = "-- внешний редактор\r\nselect 12\r\n";
    const nativeBoard =
      JSON.stringify(
        {
          ...board.document,
          viewport: { x: 12, y: 15, zoom: 1 },
          externalMetadata: { label: "kept" },
        },
        null,
        4,
      ) + "\n";
    writeFileSync(join(source, sqlPath), nativeSql);
    writeFileSync(join(source, boardPath), nativeBoard);
    const backup = join(project(), "backup");
    await backupWorkspace(sourceData, backup, source);
    // A later disk edit must not change the backup.
    writeFileSync(join(source, sqlPath), "select 99");
    const target = project();
    mkdirSync(join(target, "queries"));
    mkdirSync(join(target, "boards"));
    for (const path of [sqlPath, boardPath, salesPath])
      writeFileSync(join(target, path), "Existing " + path);
    const targetData = join(project(), "restored");
    await restoreWorkspace(backup, targetData);
    const restored = await start(target, targetData);
    expect((await restored.request("GET", "/api/queries/" + sql.id)).sql).toBe(
      nativeSql,
    );
    expect(
      (await restored.request("GET", "/api/queries/" + unchanged.id)).sql,
    ).toBe("select 42");
    expect(
      (await restored.request("GET", "/api/boards/" + board.id)).document
        .viewport,
    ).toEqual({ x: 12, y: 15, zoom: 1 });
    for (const path of [sqlPath, boardPath, salesPath])
      expect(readFileSync(join(target, path), "utf8")).toBe("Existing " + path);
    for (const [id, expected] of [
      [sql.id, nativeSql],
      [board.id, nativeBoard],
      [unchanged.id, "select 42"],
    ]) {
      const path = restored.app.miracle.db.query(
        "SELECT path FROM project_documents WHERE id=?1",
        [id],
      ).rows[0].path;
      expect(readFileSync(join(target, path), "utf8")).toBe(expected);
    }
    expect(
      restored.app.miracle.db.query(
        "SELECT name FROM sqlite_schema WHERE name='project_document_restore'",
      ).rowCount,
    ).toBe(0);
  },
);

it("restores SQL beside custom SQLite storage occupying the original query directory", async () => {
  const source = project();
  const created = await start(source);
  const connectionId = (await created.request("GET", "/api/connections"))[0].id;
  const sql = await created.request("POST", "/api/queries", {
    name: "Test",
    connectionId,
    sql: "select 72",
  });
  const workspaceId = created.app.miracle.db.query(
    "SELECT value FROM app_settings WHERE key='workspace_id'",
  ).rows[0].value;
  await created.app.close();
  const backup = join(project(), "backup");
  await backupWorkspace(join(source, ".miracle"), backup, source);
  const target = project(),
    dataDir = join(target, "queries");
  await restoreWorkspace(backup, dataDir);
  const restored = await start(target, dataDir);
  const folders = await restored.request(
    "GET",
    "/api/project/document-folders",
  );
  expect(folders.query).toBe("queries (2)");
  expect((await restored.request("GET", "/api/queries/" + sql.id)).sql).toBe(
    "select 72",
  );
  expect(readFileSync(join(target, folders.query, "Test.sql"), "utf8")).toBe(
    "select 72",
  );
  expect(
    restored.app.miracle.db.query(
      "SELECT value FROM app_settings WHERE key='workspace_id'",
    ).rows[0].value,
  ).toBe(workspaceId);
  expect(
    readFileSync(join(dataDir, "miracle.sqlite")).subarray(0, 15).toString(),
  ).toBe("SQLite format 3");
  await restored.app.close();
  const reopened = await start(target, dataDir);
  expect(
    (
      await reopened.request(
        "GET",
        "/api/project/document?path=queries%20(2)%2FTest.sql",
      )
    ).document.id,
  ).toBe(sql.id);
});
