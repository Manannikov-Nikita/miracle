import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate, retention } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore } from "../src/server/project-store";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { startAgentTurn } from "../src/server/agents/adapter";
import { callMiracleTool } from "../src/server/agents/tools";
import { toolDiagnostic } from "../src/server/agents/tool-diagnostics";
import type { AgentWindow } from "../src/shared/agent-windows";
import { formatAgentObjectLink } from "../src/shared/agent-object-link";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

vi.mock("../src/server/agents/adapter", () => ({ startAgentTurn: vi.fn() }));
let root: string,
  db: Database,
  store: ProjectStore,
  manager: AgentManager,
  chatId: string;
let finish: () => void;
let sent: any[];
let answers: any[];
let emit: (event: any) => void;
let steer: (input: any) => Promise<void>;
const input = (content = "Continue") => ({
  content,
  clientRequestId: randomUUID(),
});
const question = {
  id: "q",
  header: "Output",
  question: "Which output?",
  options: [{ label: "Table" }, { label: "Chart" }],
  multiSelect: false,
  allowOther: true,
};
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-interactions-")));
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
  const profile = store.saveProfile({
    name: "Fixture",
    provider: "codex",
    command: "codex",
  });
  chatId = store.createChat({ profileId: profile.id, permissionMode: "auto" }).id;
  sent = [];
  answers = [];
  steer = async (value) => {
    sent.push(value);
  };
  vi.mocked(startAgentTurn).mockImplementation((options) => {
    emit = options.onEvent;
    return {
      completion: new Promise<any>((resolve) => {
        finish = () => resolve({});
      }),
      cancel: async () => finish(),
      respond: () => {},
      answerQuestion: (id: string, value: unknown) => {
        answers.push({ id, value });
      },
      steer: (value: any) => steer(value),
    };
  });
});
afterEach(async () => {
  await manager.close();
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
async function start() {
  const turn = manager.start(chatId, input());
  await Promise.resolve();
  return turn;
}
const pendingQuestion = () =>
  store.conversation(chatId).messages.find((m) => m.role === "question")!;

function independentProcess() {
  let finish!: () => void;
  const process = {
    completion: new Promise<{ sessionId?: string }>((resolve) => {
      finish = () => resolve({});
    }),
    cancel: vi.fn(async () => finish()),
    respond: vi.fn(),
    answerQuestion: vi.fn(),
    steer: vi.fn(async () => {}),
  };
  vi.mocked(startAgentTurn).mockReturnValueOnce(process);
  return process;
}

it("isolates simultaneous transcripts, steering, native interactions and cancellation by chat", async () => {
  const a = independentProcess();
  const b = independentProcess();
  manager.updateChat(chatId, { permissionMode: "manual" });
  const other = store.createChat({ profileId: store.chat(chatId).profileId, permissionMode: "full" });
  const first = manager.start(chatId, input("First task"));
  const second = manager.start(other.id, input("Second task"));
  await Promise.resolve();
  const [[left], [right]] = vi.mocked(startAgentTurn).mock.calls.slice(-2);
  expect(left.permissionMode).toBe("manual");
  expect(right.permissionMode).toBe("full");
  const auth = (token: string) => manager.authenticate(`Bearer ${token}`);
  const ownerA = auth(left.mcp.token);
  const ownerB = auth(right.mcp.token);
  expect(ownerA.turn.id).toBe(first.id);
  expect(ownerB.turn.id).toBe(second.id);
  expect(() => manager.start(chatId, input())).toThrow(
    expect.objectContaining({ code: "AGENT_BUSY" }),
  );
  left.onEvent({ type: "message", text: "First answer" });
  right.onEvent({ type: "message", text: "Second answer" });
  for (const options of [left, right])
    options.onEvent({ type: "approval", id: "native-id", message: "Proceed?" });
  expect(() => manager.updateChat(other.id, { permissionMode: "manual" })).toThrow(
    expect.objectContaining({ statusCode: 409, code: "AGENT_BUSY" }),
  );
  expect(b.respond).not.toHaveBeenCalled();
  manager.respond([...ownerB.approvals.keys()][0], "allow");
  expect(a.respond).not.toHaveBeenCalled();
  expect(b.respond).toHaveBeenCalledWith("native-id", "allow");
  expect(store.turn(first.id).status).toBe("waiting");
  expect(store.turn(second.id).status).toBe("running");
  left.onEvent({ type: "question", id: "q", questions: [question] });
  right.onEvent({ type: "question", id: "q", questions: [question] });
  manager.answerQuestion(pendingQuestion().details!.question.id, {
    answers: { q: ["Chart"] },
  });
  expect(a.answerQuestion).toHaveBeenCalledWith("q", { q: ["Chart"] });
  expect(b.answerQuestion).not.toHaveBeenCalled();
  manager.respond([...ownerA.approvals.keys()][0], "deny");
  expect(store.turn(first.id).status).toBe("running");
  expect(store.turn(second.id).status).toBe("waiting");
  await manager.steer(first.id, input("Only the first task"));
  expect(a.steer).toHaveBeenCalledTimes(1);
  expect(b.steer).not.toHaveBeenCalled();
  const runId = randomUUID();
  db.query("INSERT INTO query_runs(id,status,source) VALUES(?1,'running','{}')", [
    runId,
  ]);
  db.query("INSERT INTO agent_query_runs VALUES(?1,?2,?3)", [
    runId,
    other.id,
    second.id,
  ]);
  await expect(
    callMiracleTool(manager, ownerA, "cancel_query", { id: runId }),
  ).rejects.toMatchObject({ code: "AGENT_QUERY_BUSY" });
  await manager.cancel(first.id);
  expect(() => auth(left.mcp.token)).toThrow();
  expect(auth(right.mcp.token)).toBe(ownerB);
  expect(b.cancel).not.toHaveBeenCalled();
  expect(store.activeTurns().map((turn) => turn.id)).toEqual([second.id]);
  left.onEvent({ type: "message", text: "Late" });
  right.onEvent({ type: "message", text: "Still running" });
  await manager.close();
  expect(b.cancel).toHaveBeenCalledTimes(1);
  expect(store.activeTurns()).toEqual([]);
  const replies = (id: string) =>
    store.conversation(id).messages
      .filter((message) => message.role === "assistant")
      .map((message) => message.content);
  expect(replies(chatId)).toEqual(["First answer"]);
  expect(replies(other.id)).toEqual(["Second answer", "Still running"]);
});

it("keeps claims and shared profile protection until their owning chats finish", async () => {
  const profileId = store.chat(chatId).profileId;
  const other = store.createChat({ profileId });
  const files = ["a.md", "b.md"].map((id) => {
    writeFileSync(join(root, id), "Original");
    return { kind: "file", id };
  });
  independentProcess();
  independentProcess();
  const first = manager.start(chatId, input());
  manager.start(other.id, input());
  await Promise.resolve();
  const [a, b] = vi.mocked(startAgentTurn).mock.calls
    .slice(-2)
    .map(([options]) => manager.authenticate(`Bearer ${options.mcp.token}`));
  const claim = (owner: typeof a, index: number) =>
    callMiracleTool(manager, owner, "begin_entity_work", { entities: [files[index]] });
  await claim(a, 0);
  await claim(b, 1);
  await callMiracleTool(manager, b, "end_entity_work", { entities: [files[0]] });
  await expect(claim(b, 0)).rejects.toMatchObject({ code: "ENTITY_AGENT_LOCKED" });
  await manager.cancel(first.id);
  expect(store.work.snapshot().locks).toMatchObject([
    { chatId: other.id, target: files[1] },
  ]);
  await claim(b, 0);
  const changeProfile = () =>
    store.saveProfile({ name: "Updated", provider: "codex", command: "codex" }, profileId);
  expect(changeProfile).toThrow(expect.objectContaining({ statusCode: 409 }));
  await manager.close();
  expect(store.work.snapshot().locks).toEqual([]);
  expect(changeProfile().name).toBe("Updated");
});

it.each(["codex", "claude"] as const)("schedules overlapping %s writers across chat scopes and releases only their own locks", async provider => {
  const profile = store.saveProfile({ name: "Writer", provider, command: provider });
  const writer = store.createChat({ profileId: profile.id });
  const other = store.createChat({ profileId: profile.id });
  const board = manager.operations.createBoard({
    name: "Shared board",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          id: "note",
          type: "artifact",
          position: { x: 0, y: 0 },
          data: { kind: "note", title: "Test", text: "Initial" },
        },
      ],
      edges: [],
    },
  });
  independentProcess();
  independentProcess();
  const workerA = independentProcess();
  const workerB = independentProcess();
  const first = manager.start(writer.id, input());
  manager.start(other.id, input());
  await Promise.resolve();
  const [a, b] = vi.mocked(startAgentTurn).mock.calls
    .slice(-2)
    .map(([options]) => manager.authenticate(`Bearer ${options.mcp.token}`));
  const assignment = {
    id: board.id,
    nodeIds: ["note"],
    name: "Worker",
    task: "Edit the note",
    mutationId: randomUUID(),
  };
  const left = manager.startBoardTask(a, assignment);
  const right = manager.startBoardTask(b, assignment);
  expect(left.status).toBe("running");
  expect(right.status).toBe("queued");
  await expect(
    manager.boardTaskStatus(b, { taskId: left.id }),
  ).rejects.toMatchObject({ code: "BOARD_TASK_NOT_FOUND" });
  await manager.cancel(first.id);
  expect(workerA.cancel).toHaveBeenCalledTimes(1);
  await expect(
    manager.boardTaskStatus(b, { taskId: right.id }),
  ).resolves.toMatchObject({ status: "running" });
  expect(store.work.snapshot().locks).toMatchObject([
    { chatId: other.id, target: { kind: "board-node", boardId: board.id, id: "note" } },
  ]);
  expect(workerB.cancel).not.toHaveBeenCalled();
  await manager.close();
  expect(workerB.cancel).toHaveBeenCalledTimes(1);
  expect(store.work.snapshot().locks).toEqual([]);
});

