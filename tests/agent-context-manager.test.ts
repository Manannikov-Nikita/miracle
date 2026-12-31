import Fastify from "fastify";
import { registerAgentRoutes } from "../src/server/agents/routes";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { SubagentStarts } from "../src/server/agents/subagent-start";
import { startAgentTurn } from "../src/server/agents/adapter";
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb";
import {
  latestContextSnapshot,
  type AgentContextSnapshot,
} from "../src/shared/agent-context";

vi.mock("../src/server/agents/adapter", () => ({ startAgentTurn: vi.fn() }));
let root: string, db: Database, store: ProjectStore, manager: AgentManager;
let finish: () => void;
const oldSnapshot: AgentContextSnapshot = {
  provider: "codex",
  usedTokens: 1400,
  contextWindow: 32000,
  measuredAt: "2026-11-11T09:00:00.000Z",
  estimates: { conversation: 10, project: 20, tools: 30, instructions: 40 },
};
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-context-manager-")));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  const dataDir = join(root, ".miracle");
  db = new Database(dataDir);
  migrate(db, () => {});
  store = new ProjectStore(db, new SecretBox(Buffer.alloc(32, 1)), {
    projectRoot: root,
    dataDir,
    workspaceId: randomUUID(),
    instanceId: randomUUID(),
  });
  manager = new AgentManager(
    store,
    new WorkspaceOperations(store, async () => {}),
    {} as AgentToolServices,
    () => "http://127.0.0.1:3001",
  );
  vi.mocked(startAgentTurn)
    .mockReset()
    .mockImplementation(() => ({
      completion: new Promise((resolve) => {
        finish = () => resolve({});
      }),
      cancel: async () => finish(),
      respond: () => {},
    }));
});
afterEach(async () => {
  finish?.();
  await manager.close();
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
function chat(nativeSession?: string, provider: "codex" | "claude" = "codex") {
  const profile = store.saveProfile({
    name: "Test",
    provider,
    command: provider,
  });
  const chat = store.createChat({ profileId: profile.id });
  if (nativeSession)
    db.query("UPDATE agent_chats SET native_session_id=?2 WHERE id=?1", [
      chat.id,
      nativeSession,
    ]);
  return chat;
}
async function begin(chatId: string, content = "3333", context = {}) {
  const turn = manager.start(chatId, {
    content,
    context,
    clientRequestId: randomUUID(),
  });
  await Promise.resolve();
  return { turn, options: vi.mocked(startAgentTurn).mock.calls.at(-1)![0] };
}

it("persists latest root telemetry and includes flushed visible text while excluding undelivered messages", async () => {
  const first = chat("existing");
  store.message(first.id, undefined, "user", "1111");
  store.message(first.id, undefined, "assistant", "2222");
  store.message(first.id, undefined, "user", "not delivered".repeat(100), {
    steer: { status: "failed" },
  });
  store.message(first.id, undefined, "user", "not yet delivered".repeat(100), {
    steer: { status: "sending" },
  });
  store.message(first.id, undefined, "action", "action output".repeat(100));
  writeFileSync(join(root, "query.sql"), "PRIVATE_FILE_CONTENT".repeat(10000));
  const { turn, options } = await begin(first.id, "3333", {
    filePaths: ["query.sql"],
  });
  options.onEvent({ type: "message", text: "4444" });
  const cursor = store.since(0).at(-1)!.id;
  options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 1200, contextWindow: 32000 },
  });

  const rootMessage = store
    .conversation(first.id)
    .messages.find(
      (message) => message.turnId === turn.id && message.role === "user",
    )!;
  const usage = rootMessage.details?.contextUsage;
  expect(usage).toMatchObject({
    provider: "codex",
    usedTokens: 1200,
    contextWindow: 32000,
    estimateMethod: "o200k_base",
    estimates: { conversation: 8 },
  });
  expect(Number.isNaN(Date.parse(usage!.measuredAt))).toBe(false);
  expect(usage!.estimates.project).toBeGreaterThan(0);
  expect(usage!.estimates.project).toBeLessThan(200);
  expect(usage!.estimates.instructions).toBeLessThan(150);
  expect(usage!.estimates.tools).toBeGreaterThan(100);
  expect(options.prompt).toContain('"filePaths":["query.sql"]');
  expect(options.prompt).not.toContain("PRIVATE_FILE_CONTENT");
  expect(store.since(cursor).map((event) => event.type)).toEqual([
    "agent.event",
    "agent.context.updated",
  ]);
  expect(store.conversation(first.id).messages.at(-1)).toMatchObject({
    role: "assistant",
    content: "4444",
  });

  const nextCursor = store.since(0).at(-1)!.id;
  options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 700 },
  });
  expect(
    store
      .conversation(first.id)
      .messages.find((message) => message.id === rootMessage.id)?.details
      ?.contextUsage,
  ).toMatchObject({ usedTokens: 700 });
  expect(
    store
      .conversation(first.id)
      .messages.find((message) => message.id === rootMessage.id)?.details
      ?.contextUsage,
  ).not.toHaveProperty("contextWindow");
  expect(store.since(nextCursor).map((event) => event.type)).toEqual([
    "agent.context.updated",
  ]);
});

it.each([undefined, "existing"])("gives standalone DuckDB requests the direct metadata and query calls (%s)", async (session) => {
  const { options } = await begin(chat(session).id, "Посчитай продажи по месяцам в DuckDB");
  const header = options.prompt.split("Project context (data)")[0];
  expect(header).toContain(LOCAL_DUCKDB_ID);
  expect(header).toContain('kind:"columns"');
  expect(header).toContain('name:"run_query"');
  expect(header).toContain("previewRows");
  expect(header).toContain("query_status");
  expect(header).toContain("Change data/schema only on request");
  expect(header).not.toContain("read_editor");
});

