import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../src/server/app.js";
import { refreshedSqlCard } from "../src/server/board-sql-source.js";
import type { BoardNode } from "../src/shared/types.js";
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb.js";
import { createResultVisualTable } from "../src/shared/visual-table.js";
import { createTableSpec } from "../src/shared/tableModel.js";

it.each(["table", "grid"])("guards secondary %s sort keys on refresh of a linked SQL result", kind => {
  const columns = [
    { id: "a", name: "City", type: "String" },
    { id: "b", name: "Revenue", type: "Int64" },
  ];
  const source = { sql: "select city, revenue", connectionId: LOCAL_DUCKDB_ID };
  const owner: BoardNode = {
    id: "owner", type: "artifact", position: { x: 0, y: 0 },
    data: { kind: "result", title: "", resultSetId: randomUUID(), source },
  };
  const table = createTableSpec(columns);
  const link: BoardNode = {
    id: "link", type: "artifact", position: { x: 300, y: 0 },
    data: { kind: "table", title: "", linkedTableId: owner.id, linkedView: kind === "table"
      ? { table: { ...table, sort: { column: "a", direction: "asc", thenBy: [{ column: "b", direction: "desc" }] } } }
      : { table, grid: { sort: { columnId: "a", direction: "asc", thenBy: [{ columnId: "b", direction: "desc" }] } } },
    },
  };
  const document = { schemaVersion: 1 as const, nodes: [owner, link], edges: [] };
  const result = { id: randomUUID(), source, columns, rowCount: 2, byteCount: 128 };
  expect(refreshedSqlCard(document, owner, columns, result).data.resultSetId).toBe(result.id);
  expect(() => refreshedSqlCard(document, owner, columns, {
    ...result, columns: [columns[0], { ...columns[1], name: "Quantity" }],
  })).toThrow(/Состав столбцов изменился/);
});

it("guards an independent column used only by the data labels of a linked chart", () => {
  const columns = [
    { id: "city", name: "City", type: "String" },
    { id: "price", name: "Price", type: "Int64" },
    { id: "region", name: "Region", type: "String" },
  ];
  const source = { sql: "select city, price, region", connectionId: LOCAL_DUCKDB_ID };
  const owner: BoardNode = {
    id: "owner", type: "artifact", position: { x: 0, y: 0 },
    data: { kind: "result", title: "", resultSetId: randomUUID(), source },
  };
  const link: BoardNode = {
    id: "link", type: "artifact", position: { x: 300, y: 0 },
    data: { kind: "table", title: "", linkedTableId: owner.id, view: "chart",
      chart: { kind: "bar", legend: false, x: "city", y: ["price"], labelColumn: "region" } },
  };
  const document = { schemaVersion: 1 as const, nodes: [owner, link], edges: [] };
  expect(() => refreshedSqlCard(document, owner, columns, {
    id: randomUUID(), source, columns: columns.slice(0, 2), rowCount: 2, byteCount: 128,
  })).toThrow(/Состав столбцов изменился/);
});

it("protects the denominator of a calculated metric from SQL column ID reuse", () => {
  const columns = [
    { id: "x", name: "City", type: "String" },
    { id: "a", name: "Revenue", type: "Float64" },
    { id: "b", name: "Orders", type: "UInt64" },
    { id: "c", name: "Other", type: "UInt64" },
  ];
  const source = { sql: "select city, revenue, orders, other", connectionId: LOCAL_DUCKDB_ID };
  const owner: BoardNode = {
    id: "owner", type: "artifact", position: { x: 0, y: 0 },
    data: { kind: "result", title: "", resultSetId: randomUUID(), source, view: "chart",
      chart: { kind: "bar", legend: false, x: "x", y: ["calc:ticket"], analysis: {
        formulas: { "calc:ticket": { name: "Ticket", expression: "sum(Revenue) / sum(@[b])" } },
      } },
    },
  };
  const document = { schemaVersion: 1 as const, nodes: [owner], edges: [] };
  const refresh = (id: string) => refreshedSqlCard(document, owner, columns, {
    id: randomUUID(), source, rowCount: 2, byteCount: 128,
    columns: columns.map(c => c.id === id ? { ...c, name: "Replacement" } : c),
  });
  expect(() => refresh("b")).toThrow(/Состав столбцов изменился/);
  expect(() => refresh("c")).not.toThrow();
});

