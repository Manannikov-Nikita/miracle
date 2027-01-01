import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { pinNotebookOutput } from "../src/server/jupyter-pin";
import * as boardAgent from "../src/server/board-agent";
import { chartGuide } from "../src/server/chart-guide";
import { formatAgentObjectLink } from "../src/shared/agent-object-link";
import { getNodeRotation, getNodeVisualBounds } from "../src/shared/board-geometry";
import { placeBoardNode, resizeBoardNode } from "../src/shared/board-layout";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { BOARD_NODE_LIMIT } from "../src/shared/board-limits";
import { Database, migrate } from "../src/server/db";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import type { BoardNode } from "../src/shared/types";
import {
  createEmptyVisualTable,
  createResultVisualTable,
  visualTableSourceSchema,
} from "../src/shared/visual-table";

let root: string, db: Database, store: ProjectStore, ops: WorkspaceOperations;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "miracle-board-agent-"));
  db = new Database(join(root, ".miracle"));
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir: db.dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  ops = new WorkspaceOperations(store, async () => {});
});
afterEach(() => {
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function note(id: string, x: number, y: number, text?: string): BoardNode {
  return {
    id,
    type: "artifact",
    position: { x, y },
    width: 100,
    height: 80,
    data: { kind: "note", title: id, text },
  };
}

it("persists rotation on free text and reports the painted rectangle after a text edit", () => {
  const heading: BoardNode = {
    ...note("heading", 10, 20),
    width: 200,
    height: 60,
    data: { kind: "text", title: "Heading", text: "One", rotation: 37.5 },
  };
  const board = ops.createBoard({
    name: "Board",
    document: { schemaVersion: 1, nodes: [heading, note("note", 0, 0)], edges: [] },
  });
  const id = board.id;
  expect(ops.board(id).document.nodes[0].data.rotation).toBe(37.5);
  const patch = (nodeId: string, data: object) =>
    ops.patchBoard(id, {
      baseRevision: ops.board(id).revision,
      mutationId: randomUUID(),
      operations: [{ type: "update_node", id: nodeId, patch: { data } }],
    });
  patch("heading", { rotation: 90 });
  patch("heading", { text: "Two" });
  const items = boardAgent.readBoardItems(ops, {
    id,
    nodeIds: ["heading"],
    dataFields: ["text", "rotation"],
  });
  expect(JSON.parse(items.jsonChunk).nodes[0].data).toEqual({ text: "Two", rotation: 90 });
  const scene = boardAgent.readBoardScene(ops, { id, nodeIds: ["heading"] });
  expect(scene.items[0]).toMatchObject({
    id: "heading",
    rotation: 90,
    bounds: { x: 80, y: -50, right: 140, bottom: 150 },
  });
  expect(() => patch("note", { rotation: 90 })).toThrow();
  expect(() => patch("heading", { rotation: 361 })).toThrow();
  expect(ops.board(id).document.nodes[0].data.rotation).toBe(90);

  const deck = ops.createBoard({ name: "Deck", kind: "presentation" });
  boardAgent.copyBoardItems(ops, {
    id: deck.id,
    slideId: deck.document.slides![0].id,
    baseRevision: deck.revision,
    mutationId: randomUUID(),
    sourceBoardId: id,
    sourceRevision: ops.board(id).revision,
    items: [{ nodeId: "heading", newId: "copy", x: 10, y: 20 }],
  });
  expect(boardAgent.readBoardScene(ops, { id: deck.id, nodeIds: ["copy"] }).items[0])
    .toMatchObject({ rotation: 90, outsideSlide: true });
  patch("heading", { kind: "note" });
  expect(ops.board(id).document.nodes[0].data).not.toHaveProperty("rotation");
});

const image = {
  id: "a".repeat(64), name: "logo.png", mimeType: "image/png", size: 100,
  crop: { x: 0.1, y: 0.1, width: 0.7, height: 0.8 },
} as const;

it("limits data.rotation to free text and images and keeps shape rotation separate", () => {
  const valid = (data: object) =>
    boardDocumentSchema.safeParse({
      schemaVersion: 1,
      nodes: [{ ...note("item", 0, 0), data: { title: "", ...data } }],
      edges: [],
    }).success;
  for (const data of [{ kind: "text" }, { kind: "image", image }]) {
    for (const rotation of [undefined, 0, 0.125, 359, 360])
      expect(valid({ ...data, rotation })).toBe(true);
    for (const rotation of [-0.01, 360.1, NaN, Infinity, null, "30"])
      expect(valid({ ...data, rotation })).toBe(false);
  }
  expect(valid({ kind: "image", image: { ...image, rotation: 30 } })).toBe(false);
  for (const kind of ["note", "markdown", "shape", "result"])
    expect(valid({ kind, rotation: 0 })).toBe(false);
  const shape = { type: "rectangle" as const, rotation: 42 };
  expect(valid({ kind: "shape", shape })).toBe(true);
  const node = note("a", 0, 0);
  expect(getNodeRotation({ ...node, data: { ...node.data, kind: "shape", shape } })).toBe(42);
  expect(getNodeRotation({ ...node, data: { ...node.data, shape } })).toBe(0);
  expect(getNodeRotation({ ...node, data: { ...node.data, kind: "text", shape } })).toBe(0);
  expect(getNodeRotation({ ...node, data: { ...node.data, kind: "text", rotation: 360 } })).toBe(0);
  expect(getNodeRotation({ data: { kind: "image", title: "", image, rotation: 360 } })).toBe(0);
});

it.each(["text", "image"] as const)("places and resizes rotated %s from its visible bounds", (kind) => {
  const node: BoardNode = {
    ...note(kind, 10, 20),
    data: { kind, title: "", rotation: 315, ...(kind === "image" && { image }) },
  };
  const box = getNodeVisualBounds(node);
  const half = 90 / Math.SQRT2;
  expect(box.x).toBeCloseTo(60 - half);
  expect(box.right).toBeCloseTo(60 + half);
  expect(box.y).toBeCloseTo(60 - half);
  expect(box.bottom).toBeCloseTo(60 + half);
  const moved = placeBoardNode(node, 20, 40);
  const resized = resizeBoardNode(moved, { width: 150 }, "top-left");
  expect(getNodeVisualBounds(resized).x).toBeCloseTo(20);
  expect(getNodeVisualBounds(resized).y).toBeCloseTo(40);
  expect(resized.data.rotation).toBe(315);
  if (kind === "image") expect(resized.data.image).toEqual(image);
});

it("pages only the painted nodes occupying a proposed dashboard area, preserving original layers", () => {
  const { id, revision } = ops.createBoard({
    name: "Dense",
    document: {
      schemaVersion: 1,
      nodes: [
        note("touch", -100, 0), note("above", 0, -80), note("right", 100, 50),
        note("cross", 99, 99), note("below", 0, 100),
        { ...note("rotated", 15, 105), data: { kind: "text", title: "", rotation: 90 } },
      ],
      edges: [{ id: "edge", source: "cross", target: "touch" }],
    },
  });
  const area = { x: 0, y: 0, width: 100, height: 100 };
  const first = boardAgent.readBoardScene(ops, { id, area, limit: 1 });
  expect(first).toMatchObject({
    area, totalItems: 2, nextOffset: 1, remainingNodes: BOARD_NODE_LIMIT - 6, edgesNotChecked: 1,
    items: [{ id: "cross", layer: 4 }],
  });
  const second = { id, area, offset: first.nextOffset };
  expect(() => boardAgent.readBoardScene(ops, second)).toThrow();
  expect(boardAgent.readBoardScene(ops, { ...second, revision })).toMatchObject({
    nextOffset: null, items: [{ id: "rotated", layer: 6 }],
  });
  expect(boardAgent.readBoardScene(ops, { id, area: { ...area, x: -300 } })).toMatchObject({
    totalItems: 0, items: [], nextOffset: null, edgesNotChecked: 1,
  });
  for (const extra of [{ nodeIds: ["cross"] }, { edgeIds: ["edge"] }, { includeContents: true },
    { area: { ...area, width: 0 } }])
    expect(() => boardAgent.readBoardScene(ops, { id, area, ...extra })).toThrow();
  const deck = ops.createBoard({ name: "Slides", kind: "presentation" });
  expect(() => boardAgent.readBoardScene(ops, { id: deck.id, area })).toThrow();
  expect(boardAgent.readBoardScene(ops, { id: deck.id, area, slideId: deck.document.slides![0].id }))
    .toMatchObject({ items: [], remainingNodes: BOARD_NODE_LIMIT });
});

it("reports painted geometry, focused gaps and incident links without exposing node payloads", () => {
  const arrow: BoardNode = {
    ...note("arrow", 10, 100),
    width: 260,
    height: 40,
    data: {
      kind: "shape",
      title: "Arrow",
      shape: { type: "line", lineEnd: "arrow", rotation: 90 },
      text: "secret full text",
    },
  };
  const board = ops.createBoard({
    name: "Board",
    document: {
      schemaVersion: 1,
      nodes: [arrow, note("card", 195, 90, "secret card text")],
      edges: [
        {
          id: "link",
          source: "card",
          targetPoint: { x: 500, y: 64 },
          sourceHandle: "right",
        },
      ],
    },
  });
  const result = boardAgent.readBoardScene(ops, {
    id: board.id,
    nodeIds: ["arrow", "card"],
  });
  expect(result.items).toEqual([
    expect.objectContaining({
      type: "node",
      id: "arrow",
      rotation: 90,
      bounds: {
        x: expect.closeTo(136.4),
        y: expect.closeTo(-4.4),
        right: expect.closeTo(143.6),
        bottom: expect.closeTo(244.4),
      },
      line: expect.objectContaining({
        start: { x: 140, y: expect.closeTo(-4.4) },
        end: { x: 140, y: expect.closeTo(244.4) },
      }),
    }),
    expect.objectContaining({
      type: "node",
      id: "card",
      relations: [
        expect.objectContaining({
          nodeId: "arrow",
          x: "right",
          y: "overlap",
          gapX: expect.closeTo(51.4),
        }),
      ],
    }),
    expect.objectContaining({
      type: "edge",
      id: "link",
      source: expect.objectContaining({ nodeId: "card", handle: "right" }),
      target: { point: { x: 500, y: 64 } },
    }),
  ]);
  expect(JSON.stringify(result)).not.toMatch(/secret|customChart|resultSetId/);
});

it("reads scene continuation from its pinned revision after a board update", () => {
  const board = ops.createBoard({
    name: "Board",
    document: {
      schemaVersion: 1,
      nodes: [note("a", 0, 0), note("b", 25, 0)],
      edges: [],
    },
  });
  const first = boardAgent.readBoardScene(ops, { id: board.id, limit: 1 });
  expect(first.items.map(({ id }) => id)).toEqual(["a"]);
  expect(first.nextOffset).toBe(1);
  ops.patchBoard(board.id, {
    baseRevision: board.revision,
    mutationId: randomUUID(),
    operations: [{ type: "remove_node", id: "b" }],
  });
  expect(() =>
    boardAgent.readBoardScene(ops, { id: board.id, offset: 1 }),
  ).toThrow();
  const next = boardAgent.readBoardScene(ops, {
    id: board.id,
    revision: first.revision,
    offset: first.nextOffset,
    limit: 1,
  });
  expect(next.items.map(({ id }) => id)).toEqual(["b"]);
  expect(next.revision).toBe(first.revision);
  expect(next.nextOffset).toBeNull();
  const pinned = { id: board.id, revision: first.revision };
  expect(boardAgent.readBoardScene(ops, { ...pinned, offset: 2 }).items).toEqual([]);
  for (const offset of [-1, 0.1, 3, "constructor", "0"])
    expect(() => boardAgent.readBoardScene(ops, { ...pinned, offset })).toThrow();
});

it("keeps separate slide coordinate spaces and rejects ID mismatches", () => {
  const board = ops.createBoard({
    name: "Presentation",
    document: {
      schemaVersion: 1,
      kind: "presentation",
      slides: [
        { id: "first", title: "First", background: "#ffffff" },
        { id: "second", title: "Second", background: "#ffffff" },
      ],
      nodes: [
        { ...note("a", 0, 0), slideId: "first" },
        { ...note("b", 0, 0), slideId: "second" },
      ],
      edges: [],
    },
  });
  const result = boardAgent.readBoardScene(ops, {
    id: board.id,
    slideId: "first",
    nodeIds: ["a"],
  });
  expect(result.items).toEqual([
    expect.objectContaining({ type: "node", id: "a", slideId: "first" }),
  ]);
  expect(() =>
    boardAgent.readBoardScene(ops, {
      id: board.id,
      slideId: "first",
      nodeIds: ["b"],
    }),
  ).toThrow();
});

it("reads selected data fields without paging through unrelated content on the same node", () => {
  const target = note("target", 10, 20, "Long note content. ".repeat(6000));
  target.data.textStyle = { fontSize: 24 };
  const edge = {
    id: "arrow",
    source: target.id,
    targetPoint: { x: 50, y: 80 },
  };
  const board = ops.createBoard({
    name: "Formatting",
    document: { schemaVersion: 1, nodes: [target], edges: [edge] },
  });
  const args = { id: board.id, nodeIds: ["target"] };
  const full = boardAgent.readBoardItems(ops, args);
  expect(full.nextOffset).toBeGreaterThan(0);
  const selected = boardAgent.readBoardItems(ops, {
    ...args,
    revision: full.revision,
    dataFields: ["textStyle", "subtitle"],
  });
  expect(selected.nextOffset).toBeNull();
  expect(JSON.parse(selected.jsonChunk)).toEqual({
    nodes: [{ id: "target", data: { textStyle: { fontSize: 24 } } }],
    edges: [],
  });
  const edgeOnly = { id: board.id, edgeIds: [edge.id] };
  expect(
    boardAgent.readBoardItems(ops, { ...edgeOnly, dataFields: ["chart"] }),
  ).toEqual(boardAgent.readBoardItems(ops, edgeOnly));
  expect(
    JSON.parse(boardAgent.readBoardItems(ops, edgeOnly).jsonChunk),
  ).toEqual({ nodes: [], edges: [edge] });
});

it("reads exact slide notes without unrelated slide content and denies scoped workers", () => {
  const slide = {
    id: "brief",
    title: "Takeaway",
    background: "#ffffff",
    speakerNotes: "Evidence and caveats",
  };
  const board = ops.createBoard({
    name: "Deck",
    document: {
      kind: "presentation",
      schemaVersion: 1,
      slides: [slide],
      nodes: [{ ...note("n", 90, 80, "private stack"), slideId: slide.id }],
      edges: [],
    },
  });
  const input = { id: board.id, slideIds: [slide.id] };
  const response = boardAgent.readBoardItems(ops, input);
  expect(JSON.parse(response.jsonChunk)).toMatchObject({
    nodes: [],
    edges: [],
    slides: [slide],
  });
  expect(response.jsonChunk).not.toContain("private stack");
  const actor = {
    turnId: randomUUID(),
    chatId: randomUUID(),
    isActive: () => true,
    worker: {
      id: randomUUID(),
      name: "Check",
      color: 0,
      boardId: board.id,
      nodeIds: ["n"],
      edgeIds: [],
    },
  };
  expect(() =>
    store.work.runAs(actor, () => boardAgent.readBoardItems(ops, input)),
  ).toThrow(expect.objectContaining({ code: "AGENT_WORK_SCOPE" }));
});

it("pages a large exact selected payload without exceeding the UTF-8 budget or including unselected objects", () => {
  const text = '\\"🐈🧪\n'.repeat(12500);
  const board = ops.createBoard({
    name: "Board",
    document: {
      schemaVersion: 1,
      nodes: [note("a", 0, 0, text), note("b", 0, 0, "unselected content")],
      edges: [{ id: "e", source: "a", target: "b" }],
    },
  });
  let offset = 0;
  let json = "";
  for (;;) {
    const part = boardAgent.readBoardItems(ops, {
      id: board.id,
      nodeIds: ["a"],
      edgeIds: ["e"],
      revision: board.revision,
      offset,
      limit: 48 * 1024,
    });
    expect(part.offset).toBe(offset);
    expect(Buffer.byteLength(JSON.stringify(part))).toBeLessThanOrEqual(
      48 * 1024,
    );
    // JSON response text is itself JSON escaped by the MCP transport.
    expect(
      Buffer.byteLength(JSON.stringify(JSON.stringify(part))),
    ).toBeLessThanOrEqual(48 * 1024);
    expect(part.jsonChunk).not.toMatch(/[\uD800-\uDBFF]$/u);
    json += part.jsonChunk;
    if (part.nextOffset === null) break;
    expect(part.nextOffset).toBeGreaterThan(offset);
    offset = part.nextOffset;
  }
  expect(json).toBe(
    JSON.stringify({
      nodes: [board.document.nodes[0]],
      edges: [board.document.edges[0]],
    }),
  );
  expect(() => boardAgent.readBoardItems(ops, { id: board.id })).toThrow();
});

it("keeps a dense scene within its serialized budget while producing a continuation", () => {
  const nodes = Array.from({ length: 100 }, (_, index) =>
    note(
      `"${index}` + "\\🎯".repeat(60),
      index * 101,
      0,
      "dense preview ".repeat(1000),
    ),
  );
  const board = ops.createBoard({
    name: "Board",
    document: { schemaVersion: 1, nodes, edges: [] },
  });
  const scene = boardAgent.readBoardScene(ops, {
    id: board.id,
    nodeIds: nodes.slice(0, 12).map(({ id }) => id),
    includeTextPreview: true,
    limit: 100,
  });
  expect(scene.items.length).toBeGreaterThan(0);
  expect(
    Buffer.byteLength(JSON.stringify(JSON.stringify(scene))),
  ).toBeLessThanOrEqual(48 * 1024);
  const all = boardAgent.readBoardScene(ops, {
    id: board.id,
    includeTextPreview: true,
    limit: 100,
  });
  expect(all.nextOffset).toBeGreaterThan(0);
  expect(all.items.length).toBeLessThan(100);
  expect(
    Buffer.byteLength(JSON.stringify(JSON.stringify(all))),
  ).toBeLessThanOrEqual(48 * 1024);
});

it("binds new SQL cards by snapshot without copying SQL or reconstructing a schema in the patch", () => {
  const source = { connectionId: randomUUID(), sql: "SELECT 12 AS sales", schema: "reporting" };
  const resultSetId = randomUUID();
  const columns = [{ id: "0", name: "sales", type: "INTEGER" }];
  db.query(
    "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
    [resultSetId, columns, 1, 10, source],
  );
  const { id, revision } = ops.createBoard({ name: "Snapshot" });
  const add = (name: string, extra = {}) => ({
    type: "add_node",
    node: { ...note(name, 0, 0), data: { kind: "result", title: name, resultSetId, ...extra } },
  });
  const patch = {
    baseRevision: revision, mutationId: randomUUID(),
    operations: [
      add("raw"),
      add("formatted", { table: { version: 1, columns: { "0": { decimals: 2 } } } }),
      add("minimal", { table: { scrollable: false } }),
    ],
  };
  const input = structuredClone(patch);
  const stored = ops.patchBoard(id, patch);
  expect(patch).toEqual(input);
  expect(ops.patchBoard(id, input)).toEqual(stored);
  expect(ops.board(id).document.nodes.map(n => n.data)).toMatchObject([
    { source, resultSetId },
    { source, resultSetId, table: { sourceSchema: '[["0","sales","INTEGER"]]', columns: { "0": { decimals: 2 } } } },
    { source, resultSetId, table: { version: 1, sourceSchema: '[["0","sales","INTEGER"]]', scrollable: false } },
  ]);
  for (const invalid of [
    { resultSetId: randomUUID() }, { source: null }, { table: { version: 1, sourceSchema: [] } },
    { table: { version: 2 } }, { table: { version: null } },
  ]) {
    expect(() => ops.patchBoard(id, {
      baseRevision: stored.revision, mutationId: randomUUID(), operations: [add("partial"), add("bad", invalid)],
    })).toThrow();
    expect(ops.board(id)).toEqual(stored);
  }
});

it("omits stored SQL and local table rows even when the scene includes text previews", () => {
  const source = { connectionId: randomUUID(), sql: "SELECT 'private SQL'" };
  const resultSetId = randomUUID();
  db.query(
    "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
    [resultSetId, [], 0, 0, source],
  );
  const board = ops.createBoard({
    name: "Board",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          ...note("result", 0, 0),
          data: { kind: "result", title: "Result", source, resultSetId },
        },
        {
          ...note("table", 20, 0),
          data: {
            kind: "table",
            title: "Table",
            visualTable: createEmptyVisualTable(),
          },
        },
        note("text", 40, 0, "A".repeat(400)),
      ],
      edges: [],
    },
  });
  const scene = boardAgent.readBoardScene(ops, {
    id: board.id,
    includeTextPreview: true,
  });
  expect(scene.items).toEqual([
    expect.objectContaining({ kind: "result", title: "Result" }),
    expect.objectContaining({ kind: "table", title: "Table" }),
    expect.objectContaining({ kind: "note", textPreview: "A".repeat(120) }),
  ]);
  expect(JSON.stringify(scene)).not.toMatch(
    /private SQL|resultSetId|visualTable|rows|columns/,
  );
});

