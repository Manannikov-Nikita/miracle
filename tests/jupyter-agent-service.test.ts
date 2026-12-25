import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database, migrate } from "../src/server/db.js";
import { ProjectStore } from "../src/server/project-store.js";
import { SecretBox } from "../src/server/secrets.js";
import * as ssh from "../src/server/jupyter-ssh.js";
import * as protocol from "../src/server/jupyter-kernel.js";
import { JupyterService } from "../src/server/jupyter-service.js";
import { createJupyterAgentService } from "../src/server/jupyter-agent.js";
import { callJupyterTool } from "../src/server/agents/jupyter-tools.js";
import {
  type ActiveAgent,
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager.js";
import * as adapter from "../src/server/agents/adapter.js";
import { callMiracleTool } from "../src/server/agents/tools.js";
import { resolveMcpCall } from "../src/server/agents/tool-search.js";
import { WorkspaceOperations } from "../src/server/workspace-operations.js";
import { parseAgentObjectLink } from "../src/shared/agent-object-link.js";

async function setup(store?: ProjectStore) {
  const name = "Untitled.ipynb";
  const model = {
    type: "notebook",
    name,
    path: name,
    last_modified: "t1",
    content: {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: { custom: true },
      cells: [
        {
          id: "a",
          source: "2+2",
          metadata: { tags: ["keep"] },
          cell_type: "code",
          outputs: [],
          execution_count: null,
        },
      ],
    },
  };
  const files = [model];
  let runs = 0,
    saves = 1;
  const remote = vi.fn<ssh.JupyterTunnel["json"]>(
    async (path, method, body) => {
      if (path === "api/kernelspecs")
        return {
          kernelspecs: {
            ds: { spec: { language: "python", display_name: "Data science" } },
          },
        };
      if (path === "api/kernels" && method === "POST")
        return { id: "kernel-" + ++runs };
      if (path.endsWith("/restart") && method === "POST")
        return { id: path.split("/")[2], name: "ds" };
      if (path.startsWith("api/kernels/")) return null;
      if (path === "api/contents") return { path: name, last_modified: "t1" };
      const [endpoint] = path.split("?");
      const file = files.find(item => ssh.contentsPath(item.path) === endpoint);
      if (file) {
        if (method === "PUT") {
          file.content = (body as { content: typeof model.content }).content;
          file.last_modified = "t" + ++saves;
        }
        if (method === "PATCH") {
          file.path = (body as { path: string }).path;
          file.name = file.path.split("/").at(-1)!;
          file.last_modified = "t" + ++saves;
        }
        return structuredClone(file);
      }
      throw Error("Unexpected request " + path);
    },
  );
  vi.spyOn(ssh, "openJupyterTunnel").mockResolvedValue({
    download: vi.fn<ssh.JupyterTunnel["download"]>(),
    json: remote,
    close: async () => {},
    channels: vi.fn<ssh.JupyterTunnel["channels"]>(),
    serverKey: "remote",
  });
  const runtime = new JupyterService(store);
  const agent = createJupyterAgentService(runtime);
  const { id: connectionId } = await runtime.connect({
    sshHost: "remote",
    token: "secret",
    baseUrl: "https://jupyter.example/user/alice",
  });
  return { runtime, agent, model, files, remote, connectionId };
}
afterEach(() => vi.restoreAllMocks());

const notebookProviders = ["claude", "codex"] as const;
const notebookCases = (scenarios: string[]) =>
  notebookProviders.flatMap(provider => scenarios.map(scenario => ({ provider, scenario })));

async function notebookChats(provider: typeof notebookProviders[number]) {
  const dir = mkdtempSync(join(tmpdir(), "miracle-notebook-access-"));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(dir, "install"));
  const db = new Database(join(dir, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: dir, dataDir: db.dataDir, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  });
  const { runtime, agent, model, files, connectionId } = await setup(store);
  const manager = new AgentManager(
    store, new WorkspaceOperations(store, async () => {}),
    { jupyter: agent } as AgentToolServices, () => "http://127.0.0.1",
  );
  onTestFinished(async () => {
    await manager.close();
    await runtime.close();
    store.close();
    db.close();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  // Exercise actual capability issuance, tool authorization, writes and lock
  // lifetimes, replacing only the CLI processes, SSH tunnel and Python kernel.
  const finish: (() => void)[] = [];
  const processes = vi.spyOn(adapter, "startAgentTurn").mockImplementation(() => {
    const done = Promise.withResolvers<{ sessionId?: string }>();
    finish.push(() => done.resolve({}));
    return {
      completion: done.promise, cancel: async () => done.resolve({}),
      respond: vi.fn(), steer: vi.fn(), answerQuestion: vi.fn(),
    };
  });
  const python = vi.spyOn(protocol, "executeRemoteCell").mockResolvedValue({
    executionCount: 1, outputs: [{ output_type: "stream", text: "4" }],
  });
  const profile = store.saveProfile({ name: "Notebook fixture", provider, command: "fixture" });
  const start = () => manager.start(store.createChat({ profileId: profile.id }).id, {
    content: "Check notebook", clientRequestId: crypto.randomUUID(),
  });
  const auth = (index: number) => manager.authenticate("Bearer " + processes.mock.calls[index][0].mcp.token);
  const book = { connectionId, path: model.path };
  const cell = { kind: "notebook-cell", ...book, id: "a" };
  const whole = { kind: "notebook", connectionId, id: model.path };
  const denied = { code: "AGENT_WORK_SCOPE", statusCode: 403 };
  const gateway = async (active: ActiveAgent, tool: "read_tool" | "call_tool", name: string, args: object) => {
    const action = resolveMcpCall(manager.availableTools(active), tool, { name, arguments: args });
    return callMiracleTool(manager, active, action.name, action.input);
  };
  const edit = (active: ActiveAgent, cellId: string, source: string, conn = connectionId) =>
    callMiracleTool(manager, active, "jupyter_edit_cell", {
      ...book, connectionId: conn, cellId, source, expectedLastModified: model.last_modified,
      mutationId: crypto.randomUUID(),
    });
  const run = (active: ActiveAgent) => callMiracleTool(manager, active, "jupyter_run_cell", {
    ...book, cellId: "a", kernelName: "ds", expectedLastModified: model.last_modified,
    mutationId: crypto.randomUUID(),
  });
  model.content.cells.push({ ...model.content.cells[0], id: "b", source: "other" });
  const parentTurn = start();
  const locked = { code: "ENTITY_AGENT_LOCKED", statusCode: 423, lockedBy: { chatId: parentTurn.chatId } };
  start();
  await Promise.resolve();
  const connectAlias = () => runtime.connect({
    sshHost: "remote", token: "secret", baseUrl: "https://jupyter.example/user/alice",
  });
  return {
    manager, store, model, files, python, auth, finish, book, cell, whole, locked, denied, edit, run, gateway,
    parentTurn, parent: auth(0), other: auth(1), connectAlias,
  };
}

it.each(notebookProviders)("%s runs different notebooks concurrently in two chats on one connection", async provider => {
  const { model, files, book, parent, other, python, gateway } = await notebookChats(provider);
  expect(parent.turn.chatId).not.toBe(other.turn.chatId);
  model.content.cells = [model.content.cells[0]];
  const second = { ...structuredClone(model), path: "reports/" + model.path };
  files.push(second);

  // Both chats reuse the same filename, cell ID and mutation ID.
  const mutationId = crypto.randomUUID();
  const run = (active: ActiveAgent, path: string) => gateway(active, "call_tool", "jupyter_run_notebook", {
    ...book, path, mutationId, expectedLastModified: "t1", kernelName: "ds",
  });
  const status = (active: ActiveAgent, path: string) =>
    gateway(active, "read_tool", "jupyter_execution_status", { ...book, path, mutationId });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  python.mockImplementation(async (_tunnel, id) => {
    if (id === "kernel-1") {
      started.resolve();
      await release.promise;
    }
    return { executionCount: 1, outputs: [{ output_type: "stream", text: id }] };
  });

  const firstRun = run(parent, model.path);
  try {
    await started.promise;
    const saved = await run(other, second.path);
    expect(saved).toMatchObject({
      status: "ok", path: second.path, cells: [{ cellId: "a", output: { preview: "kernel-2" } }],
    });
    await expect(status(other, second.path)).resolves.toEqual(saved);
    await expect(status(parent, model.path)).resolves.toMatchObject({
      status: "running", path: model.path, cellId: "a",
    });
    await expect(status(parent, second.path)).rejects.toMatchObject({ statusCode: 404 });
    expect(model.content.cells[0].outputs).toEqual([]);
    expect(second.content.cells[0].outputs).toEqual([{ output_type: "stream", text: "kernel-2" }]);
  } finally {
    release.resolve();
  }
  await expect(firstRun).resolves.toMatchObject({ status: "ok", path: model.path });
  expect(model.content.cells[0].outputs).toEqual([{ output_type: "stream", text: "kernel-1" }]);
  expect(second.content.cells[0].outputs).toEqual([{ output_type: "stream", text: "kernel-2" }]);
  expect(python).toHaveBeenCalledTimes(2);
});

it.each(notebookCases(["cell", "notebook"]))("$provider keeps a chat's $scenario reservation through two notebook reviews and isolates a second chat", async ({ provider, scenario: kind }) => {
  const {
    manager, store, model, python, auth, book, cell, whole, locked, denied, edit, run,
    parentTurn, parent, other, connectAlias,
  } = await notebookChats(provider);
  const target = kind === "cell" ? cell : whole;
  await callMiracleTool(manager, parent, "begin_entity_work", { entities: [target] });
  const { id: alias } = await connectAlias();
  expect(alias).not.toBe(book.connectionId);
  const reviews = ["Review A", "Review B"].map(name => manager.startReview(parent, {
    name, target: { kind: "notebook", ...book }, task: "Verify cell a",
    mutationId: crypto.randomUUID(),
  }));
  await Promise.resolve();
  const readers = [auth(2), auth(3)];
  expect(new Set(readers.map(reader => reader.worker!.id)).size).toBe(2);
  await expect(edit(parent, "a", "1 + 3")).resolves.toMatchObject({ lastModified: "t2" });
  for (const active of [parent, ...readers, other])
    await expect(callMiracleTool(manager, active, "jupyter_read_notebook", { ...book, cellId: "a" }))
      .resolves.toMatchObject({ cells: [{ source: "1 + 3" }] });
  for (const reader of readers) {
    expect(reader.turn.chatId).toBe(parentTurn.chatId);
    expect(manager.availableTools(reader).some(tool => tool.name === "jupyter_edit_cell")).toBe(false);
    await expect(edit(reader, "a", "not allowed")).rejects.toMatchObject(denied);
    await expect(run(reader)).rejects.toMatchObject(denied);
    await expect(callMiracleTool(manager, reader, "end_entity_work", { entities: [target] }))
      .rejects.toMatchObject(denied);
    await expect(callMiracleTool(manager, reader, "jupyter_read_notebook", { ...book, connectionId: alias }))
      .rejects.toMatchObject(denied);
    await expect(callMiracleTool(manager, reader, "jupyter_read_notebook", { ...book, path: "other.ipynb" }))
      .rejects.toMatchObject(denied);
  }
  await expect(edit(other, "a", "wrong chat", alias)).rejects.toMatchObject(locked);
  await expect(run(other)).rejects.toMatchObject(locked);
  await expect(callMiracleTool(manager, other, "begin_entity_work", { entities: [whole] }))
    .rejects.toMatchObject(locked);
  expect(python).not.toHaveBeenCalled();
  if (kind === "cell")
    await expect(edit(other, "b", "sibling", alias)).resolves.toMatchObject({ lastModified: "t3" });
  else
    await expect(edit(other, "b", "sibling", alias)).rejects.toMatchObject(locked);
  await manager.cancelBoardTask(parent, { taskId: reviews[0].id });
  await expect(callMiracleTool(manager, readers[1], "jupyter_read_notebook", book))
    .resolves.toMatchObject({ path: model.path });
  await expect(run(parent)).resolves.toMatchObject({ status: "ok" });
  expect(python).toHaveBeenCalledOnce();
  await manager.cancelBoardTask(parent, { taskId: reviews[1].id });
  await expect(edit(other, "a", "still wrong")).rejects.toMatchObject(locked);
  const owned = store.work.snapshot().locks.filter(lock => lock.chatId === parentTurn.chatId);
  expect(owned.map(lock => lock.target)).toEqual([target, { ...target, connectionId: alias }]);
  // Sharing a chat's reservation does not grant notebook privileges to
  // another delegate whose assignment allows writing to a board.
  const board = manager.operations.createBoard({
    name: "Review", document: { schemaVersion: 1, nodes: [{
      id: "n", type: "artifact", position: { x: 0, y: 0 }, data: { kind: "note", title: "Test" },
    }], edges: [] },
  });
  manager.startBoardTask(parent, {
    id: board.id, nodeIds: ["n"], name: "Writer", task: "Edit note", mutationId: crypto.randomUUID(),
  });
  await Promise.resolve();
  const writer = auth(4);
  await expect(callMiracleTool(manager, writer, "jupyter_read_notebook", book)).rejects.toMatchObject(denied);
  await expect(edit(writer, "a", "out of scope")).rejects.toMatchObject(denied);
  await manager.cancel(parentTurn.id);
  await expect(edit(other, "a", "new owner", alias)).resolves.toMatchObject({ cell: { source: "new owner" } });
  expect(model.content.cells[1].source).toBe(kind === "cell" ? "sibling" : "other");
});

it.each(notebookCases(["whole notebook", "both cells", "only cell b"]))("$provider shares the parent's claim on $scenario with two scoped Jupyter writers", async ({ provider, scenario: reservation }) => {
  const {
    manager, store, model, python, auth, finish, book, cell, whole, locked, denied, edit, run, gateway,
    parentTurn, parent, other, connectAlias,
  } = await notebookChats(provider);
  model.content.cells.push({ ...model.content.cells[0], id: "c", source: "free" });
  const entire = reservation === "whole notebook";
  const entities = entire ? [whole] : [cell, { ...cell, id: "b" }];
  const { id: alias } = await connectAlias();
  // When the worker claims A first, the parent's later edit must retain A
  // independently of the worker's lifetime.
  await callMiracleTool(manager, parent, "begin_entity_work", {
    entities: reservation === "only cell b" ? entities.slice(1) : entities,
  });
  const delegate = (cellId: string) => gateway(parent, "call_tool", "delegate_notebook_task", {
    ...book, cellIds: [cellId], name: "Writer " + cellId, task: "Edit the assigned cell",
    mutationId: crypto.randomUUID(),
  });
  await expect(delegate("a")).resolves.toMatchObject({ status: "running" });
  await expect(delegate("b")).resolves.toMatchObject({ status: "running" });
  const left = auth(2), right = auth(3);
  expect(left.worker!.id).not.toBe(right.worker!.id);
  for (const active of [parent, other]) {
    const assigned = (id: string, worker: ActiveAgent) => expect.objectContaining({
      chatId: parentTurn.chatId, own: active === parent,
      target: { ...cell, id }, worker: { id: worker.worker!.id, name: "Writer " + id },
    });
    await expect(gateway(active, "read_tool", "inspect_entity_work", { entities: [whole], offset: 0 }))
      .resolves.toMatchObject({ items: expect.arrayContaining([assigned("a", left), assigned("b", right)]) });
  }
  const read = (active: ActiveAgent, input: object) =>
    gateway(active, "read_tool", "jupyter_read_notebook", input);
  const write = (active: ActiveAgent, cellId: string, source: string, expectedLastModified: string) =>
    gateway(active, "call_tool", "jupyter_edit_cell", {
      ...book, cellId, source, expectedLastModified, mutationId: crypto.randomUUID(),
    });
  for (const [writer, id, sibling] of [[left, "a", "b"], [right, "b", "a"]] as const) {
    expect(writer.turn.chatId).toBe(parentTurn.chatId);
    const actions = manager.availableTools(writer).map(tool => tool.name).filter(name => name.startsWith("jupyter_"));
    expect(actions.sort()).toEqual(["jupyter_edit_cell", "jupyter_read_notebook"]);
    await expect(read(writer, { ...book, cellId: id })).resolves.toMatchObject({ lastModified: "t1" });
    await expect(read(writer, book)).rejects.toMatchObject(denied);
    await expect(read(writer, { ...book, cellId: sibling })).rejects.toMatchObject(denied);
    await expect(read(writer, { ...book, cellId: id, path: "other.ipynb" })).rejects.toMatchObject(denied);
    await expect(write(writer, sibling, "overwrite sibling", "t1")).rejects.toMatchObject(denied);
    await expect(edit(writer, id, "via alias", alias)).rejects.toMatchObject(denied);
    for (const ref of [{ ...book, cellIndex: 2 }, { ...book, path: "other.ipynb", cellId: id }])
      await expect(callMiracleTool(manager, writer, "jupyter_edit_cell", {
        ...ref, source: "outside", expectedLastModified: "t1", mutationId: crypto.randomUUID(),
      })).rejects.toMatchObject(denied);
    await expect(callMiracleTool(manager, writer, "jupyter_run_cell", {
      ...book, cellId: id, kernelName: "ds", expectedLastModified: "t1", mutationId: crypto.randomUUID(),
    })).rejects.toMatchObject(denied);
    await expect(edit(other, id, "unrelated chat", alias)).rejects.toMatchObject(locked);
  }
  await expect(run(other)).rejects.toMatchObject(locked);
  expect(python).not.toHaveBeenCalled();
  // The shared reservation does not relax optimistic revision checks.
  await expect(write(left, "a", "left", "t1")).resolves.toMatchObject({ lastModified: "t2" });
  await expect(write(right, "b", "stale", "t1")).rejects.toMatchObject({ code: "REVISION_CONFLICT", statusCode: 409 });
  await expect(read(right, { ...book, cellId: "b" })).resolves.toMatchObject({ lastModified: "t2" });
  await expect(write(right, "b", "right", "t2")).resolves.toMatchObject({ lastModified: "t3" });
  await expect(write(parent, "a", "parent", "t3")).resolves.toMatchObject({ lastModified: "t4" });
  await expect(read(left, { ...book, cellId: "a" })).resolves.toMatchObject({ cells: [{ source: "parent" }] });
  if (!entire)
    await expect(edit(other, "c", "free sibling", alias)).resolves.toMatchObject({ lastModified: "t5" });
  else
    await expect(edit(other, "c", "not free", alias)).rejects.toMatchObject(locked);
  for (const [index, writer, id] of [[2, left, "a"], [3, right, "b"]] as const) {
    finish[index]();
    await writer.completion;
    await expect(manager.boardTaskStatus(parent, { taskId: writer.worker!.id }))
      .resolves.toMatchObject({ status: "completed", confirmedEdits: 1 });
    await expect(edit(other, id, "still reserved", alias)).rejects.toMatchObject(locked);
  }
  expect(model.content.cells.map(c => c.source)).toEqual([
    "parent", "right", entire ? "free" : "free sibling",
  ]);
  const retained = store.work.snapshot().locks.filter(lock => lock.chatId === parentTurn.chatId);
  expect(retained.every(lock => !lock.worker)).toBe(true);
  for (const target of entities)
    expect(retained).toContainEqual(expect.objectContaining({ target, turnId: parentTurn.id }));
  await manager.cancel(parentTurn.id);
  await expect(edit(other, "a", "after release", alias)).resolves.toMatchObject({ cell: { source: "after release" } });
});

it.each(notebookCases(["execution", "save"]))("$provider starts a queued helper when a temporary notebook $scenario finishes", async ({ provider, scenario: activity }) => {
  const { manager, store, book, parent, auth, edit } = await notebookChats(provider);
  const entered = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const wait = () => {
    entered.resolve();
    return done.promise;
  };
  const pending = activity === "execution"
    ? store.work.duringNotebookExecution(book.connectionId, book.path, "a", "py", undefined, wait)
    : store.work.duringNotebookWrite(book.connectionId, [book.path], wait);
  await entered.promise;
  const task = await callMiracleTool(manager, parent, "delegate_notebook_task", {
    ...book, cellIds: ["a"], name: "Writer", task: "Edit source", mutationId: crypto.randomUUID(),
  }) as { id: string; status: string };
  done.resolve();
  await pending;
  expect(task.status).toBe("queued");
  await expect(manager.boardTaskStatus(parent, { taskId: task.id }))
    .resolves.toMatchObject({ status: "running" });
  await expect(edit(auth(2), "a", "ready")).resolves.toMatchObject({ lastModified: "t2" });
});

it.each(notebookProviders)("%s keeps explicit proposalOnly notebook assignments read-only while the parent can apply their proposals", async provider => {
  const { manager, auth, book, whole, denied, edit, parent, gateway } = await notebookChats(provider);
  await callMiracleTool(manager, parent, "begin_entity_work", { entities: [whole] });
  await expect(callMiracleTool(manager, parent, "delegate_notebook_task", {
    ...book, cellIds: ["a"], proposalOnly: true, name: "Review", task: "Propose code", mutationId: crypto.randomUUID(),
  })).resolves.toMatchObject({ status: "running", proposalOnly: true });
  const reader = auth(2);
  expect(manager.availableTools(reader).some(tool => tool.name === "jupyter_edit_cell")).toBe(false);
  await expect(gateway(reader, "read_tool", "jupyter_read_notebook", { ...book, cellId: "a" }))
    .resolves.toMatchObject({ cells: [{ source: "2+2" }] });
  await expect(gateway(reader, "call_tool", "jupyter_edit_cell", { ...book, cellId: "a" }))
    .rejects.toMatchObject({ code: "TOOL_NOT_FOUND" });
  await expect(edit(reader, "a", "not allowed")).rejects.toMatchObject(denied);
  await expect(edit(parent, "a", "proposal")).resolves.toMatchObject({ lastModified: "t2" });
});

it("runs a notebook with metadata checks between cells and persists every completed output", async () => {
  const { runtime, agent, model, remote, connectionId } = await setup();
  model.content.cells.push({ ...model.content.cells[0], id: "b", source: "3+3" });
  const base = remote.getMockImplementation()!;
  remote.mockImplementation(async (path, ...args) =>
    path.endsWith("?content=0")
      ? { path: model.path, last_modified: model.last_modified, writable: true, content: null }
      : base(path, ...args),
  );
  const python = vi.spyOn(protocol, "executeRemoteCell").mockImplementation(async () => ({
    executionCount: python.mock.calls.length,
    outputs: [{ output_type: "stream", text: "ok" }],
  }));
  try {
    await agent.agentAction("A", {
      action: "run_notebook", kernelName: "ds", mutationId: "batch",
      connectionId, path: model.path, expectedLastModified: "t1",
    });
    expect(python).toHaveBeenCalledTimes(2);
    // Each execution has a fresh WebSocket, even on a warm kernel.
    expect(python.mock.calls.map(call => call[5])).toEqual([true, true]);
    const calls = remote.mock.calls.filter(([url]) => url === "api/contents/" + model.path);
    expect(calls.filter(([, method]) => !method || method === "GET")).toHaveLength(1);
    const writes = calls.filter(([, method]) => method === "PUT");
    expect(writes).toHaveLength(2);
    expect(JSON.parse(writes[1][4]!)).toEqual(writes[1][2]);
    expect(model.content.cells.map(cell => cell.execution_count)).toEqual([1, 2]);
  } finally {
    await runtime.close();
  }
});

it.each(["browser", "agent"])("holds a %s execution through the output write before admitting a same-cell run from the other kernel", async (first) => {
  const { runtime, agent, model, connectionId } = await setup();
  const { path } = model;
  const uiKernel = await runtime.startKernel(connectionId, "ds", path);
  const atPut = Promise.withResolvers<void>();
  const releasePut = Promise.withResolvers<void>();
  const save = runtime.saveNotebook.bind(runtime);
  vi.spyOn(runtime, "saveNotebook").mockImplementationOnce(async (...args) => {
    atPut.resolve();
    await releasePut.promise;
    return save(...args);
  });
  const dispatch = vi.spyOn(runtime, "duringNotebookExecution");
  const python = vi.spyOn(protocol, "executeRemoteCell").mockImplementation(async (_tunnel, id) => {
    if (python.mock.calls.length === 2) expect(model.content.cells[0].outputs).toHaveLength(1);
    return { executionCount: 1, outputs: [{ output_type: "stream", text: id }] };
  });
  const browser = () => runtime.runBrowserCell(connectionId, uiKernel.id, { path, cellId: "a", mutationId: "browser" });
  const mcp = () => agent.agentAction("chat", { action: "run", path, connectionId, kernelName: "ds",
    cellId: "a", mutationId: "agent", expectedLastModified: "t1" });
  try {
    const active = first === "browser" ? browser() : mcp();
    await atPut.promise;
    const waiting = first === "browser" ? expect(mcp()).rejects.toMatchObject({ statusCode: 409 }) :
      expect(browser()).resolves.toMatchObject({ persisted: true, previousLastModified: "t2", lastModified: "t3" });
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    expect(python).toHaveBeenCalledTimes(1);
    releasePut.resolve();
    await active;
    await waiting;
    expect(python).toHaveBeenCalledTimes(first === "browser" ? 1 : 2);
    expect(model.content.cells[0].outputs).toEqual([{ output_type: "stream", text: uiKernel.id }]);
  } finally { releasePut.resolve(); await runtime.close(); }
});

it("reserves only the running agent cell and merges a sibling browser save with its output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "miracle-agent-cell-"));
  const db = new Database(join(dir, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: dir, dataDir: db.dataDir, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  });
  const { runtime, agent, model, connectionId } = await setup(store);
  const actor = { turnId: crypto.randomUUID(), chatId: "chat", isActive: () => true };
  const { path } = model;
  model.content.cells.push({ ...model.content.cells[0], id: "b", source: "other" });
  const began = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const python = vi.spyOn(protocol, "executeRemoteCell").mockImplementation(async () => {
    began.resolve();
    await done.promise;
    return { executionCount: 1, outputs: [{ output_type: "stream", text: "ok" }] };
  });
  try {
    const execution = store.work.runAs(actor, () => agent.agentAction("chat", {
      action: "run", path, connectionId, cellId: "a", kernelName: "ds", expectedLastModified: "t1", mutationId: "run",
    }));
    await began.promise;
    const target = { kind: "notebook-cell", connectionId, path, id: "a" };
    expect(store.work.snapshot().locks.map(lock => lock.target)).toEqual([target]);
    const changed = structuredClone(model.content);
    changed.cells[0].source = "overwrite";
    await expect(runtime.saveNotebook(connectionId, path, changed, "t1"))
      .rejects.toMatchObject({ statusCode: 423 });
    changed.cells[0].source = "2+2";
    changed.cells[1].source = "new draft";
    await expect(runtime.saveNotebook(connectionId, path, changed, "t1"))
      .resolves.toMatchObject({ lastModified: "t2" });
    done.resolve();
    await expect(execution).resolves.toMatchObject({ status: "ok", lastModified: "t3" });
    expect(python).toHaveBeenCalledOnce();
    expect(model.content.cells[0].outputs).toMatchObject([{ text: "ok" }]);
    expect(model.content.cells[1].source).toBe("new draft");
    expect(store.work.snapshot().locks.map(lock => lock.target)).toEqual([target]);
  } finally {
    done.resolve();
    store.work.releaseTurn(actor.turnId);
    await runtime.close();
    store.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("runs the newly saved source of a legacy cell queued during an edit, accepts its own subsequent output revisions, and refuses an unknown revision", async () => {
  const dir = mkdtempSync(join(tmpdir(), "miracle-queued-cell-"));
  const db = new Database(join(dir, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: dir, dataDir: db.dataDir, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  });
  const { runtime, agent, model, connectionId } = await setup(store);
  const actor = { turnId: crypto.randomUUID(), chatId: "chat", isActive: () => true };
  const { path } = model;
  model.content.nbformat_minor = 4;
  Reflect.deleteProperty(model.content.cells[0], "id");
  const cellId = "legacy:0:t1";
  const target = { path, cellId };
  const kernel = await runtime.startKernel(connectionId, "ds", path);
  const python = vi.spyOn(protocol, "executeRemoteCell").mockResolvedValue({ executionCount: 1, outputs: [] });
  try {
    await store.work.runAs(actor, () => runtime.claimNotebook(connectionId, path, cellId));
    const first = runtime.runBrowserCell(connectionId, kernel.id, { ...target, mutationId: "queued" });
    const second = runtime.runBrowserCell(connectionId, kernel.id, { ...target, mutationId: "queued-twice" });
    await store.work.runAs(actor, () => agent.agentAction("chat", { ...target, connectionId, action: "edit",
      expectedLastModified: "t1", source: "updated()", mutationId: "edit" }));
    expect(python).not.toHaveBeenCalled();
    store.work.releaseTurn(actor.turnId);
    await expect(first).resolves.toMatchObject({
      source: "updated()", previousLastModified: "t2", previousCellId: "legacy:0:t2", cellId: "legacy:0:t3", persisted: true,
    });
    await expect(second).resolves.toMatchObject({ source: "updated()", previousLastModified: "t3", cellId: "legacy:0:t4" });
    expect(python.mock.calls.map(([, , code]) => code)).toEqual(["updated()", "updated()"]);
    model.last_modified = "external-reorder";
    await expect(runtime.runBrowserCell(connectionId, kernel.id, { ...target, mutationId: "unsafe" }))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(python).toHaveBeenCalledTimes(2);
  } finally {
    store.work.releaseTurn(actor.turnId);
    await runtime.close();
    store.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("returns ephemeral output for read-only notebooks and never sends it to the Contents API", async () => {
  const { runtime, model, remote, connectionId } = await setup();
  Object.assign(model, { writable: false });
  const outputs = [{ output_type: "stream", text: "read-only" }];
  vi.spyOn(protocol, "executeRemoteCell").mockResolvedValue({ executionCount: 3, outputs });
  try {
    const kernel = await runtime.startKernel(connectionId, "ds", model.path);
    const result = await runtime.runBrowserCell(connectionId, kernel.id, { path: model.path, cellId: "a", mutationId: "readonly" });
    expect(result).toMatchObject({ previousLastModified: "t1", lastModified: "t1", source: "2+2", outputs, persisted: false });
    expect(remote.mock.calls.filter(([, method]) => method === "PUT")).toHaveLength(0);
  } finally { await runtime.close(); }
});

it("follows a native cell ID across moves and refuses missing, duplicated or stale positional references", async () => {
  const { runtime, agent, model, connectionId, remote } = await setup();
  const base = { connectionId, path: model.path };
  try {
    model.content.cells.unshift({ ...model.content.cells[0], id: "b", source: "first" });
    const read = (cellId: string) => agent.agentAction("chat", { ...base, action: "read", cellId });
    expect(await read("a")).toMatchObject({ cells: [{ cellId: "a", cellIndex: 1, source: "2+2" }] });
    const edit = { ...base, action: "edit", cellId: "a", expectedLastModified: "t1", source: "updated" };
    await expect(agent.agentAction("chat", { ...edit, cellIndex: 0, mutationId: "wrong" }))
      .rejects.toMatchObject({ statusCode: 409 });
    await expect(agent.agentAction("chat", { ...edit, cellId: "missing", mutationId: "missing" }))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(await agent.agentAction("chat", { ...edit, mutationId: "by-id" }))
      .toMatchObject({ cell: { cellId: "a", cellIndex: 1, source: "updated" } });
    expect(model.content.cells[0].source).toBe("first");
    model.content.cells[0].id = "a";
    await expect(read("a")).rejects.toMatchObject({ statusCode: 409 });
    Reflect.deleteProperty(model.content.cells[0], "id");
    const old = "legacy:0:t2";
    expect(await read(old)).toMatchObject({ cells: [{ cellId: old, source: "first" }] });
    expect(await agent.agentAction("chat", { ...edit, cellId: old, expectedLastModified: "t2", mutationId: "legacy" }))
      .toMatchObject({ cell: { cellId: "legacy:0:t3" } });
    await expect(read(old)).rejects.toMatchObject({ statusCode: 404 });
    expect(remote.mock.calls.filter(([url]) => url === "api/kernels")).toHaveLength(0);
  } finally { await runtime.close(); }
});

it("saves completed execution alongside a sibling edit without rerunning Python or overwriting an external edit to the target", async () => {
  const { runtime, agent, model, connectionId } = await setup();
  const args = { action: "run", path: model.path, connectionId, cellId: "a", kernelName: "ds" };
  const outputs = [{ output_type: "stream", text: "once" }];
  const run = vi.spyOn(protocol, "executeRemoteCell");
  model.content.cells.push({ ...model.content.cells[0], id: "sibling" });
  try {
    run.mockImplementationOnce(async () => {
      model.content.cells[1].source = "sibling edit";
      model.last_modified = "external";
      return { executionCount: 1, outputs };
    });
    const receipt = await agent.agentAction("chat", { ...args, mutationId: "first", expectedLastModified: "t1" });
    expect(receipt).toMatchObject({ status: "ok", cell: { cellId: "a", outputCount: 1 } });
    expect(model.content.cells[1].source).toBe("sibling edit");
    expect(model.content.cells[0].outputs).toEqual(outputs);
    run.mockImplementationOnce(async () => {
      model.content.cells[0].source = "target edit";
      model.last_modified = "another edit";
      return { executionCount: 2, outputs };
    });
    await expect(agent.agentAction("chat", { ...args, mutationId: "second", expectedLastModified: model.last_modified }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(model.content.cells[0]).toMatchObject({ source: "target edit", execution_count: 1 });
    expect(run).toHaveBeenCalledTimes(2);
  } finally { await runtime.close(); }
});

it("preserves a chat's running kernel across a rename through another connection", async () => {
  const { runtime, remote, connectionId, model } = await setup();
  try {
    const alias = await runtime.connect({
      sshHost: "remote", baseUrl: "https://jupyter.example/user/alice", token: "secret",
    });
    const other = await runtime.connect({
      sshHost: "remote", baseUrl: "https://jupyter.example/user/alice", token: "other",
    });
    const survivor = await runtime.agentKernel(connectionId, "chat", "ds", model.path);
    const separate = await runtime.agentKernel(other.id, "chat", "ds", model.path);
    const name = "renamed.ipynb";
    remote.mockResolvedValueOnce({ ...model, writable: true })
      .mockResolvedValueOnce({ ...model, writable: true, path: name });
    await runtime.renameNotebook(alias.id, model.path, name, model.last_modified);
    await expect(runtime.agentKernel(connectionId, "chat", "ds", model.path, false))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(await runtime.agentKernel(connectionId, "chat", "ds", name)).toEqual(survivor);
    expect(await runtime.agentKernel(other.id, "chat", "ds", model.path, false)).toEqual(separate);
    await runtime.closeAgentKernel(connectionId, "chat", "ds", name);
    expect(remote.mock.calls.filter(([path]) => path === "api/kernels")).toHaveLength(2);
    expect(remote).toHaveBeenLastCalledWith("api/kernels/" + survivor.id, "DELETE");
  } finally {
    await runtime.close();
  }
});

it("renames an owned notebook through an alias and replays its receipt without publishing twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "miracle-notebook-rename-"));
  const db = new Database(join(dir, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: dir, dataDir: db.dataDir, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  });
  const { runtime, agent, model, connectionId, remote } = await setup(store);
  const actor = { turnId: crypto.randomUUID(), chatId: "owner", isActive: () => true };
  const other = { turnId: crypto.randomUUID(), chatId: "other", isActive: () => true };
  const previousPath = model.path;
  Object.assign(model, { writable: true });
  try {
    const alias = await runtime.connect({
      sshHost: "remote", token: "secret", baseUrl: "https://jupyter.example/user/alice",
    });
    await store.work.runAs(actor, () => runtime.claimNotebook(connectionId, previousPath, "a"));
    const input = {
      action: "rename", connectionId: alias.id, path: previousPath,
      name: "May", expectedLastModified: "t1", mutationId: "rename",
    };
    await expect(store.work.runAs(other, () => agent.agentAction(other.chatId, input)))
      .rejects.toMatchObject({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" });
    const rename = (name = input.name) =>
      store.work.runAs(actor, () => agent.agentAction(actor.chatId, { ...input, name }));
    const receipt = {
      path: "May.ipynb", name: "May.ipynb", previousPath,
      lastModified: "t2", previousLastModified: "t1",
    };
    await expect(rename()).resolves.toEqual(receipt);
    await expect(rename("May.ipynb")).resolves.toEqual(receipt);
    await expect(rename("June")).rejects.toMatchObject({ statusCode: 409 });
    expect(remote.mock.calls.filter(([, method]) => method === "PATCH")).toHaveLength(1);
    expect(await agent.agentAction(actor.chatId, { action: "read", connectionId, path: receipt.path }))
      .toMatchObject({ name: receipt.name, lastModified: "t2", cellCount: 1 });
    const released = store.work.runAs(actor, () => store.work.end([
      { kind: "notebook-cell", connectionId: alias.id, path: previousPath, id: "a" },
    ]));
    expect(released.locks).toHaveLength(4);
    for (const id of [previousPath, receipt.path])
      for (const connection of [connectionId, alias.id]) {
        const target = { kind: "notebook" as const, id, connectionId: connection };
        expect(released.locks).toContainEqual(expect.objectContaining({ target, turnId: actor.turnId }));
        expect(() => store.work.check([target])).toThrow(expect.objectContaining({ statusCode: 423 }));
      }
    const events = db.query("SELECT entity_id, payload FROM project_events WHERE type='jupyter.changed'").rows;
    expect(events.map((event) => event.entity_id).sort()).toEqual([connectionId, alias.id].sort());
    expect(events.map((event) => JSON.parse(event.payload))).toEqual([receipt, receipt]);
  } finally {
    store.work.releaseTurn(actor.turnId);
    await runtime.close();
    store.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("requires a user-opened connection, conceals credentials, and replays successful mutations once", async () => {
  const { runtime, agent, remote, connectionId, model } = await setup();
  try {
    expect(await agent.agentAction("chat", { action: "connections" })).toEqual({
      connections: [
        {
          id: connectionId,
          sshHost: "remote",
          kernels: [{ name: "ds", displayName: "Data science" }],
        },
      ],
    });
    const create = {
      action: "create",
      path: "",
      connectionId,
      mutationId: "new",
    };
    const [a, b] = await Promise.all([
      agent.agentAction("chat", create),
      agent.agentAction("chat", create),
    ]);
    expect(a).toEqual(b);
    expect(
      remote.mock.calls.filter(
        ([p, m]) => p === "api/contents" && m === "POST",
      ),
    ).toHaveLength(1);
    const edit = {
      action: "edit",
      path: model.path,
      connectionId,
      cellIndex: 0,
      expectedLastModified: "t1",
      source: "42",
      mutationId: "replace",
    };
    await agent.agentAction("chat", edit);
    await agent.agentAction("chat", edit);
    expect(model.content.cells[0]).toMatchObject({
      source: "42",
      id: "a",
      metadata: { tags: ["keep"] },
    });
    await expect(
      agent.agentAction("chat", { ...edit, source: "43" }),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(
      agent.agentAction("chat", { ...edit, mutationId: "stale" }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(remote.mock.calls.filter(([, m]) => m === "PUT")).toHaveLength(1);
  } finally {
    await runtime.close();
  }
});

it("preserves the last execution on source edits and offers its saved output for pinning", async () => {
  const { runtime, agent, model, connectionId, remote } = await setup();
  const previous = {
    source: ["2+", "2"],
    execution_count: 7,
    outputs: [
      { output_type: "stream", name: "stdout", text: "4" },
      {
        output_type: "display_data",
        data: { "text/html": "<b>4</b>" },
        metadata: {},
      },
    ],
  };
  Object.assign(model.content.cells[0], previous);
  const target = {
    path: model.path,
    connectionId,
    cellIndex: 0,
    expectedLastModified: "t1",
  };
  try {
    expect(
      await agent.agentAction("chat", {
        ...target,
        action: "edit",
        mutationId: "same",
        source: "2+2",
      }),
    ).toMatchObject({
      lastModified: "t1",
      cell: { executionCount: 7, outputCount: 2 },
    });
    expect(
      remote.mock.calls.filter(([, method]) => method === "PUT"),
    ).toHaveLength(0);
    expect(model.content.cells[0]).toMatchObject(previous);
    expect(
      await agent.agentAction("chat", {
        ...target,
        action: "edit",
        mutationId: "changed",
        source: "3+3",
      }),
    ).toMatchObject({
      lastModified: "t2",
      cell: { source: "3+3", executionCount: 7, outputCount: 2 },
    });
    expect(model.content.cells[0]).toMatchObject({
      ...previous,
      source: "3+3",
    });
    expect(
      await agent.agentAction("chat", {
        ...target,
        action: "output",
        expectedLastModified: "t2",
      }),
    ).toEqual({
      name: model.name,
      path: model.path,
      cellIndex: 0,
      cellId: "a",
      last_modified: "t2",
      outputs: previous.outputs,
    });
    const added = await agent.agentAction("chat", {
      ...target,
      action: "edit",
      mutationId: "append",
      source: "",
      cellIndex: 1,
      expectedLastModified: "t2",
    });
    expect(added).toMatchObject({
      lastModified: "t3",
      cellCount: 2,
      cell: { executionCount: null, outputCount: 0 },
    });
  } finally {
    await runtime.close();
  }
});

it("persists outputs while keeping large MIME bundles out of model context and isolating chat kernels", async () => {
  const { runtime, agent, connectionId, model, remote } = await setup();
  const outputs = [
    {
      output_type: "display_data",
      data: { "image/png": "RICH-OUTPUT", "text/plain": "image preview" },
      metadata: {},
    },
  ];
  const exec = vi
    .spyOn(protocol, "executeRemoteCell")
    .mockResolvedValue({ executionCount: 1, outputs });
  const run = {
    action: "run",
    path: model.path,
    connectionId,
    cellIndex: 0,
    kernelName: "ds",
    expectedLastModified: "t1",
    mutationId: "run",
  };
  try {
    const receipt = await agent.agentAction("A", run);
    expect(receipt).toMatchObject({ status: "ok" });
    expect(await agent.agentAction("A", run)).toEqual(receipt);
    expect(JSON.stringify(receipt)).not.toContain("RICH-OUTPUT");
    expect(
      await agent.agentAction("A", {
        action: "output",
        connectionId,
        path: model.path,
        cellIndex: 0,
        expectedLastModified: "t2",
      }),
    ).toMatchObject({ outputs });
    await expect(
      agent.agentAction("B", {
        action: "interrupt",
        connectionId,
        path: model.path,
        kernelName: "ds",
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await agent.agentAction("B", {
      ...run,
      mutationId: "run-b",
      expectedLastModified: "t2",
    });
    await agent.agentAction("A", {
      ...run,
      mutationId: "next",
      expectedLastModified: "t3",
    });
    expect(exec.mock.calls.map(([, id]) => id)).toEqual([
      "kernel-1",
      "kernel-2",
      "kernel-1",
    ]);
    await expect(
      runtime.interrupt(connectionId, "kernel-1"),
    ).rejects.toMatchObject({ statusCode: 404 });
    const restart = {
      action: "restart",
      connectionId,
      path: model.path,
      kernelName: "ds",
      mutationId: "restart-once",
    };
    await expect(agent.agentAction("C", restart)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(await agent.agentAction("A", restart)).toEqual({ ok: true });
    expect(await agent.agentAction("A", restart)).toEqual({ ok: true });
    expect(remote.mock.calls.filter(([p]) => p.endsWith("/restart"))).toEqual([
      ["api/kernels/kernel-1/restart", "POST"],
    ]);
    await agent.closeChat("A");
    expect(remote).toHaveBeenLastCalledWith("api/kernels/kernel-1", "DELETE");
    await agent.agentAction("B", {
      action: "interrupt",
      connectionId,
      path: model.path,
      kernelName: "ds",
    });
    expect(remote).toHaveBeenLastCalledWith(
      "api/kernels/kernel-2/interrupt",
      "POST",
    );
  } finally {
    await runtime.close();
  }
});

it("pages complete cell source without breaking Unicode or silently omitting the tail", async () => {
  const { runtime, agent, model, connectionId } = await setup();
  model.content.cells[0].source = "a".repeat(8191) + "🐍" + '\nprint("tail")';
  try {
    const read = {
      action: "read",
      connectionId,
      path: model.path,
      cellIndex: 0,
    };
    const first = (await agent.agentAction("A", read)) as {
      cells: Array<{
        source: string;
        sourceLength: number;
        nextSourceOffset: number;
      }>;
    };
    expect(first.cells[0].sourceLength).toBe(
      model.content.cells[0].source.length,
    );
    expect(first.cells[0].source.endsWith("🐍")).toBe(true);
    const rest = (await agent.agentAction("A", {
      ...read,
      sourceOffset: first.cells[0].nextSourceOffset,
    })) as typeof first;
    expect(first.cells[0].source + rest.cells[0].source).toBe(
      model.content.cells[0].source,
    );
    expect(rest.cells[0].nextSourceOffset).toBeUndefined();
  } finally {
    await runtime.close();
  }
});
it("invalidates mutation receipts when their authorized connection closes", async () => {
  const { runtime, agent, connectionId } = await setup();
  const action = {
    action: "create",
    path: "",
    connectionId,
    mutationId: "created",
  };
  await agent.agentAction("A", action);
  await runtime.disconnect(connectionId);
  await expect(agent.agentAction("A", action)).rejects.toMatchObject({
    statusCode: 404,
  });
});

it("manages saved cells using notebook indices, optimistic revisions and mutation receipts", async () => {
  const { runtime, agent, model, remote, connectionId } = await setup();
  try {
    let n = 0;
    async function manage(cellIndex: number, operation: object) {
      const params = {
        action: "manage",
        cellIndex,
        operation,
        connectionId,
        path: model.path,
        mutationId: "cell-" + ++n,
        expectedLastModified: model.last_modified,
      };
      const response = await agent.agentAction("chat", params);
      expect(await agent.agentAction("chat", params)).toEqual(response);
      return response;
    }
    await manage(0, {
      kind: "insert",
      cellType: "markdown",
      source: "# 🐍\nnext",
    });
    expect(model.content.cells[0]).toMatchObject({
      cell_type: "markdown",
      source: "# 🐍\nnext",
    });
    expect(model.content.cells[0]).not.toHaveProperty("outputs");
    await manage(0, { kind: "copy", toIndex: 2 });
    const id = model.content.cells[2].id;
    expect(id).not.toBe(model.content.cells[0].id);
    await manage(2, { kind: "move", toIndex: 0 });
    expect(model.content.cells[0].id).toBe(id);
    await manage(0, { kind: "changeType", cellType: "code" });
    expect(model.content.cells[0]).toMatchObject({
      id,
      outputs: [],
      execution_count: null,
    });
    await expect(
      manage(0, { kind: "split", cursorPos: 3 }),
    ).rejects.toMatchObject({ statusCode: 400 });
    const executed = {
      outputs: [{ output_type: "stream", text: "prior run" }],
      execution_count: 7,
    };
    Object.assign(model.content.cells[0], executed);
    await manage(0, { kind: "split", cursorPos: 4 });
    expect(model.content.cells.slice(0, 2)).toMatchObject([
      { source: "# 🐍", outputs: [], execution_count: null },
      { source: "\nnext", outputs: [], execution_count: null },
    ]);
    Object.assign(model.content.cells[0], executed);
    Object.assign(model.content.cells[1], executed);
    await manage(0, { kind: "mergeBelow" });
    expect(model.content.cells[0]).toMatchObject({
      source: "# 🐍\nnext",
      outputs: [],
      execution_count: null,
    });
    await manage(0, { kind: "delete" });
    expect(model.content.cells.map((c) => c.cell_type)).toEqual([
      "markdown",
      "code",
    ]);
    await expect(
      agent.agentAction("chat", {
        action: "manage",
        cellIndex: 0,
        operation: { kind: "delete" },
        connectionId,
        path: model.path,
        expectedLastModified: "t1",
        mutationId: "stale",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(manage(1, { kind: "mergeBelow" })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(
      remote.mock.calls.filter(([, method]) => method === "PUT"),
    ).toHaveLength(7);
  } finally {
    await runtime.close();
  }
});

it("reports silent agent execution, hydrates active cells and returns the saved receipt without rerunning Python", async () => {
  const { runtime, agent, model, connectionId } = await setup();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const python = vi.spyOn(protocol, "executeRemoteCell").mockImplementation(async (...args) => {
    args[6]?.();
    args[7]?.("busy");
    started.resolve();
    await finish.promise;
    return { executionCount: 1, outputs: [] };
  });
  const key = { path: model.path, connectionId, mutationId: "slow" };
  const status = { ...key, action: "execution_status", waitMs: 10000 };
  vi.useFakeTimers();
  try {
    const initial = agent.agentAction("chat", { ...key, action: "run", cellId: "a",
      expectedLastModified: "t1", kernelName: "ds" });
    await started.promise;
    expect(runtime.agentCellExecutions(connectionId, model.path)).toEqual([{ cellId: "a", status: "running" }]);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(initial).resolves.toMatchObject({ ...key, status: "running", phase: "executing",
      silentMs: 5000, lastKernelMessage: "busy" });
    await expect(agent.agentAction("another-chat", status)).rejects.toMatchObject({ statusCode: 404 });
    const waiting = agent.agentAction("chat", status);
    finish.resolve();
    await expect(waiting).resolves.toMatchObject({ status: "ok", lastModified: "t2" });
    await expect(agent.agentAction("chat", status)).resolves.toEqual(await waiting);
    expect(runtime.agentCellExecutions(connectionId, model.path)).toEqual([]);
    expect(python).toHaveBeenCalledTimes(1);
  } finally { finish.resolve(); vi.useRealTimers(); await runtime.close(); }
});

it("appends research in one write and runs dependent code once, in order, until the first saved error", async () => {
  const { runtime, agent, model, connectionId, remote } = await setup();
  const target = { path: model.path, connectionId };
  const append = {
    ...target,
    action: "append",
    mutationId: "append",
    expectedLastModified: "t1",
    cells: [
      { cellType: "markdown", source: "## Проверка" },
      { cellType: "code", source: "  \n" },
      { cellType: "code", source: "x = 0" },
      { cellType: "code", source: "1 / x" },
      { cellType: "code", source: "never()" },
    ],
  };
  const python = vi
    .spyOn(protocol, "executeRemoteCell")
    .mockResolvedValueOnce({
      executionCount: 1,
      outputs: [{ output_type: "stream", text: "4" }],
    })
    .mockResolvedValueOnce({ executionCount: 2, outputs: [] })
    .mockResolvedValueOnce({
      executionCount: 3,
      outputs: [
        {
          output_type: "error",
          ename: "ZeroDivisionError",
          evalue: "division by zero",
          traceback: ["secret"],
        },
        { output_type: "stream", text: "later" },
      ],
    });
  try {
    const receipt = await agent.agentAction("A", append);
    expect(await agent.agentAction("A", append)).toEqual(receipt);
    expect(receipt).toMatchObject({ cellCount: 6, lastModified: "t2" });
    expect(JSON.stringify(receipt)).not.toContain("never");
    expect(
      remote.mock.calls.filter(([, method]) => method === "PUT"),
    ).toHaveLength(1);
    expect(model.content.cells[1].cell_type).toBe("markdown");
    expect(model.content.cells[1]).not.toHaveProperty("outputs");
    const run = {
      ...target,
      action: "run_notebook",
      kernelName: "ds",
      mutationId: "run",
      expectedLastModified: "t2",
    };
    const response = await agent.agentAction("A", run);
    expect(await agent.agentAction("A", run)).toEqual(response);
    expect(response).toMatchObject({
      status: "error",
      completedCodeCells: 3,
      totalCodeCells: 4,
      failedCellIndex: 4,
      lastModified: "t5",
      cells: [
        { cellIndex: 0 },
        { cellIndex: 3 },
        {
          cellIndex: 4,
          output: {
            errorName: "ZeroDivisionError",
            preview: "division by zero",
          },
        },
      ],
    });
    expect(JSON.stringify(response)).not.toMatch(/secret|never/);
    expect(python.mock.calls.map(([, id, source]) => [id, source])).toEqual([
      ["kernel-1", "2+2"],
      ["kernel-1", "x = 0"],
      ["kernel-1", "1 / x"],
    ]);
    expect(model.content.cells[4]).toMatchObject({
      execution_count: 3,
      outputs: [{ output_type: "error" }, { output_type: "stream" }],
    });
    expect(model.content.cells[5].execution_count).toBeNull();
    await expect(
      agent.agentAction("A", { ...run, mutationId: "stale" }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(python).toHaveBeenCalledTimes(3);
  } finally {
    await runtime.close();
  }
});

it("polls a batch without reissuing code, bounds previews, and emits final-revision legacy IDs", async () => {
  const { runtime, agent, model, connectionId } = await setup();
  model.content.nbformat_minor = 4;
  model.content.cells = Array.from({ length: 10 }, (_, i) => ({
    ...model.content.cells[0],
    id: "",
    source: "print(" + i + ")",
  }));
  const started = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  let count = 0;
  const python = vi
    .spyOn(protocol, "executeRemoteCell")
    .mockImplementation(async () => {
      if (++count === 2) {
        started.resolve();
        await done.promise;
      }
      return {
        executionCount: count,
        outputs: [
          {
            output_type: "display_data",
            data: {
              "image/png": "opaque".repeat(10000),
              "text/plain": "a".repeat(10000),
            },
          },
        ],
      };
    });
  const key = { connectionId, path: model.path, mutationId: "batch" };
  const status = { ...key, action: "execution_status", waitMs: 10000 };
  vi.useFakeTimers();
  try {
    const first = agent.agentAction("A", {
      ...key,
      action: "run_notebook",
      kernelName: "ds",
      expectedLastModified: "t1",
    });
    await started.promise;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await first).toMatchObject({
      status: "running",
      cellIndex: 1,
      totalCodeCells: 10,
      completedCodeCells: 1,
    });
    await expect(agent.agentAction("B", status)).rejects.toMatchObject({
      statusCode: 404,
    });
    const waiting = agent.agentAction("A", status);
    done.resolve();
    const reply = (await waiting) as { cells: unknown[] };
    expect(reply).toMatchObject({
      status: "ok",
      lastModified: "t11",
      completedCodeCells: 10,
    });
    expect(reply.cells).toHaveLength(8);
    expect(reply.cells[0]).toMatchObject({ cellId: "legacy:2:t11" });
    expect(reply.cells.at(-1)).toMatchObject({ cellId: "legacy:9:t11" });
    expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThan(8000);
    expect(JSON.stringify(reply)).not.toContain("opaque");
    expect(await agent.agentAction("A", status)).toEqual(reply);
    expect(python).toHaveBeenCalledTimes(10);
  } finally {
    done.resolve();
    vi.useRealTimers();
    await runtime.close();
  }
});

it("never runs externally changed code after a batch has begun", async () => {
  const { runtime, agent, model, connectionId } = await setup();
  model.content.cells.push({ ...model.content.cells[0], id: "b" });
  const python = vi
    .spyOn(protocol, "executeRemoteCell")
    .mockImplementation(async () => {
      model.content.cells[1].source = "different()";
      model.last_modified = "external";
      return { executionCount: 1, outputs: [] };
    });
  try {
    await expect(
      agent.agentAction("A", {
        action: "run_notebook",
        kernelName: "ds",
        mutationId: "batch",
        connectionId,
        path: model.path,
        expectedLastModified: "t1",
      }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(python).toHaveBeenCalledTimes(1);
    expect(model.content.cells[1].source).toBe("different()");
  } finally {
    await runtime.close();
  }
});

async function setupDirectories() {
  const dir = mkdtempSync(join(tmpdir(), "miracle-jupyter-folder-"));
  const db = new Database(join(dir, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: dir, dataDir: db.dataDir, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  });
  const { runtime, connectionId, remote } = await setup(store);
  onTestFinished(async () => {
    await runtime.close();
    store.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const connect = (token: string) => runtime.connect({
    sshHost: "remote", token, baseUrl: "https://jupyter.example/user/alice",
  });
  const alias = await connect("secret"), other = await connect("different");
  const path = "reports/sub/note.ipynb";
  const kernel = await runtime.startKernel(connectionId, "ds", path);
  const agent = await runtime.agentKernel(alias.id, "chat", "ds", path);
  const unrelated = await runtime.agentKernel(other.id, "chat", "ds", path);
  const directory = { type: "directory", writable: true, path: "reports", last_modified: "t1" };
  const events = () => db.query("SELECT entity_id, payload FROM project_events WHERE type='jupyter.changed' ORDER BY id").rows;
  return { runtime, store, connectionId, alias, other, remote, path, kernel, agent, unrelated, directory, events };
}

it("detaches descendant kernels and notifies only connections sharing the deleted Jupyter folder", async () => {
  const { runtime, connectionId, alias, other, remote, path, kernel, agent, unrelated, directory, events } = await setupDirectories();
  remote.mockResolvedValueOnce(directory).mockResolvedValueOnce(null);
  await runtime.deleteDirectory(alias.id, "reports", "t1");
  expect(() => runtime.duringNotebookExecution(connectionId, path, undefined, kernel.id, undefined, vi.fn()))
    .toThrow(expect.objectContaining({ statusCode: 409 }));
  expect(await runtime.agentKernel(alias.id, "chat", "ds", path)).not.toEqual(agent);
  expect(await runtime.agentKernel(other.id, "chat", "ds", path)).toEqual(unrelated);
  expect(events().map(row => row.entity_id).sort()).toEqual([connectionId, alias.id].sort());
  for (const event of events())
    expect(JSON.parse(event.payload)).toEqual({ path: "reports", deleted: true });
});

it("moves nested browser and agent kernels with the directory and publishes only to the same Jupyter scope", async () => {
  const { runtime, connectionId, alias, other, remote, path, kernel, agent, unrelated, directory, events } = await setupDirectories();
  const missing = Object.assign(Error("missing"), { statusCode: 404 });
  const oldDestination = await runtime.agentKernel(connectionId, "stale", "ds", "archive/sub/note.ipynb");
  const sibling = await runtime.agentKernel(connectionId, "chat", "ds", "reports-old/note.ipynb");
  remote.mockRejectedValueOnce(missing).mockResolvedValueOnce({ ...directory, path: "reports/sub/new" })
    .mockResolvedValueOnce(directory).mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({ ...directory, path: "archive", last_modified: "t2" });
  await runtime.createDirectory(connectionId, "reports/sub/new");
  const result = await runtime.renameDirectory(alias.id, "reports", "archive", "t1");
  const moved = "archive/sub/note.ipynb";
  expect(() => runtime.duringNotebookExecution(connectionId, path, undefined, kernel.id, undefined, vi.fn()))
    .toThrow(expect.objectContaining({ statusCode: 409 }));
  await expect(runtime.duringNotebookExecution(connectionId, moved, undefined, kernel.id, undefined, async () => "ok"))
    .resolves.toBe("ok");
  expect(await runtime.agentKernel(alias.id, "chat", "ds", moved, false)).toEqual(agent);
  expect(await runtime.agentKernel(other.id, "chat", "ds", path, false)).toEqual(unrelated);
  expect(await runtime.agentKernel(connectionId, "chat", "ds", "reports-old/note.ipynb", false)).toEqual(sibling);
  expect(await runtime.agentKernel(connectionId, "stale", "ds", moved)).not.toEqual(oldDestination);
  expect(events()).toHaveLength(4);
  for (const id of [connectionId, alias.id])
    expect(events().filter(row => row.entity_id === id).map(row => JSON.parse(row.payload))).toEqual([
      { path: "reports/sub/new", created: true, directory: true, lastModified: "t1" },
      result,
    ]);
});

it("rejects a folder rename before remote access if the agent holds a cell at either path", async () => {
  const { runtime, store, connectionId, alias, remote, events } = await setupDirectories();
  const actor = { chatId: "chat", turnId: crypto.randomUUID(), isActive: () => true };
  remote.mockClear();
  for (const path of ["reports/sub/note.ipynb", "archive/sub/note.ipynb"]) {
    await store.work.runAs(actor, () => runtime.claimNotebook(connectionId, path, "cell"));
    await expect(runtime.renameDirectory(alias.id, "reports", "archive", "t1"))
      .rejects.toMatchObject({ statusCode: 423, code: "ENTITY_AGENT_LOCKED" });
    store.work.releaseTurn(actor.turnId);
  }
  expect(remote).not.toHaveBeenCalled();
  expect(events()).toEqual([]);
});

it("protects only the exported Jupyter file across connection aliases until turn end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "miracle-notebook-export-"));
  const db = new Database(join(dir, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: dir, dataDir: db.dataDir, workspaceId: crypto.randomUUID(), instanceId: crypto.randomUUID(),
  });
  const { runtime, model, connectionId, remote } = await setup(store);
  const actor = { turnId: crypto.randomUUID(), chatId: "owner", isActive: () => true };
  try {
    const alias = await runtime.connect({
      sshHost: "remote", token: "secret", baseUrl: "https://jupyter.example/user/alice",
    });
    remote
      .mockImplementationOnce(async () => ({ ...model, writable: true }))
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error("not found"), { statusCode: 404 });
      })
      .mockImplementationOnce(async (path) => ({
        type: "file", path: path.slice("api/contents/".length), last_modified: "t2",
      }));
    const { path } = await store.work.runAs(actor, () =>
      runtime.createSnapshotFile(connectionId, model.path, "{}"),
    );
    expect(store.work.snapshot().locks.map((item) => item.target.id)).toEqual([path, path]);
    await expect(runtime.saveFile(alias.id, path, "edit", "t2")).rejects.toMatchObject({ statusCode: 423 });
    await expect(runtime.deleteFile(alias.id, path, "t2")).rejects.toMatchObject({ statusCode: 423 });
    store.work.releaseTurn(actor.turnId);
    remote.mockResolvedValueOnce({ type: "file", path, writable: true, last_modified: "t2" })
      .mockResolvedValueOnce(null);
    await runtime.deleteFile(alias.id, path, "t2");
    expect(remote).toHaveBeenLastCalledWith("api/contents/" + path, "DELETE");
  } finally {
    await runtime.close();
    store.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("authorizes a frozen SQL snapshot, writes JSON beside the notebook once, and sends neither rows nor query text to the model", async () => {
  const { runtime, agent, model, connectionId, remote } = await setup();
  const resultSetId = crypto.randomUUID();
  const input = {
    path: model.path,
    connectionId,
    mutationId: "export",
    resultSetId,
  };
  const active = { turn: { chatId: "A" } } as ActiveAgent;
  const stored = Array.from({ length: 501 }, (_, i) => [
    i,
    "秘密",
    i ? null : ["one", "two"],
  ]);
  const rows = vi.fn(async (_id: string, offset: number, limit: number) =>
    stored.slice(offset, offset + limit),
  );
  const result = {
    id: resultSetId,
    columns: ["i", "value", "nested"].map((name) => ({ name, type: "any" })),
    source: { sql: "select secret from private" },
    rowCount: stored.length,
    byteCount: 12345,
    partial: false,
  };
  const requestPermission = vi
    .fn()
    .mockResolvedValueOnce({ behavior: "deny" })
    .mockResolvedValue({ behavior: "allow" });
  const manager = {
    requestPermission,
    store: { work: { assertActor: () => {} } },
    services: { jupyter: agent, result: async () => result, rows },
  } as unknown as AgentManager;
  const transfer = (mutationId: string) =>
    callJupyterTool(manager, active, "jupyter_export_result", {
      ...input,
      mutationId,
    });
  try {
    await expect(transfer("deny")).rejects.toMatchObject({ statusCode: 403 });
    expect(rows).not.toHaveBeenCalled();
    expect(remote.mock.calls.some(([, method]) => method === "PUT")).toBe(
      false,
    );
    result.partial = true;
    await expect(transfer("incomplete")).rejects.toMatchObject({
      statusCode: 409,
    });
    result.partial = false;
    remote
      .mockImplementationOnce(async () => ({ ...model, writable: true }))
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error("not found"), { statusCode: 404 });
      })
      .mockImplementationOnce(async (path) => ({
        type: "file",
        path: path.slice("api/contents/".length),
        last_modified: "t2",
      }));
    const receipt = await transfer("approved");
    expect(await transfer("approved")).toEqual(receipt);
    expect(requestPermission).toHaveBeenCalledTimes(2);
    expect(receipt).toMatchObject({
      resultSetId,
      rowCount: 501,
      partial: false,
      name: expect.stringMatching(/^miracle-.*\.json$/),
    });
    expect(JSON.stringify(receipt)).not.toMatch(/秘密|select secret/);
    expect(rows).toHaveBeenCalledTimes(2);
    const puts = remote.mock.calls.filter(([, method]) => method === "PUT");
    expect(puts).toHaveLength(1);
    const sent = Buffer.from(
      (puts[0][2] as { content: string }).content,
      "base64",
    ).toString("utf8");
    expect(JSON.parse(sent)).toMatchObject({
      resultSetId,
      columns: ["i", "value", "nested"],
      rows: stored,
    });
    expect(sent).not.toMatch(/select secret/);
    remote
      .mockImplementationOnce(async () => ({ ...model, writable: true }))
      .mockImplementationOnce(async () => ({ type: "file" }));
    await expect(transfer("exists")).rejects.toMatchObject({ statusCode: 409 });
    expect(
      remote.mock.calls.filter(([, method]) => method === "PUT"),
    ).toHaveLength(1);
  } finally {
    await runtime.close();
  }
});

it("pins a native table with an optional citation and returns a link to the exact saved cell", async () => {
  const dir = mkdtempSync(join(tmpdir(), "miracle-notebook-pin-"));
  const db = new Database(join(dir, ".miracle"));
  migrate(db, () => {});
  const store = new ProjectStore(db, new SecretBox(Buffer.alloc(32)), {
    projectRoot: dir,
    dataDir: db.dataDir,
    workspaceId: crypto.randomUUID(),
    instanceId: crypto.randomUUID(),
  });
  const { runtime, agent, model, connectionId } = await setup(store);
  const operations = new WorkspaceOperations(store, async () => {});
  const manager = {
    store,
    operations,
    services: { jupyter: agent },
  } as unknown as AgentManager;
  const active = { turn: { chatId: "A" } } as ActiveAgent;
  const board = operations.createBoard({ name: "Study" });
  Object.assign(model.content.cells[0], {
    execution_count: 1,
    outputs: [
      {
        output_type: "display_data",
        data: {
          "text/html":
            "<table><thead><tr><th>Revenue</th></tr></thead><tbody><tr><td>12</td></tr></tbody></table>",
        },
      },
    ],
  });
  try {
    const receipt = (await callJupyterTool(
      manager,
      active,
      "jupyter_pin_output",
      {
        connectionId,
        path: model.path,
        cellIndex: 0,
        expectedLastModified: "t1",
        boardId: board.id,
        baseRevision: board.revision,
        mutationId: crypto.randomUUID(),
        x: 0,
        y: 0,
        includeSource: true,
      },
    )) as { sourceLink: string };
    expect(parseAgentObjectLink(receipt.sourceLink)).toEqual({
      kind: "notebook",
      connectionId,
      path: model.path,
      cellId: "a",
    });
    expect(operations.board(board.id).document.nodes[0].data).toMatchObject({
      kind: "table",
      subtitle: "Untitled.ipynb · ячейка 1",
    });
  } finally {
    await runtime.close();
    store.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
