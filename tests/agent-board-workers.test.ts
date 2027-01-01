import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore } from "../src/server/project-store";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type ActiveAgent,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { callMiracleTool } from "../src/server/agents/tools";
import { BoardWorkers } from "../src/server/agents/board-workers";
import { registerAgentRoutes } from "../src/server/agents/routes";
import { workerPrompt } from "../src/server/agents/worker-prompt";
import { resolveMcpCall } from "../src/server/agents/tool-search";
import { createEmptyVisualTable } from "../src/shared/visual-table";

let root: string, db: Database, store: ProjectStore;
let operations: WorkspaceOperations, manager: AgentManager;
let chatId: string, boardId: string;

const node = (id: string) => ({
  id,
  type: "artifact",
  position: { x: 0, y: 0 },
  data: { kind: "note", title: id, text: "initial" },
});

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-board-workers-")));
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
  operations = new WorkspaceOperations(store, async () => {});
  manager = new AgentManager(
    store,
    operations,
    {} as AgentToolServices,
    () => "http://127.0.0.1",
  );
  const profile = store.saveProfile({
    name: "Board worker fixture",
    provider: "claude",
    command: `FIXTURE_CONTROL='${root}' '${process.execPath}' '${resolve("tests/fixtures/agents/board-worker.mjs")}'`,
  });
  chatId = store.createChat({ profileId: profile.id }).id;
  boardId = operations.createBoard({
    name: "Planning",
    document: {
      schemaVersion: 1,
      nodes: [node("a"), node("b"), node("c"), node("d")],
      edges: [{ id: "ab", source: "a", target: "b" }],
    },
  }).id;
});