function resultForChartSizing(): BoardNode {
  const resultSetId = randomUUID();
  const source = { connectionId: randomUUID(), sql: "SELECT 1" };
  db.query(
    "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
    [resultSetId, [], 0, 0, source],
  );
  return {
    id: "result",
    type: "artifact",
    position: { x: 50, y: 30 },
    data: {
      kind: "result",
      title: "Результат",
      resultSetId,
      source,
      view: "chart",
    },
  };
}

const noSql = {
  result: async () => {
    throw Error("Manual sheet requested SQL metadata");
  },
  rows: async () => {
    throw Error("Manual sheet requested SQL rows");
  },
};

it("adds only verified project images, rolling storage back if a board edit fails", () => {
  const { id, revision } = researchBoard();
  const args = {
    id,
    baseRevision: revision,
    mutationId: randomUUID(),
    nodeId: "logo",
    path: "chart.png",
    x: 0,
    y: 0,
    width: 300,
    height: 180,
    alt: "Trend by month",
  };
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6mQAAAAASUVORK5CYII=",
    "base64",
  );
  writeFileSync(join(root, "chart.png"), png);
  writeFileSync(join(root, ".miracle", "private.png"), png);
  writeFileSync(join(root, "bad.png"), "<svg/>");
  writeFileSync(join(root, "wrong.jpg"), png);
  writeFileSync(join(root, "oversize.png"), Buffer.alloc(5 * 1024 * 1024 + 1));
  symlinkSync(join(root, "chart.png"), join(root, "link.png"));
  for (const path of [
    "../chart.png",
    ".miracle/private.png",
    "link.png",
    "wrong.jpg",
    "bad.png",
    "oversize.png",
  ])
    expect(() => boardAgent.addBoardImage(ops, { ...args, path })).toThrow();
  expect(() => boardAgent.addBoardImage(ops, { ...args, rotation: -1 })).toThrow();
  expect(() =>
    boardAgent.addBoardImage(ops, { ...args, nodeId: "conversion" }),
  ).toThrow();
  expect(db.query("SELECT COUNT(*) AS n FROM board_images").rows[0].n).toBe(0);
  const receipt = boardAgent.addBoardImage(ops, args);
  expect(receipt).toMatchObject({
    id,
    revision: revision + 1,
    nodeId: "logo",
    imageId: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(JSON.stringify(receipt)).not.toContain("base64");
  writeFileSync(join(root, "chart.png"), "replaced");
  expect(boardAgent.addBoardImage(ops, args)).toEqual(receipt);
  expect(ops.board(id).document.nodes.at(-1)?.data.image).toMatchObject({
    id: receipt.imageId,
    alt: args.alt,
    fit: "contain",
    mimeType: "image/png",
  });
  const patch = (data: object) => ops.patchBoard(id, {
    baseRevision: ops.board(id).revision,
    mutationId: randomUUID(),
    operations: [{ type: "update_node", id: args.nodeId, patch: { data } }],
  });
  patch({ rotation: 90 });
  expect(ops.board(id).document.nodes.at(-1)?.data.rotation).toBe(90);
  expect(() => patch({ kind: "note", rotation: 90 })).toThrow();
  patch({ kind: "note" });
  expect(ops.board(id).document.nodes.at(-1)?.data).not.toHaveProperty("rotation");
});

function researchBoard() {
  return ops.createBoard({
    name: "Research",
    document: {
      schemaVersion: 1,
      nodes: [boardAgent.tableGuide.example.node],
      edges: [],
    },
  });
}

it("filters a linked table through the native table patch without changing the source", async () => {
  const source = boardAgent.tableGuide.example.node;
  const view = {
    id: "local", type: "artifact", position: { x: 550, y: 30 },
    data: { kind: "table", title: "Срез", view: "table", linkedTableId: source.id },
  };
  const { id, revision } = ops.createBoard({
    name: "Sales", document: { schemaVersion: 1, nodes: [source, view], edges: [] },
  });
  const request = { id, nodeId: view.id, mutationId: randomUUID(), baseRevision: revision };
  const filtered = await boardAgent.patchBoardTable(ops, noSql, {
    ...request, filters: [{ column: "orders", op: "gt", value: "100" }],
  });
  expect(filtered.rowCount).toBe(1);
  const [original, linked] = ops.board(id).document.nodes;
  expect(original.data.visualTable?.filters).toBeUndefined();
  expect(linked.data.visualTable).toBeUndefined();
  expect(linked.data.linkedView?.grid?.filters).toEqual([{ columnId: "orders", op: "gt", value: "100" }]);
  expect(await boardAgent.previewBoardTable(ops, noSql, {
    id, nodeId: view.id, limit: 10, format: "display",
  })).toMatchObject({ rows: [["North", "120", "1k", "12.0%"]] });
  await expect(boardAgent.patchBoardTable(ops, noSql, {
    ...request, mutationId: randomUUID(), baseRevision: filtered.revision,
    cells: [{ rowId: "r1", columnId: "orders", value: 0 }],
  })).rejects.toMatchObject({ code: "BOARD_TABLE_INVALID" });
});

it("edits a manual sheet by ID, computes quoted references, formats cells, and keeps pages on the pinned revision", async () => {
  const { id, revision } = researchBoard();
  const query = { id, nodeId: "conversion", limit: 1, format: "display" };
  const first = await boardAgent.previewBoardTable(ops, noSql, query);
  expect(first).toMatchObject({
    result: { revision, rowIds: ["r1"] },
    total: 2,
    nextOffset: 1,
    rows: [["North", "120", "1k", "12.0%"]],
  });
  const changes = {
    id,
    nodeId: query.nodeId,
    baseRevision: revision,
    mutationId: randomUUID(),
    ...boardAgent.tableGuide.edit.exampleChanges,
    appearance: {
      headerFontSize: 21,
      rowAlign: "right",
      horizontalLines: false,
    },
    cells: [{ rowId: "r2", columnId: "orders", value: 300 }],
  };
  const receipt = await boardAgent.patchBoardTable(ops, noSql, changes);
  expect(receipt).toMatchObject({ revision: revision + 1, rowCount: 2 });
  expect(await boardAgent.patchBoardTable(ops, noSql, changes)).toEqual(
    receipt,
  );
  expect(ops.board(id).document.nodes[0].data).toMatchObject({
    table: {
      appearance: {
        striped: true,
        verticalLines: false,
        ...changes.appearance,
      },
    },
    visualTable: { edits: changes.cells },
  });
  const current = await boardAgent.previewBoardTable(ops, noSql, query);
  expect(current).toMatchObject({
    result: { revision: revision + 1, rowIds: ["r2"] },
    rows: [["South", "300", "500", "60.0%", "71.4%"]],
  });
  await expect(
    boardAgent.previewBoardTable(ops, noSql, { ...query, offset: 1 }),
  ).rejects.toMatchObject({ code: "BOARD_REVISION_REQUIRED" });
  expect(
    await boardAgent.previewBoardTable(ops, noSql, {
      ...query,
      revision,
      offset: 1,
    }),
  ).toMatchObject({
    rows: [["South", "50", "500", "10.0%"]],
  });
  await expect(
    boardAgent.patchBoardTable(ops, noSql, { ...changes, wrap: true }),
  ).rejects.toMatchObject({ code: "MUTATION_CONFLICT" });
  await expect(
    boardAgent.patchBoardTable(ops, noSql, {
      ...changes,
      mutationId: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
});

it("patches nesting by ordered field IDs without rewriting rows, formulas or unrelated layout", async () => {
  const { id, revision } = researchBoard();
  const target = { id, nodeId: "conversion" };
  const patch = (baseRevision: number, changes: object) =>
    boardAgent.patchBoardTable(ops, noSql, {
      ...target,
      baseRevision,
      mutationId: randomUUID(),
      ...changes,
    });
  const saved = () => ops.board(id).document.nodes[0].data;
  const original = saved();
  const nesting = { groupBy: ["region", "country"], column: "platform", root: "Итого", multilevel: true };
  const added = await patch(revision, {
    newColumns: [
      { id: "country", name: "Country", type: "text" },
      { id: "platform", name: "Platform", type: "text" },
    ],
    nesting,
  });
  const sheet = saved().visualTable;
  expect(saved().table?.nesting).toEqual(nesting);
  expect(sheet?.columns.slice(0, 4)).toEqual(original.visualTable?.columns);
  expect(sheet?.rows).toEqual(original.visualTable?.rows);
  expect(await boardAgent.previewBoardTable(ops, noSql, target)).toMatchObject({
    result: { rowIds: ["r1", "r2"] },
    total: 2,
  });
  for (const invalid of [
    { groupBy: ["unknown"] },
    { column: "unknown" },
    { groupBy: ["region", "region"] },
    { groupBy: ["platform"] },
  ]) {
    await expect(
      patch(added.revision, { nesting: { ...nesting, ...invalid } }),
    ).rejects.toThrow();
  }
  expect(ops.board(id).revision).toBe(added.revision);
  const changed = await patch(added.revision, { wrap: false });
  expect(saved().table?.nesting).toEqual(nesting);
  const single = { groupBy: ["region"], column: "country", root: null };
  const replaced = await patch(changed.revision, { nesting: single });
  expect(saved().table?.nesting).toEqual(single);
  await patch(replaced.revision, { nesting: null });
  expect(saved().table).not.toHaveProperty("nesting");
  expect(saved().table?.wrap).toBe(false);
  expect(saved().visualTable).toEqual(sheet);
});

it("adds empty and boolean columns, edits their types and restores automatic formatting", async () => {
  const { id, revision } = researchBoard();
  const target = { id, nodeId: "conversion" };
  const added = await boardAgent.patchBoardTable(ops, noSql, {
    ...target,
    baseRevision: revision,
    mutationId: randomUUID(),
    newColumns: [
      { id: "score", name: "Score", type: "number" },
      { id: "approved", name: "Approved", type: "boolean" },
    ],
    columns: [
      { id: "score", summary: "avg" },
      { id: "rate", decimals: 0, width: 180, align: "center" },
    ],
    cells: [
      { rowId: "r1", columnId: "approved", value: true },
      { rowId: "r2", columnId: "approved", value: false },
    ],
  });
  const preview = (revision: number, columnOffset: number, format = "rows") =>
    boardAgent.previewBoardTable(ops, noSql, {
      ...target,
      revision,
      columnOffset,
      format,
    });
  expect(await preview(added.revision, 0, "display")).toMatchObject({
    rows: [
      ["North", "120", "1k", "12%", "", "Да"],
      ["South", "50", "500", "10%", "", "Нет"],
    ],
  });
  expect(await preview(added.revision, 4)).toMatchObject({
    rows: [
      [null, true],
      [null, false],
    ],
  });

  const computed = { id: "score", type: "boolean", formula: '"Orders" > 100' };
  const changed = await boardAgent.patchBoardTable(ops, noSql, {
    ...target,
    baseRevision: added.revision,
    mutationId: randomUUID(),
    columns: [
      computed,
      { id: "rate", decimals: null, width: null, align: null },
    ],
  });
  const saved = boardAgent.readBoardItems(ops, {
    id,
    nodeIds: [target.nodeId],
    revision: changed.revision,
    dataFields: ["table", "visualTable"],
  });
  const { table, visualTable } = JSON.parse(saved.jsonChunk).nodes[0].data;
  expect(visualTable.columns[4]).toMatchObject(computed);
  expect(visualTable.columns[4]).not.toHaveProperty("summary");
  expect(visualTable.columns[3]).not.toHaveProperty("width");
  expect(table.columns.rate).toEqual({ format: "percent", display: "bar" });
  expect(await preview(changed.revision, 4)).toMatchObject({
    rows: [
      [true, true],
      [false, false],
    ],
  });

  const cleared = await boardAgent.patchBoardTable(ops, noSql, {
    ...target,
    baseRevision: changed.revision,
    mutationId: randomUUID(),
    columns: [
      { id: "score", type: "text", formula: null, nullText: "—" },
      {
        id: "approved",
        type: "text",
        mappings: [{ value: null, text: "Later" }],
      },
    ],
    cells: [
      { rowId: "r1", columnId: "approved", value: "Yes" },
      { rowId: "r2", columnId: "approved", reset: true },
    ],
  });
  expect(await preview(cleared.revision, 4, "display")).toMatchObject({
    rows: [
      ["—", "Yes"],
      ["—", "Later"],
    ],
  });
});

it("validates a table edit and rechecks ownership before writing", async () => {
  const initial = researchBoard();
  const args = {
    id: initial.id,
    nodeId: "conversion",
    baseRevision: initial.revision,
    mutationId: randomUUID(),
  };
  await expect(
    boardAgent.patchBoardTable(ops, noSql, {
      ...args,
      columns: [{ id: "rate", formula: '"rate" + 1' }],
    }),
  ).rejects.toThrow();
  await expect(
    boardAgent.patchBoardTable(ops, noSql, {
      ...args,
      columns: [{ id: "region", type: "boolean" }],
    }),
  ).rejects.toThrow(/тип значения/);
  const owner = {
    turnId: randomUUID(),
    chatId: randomUUID(),
    isActive: () => true,
  };
  store.work.runAs(owner, () =>
    store.work.begin([
      { kind: "board-node", boardId: args.id, id: args.nodeId },
    ]),
  );
  await expect(
    boardAgent.patchBoardTable(ops, noSql, { ...args, wrap: true }),
  ).rejects.toMatchObject({ code: "ENTITY_AGENT_LOCKED" });
  expect(ops.board(args.id)).toEqual(initial);
});

it("previews transformed SQL evidence, flags stale chart IDs and keeps the original query off the wire", async () => {
  const node = resultForChartSizing();
  const source = node.data.source!;
  const resultSetId = node.data.resultSetId!;
  const columns = [
    { id: "day", name: "Day", type: "Date" },
    { id: "revenue", name: "Revenue", type: "Float64" },
  ];
  const rows = [
    ["2026-03-01", 800],
    ["2026-03-02", 1300],
  ];
  const services = {
    result: async () => ({
      id: resultSetId,
      source,
      columns,
      rowCount: 2,
      byteCount: 90,
      createdAt: new Date().toISOString(),
      partial: true,
    }),
    rows: async (_id: string, offset: number, count: number) =>
      rows.slice(offset, offset + count),
  };
  db.query(
    "UPDATE result_sets SET columns=?2,row_count=2,byte_count=90 WHERE id=?1",
    [resultSetId, columns],
  );
  const { id, revision } = ops.createBoard({
    name: "SQL",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          ...node,
          data: { ...node.data, chart: chartGuide.research.composed },
        },
      ],
      edges: [],
    },
  });
  const input = { id, nodeId: node.id };
  const before = await boardAgent.previewBoardTable(ops, services, input);
  expect(before).toMatchObject({
    result: {
      partial: true,
      bindingWarnings: [expect.stringContaining("numeric Y")],
    },
  });
  await expect(
    boardAgent.patchBoardTable(ops, services, {
      ...input,
      baseRevision: revision,
      mutationId: randomUUID(),
      columns: [{ id: "revenue", type: "text" }],
    }),
  ).rejects.toMatchObject({ code: "BOARD_TABLE_INVALID" });
  const receipt = await boardAgent.patchBoardTable(ops, services, {
    ...input,
    baseRevision: revision,
    mutationId: randomUUID(),
    newColumns: [
      {
        id: "conversion",
        name: "Conversion",
        type: "number",
        formula: '"Revenue" / 2000',
      },
    ],
    filters: [{ column: "revenue", op: "gte", value: "1000" }],
  });
  const after = await boardAgent.previewBoardTable(ops, services, {
    ...input,
    revision: receipt.revision,
  });
  expect(after).toMatchObject({
    total: 1,
    result: {
      partial: true,
      resultSetId,
      bindingWarnings: [],
      rowIds: [resultSetId + ":1"],
    },
  });
  if (!("rows" in after)) throw Error("Expected table rows");
  expect(Number(after.rows[0][2])).toBeCloseTo(0.65);
  expect(JSON.stringify(after)).not.toContain(source.sql);
  expect(ops.board(id).document.nodes[0].data).toMatchObject({
    source,
    resultSetId,
    chart: chartGuide.research.composed,
  });
});

it("previews only selected SQL columns and respects explicit layout overrides", async () => {
  const node = resultForChartSizing();
  const columns = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    name: "field_" + i,
    type: "DOUBLE",
  }));
  node.data.view = "table";
  node.data.visibleColumns = ["0", "1", "2", "6"];
  db.query(
    "UPDATE result_sets SET columns=?2,row_count=1,byte_count=100 WHERE id=?1",
    [node.data.resultSetId, columns],
  );
  node.data.table = {
    version: 1,
    sourceSchema: visualTableSourceSchema(columns),
    columns: {
      "0": { label: "Рынок", width: 125 },
      "1": { hidden: true },
      "6": { label: "Скидка", format: "number", decimals: 2 },
      "7": { hidden: false },
    },
    order: ["0", "6", "7", "2"],
  };
  const { id } = ops.createBoard({
    name: "Projection",
    document: { schemaVersion: 1, nodes: [node], edges: [] },
  });
  const services = {
    result: async () => ({
      id: node.data.resultSetId!,
      source: node.data.source!,
      columns,
      rowCount: 1,
      byteCount: 100,
      createdAt: new Date().toISOString(),
    }),
    rows: async () => [columns.map((_, i) => i)],
  };
  const page = await boardAgent.previewBoardTable(ops, services, {
    id,
    nodeId: node.id,
  });
  expect(page).toMatchObject({
    totalColumns: 4,
    nextColumnOffset: null,
    result: {
      columns: [
        { id: "0" },
        { id: "6", name: "Скидка" },
        { id: "7" },
        { id: "2" },
      ],
    },
    rows: [[0, 6, 7, 2]],
  });
});

