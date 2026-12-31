import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  applyBoardSpatial,
  readBoardScene,
  sceneInputSchema,
  spatialInputSchema,
} from "../src/server/board-agent";
import { Database, migrate } from "../src/server/db";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import type { Board, BoardEdge, BoardNode } from "../src/shared/types";

const ajv = new Ajv2020({ strict: false, validateFormats: false });
const valid = ajv.compile(spatialInputSchema);
const scene = ajv.compile(sceneInputSchema);
let ops: WorkspaceOperations;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "miracle-spatial-mcp-"));
  const db = new Database(join(root, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir: db.dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  ops = new WorkspaceOperations(store, async () => {});
});
afterEach(() => {
  ops.store.close();
  ops.store.db.close();
  rmSync(root, { recursive: true, force: true });
});

function card(id: string, x: number, y = 20): BoardNode {
  return {
    id,
    type: "artifact",
    position: { x, y },
    width: 60,
    height: 50,
    data: { kind: "text", title: id, text: "private", textStyle: { fontSize: 14 } },
  };
}
function frame(id: string, childIds: string[] = []): BoardNode {
  return {
    ...card(id, 0, 0),
    width: 400,
    height: 200,
    data: {
      kind: "frame",
      title: id,
      frame: {
        layout: "free",
        padding: 0,
        gap: 0,
        background: "#ffffff",
        childIds,
      },
    },
  };
}
function loose(id: string): BoardEdge {
  return { id, sourcePoint: { x: 10, y: 30 }, targetPoint: { x: 90, y: 50 } };
}
function board(nodes: BoardNode[], edges: BoardEdge[] = []) {
  return ops.createBoard({ name: "Board", document: { schemaVersion: 1, nodes, edges } });
}
function batch(base: Board, ...operations: object[]) {
  const request = {
    id: base.id,
    baseRevision: base.revision,
    mutationId: randomUUID(),
    operations,
  };
  expect(valid(request), JSON.stringify(operations)).toBe(true);
  return request;
}

it("previews and moves the same free-frame selection, preserving explicit membership", () => {
  const base = board([
    frame("f", ["child"]),
    card("child", 450),
    card("inside", 120),
    card("partial", 395),
    { ...card("g1", 150), groupId: "cross" },
    { ...card("g2", 600), groupId: "cross" },
    frame("peer"),
  ]);
  const focus = { id: base.id, nodeIds: ["f"], includeContents: true };
  expect(scene(focus)).toBe(true);
  const before = readBoardScene(ops, focus);
  expect(before.items.filter((i) => "included" in i && i.included).map((i) => i.id)).toEqual([
    "f",
    "child",
    "inside",
  ]);
  expect(JSON.stringify(before)).not.toContain("private");
  const request = batch(
    base,
    { type: "move", nodeIds: ["f"], dx: 50, dy: -10, withContents: true },
    { type: "resize", id: "f", width: 800, height: 400, withContents: true },
  );
  const receipt = applyBoardSpatial(ops, request);
  expect(receipt.changed.map((item) => item.id)).toEqual(["f", "child", "inside"]);
  expect(applyBoardSpatial(ops, request)).toEqual(receipt);
  const { nodes } = ops.board(base.id).document;
  expect(nodes[0].data.frame).toMatchObject({ childIds: ["child"] });
  expect(nodes[1].position).toEqual({ x: 950, y: 30 });
  expect(nodes[2]).toMatchObject({
    position: { x: 290, y: 30 },
    width: 120,
    height: 100,
    data: { text: "private", textStyle: { fontSize: 28 } },
  });
  expect(nodes.slice(3)).toEqual(base.document.nodes.slice(3));
});

it("groups, places and scales nodes and loose endpoints, then dissolves the group", () => {
  const base = board([card("a", 0), card("b", 100), card("c", 200)], [loose("line")]);
  const request = batch(
    base,
    { type: "group", nodeIds: ["a", "b"], edgeIds: ["line"] },
    { type: "place", id: "a", x: 30, y: 40, withContents: true },
    { type: "scale", nodeIds: ["b"], factor: 2, anchor: { x: 30, y: 40 } },
    { type: "layer", nodeIds: ["a"], direction: "up" },
  );
  expect(applyBoardSpatial(ops, request)).toMatchObject({ changedEdgeIds: ["line"] });
  const saved = ops.board(base.id);
  const groupId = saved.document.nodes[1].groupId;
  expect(groupId).toBeTruthy();
  expect(saved.document.nodes.map((item) => item.id)).toEqual(["c", "a", "b"]);
  expect(saved.document.nodes[2]).toMatchObject({ groupId, position: { x: 230, y: 40 } });
  expect(saved.document.edges[0]).toMatchObject({
    groupId,
    sourcePoint: { x: 50, y: 60 },
    targetPoint: { x: 210, y: 100 },
  });
  const preview = readBoardScene(ops, { id: base.id, nodeIds: ["a"], includeContents: true });
  expect(preview.items).toMatchObject([
    { id: "a", groupId, layer: 2, included: true },
    { id: "b", groupId, layer: 3, included: true },
    { id: "line", groupId, layer: 1, included: true },
    { id: "c", layer: 1 },
  ]);
  applyBoardSpatial(ops, batch(saved, { type: "ungroup", nodeIds: ["b"] }));
  expect(JSON.stringify(ops.board(base.id).document)).not.toContain("groupId");
});