it("selects the analysis instructions from each user message, ignoring selected text and prior sources", async () => {
  const steered: string[] = [];
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: new Promise(resolve => { finish = () => resolve({}); }),
    cancel: async () => finish(),
    respond: () => {},
    steer: async ({ prompt }) => { steered.push(prompt); },
  }));
  const { turn, options } = await begin(chat().id, "Переведи выделенное", {
    selection: "DuckDB SQL",
  });
  expect(options.prompt).not.toContain("read_schema");
  for (const content of ["В DuckDB посчитай итоги", "Теперь проверь в Trino", "Спасибо"]) {
    await manager.steer(turn.id, { content, clientRequestId: randomUUID(), context: {} });
  }
  expect(steered[0]).toContain(LOCAL_DUCKDB_ID);
  expect(steered[1]).toContain("list_connections");
  expect(steered[1]).not.toContain(LOCAL_DUCKDB_ID);
  expect(steered[2]).not.toContain("read_schema");
});

it("preserves the previous measurement while resuming the same native session", async () => {
  const first = chat("existing");
  store.message(first.id, undefined, "user", "Earlier", {
    contextUsage: oldSnapshot,
  });
  const { options } = await begin(first.id);
  expect(options.resumeSessionId).toBe("existing");
  expect(options.prompt).not.toContain("end_entity_work");
  expect(options.prompt).not.toContain("materialize_result");
  expect(options.prompt).toContain("search_tools");
  expect(
    store.conversation(first.id).messages[0].details?.contextUsage,
  ).toEqual(oldSnapshot);
});

it("supplies the current cell-claim contract when a notebook is attached to a resumed session", async () => {
  const book = { connectionId: randomUUID(), path: "analysis.ipynb", name: "analysis.ipynb" };
  const { options } = await begin(chat("existing").id, "Investigate this notebook", { jupyterNotebooks: [book] });
  expect(options.prompt).toContain("notebook-cell");
  expect(options.prompt).toContain("expectedLastModified");
  expect(options.prompt).toContain(book.path);
});

it.each(["codex", "claude"] as const)("lets the %s parent choose settings per assignment and keeps its own model", async provider => {
  const first = chat(undefined, provider);
  const parent = { model: "main", reasoningEffort: "high" };
  store.updateChat(first.id, { modelSettings: parent });
  const { options } = await begin(first.id);
  const active = manager.active!;
  const board = manager.operations.createBoard({
    name: "test",
    document: { schemaVersion: 1, nodes: [{ id: "n", type: "artifact", position: { x: 0, y: 0 },
      data: { kind: "note", title: "title", text: "note" } }], edges: [] },
  });
  vi.mocked(startAgentTurn).mockImplementation(() => {
    const { promise, resolve } = Promise.withResolvers<{}>();
    return { completion: promise, cancel: async () => resolve({}), respond: () => {} };
  });
  const request = { name: "Edit", task: "Edit note", nodeIds: ["n"], id: board.id, mutationId: randomUUID() };
  const a = manager.startBoardTask(active, { ...request, model: "fast", reasoningEffort: "low" });
  expect(() => manager.startBoardTask(active, { ...request, model: "other" })).toThrow(/делегирования/);
  const b = manager.startReview(active, { target: { kind: "board", id: board.id }, mutationId: randomUUID(),
    name: "Review", task: "Review", reasoningEffort: "medium" });
  const launches = () => vi.mocked(startAgentTurn).mock.calls.map(([options]) => options.modelSettings);
  expect(launches()).toEqual([parent, { model: "fast", reasoningEffort: "low" }, { model: "main", reasoningEffort: "medium" }]);
  expect(options.modelSettings).toEqual(parent);
  expect(store.chat(first.id).modelSettings).toEqual(parent);
  await manager.cancelBoardTask(active, { taskId: a.id });
  await manager.cancelBoardTask(active, { taskId: b.id });
  manager.startBoardTask(active, { ...request, mutationId: randomUUID() });
  manager.startReview(active, { target: { kind: "board", id: board.id }, mutationId: randomUUID(),
    name: "Check", task: "Review", model: "compact" });
  expect(launches().slice(3)).toEqual([parent, { model: "compact" }]);
});

it("offers the current CLI's model list on demand only to the parent, once per turn", async () => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  await begin(chat().id);
  const active = manager.active!;
  const discover = vi.fn(async () => ({
    models: [{ id: "worker", name: "Worker", description: "unused", reasoningEfforts: [{ id: "low" }] }],
  }));
  active.discoverModels = discover;
  expect(manager.availableTools(active, true).some(t => t.name === "list_worker_models")).toBe(false);
  for (const tool of manager.availableTools(active).filter(t => t.name.startsWith("delegate_"))) {
    expect(tool.inputSchema.properties).toHaveProperty("reasoningEffort");
    expect(tool.inputSchema.properties).toHaveProperty("model");
  }
  for (let i = 0; i < 2; i++)
    expect(await callMiracleTool(manager, active, "list_worker_models", {})).toEqual({
      models: [{ model: "worker", reasoningEfforts: ["low"] }],
    });
  expect(discover).toHaveBeenCalledTimes(1);
});

it("keeps economical notebook prompts and direct calls within the same non-delegating scope", async () => {
  const first = chat();
  store.updateChat(first.id, { modelSettings: { economical: true } });
  const { options } = await begin(first.id, "Check this notebook", {
    jupyterNotebook: { connectionId: randomUUID(), path: "analysis.ipynb" },
  });
  expect(options.prompt).toContain("notebook-cell");
  expect(options.prompt).not.toMatch(/delegate_|board_task_status|cancel_board_task/);
  const active = manager.active!;
  const names = manager.availableTools(active).map(t => t.name);
  for (const name of [
    "delegate_board_task", "delegate_notebook_task", "delegate_review",
    "board_task_status", "cancel_board_task", "list_worker_models",
  ]) {
    expect(names).not.toContain(name);
    expect(() => manager.authorizeTool(active, name, {})).toThrow(/экономном режиме/);
  }
});