it("bounds oversized values, pins horizontal pages, and returns exact schema chunks without reading rows", async () => {
  const node = resultForChartSizing();
  const resultSetId = node.data.resultSetId!;
  const columns = Array.from({ length: 18 }, (_, i) => ({
    id: String(i),
    name: "📊".repeat(90) + i,
    type: "String",
  }));
  const services = {
    result: async () => ({
      id: resultSetId,
      source: node.data.source!,
      columns,
      rowCount: 1,
      byteCount: 200000,
      createdAt: new Date().toISOString(),
    }),
    rows: async () => [columns.map(() => "📊".repeat(2000))],
  };
  const { id, revision } = ops.createBoard({
    name: "Wide",
    document: { schemaVersion: 1, nodes: [node], edges: [] },
  });
  const input = { id, nodeId: node.id };
  const page = await boardAgent.previewBoardTable(ops, services, input);
  if (!("rows" in page)) throw Error("Expected preview");
  expect(Buffer.byteLength(JSON.stringify(JSON.stringify(page)))).toBeLessThan(
    8192,
  );
  expect(page.nextColumnOffset).toBeGreaterThan(0);
  expect(page.truncatedCells.length).toBeGreaterThan(0);
  await expect(
    boardAgent.previewBoardTable(ops, services, {
      ...input,
      columnOffset: page.nextColumnOffset,
    }),
  ).rejects.toMatchObject({ code: "BOARD_REVISION_REQUIRED" });
  let offset = 0,
    schema = "";
  for (;;) {
    const part = await boardAgent.previewBoardTable(
      ops,
      { ...services, rows: noSql.rows },
      { ...input, revision, format: "schema", offset },
    );
    if (!("sourceSchema" in part)) throw Error("Expected schema");
    schema += part.sourceSchema;
    if (part.nextOffset === null) break;
    offset = part.nextOffset;
  }
  expect(schema).toEqual(visualTableSourceSchema(columns));
});