it.each([false, true])("moves a frame child's entire group regardless of layer order (reversed %s)", (reverse) => {
  const pair = [
    { ...card("a", 30), groupId: "g" },
    { ...card("b", 550), groupId: "g" },
  ];
  const base = board(
    [frame("f", ["a"]), ...(reverse ? pair.reverse() : pair)],
    [{ ...loose("line"), groupId: "g" }],
  );
  const preview = readBoardScene(ops, { id: base.id, nodeIds: ["f"], includeContents: true });
  expect(preview.items.filter((item) => "included" in item && item.included)
    .map((item) => item.id).sort()).toEqual(["a", "b", "f", "line"]);

  const request = batch(base, { type: "move", nodeIds: ["f"], withContents: true, dx: 50, dy: 0 });
  const worker = {
    chatId: randomUUID(), turnId: randomUUID(), isActive: () => true,
    worker: {
      id: randomUUID(), name: "spatial", color: 2, boardId: base.id,
      nodeIds: ["f", "a"], edgeIds: ["line"],
    },
  };
  expect(() => ops.store.work.runAs(worker, () => applyBoardSpatial(ops, request)))
    .toThrow(expect.objectContaining({ code: "AGENT_WORK_SCOPE" }));
  expect(ops.board(base.id)).toEqual(base);
  applyBoardSpatial(ops, request);
  const { nodes, edges } = ops.board(base.id).document;
  expect(Object.fromEntries(nodes.map((n) => [n.id, n.position.x]))).toEqual({ f: 50, a: 80, b: 600 });
  expect(edges[0]).toMatchObject({ sourcePoint: { x: 60, y: 30 }, targetPoint: { x: 140, y: 50 } });
});

it("follows groups through nested frame children for preview, scaling and resizing", () => {
  const base = board([
    frame("f", ["a"]),
    { ...card("a", 30), groupId: "g" },
    { ...frame("nested", ["c"]), position: { x: 500, y: 0 }, groupId: "g" },
    { ...card("c", 530), groupId: "h" },
    { ...card("d", 1000), groupId: "h" },
  ], [{ ...loose("line"), groupId: "h" }]);
  const preview = readBoardScene(ops, { id: base.id, nodeIds: ["f"], includeContents: true });
  expect(preview.items.filter((item) => "included" in item && item.included)
    .map((item) => item.id)).toEqual(["f", "a", "nested", "c", "d", "line"]);
  applyBoardSpatial(ops, batch(base,
    { type: "scale", nodeIds: ["f"], anchor: { x: 0, y: 0 }, factor: 2 },
    { type: "resize", id: "f", width: 1600, height: 800, withContents: true },
  ));
  const { nodes, edges } = ops.board(base.id).document;
  expect(nodes.map((node) => node.position.x)).toEqual([0, 120, 2000, 2120, 4000]);
  expect(edges[0]).toMatchObject({ sourcePoint: { x: 40, y: 120 }, targetPoint: { x: 360, y: 200 } });
});

it("scales a grouped loose endpoint attached to the resized frame itself", () => {
  const base = board(
    [{ ...frame("f", ["a"]), groupId: "g" }, { ...card("a", 30), groupId: "g" }],
    [{ id: "line", groupId: "g", source: "f", targetPoint: { x: 10, y: 15 } }],
  );
  const preview = readBoardScene(ops, { id: base.id, nodeIds: ["f"], includeContents: true });
  expect(preview.items).toContainEqual(expect.objectContaining({ id: "line", included: true }));
  applyBoardSpatial(ops, batch(base, {
    type: "resize", id: "f", width: 800, height: 600, withContents: true,
  }));
  expect(ops.board(base.id).document.edges[0]).toMatchObject({
    source: "f", targetPoint: { x: 20, y: 45 },
  });
});