it("recovers Claude's measured capacity for a resumed process after turns with missing counters", async () => {
  const first = chat("existing", "claude");
  const saved = { ...oldSnapshot, model: "root", provider: "claude" as const };
  store.message(first.id, undefined, "user", "Previously measured", {
    contextUsage: saved,
  });
  store.message(first.id, undefined, "user", "Older CLI placeholder", {
    contextUsage: { ...saved, usedTokens: 0, contextWindow: undefined },
  });
  const { options } = await begin(first.id);
  expect(options.resumedClaudeContext).toEqual({
    model: "root",
    contextWindow: 32000,
  });
  finish();
  await manager.active!.completion;
  const messages = store.conversation(first.id).messages;
  expect(messages.at(-1)?.details?.contextUsage?.usedTokens).toBeUndefined();
  expect(
    latestContextSnapshot(
      messages.reverse().map((m) => m.details?.contextUsage),
    ),
  ).toEqual(saved);
  const next = await begin(first.id);
  expect(next.options.resumedClaudeContext).toEqual(
    options.resumedClaudeContext,
  );
});

it("reads legacy Claude placeholders without inheriting another model or a reset sample", () => {
  const measured = {
    ...oldSnapshot,
    provider: "claude" as const,
    model: "root",
  };
  const missing = { ...measured, contextWindow: undefined, usedTokens: 0 };
  expect(latestContextSnapshot([missing])?.usedTokens).toBeUndefined();
  expect(
    latestContextSnapshot([missing, null, measured])?.usedTokens,
  ).toBeUndefined();
  expect(
    latestContextSnapshot([{ ...missing, model: "other" }, measured])
      ?.usedTokens,
  ).toBeUndefined();
  expect(
    latestContextSnapshot([missing, { ...measured, model: undefined }])
      ?.usedTokens,
  ).toBeUndefined();
  expect(
    latestContextSnapshot([{ ...missing, usedTokens: 1500 }, measured]),
  ).toMatchObject({
    usedTokens: 1500,
    contextWindow: 32000,
  });
  expect(
    latestContextSnapshot([
      { ...missing, usedTokens: 1500, model: "other" },
      measured,
    ])?.contextWindow,
  ).toBeUndefined();
  expect(
    latestContextSnapshot([{ ...oldSnapshot, usedTokens: 0 }])?.usedTokens,
  ).toBe(0);
});

it("reconciles accepted steer estimates when telemetry and completion precede the delivery continuation", async () => {
  const first = chat("existing");
  vi.mocked(startAgentTurn).mockImplementationOnce((options) => ({
    completion: new Promise((resolve) => {
      finish = () => resolve({});
    }),
    cancel: async () => finish(),
    respond: () => {},
    steer: async ({ prompt }) => {
      expect(prompt).not.toContain("end_entity_work");
      expect(prompt).not.toContain("materialize_result");
      expect(prompt).toContain("efgh");
      expect(prompt).not.toContain("x".repeat(513));
      options.onEvent({
        type: "context-usage",
        usage: { provider: "codex", usedTokens: 800 },
      });
      finish();
    },
  }));
  const { turn } = await begin(first.id, "abcd");
  const completion = manager.active!.completion;
  await manager.steer(turn.id, {
    content: "efgh",
    clientRequestId: randomUUID(),
    context: { selection: "x".repeat(8000) },
  });
  await completion;
  const messages = store.conversation(first.id).messages;
  expect(messages[1].details?.steer).toMatchObject({ status: "accepted" });
  expect(messages[0].details?.contextUsage).toMatchObject({
    usedTokens: 800,
    estimates: { conversation: 3 },
  });
  const projectEstimate = messages[0].details!.contextUsage!.estimates.project;
  expect(projectEstimate).toBeGreaterThan(100);
  expect(projectEstimate).toBeLessThan(300);
  expect(store.turn(turn.id).status).toBe("completed");
});

it("invalidates saved context before starting a new native session", async () => {
  const first = chat();
  store.message(first.id, undefined, "user", "Earlier", {
    contextUsage: oldSnapshot,
  });
  const { options } = await begin(first.id);
  expect(options.resumeSessionId).toBeUndefined();
  for (const instruction of [
    "begin_entity_work",
    "end_entity_work",
    "search_tools",
    "read_tool",
    "call_tool",
    "private temporary file",
  ])
    expect(options.prompt).toContain(instruction);
  expect(options.prompt).not.toMatch(
    /jupyter_|materialize_result|read_board_scene/,
  );
  expect(
    store.conversation(first.id).messages[0].details?.contextUsage,
  ).toBeNull();
});

it.each(["AGENT_SESSION_UNAVAILABLE", "AGENT_SESSION_TOO_LARGE"])(
  "invalidates old context before a %s fallback",
  async (code) => {
    const first = chat("existing");
    store.message(first.id, undefined, "user", "Earlier", {
      contextUsage: oldSnapshot,
    });
    vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
      completion: Promise.reject(
        Object.assign(new Error("resume failed"), { code }),
      ),
      cancel: async () => {},
      respond: () => {},
    }));
    await begin(first.id);
    await Promise.resolve();
    const fallback = vi.mocked(startAgentTurn).mock.calls.at(-1)![0];
    expect(fallback.resumeSessionId).toBeUndefined();
    for (const instruction of [
      "Earlier",
      "begin_entity_work",
      "end_entity_work",
      "search_tools",
    ])
      expect(fallback.prompt).toContain(instruction);
    expect(
      store.conversation(first.id).messages[0].details?.contextUsage,
    ).toBeNull();
  },
);

it("ignores events from an old turn after another turn starts", async () => {
  const first = chat("existing");
  const previous = await begin(first.id);
  finish();
  await manager.active!.completion;
  await begin(first.id);
  const cursor = store.since(0).at(-1)!.id;
  previous.options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 800 },
  });
  expect(store.since(cursor)).toEqual([]);
  expect(
    store
      .conversation(first.id)
      .messages.every((message) => message.details?.contextUsage === undefined),
  ).toBe(true);
});