it.each(["board", "presentation"] as const)(
  "copies only visible SQL values from a legacy %s without changing its dormant or active sheet",
  async (kind) => {
    const node = resultForChartSizing();
    const result = {
      id: node.data.resultSetId!,
      source: node.data.source!,
      columns: [{ id: "amount", name: "Amount", type: "Float64" }],
      rowCount: 1,
      byteCount: 8,
      createdAt: new Date().toISOString(),
    };
    db.query(
      "UPDATE result_sets SET columns=?2,row_count=1,byte_count=8 WHERE id=?1",
      [result.id, result.columns],
    );
    const services = {
      result: async () => result,
      rows: async () => [[800]],
    };
    const sheet = createResultVisualTable(result);
    sheet.edits.push({
      rowId: result.id + ":0",
      columnId: "amount",
      value: 999,
    });
    sheet.columns.push({
      id: "double",
      name: "Double",
      type: "number",
      formula: '"Amount" * 2',
    });
    const origin = ops.createBoard({ name: "Legacy", kind });
    node.slideId = origin.document.slides?.[0].id;
    node.data.view = "table";
    node.data.visualTable = sheet;
    node.data.visualTableEnabled = false;
    let source = ops.patchBoard(origin.id, {
      baseRevision: origin.revision,
      mutationId: randomUUID(),
      operations: [{ type: "add_node", node }],
    });
    if (kind === "presentation") {
      await boardAgent.patchBoardTable(ops, services, {
        id: source.id,
        nodeId: node.id,
        baseRevision: source.revision,
        mutationId: randomUUID(),
        appearance: { striped: true },
      });
      source = ops.board(source.id);
      expect(
        source.document.nodes.find((n) => n.id === node.id)?.data,
      ).toMatchObject({
        table: { appearance: { striped: true } },
        visualTableEnabled: false,
        visualTable: sheet,
      });
    }
    const target = ops.createBoard({
      name: "Copy",
      kind: kind === "board" ? "presentation" : "board",
    });
    boardAgent.copyBoardItems(ops, {
      id: target.id,
      baseRevision: target.revision,
      mutationId: randomUUID(),
      slideId: target.document.slides?.[0].id,
      sourceBoardId: source.id,
      sourceRevision: source.revision,
      items: [{ nodeId: node.id, newId: "copy", x: 30, y: 80 }],
    });
    const copy = ops
      .board(target.id)
      .document.nodes.find((n) => n.id === "copy");
    expect(copy?.data).toMatchObject({
      resultSetId: result.id,
      source: result.source,
      ...(kind === "board" && { visualTable: sheet, visualTableEnabled: true }),
    });
    const preview = await boardAgent.previewBoardTable(ops, services, {
      id: target.id,
      nodeId: "copy",
    });
    if (!("rows" in preview)) throw Error("Expected table rows");
    expect(preview.rows[0].map(Number)).toEqual(
      kind === "board" ? [999, 1998] : [800],
    );
    expect(ops.board(source.id)).toEqual(source);
  },
);