it("rejects a partial group translation when an external auto-layout keeps one member fixed", () => {
  const row = frame("row", ["a"]);
  row.data.frame!.layout = "row";
  const base = board([
    row,
    { ...card("a", 30), groupId: "g" },
    { ...card("b", 550), groupId: "g" },
  ], [{ ...loose("line"), groupId: "g" }]);
  const move = { type: "move", nodeIds: ["a"], dx: 50, dy: 0, withContents: true };
  expect(() => applyBoardSpatial(ops, batch(base, move)))
    .toThrow(expect.objectContaining({ code: "BOARD_GROUP_LAYOUT" }));
  expect(ops.board(base.id)).toEqual(base);
  applyBoardSpatial(ops, batch(base, { ...move, nodeIds: ["row"] }));
  expect(ops.board(base.id).document.edges[0].sourcePoint?.x).toBe(60);
});

it.each([
  { type: "scale", nodeIds: ["f"], factor: 2, anchor: { x: 0, y: 0 } },
  { type: "resize", id: "f", width: 800, withContents: true },
  { type: "move", nodeIds: ["f"], dx: 50, dy: 0, withContents: true },
])("leaves a different slide's legacy auto-layout untouched on $type", (op) => {
  const old = frame("old", ["other"]);
  const base = ops.createBoard({
    name: "Deck",
    document: {
      schemaVersion: 1,
      kind: "presentation",
      slides: ["s", "t"].map((id) => ({ id, title: id, background: "#ffffff" })),
      nodes: [
        { ...frame("f", ["a"]), slideId: "s" },
        { ...old, slideId: "t", data: { ...old.data, frame: { ...old.data.frame, layout: "row" } } },
        { ...card("a", 30), slideId: "s" },
        { ...card("other", 235), slideId: "t" },
      ],
      edges: [],
    },
  });
  // Simulate older dimensions saved before the current auto-layout calculation.
  const stored = structuredClone(base.document);
  stored.nodes[1].width = 400;
  stored.nodes[3].position.x = 235;
  ops.store.db.query("UPDATE boards SET document=?2 WHERE id=?1", [base.id, stored]);
  const receipt = applyBoardSpatial(ops, batch(base, op));
  expect(receipt.changed.map((node) => node.id)).toEqual(["f", "a"]);
  const { nodes } = ops.board(base.id).document;
  expect(nodes.map((node) => node.id)).toEqual(["f", "old", "a", "other"]);
  expect(nodes[1]).toEqual(stored.nodes[1]);
  expect(nodes[3]).toEqual(stored.nodes[3]);
});

it("uses the focused slide for MCP overflow and grid placement in a mixed-size deck", () => {
  const original = { id: "wide", title: "Wide", background: "#ffffff" };
  const base = ops.createBoard({
    name: "Deck",
    document: {
      schemaVersion: 1,
      kind: "presentation",
      slides: [original, { ...original, id: "small", width: 400, height: 600, lockAspectRatio: true }],
      nodes: [{ ...card("a", 490, 570), slideId: "small" }],
      edges: [],
    },
  });
  const list = readBoardScene(ops, { id: base.id });
  expect(list.frame).toBeUndefined();
  expect(list.items).toMatchObject([
    { id: "wide", width: 1600, height: 900 },
    { id: "small", width: 400, height: 600, lockAspectRatio: true },
  ]);
  expect(readBoardScene(ops, { id: base.id, nodeIds: ["a"] })).toMatchObject({
    frame: { x: 0, y: 0, right: 400, bottom: 600 },
    items: [{ id: "a", outsideSlide: true }],
  });
  applyBoardSpatial(ops, batch(base, { type: "snap_to_grid", nodeIds: ["a"] }));
  const cardAfter = ops.board(base.id).document.nodes[0];
  expect(cardAfter.position).toEqual({ x: 260, y: 490 });
});

it("isolates frames by depth, connectors by canvas, and reports overflow in slide coordinates", () => {
  const on = (item: BoardNode, slideId = "s") => ({ ...item, slideId });
  const base = ops.createBoard({
    name: "Deck",
    document: {
      schemaVersion: 1,
      kind: "presentation",
      slides: ["s", "t"].map((id) => ({ id, title: id, background: "#ffffff" })),
      nodes: [
        on(frame("p", ["child"])),
        on(frame("child")),
        on(card("a", 1580)),
        on(card("z", 10), "t"),
        on(frame("q")),
      ],
      edges: ["s", "t", "s"].map((slideId, i) => ({ ...loose("edge" + i), slideId })),
    },
  });
  const request = batch(
    base,
    { type: "layer", nodeIds: ["p"], direction: "up" },
    { type: "edge_layer", edgeId: "edge2", direction: "down" },
  );
  applyBoardSpatial(ops, request);
  const current = ops.board(base.id);
  expect(current.document.nodes.map((n) => n.id)).toEqual(["q", "child", "a", "z", "p"]);
  expect(current.document.edges.map((e) => e.id)).toEqual(["edge2", "edge1", "edge0"]);
  expect(readBoardScene(ops, { id: base.id, slideId: "s" })).toMatchObject({
    frame: { x: 0, y: 0, right: 1600, bottom: 900 },
    items: [
      { id: "q", layer: 1, frameDepth: 0 },
      { id: "child", layer: 1, frameDepth: 1, parentId: "p" },
      { id: "a", layer: 1, outsideSlide: true },
      { id: "p", layer: 2, frameDepth: 0 },
      { id: "edge2", layer: 1 },
      { id: "edge0", layer: 2 },
    ],
  });
  expect(() =>
    applyBoardSpatial(ops, batch(current, { type: "group", nodeIds: ["z", "a"] })),
  ).toThrow(expect.objectContaining({ code: "BOARD_SLIDE_MISMATCH" }));
});