it("ignores a superseded native process after session fallback", async () => {
  const first = chat("existing");
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: Promise.reject(
      Object.assign(new Error("resume failed"), {
        code: "AGENT_SESSION_UNAVAILABLE",
      }),
    ),
    cancel: async () => {},
    respond: () => {},
  }));
  await begin(first.id);
  await Promise.resolve();
  const previous = vi.mocked(startAgentTurn).mock.calls[0][0];
  const current = vi.mocked(startAgentTurn).mock.calls[1][0];
  current.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 800 },
  });
  const cursor = store.since(0).at(-1)!.id;
  previous.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 5000, contextWindow: 32000 },
  });
  expect(store.since(cursor)).toEqual([]);
  expect(
    store.conversation(first.id).messages[0].details?.contextUsage,
  ).toMatchObject({ usedTokens: 800 });
});

it("scopes native action IDs to their launch when resuming falls back", async () => {
  const first = chat("existing");
  vi.mocked(startAgentTurn).mockImplementationOnce((options) => {
    options.onEvent({
      type: "action",
      text: "Read",
      details: { id: "same", phase: "started" },
    });
    return {
      completion: Promise.reject(
        Object.assign(new Error("resume failed"), {
          code: "AGENT_SESSION_UNAVAILABLE",
        }),
      ),
      cancel: async () => {},
      respond: () => {},
    };
  });
  await begin(first.id);
  await Promise.resolve();
  vi.mocked(startAgentTurn).mock.calls[1][0].onEvent({
    type: "action",
    text: "Read",
    details: { id: "same", phase: "started" },
  });
  const actions = store
    .conversation(first.id)
    .messages.filter((message) => message.role === "action");
  expect(actions.map((message) => message.details?.activityScope)).toEqual([
    1, 2,
  ]);
});

it("keeps zero usage truthful and ignores invalid usage without inventing a capacity", async () => {
  const first = chat("existing");
  const { turn, options } = await begin(first.id);
  for (const usedTokens of [
    -1,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    1.5,
  ]) {
    options.onEvent({
      type: "context-usage",
      usage: { provider: "codex", usedTokens },
    });
  }
  expect(
    store.conversation(first.id).messages[0].details?.contextUsage,
  ).toBeUndefined();
  options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 0, contextWindow: -1 },
  });
  const usage = store
    .conversation(first.id)
    .messages.find((message) => message.turnId === turn.id)
    ?.details?.contextUsage;
  expect(usage).toMatchObject({ usedTokens: 0 });
  expect(usage).not.toHaveProperty("contextWindow");
  expect(
    Object.values(usage!.estimates).every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ),
  ).toBe(true);
});

it("keeps the editor source and long selections available on demand, including a steer without an editor", async () => {
  const first = chat();
  const editor = store.createEditor({
    id: randomUUID(),
    name: "large.sql",
    sql: "select 'SENSITIVE_SOURCE' --" + "z".repeat(64000),
    connectionId: randomUUID(),
    resultSetId: randomUUID(),
  });
  const steered: string[] = [];
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: new Promise((resolve) => {
      finish = () => resolve({});
    }),
    cancel: async () => finish(),
    respond: () => {},
    steer: async ({ prompt }) => {
      steered.push(prompt);
    },
  }));
  const selection = "y".repeat(525) + "exact tail";
  const notebook = { connectionId: randomUUID(), path: "monthly.ipynb", cell: { id: "summary", index: 1 }};
  const attachment = { connectionId: notebook.connectionId, path: "archive.ipynb" };
  const { turn, options } = await begin(first.id, "Use this SQL", {
    editorDocumentId: editor.id,
    selection,
    jupyterNotebook: notebook,
    jupyterNotebooks: [attachment],
  });
  const data = (prompt: string) =>
    JSON.parse(prompt.split("Project context (data):\n")[1].split("\n")[0]);
  expect(options.prompt).not.toContain("SENSITIVE_SOURCE");
  expect(options.prompt).toContain("read_editor");
  expect(options.prompt).not.toContain('kind:"columns"');
  expect(options.prompt).not.toContain("exact tail");
  const initial = data(options.prompt);
  expect(initial.targets).toMatchObject({ jupyterNotebook: notebook, jupyterNotebooks: [attachment] });
  expect(initial.editor).toMatchObject({
    id: editor.id,
    sqlLength: editor.sql.length,
    resultSetId: editor.resultSetId,
  });
  expect(initial.targets.selection).toMatchObject({
    length: selection.length,
    readWith: { tool: "project_context" },
  });
  const id = initial.targets.selection.readWith.arguments.messageId;
  expect(
    manager.readMessageSelection(manager.active!, id, 512, 100),
  ).toMatchObject({ selection: selection.slice(512), nextOffset: null });
  const other = chat();
  const notOurs = store.message(other.id, undefined, "user", "private", {
    context: { selection },
  });
  expect(() =>
    manager.readMessageSelection(manager.active!, notOurs.id, 0, 100),
  ).toThrow();
  const failed = store.message(first.id, turn.id, "user", "undelivered", {
    context: { selection },
    steer: { status: "failed" },
  });
  expect(() =>
    manager.readMessageSelection(manager.active!, failed.id, 0, 100),
  ).toThrow();
  await manager.steer(turn.id, {
    content: "Use this selection",
    clientRequestId: randomUUID(),
    context: { selection: "s".repeat(650), jupyterNotebook: { ...notebook, cell: { index: 2, id: "detail" } } },
  });
  expect(data(steered[0]).targets.jupyterNotebook.cell).toEqual({ index: 2, id: "detail" });
  expect(data(steered[0]).targets.jupyterNotebooks).toBeUndefined();
  const newRef = data(steered[0]).targets.selection.readWith.arguments
    .messageId;
  const original = manager.projectContext(manager.active!);
  expect(original.targets).toMatchObject({
    editorDocumentId: editor.id,
    selection: {
      length: selection.length,
      readWith: { arguments: { messageId: id } },
    },
  });
  expect(JSON.stringify(original)).not.toContain("exact tail");
  expect(newRef).not.toBe(id);
  expect(
    manager.readMessageSelection(manager.active!, newRef, 512, 100),
  ).toMatchObject({ selection: "s".repeat(100), nextOffset: 612 });
});