it("keeps Codex worker approvals scoped to Miracle even in auto mode", async () => {
  independentProcess();
  const writer = independentProcess();
  const reader = independentProcess();
  await start();
  const active = manager.active!;
  const board = manager.operations.createBoard({
    name: "Assignments", document: { schemaVersion: 1, nodes: [{
      id: "n", type: "artifact", position: { x: 0, y: 0 },
      data: { kind: "note", title: "Test", text: "Initial" },
    }], edges: [] },
  });
  const assignment = { id: board.id, nodeIds: ["n"], name: "Writer", task: "Edit note" };
  const task = manager.startBoardTask(active, { ...assignment, mutationId: randomUUID() });
  manager.startBoardTask(active, { ...assignment, proposalOnly: true, mutationId: randomUUID() });
  const [write, read] = vi.mocked(startAgentTurn).mock.calls.slice(-2).map(([call]) => call);
  expect(write).toMatchObject({ workerMode: "edit", managedFiles: true, permissionMode: "auto" });
  expect(read).toMatchObject({ workerMode: "read", managedFiles: true, permissionMode: "auto" });
  const request = (id: string, method = "mcpServer/elicitation/request", serverName = "miracle") => ({
    type: "approval" as const, id, message: "Confirm write", details: { method, serverName },
  });
  write.onEvent(request("external", "mcpServer/elicitation/request", "other"));
  write.onEvent(request("native", "item/fileChange/requestApproval"));
  write.onEvent(request("shell", "item/commandExecution/requestApproval"));
  read.onEvent(request("read-only"));
  expect(writer.respond.mock.calls).toEqual([["external", "deny"], ["native", "deny"], ["shell", "deny"]]);
  expect(reader.respond).toHaveBeenCalledWith("read-only", "deny");
  expect(active.approvals.size).toBe(0);
  write.onEvent(request("pending"));
  expect(writer.respond).not.toHaveBeenCalledWith("pending", "allow");
  const approval = store.conversation(chatId).messages.find(m => m.role === "approval")!;
  expect(approval.details).toMatchObject({
    worker: { id: task.id }, scope: { boardId: board.id, nodeIds: ["n"] },
  });
  await manager.cancelBoardTask(active, { taskId: task.id });
  expect(writer.respond).toHaveBeenCalledWith("pending", "deny");
  expect(() => manager.respond(approval.details!.approvalId as string, "allow")).toThrow();
  expect(writer.respond).not.toHaveBeenCalledWith("pending", "allow");
});