it("copies evidence into a deck with remapped edges and idempotent, revision-checked writes", () => {
  const origin = researchBoard();
  const sql = resultForChartSizing();
  const markdown = {
    ...note("method", 40, 50),
    data: {
      kind: "markdown",
      title: "Method",
      text:
        "[Source](" +
        formatAgentObjectLink({ kind: "query", id: randomUUID() }) +
        ")",
    },
  };
  const source = ops.patchBoard(origin.id, {
    baseRevision: origin.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "add_node", node: sql },
      { type: "add_node", node: markdown },
      { type: "add_edge", edge: { id: "e", source: "method", target: sql.id } },
    ],
  });
  const deck = ops.createBoard({ name: "Decision", kind: "presentation" });
  const args = {
    id: deck.id,
    baseRevision: deck.revision,
    mutationId: randomUUID(),
    slideId: deck.document.slides![0].id,
    sourceBoardId: source.id,
    sourceRevision: source.revision,
    items: source.document.nodes.map(({ id }, index) => ({
      nodeId: id,
      newId: "copy-" + id,
      x: index * 540,
      y: 120,
    })),
    edges: [{ edgeId: "e", newId: "copy-e" }],
  };
  expect(() =>
    boardAgent.copyBoardItems(ops, {
      ...args,
      sourceRevision: origin.revision,
    }),
  ).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
  expect(() =>
    boardAgent.copyBoardItems(ops, { ...args, items: args.items.slice(0, 1) }),
  ).toThrow(expect.objectContaining({ code: "INCOMPLETE_EDGE" }));
  expect(ops.board(deck.id)).toEqual(deck);
  const receipt = boardAgent.copyBoardItems(ops, args);
  expect(boardAgent.copyBoardItems(ops, args)).toEqual(receipt);
  expect(JSON.stringify(receipt)).not.toMatch(/Orders|SELECT|miracle:\/\//);
  const saved = ops.board(deck.id);
  expect(saved.revision).toBe(deck.revision + 1);
  for (const [index, original] of source.document.nodes.entries())
    expect(saved.document.nodes[index]).toMatchObject({
      id: "copy-" + original.id,
      slideId: args.slideId,
      data: original.data,
    });
  expect(saved.document.edges).toMatchObject([
    {
      id: "copy-e",
      source: "copy-method",
      target: "copy-result",
      slideId: args.slideId,
    },
  ]);
  expect(ops.board(source.id)).toEqual(source);
});