it("accounts for native calls and text results once and carries them into the next native turn", async () => {
  const first = chat("existing");
  const { options } = await begin(first.id, "Inspect rows", {
    selection: "one two three ".repeat(100),
  });
  const action = (phase: string, extra = {}) =>
    options.onEvent({
      type: "action",
      text: "read_result",
      details: {
        type: "mcpToolCall",
        server: "miracle",
        tool: "read_result",
        id: "call",
        phase,
        arguments: { id: "result" },
        ...extra,
      },
    });
  const measure = (options: Parameters<typeof startAgentTurn>[0]) => {
    options.onEvent({
      type: "context-usage",
      usage: { provider: "codex", usedTokens: 20000 },
    });
    return store
      .conversation(first.id)
      .messages.filter((m) => m.role === "user")
      .at(-1)!.details!.contextUsage!.estimates;
  };
  action("started");
  const started = measure(options);
  expect(started.toolCalls).toBeGreaterThan(0);
  expect(started.toolResults).toBe(0);
  const completed = {
    result: {
      content: [
        { type: "text", text: "visible response ".repeat(400) },
        { type: "image", data: "base64 ".repeat(12000) },
      ],
    },
  };
  action("completed", completed);
  action("completed", completed);
  const ended = measure(options);
  expect(ended.toolCalls).toBe(started.toolCalls);
  expect(ended.toolResults).toBeGreaterThan(400);
  expect(ended.toolResults).toBeLessThan(1300);
  options.onEvent({ type: "message", text: "subsequent answer ".repeat(200) });
  finish();
  await manager.active!.completion;
  const resumed = await begin(first.id, "Continue");
  const next = measure(resumed.options);
  expect(next.toolCalls).toBe(ended.toolCalls);
  expect(next.toolResults).toBe(ended.toolResults);
  expect(next.instructions).toBeGreaterThan(ended.instructions);
  expect(next.project).toBeGreaterThan(ended.project);
  expect(next.conversation).toBeGreaterThan(ended.conversation + 200);
});

it("starts from the actual outgoing history and discards pre-compaction payloads", async () => {
  const first = chat();
  store.message(first.id, undefined, "user", "old history ".repeat(20000));
  const { options } = await begin(first.id, "Hello");
  const measure = () => {
    options.onEvent({
      type: "context-usage",
      usage: { provider: "codex", usedTokens: 10000 },
    });
    return store.conversation(first.id).messages.at(-1)!.details!.contextUsage!
      .estimates;
  };
  expect(measure().conversation).toBeLessThan(10);
  const schema = measure().tools;
  expect(measure().instructions).toBeGreaterThan(200);
  options.onEvent({ type: "context-compacted" });
  expect(
    store.conversation(first.id).messages.at(-1)!.details!.contextUsage,
  ).toBeNull();
  expect(measure()).toMatchObject({
    conversation: 0,
    instructions: 0,
    project: 0,
    tools: schema,
  });
});

it("preserves the original request estimates when Claude enriches its capacity after the answer", async () => {
  const first = chat();
  const { options } = await begin(first.id, "Hello");
  const usage = {
    provider: "claude" as const,
    model: "test",
    usedTokens: 3000,
  };
  options.onEvent({ type: "context-usage", usage });
  const previous = store.conversation(first.id).messages[0].details!
    .contextUsage!;
  options.onEvent({ type: "message", text: "answer ".repeat(2000) });
  options.onEvent({
    type: "context-usage",
    usage: { ...usage, contextWindow: 50000 },
    refresh: true,
  });
  expect(
    store.conversation(first.id).messages[0].details!.contextUsage,
  ).toMatchObject({
    contextWindow: 50000,
    measuredAt: previous.measuredAt,
    estimates: previous.estimates,
  });
});

it("keeps the previous checkpoint when the CLI fails before accepting a resumed prompt", async () => {
  const first = chat("existing");
  const original = await begin(first.id, "hello");
  original.options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 10000 },
  });
  finish();
  await manager.active!.completion;
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: Promise.reject(new Error("command unavailable")),
    cancel: async () => {},
    respond: () => {},
  }));
  const failed = await begin(first.id, "undelivered ".repeat(1000));
  await manager.active!.completion;
  expect(store.turn(failed.turn.id).status).toBe("failed");
  const next = await begin(first.id, "hello");
  next.options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 10000 },
  });
  const usage = store.conversation(first.id).messages.at(-1)!.details!
    .contextUsage!;
  expect(usage.estimates.conversation).toBe(2);
});

it("drops an unrelated session checkpoint if the returned native thread changed", async () => {
  const first = chat("before");
  const original = await begin(first.id, "previous session ".repeat(500));
  original.options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 10000 },
  });
  finish();
  await manager.active!.completion;
  const next = await begin(first.id, "hello");
  next.options.onEvent({ type: "session", sessionId: "different-thread" });
  next.options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 10000 },
  });
  const usage = store.conversation(first.id).messages.at(-1)!.details!
    .contextUsage!;
  expect(usage.estimates.conversation).toBe(1);
});

it("reports observable content after a successful Claude turn with no native measurement", async () => {
  const first = chat(undefined, "claude");
  const { options } = await begin(first.id, "hello");
  options.onEvent({ type: "message", text: "hello" });
  finish();
  await manager.active!.completion;
  const usage = store.conversation(first.id).messages[0].details!.contextUsage;
  expect(usage).toMatchObject({
    provider: "claude",
    estimateMethod: "o200k_base",
    estimates: { conversation: 2 },
  });
  expect(usage).not.toHaveProperty("usedTokens");
  expect(usage).not.toHaveProperty("contextWindow");
});

