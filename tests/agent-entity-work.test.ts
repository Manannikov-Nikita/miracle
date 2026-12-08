import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import Ajv2020 from "ajv/dist/2020";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore } from "../src/server/project-store";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { startAgentTurn } from "../src/server/agents/adapter";
import { callMiracleTool } from "../src/server/agents/tools";
import { registerProjectRoutes } from "../src/server/project-routes";
import type { Board, BoardDocument } from "../src/shared/types";

vi.mock("../src/server/agents/adapter", () => ({ startAgentTurn: vi.fn() }));
let root: string,
  db: Database,
  store: ProjectStore,
  operations: WorkspaceOperations;
let manager: AgentManager, chatId: string, connectionId: string;
let finish: () => void;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-entity-work-")));
  const dataDir = join(root, ".miracle");
  mkdirSync(dataDir);
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  db = new Database(dataDir);
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  connectionId = randomUUID();
  operations = new WorkspaceOperations(store, async () => {});
  manager = new AgentManager(
    store,
    operations,
    {} as AgentToolServices,
    () => "http://127.0.0.1",
  );
  const profile = store.saveProfile({
    name: "Fixture",
    provider: "codex",
    command: "codex",
  });
  chatId = store.createChat({ profileId: profile.id }).id;
  vi.mocked(startAgentTurn).mockImplementation(() => ({
    completion: new Promise((resolve) => {
      finish = () => resolve({});
    }),
    cancel: async () => finish(),
    respond: () => {},
  }));
});
afterEach(async () => {
  await manager.close();
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
const node = (id: string) => ({
  id,
  type: "artifact" as const,
  position: { x: 0, y: 0 },
  data: { kind: "note" as const, title: id, text: "original" },
});
const board = () =>
  operations.createBoard({
    name: "Board",
    document: {
      schemaVersion: 1,
      nodes: [node("a"), node("b"), node("c")],
      edges: [{ id: "ab", source: "a", target: "b" }],
    },
  });
const edit = (
  document: BoardDocument,
  id: string,
  text: string,
): BoardDocument => ({
  ...document,
  nodes: document.nodes.map((n) =>
    n.id === id ? { ...n, data: { ...n.data, text } } : n,
  ),
});
async function start(context = {}) {
  manager.start(chatId, {
    content: "Work",
    context,
    clientRequestId: randomUUID(),
  });
  await Promise.resolve();
  return manager.active!;
}
const call = (name: string, input: unknown) =>
  callMiracleTool(manager, manager.active!, name, input);
const save = (base: Board, document: BoardDocument) =>
  operations.updateBoard(base.id, {
    baseRevision: base.revision,
    mutationId: randomUUID(),
    document,
  });

it("merges stale full saves of different blocks while rejecting stale edits of the same block", () => {
  const base = board();
  save(base, edit(base.document, "a", "agent"));
  const merged = save(base, edit(base.document, "b", "user"));
  expect(merged.document.nodes.map((n) => n.data.text)).toEqual([
    "agent",
    "user",
    "original",
  ]);
  expect(() => save(base, edit(base.document, "a", "stale"))).toThrow(/измен/);
  expect(operations.board(base.id)).toEqual(merged);
});

it("locks only claimed blocks and incident edges, then releases them on completion", async () => {
  const base = board();
  const active = await start({ boardId: base.id });
  save(base, edit(base.document, "c", "context stays editable"));
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  const current = operations.board(base.id);
  expect(() => save(current, edit(current.document, "a", "blocked"))).toThrow(
    expect.objectContaining({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" }),
  );
  let independent = save(current, edit(current.document, "c", "allowed"));
  expect(independent.document.nodes[2].data.text).toBe("allowed");
  independent = save(
    independent,
    edit(independent.document, "b", "neighbor stays editable"),
  );
  expect(independent.document.nodes[1].data.text).toBe(
    "neighbor stays editable",
  );
  expect(() =>
    save(independent, {
      ...independent.document,
      nodes: independent.document.nodes.filter((n) => n.id !== "b"),
      edges: [],
    }),
  ).toThrow(expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
  expect(() =>
    save(independent, {
      ...independent.document,
      edges: [
        ...independent.document.edges,
        { id: "new", source: "c", target: "a" },
      ],
    }),
  ).toThrow(expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
  const snapshot = store
    .since(0)
    .filter((e) => e.type === "agent.work")
    .at(-1)!;
  expect((snapshot.data as any).locks.map((l: any) => l.target)).toEqual(
    expect.arrayContaining([
      { kind: "board-node", boardId: base.id, id: "a" },
      { kind: "board-edge", boardId: base.id, id: "ab" },
    ]),
  );
  finish();
  await active.completion;
  expect(
    save(independent, edit(independent.document, "a", "unlocked")).document
      .nodes[0].data.text,
  ).toBe("unlocked");
  expect(
    store
      .since(0)
      .filter((e) => e.type === "agent.work")
      .at(-1)?.data,
  ).toEqual({ locks: [] });
});

it("reports the missing boardId on a child claim and requires it in tool discovery", async () => {
  const active = await start();
  const tool = manager
    .availableTools(active)
    .find((item) => item.name === "begin_entity_work")!;
  const validate = new Ajv2020({
    strict: false,
    validateFormats: false,
  }).compile(tool.inputSchema);
  const boardId = randomUUID();
  for (const kind of ["board-node", "board-edge", "board-slide"]) {
    const entities = [{ kind, id: "target" }];
    await expect(call("begin_entity_work", { entities })).rejects.toMatchObject(
      {
        issues: [expect.objectContaining({ path: ["entities", 0, "boardId"] })],
      },
    );
    expect(validate({ entities })).toBe(false);
    expect(validate({ entities: [{ kind, id: "target", boardId }] })).toBe(
      true,
    );
  }
  expect(validate({ entities: [{ kind: "board", id: boardId }] })).toBe(true);
  expect(store.work.snapshot().locks).toEqual([]);
});

it("keeps board claim receipts small and distinguishes lock revisions from editable board revisions", async () => {
  const base = board();
  await start({ boardId: base.id });
  const entities = [{ kind: "board-node", boardId: base.id, id: "a" }];
  const claim = await call("begin_entity_work", { entities });
  expect(claim).toEqual({
    compact: true,
    lockRevision: expect.any(Number),
    requestedCount: 1,
    heldByCaller: { "board-node": 1, "board-edge": 1 },
  });
  const details = await call("begin_entity_work", {
    entities,
    response: "locks",
  });
  expect(details).toEqual({
    revision: expect.any(Number),
    locks: store.work.snapshot().locks,
  });
  expect(await call("end_entity_work", { entities })).toMatchObject({
    heldByCaller: {},
  });
});

it("rebases agent patches on their historical base and reads stable board pages", async () => {
  const base = board();
  await start();
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  save(base, edit(base.document, "b", "user"));
  const updated = (await call("board_patch", {
    response: "document",
    id: base.id,
    baseRevision: base.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "update_node", id: "a", patch: { data: { text: "agent" } } },
    ],
  })) as Board;
  expect(updated.document.nodes.map((n) => n.data.text)).toEqual([
    "agent",
    "user",
    "original",
  ]);
  const original = (await call("read_board", {
    format: "document",
    id: base.id,
    revision: base.revision,
  })) as Board;
  expect(original.document).toEqual(base.document);
});

it("reports ownership before stale revision for pending user writes to a locked block", async () => {
  const base = board();
  await start();
  await call("board_patch", {
    id: base.id,
    baseRevision: base.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "update_node", id: "a", patch: { data: { text: "agent" } } },
    ],
  });
  expect(() =>
    save(base, edit(base.document, "a", "pending user draft")),
  ).toThrow(
    expect.objectContaining({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" }),
  );
});

it("protects editor/query aliases and auto-claims agent edits", async () => {
  const query = await operations.saveQuery({
    name: "Query",
    sql: "select 1",
    connectionId,
  });
  const editor = store.createEditor({
    name: query.name,
    sql: query.sql,
    connectionId,
    queryId: query.id,
    queryRevision: query.revision,
  });
  await start();
  await call("edit_editor", {
    id: editor.id,
    sql: "select 2",
    baseRevision: editor.revision,
    mutationId: randomUUID(),
  });
  await expect(
    operations.saveQuery(
      { ...query, sql: "select 3", baseRevision: query.revision },
      query.id,
    ),
  ).rejects.toMatchObject({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" });
  const current = store.editor(editor.id);
  expect(() =>
    store.deleteEditor(editor.id, {
      baseRevision: current.revision,
      mutationId: randomUUID(),
    }),
  ).toThrow(expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
  await call("end_entity_work", {
    entities: [{ kind: "editor", id: editor.id }],
  });
  await expect(
    operations.saveQuery(
      { ...query, sql: "select 3", baseRevision: query.revision },
      query.id,
    ),
  ).resolves.toMatchObject({ sql: "select 3" });
});

it("fences a saved query waiting on connection validation after cancellation", async () => {
  const query = await operations.saveQuery({
    name: "Query",
    sql: "select 1",
    connectionId,
  });
  let resume!: () => void;
  const delayed = new WorkspaceOperations(
    store,
    () =>
      new Promise((resolve) => {
        resume = () => resolve(undefined);
      }),
  );
  manager = new AgentManager(
    store,
    delayed,
    {} as AgentToolServices,
    () => "http://127.0.0.1",
  );
  const active = await start();
  const pending = call("save_query", {
    ...query,
    sql: "select late",
    baseRevision: query.revision,
    mutationId: randomUUID(),
  });
  const rejected = expect(pending).rejects.toMatchObject({
    code: "AGENT_TASK_ENDED",
  });
  await manager.cancel(active.turn.id);
  resume();
  await rejected;
  expect(operations.query(query.id).sql).toBe("select 1");
});

it("exposes authoritative work snapshots and protects project file saves", async () => {
  writeFileSync(join(root, "note.md"), "original");
  await start();
  const app = Fastify();
  registerProjectRoutes(app, store, () => {});
  try {
    const file = (
      await app.inject({ method: "GET", url: "/api/project/file?path=note.md" })
    ).json();
    await call("begin_entity_work", {
      entities: [{ kind: "file", id: "note.md" }],
    });
    const locked = await app.inject({
      method: "PUT",
      url: "/api/project/file?path=note.md",
      payload: { content: "user", baseRevision: file.revision },
    });
    expect(locked.statusCode).toBe(423);
    const snapshot = (
      await app.inject({ method: "GET", url: "/api/agent-work" })
    ).json();
    expect(snapshot.locks).toHaveLength(1);
    expect(snapshot.revision).toBe(store.since(0).at(-1)!.id);
    await call("end_entity_work", {
      entities: [{ kind: "file", id: "note.md" }],
    });
    expect(
      (await app.inject({ method: "GET", url: "/api/agent-work" })).json()
        .locks,
    ).toEqual([]);
  } finally {
    await app.close();
  }
});

it("clears persisted claims when an interrupted task is recovered at startup", async () => {
  const base = board();
  const active = await start();
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  new AgentManager(
    store,
    operations,
    {} as AgentToolServices,
    () => "http://127.0.0.1",
  );
  expect(store.turn(active.turn.id).status).toBe("interrupted");
  expect(
    store
      .since(0)
      .filter((e) => e.type === "agent.work")
      .at(-1)?.data,
  ).toEqual({ locks: [] });
});

it("keeps claims until a cancelled native process has stopped", async () => {
  let stopped!: () => void;
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: new Promise((resolve) => {
      finish = () => resolve({});
    }),
    cancel: () =>
      new Promise<void>((resolve) => {
        stopped = () => {
          finish();
          resolve();
        };
      }),
    respond: () => {},
  }));
  const base = board();
  const active = await start();
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  const cancelling = manager.cancel(active.turn.id);
  try {
    expect(() => save(base, edit(base.document, "a", "too soon"))).toThrow(
      expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
    );
  } finally {
    stopped();
    await cancelling;
  }
  expect(
    save(base, edit(base.document, "a", "after stop")).document.nodes[0].data
      .text,
  ).toBe("after stop");
});

it("allows opening a locked saved query while protecting edits in its new editor view", async () => {
  const query = await operations.saveQuery({
    name: "Query",
    sql: "select 1",
    connectionId,
  });
  await start();
  await call("begin_entity_work", {
    entities: [{ kind: "query", id: query.id }],
  });
  const opened = store.createEditor({
    name: query.name,
    sql: query.sql,
    connectionId,
    queryId: query.id,
    queryRevision: query.revision,
  });
  expect(opened.sql).toBe("select 1");
  expect(() =>
    store.updateEditor(opened.id, {
      sql: "select 2",
      baseRevision: opened.revision,
      mutationId: randomUUID(),
    }),
  ).toThrow(expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
});

it("releases a node's dependent claims without releasing independently claimed edge work", async () => {
  const base = board();
  await start();
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  await call("begin_entity_work", {
    entities: [{ kind: "board-edge", boardId: base.id, id: "ab" }],
  });
  await call("end_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  const saved = save(base, edit(base.document, "a", "released"));
  expect(() => save(saved, { ...saved.document, edges: [] })).toThrow(
    expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
  );
  await call("end_entity_work", {
    entities: [{ kind: "board-edge", boardId: base.id, id: "ab" }],
  });
  expect(save(saved, { ...saved.document, edges: [] }).document.edges).toEqual(
    [],
  );
});

const slide = (id: string, title = id) => ({
  id,
  title,
  background: "#ffffff",
});
const presentation = () =>
  operations.createBoard({
    name: "Presentation",
    kind: "presentation",
    document: {
      schemaVersion: 1,
      kind: "presentation",
      slides: [slide("a"), slide("b")],
      nodes: [
        { ...node("block-a"), slideId: "a" },
        { ...node("block-b"), slideId: "b" },
      ],
      edges: [],
    },
  });
const patch = (base: Board, operations: unknown[]) => ({
  response: "document",
  id: base.id,
  baseRevision: base.revision,
  mutationId: randomUUID(),
  operations,
});

it("creates a one-slide presentation idempotently and lists canvas kinds separately", () => {
  const plain = board();
  const input = {
    name: "Deck",
    kind: "presentation",
    mutationId: randomUUID(),
  };
  const deck = operations.createBoard(input);
  expect(deck.document).toMatchObject({
    kind: "presentation",
    slides: [
      expect.objectContaining({
        id: expect.any(String),
        background: "#ffffff",
      }),
    ],
    nodes: [],
    edges: [],
  });
  expect(operations.createBoard(input)).toEqual(deck);
  expect(operations.boards("board")).toMatchObject([
    { id: plain.id, kind: "board" },
  ]);
  expect(operations.boards("presentation")).toMatchObject([
    { id: deck.id, kind: "presentation" },
  ]);
});

it("rejects conversion between document kinds", () => {
  const deck = presentation();
  expect(() => save(deck, { schemaVersion: 1, nodes: [], edges: [] })).toThrow(
    expect.objectContaining({ statusCode: 400 }),
  );
  expect(operations.board(deck.id)).toEqual(deck);
});

it("uses the exact selected slide in MCP context and rejects a block on another slide", async () => {
  const deck = presentation();
  expect(() =>
    manager.start(chatId, {
      content: "Work",
      clientRequestId: randomUUID(),
      context: {
        boardId: deck.id,
        slideId: "a",
        boardNodes: [{ id: "block-b", title: "stale" }],
      },
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_BOARD_REFERENCE" }));
  await start({
    boardId: deck.id,
    slideId: "a",
    boardNodes: [{ id: "block-a", title: "stale" }],
  });
  expect(await call("project_context", {})).toMatchObject({
    targets: {
      boardId: deck.id,
      slideId: "a",
      boardNodes: [{ id: "block-a", title: "block-a" }],
    },
  });
});

it("creates, filters, and patches slides through MCP using revisioned operations", async () => {
  const plain = board();
  await start();
  const created = (await call("create_board", {
    response: "document",
    name: "Deck",
    kind: "presentation",
    mutationId: randomUUID(),
  })) as Board;
  expect(await call("list_boards", { kind: "board" })).toMatchObject([
    { id: plain.id },
  ]);
  expect(await call("list_boards", { kind: "presentation" })).toMatchObject([
    { id: created.id },
  ]);
  const firstId = created.document.slides![0].id;
  const mutation = patch(created, [
    { type: "add_slide", slide: slide("extra", "New") },
    { type: "update_slide", id: "extra", patch: { background: "#112233" } },
    { type: "reorder_slides", slideIds: ["extra", firstId] },
  ]);
  const result = (await call("board_patch", mutation)) as Board;
  expect(result.document.slides).toMatchObject([
    { id: "extra", title: "New", background: "#112233" },
    { id: firstId },
  ]);
  expect(await call("board_patch", mutation)).toEqual(result);
  const removed = (await call(
    "board_patch",
    patch(result, [{ type: "remove_slide", id: firstId }]),
  )) as Board;
  expect(removed.document.slides?.map(({ id }) => id)).toEqual(["extra"]);
  await expect(
    call(
      "board_patch",
      patch(removed, [{ type: "remove_slide", id: "extra" }]),
    ),
  ).rejects.toThrow();
  expect(operations.board(created.id)).toEqual(removed);
});

it("keeps slide metadata claims separate from block edits and slide ordering", async () => {
  const deck = presentation();
  await start({ boardId: deck.id, slideId: "a" });
  await call("begin_entity_work", {
    entities: [{ kind: "board-slide", boardId: deck.id, id: "a" }],
  });
  let current = save(deck, edit(deck.document, "block-a", "allowed"));
  current = operations.patchBoard(
    deck.id,
    patch(current, [
      { type: "reorder_slides", slideIds: ["b", "a"] },
      { type: "update_slide", id: "b", patch: { title: "unrelated" } },
    ]),
  );
  for (const operation of [
    { type: "update_slide", id: "a", patch: { title: "blocked" } },
    { type: "remove_slide", id: "a" },
  ]) {
    expect(() =>
      operations.patchBoard(deck.id, patch(current, [operation])),
    ).toThrow(
      expect.objectContaining({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" }),
    );
  }
  expect(operations.board(deck.id)).toEqual(current);
});

it("checks every child claim before removing a slide and leaves unrelated slide edits available", async () => {
  const deck = presentation();
  await start({ boardId: deck.id, slideId: "a" });
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: deck.id, id: "block-a" }],
  });
  const current = operations.patchBoard(
    deck.id,
    patch(deck, [
      { type: "update_slide", id: "a", patch: { title: "metadata allowed" } },
    ]),
  );
  expect(() =>
    operations.patchBoard(
      deck.id,
      patch(current, [{ type: "remove_slide", id: "a" }]),
    ),
  ).toThrow(
    expect.objectContaining({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" }),
  );
  const otherRemoved = operations.patchBoard(
    deck.id,
    patch(current, [{ type: "remove_slide", id: "b" }]),
  );
  expect(otherRemoved.document.nodes.map(({ id }) => id)).toEqual(["block-a"]);
});

it("rejects a stale slide removal after a remote child is added", () => {
  const deck = presentation();
  const current = operations.patchBoard(
    deck.id,
    patch(deck, [{ type: "add_node", node: { ...node("new"), slideId: "a" } }]),
  );
  expect(() =>
    operations.patchBoard(
      deck.id,
      patch(deck, [{ type: "remove_slide", id: "a" }]),
    ),
  ).toThrow(
    expect.objectContaining({ statusCode: 409, code: "REVISION_CONFLICT" }),
  );
  expect(operations.board(deck.id)).toEqual(current);
});

it("replays a pre-presentation board creation request with the legacy default document", () => {
  const created = operations.createBoard({ name: "Legacy" });
  const mutationId = randomUUID();
  store.once(
    "board:new",
    mutationId,
    {
      name: "Legacy",
      document: { schemaVersion: 1, nodes: [], edges: [] },
      mutationId,
    },
    () => created,
  );
  expect(operations.createBoard({ name: "Legacy", mutationId })).toEqual(
    created,
  );
  expect(operations.boards()).toHaveLength(1);
});

it("loads each board once per ownership operation and sees new incident edges on the next operation", () => {
  const base = board();
  const other = board();
  const targets = [
    ...["a", "b", "c"].map((id) => ({
      kind: "board-node" as const,
      boardId: base.id,
      id,
    })),
    ...["a", "b"].map((id) => ({
      kind: "board-node" as const,
      boardId: other.id,
      id,
    })),
  ];
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  const queried = vi.spyOn(db, "query");
  const boardReads = () =>
    queried.mock.calls.flatMap(([sql, params]) =>
      sql === "SELECT document FROM boards WHERE id=?1" ? [params?.[0]] : [],
    );
  const ids = (items: { id: string }[]) => items.map(({ id }) => id).sort();
  const expected = ["a", "a", "ab", "ab", "b", "b", "c"];
  try {
    expect(ids(store.work.boardReservation(targets))).toEqual(expected);
    expect(boardReads()).toEqual([base.id, other.id]);
    queried.mockClear();
    const claimed = store.work.runAs(actor, () => store.work.begin(targets));
    expect(ids(claimed.locks.map(({ target }) => target))).toEqual(expected);
    expect(boardReads()).toEqual([base.id, other.id]);

    store.work.releaseTurn(actor.turnId);
    operations.patchBoard(base.id, {
      baseRevision: base.revision,
      mutationId: randomUUID(),
      operations: [
        { type: "add_edge", edge: { id: "ac", source: "a", target: "c" } },
      ],
    });
    queried.mockClear();
    const next = store.work.runAs(actor, () => store.work.begin(targets));
    expect(ids(next.locks.map(({ target }) => target))).toEqual([
      "a",
      "a",
      "ab",
      "ab",
      "ac",
      "b",
      "b",
      "c",
    ]);
    expect(boardReads()).toEqual([base.id, other.id]);
  } finally {
    queried.mockRestore();
  }
});

it("acknowledges committed high-fanout claims and releases without sending unrelated lock identities", async () => {
  const makeBoard = () =>
    operations.createBoard({
      name: "Connected",
      document: {
        schemaVersion: 1,
        nodes: ["a", "b", "c", "private-worker-node"].map(node),
        edges: Array.from({ length: 360 }, (_, i) => ({
          id: "結".repeat(190) + i,
          source: "a",
          target: "b",
        })),
      },
    });
  const first = makeBoard(),
    second = makeBoard();
  const active = await start();
  const target = (boardId: string, id: string) => ({
    kind: "board-node" as const,
    boardId,
    id,
  });
  store.work.runAs(
    {
      ...manager.workActor(active),
      worker: {
        id: randomUUID(),
        name: "private worker",
        color: 0,
        boardId: first.id,
        nodeIds: ["private-worker-node"],
        edgeIds: [],
      },
    },
    () => store.work.begin([target(first.id, "private-worker-node")]),
  );
  const targets = [
    target(first.id, "a"),
    target(second.id, "a"),
    target(first.id, "c"),
  ];
  const claim = await call("begin_entity_work", { entities: targets });
  expect(
    Buffer.byteLength(JSON.stringify(store.work.snapshot())),
  ).toBeGreaterThan(512000);
  expect(claim).toMatchObject({
    compact: true,
    requestedCount: 3,
    heldByCaller: { "board-node": 3, "board-edge": 720 },
  });
  expect(JSON.stringify(claim)).not.toContain("private");
  expect(JSON.stringify(claim).length).toBeLessThan(512);
  const release = await call("end_entity_work", { entities: [targets[2]] });
  expect(release).toMatchObject({
    compact: true,
    requestedCount: 1,
    heldByCaller: { "board-node": 2, "board-edge": 720 },
  });
  expect(store.work.snapshot().locks).toHaveLength(723);
  const small = await call("end_entity_work", {
    entities: targets.slice(0, 2),
    response: "locks",
  });
  expect(small).toMatchObject({
    revision: expect.any(Number),
    locks: [{ target: target(first.id, "private-worker-node") }],
  });
});

const notebookPath = "reports/analysis.ipynb";
const notebookActor = (turnId: string) => ({ turnId, chatId: "chat-" + turnId, isActive: () => true });
const notebookTarget = (id?: string, connection = connectionId) => id === undefined
  ? { kind: "notebook" as const, connectionId: connection, id: notebookPath }
  : { kind: "notebook-cell" as const, connectionId: connection, path: notebookPath, id };
const tickAdmission = () => new Promise<void>((resolve) => setImmediate(resolve));

it("retains a browser's cell reservation through persistence before admitting a queued claim and protecting the next invocation", async () => {
  const work = store.work;
  const peer = randomUUID();
  work.registerNotebookConnection(connectionId, "remote");
  work.registerNotebookConnection(peer, "remote");
  const actor = notebookActor("agent");
  const done = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const events: string[] = [];
  const first = work.duringNotebookExecution(connectionId, notebookPath, "a", "python-a", undefined, async () => {
    expect(work.notebookSaveGuards(connectionId, notebookPath)).toEqual([]);
    events.push("python finished");
    started.resolve();
    await done.promise;
    events.push("output saved");
  });
  await started.promise;
  expect(work.notebookSaveGuards(peer, notebookPath)).toEqual([notebookTarget("a", peer)]);
  expect(() => work.check([notebookTarget(undefined, peer)])).toThrow();
  const claim = work.runAs(actor, async () => {
    await work.claimNotebookMutation(notebookTarget("a", peer));
    events.push("agent editing");
  });
  const third = work.duringNotebookExecution(peer, notebookPath, "a", "python-b", undefined,
    async () => { events.push("next run"); });
  await tickAdmission();
  expect(events).toEqual(["python finished"]);
  done.resolve();
  await Promise.all([first, claim]);
  expect(events).toEqual(["python finished", "output saved", "agent editing"]);
  await tickAdmission();
  expect(events).not.toContain("next run");
  work.runAs(actor, () => work.end([notebookTarget("a", peer)]));
  await third;
  expect(events.at(-1)).toBe("next run");
});

it("runs a free sibling past a parked cell on the same kernel and admits its holder's upgrade and exclusive run", async () => {
  const work = store.work, actor = notebookActor("editor");
  work.registerNotebookConnection(connectionId, "remote");
  await work.runAs(actor, () => work.beginWhenIdle([notebookTarget("a")]));
  const events: string[] = [];
  const run = (cell: string, label: string) => work.duringNotebookExecution(
    connectionId, notebookPath, cell, "same-kernel", undefined, async () => { events.push(label); });
  const parked = run("a", "parked");
  await run("b", "sibling");
  await expect(work.runAs(actor, () => run("a", "not admitted"))).rejects.toMatchObject({ code: "NOTEBOOK_CELL_EDIT_HELD" });
  await work.runAs(actor, () => work.beginWhenIdle([notebookTarget()]));
  const other = run("b", "other");
  await work.runAs(actor, () => run("a", "owner"));
  expect(events).toEqual(["sibling", "owner"]);
  work.runAs(actor, () => work.end([notebookTarget(), notebookTarget("a")]));
  await Promise.all([parked, other]);
  expect(events).toEqual(["sibling", "owner", "parked", "other"]);
});

it("serializes unaddressed raw execution with the whole notebook and releases parked invocations on cancellation or disconnect", async () => {
  const work = store.work, alias = randomUUID(), actor = notebookActor("editor");
  work.registerNotebookConnection(connectionId, "remote");
  work.registerNotebookConnection(alias, "remote");
  const gate = Promise.withResolvers<void>();
  const began = Promise.withResolvers<void>();
  const raw = work.duringNotebookExecution(connectionId, notebookPath, undefined, "raw", undefined, async () => {
    began.resolve(); await gate.promise;
  });
  await began.promise;
  expect(() => work.notebookSaveGuards(alias, notebookPath)).toThrow();
  let called = false;
  const handler = async () => { called = true; };
  const cancel = new AbortController();
  const stop = work.duringNotebookExecution(connectionId, notebookPath, "x", "k1", cancel.signal, handler);
  cancel.abort();
  await expect(stop).rejects.toMatchObject({ name: "AbortError" });
  const gone = work.duringNotebookExecution(alias, notebookPath, "y", "k2", undefined, handler);
  work.releaseNotebookConnection(alias);
  await expect(gone).rejects.toMatchObject({ code: "NOTEBOOK_DISCONNECTED" });
  const ended = work.runAs(actor, () => work.beginWhenIdle([notebookTarget()]));
  work.releaseTurn(actor.turnId);
  await expect(ended).rejects.toMatchObject({ code: "AGENT_TASK_ENDED" });
  gate.resolve();
  await raw;
  expect(called).toBe(false);
  expect(work.snapshot().locks).toEqual([]);
});

it("refuses a circular notebook upgrade and admits the earlier claimant when the other owner releases", async () => {
  const work = store.work, a = notebookActor("left"), b = notebookActor("right");
  work.registerNotebookConnection(connectionId, "remote");
  await work.runAs(a, () => work.beginWhenIdle([notebookTarget("a")]));
  await work.runAs(b, () => work.beginWhenIdle([notebookTarget("b")]));
  const upgrade = work.runAs(a, () => work.beginWhenIdle([notebookTarget()]));
  await expect(work.runAs(b, () => work.beginWhenIdle([notebookTarget()])))
    .rejects.toMatchObject({ code: "NOTEBOOK_CLAIM_DEADLOCK" });
  work.releaseTurn(b.turnId);
  await upgrade;
  expect(work.snapshot().locks).toContainEqual(expect.objectContaining({ target: notebookTarget(), turnId: a.turnId }));
});

it("releases a claim's validation barrier at turn end even if the remote read does not respond", async () => {
  const work = store.work, actor = notebookActor("slow validator");
  work.registerNotebookConnection(connectionId, "remote");
  const validation = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const claim = work.runAs(actor, () => work.beginWhenIdle([notebookTarget("a")], undefined, () => {
    started.resolve();
    return validation.promise;
  }));
  await started.promise;
  const invoked = vi.fn(async () => {});
  const next = work.duringNotebookExecution(connectionId, notebookPath, "a", "kernel", undefined, invoked);
  work.releaseTurn(actor.turnId);
  await expect(claim).rejects.toMatchObject({ code: "AGENT_TASK_ENDED" });
  await next;
  expect(invoked).toHaveBeenCalledOnce();
  validation.resolve();
  await tickAdmission();
  expect(work.snapshot().locks).toEqual([]);
});

it("retains a cancelled active kernel's reservation until it finishes cleanup and preserves FIFO among remaining runnable invocations", async () => {
  const work = store.work, peer = randomUUID();
  work.registerNotebookConnection(connectionId, "remote");
  work.registerNotebookConnection(peer, "remote");
  const cleanup = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
  let active!: AbortSignal;
  const run = work.duringNotebookExecution(connectionId, notebookPath, "a", "remote-kernel", undefined, async (signal) => {
    active = signal;
    started.resolve();
    await cleanup.promise;
    signal.throwIfAborted();
  });
  await started.promise;
  const order: string[] = [];
  const first = work.duringNotebookExecution(peer, notebookPath, "b", "remote-kernel", undefined, async () => { order.push("first"); });
  const second = work.duringNotebookExecution(peer, notebookPath, "b", "another-kernel", undefined, async () => { order.push("second"); });
  work.releaseNotebookConnection(connectionId);
  expect(active.aborted).toBe(true);
  await tickAdmission();
  expect(order).toEqual([]);
  cleanup.resolve();
  await expect(run).rejects.toMatchObject({ code: "NOTEBOOK_DISCONNECTED" });
  await Promise.all([first, second]);
  expect(order).toEqual(["first", "second"]);
});