it("accepts full histogram sources and retains the point limit on unaggregated charts", () => {
  const node = resultForChartSizing();
  const resultId = node.data.resultSetId!;
  const chart = {
    kind: "histogram",
    x: "elapsed",
    y: [],
    binCount: 12,
    legend: true,
  } as const;
  const save = (kind: "histogram" | "line") =>
    ops.createBoard({
      name: "Duration",
      document: {
        schemaVersion: 1,
        edges: [],
        nodes: [{ ...node, data: { ...node.data, chart: { ...chart, kind } } }],
      },
    });
  const columns = [{ id: "elapsed", name: "Duration", type: "Float64" }];
  db.query("UPDATE result_sets SET columns=?2, row_count=50000 WHERE id=?1", [
    resultId,
    columns,
  ]);
  expect(save("histogram").document.nodes[0].data.chart).toEqual(chart);
  expect(() => save("line")).toThrow(/5000 точек/);
  node.data.visualTable = {
    version: 1,
    sourceResultSetId: resultId,
    sourceSchema: visualTableSourceSchema(columns),
    columns: [
      {
        id: "elapsed",
        sourceColumnId: "elapsed",
        name: "Duration",
        type: "number",
      },
    ],
    edits: [],
    filters: [{ columnId: "elapsed", op: "lt", value: "10" }],
  };
  expect(save("line").document.nodes[0].data.visualTable?.filters).toHaveLength(
    1,
  );
  db.query("UPDATE result_sets SET row_count=50001 WHERE id=?1", [resultId]);
  expect(() => save("histogram")).toThrow(/50 000 строк/);
});