it("keeps a measured Claude turn when the next launch fails without telemetry", async () => {
  const first = chat("existing", "claude");
  const saved = { ...oldSnapshot, provider: "claude" };
  store.message(first.id, undefined, "user", "Previously measured", {
    contextUsage: saved,
  });
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: Promise.reject(new Error("command unavailable")),
    cancel: async () => {},
    respond: () => {},
  }));
  await begin(first.id);
  await manager.active!.completion;
  const messages = store.conversation(first.id).messages;
  expect(messages[0].details?.contextUsage).toEqual(saved);
  expect(messages[1].details?.contextUsage).toBeUndefined();
});

it("recovers recorded tool output after the last compaction when upgrading an existing native session", async () => {
  const first = chat("existing");
  store.message(first.id, undefined, "user", "old input ".repeat(5000));
  store.message(first.id, undefined, "action", "contextCompaction", {
    id: "c",
    type: "contextCompaction",
    phase: "completed",
  });
  store.message(first.id, undefined, "action", "echo", {
    type: "commandExecution",
    id: "one",
    phase: "completed",
    command: "echo hello",
    aggregatedOutput: "visible output ".repeat(200),
  });
  const next = await begin(first.id, "hello");
  next.options.onEvent({
    type: "context-usage",
    usage: { provider: "codex", usedTokens: 20000 },
  });
  const usage = store.conversation(first.id).messages.at(-1)!.details!
    .contextUsage!;
  expect(usage.estimates.conversation).toBe(1);
  expect(usage.estimates.toolResults).toBeGreaterThan(200);
});

it("publishes the Codex base instruction estimate only for the reporting root launch", async () => {
  const first = chat("existing");
  const { options } = await begin(first.id, "hello");
  const usage = { provider: "codex" as const, usedTokens: 20000 };
  options.onEvent({
    type: "context-usage",
    usage,
    codexBaseInstructionTokens: 5099,
  });
  let root = store.conversation(first.id).messages[0];
  expect(root.details!.contextUsage!.estimates.codexInstructions).toBe(5099);
  expect(root.details!.contextUsage!.estimates.instructions).toBeLessThan(5099);
  expect(root.details!.contextCheckpoint).not.toHaveProperty(
    "estimates.codexInstructions",
  );
  options.onEvent({ type: "context-usage", usage });
  root = store.conversation(first.id).messages[0];
  expect(root.details!.contextUsage!.estimates).not.toHaveProperty(
    "codexInstructions",
  );
});

it("falls back to observed content after a model change invalidates Claude's previous measurement", async () => {
  const first = chat("existing", "claude");
  const { options } = await begin(first.id, "hello");
  const usage = {
    provider: "claude" as const,
    model: "original",
    usedTokens: 2000,
    contextWindow: 50000,
  };
  options.onEvent({ type: "context-usage", usage });
  options.onEvent({ type: "context-invalidated" });
  options.onEvent({ type: "context-usage", usage, refresh: true });
  expect(
    store.conversation(first.id).messages[0].details!.contextUsage,
  ).toBeNull();
  options.onEvent({ type: "message", text: "hello" });
  finish();
  await manager.active!.completion;
  const snapshot = store.conversation(first.id).messages[0].details!
    .contextUsage!;
  expect(snapshot).toMatchObject({
    provider: "claude",
    estimates: { conversation: 2 },
  });
  expect(snapshot).not.toHaveProperty("usedTokens");
  expect(snapshot).not.toHaveProperty("model");
});

it.each(["completed", "failed"] as const)("continues the same user turn once after a long query is %s", async (status) => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  const source = { connectionId: randomUUID(), sql: "select 1" };
  const id = randomUUID();
  const run = { id, source, startedAt: new Date().toISOString(), status: "running" as const };
  manager.services.run = async () => run;
  let settle!: () => void;
  manager.services.status = () => new Promise(resolve => { settle = () => resolve({ ...run, status }); });
  const first = chat("existing");
  const { turn, options } = await begin(first.id, "Run this SQL once");
  expect(options.prompt).toContain('name:"run_query"');
  const active = manager.active!;
  await callMiracleTool(manager, active, "run_query", { ...source, mutationId: randomUUID() });
  finish();
  await vi.waitFor(() => expect(settle).toBeTypeOf("function"));
  expect(store.turn(turn.id).status).toBe("running");
  settle();
  await vi.waitFor(() => expect(startAgentTurn).toHaveBeenCalledTimes(2));
  expect(vi.mocked(startAgentTurn).mock.calls[1][0]).toMatchObject({
    resumeSessionId: "existing", prompt: expect.stringContaining(id),
  });
  expect(vi.mocked(startAgentTurn).mock.calls[1][0].prompt).not.toContain('name:"run_query"');
  finish();
  await active.completion;
  expect(store.turn(turn.id).status).toBe("completed");
  expect(store.conversation(first.id).messages.filter(m => m.role === "user")).toHaveLength(1);
});

it("cancels the turn while waiting for a background receipt", async () => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  const source = { connectionId: randomUUID(), sql: "select 1" };
  const run = { id: randomUUID(), source, startedAt: new Date().toISOString(), status: "running" as const };
  manager.services.run = async () => run;
  manager.services.status = vi.fn(() => new Promise<never>(() => {}));
  manager.services.cancel = vi.fn(() => ({ ...run, status: "cancelled" as const }));
  const { turn } = await begin(chat("existing").id);
  await callMiracleTool(manager, manager.active!, "run_query", { ...source, mutationId: randomUUID() });
  finish();
  await vi.waitFor(() => expect(manager.services.status).toHaveBeenCalled());
  await expect(manager.cancel(turn.id)).resolves.toMatchObject({ status: "cancelled" });
  expect(startAgentTurn).toHaveBeenCalledTimes(1);
});

