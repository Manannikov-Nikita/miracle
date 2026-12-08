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
import { startAgentTurn } from "../src/server/agents/adapter";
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

it("preserves the previous measurement while resuming the same native session", async () => {
  const first = chat("existing");
  store.message(first.id, undefined, "user", "Earlier", {
    contextUsage: oldSnapshot,
  });
  const { options } = await begin(first.id);
  expect(options.resumeSessionId).toBe("existing");
  expect(options.prompt).not.toContain("end_entity_work");
  expect(options.prompt).toContain("materialize_result");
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
    "read_result",
    "materialize_result({id: resultSetId})",
    "export_query_file",
    "query_status with waitMs",
    "private temporary file",
    "read_board_scene",
  ])
    expect(options.prompt).toContain(instruction);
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
      "materialize_result",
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