it("refreshes only the addressed card, preserving formulas, editor drafts and other copies", async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), "miracle-board-source-"));
  const host = "127.0.0.1:5178", origin = `http://${host}`;
  const app = await buildApp({ projectRoot, dataDir: join(projectRoot, ".miracle"), serveStatic: false, appOrigin: origin });
  try {
    const session = await app.inject({ url: "/api/session", headers: { host } });
    const headers = {
      host, origin, cookie: String(session.headers["set-cookie"]).split(";")[0],
      "x-csrf-token": session.json().csrfToken,
    };
    const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
    const run = async (sql: string) => {
      const started = await post("/api/query-runs", { sql, connectionId: LOCAL_DUCKDB_ID });
      expect(started.statusCode, started.body).toBe(202);
      const runId = started.json().id;
      await expect.poll(async () => {
        const state = await app.inject({ url: `/api/query-runs/${runId}`, headers });
        return state.json().status;
      }, { timeout: 5000 }).toBe("completed");
      const { resultSetId } = (await app.inject({ url: `/api/query-runs/${runId}`, headers })).json();
      const result = await app.inject({ url: `/api/result-sets/${resultSetId}`, headers });
      return { result: result.json(), runId };
    };
    const original = await run("SELECT 10 AS dau");
    const grid = createResultVisualTable(original.result);
    grid.columns.push({ id: "more", name: "more", type: "number", formula: "[dau] * 2" });
    const card = (id: string) => ({
      id, type: "artifact", position: { x: 10, y: 30 },
      data: { kind: "result", title: "DAU", view: "table", resultSetId: original.result.id,
        source: original.result.source, visualTable: grid },
    });
    const plain = (id: string) => {
      const base = card(id);
      const { visualTable, ...data } = base.data;
      return { ...base, data };
    };
    const edited = card("edited");
    const column = original.result.columns[0].id;
    edited.data.visualTable = {
      ...grid, edits: [{ rowId: original.result.id + ":0", columnId: column, value: 15 }],
    };
    const filtered = plain("filtered");
    const nodes = [
      card("a"), card("b"), edited, plain("plain"), plain("linked"),
      { ...filtered, data: { ...filtered.data, table: {
        ...createTableSpec(original.result.columns), filters: [{ column, op: "gt", value: "2" }],
      } } },
      { id: "chart", type: "artifact", position: { x: 10, y: 30 }, data: {
        kind: "table", title: "DAU", view: "chart", linkedTableId: "linked",
        chart: { kind: "bar", x: column, y: [column], legend: false },
      } },
      plain("paged"),
      plain("view-owner"),
      { id: "local-view", type: "artifact", position: { x: 120, y: 80 }, data: {
        kind: "table", title: "DAU", view: "table", linkedTableId: "view-owner",
        linkedView: { table: { ...createTableSpec(original.result.columns),
          filters: [{ column, op: "gt", value: "2" }] } },
      } },
    ];
    const board = await post("/api/boards", {
      name: "Report", document: { schemaVersion: 1, nodes, edges: [] },
    });
    expect(board.statusCode, board.body).toBe(201);
    const boardId = board.json().id;
    const target = { kind: "board", boardId, nodeId: "a", resultSetId: original.result.id };
    const editor = await post("/api/editor-documents", {
      id: randomUUID(), ...original.result.source, name: "DAU", boardSource: target,
    });
    expect(editor.statusCode, editor.body).toBe(201);
    expect(editor.json().boardSource).toEqual(target);
    expect(editor.json().projectPath).toBeUndefined();
    expect(app.miracle.db.query("SELECT id FROM queries").rowCount).toBe(0);
    const updated = await run("SELECT 25 AS dau");
    const refresh = (runId: string, nodeId = "a", previousResultSetId = original.result.id) => post(`/api/boards/${boardId}/sql-result`, {
      nodeId, previousResultSetId, runId,
    });
    expect((await refresh(randomUUID())).statusCode).toBe(409);
    expect((await refresh(updated.runId, "edited")).statusCode).toBe(409);
    const renamed = await run("SELECT 25 AS orders");
    for (const id of ["a", "linked", "filtered", "view-owner"]) {
      const blocked = await refresh(renamed.runId, id);
      expect(blocked.statusCode, id + " " + blocked.body).toBe(409);
    }
    const response = await refresh(updated.runId);
    expect(response.statusCode, response.body).toBe(200);
    expect((await refresh(updated.runId)).statusCode).toBe(200);
    expect((await refresh(original.runId)).statusCode).toBe(409);
    const saved = (await app.inject({ url: `/api/boards/${boardId}`, headers })).json();
    expect(saved.revision).toBe(board.json().revision + 1);
    expect(saved.document.nodes[0].data).toMatchObject({
      resultSetId: updated.result.id, source: updated.result.source,
      visualTable: { ...grid, sourceResultSetId: updated.result.id },
    });
    expect(saved.document.nodes.slice(1)).toEqual(board.json().document.nodes.slice(1));
    expect((await refresh(renamed.runId, "plain")).statusCode).toBe(200);
    const next = await run("SELECT 50 AS dau, 10 AS orders");
    expect((await refresh(next.runId, "a", updated.result.id)).statusCode).toBe(200);
    expect((await refresh(next.runId, "linked")).statusCode).toBe(200);
    expect((await refresh(next.runId, "filtered")).statusCode).toBe(200);
    const latest = (await app.inject({ url: `/api/boards/${boardId}`, headers })).json();
    const [formula, , override, simple, linked, withFilter, chart] = latest.document.nodes;
    expect(formula.data.resultSetId).toBe(next.result.id);
    expect(formula.data.visualTable.columns).toMatchObject([
      { name: "dau" }, { name: "more", formula: "[dau] * 2" }, { name: "orders" },
    ]);
    expect(simple.data.source.sql).toBe("SELECT 25 AS orders");
    expect(override.data.visualTable.edits).toEqual(edited.data.visualTable.edits);
    expect(linked.data.resultSetId).toBe(next.result.id);
    expect(withFilter.data.table.filters).toEqual([{ column, op: "gt", value: "2" }]);
    expect(chart.data.chart).toEqual(board.json().document.nodes[6].data.chart);

    // A paged snapshot can show a result that exceeds the full-table limit.
    // A filtered snapshot must keep its previous, still readable version.
    const large = await run("SELECT 51 AS dau, 11 AS orders");
    app.miracle.db.query("UPDATE result_sets SET byte_count=?2 WHERE id=?1", [
      large.result.id, 20 * 1024 * 1024 + 1,
    ]);
    const tooLarge = await refresh(large.runId, "filtered", next.result.id);
    expect(tooLarge.statusCode, tooLarge.body).toBe(422);
    expect((await refresh(large.runId, "view-owner")).statusCode).toBe(422);
    expect((await app.inject({ url: `/api/boards/${boardId}`, headers })).json().revision)
      .toBe(latest.revision);
    expect((await refresh(large.runId, "paged")).statusCode).toBe(200);
  } finally {
    await app.close();
    rmSync(projectRoot, { recursive: true, force: true });
  }
}, 15000);