const viewId = randomUUID();
const boardWindow: AgentWindow = {
  windowId: "board/sales",
  documentId: "sales",
  name: "Sales",
  kind: "board",
  pane: "board",
  visible: true,
  focused: true,
};
const walkthroughSteps = [
  {
    target: { windowId: boardWindow.windowId, nodeId: "volume" },
    text: "Объём продаж",
  },
  {
    target: { windowId: boardWindow.windowId, nodeId: "profit" },
    text: "Прибыль",
  },
];
async function openWalkthrough() {
  manager.start(chatId, { ...input(), context: { browserViewId: viewId } });
  await Promise.resolve();
  vi.spyOn(manager.windows, "list").mockResolvedValue([boardWindow]);
  const active = manager.active!;
  await callMiracleTool(manager, active, "start_walkthrough", {
    steps: walkthroughSteps,
  });
  return store
    .conversation(chatId)
    .messages.find((m) => m.role === "walkthrough")!;
}

it("returns a single inline Markdown link without an open browser or focus request", async () => {
  await start();
  const active = manager.active!;
  const list = vi.spyOn(manager.windows, "list");
  const focus = vi.spyOn(manager.windows, "focus");
  const tool = manager.availableTools(active).find((entry) => entry.name === "get_object_link");
  expect(tool?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
  const label = "Plan [1](other) `code` <b>\n$x$ &amp;\n**bold**";
  const target = { kind: "file", path: "reports/Q(1) & notes.md", line: 4 } as const;
  const result = await callMiracleTool(manager, active, "get_object_link", { label, target }) as { markdown: string };
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(result.markdown);
  expect(tree.children).toMatchObject([{
    type: "paragraph",
    children: [{
      type: "link",
      url: formatAgentObjectLink(target),
      children: [{ type: "text", value: "Plan [1](other) `code` <b> $x$ &amp; **bold**" }],
    }],
  }]);
  await expect(callMiracleTool(manager, active, "get_object_link", {
    label: "missing target",
    target: { kind: "board", windowId: boardWindow.windowId },
  })).rejects.toThrow();
  expect(list).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();
});

it("uses the saved Jupyter profile associated with the connection when building a link", async () => {
  const connectionId = randomUUID();
  const profileScope = randomUUID();
  const lookup = vi.fn((_id: string): string | undefined => profileScope);
  manager.services.jupyter = {
    profileScopeForConnection: lookup,
    validateCellTargets: vi.fn(),
    agentAction: vi.fn(),
    closeChat: vi.fn(),
  };
  await start();
  const active = manager.active!;
  const target = { kind: "notebook", connectionId, path: "sales.ipynb", cellId: "revenue" } as const;
  const link = (value: object) => callMiracleTool(manager, active, "get_object_link", { target: value, label: "Revenue" });
  await expect(link(target)).resolves.toEqual({ markdown: `[Revenue](${formatAgentObjectLink({ ...target, profileScope })})` });
  expect(lookup).toHaveBeenCalledWith(connectionId);
  lookup.mockReturnValue(undefined);
  await expect(link(target)).resolves.toEqual({ markdown: `[Revenue](${formatAgentObjectLink(target)})` });
  await expect(link({ ...target, profileScope })).rejects.toThrow();
  expect(manager.services.jupyter.agentAction).not.toHaveBeenCalled();
});

it("filters the requested pane before pagination and reports the observed SQL selection", async () => {
  manager.start(chatId, { ...input(), context: { browserViewId: viewId } });
  await Promise.resolve();
  const active = manager.active!;
  const sql = { ...boardWindow, windowId: "editor:one", kind: "sql" as const, selectedLine: 3, column: 2 as const };
  vi.spyOn(manager.windows, "list").mockResolvedValue([{ ...boardWindow, column: 1 }, sql]);
  const list = (args: object) => callMiracleTool(manager, active, "list_open_windows", args);
  await expect(list({ column: 2, limit: 1 })).resolves.toMatchObject({total:1, items:[sql]});
  await expect(list({ column: 5 })).rejects.toThrow();
});

it("routes one layout to its initiating browser and rejects unknown messages or invalid moves first", async () => {
  const turn = manager.start(chatId, { ...input(), context: { browserViewId: viewId } });
  await Promise.resolve();
  const active = manager.active!;
  const tool = manager.availableTools(active).find((t) => t.name === "arrange_windows");
  expect(tool?.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: false });
  const target = {
    windows: [
      { column: 1, windowId: boardWindow.windowId },
      { column: 2, target: { kind: "file", path: "sales.sql", line: 3 } },
    ],
  };
  const receipt = {
    arranged: true as const,
    canRestore: true,
    windows: [
      boardWindow,
      {
        ...boardWindow,
        kind: "sql" as const,
        pane: "sql" as const,
        focused: false,
        windowId: "editor:sales",
        documentId: "sales",
        path: "sales.sql",
      },
    ],
  };
  const navigate = vi.spyOn(manager.windows, "navigate").mockResolvedValue(receipt);
  const arrange = (args: object) => callMiracleTool(manager, active, "arrange_windows", args);
  await expect(arrange({ ...target, messageId: randomUUID() })).rejects.toMatchObject({
    code: "WINDOW_MESSAGE_UNAVAILABLE",
  });
  await expect(arrange({ ...target, closeWindowId: "editor:1" })).rejects.toThrow();
  const invalid = await arrange({ moveWindowId: "private-name" }).catch((error) =>
    toolDiagnostic(active, error, "arrange_windows"),
  );
  expect(invalid).toMatchObject({
    code: "VALIDATION_ERROR",
    error: expect.stringMatching(/moveWindowId and toWindowId/),
  });
  expect(JSON.stringify(invalid)).not.toContain("private-name");
  expect(navigate).not.toHaveBeenCalled();
  await expect(arrange({ ...target, messageId: active.rootMessageId })).resolves.toEqual(receipt);
  expect(navigate).toHaveBeenCalledExactlyOnceWith(
    viewId,
    { kind: "arrange", target, turnId: turn.id },
    expect.any(Function),
  );
});