it("sizes newly created and agent-added charts on each missing side, preserving supplied frames and idempotent responses", () => {
  const node = resultForChartSizing();
  const request = {
    name: "Dashboard",
    mutationId: randomUUID(),
    document: {
      schemaVersion: 1,
      nodes: [
        node,
        { ...node, id: "width", width: 777 },
        { ...node, id: "sized", width: 380, height: 220 },
      ],
      edges: [],
    },
  };
  const created = ops.createBoard(request);
  expect(created.document.nodes.map((n) => [n.width, n.height])).toEqual([
    [702, 455],
    [777, 455],
    [380, 220],
  ]);
  expect(ops.createBoard(request)).toEqual(created);
  const patch = {
    baseRevision: created.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "add_node", node: { ...node, id: "height", height: 250 } },
    ],
  };
  const added = ops.patchBoard(created.id, patch);
  expect(added.document.nodes.at(-1)).toMatchObject({
    width: 702,
    height: 250,
  });
  expect(ops.patchBoard(created.id, patch)).toEqual(added);
});

it("grows only first chart conversions of default tables and preserves full-snapshot undo and implicit legacy geometry", () => {
  const source = resultForChartSizing();
  const table = {
    ...source,
    width: 540,
    height: 350,
    data: { ...source.data, view: "table" as const },
  };
  const configured = { kind: "bar" as const, x: "x", y: ["y"], legend: true };
  const original = ops.createBoard({
    name: "Board",
    document: {
      schemaVersion: 1,
      edges: [],
      nodes: [
        table,
        { ...table, id: "manual", width: 415 },
        {
          ...table,
          id: "configured",
          data: { ...table.data, chart: configured },
        },
        { ...table, id: "explicit" },
      ],
    },
  });
  const operations = original.document.nodes.map((n) => ({
    type: "update_node",
    id: n.id,
    patch: {
      data: { view: "chart", chart: configured },
      ...(n.id === "explicit" ? { height: 200 } : {}),
    },
  }));
  const saved = ops.patchBoard(original.id, {
    baseRevision: original.revision,
    mutationId: randomUUID(),
    operations,
  });
  expect(saved.document.nodes.map((n) => [n.width, n.height])).toEqual([
    [702, 455],
    [415, 350],
    [540, 350],
    [540, 200],
  ]);
  const undone = ops.updateBoard(original.id, {
    baseRevision: saved.revision,
    document: original.document,
  });
  expect(undone.document).toEqual(original.document);
  const oldDocument = {
    ...undone.document,
    nodes: [{ ...source, id: "legacy" }],
  };
  const restored = ops.updateBoard(original.id, {
    baseRevision: undone.revision,
    document: oldDocument,
  });
  expect(restored.document).toEqual(oldDocument);
  const renamed = ops.patchBoard(original.id, {
    baseRevision: restored.revision,
    mutationId: randomUUID(),
    operations: [
      {
        type: "update_node",
        id: "legacy",
        patch: { data: { title: "Новое имя" } },
      },
    ],
  });
  expect(renamed.document.nodes[0].width).toBeUndefined();
  expect(renamed.document.nodes[0].height).toBeUndefined();
});

