import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/server/app.js";
import {
  createResultVisualTable,
  type VisualTableSpec,
} from "../src/shared/visual-table.js";
import { apiEngineFixture } from "./api-engine-fixture.js";
import { DatabaseSync } from "node:sqlite";

const projectRoot = mkdtempSync(join(tmpdir(), "miracle-visual-table-api-"));
const dataDir = join(projectRoot, ".miracle");
let app: FastifyInstance;
let fixture: Awaited<ReturnType<typeof apiEngineFixture>>;
let cookie = "",
  csrf = "";
const first = randomUUID(),
  second = randomUUID();
const table: VisualTableSpec = {
  version: 1,
  columns: [
    { id: "name", name: "Товар", type: "text" },
    { id: "qty", name: "Количество", type: "number", summary: "sum" },
    { id: "price", name: "Цена", type: "number" },
    {
      id: "amount",
      name: "Сумма",
      type: "number",
      formula: "Количество * Цена",
      summary: "sum",
    },
  ],
  rows: [
    { id: first, values: { name: "Блокнот", qty: "12", price: "250" } },
    { id: second, values: { name: "Монитор", qty: "2", price: "18000" } },
  ],
  edits: [{ rowId: first, columnId: "qty", value: "20" }],
};
async function request(method: any, url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    payload,
    headers: {
      host: "127.0.0.1:5178",
      origin: "http://127.0.0.1:5178",
      cookie,
      "x-csrf-token": csrf,
    },
  });
}
async function open() {
  app = await buildApp({
    projectRoot,
    dataDir,
    appOrigin: "http://127.0.0.1:5178",
    serveStatic: false,
  });
  const session = await request("GET", "/api/session");
  cookie = String(session.headers["set-cookie"]).split(";")[0];
  csrf = session.json().csrfToken;
}
beforeAll(async () => {
  fixture = await apiEngineFixture();
  await open();
});
afterAll(async () => {
  await app?.close();
  await fixture?.close();
  rmSync(projectRoot, { recursive: true, force: true });
});