it("waits for the reader between steps in auto mode and across completed turns", async () => {
  const message = await openWalkthrough();
  const active = manager.active!;
  expect(message.details!.walkthrough).toMatchObject({
    status: "active",
    index: 0,
    revision: 0,
  });
  expect(manager.availableTools(active).map((t) => t.name)).not.toContain(
    "advance_walkthrough",
  );
  await expect(
    callMiracleTool(manager, active, "focus_window", {
      windowId: boardWindow.windowId,
    }),
  ).rejects.toThrow();
  await expect(
    callMiracleTool(manager, active, "arrange_windows", {
      closeWindowId: boardWindow.windowId,
    }),
  ).rejects.toMatchObject({ code: "WALKTHROUGH_ACTIVE" });
  vi.mocked(manager.windows.list).mockRejectedValue(
    new Error("Browser closed"),
  );
  await callMiracleTool(manager, active, "start_walkthrough", {
    steps: walkthroughSteps,
  });
  expect(manager.windows.list).toHaveBeenCalledTimes(1);
  await expect(
    callMiracleTool(manager, active, "start_walkthrough", {
      steps: walkthroughSteps.slice(1),
    }),
  ).rejects.toThrow();
  expect(
    store.conversation(chatId).messages.filter((m) => m.role === "walkthrough"),
  ).toHaveLength(1);
  finish();
  await active.completion;
  expect(store.turn(active.turn.id).status).toBe("completed");
  const click = (revision: number) =>
    manager.walkthroughs.interact(chatId, message.id, {
      viewId,
      action: "next",
      revision,
    });
  expect(click(0).content).toBe("Прибыль");
  expect(click(0).details!.walkthrough).toMatchObject({
    index: 1,
    revision: 1,
    status: "active",
  });
  expect(
    store.conversation(chatId).messages.find((m) => m.id === message.id)!
      .content,
  ).toBe("Прибыль");
  expect(click(1).details!.walkthrough).toMatchObject({
    index: 1,
    revision: 2,
    status: "completed",
  });
  expect(manager.hasActiveWalkthrough(viewId, chatId)).toBe(false);
});

