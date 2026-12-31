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
import { ProjectDocuments } from "../src/server/project-documents";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { startAgentTurn } from "../src/server/agents/adapter";
import { callMiracleTool } from "../src/server/agents/tools";
import { readAgentFile, writeAgentFile } from "../src/server/agents/project-tools";
import { registerProjectRoutes } from "../src/server/project-routes";
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb";
import { formatSql } from "../src/shared/sql-format/index";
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
async function start(context = {}, sqlFormat?: unknown) {
  manager.start(chatId, {
    content: "Work",
    context,
    sqlFormat,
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

function attachDocuments() {
  const documents = new ProjectDocuments(store, operations);
  store.documents = documents;
  documents.ensureFolders();
  return documents;
}

it("protects the SQL file, all linked editors and parent folder regardless of the initial alias", async () => {
  const docs = attachDocuments();
  const query = await operations.saveQuery({ name: "Sales", sql: "select 1", connectionId });
  const editor = operations.createQueryEditor({ id: randomUUID(), queryId: query.id });
  const peer = store.createEditor({ ...query, id: randomUUID(), queryId: query.id, queryRevision: query.revision });
  const file = { kind: "file" as const, id: docs.queryPath(query.id)! };
  const denied = expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" });
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  const other = { ...actor, chatId: randomUUID(), turnId: randomUUID() };
  const entities = [
    { kind: "editor" as const, id: editor.id },
    { kind: "editor" as const, id: peer.id },
    { kind: "query" as const, id: query.id },
    file,
  ];
  for (const entity of entities) {
    const snapshot = store.work.runAs(actor, () => store.work.begin([entity]));
    expect(snapshot.locks.map(({ target }) => target)).toEqual(expect.arrayContaining(entities));
    for (const item of snapshot.locks) expect(item.chatTitle).toBe(store.chat(chatId).title);
    store.work.runAs(actor, () => store.work.end([entity]));
    for (const alias of entities) {
      expect(() => store.work.check([alias])).toThrow(denied);
      expect(() => store.work.runAs(other, () => store.work.begin([alias]))).toThrow(denied);
    }
    expect(() => store.work.checkProjectFileEntries([docs.folders().query], true)).toThrow(denied);
    expect(store.readEditor(editor.id).sql).toBe("select 1");
    store.work.releaseTurn(actor.turnId);
  }
  expect(store.work.fileChanges()).toEqual([]);
  expect(() => store.work.check(entities)).not.toThrow();
});

it("does not claim externally changed SQL or imported boards just because the agent read them", async () => {
  const docs = attachDocuments();
  const query = await operations.saveQuery({ name: "Costs", sql: "select 1", connectionId });
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  writeFileSync(join(root, docs.queryPath(query.id)!), "select 2");
  writeFileSync(join(root, "first.board.json"), JSON.stringify({ schemaVersion: 1, nodes: [], edges: [] }));
  store.work.runAs(actor, () => {
    expect(operations.query(query.id).sql).toBe("select 2");
    expect(docs.open("first.board.json")).toMatchObject({ kind: "board" });
  });
  expect(store.work.snapshot().locks).toEqual([]);
  expect(store.work.fileChanges()).toEqual([]);
});

it("preserves authorship through SQL text, linked editor and saved-query writes", async () => {
  const docs = attachDocuments();
  const query = await operations.saveQuery({ name: "Report", sql: "select 1", connectionId });
  const editor = operations.createQueryEditor({ id: randomUUID(), queryId: query.id });
  const path = docs.queryPath(query.id)!;
  expect(path).toBe("queries/Report.sql");
  const previous = readAgentFile(store, { path }).revision;
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  await store.work.runAs(actor, async () => {
    const saved = writeAgentFile(store, { path, baseRevision: previous, content: "select 2" });
    expect(store.work.fileChanges()).toMatchObject([{ path, chatId, before: previous, after: saved.revision }]);
    const linked = store.readEditor(editor.id);
    expect(linked.sql).toBe("SELECT 2");
    store.updateEditor(editor.id, {
      baseRevision: linked.revision, mutationId: randomUUID(), sql: "select 3",
    });
    const next = readAgentFile(store, { path });
    expect(next.content).toBe("select 3");
    expect(store.work.fileChanges()).toMatchObject([{ path, chatId, before: previous, after: next.revision }]);
    const fresh = operations.query(query.id);
    await operations.saveQuery({ ...fresh, sql: "select 4", baseRevision: fresh.revision }, query.id);
  });
  store.work.releaseTurn(actor.turnId);
  const current = readAgentFile(store, { path });
  expect(current.content).toBe("select 4");
  expect(store.work.fileChanges()).toMatchObject([{ path, chatId, before: previous, after: current.revision }]);
});

it("uses the last verified disk revision when SQL changes externally after acquisition", async () => {
  const docs = attachDocuments();
  const query = await operations.saveQuery({ name: "Report", sql: "select 1", connectionId });
  const path = docs.queryPath(query.id)!;
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  store.work.runAs(actor, () => store.work.begin([{ kind: "query", id: query.id }]));
  writeFileSync(join(root, path), "select 2");
  const external = readAgentFile(store, { path }).revision;
  await store.work.runAs(actor, async () => {
    const refreshed = operations.query(query.id);
    expect(refreshed.sql).toBe("select 2");
    expect(store.work.fileChanges()).toEqual([]);
    await operations.saveQuery({ ...refreshed, sql: "select 3", baseRevision: refreshed.revision }, query.id);
  });
  expect(store.work.fileChanges()).toMatchObject([{
    path, chatId, before: external, after: readAgentFile(store, { path }).revision,
  }]);
});

it("records creation and subsequent board edits as one new file", () => {
  const docs = attachDocuments();
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  const base = store.work.runAs(actor, board);
  const path = docs.documentPath(base.id)!;
  const initial = readAgentFile(store, { path }).revision;
  expect(store.work.fileChanges()).toMatchObject([{ path, chatId, before: null, after: initial }]);
  store.work.runAs(actor, () => save(base, edit(base.document, "a", "new")));
  store.work.releaseTurn(actor.turnId);
  const current = readAgentFile(store, { path }).revision;
  expect(current).not.toBe(initial);
  expect(store.work.fileChanges()).toMatchObject([{ path, chatId, before: null, after: current }]);
});

it("projects a worker's block edit without claiming the entire file and protects it against replacement", () => {
  const docs = attachDocuments();
  const base = board();
  const file = { kind: "file" as const, id: docs.documentPath(base.id)! };
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  const worker = { id: randomUUID(), name: "Notes", color: 0, boardId: base.id, nodeIds: ["c"], edgeIds: [] };
  const other = { ...actor, chatId: randomUUID(), turnId: randomUUID() };
  const denied = expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" });
  const saved = store.work.runAs({ ...actor, worker }, () => {
    store.work.begin([{ kind: "board-node", boardId: base.id, id: "c" }]);
    expect(store.work.fileChanges()).toEqual([]);
    return save(base, edit(base.document, "c", "worker"));
  });
  expect(store.work.snapshot().locks.map(({ target }) => target)).toEqual([
    { kind: "board-node", boardId: base.id, id: "c" },
  ]);
  expect(() => store.work.check([file])).toThrow(denied);
  expect(() => store.work.checkProjectFileEntries([docs.folders().board], true)).toThrow(denied);
  expect(() => store.work.runAs(other, () => store.work.begin([file]))).toThrow(denied);
  expect(() => save(saved, edit(saved.document, "c", "user"))).toThrow(denied);
  expect(() => store.work.runAs(other, () =>
    store.work.begin([{ kind: "board-node", boardId: base.id, id: "a" }]),
  )).not.toThrow();
  store.work.releaseTurn(other.turnId);
  const user = save(saved, edit(saved.document, "b", "user"));
  expect(user.document.nodes.find(node => node.id === "c")?.data.text).toBe("worker");
  store.work.releaseOwner(worker.id);
  expect(store.work.snapshot().locks).toEqual([]);
  const first = store.work.fileChanges();
  expect(first).toMatchObject([{ path: file.id, chatId, before: expect.any(String), after: expect.any(String) }]);
  store.work.runAs(actor, () => save(saved, edit(saved.document, "a", "parent")));
  store.work.releaseTurn(actor.turnId);
  // A user projection between agent saves must break the attribution chain.
  expect(store.work.fileChanges()[0].before).not.toBe(first[0].before);
  expect(store.work.fileChanges()[0].after).not.toBe(first[0].after);
  expect(() => store.work.check([file])).not.toThrow();
});

it("reserves new, renamed and deleted paths through turn end without reporting net-zero edits", async () => {
  const docs = attachDocuments();
  const actor = { turnId: randomUUID(), chatId, isActive: () => true };
  const query = await store.work.runAs(actor, () =>
    operations.saveQuery({ name: "Costs", sql: "select 1", connectionId }),
  );
  const first = docs.queryPath(query.id)!;
  expect(store.work.fileChanges()).toMatchObject([{ path: first, chatId, before: null, after: expect.any(String) }]);
  const updated = await store.work.runAs(actor, () =>
    operations.saveQuery({ ...query, name: "Revenue", baseRevision: query.revision }, query.id),
  );
  const second = docs.queryPath(query.id)!;
  expect(second).not.toBe(first);
  expect(store.work.fileChanges()).toMatchObject([{ path: second, chatId, before: null, after: expect.any(String) }]);
  store.work.runAs(actor, () => operations.deleteQuery(query.id, {
    mutationId: randomUUID(), baseRevision: updated.revision,
  }));
  for (const id of [first, second])
    expect(() => store.work.check([{ kind: "file", id }])).toThrow(expect.objectContaining({ statusCode: 423 }));
  expect(store.work.fileChanges()).toEqual([]);
  store.work.releaseTurn(actor.turnId);
  expect(store.work.snapshot().locks).toEqual([]);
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

it("locks only the claimed block and incident edges until completion", async () => {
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
  for (const id of ["b", "c"])
    expect(() => save(current, edit(current.document, id, "editable"))).not.toThrow();
  expect(() => store.work.check([{ kind: "board", id: base.id }])).toThrow(
    expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
  );
  expect(() =>
    save(current, {
      ...current.document,
      nodes: current.document.nodes.filter((n) => n.id !== "b"),
      edges: [],
    }),
  ).toThrow(expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
  expect(() =>
    save(current, {
      ...current.document,
      edges: [
        ...current.document.edges,
        { id: "new", source: "c", target: "a" },
      ],
    }),
  ).toThrow(expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
  const snapshot = store
    .since(0)
    .filter((e) => e.type === "agent.work")
    .at(-1)!;
  expect((snapshot.data as any).locks.map((l: any) => l.target)).toEqual(
    [
      { kind: "board-node", boardId: base.id, id: "a" },
      { kind: "board-edge", boardId: base.id, id: "ab" },
    ],
  );
  finish();
  await active.completion;
  expect(
    save(current, edit(current.document, "a", "unlocked")).document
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
  save(base, edit(base.document, "b", "user"));
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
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
  const active = await start();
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
  expect(() => store.work.check([{ kind: "query", id: query.id }])).toThrow(
    expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
  );
  finish();
  await active.completion;
  await expect(
    operations.saveQuery(
      { ...query, sql: "select 3", baseRevision: query.revision },
      query.id,
    ),
  ).resolves.toMatchObject({ sql: "select 3" });
});

it("formats agent writes consistently across SQL tools without changing manual edits or run_query", async () => {
  attachDocuments();
  const general = { keywordCase: "lower", indent: 2, alignAliases: false } as const;
  const duckdb = { keywordCase: "upper" } as const;
  const active = await start({}, { general, duckdb, trino: { disabled: true } });
  expect(active.turn.context).not.toHaveProperty("sqlFormat");
  const connectionId = LOCAL_DUCKDB_ID;
  const sql = "select  my_col, 'text' as x from my_table where n=3";
  const expected = formatSql(sql, "duckdb", { ...general, ...duckdb });
  const id = randomUUID();
  const created = await call("create_editor", {
    id, connectionId: "", name: "Agent", sql, response: "document",
  });
  expect(created).toMatchObject({ connectionId, sql: expected, revision: 1 });
  const edit = {
    id, mutationId: randomUUID(), baseRevision: 1, response: "document", sql: "select   42 as answer",
  };
  const edited = await call("edit_editor", edit);
  expect(edited).toMatchObject({ sql: "SELECT 42 AS answer", revision: 2 });
  expect(await call("edit_editor", edit)).toEqual(edited);
  const query = await call("save_query", {
    name: "Second", connectionId, sql, mutationId: randomUUID(), response: "document",
  });
  expect(query).toMatchObject({ sql: expected });
  const path = store.editor(id).projectPath!;
  await call("write_project_file", {
    path, content: sql, baseRevision: readAgentFile(store, { path }).revision, sqlDialect: "trino",
  });
  expect(store.editor(id).sql).toBe(expected);
  expect(readAgentFile(store, { path }).content).toBe(expected);
  for (const [file, content, expectedText, sqlDialect] of [
    ["report.SQL", sql, formatSql(sql, "jdbc", general), undefined],
    ["trino.sql", sql, sql, "trino"],
    ["draft.sql", "select   (", "select   (", "duckdb"],
    ["text.txt", sql, sql, undefined],
  ] as const) {
    await call("write_project_file", { path: file, content, baseRevision: null, sqlDialect });
    expect(readAgentFile(store, { path: file }).content).toBe(expectedText);
  }
  const run = vi.fn().mockRejectedValue(new Error("expected runner stub"));
  manager.services.run = run;
  const mutationId = randomUUID();
  await expect(call("run_query", { sql, connectionId, mutationId })).rejects.toThrow("expected runner stub");
  expect(run).toHaveBeenCalledWith({ sql, connectionId }, mutationId);
  finish();
  await active.completion;
  expect((await operations.saveQuery({ name: "Manual", sql, connectionId })).sql).toBe(sql);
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
  const active = await start();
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
    expect(store.work.snapshot().locks).toEqual(snapshot.locks);
    finish();
    await active.completion;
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
  const active = await start();
  await call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  await call("begin_entity_work", {
    entities: [{ kind: "board-edge", boardId: base.id, id: "ab" }],
  });
  await call("end_entity_work", {
    entities: [{ kind: "board-node", boardId: base.id, id: "a" }],
  });
  expect(store.work.snapshot().locks.map((lock) => lock.target.kind).sort()).toEqual(["board-edge"]);
  expect(() => save(base, { ...base.document, edges: [] })).toThrow(
    expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
  );
  await call("end_entity_work", {
    entities: [{ kind: "board-edge", boardId: base.id, id: "ab" }],
  });
  expect(store.work.snapshot().locks).toEqual([]);
  finish();
  await active.completion;
  expect(save(base, { ...base.document, edges: [] }).document.edges).toEqual(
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

it("claims and returns only explicit items at the latest board revision, then replays the saved patch", async () => {
  const base = board();
  await start({ boardId: base.id });
  const current = save(base, edit(base.document, "a", "fresh before claim"));
  const entities = [{ kind: "board-node", boardId: base.id, id: "a" }];
  const claim = await call("begin_entity_work", { entities, response: "items" });
  expect(claim).toMatchObject({
    id: base.id,
    revision: current.revision,
    lockRevision: store.since(0).filter(event => event.type === "agent.work").at(-1)!.id,
    items: { nodes: [current.document.nodes[0]], edges: [], slides: [] },
  });
  // The incident link is reserved too, but its data must not be sent.
  expect(store.work.snapshot().locks.map(l => l.target.id)).toEqual(["a", "ab"]);
  expect(() => save(current, edit(current.document, "a", "blocked"))).toThrow(
    expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
  );
  save(current, edit(current.document, "c", "private unrelated edit"));
  const request = {
    ...patch(current, [
      { type: "update_node", id: "a", patch: { data: { text: "saved by agent" } } },
    ]),
    response: "items",
  };
  const result = await call("board_patch", request);
  const saved = operations.board(base.id);
  expect(saved.document.nodes.map(n => n.data.text)).toEqual([
    "saved by agent", "original", "private unrelated edit",
  ]);
  expect(result).toMatchObject({
    id: saved.id, name: saved.name, revision: saved.revision,
    items: { nodes: [saved.document.nodes[0]], edges: [], slides: [] },
  });
  expect(JSON.stringify(result)).not.toContain("private unrelated edit");
  expect(JSON.stringify(store.conversation(chatId).messages)).not.toMatch(
    /fresh before claim|saved by agent|private unrelated edit/,
  );
  await call("end_entity_work", { entities });
  const later = save(saved, edit(saved.document, "a", "manual replacement"));
  expect(await call("board_patch", request)).toEqual(result);
  expect(operations.board(base.id)).toEqual(later);
});

it("refreshes external board changes before reserving nodes and their incident edges", async () => {
  const docs = attachDocuments();
  const filename = "external.board.json";
  const initial = { schemaVersion: 1, nodes: [node("a"), node("b"), node("c")], edges: [] };
  writeFileSync(join(root, filename), JSON.stringify(initial));
  const { id: boardId } = docs.open(filename)!;
  await start({ boardId });
  writeFileSync(join(root, filename), JSON.stringify({
    ...initial,
    nodes: [node("a"), node("b")],
    edges: [{ id: "ab", source: "a", target: "b" }],
  }));
  const claim = (id: string) => call("begin_entity_work", {
    entities: [{ kind: "board-node", boardId, id }], response: "items",
  });
  await expect(claim("c")).rejects.toMatchObject({ code: "ENTITY_NOT_FOUND" });
  expect(store.work.snapshot().locks).toEqual([]);
  expect(await claim("a")).toMatchObject({
    items: { nodes: [{ id: "a" }], edges: [], slides: [] },
  });
  expect(store.work.snapshot().locks.map(l => l.target.id)).toEqual(["a", "ab"]);
});

it("returns explicitly claimed edges and slide metadata without their endpoints or children", async () => {
  const base = board();
  const deck = presentation();
  await start();
  for (const [doc, kind, id, items] of [
    [base, "board-edge", "ab", { nodes: [], edges: base.document.edges, slides: [] }],
    [deck, "board-slide", "a", { nodes: [], edges: [], slides: [deck.document.slides![0]] }],
  ] as const) {
    expect(await call("begin_entity_work", {
      entities: [{ kind, boardId: doc.id, id }], response: "items",
    })).toMatchObject({ id: doc.id, revision: doc.revision, items });
  }
  const result = await call("board_patch", {
    ...patch(deck, [
      { type: "update_slide", id: "a", patch: { title: "Revised" } },
      { type: "add_node", node: { ...node("new"), slideId: "a" } },
    ]),
    response: "items",
  });
  expect(result).toMatchObject({
    items: { nodes: [{ id: "new" }], edges: [], slides: [{ id: "a", title: "Revised" }] },
  });
});

it("rejects mixed item claims before acquiring any locks", async () => {
  const a = board(), b = board();
  await start();
  const nodeA = { kind: "board-node", boardId: a.id, id: "a" };
  const initial = store.work.snapshot();
  for (const other of [
    { ...nodeA, boardId: b.id },
    { kind: "board", id: a.id },
    { kind: "file", id: "report.md" },
  ]) {
    await expect(call("begin_entity_work", {
      entities: [nodeA, other], response: "items",
    })).rejects.toThrow();
    expect(store.work.snapshot().locks).toEqual(initial.locks);
    expect(store.since(initial.revision).filter(event => event.type === "agent.work")).toEqual([]);
  }
});

it("keeps claims and writes successful when item data exceeds the inline budget", async () => {
  const base = board();
  const text = "д".repeat(4500);
  const current = save(base, edit(base.document, "a", text));
  await start({ boardId: base.id });
  const entities = [{ kind: "board-node", boardId: base.id, id: "a" }];
  const fallback = {
    id: base.id, itemsOmitted: true, readWith: "read_board_items",
  };
  const claim = await call("begin_entity_work", { entities, response: "items" });
  expect(claim).toMatchObject({ ...fallback, revision: current.revision });
  expect(claim).not.toHaveProperty("items");
  expect(store.work.snapshot().locks.map(l => l.target.id)).toContain("a");
  const request = {
    ...patch(current, [
      { type: "update_node", id: "a", patch: { data: { text: text + "!" } } },
    ]),
    response: "items",
  };
  const result = await call("board_patch", request);
  const saved = operations.board(base.id);
  expect(saved.document.nodes[0].data.text).toBe(text + "!");
  expect(result).toMatchObject({ ...fallback, revision: saved.revision });
  expect(result).not.toHaveProperty("items");
  expect(Buffer.byteLength(JSON.stringify([claim, result]))).toBeLessThan(8192);
  expect(await call("board_patch", request)).toEqual(result);
  expect(operations.board(base.id).revision).toBe(saved.revision);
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

it.each([
  { kind: "board-node", id: "block-a" },
  { kind: "board-slide", id: "a" },
])("protects the claimed $kind and slide structure while letting another slide change", async (target) => {
  const deck = presentation();
  await start({ boardId: deck.id, slideId: "a" });
  await call("begin_entity_work", {
    entities: [{ ...target, boardId: deck.id }],
  });
  const denied = expect.objectContaining({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" });
  const edited = save(deck, edit(deck.document, "block-b", "editable"));
  const updated = operations.patchBoard(deck.id, patch(edited, [
    { type: "update_slide", id: "b", patch: { title: "unrelated" } },
  ]));
  const blocked = target.kind === "board-node"
    ? () => save(updated, edit(updated.document, "block-a", "blocked"))
    : () => operations.patchBoard(deck.id, patch(updated, [{ type: "update_slide", id: "a", patch: { title: "blocked" } }]));
  expect(blocked).toThrow(denied);
  for (const operation of [
    { type: "reorder_slides", slideIds: ["b", "a"] },
    { type: "remove_slide", id: "a" },
    { type: "remove_slide", id: "b" },
  ]) {
    expect(() => operations.patchBoard(deck.id, patch(updated, [operation]))).toThrow(denied);
  }
  expect(operations.board(deck.id)).toEqual(updated);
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
    expect(ids(store.work.reservationTargets(targets))).toEqual(expected);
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
    ].sort());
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
    heldByCaller: { "board-node": 4, "board-edge": 720 },
  });
  expect(JSON.stringify(claim)).not.toContain("private");
  expect(JSON.stringify(claim).length).toBeLessThan(512);
  const release = await call("end_entity_work", { entities: [targets[2]] });
  expect(release).toMatchObject({
    compact: true,
    requestedCount: 1,
    heldByCaller: { "board-node": 3, "board-edge": 720 },
  });
  expect(store.work.snapshot().locks).toHaveLength(723);
  const small = await call("end_entity_work", {
    entities: targets.slice(0, 2),
    response: "locks",
  });
  expect(small).toMatchObject({
    revision: expect.any(Number),
    locks: [
      { target: target(first.id, "private-worker-node") },
    ],
  });
});

const notebookPath = "reports/analysis.ipynb";
const notebookActor = (turnId: string) => ({ turnId, chatId: "chat-" + turnId, isActive: () => true });
const notebookTarget = (id?: string, connection = connectionId) => id === undefined
  ? { kind: "notebook" as const, connectionId: connection, id: notebookPath }
  : { kind: "notebook-cell" as const, connectionId: connection, path: notebookPath, id };
const tickAdmission = () => new Promise<void>((resolve) => setImmediate(resolve));

it("protects Jupyter directories containing agent files, notebooks and individual cells across aliases", async () => {
  const work = store.work, peer = randomUUID(), other = randomUUID(), actor = notebookActor("editor");
  work.registerNotebookConnection(connectionId, "remote");
  work.registerNotebookConnection(peer, "remote");
  work.registerNotebookConnection(other, "another");
  const remove = vi.fn(async () => {});
  for (const target of [
    { kind: "notebook" as const, connectionId, id: "reports/nested/file.txt" },
    notebookTarget(),
    notebookTarget("a"),
  ]) {
    work.runAs(actor, () => work.write([target]));
    await expect(work.duringNotebookDirectoryChange(peer, ["reports"], remove))
      .rejects.toMatchObject({ code: "ENTITY_AGENT_LOCKED" });
    await expect(work.duringNotebookDirectoryChange(peer, ["archive", "reports"], remove))
      .rejects.toMatchObject({ code: "ENTITY_AGENT_LOCKED" });
    expect(remove).not.toHaveBeenCalled();
    await work.duringNotebookDirectoryChange(other, ["reports"], async () => {});
    await work.duringNotebookDirectoryChange(peer, ["report"], async () => {});
    work.releaseTurn(actor.turnId);
  }
});

it("blocks deleting a directory for both running and queued notebooks or a pending remote write", async () => {
  const work = store.work, peer = randomUUID(), done = Promise.withResolvers<void>();
  work.registerNotebookConnection(connectionId, "remote");
  work.registerNotebookConnection(peer, "remote");
  const remove = vi.fn(async () => {});
  const first = work.duringNotebookExecution(connectionId, notebookPath, "a", "kernel", undefined, () => done.promise);
  const next = work.duringNotebookExecution(connectionId, "queue/other.ipynb", "b", "kernel", undefined, async () => {});
  const write = work.duringNotebookWrite(connectionId, ["data/nested/test.txt"], () => done.promise);
  try {
    // Completing a shorter overlapping write must not release the first one.
    await work.duringNotebookWrite(peer, ["data/nested/test.txt"], async () => {});
    for (const directory of ["reports", "queue", "data"])
      await expect(work.duringNotebookDirectoryChange(peer, [directory], remove))
        .rejects.toMatchObject({ code: "NOTEBOOK_DIRECTORY_BUSY" });
    expect(remove).not.toHaveBeenCalled();
  } finally {
    done.resolve();
    await Promise.all([first, next, write]);
  }
  await work.duringNotebookDirectoryChange(peer, ["queue"], remove);
  await work.duringNotebookWrite(connectionId, ["queue/new.txt"], async () => {});
  expect(remove).toHaveBeenCalledOnce();
});

it("blocks new work in both subtrees until the server responds, including a failed rename", async () => {
  const work = store.work, peer = randomUUID(), done = Promise.withResolvers<void>();
  work.registerNotebookConnection(connectionId, "remote");
  work.registerNotebookConnection(peer, "remote");
  const run = vi.fn(async () => {});
  const busy = { code: "NOTEBOOK_DIRECTORY_BUSY" };
  const renaming = work.duringNotebookDirectoryChange(connectionId, ["reports", "archive"], () => done.promise);
  try {
    const target = notebookTarget("a", peer);
    expect(() => work.runAs(notebookActor("agent"), () => work.begin([target]))).toThrow(expect.objectContaining(busy));
    await expect(work.runAs(notebookActor("agent"), () => work.claimNotebookMutation(target))).rejects.toMatchObject(busy);
    await expect(async () => work.duringNotebookExecution(peer, notebookPath, "a", "kernel", undefined, run))
      .rejects.toMatchObject(busy);
    await expect(work.duringNotebookWrite(peer, ["reports/file.txt"], run)).rejects.toMatchObject(busy);
    await expect(work.duringNotebookWrite(peer, ["archive/file.txt"], run)).rejects.toMatchObject(busy);
    await expect(work.duringNotebookDirectoryChange(peer, ["reports/nested"], run)).rejects.toMatchObject(busy);
    expect(run).not.toHaveBeenCalled();
    await work.duringNotebookWrite(peer, ["reports-old/file.txt"], async () => {});
  } finally {
    done.reject(new Error("conflict"));
    await expect(renaming).rejects.toThrow("conflict");
  }
  await work.duringNotebookWrite(peer, ["reports/file.txt"], run);
  expect(run).toHaveBeenCalledOnce();
});

it("reports only a real wait and lets another notebook bypass a busy kernel and its queue", async () => {
  const work = store.work;
  work.registerNotebookConnection(connectionId, "remote");
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const run = (path: string, kernel: string, label: string) => work.duringNotebookExecution(
    connectionId, path, "same-cell", kernel, undefined, async () => {
      events.push(label);
      if (label === "first") await release.promise;
    }, () => events.push(label + " queued"),
  );
  const first = run(notebookPath, "kernel-a", "first");
  await tickAdmission();
  const next = run(notebookPath, "kernel-a", "next");
  try {
    const other = run("other/analysis.ipynb", "kernel-b", "other");
    await tickAdmission();
    expect(events).toEqual(["first", "next queued", "other"]);
    await other;
  } finally {
    release.resolve();
    await Promise.all([first, next]);
  }
  expect(events).toEqual(["first", "next queued", "other", "next"]);
});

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
  expect(() => work.check([notebookTarget()])).toThrow();
  work.releaseTurn(actor.turnId);
  await third;
  expect(events.at(-1)).toBe("next run");
});

it("runs sibling cells and lets the owner execute its claimed cell while another invocation waits", async () => {
  const work = store.work, actor = notebookActor("editor");
  work.registerNotebookConnection(connectionId, "remote");
  await work.runAs(actor, () => work.beginWhenIdle([notebookTarget("a")]));
  const events: string[] = [];
  const run = (cell: string, label: string) => work.duringNotebookExecution(
    connectionId, notebookPath, cell, "same-kernel", undefined, async () => { events.push(label); });
  const parked = run("a", "parked");
  const sibling = run("b", "sibling");
  await work.runAs(actor, () => run("a", "owner"));
  expect(events).toEqual(["sibling", "owner"]);
  work.runAs(actor, () => work.end([notebookTarget("a")]));
  await Promise.all([parked, sibling]);
  expect(events).toEqual(["sibling", "owner", "parked"]);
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

it("keeps a single shared cell on reconnect and releases the two holders independently", () => {
  const work = store.work, parent = notebookActor("parent");
  const cell = notebookTarget("a");
  const worker = {
    id: randomUUID(), name: "Writer", color: 0, nodeIds: [], edgeIds: [],
    notebook: { connectionId, path: notebookPath, cellIds: ["a"] },
  };
  work.registerNotebookConnection(connectionId, "remote");
  work.runAs(parent, () => work.begin([cell]));
  work.runAs({ ...parent, worker }, () => work.begin([cell]));
  expect(work.snapshot().locks).toMatchObject([{ target: cell, worker: { id: worker.id } }]);
  // Neither a chat ID nor a turn ID alone is authority to reuse the claim.
  for (const actor of [{ ...parent, turnId: randomUUID() }, { ...parent, chatId: randomUUID() }]) {
    expect(() => work.runAs(actor, () => work.begin([cell]))).toThrow(
      expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }));
  }
  const alias = randomUUID();
  work.registerNotebookConnection(alias, "remote");
  expect(work.inspect([cell])).toMatchObject([{ target: cell, chatId: parent.chatId }]);
  work.releaseNotebookConnection(connectionId);
  const next = notebookTarget("a", alias);
  work.runAs(parent, () => work.end([next]));
  expect(work.snapshot().locks).toMatchObject([{ target: next, worker: { id: worker.id } }]);
  work.releaseOwner(worker.id);
  expect(work.snapshot().locks).toEqual([]);
});

it("preserves individual cell ownership across disconnect, allowing other agents to claim siblings", async () => {
  const work = store.work, a = notebookActor("left"), b = notebookActor("right");
  work.registerNotebookConnection(connectionId, "remote");
  await work.runAs(a, () => work.beginWhenIdle([notebookTarget("a")]));
  await expect(work.runAs(b, () => work.beginWhenIdle([notebookTarget("a")])))
    .rejects.toMatchObject({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" });
  work.releaseNotebookConnection(connectionId);
  const alias = randomUUID();
  work.registerNotebookConnection(alias, "remote");
  const sibling = notebookTarget("b", alias);
  await expect(work.runAs(b, () => work.beginWhenIdle([notebookTarget("a", alias)])))
    .rejects.toMatchObject({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" });
  await work.runAs(b, () => work.beginWhenIdle([sibling]));
  expect(work.notebookSaveGuards(alias, notebookPath)).toEqual([notebookTarget("a", alias), sibling]);
  work.releaseTurn(a.turnId);
  expect(work.notebookSaveGuards(alias, notebookPath)).toEqual([sibling]);
  expect(work.snapshot().locks).toContainEqual(expect.objectContaining({ target: sibling, turnId: b.turnId }));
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
