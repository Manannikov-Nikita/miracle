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

type Peer = { token: string; pid: number; args: string[]; prompt: string };
async function peer(name: string): Promise<Peer> {
  let result!: Peer;
  await vi.waitFor(
    () => {
      result = JSON.parse(readFileSync(join(root, name + ".json"), "utf8"));
    },
    { timeout: 8000 },
  );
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
function finish(name: string) {
  writeFileSync(join(root, name + ".finish"), "");
}

const review = (name: string, target: object) => ({
  name,
  target,
  task: "Verify the evidence and report limitations",
  mutationId: randomUUID(),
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
  expect(new Set([parent.token, numbers.token, scene.token]).size).toBe(3);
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
  expect(new Set([parent.token, first.token, second.token]).size).toBe(3);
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
  await active.completion;
  expect(store.turn(active.turn.id)).toMatchObject({
    status: "failed",
    error: expect.stringContaining("исполнителей"),
  });
  expect(store.work.snapshot().locks).toEqual([]);
}, 20_000);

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
  await start();
  const active = manager.active!;
  const a = manager.startBoardTask(active, assignment("first", "a"));
  const c = manager.startBoardTask(active, assignment("second", "c"));
  const [first, second] = await Promise.all([peer("first"), peer("second")]);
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
  // The parent chat's setting can approve allowed operations but cannot
  // widen a worker's assignment or grant it independent file / PR access.
  manager.updateChat(chatId, { autoApprove: true });
  const permission = (name: string, input: Record<string, unknown>) =>
    manager.requestPermission(secondAgent, {
      tool_name: "mcp__miracle__" + name,
      input,
    });
  await expect(permission("read_board_items", allowed)).resolves.toMatchObject({
    behavior: "allow",
  });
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