it("rejects implicit edits outside the worker assignment or across another chat's lock", () => {
  const base = board([frame("f"), card("a", 10), card("b", 100)], [loose("l"), loose("m")]);
  const actor = { chatId: randomUUID(), turnId: randomUUID(), isActive: () => true };
  const worker = {
    ...actor,
    worker: {
      id: randomUUID(),
      name: "spatial",
      color: 2,
      boardId: base.id,
      nodeIds: ["a", "f"],
      edgeIds: ["l"],
    },
  };
  for (const op of [
    { type: "layer", nodeIds: ["a"], direction: "up" },
    { type: "edge_layer", edgeId: "l", direction: "up" },
    { type: "move", nodeIds: ["f"], dx: 20, dy: 0, withContents: true },
    { type: "resize", id: "f", width: 800, withContents: true },
    { type: "group", nodeIds: ["a", "b"] },
  ]) {
    const request = batch(base, op);
    expect(() => ops.store.work.runAs(worker, () => applyBoardSpatial(ops, request))).toThrow(
      expect.objectContaining({ code: "AGENT_WORK_SCOPE" }),
    );
  }
  ops.store.work.runAs(actor, () =>
    ops.store.work.begin([{ kind: "board-node", boardId: base.id, id: "b" }]),
  );
  expect(() =>
    applyBoardSpatial(
      ops,
      batch(
        base,
        { type: "edge_layer", edgeId: "l", direction: "up" },
        { type: "layer", nodeIds: ["a"], direction: "up" },
      ),
    ),
  ).toThrow(expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
  expect(ops.board(base.id)).toEqual(base);
});

it("does not silently exceed the operation limit through inferred membership", () => {
  const base = board([frame("f"), ...Array.from({ length: 32 }, (_, i) => card("n" + i, i))]);
  const resize = { type: "resize", id: "f", width: 600, withContents: true };
  expect(() => applyBoardSpatial(ops, batch(base, resize))).toThrow(
    expect.objectContaining({ code: "TOO_MANY_BOARD_ITEMS" }),
  );
  expect(ops.board(base.id)).toEqual(base);
  const request = batch(base, { ...resize, withContents: false });
  expect(applyBoardSpatial(ops, request).changed.map((node) => node.id)).toEqual(["f"]);
});

it("keeps a large response bounded and explicitly marks the saved changes omitted from it", () => {
  const ids = Array.from({ length: 32 }, (_, i) => String(i) + "長".repeat(180));
  const base = board(ids.map((id) => card(id, 20)));
  const request = batch(base, { type: "move", nodeIds: ids, dx: 21, dy: 0 });
  const receipt = applyBoardSpatial(ops, request);
  expect(receipt).toMatchObject({ truncated: true, changedNodeCount: 32, changedEdgeCount: 0 });
  expect(receipt.changed.length).toBeGreaterThan(0);
  expect(receipt.changed.length).toBeLessThan(32);
  expect(Buffer.byteLength(JSON.stringify(JSON.stringify(receipt)))).toBeLessThanOrEqual(8192);
  expect(ops.board(base.id).document.nodes.every((node) => node.position.x === 41)).toBe(true);
  expect(applyBoardSpatial(ops, request)).toEqual(receipt);
});

it("rejects malformed spatial operations in both discovery and execution", () => {
  const base = board([card("a", 0), card("b", 100)]);
  const envelope = batch(base, { type: "group", nodeIds: ["a", "b"] });
  for (const op of [
    { type: "group", nodeIds: ["a"] },
    { type: "group", nodeIds: ["a", "a"] },
    { type: "ungroup", nodeIds: [] },
    { type: "scale", nodeIds: ["a"], factor: 0, anchor: { x: 0, y: 0 } },
    { type: "layer", nodeIds: ["a"], direction: "back" },
    { type: "edge_layer", id: "x", direction: "up" },
  ]) {
    const request = { ...envelope, operations: [op] };
    expect(valid(request)).toBe(false);
    expect(() => applyBoardSpatial(ops, request)).toThrow();
  }
  expect(ops.board(base.id)).toEqual(base);
});