it("resumes in a different browser only by user action and rejects other chats", async () => {
  const message = await openWalkthrough();
  const newView = randomUUID();
  const action = { viewId: newView, revision: 0, action: "next" };
  expect(() =>
    manager.walkthroughs.interact(chatId, message.id, action),
  ).toThrow();
  expect(() =>
    manager.walkthroughs.interact(randomUUID(), message.id, {
      ...action,
      action: "resume",
    }),
  ).toThrow();
  const resumed = manager.walkthroughs.interact(chatId, message.id, {
    ...action,
    action: "resume",
  });
  expect(resumed.details!.walkthrough).toMatchObject({
    viewId: newView,
    index: 0,
    revision: 1,
  });
  expect(
    manager.walkthroughs.interact(chatId, message.id, { ...action, viewId })
      .details!.walkthrough!.index,
  ).toBe(0);
  expect(() =>
    manager.walkthroughs.interact(chatId, message.id, {
      ...action,
      viewId,
      revision: 1,
    }),
  ).toThrow();
  const stopped = manager.walkthroughs.interact(chatId, message.id, {
    ...action,
    revision: 1,
    action: "stop",
  });
  expect(stopped.details!.walkthrough).toMatchObject({
    status: "stopped",
    index: 0,
  });
});

it("cancels the walkthrough when its owning task is interrupted", async () => {
  const message = await openWalkthrough();
  await manager.cancel(message.turnId!);
  expect(
    store.conversation(chatId).messages.find((m) => m.id === message.id)!
      .details!.walkthrough!.status,
  ).toBe("stopped");
});

it("scopes retries to the exact user message that requested the walkthrough", async () => {
  const first = await openWalkthrough();
  const active = manager.active!;
  const anotherViewId = randomUUID();
  await manager.steer(active.turn.id, {
    ...input("Show the same walkthrough here"),
    context: { browserViewId: anotherViewId },
  });
  const steerMessage = store
    .conversation(chatId)
    .messages.find((m) => m.details?.steer)!;
  const args = { messageId: steerMessage.id, steps: walkthroughSteps };
  await expect(manager.startWalkthrough(active, args)).rejects.toMatchObject({
    code: "WALKTHROUGH_ACTIVE",
  });
  await expect(
    manager.startWalkthrough(active, { ...args, messageId: randomUUID() }),
  ).rejects.toMatchObject({ code: "WINDOW_MESSAGE_UNAVAILABLE" });
  manager.walkthroughs.interact(chatId, first.id, {
    viewId,
    action: "stop",
    revision: 0,
  });
  const receipt = await manager.startWalkthrough(active, args);
  expect(receipt.messageId).not.toBe(first.id);
  const next = store
    .conversation(chatId)
    .messages.find((m) => m.id === receipt.messageId);
  expect(next?.details?.walkthrough?.viewId).toBe(anotherViewId);
  expect(
    (await manager.startWalkthrough(active, { steps: walkthroughSteps }))
      .status,
  ).toBe("stopped");
});