it("requires session and CSRF for visual SQL evaluation", async () => {
  const noSession = await app.inject({
    method: "POST",
    url: "/api/visual-table/evaluate",
    payload: { table },
    headers: { host: "127.0.0.1:5178" },
  });
  expect(noSession.statusCode).toBe(401);
  const noCsrf = await app.inject({
    method: "POST",
    url: "/api/visual-table/evaluate",
    payload: { table },
    headers: { host: "127.0.0.1:5178", cookie },
  });
  expect(noCsrf.statusCode).toBe(403);
});
it("evaluates manual edits and computes totals across pages without saving", async () => {
  const response = await request("POST", "/api/visual-table/evaluate", {
    table,
    limit: 1,
  });
  expect(response.statusCode, response.body).toBe(200);
  const result = response.json();
  expect(result.rows).toHaveLength(1);
  expect(result.rows[0].id).toBe(first);
  expect(Number(result.rows[0].values.amount)).toBe(5000);
  expect(Number(result.summaries.amount)).toBe(41000);
  expect(result.totalRowCount).toBe(2);
  expect(result.sql).toContain("SELECT");
  expect((await request("GET", "/api/boards")).json()).toHaveLength(0);
});
it("explains an invalid column width without returning schema diagnostics", async () => {
  const response = await request("POST", "/api/visual-table/evaluate", {
    table: {
      ...table,
      columns: [
        { ...table.columns[0], width: 144.5 },
        ...table.columns.slice(1),
      ],
    },
  });
  expect(response.statusCode).toBe(400);
  expect(response.json().error).toBe(
    "Ширина столбца должна быть целым числом от 60 до 2000 пикселей.",
  );
});
it("accepts pagination beyond the SQL snapshot limit for added rows", async () => {
  const response = await request("POST", "/api/visual-table/evaluate", {
    table,
    offset: 50500,
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().rows).toEqual([]);
  const beyondLimit = await request("POST", "/api/visual-table/evaluate", {
    table,
    offset: 51001,
  });
  expect(beyondLimit.statusCode).toBe(400);
});
it("persists table definitions and edits through board save and project reopening", async () => {
  const created = await request("POST", "/api/boards", { name: "Расчёты" });
  expect(created.statusCode, created.body).toBe(201);
  const board = created.json();
  const document = {
    schemaVersion: 1,
    edges: [],
    nodes: [
      {
        id: "table-node",
        type: "artifact",
        position: { x: 0, y: 0 },
        width: 760,
        height: 420,
        data: { kind: "table", title: "Продажи", visualTable: table },
      },
    ],
  };
  const saved = await request("PATCH", `/api/boards/${board.id}`, {
    baseRevision: board.revision,
    document,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  await app.close();
  cookie = "";
  csrf = "";
  await open();
  const restored = (await request("GET", `/api/boards/${board.id}`)).json();
  expect(restored.document.nodes[0].data.visualTable).toEqual(table);
  const calculation = await request("POST", "/api/visual-table/evaluate", {
    table: restored.document.nodes[0].data.visualTable,
  });
  expect(calculation.statusCode, calculation.body).toBe(200);
  expect(Number(calculation.json().summaries.amount)).toBe(41000);
});
it("opens a legacy table on the snapshot its edits belong to and preserves it independently", async () => {
  const connection = (
    await request("POST", "/api/connections", {
      name: "Fixture",
      engine: "clickhouse",
      url: fixture.url,
      username: "reader",
      password: "",
      database: "demo",
    })
  ).json();
  const source = {
    connectionId: connection.id,
    sql: "SELECT toUInt64(9007199254740993) AS exact, 1 AS n",
  };
  async function snapshot(sql = source.sql) {
    let run = (
      await request("POST", "/api/query-runs", { ...source, sql })
    ).json();
    for (let i = 0; i < 100 && run.status === "running"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      run = (await request("GET", `/api/query-runs/${run.id}`)).json();
    }
    expect(run.status).toBe("completed");
    return (await request("GET", `/api/result-sets/${run.resultSetId}`)).json();
  }
  const original = await snapshot(),
    refreshed = await snapshot(source.sql + " /* later execution */");
  const visual = createResultVisualTable(original);
  visual.edits.push({
    rowId: `${original.id}:0`,
    columnId: visual.columns[1].id,
    value: "9",
  });
  visual.rows = [
    { id: "manual-extra", values: { [visual.columns[1].id]: "4" } },
  ];
  visual.edits.push({
    rowId: "manual-extra",
    columnId: visual.columns[1].id,
    value: "7",
  });
  const stale = await request("POST", "/api/visual-table/evaluate", {
    resultSetId: refreshed.id,
    table: visual,
  });
  expect(stale.statusCode).toBe(422);
  const good = await request("POST", "/api/visual-table/evaluate", {
    table: visual,
  });
  expect(good.statusCode, good.body).toBe(200);
  expect(good.json().rows.map((row: { id: string }) => row.id)).toEqual([
    `${original.id}:0`,
    "manual-extra",
  ]);
  expect(Number(good.json().rows[1].values[visual.columns[1].id])).toBe(7);
  expect(String(good.json().rows[0].values[visual.columns[0].id])).toMatch(
    /^9007199254740993(?:\.0+)?$/,
  );
  const unchanged = (
    await request("GET", `/api/result-sets/${original.id}/rows`)
  ).json();
  expect(unchanged.rows).toEqual([["9007199254740993", 1]]);
  const created = (
    await request("POST", "/api/boards", { name: "Снимки" })
  ).json();
  const document = {
    schemaVersion: 1,
    edges: [],
    nodes: [
      {
        id: "result-node",
        type: "artifact",
        position: { x: 0, y: 0 },
        data: {
          kind: "result",
          title: "SQL",
          source,
          resultSetId: refreshed.id,
          visualTable: visual,
        },
      },
    ],
  };
  // Seed the persisted shape written by an earlier version while its user
  // was deciding whether to replace the sheet's original snapshot.
  const dbBeforeUpgrade = app.miracle.db;
  document.nodes[0].data.source = refreshed.source;
  dbBeforeUpgrade.query("UPDATE boards SET document=?2 WHERE id=?1", [
    created.id,
    document,
  ]);
  for (const id of [original.id, refreshed.id])
    dbBeforeUpgrade.query(
      "INSERT INTO board_result_refs(board_id,result_set_id) VALUES(?1,?2)",
      [created.id, id],
    );
  const refs = (await request("GET", `/api/boards/${created.id}`)).json();
  expect(refs.document.nodes[0].data.resultSetId).toBe(original.id);
  expect(refs.document.nodes[0].data.source).toEqual(original.source);
  expect(refs.document.nodes[0].data.visualTable.sourceResultSetId).toBe(
    original.id,
  );
  expect(refs.document.nodes[0].data.visualTable.rows).toEqual(visual.rows);
  expect(refs.document.nodes[0].data.visualTable.edits).toEqual(visual.edits);
  const savedQuery = (
    await request("POST", "/api/queries", { ...source, name: "Источник" })
  ).json();
  const editor = (
    await request("POST", "/api/editor-documents", {
      ...source,
      name: "Исходный SQL",
      queryId: savedQuery.id,
      queryRevision: savedQuery.revision,
    })
  ).json();
  for (const [path, state] of [
    ["editor-documents", editor],
    ["queries", savedQuery],
  ] as const) {
    const removed = await request("DELETE", `/api/${path}/${state.id}`, {
      baseRevision: state.revision,
      mutationId: randomUUID(),
    });
    expect(removed.statusCode, removed.body).toBe(200);
  }
  expect(
    (await request("DELETE", `/api/connections/${connection.id}`)).statusCode,
  ).toBe(200);
  expect((await request("GET", `/api/boards/${created.id}`)).json()).toEqual(
    refs,
  );
  // Editing a legacy table persists its canonical source and its local data.
  refs.document.nodes[0].data.title = "Моя таблица";
  const saved = await request("PATCH", `/api/boards/${created.id}`, {
    baseRevision: refs.revision,
    document: refs.document,
  });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(
    dbBeforeUpgrade.query(
      "SELECT result_set_id FROM board_result_refs WHERE board_id=?1",
      [created.id],
    ).rows,
  ).toEqual([{ result_set_id: original.id }]);
  for (const change of [
    { resultSetId: refreshed.id },
    { source: refreshed.source },
    { visualTable: { ...visual, sourceResultSetId: refreshed.id, edits: [] } },
    { kind: "note", visualTable: undefined },
  ]) {
    const modified = structuredClone(refs.document);
    Object.assign(modified.nodes[0].data, change);
    const rejected = await request("PATCH", `/api/boards/${created.id}`, {
      baseRevision: saved.json().revision,
      document: modified,
    });
    expect(rejected.statusCode, rejected.body).toBe(400);
  }
  await app.close();
  const db = new DatabaseSync(join(dataDir, "miracle.sqlite"));
  db.prepare(
    "UPDATE result_sets SET created_at='2000-01-01T00:00:00Z' WHERE id=?",
  ).run(original.id);
  db.close();
  cookie = "";
  csrf = "";
  await open();
  expect(
    (await request("GET", `/api/result-sets/${original.id}`)).statusCode,
  ).toBe(200);
  const reopened = (await request("GET", `/api/boards/${created.id}`)).json();
  const reopenedTable = reopened.document.nodes[0].data.visualTable;
  expect(reopenedTable.rows).toEqual(visual.rows);
  expect(reopenedTable.edits).toEqual(visual.edits);
  const recalculated = await request("POST", "/api/visual-table/evaluate", {
    resultSetId: original.id,
    table: reopenedTable,
  });
  expect(recalculated.statusCode, recalculated.body).toBe(200);
  expect(Number(recalculated.json().rows[1].values[visual.columns[1].id])).toBe(
    7,
  );
});