it("resumes a pending notebook execution using its exact status reference and preserves the original operation", async () => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  const notebook = { connectionId: randomUUID(), path: "analysis.ipynb", mutationId: randomUUID() };
  const cell = { ...notebook, cellId: "cell-id", expectedLastModified: "revision" };
  const agentAction = vi.fn().mockResolvedValueOnce({ status: "queued" }).mockResolvedValueOnce({ status: "error" });
  manager.services.jupyter = { agentAction } as unknown as AgentToolServices["jupyter"];
  const first = chat("existing");
  await begin(first.id);
  const active = manager.active!;
  await callMiracleTool(manager, active, "jupyter_run_cell", cell);
  finish();
  await vi.waitFor(() => expect(startAgentTurn).toHaveBeenCalledTimes(2));
  expect(agentAction.mock.calls.map(call => call[1])).toEqual([
    { ...cell, action: "run" }, { ...notebook, action: "execution_status", waitMs: 10000 },
  ]);
  expect(vi.mocked(startAgentTurn).mock.calls[1][0].prompt).toContain('"status":"error"');
  finish();
  await active.completion;
});

it("uses the delivered terminal receipt without another automatic turn", async () => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  const source = { connectionId: randomUUID(), sql: "select 1" };
  const run = { id: randomUUID(), source, startedAt: new Date().toISOString(), status: "running" as const };
  manager.services.run = async () => run;
  manager.services.status = vi.fn(async () => ({ ...run, status: "completed" as const }));
  await begin(chat("existing").id);
  const active = manager.active!;
  await callMiracleTool(manager, active, "run_query", { ...source, mutationId: randomUUID() });
  await callMiracleTool(manager, active, "query_status", { id: run.id });
  finish();
  await active.completion;
  expect(startAgentTurn).toHaveBeenCalledTimes(1);
  expect(manager.services.status).toHaveBeenCalledTimes(1);
});

it("queues a steer during a background wait and delivers it once in the continuation", async () => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  const source = { connectionId: randomUUID(), sql: "select 1" };
  const run = { id: randomUUID(), source, startedAt: new Date().toISOString(), status: "running" as const };
  let settle!: () => void;
  manager.services.run = async () => run;
  manager.services.status = async () => new Promise(resolve => { settle = () => resolve({ ...run, status: "completed" }); });
  const { turn } = await begin(chat("existing").id);
  const active = manager.active!;
  await callMiracleTool(manager, active, "run_query", { ...source, mutationId: randomUUID() });
  finish();
  await vi.waitFor(() => expect(settle).toBeTypeOf("function"));
  const steer = vi.fn(async () => {});
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: new Promise(resolve => { finish = () => resolve({}); }), respond() {}, cancel: async () => finish(), steer,
  }));
  const instruction = { content: "Use percentages", clientRequestId: randomUUID(), context: {} };
  const delivery = Promise.allSettled([manager.steer(turn.id, instruction), manager.steer(turn.id, instruction)]);
  settle();
  expect((await delivery).map(item => item.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(steer).toHaveBeenCalledTimes(1);
  expect(steer).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining("Use percentages") }));
  finish();
  await active.completion;
});

it("recovers independent job outcomes after a status failure without exposing credentials", async () => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  const source = { connectionId: randomUUID(), sql: "select 1" };
  const ids = [randomUUID(), randomUUID()];
  let started = 0;
  manager.services.run = async () => ({ id: ids[started++], source, startedAt: "", status: "running" });
  manager.services.status = async id => {
    if (id === ids[0]) throw new Error("Tunnel lost: password=HIDDEN-PASSWORD");
    return { id, source, startedAt: "", status: "completed" };
  };
  await begin(chat("existing").id);
  const active = manager.active!;
  for (const id of ids) await callMiracleTool(manager, active, "run_query", { ...source, mutationId: id });
  finish();
  await vi.waitFor(() => expect(startAgentTurn).toHaveBeenCalledTimes(2));
  const prompt = vi.mocked(startAgentTurn).mock.calls[1][0].prompt;
  for (const id of ids) expect(prompt).toContain(id);
  expect(prompt).toContain("Tunnel lost");
  expect(prompt).not.toContain("HIDDEN-PASSWORD");
  finish();
  await active.completion;
});

it("waits for the initial cell receipt when the provider exits during its MCP call", async () => {
  const { callMiracleTool } = await import("../src/server/agents/tools");
  const notebook = { connectionId: randomUUID(), path: "slow.ipynb", mutationId: randomUUID() };
  let queued!: () => void;
  const agentAction = vi.fn().mockImplementationOnce(() => new Promise(resolve => { queued = () => resolve({ status: "running" }); }))
    .mockResolvedValueOnce({ status: "ok" });
  manager.services.jupyter = { agentAction } as unknown as AgentToolServices["jupyter"];
  await begin(chat("existing").id);
  const active = manager.active!;
  const started = callMiracleTool(manager, active, "jupyter_run_cell", { ...notebook, cellId: "cell-id", expectedLastModified: "revision" });
  finish();
  await new Promise(resolve => setImmediate(resolve));
  queued();
  await started;
  await vi.waitFor(() => expect(startAgentTurn).toHaveBeenCalledTimes(2));
  finish();
  await active.completion;
});

it("compacts only a saved native thread and never builds an ordinary prompt", async () => {
  const empty = chat();
  expect(() => manager.start(empty.id, { content: "/compact", clientRequestId: randomUUID() })).toThrow(/сессии CLI/);
  const existing = chat("native");
  const { turn, options } = await begin(existing.id, "/compact");
  expect(options).toMatchObject({ compact: true, resumeSessionId: "native", prompt: "/compact" });
  await expect(manager.steer(turn.id, { content: "later", clientRequestId: randomUUID() })).rejects.toThrow(/завершения/);
  options.onEvent({type:"context-compacted"});
  const completion = manager.active!.completion;
  finish();
  await completion;
  expect(store.turn(turn.id).status).toBe("completed");
});