const savedAnalyticsCell = {
  path: "data/analytics.ipynb",
  name: "analytics.ipynb",
  last_modified: "2026-12-06T09:00:00Z",
  cellIndex: 2,
  outputs: [
    {
      output_type: "execute_result",
      data: {
        "text/html":
          "<table><tr><th>score</th><td>12 &amp; 15</td></tr></table><script>external()</script>",
      },
    },
    {
      output_type: "display_data",
      data: {
        "application/vnd.plotly.v1+json": { data: [{ type: "bar", y: [3] }] },
      },
    },
    {
      output_type: "display_data",
      data: {
        "image/png":
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6mQAAAAASUVORK5CYII=",
      },
    },
  ],
};

it("pins the whole saved Pandas, Plotly and Matplotlib cell using local assets and replays the board mutation exactly once", () => {
  const legacyNode = note("legacy", 10, 20, "Keep old metadata");
  legacyNode.data.outputs = { originalExtension: true };
  const board = ops.createBoard({
    name: "Notebook results",
    document: { schemaVersion: 1, nodes: [legacyNode], edges: [] },
  });
  const input = {
    boardId: board.id,
    mutationId: randomUUID(),
    baseRevision: board.revision,
    cellIndex: 2,
    x: -40,
    y: 120,
  };
  const pinned = pinNotebookOutput(store, ops, savedAnalyticsCell, input);
  expect(pinNotebookOutput(store, ops, savedAnalyticsCell, input)).toEqual(
    pinned,
  );
  const saved = ops.board(board.id);
  expect(saved.document.nodes).toHaveLength(3);
  const [legacy, table, plots] = saved.document.nodes;
  expect(pinned).toEqual({
    boardId: board.id,
    nodeId: input.mutationId,
    nodeIds: [table.id, plots.id],
    revision: board.revision + 1,
  });
  expect(legacy).toEqual(legacyNode);
  expect(table).toMatchObject({
    id: input.mutationId,
    position: { x: -40, y: 120 },
    data: {
      kind: "table",
      title: "",
      visualTable: {
        columns: [
          { name: "Индекс", type: "text" },
          { name: "Столбец 2", type: "text" },
        ],
        rows: [{ values: { c1: "score", c2: "12 & 15" } }],
      },
    },
  });
  expect(plots).toMatchObject({
    data: {
      kind: "notebook-output",
      title: "analytics.ipynb · ячейка 3",
      outputs: [
        { type: "plotly", figure: { data: [{ type: "bar", y: [3] }] } },
        {
          type: "image",
          image: {
            mimeType: "image/png",
            id: expect.stringMatching(/^[0-9a-f]{64}$/),
          },
        },
      ],
    },
  });
  expect(JSON.stringify(saved.document)).not.toMatch(/external|base64/);
  expect(() =>
    pinNotebookOutput(store, ops, savedAnalyticsCell, { ...input, x: 10 }),
  ).toThrow(/другими данными/);
  expect(() =>
    pinNotebookOutput(store, ops, savedAnalyticsCell, {
      ...input,
      mutationId: randomUUID(),
    }),
  ).toThrow(/Доска изменилась/);
});

it("rolls back image assets and the whole cell when an agent snapshot exceeds the board limit", () => {
  const board = ops.createBoard({ name: "Limits" });
  const large = {
    ...savedAnalyticsCell,
    outputs: [
      ...savedAnalyticsCell.outputs,
      { output_type: "stream", text: "я".repeat(1024 * 1024) },
    ],
  };
  expect(() =>
    pinNotebookOutput(store, ops, large, {
      boardId: board.id,
      mutationId: randomUUID(),
      baseRevision: board.revision,
      cellIndex: 2,
      x: 0,
      y: 0,
    }),
  ).toThrow(/слишком велика|Доска слишком большая/);
  expect(ops.board(board.id).revision).toBe(board.revision);
  expect(db.query("SELECT COUNT(*) AS n FROM board_images").rows[0].n).toBe(0);
});