it("keeps widget snapshots reachable and separates them from subsequent text", async () => {
  await start();
  const resultSetId = randomUUID();
  db.query(
    "INSERT INTO result_sets(id,columns,row_count,byte_count,source,created_at) VALUES(?1,?2,1,16,?3,'2000-01-01')",
    [resultSetId, [], { connectionId: randomUUID(), sql: "SELECT 1" }],
  );
  emit({ type: "message", text: "Сводка" });
  await callMiracleTool(manager, manager.active!, "render_widget", {
    mutationId: randomUUID(),
    source: { resultSetId, view: "table" },
    title: "Сделки",
  });
  emit({ type: "message", text: "Итоги" });
  const done = manager.active!.completion;
  finish();
  await done;
  const replies = store
    .conversation(chatId)
    .messages.filter((m) => m.role === "assistant");
  expect(replies.map((m) => m.content)).toEqual(["Сводка", "Сделки", "Итоги"]);
  expect(replies[1].details?.widget).toMatchObject({
    resultSetId,
    view: "table",
  });
  // 0.25.3 only recognizes board and Markdown references when cleaning up.
  expect(db.query("SELECT result_set_id FROM markdown_result_refs").rows)
    .toEqual([{ result_set_id: resultSetId }]);
  retention(db);
  expect(db.query("SELECT id FROM result_sets").rows).toHaveLength(1);
  db.query("DELETE FROM agent_messages WHERE id=?1", [replies[1].id]);
  retention(db);
  expect(db.query("SELECT id FROM result_sets").rows).toHaveLength(0);
});

it("rejects a missing widget snapshot without publishing a widget or a pin", async () => {
  await start();
  await expect(callMiracleTool(manager, manager.active!, "render_widget", {
    mutationId: randomUUID(),
    source: { resultSetId: randomUUID(), view: "table" },
  })).rejects.toThrow("Снимок SQL не найден");
  expect(store.conversation(chatId).messages.some(m => m.details?.widget)).toBe(false);
  expect(db.query("SELECT path FROM markdown_result_refs").rows).toEqual([]);
});

it("allows a user to decline an MCP link even in automatic mode and drops the link", async () => {
  const turn = await start();
  emit({
    type: "question",
    id: "mcp-link",
    questions: [
      {
        ...question,
        mcpServer: "reports",
        url: "https://reports.test/continue",
      },
    ],
  });
  expect(store.turn(turn.id).status).toBe("waiting");
  const id = pendingQuestion().details!.question.id;
  const reply = manager.answerQuestion(id, { answers: {} });
  expect(reply.details?.question?.status).toBe("cancelled");
  expect(pendingQuestion().details?.question?.questions[0].url).toBeUndefined();
  expect(manager.answerQuestion(id, { answers: {} }).id).toBe(reply.id);
  expect(answers).toEqual([{ id: "mcp-link", value: {} }]);
  expect(store.turn(turn.id).status).toBe("running");
});

