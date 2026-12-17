import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { expect, it } from "vitest";
import { searchTools } from "../src/server/agents/tool-search";
import { miracleTools } from "../src/server/agents/tools";
import {
  patchBoardTable,
  previewBoardTable,
  readBoardItems,
  tableGuide,
} from "../src/server/board-agent";
import { Database, migrate } from "../src/server/db";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import { boardDocumentSchema } from "../src/shared/board-schema";

const slide = { id: "s1", title: "Sales", background: "#ffffff" };
const node = { ...tableGuide.example.node, slideId: slide.id };
const document = {
  schemaVersion: 1,
  kind: "presentation",
  slides: [slide],
  nodes: [node],
  edges: [],
};
const range = {
  surface: { mode: "solid", color: "#172033", padding: 12 },
  offset: 1,
  limit: 1,
};
const noSql = {
  result: async () => {
    throw Error("Unexpected SQL metadata request");
  },
  rows: async () => {
    throw Error("Unexpected SQL read");
  },
};

it("publishes the same slide range and color constraints through MCP and document validation", () => {
  const found = searchTools(miracleTools, {
    query: "подложка таблицы на слайде",
  });
  expect(found).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ name: "board_table_patch" }),
    ]),
  });
  const tool = searchTools(miracleTools, {
    query: "board_table_patch",
    schema: true,
  });
  if (!("inputSchema" in tool) || !tool.inputSchema)
    throw Error("Missing schema");
  expect(Buffer.byteLength(JSON.stringify(tool))).toBeLessThan(8192);
  const validate = new Ajv2020({
    strict: false,
    validateFormats: false,
  }).compile(tool.inputSchema);
  const envelope = {
    id: randomUUID(),
    nodeId: node.id,
    mutationId: randomUUID(),
    baseRevision: 1,
  };
  const valid = (slideTable: unknown) =>
    boardDocumentSchema.safeParse({
      ...document,
      nodes: [{ ...node, data: { ...node.data, slideTable } }],
    }).success;
  const scale = (min: string, max?: string) =>
    validate({
      ...envelope,
      columns: [{ id: "n", display: "color-scale", colorScale: { min, max } }],
    });
  expect(scale("#123ABC", "#987def")).toBe(true);
  expect(scale("red", "#987def")).toBe(false);
  expect(scale("#123ABC")).toBe(false);
  for (const slideTable of [
    range,
    { offset: 0 },
    { surface: { mode: "transparent" } },
    { surface: { mode: "auto", padding: 0 } },
    { surface: { mode: "solid", padding: 64 } },
    { surface: { mode: "solid", padding: { left: 64, right: 3, top: 0, bottom: 8 } } },
    { limit: 1_000_000 },
  ]) {
    expect(valid(slideTable)).toBe(true);
    expect(validate({ ...envelope, slideTable })).toBe(true);
  }
  for (const slideTable of [
    { offset: -1 },
    { offset: 0.1 },
    { limit: 0 },
    { limit: 1_000_001 },
    { surface: { mode: "solid", color: "red" } },
    { surface: { mode: "unknown" } },
    { surface: { mode: "auto", padding: -1 } },
    { surface: { mode: "auto", padding: 1.5 } },
    { surface: { mode: "auto", padding: 65 } },
    { surface: { mode: "auto", padding: { left: 64, right: 3, top: 0 } } },
    { surface: { mode: "solid", padding: { left: 64, right: 3, top: 0, bottom: 65 } } },
    { surface: { mode: "solid", radius: 8 } },
  ]) {
    expect(valid(slideTable)).toBe(false);
    expect(validate({ ...envelope, slideTable })).toBe(false);
  }
  expect(validate({ ...envelope, slideTable: null })).toBe(true);
  expect(
    boardDocumentSchema.safeParse({
      ...document,
      nodes: [
        { ...node, data: { kind: "text", title: "", slideTable: range } },
      ],
    }).success,
  ).toBe(false);
});

it("round-trips an independent slide range, keeps complete data and resets without replacing the sheet", async () => {
  const root = mkdtempSync(join(tmpdir(), "miracle-slide-table-"));
  const db = new Database(join(root, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir: db.dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  try {
    const ops = new WorkspaceOperations(store, async () => {});
    const resultSetId = randomUUID();
    const source = { connectionId: randomUUID(), sql: "SELECT 1" };
    db.query(
      "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
      [resultSetId, [{ id: "n", name: "n", type: "Int32" }], 1, 4, source],
    );
    const sql = {
      ...node,
      id: "sql",
      data: { kind: "result", title: "", view: "table", source, resultSetId },
    };
    const { id, revision } = ops.createBoard({
      name: "Sales",
      document: { ...document, nodes: [node, sql] },
    });
    const saved = ops.patchBoard(id, {
      baseRevision: revision,
      mutationId: randomUUID(),
      operations: [
        {
          type: "update_node",
          id: node.id,
          patch: { data: { slideTable: range } },
        },
      ],
    });
    expect(saved.document.nodes[0].data.slideTable).toEqual(range);
    const target = { id, nodeId: node.id };
    const changed = await patchBoardTable(ops, noSql, {
      ...target,
      baseRevision: saved.revision,
      mutationId: randomUUID(),
      slideTable: { limit: 1 },
      appearance: { headerFontSize: 24 },
    });
    const read = readBoardItems(ops, {
      id,
      nodeIds: [node.id],
      revision: changed.revision,
      dataFields: ["slideTable"],
    });
    expect(JSON.parse(read.jsonChunk).nodes[0].data).toEqual({
      slideTable: { limit: 1 },
    });
    const before = ops.board(id).document.nodes[0].data;
    expect(before.table?.appearance?.headerFontSize).toBe(24);
    expect(await previewBoardTable(ops, noSql, target)).toMatchObject({
      total: 2,
    });
    const reset = {
      ...target,
      baseRevision: changed.revision,
      mutationId: randomUUID(),
      slideTable: null,
    };
    const receipt = await patchBoardTable(ops, noSql, reset);
    expect(await patchBoardTable(ops, noSql, reset)).toEqual(receipt);
    const after = ops.board(id).document.nodes[0].data;
    expect(after).not.toHaveProperty("slideTable");
    expect(after.visualTable).toEqual(before.visualTable);
    expect(after.table).toEqual(before.table);
    await patchBoardTable(ops, noSql, {
      id,
      nodeId: sql.id,
      baseRevision: receipt.revision,
      mutationId: randomUUID(),
      slideTable: range,
    });
    expect(ops.board(id).document.nodes[1].data).toEqual({
      ...sql.data,
      slideTable: range,
    });
    const board = ops.createBoard({
      name: "Board",
      document: {
        schemaVersion: 1,
        nodes: [tableGuide.example.node],
        edges: [],
      },
    });
    await expect(
      patchBoardTable(ops, noSql, {
        ...target,
        id: board.id,
        baseRevision: board.revision,
        mutationId: randomUUID(),
        slideTable: range,
      }),
    ).rejects.toMatchObject({ code: "BOARD_TABLE_INVALID" });
  } finally {
    store.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