afterEach(async () => {
  await manager?.close();
  store?.close();
  db?.close();
  if (root) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

type Peer = { token?: string; pid: number; args: string[]; prompt: string };
async function peer(name: string): Promise<Peer> {
  let result!: Peer;
  await vi.waitFor(
    () => {
      result = JSON.parse(readFileSync(join(root, name + ".json"), "utf8"));
    },
    { timeout: 8000 },
  );
  if (name === "root") {
    expect(result.token).toBeUndefined();
    const config = JSON.parse(result.args[result.args.indexOf("--mcp-config") + 1]);
    expect(config.mcpServers.miracle.type).toBe("stdio");
  } else {
    expect(result.token).toBeTruthy();
  }
  return result;
}

async function start(colorContext?: ActiveAgent["colorContext"]) {
  manager.start(chatId, {
    content: "Root request",
    colorContext,
    clientRequestId: randomUUID(),
  });
  return peer("root");
}

const assignment = (name: string, id: string) => ({
  id: boardId,
  nodeIds: [id],
  name,
  task: "Edit the assigned block",
  mutationId: randomUUID(),
});
const target = (id: string) => ({ kind: "board-node" as const, boardId, id });
const patch = (id: string, text: string) => ({
  id: boardId,
  baseRevision: operations.board(boardId).revision,
  mutationId: randomUUID(),
  operations: [{ type: "update_node", id, patch: { data: { text } } }],
});

it("gives a worker one complete snapshot or only its scope for a large target", () => {
  const scope = {
    id: randomUUID(), name: "writer", color: 1, boardId,
    nodeIds: ["c"], edgeIds: [],
  };
  const task = "Correct a typo";
  const compact = workerPrompt(operations, scope, task);
  expect(compact).toContain(`baseRevision=${operations.board(boardId).revision}`);
  expect(compact).toContain('response:"items"');
  expect(compact).toContain("initial");
  expect(compact).not.toContain('"nodeIds"');
  expect(compact).not.toContain('"id":"a"');
  expect(compact).not.toContain("Reserved edge IDs");
  expect(Buffer.byteLength(compact)).toBeLessThan(1400);

  operations.patchBoard(boardId, patch("c", "private-prefix" + "я".repeat(1200)));
  const large = workerPrompt(operations, scope, task);
  expect(large).toContain('"nodeIds":["c"]');
  expect(large).toContain("dataFields");
  expect(large).not.toContain("private-prefix");
  expect(large).not.toMatch(/baseRevision=\d/);
  expect(large.endsWith(task)).toBe(true);

  const proposal = workerPrompt(operations, { ...scope, proposalOnly: true }, task);
  expect(proposal).toContain("read-only proposal");
  expect(proposal).not.toMatch(/board_patch|call_tool|board_spatial/);
});

it("points workers at the relevant guides within their assigned scope", () => {
  const scope = {
    id: randomUUID(), name: "check", color: 0, boardId, nodeIds: ["c"], edgeIds: [], proposalOnly: true,
  };
  for (const [task, section] of [
    ["Поменяй подписи данных", "labelColumn"],
    ["График функции y = cos(x)", "functionPlot"],
    ["Условное форматирование сводной", "preview_board_table"],
  ]) {
    const prompt = workerPrompt(operations, scope, task);
    expect(prompt).toContain(section);
    expect(prompt).not.toMatch(/create_linked_charts|inspect_board_view|board_patch|call_tool/);
  }
});

it("keeps the explicit edge first and bounds implicit edges even for multibyte IDs", () => {
  const prompt = workerPrompt(operations, {
    id: randomUUID(), name: "edge", color: 0, boardId, nodeIds: ["a"],
    edgeIds: ["ab", ...Array.from({ length: 100 }, (_, i) => "ю".repeat(160) + i)],
  }, "Check links");
  expect(prompt).toContain('"edgeIds":["ab"');
  expect(prompt).toContain("101 reserved edges");
  expect(Buffer.byteLength(prompt)).toBeLessThan(9500);
});

it("keeps cell assignments and evidence reviews free of board editing instructions", () => {
  const identity = {
    id: randomUUID(), name: "check", color: 0, nodeIds: [], edgeIds: [],
  };
  const notebook = { connectionId: randomUUID(), path: "n.ipynb", cellIds: ["one"] };
  const reader = workerPrompt(operations, { ...identity, notebook, proposalOnly: true }, "Check");
  expect(reader).toContain(JSON.stringify(notebook));
  expect(reader).toContain("nextSourceOffset");
  expect(reader).not.toMatch(/jupyter_edit_cell|board_patch|call_tool/);
  const editor = workerPrompt(operations, { ...identity, notebook }, "Fix");
  expect(editor).toContain("expectedLastModified");
  expect(editor).not.toMatch(/board_patch|get_color_palette/);
  const review = workerPrompt(operations, {
    ...identity, review: { kind: "result", id: randomUUID() },
  }, "Verify");
  expect(review).toContain("read_result");
  expect(review).not.toMatch(/jupyter_|board_|call_tool/);
});

function finish(name: string) {
  writeFileSync(join(root, name + ".finish"), "");
}

const review = (name: string, target: object) => ({
  name,
  target,
  task: "Verify the evidence and report limitations",
  mutationId: randomUUID(),
});

it("validates the parent’s choices against the profile and passes them to each worker CLI", async () => {
  const parent = await start();
  const active = manager.active!;
  const catalog = await callMiracleTool(manager, active, "list_worker_models", {});
  expect(catalog).toEqual({ models: [
    { model: "fast", reasoningEfforts: ["low"] },
    { model: "deep", reasoningEfforts: ["medium", "high"] },
  ] });
  const choices = [
    { model: "fast", reasoningEffort: "low" },
    { model: "deep", reasoningEffort: "high" },
  ];
  await Promise.all(choices.map(async (choice, index) => {
    await callMiracleTool(manager, active, "delegate_board_task", {
      ...assignment(choice.model, index ? "c" : "a"), ...choice,
    });
    const { args } = await peer(choice.model);
    expect(args[args.indexOf("--model") + 1]).toBe(choice.model);
    expect(args[args.indexOf("--effort") + 1]).toBe(choice.reasoningEffort);
  }));
  expect(parent.args).not.toContain("--model");
  expect(parent.args).not.toContain("--effort");
});

it("delivers only unseen outcomes, including truncated previews and assignments added while waiting", async () => {
  await start();
  const gates = new Map<string, () => void>();
  const workers = new BoardWorkers(store, manager.active!, (agent, text, ready) => {
    ready();
    agent.buffer = text;
    const completion = new Promise<{ sessionId?: string }>((resolve) => {
      gates.set(agent.worker!.name, () => resolve({}));
    });
    return {
      completion,
      cancel: async () => gates.get(agent.worker!.name)!(),
      respond: () => {},
    };
  }, () => {});
  const check = (name: string, task: string) => ({
    ...review(name, { kind: "board", id: boardId }), task,
  });
  try {
    const short = workers.review(check("short", "OK"));
    const full = "x".repeat(500);
    const long = workers.review(check("long", full));
    const queued = workers.review(check("queued", "last"));
    expect(queued.status).toBe("queued");
    const delivered = vi.fn();
    const waiting = workers.waitForResults().then(delivered);
    const late = workers.review(check("late", "added after wait"));
    expect(workers.uncollectedResults()).toEqual([]);
    gates.get("short")!();
    gates.get("long")!();
    await vi.waitFor(() => expect(gates.size).toBe(4));
    await expect(workers.status({})).resolves.toMatchObject({
      tasks: [
        { id: short.id, summary: "OK" },
        { id: long.id, summary: full.slice(-320) },
        { id: queued.id, status: "running" },
        { id: late.id, status: "running" },
      ],
    });
    gates.get("queued")!();
    await workers.status({ taskId: queued.id, waitMs: 1000 });
    expect(delivered).not.toHaveBeenCalled();
    gates.get("late")!();
    await waiting;
    expect(workers.uncollectedResults()).toEqual([
      { id: long.id, name: "long", status: "completed", review: "board", summary: full },
      { id: late.id, name: "late", status: "completed", review: "board", summary: "added after wait" },
    ]);
    expect(workers.uncollectedResults()).toEqual([]);

    const retry = check("retry", "done");
    workers.review(retry);
    const cancelled = workers.review(check("cancelled", "not returned"));
    gates.get("retry")!();
    await workers.cancel({ taskId: cancelled.id });
    await workers.waitForResults();
    expect(workers.review(retry)).toMatchObject({ status: "completed" });
    expect(workers.uncollectedResults()).toEqual([]);
  } finally {
    await workers.stopAll();
  }
});

it("runs independent read-only reviews in parallel, limits their scope and advances the shared queue without lock events", async () => {
  const parent = await start();
  const active = manager.active!;
  const resultId = randomUUID();
  manager.services.result = vi.fn(async (id: string) => ({
    id,
    columns: [{ id: "amount", name: "amount", type: "Int32" }],
    rowCount: 1,
    byteCount: 4,
    source: { connectionId: randomUUID(), sql: "SELECT 42 AS amount" },
    createdAt: new Date().toISOString(),
  }));
  manager.services.rows = vi.fn(async () => [[42]]);
  const request = review("numbers", { kind: "result", id: resultId });
  const first = manager.startReview(active, request);
  await expect(
    callMiracleTool(manager, active, "delegate_review", request),
  ).resolves.toMatchObject({ id: first.id });
  expect(() =>
    manager.startReview(active, {
      ...request,
      target: { kind: "result", id: randomUUID() },
    }),
  ).toThrow(expect.objectContaining({ code: "MUTATION_CONFLICT" }));
  const second = manager.startReview(
    active,
    review("scene", { kind: "board", id: boardId }),
  );
  const queued = manager.startBoardTask(active, assignment("editor", "d"));
  const [numbers, scene] = await Promise.all([peer("numbers"), peer("scene")]);
  expect(new Set([parent.pid, numbers.pid, scene.pid]).size).toBe(3);
  expect(new Set([active.token, numbers.token, scene.token]).size).toBe(3);
  expect(numbers.prompt).toContain(resultId);
  expect(numbers.prompt).not.toContain(boardId);
  expect(scene.prompt).toContain(boardId);
  expect(scene.prompt).not.toContain(resultId);
  expect(scene.prompt).not.toContain("Root request");
  expect(scene.args).toContain("--strict-mcp-config");
  expect(store.work.snapshot().locks).toEqual([]);
  await expect(manager.boardTaskStatus(active, {})).resolves.toMatchObject({
    tasks: [
      { id: first.id, status: "running" },
      { id: second.id, status: "running" },
      { id: queued.id, status: "queued" },
    ],
  });

  const reader = manager.authenticate(`Bearer ${numbers.token}`);
  const critic = manager.authenticate(`Bearer ${scene.token}`);
  expect(
    manager
      .exposedTools(reader)
      .map((tool) => tool.name)
      .sort(),
  ).toEqual(["permission_prompt", "read_tool", "search_tools"]);
  await expect(
    callMiracleTool(manager, reader, "search_tools", { query: "sql" }),
  ).resolves.toMatchObject({ items: [{ name: "read_result" }] });
  await expect(
    callMiracleTool(manager, reader, "search_tools", { query: "board" }),
  ).resolves.toMatchObject({ items: [] });
  const read = resolveMcpCall(manager.availableTools(reader), "read_tool", {
    name: "read_result",
    arguments: { id: resultId },
  });
  expect(() =>
    resolveMcpCall(manager.availableTools(reader), "call_tool", {
      name: "read_result",
      arguments: { id: resultId },
    }),
  ).toThrow(expect.objectContaining({ code: "AGENT_WORK_SCOPE" }));
  await expect(
    callMiracleTool(manager, reader, read.name, read.input),
  ).resolves.toMatchObject({ rows: [[42]] });
  await expect(
    callMiracleTool(manager, critic, "read_board_items", {
      id: boardId,
      nodeIds: ["a"],
    }),
  ).resolves.toMatchObject({
    id: boardId,
    jsonChunk: expect.stringContaining("initial"),
  });
  const forbidden = { code: "AGENT_WORK_SCOPE" };
  for (const [worker, name, input] of [
    [critic, "get_color_palette", {}],
    [reader, "read_result", { id: randomUUID() }],
    [reader, "read_board_scene", { id: boardId }],
    [reader, "materialize_result", { id: resultId }],
    [reader, "delegate_review", request],
    [reader, "prepare_pull_request", {}],
    [critic, "write_project_file", {path:"other.md", baseRevision:null, content:"edit"}],
    [critic, "read_board_items", { id: randomUUID(), nodeIds: ["a"] }],
    [critic, "read_result", { id: resultId }],
    [critic, "begin_entity_work", { entities: [target("a")] }],
    [critic, "board_patch", patch("a", "unexpected edit")],
    [critic, "board_table_patch", { id: boardId, nodeId: "a" }],
  ] as const) {
    await expect(
      callMiracleTool(manager, worker, name, input),
    ).rejects.toMatchObject(forbidden);
  }
  expect(manager.services.result).toHaveBeenCalledTimes(1);
  expect(manager.services.rows).toHaveBeenCalledTimes(1);
  expect(() =>
    store.work.runAs(manager.workActor(critic), () =>
      operations.patchBoard(boardId, patch("a", "unexpected edit")),
    ),
  ).toThrow(expect.objectContaining(forbidden));
  expect(operations.board(boardId).document.nodes[0].data.text).toBe("initial");
  expect(store.work.snapshot().locks).toEqual([]);
  finish("numbers");
  await expect(
    manager.boardTaskStatus(active, { taskId: first.id, waitMs: 5000 }),
  ).resolves.toMatchObject({
    status: "completed",
    summary: expect.stringContaining("fixture finished"),
  });
  expect(() => manager.authenticate(`Bearer ${numbers.token}`)).toThrow();
  // No board claim was released by the reader. Its free slot must still be used.
  await peer("editor");
  expect(store.work.snapshot().locks.map((lock) => lock.target.id)).toEqual([
    "d",
  ]);
  await manager.cancelBoardTask(active, { taskId: second.id });
  expect(() => manager.authenticate(`Bearer ${scene.token}`)).toThrow();
  expect(store.work.snapshot().locks.map((lock) => lock.target.id)).toEqual([
    "d",
  ]);
  finish("editor");
  await expect(
    manager.boardTaskStatus(active, { taskId: queued.id, waitMs: 5000 }),
  ).resolves.toMatchObject({ status: "completed" });
  finish("root");
  await active.completion;
  expect(store.turn(active.turn.id).status).toBe("completed");
}, 20_000);

it("binds notebook review to the assigned connection and path and aborts in-flight reads on cancellation", async () => {
  await start();
  const active = manager.active!;
  const book = { connectionId: randomUUID(), path: "research/report.ipynb" };
  const task = manager.startReview(
    active,
    review("notebook", { kind: "notebook", ...book }),
  );
  const child = await peer("notebook");
  const reader = manager.authenticate(`Bearer ${child.token}`);
  const agentAction = vi.fn().mockResolvedValueOnce({ cellId: "proof" });
  Object.assign(manager.services, { jupyter: { agentAction } });
  const read = (input: object) =>
    callMiracleTool(manager, reader, "jupyter_read_notebook", input);
  await expect(read({ ...book, cellId: "proof" })).resolves.toEqual({
    cellId: "proof",
  });
  expect(agentAction).toHaveBeenCalledWith(
    chatId,
    { ...book, cellId: "proof", action: "read" },
    expect.any(AbortSignal),
  );
  for (const other of [
    { ...book, connectionId: randomUUID() },
    { ...book, path: "other/report.ipynb" },
  ]) {
    await expect(read(other)).rejects.toMatchObject({
      code: "AGENT_WORK_SCOPE",
    });
    await expect(
      manager.requestPermission(reader, {
        tool_name: "mcp__miracle__read_tool",
        input: { name: "jupyter_read_notebook", arguments: other },
      }),
    ).resolves.toMatchObject({ behavior: "deny" });
  }
  for (const name of [
    "jupyter_run_notebook",
    "jupyter_edit_cell",
    "jupyter_list_files",
  ])
    await expect(
      callMiracleTool(manager, reader, name, book),
    ).rejects.toMatchObject({
      code: "AGENT_WORK_SCOPE",
    });
  expect(agentAction).toHaveBeenCalledTimes(1);
  let started!: (signal: AbortSignal) => void;
  const reading = new Promise<AbortSignal>((resolve) => {
    started = resolve;
  });
  agentAction.mockImplementationOnce(
    (_chat, _input, signal: AbortSignal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
        started(signal);
      }),
  );
  const aborted = expect(read(book)).rejects.toMatchObject({
    name: "AbortError",
  });
  const signal = await reading;
  const cancel = manager.cancelBoardTask(active, { taskId: task.id });
  expect(() => manager.authenticate(`Bearer ${child.token}`)).toThrow();
  await expect(cancel).resolves.toMatchObject({ status: "cancelled" });
  await aborted;
  expect(signal.aborted).toBe(true);
  expect(store.work.snapshot().locks).toEqual([]);
}, 15_000);

it("keeps board proposals read-only until the parent can review and apply them", async () => {
  await start();
  const active = manager.active!;
  const task = manager.startBoardTask(active, {
    ...assignment("propose", "a"),
    proposalOnly: true,
  });
  const child = await peer("propose");
  expect(store.work.snapshot().locks).toEqual([]);
  expect(child.prompt).toContain("read-only proposal");
  const worker = manager.authenticate(`Bearer ${child.token}`);
  expect(manager.exposedTools(worker).map((t) => t.name)).not.toContain(
    "call_tool",
  );
  await expect(
    callMiracleTool(manager, worker, "read_board_items", {
      id: boardId,
      nodeIds: ["a"],
    }),
  ).resolves.toHaveProperty("revision");
  for (const [name, input] of [
    ["board_patch", patch("a", "not authorised")],
    ["board_table_format", { id: boardId, nodeId: "a", wrap: false }],
    ["presentation_template", { action: "save", sourceBoardId: boardId }],
    ["read_board_items", { id: boardId, slideIds: ["sensitive"] }],
    ["read_board_items", { id: boardId, nodeIds: ["b"] }],
    ["begin_entity_work", { entities: [target("a")] }],
  ] as const) {
    await expect(
      callMiracleTool(manager, worker, name, input),
    ).rejects.toMatchObject({ code: "AGENT_WORK_SCOPE" });
  }
  finish("propose");
  await expect(
    manager.boardTaskStatus(active, { taskId: task.id, waitMs: 5000 }),
  ).resolves.toMatchObject({ status: "completed", proposalOnly: true });
  expect(store.work.snapshot().locks).toEqual([]);
  await callMiracleTool(manager, active, "begin_entity_work", {
    entities: [target("a")],
  });
  await callMiracleTool(manager, active, "board_patch", patch("a", "parent"));
  expect(operations.board(boardId).document.nodes[0].data.text).toBe("parent");
  finish("root");
  await active.completion;
}, 15_000);

it("isolates subprocess capabilities, queues expanded overlapping claims, and deduplicates assignments", async () => {
  const saved = { name: "Основной текст на карточках", color: "#DDFFEE" };
  const parent = await start({
    theme: "blueprint",
    palettes: { colors: [{ id: "mint", ...saved }], sets: [] },
  });
  const active = manager.active!;
  const requestA = assignment("first", "a");
  store.work.runAs(manager.workActor(active), () => store.work.begin([target("a")]));
  const a = manager.startBoardTask(active, requestA);
  const b = manager.startBoardTask(active, assignment("overlap", "b"));
  const c = manager.startBoardTask(active, assignment("second", "c"));
  const d = manager.startBoardTask(active, assignment("fourth", "d"));
  const [first, second] = await Promise.all([peer("first"), peer("second")]);
  expect(new Set([parent.pid, first.pid, second.pid]).size).toBe(3);
  expect(new Set([active.token, first.token, second.token]).size).toBe(3);
  expect(first.prompt).not.toContain("Root request");
  expect(first.args).not.toContain("--resume");
  expect(first.args).toContain("--strict-mcp-config");
  expect(first.args[first.args.indexOf("--tools") + 1]).toBe("AskUserQuestion");
  expect(manager.startBoardTask(active, requestA)).toMatchObject({ id: a.id });
  expect(() =>
    manager.startBoardTask(active, { ...requestA, task: "Different" }),
  ).toThrow(expect.objectContaining({ code: "MUTATION_CONFLICT" }));
  await expect(
    manager.boardTaskStatus(active, { taskId: b.id }),
  ).resolves.toMatchObject({ status: "queued" });
  await expect(
    manager.boardTaskStatus(active, { taskId: d.id }),
  ).resolves.toMatchObject({ status: "queued" });
  const firstAgent = manager.authenticate(`Bearer ${first.token}`);
  const secondAgent = manager.authenticate(`Bearer ${second.token}`);
  expect(firstAgent.worker).toMatchObject({
    name: "first",
    nodeIds: ["a"],
    edgeIds: ["ab"],
  });
  expect(firstAgent.worker?.color).not.toBe(secondAgent.worker?.color);
  expect(manager.availableTools(firstAgent).some((t) => t.name === "get_color_palette")).toBe(true);
  await expect(
    callMiracleTool(manager, firstAgent, "get_text_styles", { kind: "board" }),
  ).resolves.toMatchObject({ kind: "board", styles: expect.any(Array) });
  expect(manager.availableTools(firstAgent).map(t => t.name)).toContain("board_table_format");
  for (const [name, input] of [
    ["board_table_format", { id: boardId, nodeId: "c", wrap: false }],
    ["board_table_format", { id: randomUUID(), nodeId: "a", wrap: false }],
    ["presentation_template", { action: "save", sourceBoardId: boardId }],
  ] as const) {
    await expect(
      callMiracleTool(manager, firstAgent, name, input),
    ).rejects.toMatchObject({ code: "AGENT_WORK_SCOPE" });
  }
  await expect(
    callMiracleTool(manager, firstAgent, "get_color_palette", {}),
  ).resolves.toMatchObject({
    theme: { id: "blueprint", source: "turn", colors: { text: "#f4f8ff" } },
    savedColors: [saved],
  });
  for (const name of ["chart_guide", "custom_chart_guide"]) {
    expect(
      manager.availableTools(firstAgent).some((tool) => tool.name === name),
    ).toBe(true);
    await expect(
      callMiracleTool(manager, firstAgent, name, {}),
    ).resolves.toHaveProperty("sections");
  }
  await expect(
    callMiracleTool(manager, firstAgent, "project_context", {}),
  ).rejects.toMatchObject({ code: "AGENT_WORK_SCOPE" });
  expect(
    store.work
      .snapshot()
      .locks.filter(({ worker }) => worker).map(({ target, worker }) => [target.id, worker?.name])
      .sort(),
  ).toEqual([
    ["a", "first"],
    ["ab", "first"],
    ["c", "second"],
  ]);
  expect(() =>
    store.work.runAs(manager.workActor(active), () =>
      operations.patchBoard(boardId, patch("a", "root")),
    ),
  ).not.toThrow();
  store.work.runAs(manager.workActor(active), () => store.work.end([target("a")]));
  expect(store.work.snapshot().locks.find(lock => lock.target.id === "a")?.worker?.id).toBe(a.id);
  expect(() =>
    store.work.runAs(manager.workActor(secondAgent), () =>
      operations.patchBoard(boardId, patch("a", "sibling")),
    ),
  ).toThrow(expect.objectContaining({ code: "AGENT_WORK_SCOPE" }));
  expect(() =>
    store.work.runAs(manager.workActor(firstAgent), () =>
      operations.patchBoard(boardId, patch("d", "escape")),
    ),
  ).toThrow(expect.objectContaining({ code: "AGENT_WORK_SCOPE" }));
  store.work.runAs(manager.workActor(firstAgent), () =>
    store.work.end([target("a")]),
  );
  expect(() => operations.patchBoard(boardId, patch("a", "user"))).toThrow(
    expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
  );
  store.work.runAs(manager.workActor(firstAgent), () =>
    operations.patchBoard(boardId, patch("a", "allowed")),
  );
  await expect(callMiracleTool(manager, firstAgent, "board_patch", {
    ...patch("d", "out of scope"), response: "items",
  })).rejects.toMatchObject({ code: "AGENT_WORK_SCOPE" });
  await expect(callMiracleTool(manager, firstAgent, "board_patch", {
    ...patch("a", "verified"), response: "items",
  })).resolves.toMatchObject({
    items: { nodes: [{ id: "a", data: { text: "verified" } }], edges: [], slides: [] },
  });
  finish("first");
  const completed = await manager.boardTaskStatus(active, {
    taskId: a.id,
    waitMs: 5000,
  });
  expect(completed).toMatchObject({
    status: "completed",
    summary: expect.stringContaining("fixture finished"),
  });
  expect(
    "summary" in completed && completed.summary?.length,
  ).toBeLessThanOrEqual(800);
  await peer("overlap");
  expect(
    store.work
      .snapshot()
      .locks.filter(({ worker }) => worker).map(({ target }) => target.id)
      .sort(),
  ).toEqual(["ab", "b", "c"]);
  expect(
    store.db.query("SELECT native_session_id FROM agent_chats WHERE id=?1", [
      chatId,
    ]).rows[0].native_session_id,
  ).toBe("root-session");
  finish("second");
  await manager.boardTaskStatus(active, { taskId: c.id, waitMs: 5000 });
  await peer("fourth");
  finish("root");
  await vi.waitFor(() => expect(() => process.kill(parent.pid, 0)).toThrow(), {
    timeout: 5000,
  });
  expect(store.turn(active.turn.id).status).toBe("running");
  finish("overlap");
  finish("fourth");
  await active.completion;
  expect(store.turn(active.turn.id).status).toBe("completed");
  const resumed = await peer("root");
  expect(resumed.args).toContain("--resume");
  expect(resumed.prompt).toContain("fixture finished");
  expect(resumed.prompt).toContain(b.id);
  expect(resumed.prompt).toContain(d.id);
  expect(resumed.prompt).not.toContain(a.id);
  expect(resumed.prompt).not.toContain(c.id);
  expect(store.work.snapshot().locks).toEqual([]);
}, 20_000);

it("stops a selected helper from its own chat only and keeps cancellation receipts for the parent", async () => {
  await start();
  const active = manager.active!;
  const { id: turnId } = active.turn;
  const board = manager.startBoardTask(active, assignment("board", "a"));
  const sibling = manager.startBoardTask(active, assignment("sibling", "c"));
  const connectionId = randomUUID();
  store.work.registerNotebookConnection(connectionId, "remote");
  const notebook = manager.startNotebookTask(active, {
    name: "cells", task: "Review cells", mutationId: randomUUID(),
    connectionId, path: "test.ipynb", cellIds: ["one"],
  });
  const check = manager.startReview(active, review("review", { kind: "board", id: boardId }));
  const [first, second] = await Promise.all([peer("board"), peer("sibling")]);
  const question = manager.requestPermission(manager.authenticate(`Bearer ${first.token}`), {
    tool_name: "AskUserQuestion",
    input: { questions: [{ header: "Choice", question: "Color?", options: [{ label: "Blue" }, { label: "Red" }] }] },
  });
  const child = (id: string) => store.turnActions(chatId, turnId)
    .map(message => message.details?.subagent).findLast(agent => agent?.id === id);
  expect(child(board.id)).toMatchObject({ status: "waiting", stopId: board.id });
  expect(child(check.id)).toMatchObject({ status: "pending", stopId: check.id });
  const app = Fastify();
  const need = vi.fn();
  registerAgentRoutes(app, manager, need);
  const stop = (id: string, stopId = id) => app.inject({
    method: "POST", url: `/api/chats/${chatId}/turns/${turnId}/workers/${id}/cancel`, payload: { stopId },
  });
  try {
    const other = store.createChat({ profileId: store.chat(chatId).profileId });
    const otherTurn = manager.start(other.id, { content: "Other", clientRequestId: randomUUID() });
    await expect(manager.cancelSubagent(other.id, turnId, board.id, board.id))
      .rejects.toMatchObject({ code: "AGENT_TURN_ENDED" });
    await expect(manager.cancelSubagent(other.id, otherTurn.id, board.id, board.id))
      .rejects.toMatchObject({ code: "BOARD_TASK_NOT_FOUND" });
    expect((await stop(sibling.id, board.id)).statusCode).toBe(409);
    expect(child(sibling.id)?.status).toBe("running");
    expect((await stop(check.id)).json()).toEqual({ id: check.id, status: "cancelled" });
    expect((await stop(board.id)).json()).toEqual({ id: board.id, status: "cancelled" });
    await expect(question).resolves.toMatchObject({ behavior: "deny" });
    expect(store.turn(turnId).status).toBe("running");
    await peer("cells");
    expect(child(notebook.id)).toMatchObject({ status: "running", stopId: notebook.id });
    expect((await stop(notebook.id)).json()).toEqual({ id: notebook.id, status: "cancelled" });
    expect((await stop(board.id)).statusCode).toBe(409);
    expect(need).toHaveBeenCalledTimes(5);
    expect(child(board.id)?.stopId).toBeUndefined();
    expect(() => manager.authenticate(`Bearer ${first.token}`)).toThrow();
    expect(manager.authenticate(`Bearer ${second.token}`).worker?.id).toBe(sibling.id);
    expect(store.work.snapshot().locks.map(lock => lock.worker?.id)).toEqual([sibling.id]);
    expect(store.turn(otherTurn.id).status).toBe("running");
    await manager.cancel(otherTurn.id);
    finish("root");
    finish("sibling");
    await active.completion;
    expect(store.turn(turnId).status).toBe("completed");
    const resumed = await peer("root");
    for (const task of [board, notebook, check]) expect(resumed.prompt).toContain(task.id);
    expect(resumed.prompt).toContain("Задача отменена пользователем");
    await expect(manager.cancelSubagent(chatId, turnId, board.id, board.id))
      .rejects.toMatchObject({ code: "AGENT_TURN_ENDED" });
  } finally {
    await app.close();
  }
}, 20_000);

it("cancels the waiting parent and its remaining assignments without resuming the CLI", async () => {
  const parent = await start();
  const active = manager.active!;
  manager.startBoardTask(active, assignment("worker", "a"));
  const queued = manager.startBoardTask(active, assignment("queued", "b"));
  expect(queued.status).toBe("queued");
  const child = await peer("worker");
  finish("root");
  await vi.waitFor(() => expect(active.continuationProcess).toBeDefined(), {
    timeout: 5000,
  });
  expect(store.work.snapshot().locks.length).toBeGreaterThan(0);
  await expect(manager.cancel(active.turn.id)).resolves.toMatchObject({ status: "cancelled" });
  expect(() => manager.authenticate(`Bearer ${child.token}`)).toThrow();
  expect(store.work.snapshot().locks).toEqual([]);
  expect((await peer("root")).pid).toBe(parent.pid);
}, 15_000);

it("revokes worker writes immediately and releases claims only after an in-flight write settles", async () => {
  await start();
  const active = manager.active!;
  const task = manager.startBoardTask(active, assignment("cancel-me", "a"));
  const child = await peer("cancel-me");
  const worker = manager.authenticate(`Bearer ${child.token}`);
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const pending = manager.withToolCall(worker, () =>
    store.work.runAs(manager.workActor(worker), async () => {
      await gate;
      operations.patchBoard(boardId, patch("a", "late write"));
    }),
  );
  const rejected = expect(pending).rejects.toMatchObject({
    code: "AGENT_TASK_ENDED",
  });
  const stopping = manager.cancelBoardTask(active, { taskId: task.id });
  try {
    expect(() => manager.authenticate(`Bearer ${child.token}`)).toThrow();
    expect(() => operations.patchBoard(boardId, patch("a", "user"))).toThrow(
      expect.objectContaining({ code: "ENTITY_AGENT_LOCKED" }),
    );
    await vi.waitFor(() => expect(() => process.kill(child.pid, 0)).toThrow(), {
      timeout: 5000,
    });
    expect(
      store.work
        .snapshot()
        .locks.filter(({ worker }) => worker).map(({ target }) => target.id)
        .sort(),
    ).toEqual(["a", "ab"]);
  } finally {
    resume();
    await rejected;
    await stopping;
  }
  expect(store.work.snapshot().locks).toEqual([]);
  expect(operations.patchBoard(boardId, patch("a", "user")).document.nodes[0].data.text).toBe("user");
  finish("root");
  await active.completion;
}, 15_000);

it("routes overlapping worker questions and approvals to their respective calls", async () => {
  manager.updateChat(chatId, { permissionMode: "full" });
  const parent = await start();
  const active = manager.active!;
  const a = manager.startBoardTask(active, assignment("first", "a"));
  const c = manager.startBoardTask(active, assignment("second", "c"));
  const [first, second] = await Promise.all([peer("first"), peer("second")]);
  for (const { args } of [parent, first, second])
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("bypassPermissions");
  const firstAgent = manager.authenticate(`Bearer ${first.token}`);
  const secondAgent = manager.authenticate(`Bearer ${second.token}`);
  const question = manager.requestPermission(firstAgent, {
    tool_name: "AskUserQuestion",
    input: {
      questions: [
        {
          header: "Choice",
          question: "What color?",
          options: [{ label: "Blue" }, { label: "Red" }],
        },
      ],
    },
  });
  const allowed = { id: boardId, nodeIds: ["c"] };
  const approval = manager.requestPermission(secondAgent, {
    tool_name: "mcp__miracle__read_board_items",
    input: allowed,
  });
  await expect(
    manager.requestPermission(firstAgent, {
      tool_name: "Bash",
      input: { command: "pwd" },
    }),
  ).resolves.toMatchObject({ behavior: "deny" });
  const messages = store.conversation(chatId).messages;
  const asked = messages.find(({ role }) => role === "question")!;
  const approved = messages.find(({ role }) => role === "approval")!;
  expect(asked.details?.worker).toMatchObject({ id: a.id });
  expect(approved.details?.worker).toMatchObject({ id: c.id });
  expect(store.turn(active.turn.id).status).toBe("waiting");
  manager.respond(approved.details!.approvalId as string, "allow");
  await expect(approval).resolves.toMatchObject({
    behavior: "allow",
    updatedInput: allowed,
  });
  expect(store.turn(active.turn.id).status).toBe("waiting");
  // Full access cannot widen a worker's assignment or approve a second
  // request on the user's behalf.
  const permission = (name: string, input: Record<string, unknown>) =>
    manager.requestPermission(secondAgent, {
      tool_name: "mcp__miracle__" + name,
      input,
    });
  const repeated = permission("read_board_items", allowed);
  const [repeatId] = secondAgent.approvals.keys();
  expect(repeatId).not.toBe(approved.details!.approvalId);
  manager.respond(repeatId, "deny");
  await expect(repeated).resolves.toMatchObject({ behavior: "deny" });
  await expect(
    permission("read_board_items", { id: boardId, nodeIds: ["a"] }),
  ).resolves.toMatchObject({ behavior: "deny" });
  await expect(permission("prepare_pull_request", {})).resolves.toMatchObject({
    behavior: "deny",
  });
  await expect(
    permission("write_project_file", {
      path: "other.md",
      content: "outside",
      baseRevision: null,
    }),
  ).resolves.toMatchObject({ behavior: "deny" });
  expect(store.turn(active.turn.id).status).toBe("waiting");
  manager.answerQuestion(asked.details!.question!.id, {
    answers: { "0": ["Blue"] },
  });
  await expect(question).resolves.toMatchObject({
    behavior: "allow",
    updatedInput: {
      answers: { "What color?": "Blue" },
    },
  });
  expect(store.turn(active.turn.id).status).toBe("running");
});

it("shows the real Miracle operation in approvals while preserving Claude's gateway arguments", async () => {
  await start();
  const active = manager.active!;
  const task = manager.startBoardTask(active, assignment("stylist", "a"));
  const child = await peer("stylist");
  const worker = manager.authenticate(`Bearer ${child.token}`);
  const read = {
    name: "read_board_items",
    arguments: { id: boardId, nodeIds: ["b"] },
  };
  const write = { name: "board_patch", arguments: patch("a", "private patch") };
  await expect(
    manager.requestPermission(active, {
      tool_name: "mcp__miracle__read_tool",
      input: write,
    }),
  ).resolves.toMatchObject({ behavior: "deny" });
  await expect(
    manager.requestPermission(worker, {
      tool_name: "mcp__miracle__read_tool",
      input: read,
    }),
  ).resolves.toMatchObject({ behavior: "deny" });
  const parentApproval = manager.requestPermission(active, {
    tool_name: "mcp__miracle__read_tool",
    input: read,
  });
  const workerApproval = manager.requestPermission(worker, {
    tool_name: "mcp__miracle__call_tool",
    input: write,
  });
  const approvals = store
    .conversation(chatId)
    .messages.filter((m) => m.role === "approval");
  expect(approvals).toHaveLength(2);
  expect(approvals[0]).toMatchObject({
    content: expect.stringContaining("read_board_items"),
    details: { tool: "mcp__miracle__read_board_items", input: read.arguments },
  });
  expect(approvals[1]).toMatchObject({
    content: expect.stringContaining("board_patch"),
    details: {
      tool: "mcp__miracle__board_patch",
      worker: { id: task.id },
      scope: { boardId, nodeIds: ["a"] },
    },
  });
  expect(JSON.stringify(approvals[1])).not.toContain("private patch");
  for (const approval of approvals)
    manager.respond(approval.details!.approvalId as string, "allow");
  await expect(parentApproval).resolves.toEqual({
    behavior: "allow",
    updatedInput: read,
  });
  await expect(workerApproval).resolves.toEqual({
    behavior: "allow",
    updatedInput: write,
  });
});

it("retains the worker's final outcome after long progress in both status views", async () => {
  await start();
  const active = manager.active!;
  const task = manager.startBoardTask(
    active,
    assignment("reports-outcome", "a"),
  );
  await peer("reports-outcome");
  finish("reports-outcome");
  const summary = "Could not place the shape because its anchor disappeared.";
  await expect(
    manager.boardTaskStatus(active, { taskId: task.id, waitMs: 5000 }),
  ).resolves.toMatchObject({ status: "completed", summary });
  await expect(manager.boardTaskStatus(active, {})).resolves.toMatchObject({
    tasks: [{ id: task.id, status: "completed", summary }],
  });
});

it("lets a worker format a linked table while preserving its snapshot identity", async () => {
  const source = { connectionId: randomUUID(), sql: "SELECT 1" };
  const sourceId = randomUUID();
  const otherId = randomUUID();
  const manual = createEmptyVisualTable();
  const table = {
    ...manual,
    sourceResultSetId: sourceId,
    sourceSchema: "schema",
  };
  for (const id of [sourceId, otherId])
    db.query(
      "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
      [id, [], 0, 0, source],
    );
  const board = operations.createBoard({
    name: "Snapshot links",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          ...node("a"),
          data: {
            kind: "result",
            title: "SQL result",
            source,
            resultSetId: sourceId,
            visualTable: table,
          },
        },
        {
          ...node("b"),
          data: { kind: "table", title: "Manual table", visualTable: manual },
        },
      ],
      edges: [],
    },
  });
  await start();
  const active = manager.active!;
  const request = {
    ...assignment("format-table", "a"),
    id: board.id,
    nodeIds: ["a", "b"],
  };
  manager.startBoardTask(active, request);
  const child = await peer("format-table");
  const worker = manager.authenticate(`Bearer ${child.token}`);
  const replaceTable = (id: string, visualTable: unknown) =>
    callMiracleTool(manager, worker, "board_patch", {
      id: board.id,
      baseRevision: operations.board(board.id).revision,
      mutationId: randomUUID(),
      operations: [
        { type: "update_node", id, patch: { data: { visualTable } } },
      ],
    });
  await expect(
    replaceTable("a", { ...table, sourceResultSetId: "invalid" }),
  ).rejects.toMatchObject({
    issues: [
      {
        path: [
          "operations",
          0,
          "patch",
          "data",
          "visualTable",
          "sourceResultSetId",
        ],
      },
    ],
  });
  for (const replacement of [
    { ...table, sourceResultSetId: otherId },
    { ...table, sourceSchema: "another schema" },
    manual,
  ]) {
    await expect(replaceTable("a", replacement)).rejects.toMatchObject({
      code: "AGENT_WORK_SCOPE",
    });
    expect(operations.board(board.id)).toEqual(board);
  }
  const formatted = {
    ...table,
    columns: table.columns.map((column) => ({ ...column, width: 180 })),
  };
  await replaceTable("a", formatted);
  await replaceTable("b", {
    ...manual,
    columns: manual.columns.map((column) => ({ ...column, width: 220 })),
  });
  const [snapshotted, entered] = operations.board(board.id).document.nodes;
  expect(snapshotted.data.visualTable).toEqual(formatted);
  expect(entered.data.visualTable?.columns[0].width).toBe(220);
});