it("waits for an actual question answer even in auto mode and deduplicates answer retries", async () => {
  const turn = await start();
  const active = manager.active!;
  const file = { kind: "file" as const, id: "waiting.md" };
  await callMiracleTool(manager, active, "begin_entity_work", { entities: [file] });
  emit({ type: "question", id: "native-q", questions: [question] });
  expect(store.turn(turn.id).status).toBe("waiting");
  expect(() => store.work.check([file])).toThrow(expect.objectContaining({ statusCode: 423 }));
  const q = pendingQuestion();
  expect(q.details?.question.status).toBe("pending");
  const id = q.details!.question.id;
  const result = manager.answerQuestion(id, { answers: { q: ["Chart"] } });
  expect(result.details?.question.status).toBe("answered");
  expect(manager.answerQuestion(id, { answers: { q: ["Chart"] } }).id).toBe(
    q.id,
  );
  expect(answers).toEqual([{ id: "native-q", value: { q: ["Chart"] } }]);
  expect(() =>
    manager.answerQuestion(id, { answers: { q: ["Table"] } }),
  ).toThrow();
  expect(store.turn(turn.id).status).toBe("running");
  expect(() => store.work.check([file])).toThrow(expect.objectContaining({ statusCode: 423 }));
  finish();
  await active.completion;
  expect(() => store.work.check([file])).not.toThrow();
});
it("cancels questions on turn completion and rejects late answers", async () => {
  await start();
  emit({ type: "question", id: "native-q", questions: [question] });
  const id = pendingQuestion().details!.question.id;
  const done = manager.active!.completion;
  finish();
  await done;
  expect(pendingQuestion().details?.question.status).toBe("cancelled");
  expect(() =>
    manager.answerQuestion(id, { answers: { q: ["Chart"] } }),
  ).toThrow();
});
it("routes Claude AskUserQuestion through a question callback in auto mode", async () => {
  await start();
  const original = {
    questions: [
      {
        question: "Which output?",
        header: "Output",
        options: [
          { label: "Table", description: "Rows" },
          { label: "Chart", description: "Bars" },
        ],
        multiSelect: true,
      },
    ],
  };
  const promise = manager.requestPermission(manager.active!, {
    tool_name: "AskUserQuestion",
    input: original,
  });
  const q = pendingQuestion().details!.question;
  expect(q.status).toBe("pending");
  manager.answerQuestion(q.id, {
    answers: { [q.questions[0].id]: ["Table", "Chart"] },
  });
  await expect(promise).resolves.toEqual({
    behavior: "allow",
    updatedInput: { ...original, answers: { "Which output?": "Table, Chart" } },
  });
});
it("joins streaming chunks but separates progress messages from the final reply", async () => {
  await start();
  emit({ type: "message", text: "Провер", messageStart: true });
  emit({ type: "message", text: "яю." });
  emit({ type: "message", text: "Сверяю.", messageStart: true });
  emit({ type: "action", text: "read_board" });
  emit({ type: "message", text: "Гото", messageStart: true });
  emit({ type: "message", text: "во." });
  const done = manager.active!.completion;
  finish();
  await done;
  expect(store.conversation(chatId).messages.filter(m => m.role === "assistant")
    .map(m => m.content)).toEqual(["Проверяю.", "Сверяю.", "Готово."]);
});
it("steers the existing process once and persists input in transcript order", async () => {
  const turn = await start();
  emit({ type: "message", text: "Before" });
  const next = input("Use a table");
  await Promise.all([
    manager.steer(turn.id, next),
    manager.steer(turn.id, next),
  ]);
  emit({ type: "message", text: "After" });
  const done = manager.active!.completion;
  finish();
  await done;
  expect(sent).toHaveLength(1);
  expect(sent[0].prompt).toContain("Use a table");
  expect(
    store
      .conversation(chatId)
      .messages.filter((m) => ["assistant", "user"].includes(m.role))
      .map((m) => m.content),
  ).toEqual(["Continue", "Before", "Use a table", "After"]);
  await expect(manager.steer(turn.id, next)).resolves.toMatchObject({
    id: turn.id,
    status: "completed",
  });
  expect(sent).toHaveLength(1);
  await expect(
    manager.steer(turn.id, { ...next, content: "Changed" }),
  ).rejects.toThrow();
});
it("waits for an accepted steer receipt before completing the turn", async () => {
  const turn = await start();
  let accept!: () => void;
  steer = async (value) => {
    sent.push(value);
    await new Promise<void>((resolve) => {
      accept = resolve;
    });
  };
  const pending = manager.steer(turn.id, input("Keep going"));
  const done = manager.active!.completion;
  finish();
  await Promise.resolve();
  expect(manager.active).toBeDefined();
  accept();
  await pending;
  await done;
  expect(store.turn(turn.id).status).toBe("completed");
  expect(
    store.conversation(chatId).messages.at(-1)?.details?.steer.status,
  ).toBe("accepted");
});
it("rejects steering a completed or foreign turn without launching work", async () => {
  const turn = await start();
  const done = manager.active!.completion;
  finish();
  await done;
  await expect(manager.steer(turn.id, input("Late"))).rejects.toMatchObject({
    code: "AGENT_TURN_ENDED",
  });
  expect(sent).toHaveLength(0);
});
it("retries a definitely unsent steer with the same request id without duplicating the user message", async () => {
  const turn = await start();
  const next = input("Retry this");
  steer = async () => {
    throw Object.assign(new Error("Starting"), { code: "AGENT_NOT_READY" });
  };
  await expect(manager.steer(turn.id, next)).rejects.toMatchObject({
    code: "AGENT_NOT_READY",
  });
  steer = async (value) => {
    sent.push(value);
  };
  await expect(manager.steer(turn.id, next)).resolves.toMatchObject({
    id: turn.id,
  });
  expect(sent).toHaveLength(1);
  expect(
    store
      .conversation(chatId)
      .messages.filter((m) => m.content === "Retry this"),
  ).toHaveLength(1);
});
it("does not retry ambiguous delivery and retains the failed receipt", async () => {
  const turn = await start();
  const next = input("May have arrived");
  steer = async (value) => {
    sent.push(value);
    throw new Error("Connection closed after write");
  };
  await expect(manager.steer(turn.id, next)).rejects.toThrow();
  await expect(manager.steer(turn.id, next)).rejects.toThrow();
  expect(sent).toHaveLength(1);
  expect(
    store.conversation(chatId).messages.at(-1)?.details?.steer.status,
  ).toBe("failed");
});
it("rejects malformed Bash requests and native edits outside file ownership in full mode", async () => {
  manager.updateChat(chatId, { permissionMode: "full" });
  await start();
  for (const tool_name of ["Bash", "Write", "Edit", "MultiEdit", "NotebookEdit"])
    await expect(manager.requestPermission(manager.active!, { tool_name, input: {} }))
      .resolves.toMatchObject({ behavior: "deny" });
});
it("keeps a question waiting when the user confirms a different request", async () => {
  const turn = await start();
  emit({ type: "question", id: "native-q", questions: [question] });
  const permission = manager.requestPermission(manager.active!, {
    tool_name: "Read",
    input: { file_path: "report.md" },
  });
  manager.respond([...manager.active!.approvals.keys()][0], "allow");
  await permission;
  expect(store.turn(turn.id).status).toBe("waiting");
  expect(pendingQuestion().details!.question.status).toBe("pending");
});
it("marks persisted pending questions cancelled after server restart", async () => {
  const turn = await start();
  const done = manager.active!.completion;
  finish();
  await done;
  store.message(chatId, turn.id, "question", question.question, {
    question: { id: randomUUID(), status: "pending", questions: [question] },
  });
  const restarted = new AgentManager(
    store,
    new WorkspaceOperations(store, async () => {}),
    {} as AgentToolServices,
    () => "http://127.0.0.1",
  );
  expect(pendingQuestion().details!.question.status).toBe("cancelled");
  await restarted.close();
});
it("does not replay a rejected steer when an unavailable native session falls back to history", async () => {
  const turn = await start();
  emit({ type: "session", sessionId: "saved-native" });
  steer = async () => {
    throw Object.assign(new Error("Unavailable"), {
      code: "AGENT_STEER_UNSUPPORTED",
    });
  };
  await expect(
    manager.steer(turn.id, input("Never delivered instruction")),
  ).rejects.toThrow();
  const done = manager.active!.completion;
  finish();
  await done;
  const prompts: string[] = [];
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: Promise.reject(
      Object.assign(new Error("Missing"), {
        code: "AGENT_SESSION_UNAVAILABLE",
      }),
    ),
    cancel: async () => {},
    respond: () => {},
  }));
  vi.mocked(startAgentTurn).mockImplementationOnce((options) => {
    prompts.push(options.prompt);
    return {
      completion: Promise.resolve({}),
      cancel: async () => {},
      respond: () => {},
    };
  });
  manager.start(chatId, input("Next normal request"));
  await manager.active!.completion;
  expect(prompts[0]).toContain("Continue");
  expect(prompts[0]).not.toContain("Never delivered instruction");
});
it("restores answered choices but never secret answers into replacement-session history", async () => {
  await start();
  emit({ type: "session", sessionId: "saved-native" });
  emit({
    type: "question",
    id: "native-q",
    questions: [
      question,
      { ...question, id: "secret", question: "Private value?", isSecret: true },
    ],
  });
  manager.answerQuestion(pendingQuestion().details!.question.id, {
    answers: { q: ["Chart"], secret: ["do-not-replay-secret"] },
  });
  const done = manager.active!.completion;
  finish();
  await done;
  const prompts: string[] = [];
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: Promise.reject(
      Object.assign(new Error("Missing"), {
        code: "AGENT_SESSION_UNAVAILABLE",
      }),
    ),
    cancel: async () => {},
    respond: () => {},
  }));
  vi.mocked(startAgentTurn).mockImplementationOnce((options) => {
    prompts.push(options.prompt);
    return {
      completion: Promise.resolve({}),
      cancel: async () => {},
      respond: () => {},
    };
  });
  manager.start(chatId, input("Continue from answers"));
  await manager.active!.completion;
  expect(prompts[0]).toContain("Which output?");
  expect(prompts[0]).toContain("Chart");
  expect(prompts[0]).not.toContain("do-not-replay-secret");
  expect(JSON.stringify(store.conversation(chatId))).not.toContain(
    "do-not-replay-secret",
  );
});
it("does not reinterpret a steering request id as a new turn", async () => {
  const turn = await start();
  const next = input("Steering only");
  await manager.steer(turn.id, next);
  const done = manager.active!.completion;
  finish();
  await done;
  expect(() => manager.start(chatId, next)).toThrow();
});
it("does not persist an answer that the native question channel rejected as expired", async () => {
  await start();
  emit({ type: "question", id: "native-q", questions: [question] });
  manager.active!.process!.answerQuestion = () => {
    throw Object.assign(new Error("Ended"), {
      code: "AGENT_QUESTION_INACTIVE",
    });
  };
  expect(() =>
    manager.answerQuestion(pendingQuestion().details!.question.id, {
      answers: { q: ["Chart"] },
    }),
  ).toThrow();
  expect(pendingQuestion().details!.question.status).not.toBe("answered");
  manager.active!.process!.answerQuestion = () => {};
});
it("marks a sending receipt unconfirmed after a server restart", async () => {
  const turn = await start();
  const done = manager.active!.completion;
  finish();
  await done;
  store.message(chatId, turn.id, "user", "Pending input", {
    steer: { requestId: randomUUID(), status: "sending", identity: "fixture" },
  });
  const restarted = new AgentManager(
    store,
    new WorkspaceOperations(store, async () => {}),
    {} as AgentToolServices,
    () => "http://127.0.0.1",
  );
  expect(
    store.conversation(chatId).messages.at(-1)?.details?.steer,
  ).toMatchObject({
    status: "failed",
    code: "AGENT_STEER_UNCONFIRMED",
    retryable: false,
  });
  await restarted.close();
});
