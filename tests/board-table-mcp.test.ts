import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { afterEach, beforeEach, expect, it } from "vitest";
import { searchTools } from "../src/server/agents/tool-search";
import { createLinkedCharts } from "../src/server/agents/board-charts";
import { chartGuide } from "../src/server/chart-guide";
import { miracleTools } from "../src/server/agents/tools";
import { patchBoardTable, previewBoardTable, tableGuide } from "../src/server/board-agent";
import { formatBoardTable } from "../src/server/board-table-patch";
import { Database, migrate } from "../src/server/db";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import { tableSourceSchema } from "../src/shared/tableModel";
import { resolveBoardSqlTable } from "../src/shared/board-table-layout";

let root: string, db: Database, store: ProjectStore, ops: WorkspaceOperations;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "miracle-table-mcp-"));
  db = new Database(join(root, ".miracle"));
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root, dataDir: db.dataDir, workspaceId: randomUUID(), instanceId: randomUUID(),
  });
  ops = new WorkspaceOperations(store, async () => {});
});
afterEach(() => {
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const noSql = {
  result: async () => { throw Error("Unexpected SQL metadata read"); },
  rows: async () => { throw Error("Unexpected SQL read"); },
};
const node = tableGuide.example.node;
const moves = tableGuide.formatting.exampleChanges.moveRows;
const example = () => ops.createBoard({
  name: "Sales", document: { schemaVersion: 1, nodes: [node], edges: [] },
});
const request = ({ id, revision }: { id: string; revision: number }, changes: object) => ({
  id, nodeId: node.id, baseRevision: revision, mutationId: randomUUID(), ...changes,
});

it("advertises scroll control, validates nullable fields and resets the manual sheet without rewriting cells", async () => {
  const found = searchTools(miracleTools, { query: "board_table_patch", schema: true });
  if (!("inputSchema" in found) || !found.inputSchema) throw Error("Missing table tool");
  expect(Buffer.byteLength(JSON.stringify(found))).toBeLessThan(8192);
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(found.inputSchema);
  const board = example();
  for (const change of [
    { scrollable: "false" }, { columns: [{ id: "orders", width: 47 }] },
    { columns: [{ id: "orders", formula: 1 }] }, { columns: [{ id: "orders", align: "bad" }] },
  ]) {
    const invalid = request(board, change);
    expect(validate(invalid)).toBe(false);
    await expect(patchBoardTable(ops, noSql, invalid)).rejects.toThrow();
  }
  let latest = { id: board.id, revision: board.revision };
  for (const scrollable of [true, false, null]) {
    const input = request(latest, { scrollable, columns: [{ id: "orders", width: null }] });
    expect(validate(input)).toBe(true);
    latest = await patchBoardTable(ops, noSql, input);
    const sheet = ops.board(board.id).document.nodes[0].data.visualTable!;
    expect(sheet.scrollable).toBe(scrollable ?? undefined);
    expect(sheet.rows).toEqual(node.data.visualTable.rows);
  }
});

it.each([
  { pivot: { row: "visits", column: "region", value: "orders", aggregate: "sum" } },
  { reshape: { kind: "pivot", rows: ["visits"], column: "region", value: "orders" } },
  { reshape: { kind: "melt", columns: ["orders", "visits"] } },
])("formats generated columns by preview ID without editing their source — %j", async transform => {
  const board = example();
  const changed = await patchBoardTable(ops, noSql, request(board, transform));
  const preview = await previewBoardTable(ops, noSql, {
    id: board.id, nodeId: node.id, revision: changed.revision, columnOffset: 1,
  });
  if (!("rows" in preview)) throw Error("missing projected rows");
  const id = preview.result.columns.at(-1)!.id;
  expect(node.data.visualTable.columns.some(c => c.id === id)).toBe(false);
  const options = {
    id, display: "color-background", thresholds: [{ op: "lt", value: "75", color: "#518DF2" }],
    width: 144, hidden: true,
  };
  const input = request(changed, { columns: [options], order: [id], scrollable: false });
  const saved = await patchBoardTable(ops, noSql, input);
  expect(await patchBoardTable(ops, noSql, input)).toEqual(saved);
  const restored = await patchBoardTable(ops, noSql, request(saved, { columns: [{ id, hidden: false }] }));
  const current = ops.board(board.id);
  const data = current.document.nodes[0].data;
  expect(data.table?.order?.[0]).toBe(id);
  expect(data.table?.scrollable).toBe(false);
  expect(data.visualTable?.scrollable).toBeUndefined();
  expect(data.visualTable?.columns).toEqual(node.data.visualTable.columns);
  expect(data.table?.columns?.[id]).toEqual({
    display: options.display, thresholds: options.thresholds, width: 144, hidden: false,
  });
  await expect(patchBoardTable(ops, noSql, request(restored, {
    order: [id, id + "missing"], columns: [{ id, width: 180 }],
  }))).rejects.toThrow("preview_board_table");
  expect(ops.board(board.id)).toEqual(current);
  for (const bad of [{ id: id + "missing", width: 88 }, { id, type: "text" }, { id, formula: null }]) {
    await expect(patchBoardTable(ops, noSql, request(restored, {
      columns: [{ id, width: 180 }, bad],
    }))).rejects.toThrow();
    expect(ops.board(board.id)).toEqual(current);
  }
});

it("executes the mixed chart recipe against the guide sheet with no source edits", async () => {
  const board = example();
  const chart = chartGuide.linked.composed;
  const result = await createLinkedCharts(ops, noSql, {
    id: board.id, sourceId: node.id, baseRevision: board.revision, mutationId: randomUUID(),
    charts: [{ id: "combined", title: "Orders", x: 80, y: 340, width: 640, height: 320, chart }],
  });
  expect(result.charts[0]).toMatchObject({ rows: 2, checkedRows: 2, warnings: [], chart });
  const [source, linked] = ops.board(board.id).document.nodes;
  expect(source).toEqual(board.document.nodes[0]);
  expect(linked.data).toMatchObject({ linkedTableId: node.id, chart });
});

it("publishes a bounded schema and a runnable style example with stable row and column IDs", async () => {
  const found = searchTools(miracleTools, { query: "board_table_format", schema: true });
  if (!("inputSchema" in found) || !found.inputSchema) throw Error("Missing table tool");
  expect(found.via).toBe("call_tool");
  expect(Buffer.byteLength(JSON.stringify(found))).toBeLessThan(8192);
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(found.inputSchema);
  const board = example();
  const target = { id: board.id, nodeId: node.id };
  const changes = request(board, tableGuide.formatting.exampleChanges);
  expect(validate(changes)).toBe(true);
  expect(validate(request(board, {}))).toBe(false);
  for (const style of [{}, { fontSize: 145 }, { textColor: "#abc" }, { verticalAlign: "center" }, { typo: true }]) {
    const patch = request(board, { formatting: [{ target: { kind: "header" }, style }] });
    expect(validate(patch)).toBe(false);
    await expect(formatBoardTable(ops, noSql, patch)).rejects.toThrow();
  }
  const saved = await formatBoardTable(ops, noSql, changes);
  expect(await formatBoardTable(ops, noSql, changes)).toEqual(saved);
  const data = ops.board(board.id).document.nodes[0].data;
  expect(data.visualTable).toMatchObject({ ...node.data.visualTable, rowOrder: ["r2", "r1"] });
  expect(data.visualTable?.formatting).toHaveLength(5);
  expect(data.table?.wrap).toBe(true);
  const input = { ...target, revision: saved.revision, format: "styles", limit: 1 };
  const style = tableGuide.formatting.exampleChanges.formatting[0].style;
  expect(await previewBoardTable(ops, noSql, input)).toMatchObject({
    header: [{}, {}, {}, { italic: true }],
    rows: [[{}, style, style, {}]],
    offset: 0, nextOffset: 1, result: { rowIds: ["r2"] },
  });
  expect(await previewBoardTable(ops, noSql, { ...input, offset: 1, columnOffset: 2 })).toMatchObject({
    header: [{}, { italic: true }], rows: [[style, {}]], offset: 1, nextOffset: null,
    result: { rowIds: ["r1"] },
  });
  expect(await previewBoardTable(ops, noSql, { ...target, format: "display" })).toMatchObject({
    rows: [["South", "50", "500", "10.0%"], ["North", "120", "1k", "12.0%"]],
  });
  await expect(formatBoardTable(ops, noSql, request(board, { wrap: false })))
    .rejects.toMatchObject({ code: "REVISION_CONFLICT" });
});

it("preserves complete editable column IDs sharing a 128-character prefix across style pages", async () => {
  const first = "x".repeat(128), second = first + "y".repeat(72);
  const visualTable = {
    version: 1, edits: [],
    columns: [first, second].map((id, i) => ({ id, name: "Field " + i, type: "text" })),
    rows: [{ id: "r1", values: { [first]: "A", [second]: "B" } }],
  };
  const board = ops.createBoard({
    name: "IDs", document: {
      schemaVersion: 1, nodes: [{ ...node, data: { kind: "table", title: "", view: "table", visualTable } }], edges: [],
    },
  });
  const target = { id: board.id, nodeId: node.id };
  const page = await previewBoardTable(ops, noSql, { ...target, revision: board.revision, columnOffset: 1 });
  if (!("rows" in page)) throw Error("Missing table page");
  expect(page.truncatedColumns).toEqual([]);
  expect(page.result.columns[0].id).toBe(second);
  await formatBoardTable(ops, noSql, request(board, {
    formatting: [{ target: { kind: "column", columnId: page.result.columns[0].id }, style: { bold: true } }],
  }));
  expect(await previewBoardTable(ops, noSql, { ...target, format: "styles" })).toMatchObject({
    result: { columns: [{ id: first }, { id: second }] }, rows: [[{}, { bold: true }]],
  });
});

it.each([true, false])("keeps the rest of a manual sheet intact across style and row edits (layout: %s)", async (layout) => {
  const { table, ...data } = node.data;
  const board = ops.createBoard({
    name: "Manual", document: {
      schemaVersion: 1, nodes: [{ ...node, data: layout ? { ...data, table } : data }], edges: [],
    },
  });
  const read = () => ops.board(board.id).document.nodes[0].data;
  const before = read();
  const formatting = [{ target: { kind: "headerCell", columnId: "orders" }, style: { italic: true } }];
  const styled = await formatBoardTable(ops, noSql, request(board, { formatting }));
  const expected = { ...before, visualTable: { ...before.visualTable, formatting } };
  expect(read()).toStrictEqual(expected);
  const moved = await formatBoardTable(ops, noSql, request(styled, { moveRows: moves }));
  expect(read()).toStrictEqual({ ...expected, visualTable: { ...expected.visualTable, rowOrder: ["r2", "r1"] } });
  const reset = await formatBoardTable(ops, noSql, request(moved, { resetRowOrder: true }));
  expect(read()).toStrictEqual(expected);
  await formatBoardTable(ops, noSql, request(reset, { formatting: [{ target: formatting[0].target, style: null }] }));
  expect(read()).toStrictEqual(before);
});

it("saves all sort priorities from a table patch and previews ties in secondary order", async () => {
  const board = example();
  const saved = await patchBoardTable(ops, noSql, request(board, {
    cells: [{ rowId: "r2", columnId: "region", value: "North" }],
    sort: { column: "region", direction: "asc", thenBy: [{ column: "orders", direction: "asc" }] },
  }));
  expect(ops.board(board.id).document.nodes[0].data.visualTable?.sort).toEqual({
    columnId: "region", direction: "asc", thenBy: [{ columnId: "orders", direction: "asc" }],
  });
  expect(await previewBoardTable(ops, noSql, {
    id: board.id, nodeId: node.id, revision: saved.revision, limit: 2,
  })).toMatchObject({ result: { rowIds: ["r2", "r1"] } });
});

it("clears the active sort during a row move without creating a layout", async () => {
  const { table: _table, visualTable, ...data } = node.data;
  const sorted = { ...visualTable, sort: { columnId: "orders", direction: "desc" } };
  const board = ops.createBoard({
    name: "Sorted", document: {
      schemaVersion: 1, nodes: [{ ...node, data: { ...data, visualTable: sorted } }], edges: [],
    },
  });
  const moved = await formatBoardTable(ops, noSql, request(board, { moveRows: moves, sort: null }));
  await formatBoardTable(ops, noSql, request(moved, { resetRowOrder: true }));
  expect(ops.board(board.id).document.nodes[0].data).toStrictEqual({ ...data, visualTable });
});

it.each(["order", "visibleColumns"])("keeps unlisted SQL columns in their previous %s sequence across grid activation", async (field) => {
  const resultSetId = randomUUID();
  const source = { connectionId: randomUUID(), sql: "SELECT 1 AS a, 2 AS b, 3 AS c" };
  const columns = ["a", "b", "c"].map(id => ({ id, name: id, type: "Int32" }));
  const services = {
    result: async () => ({ id: resultSetId, columns, source, rowCount: 1, byteCount: 12, createdAt: new Date().toISOString() }),
    rows: async () => [[1, 2, 3]],
  };
  db.query("INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
    [resultSetId, columns, 1, 12, source]);
  const order = ["c", "b", "a"];
  const projection = field === "order"
    ? { table: { version: 1, sourceSchema: tableSourceSchema(columns), order } }
    : { visibleColumns: order };
  const sql = { ...node, data: { kind: "result", title: "", view: "table", ...projection, source, resultSetId } };
  const board = ops.createBoard({
    name: "Order", document: { schemaVersion: 1, nodes: [sql], edges: [] },
  });
  const preview = () => previewBoardTable(ops, services, { id: board.id, nodeId: node.id });
  const saved = await formatBoardTable(ops, services, request(board, { order: ["b"] }));
  expect(ops.board(board.id).document.nodes[0].data.visualTable).toBeUndefined();
  expect(await preview()).toMatchObject({ rows: [[2, 3, 1]] });
  const reordered = await patchBoardTable(ops, services, request(saved, { order: ["c"], scrollable: false }));
  const snapshot = ops.board(board.id).document.nodes[0].data;
  expect(snapshot.visualTable).toBeUndefined();
  expect(resolveBoardSqlTable(await services.result(), undefined, snapshot.table)?.scrollable).toBe(false);
  expect(await preview()).toMatchObject({ rows: [[3, 2, 1]] });
  await formatBoardTable(ops, services, request(reordered, {
    order: ["a"], formatting: [{ target: { kind: "header" }, style: { bold: true } }],
  }));
  expect(ops.board(board.id).document.nodes[0].data).toMatchObject({
    visualTableEnabled: true, visualTable: { scrollable: false, sourceResultSetId: resultSetId },
  });
  expect(await preview()).toMatchObject({ rows: [["1", "3", "2"]] });
});

it("combines axes, clears one property or all local overrides, and moves columns while sorted", async () => {
  const board = example();
  const cell = { kind: "cell", rowId: "r1", columnId: "orders" };
  const column = { kind: "column", columnId: cell.columnId };
  const preview = () => previewBoardTable(ops, noSql, {
    id: board.id, nodeId: node.id, format: "styles", limit: 1, columnLimit: 1,
  });
  const sorted = await patchBoardTable(ops, noSql, request(board, {
    sort: { column: "orders", direction: "desc" },
  }));
  await expect(formatBoardTable(ops, noSql, request(sorted, { moveRows: moves })))
    .rejects.toMatchObject({ code: "BOARD_TABLE_INVALID" });
  const saved = await formatBoardTable(ops, noSql, request(sorted, {
    order: ["orders", "region"], tableFillHeight: false,
    formatting: [
      { target: cell, style: { background: "#ABCDEF", bold: false, italic: true } },
      { target: { kind: "header" }, style: { fontFamily: "onest", underline: true } },
      { target: { kind: "row", rowId: "r1" }, style: { bold: true, fontSize: 20 } },
      { target: column, style: { fontSize: 18, verticalAlign: "middle", textColor: "#012345" } },
      { target: cell, style: { background: null } },
    ],
  }));
  const common = { fontSize: 18, verticalAlign: "middle", textColor: "#012345" };
  const first = await preview();
  if (!("rows" in first) || !("header" in first) || !("sourceSchema" in first.result))
    throw Error("Missing styles or schema");
  expect(ops.board(board.id).document.nodes[0].data.table?.sourceSchema).toEqual(first.result.sourceSchema);
  expect(first.header).toEqual([{ fontFamily: "onest", underline: true, ...common }]);
  expect(first.rows).toEqual([[{ ...common, bold: false, italic: true }]]);
  const reset = await formatBoardTable(ops, noSql, request(saved, {
    formatting: [{ target: cell, style: null }],
  }));
  const second = await preview();
  if (!("rows" in second)) throw Error("Missing styles");
  expect(second.rows).toEqual([[{ ...common, bold: true }]]);
  const moved = await formatBoardTable(ops, noSql, request(reset, { sort: null, moveRows: moves }));
  expect(await preview()).toMatchObject({ result: { rowIds: ["r2"] } });
  const restored = await formatBoardTable(ops, noSql, request(moved, { resetRowOrder: true }));
  expect(await preview()).toMatchObject({ result: { rowIds: ["r1"] } });
  const reordered = await formatBoardTable(ops, noSql, request(restored, { moveRows: moves }));
  await patchBoardTable(ops, noSql, request(reordered, { sort: { column: "region", direction: "asc" } }));
  const { data } = ops.board(board.id).document.nodes[0];
  expect(data.visualTable?.rowOrder).toBeUndefined();
  expect(data.visualTable?.columns[0].id).toBe("orders");
  expect(data.tableFillHeight).toBe(false);
});

it("keeps dense style pages within the wire budget without clipping headers or losing the row stride", async () => {
  const sheet = node.data.visualTable;
  const visualTable = {
    ...sheet,
    rows: Array.from({ length: 33 }, (_, i) => ({ id: "row" + i, values: { orders: i, visits: 100 } })),
  };
  const board = ops.createBoard({
    name: "Dense", document: {
      schemaVersion: 1, nodes: [{ ...node, data: { ...node.data, visualTable } }], edges: [],
    },
  });
  const style = { fontFamily: "onest", bold: true, fontSize: 22, textColor: "#012345", verticalAlign: "middle" };
  const saved = await formatBoardTable(ops, noSql, request(board, {
    formatting: sheet.columns.map(({ id }) => ({ target: { kind: "column", columnId: id }, style })),
  }));
  const input = { id: board.id, nodeId: node.id, revision: saved.revision, format: "styles", limit: 32 };
  const ids = [];
  for (;;) {
    const page = await previewBoardTable(ops, noSql, { ...input, columnOffset: ids.length });
    if (!("rows" in page) || !("header" in page)) throw Error("Missing styles");
    expect(Buffer.byteLength(JSON.stringify(JSON.stringify(page)))).toBeLessThan(8192);
    expect(page.nextOffset).toBe(32);
    expect(page.truncatedCells).toEqual([]);
    expect(page.header).toEqual(page.result.columns.map(() => style));
    expect(page.rows).toEqual(Array(32).fill(page.header));
    ids.push(...page.result.columns.map(column => column.id));
    if (page.nextColumnOffset === null) break;
    expect(page.nextColumnOffset).toBe(ids.length);
  }
  expect(ids).toEqual(sheet.columns.map(column => column.id));
  expect(await previewBoardTable(ops, noSql, { ...input, offset: 32 })).toMatchObject({
    result: { rowIds: ["row32"] }, header: ids.map(() => style), rows: [ids.map(() => style)], nextOffset: null,
  });
});

it("rejects stale targets atomically and respects links and board-node claims", async () => {
  const link = { ...node, id: "linked", data: { kind: "table", title: "", view: "table", linkedTableId: node.id } };
  const board = ops.createBoard({
    name: "Sales", document: { schemaVersion: 1, nodes: [node, link], edges: [] },
  });
  const range = { kind: "range", rowIds: ["r1", "r2"], columnIds: ["orders"] };
  for (const target of [
    { ...range, columnIds: ["orders", "missing"] },
    { ...range, rowIds: ["r1", "missing"] },
    { kind: "headerCell", columnId: "missing" },
  ]) {
    await expect(formatBoardTable(ops, noSql, request(board, {
      moveRows: moves, formatting: [{ target, style: { bold: true } }],
    }))).rejects.toMatchObject({ code: "BOARD_TABLE_INVALID" });
  }
  const patch = request(board, tableGuide.formatting.exampleChanges);
  await expect(formatBoardTable(ops, noSql, { ...patch, nodeId: link.id }))
    .rejects.toMatchObject({ code: "BOARD_TABLE_INVALID" });
  store.work.runAs({ turnId: randomUUID(), chatId: randomUUID(), isActive: () => true }, () =>
    store.work.begin([{ kind: "board-node", boardId: board.id, id: node.id }]));
  await expect(formatBoardTable(ops, noSql, patch)).rejects.toMatchObject({ code: "ENTITY_AGENT_LOCKED" });
  expect(ops.board(board.id)).toEqual(board);
});

it("targets the original SQL row after sorting, filtering, column projection and slide paging", async () => {
  const resultSetId = randomUUID();
  const source = { connectionId: randomUUID(), sql: "SELECT country, amount FROM sales" };
  const columns = [{ id: "region", name: "Region", type: "String" }, { id: "orders", name: "Orders", type: "Int32" }];
  const rows = [["A", 2], ["B", 1], ["C", 4], ["D", 3]];
  const services = {
    result: async () => ({ id: resultSetId, columns, source, rowCount: rows.length, byteCount: 48, createdAt: new Date().toISOString() }),
    rows: async (_id: string, start: number, count: number) => rows.slice(start, start + count),
  };
  db.query("INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
    [resultSetId, columns, rows.length, 48, source]);
  const table = {
    version: 1, sourceSchema: tableSourceSchema(columns), columns: { region: { hidden: true } },
    filters: [{ column: "orders", op: "gt", value: "1" }], sort: { column: "orders", direction: "desc" },
  };
  const sql = {
    ...node, slideId: "slide",
    data: { kind: "result", title: "", view: "table", table, source, resultSetId, slideTable: { offset: 1, limit: 1 } },
  };
  const board = ops.createBoard({
    name: "Sales",
    document: {
      schemaVersion: 1, kind: "presentation", slides: [{ id: "slide", title: "Sales", background: "#FFFFFF" }],
      nodes: [sql], edges: [],
    },
  });
  const target = { id: board.id, nodeId: node.id };
  const rowId = resultSetId + ":3";
  expect(await previewBoardTable(ops, services, { ...target, revision: board.revision, offset: 1, limit: 1 }))
    .toMatchObject({ result: { rowIds: [rowId] }, rows: [[3]], total: 3 });
  const style = (rowId: string) => ({ target: { kind: "row", rowId }, style: { bold: true } });
  await expect(formatBoardTable(ops, services, request(board, { formatting: [style(resultSetId + ":4")] })))
    .rejects.toMatchObject({ code: "BOARD_TABLE_INVALID" });
  const saved = await formatBoardTable(ops, services, request(board, {
    formatting: [style(rowId)], sort: null,
    moveRows: [{ rowId, anchorId: resultSetId + ":0", side: "before" }],
  }));
  const input = { ...target, revision: saved.revision, format: "styles" };
  expect(await previewBoardTable(ops, services, input)).toMatchObject({
    rows: [[{ bold: true }], [{}], [{}]], result: { rowIds: [rowId, resultSetId + ":0", resultSetId + ":2"] },
  });
  expect(ops.board(board.id).document.nodes[0].data).toMatchObject({
    source, resultSetId, slideTable: sql.data.slideTable, visualTable: { rowOrder: [3, 0, 1, 2], edits: [] },
  });
});

it("preserves flat row pages and reports parent offsets across page boundaries after sorting", async () => {
  const visualTable = {
    version: 1, edits: [],
    columns: [{ id: "city", name: "City", type: "text" }, { id: "area", name: "Area", type: "text" }],
    rows: [
      { id: "detail", values: { city: "London", area: "North" } },
      { id: "root", values: { city: "*", area: "*" } },
      { id: "subtotal", values: { city: "London", area: "*" } },
    ],
  };
  const board = ops.createBoard({
    name: "Grouped", document: {
      schemaVersion: 1, nodes: [{ ...node, data: { kind: "table", title: "", view: "table", visualTable } }], edges: [],
    },
  });
  const saved = await patchBoardTable(ops, noSql, request(board, {
    nesting: { groupBy: ["city"], column: "area", root: "*", multilevel: true },
    sort: { column: "area", direction: "asc" },
  }));
  const page = (offset: number) => previewBoardTable(ops, noSql, {
    id: board.id, nodeId: node.id, revision: saved.revision, offset, limit: 1,
  });
  expect(await page(0)).toMatchObject({ result: { rowIds: ["root"], parentOffsets: [null] } });
  expect(await page(1)).toMatchObject({ result: { rowIds: ["subtotal"], parentOffsets: [0] } });
  expect(await page(2)).toMatchObject({
    rows: [["London", "North"]], result: { rowIds: ["detail"], parentOffsets: [1] }, nextOffset: null,
  });
});