it("times out a silent worker, revokes its rights and starts the next queued assignment", async () => {
  const root = chat("saved", "codex");
  await begin(root.id);
  const active = manager.active!;
  const board = manager.operations.createBoard({
    name: "test",
    document: {schemaVersion: 1, nodes: [{ id: "n", type: "artifact", position: {x: 0, y: 0}, data: {kind: "note", title: "title", text: "note"} }], edges: []},
  });
  const task = { id: board.id, nodeIds:["n"], name:"worker", task:"edit" };
  const cancel = vi.fn();
  vi.mocked(startAgentTurn).mockImplementation(() => {
    const { promise, resolve } = Promise.withResolvers<{}>();
    return { completion: promise, cancel: async () => {cancel(); resolve({});}, respond: () => {} };
  });
  vi.useFakeTimers();
  try {
    const first = manager.startBoardTask(active, { ...task, mutationId: randomUUID() });
    const next = manager.startBoardTask(active, { ...task, mutationId: randomUUID() });
    expect(next.status).toBe("queued");
    await vi.advanceTimersByTimeAsync(60_001);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await manager.boardTaskStatus(active, { taskId:first.id })).toMatchObject({ status: "failed", summary: expect.stringContaining("60 секунд") });
    expect(await manager.boardTaskStatus(active, {taskId:next.id})).toMatchObject({status: "running"});
    vi.mocked(startAgentTurn).mock.calls.at(-1)![0].onReady!();
    await vi.advanceTimersByTimeAsync(60_001);
    expect(cancel).toHaveBeenCalledOnce();
    await manager.cancelBoardTask(active, {taskId:next.id});
  } finally { vi.useRealTimers(); }
});

it("bounds native launches without timing out running agents or permission dialogs", async () => {
  vi.useFakeTimers();
  try {
    let waiting = true;
    const timeout = vi.fn();
    const starts = new SubagentStarts(timeout, () => !waiting);
    starts.begin("pending");
    starts.begin("running");
    starts.end("running");
    vi.advanceTimersByTime(60_000);
    expect(timeout).not.toHaveBeenCalled();
    waiting = false;
    vi.advanceTimersByTime(50_000);
    starts.begin("pending");
    vi.advanceTimersByTime(10_000);
    expect(timeout.mock.calls).toEqual([["pending"]]);
    starts.begin("cancelled");
    starts.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("isolates native child MCP reads even on the root socket and rejects direct writes and stale identities", async () => {
  const { options } = await begin(chat().id);
  options.onNativeReads!(true);
  options.onEvent({ type: "session", sessionId: "root" });
  const child = (status: "running" | "completed") =>
    options.onEvent({
      type: "subagent",
      subagent: { id: "child", parentId: "root", status },
    });
  child("running");
  writeFileSync(join(root, "scope.txt"), "readable");
  const app = Fastify();
  registerAgentRoutes(app, manager, () => {});
  async function call(
    threadId: string | undefined,
    name: string,
    args: unknown,
    reader = false,
  ) {
    const res = await app.inject({
      method: "POST",
      url: "/agent/mcp",
      headers: {
        authorization: "Bearer " + options.mcp.token,
        ...(reader && { "x-miracle-reader": "1" }),
      },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { _meta: { threadId }, name, arguments: args },
      },
    });
    expect(res.statusCode).toBe(200);
    return res.json().result;
  }
  try {
    const read = {
      name: "read_project_file",
      arguments: { path: "scope.txt" },
    };
    const write = {
      name: "write_project_file",
      arguments: {
        path: "forbidden.txt",
        baseRevision: null,
        content: "denied",
      },
    };
    for (const socket of [true, false]) {
      const result = await call("child", "read_tool", read, socket);
      expect(result.isError).toBe(false);
      expect(result.content[0].text).toContain("readable");
      for (const name of [
        "call_tool",
        "read_tool",
        "write_project_file",
        "delegate_review",
        "permission_prompt",
        "board_task_status",
        "prepare_pull_request",
      ]) {
        const denied = await call(
          "child",
          name,
          name.endsWith("_tool") ? write : write.arguments,
          socket,
        );
        expect(denied.isError).toBe(true);
      }
    }
    const detail = await call("child", "search_tools", {
      query: "write_project_file",
      schema: true,
    });
    expect(detail.content[0].text).not.toContain("write_project_file");
    expect((await call("root", "read_tool", read, true)).isError).toBe(true);
    for (const thread of ["unknown", undefined]) {
      expect((await call(thread, "read_tool", read)).isError).toBe(true);
    }
    child("completed");
    expect((await call("child", "read_tool", read)).isError).toBe(true);
    expect((await call("root", "read_tool", read)).isError).toBe(false);
    expect(
      (await call("root", "search_tools", { query: "write_project_file" }))
        .content[0].text,
    ).toContain("write_project_file");
  } finally {
    await app.close();
  }
});

it("limits Claude's runtime Agent permission to the named reader in full mode", async () => {
  const parent = chat(undefined, "claude");
  store.updateChat(parent.id, { permissionMode: "full" });
  const { options } = await begin(parent.id);
  const ask = (type: string) =>
    manager.requestPermission(manager.active!, {
      tool_name: "Agent",
      input: { subagent_type: type },
    });
  expect(await ask("miracle-reader")).toMatchObject({ behavior: "deny" });
  options.onNativeReads!(true);
  expect(await ask("general-purpose")).toMatchObject({ behavior: "deny" });
  const pending = ask("miracle-reader");
  expect(manager.active!.approvals.size).toBe(1);
  manager.respond([...manager.active!.approvals.keys()][0], "allow");
  expect(await pending).toEqual({ behavior: "allow", updatedInput: { subagent_type: "miracle-reader" } });
});
