import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app";
import { startAgentTurn } from "../src/server/agents/adapter";
import type { AgentConversation, AgentPermissionMode } from "../src/shared/agents";
import type { AgentWorkSnapshot } from "../src/shared/agent-work";
import type { Board } from "../src/shared/types";

// Keep real chat sessions, worker scopes, MCP authentication and project files.
// Only the external model process is replaced.
vi.mock("../src/server/agents/adapter", async (original) => ({
  ...(await original<typeof import("../src/server/agents/adapter")>()),
  startAgentTurn: vi.fn(),
}));

let root: string;
let app: Awaited<ReturnType<typeof buildApp>>;
afterEach(async () => {
  await app?.close();
  vi.unstubAllEnvs();
  vi.mocked(startAgentTurn).mockReset();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function open(provider: "claude" | "codex" = "claude", firstMode: AgentPermissionMode = "manual") {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-parallel-board-")));
  const projectRoot = join(root, "project");
  mkdirSync(projectRoot);
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  const host = "127.0.0.1:5178";
  const origin = `http://${host}`;
  app = await buildApp({
    projectRoot,
    dataDir: join(projectRoot, ".miracle"),
    appOrigin: origin,
    serveStatic: false,
  });
  const session = await app.inject({ url: "/api/session", headers: { host } });
  const headers = {
    host,
    origin,
    cookie: String(session.headers["set-cookie"]).split(";")[0],
    "x-csrf-token": session.json().csrfToken,
    "x-miracle-workspace": session.json().workspaceId,
    "x-miracle-instance": session.json().instanceId,
  };
  async function api<T = { id: string }>(
    method: "POST" | "GET" | "PATCH" | "PUT",
    url: string,
    payload?: Record<string, unknown>,
    status = 200,
  ) {
    const response = await app.inject({ method, url, headers, payload });
    expect(response.statusCode, response.body).toBe(status);
    return response.json<T>();
  }
  const board = await api<Board>(
    "POST",
    "/api/boards",
    {
      name: "Team board",
      document: {
        schemaVersion: 1,
        nodes: ["a", "b", "c"].map((id, i) => ({
          id,
          type: "artifact",
          position: { x: i * 400, y: 0 },
          data: { kind: "note", title: id, text: "initial" },
        })),
        edges: [],
      },
    },
    201,
  );
  const url = `/api/boards/${board.id}`;
  const read = () => api<Board>("GET", url);
  const locks = async () => (await api<AgentWorkSnapshot>("GET", "/api/agent-work")).locks;
  const save = (base: Board, changes: Record<string, string>, status = 200) =>
    api<Board | { code: string }>(
      "PATCH",
      url,
      {
        baseRevision: base.revision,
        mutationId: randomUUID(),
        document: {
          ...base.document,
          nodes: base.document.nodes.map((node) =>
            node.id in changes ? { ...node, data: { ...node.data, text: changes[node.id] } } : node,
          ),
        },
      },
      status,
    );
  const profile = await api(
    "POST",
    "/api/agent-profiles",
    {
      name: "Parallel editors",
      provider,
      command: provider,
    },
    201,
  );
  const replies: ReturnType<typeof vi.fn>[] = [];
  const turns = vi.mocked(startAgentTurn).mockImplementation(({ onReady }) => {
    let finish!: () => void;
    const completion = new Promise<{ sessionId?: string }>((resolve) => {
      finish = () => resolve({});
    });
    const respond = vi.fn();
    replies.push(respond);
    onReady?.();
    return { completion, cancel: async () => finish(), respond };
  });
  function client(index: number) {
    const { mcp } = turns.mock.calls[index][0];
    const rpc = async (method: string, params?: object) => {
      const response = await app.inject({
        method: "POST",
        url: new URL(mcp.url).pathname,
        headers: { host, authorization: `Bearer ${mcp.token}` },
        payload: {
          jsonrpc: "2.0",
          id: randomUUID(),
          method,
          params,
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().result;
    };
    return {
      async tools() {
        const { tools } = await rpc("tools/list");
        return tools.map((tool: { name: string }) => tool.name);
      },
      async call(name: string, args: object, failure?: string) {
        const result = await rpc("tools/call", { name, arguments: args });
        const body = JSON.parse(result.content[0].text);
        expect(result.isError, result.content[0].text).toBe(Boolean(failure));
        if (failure) expect(body.code).toBe(failure);
        return body;
      },
    };
  }
  async function start(title: string, permissionMode: AgentPermissionMode) {
    const chat = await api("POST", "/api/chats", { profileId: profile.id, title, permissionMode }, 201);
    const index = turns.mock.calls.length;
    const turn = await api(
      "POST",
      `/api/chats/${chat.id}/messages`,
      {
        content: "Edit one card",
        context: { boardId: board.id },
        clientRequestId: randomUUID(),
      },
      202,
    );
    await vi.waitFor(() => expect(turns).toHaveBeenCalledTimes(index + 1));
    expect(turns.mock.calls[index][0].permissionMode).toBe(permissionMode);
    return {
      chatId: chat.id,
      chatTitle: title,
      permissionMode,
      ...client(index),
      cancel: () => api("POST", `/api/agent-turns/${turn.id}/cancel`),
    };
  }
  const target = (id: string) => ({
    kind: "board-node",
    boardId: board.id,
    id,
  });
  const patch = (base: Board, id: string, text: string) => ({
    id: board.id,
    baseRevision: base.revision,
    mutationId: randomUUID(),
    operations: [{ type: "update_node", id, patch: { data: { text } } }],
  });
  const a = await start("Planning", firstMode);
  const b = await start("Analysis", "auto");
  const delegate = async (parent: typeof a, nodeId: string, proposalOnly = false) => {
    const index = turns.mock.calls.length;
    const task = await parent.call("delegate_board_task", {
      id: board.id,
      nodeIds: [nodeId],
      name: `Writer ${nodeId}`,
      task: "Edit one card",
      mutationId: randomUUID(),
      ...(proposalOnly && { proposalOnly: true }),
    });
    expect(task.status).toBe("running");
    expect(task.proposalOnly ?? false).toBe(proposalOnly);
    expect(turns).toHaveBeenCalledTimes(index + 1);
    const [adapter] = turns.mock.calls[index];
    expect(adapter.provider).toBe(provider);
    expect(adapter.permissionMode).toBe(parent.permissionMode);
    expect(adapter.workerMode).toBe(proposalOnly ? "read" : "edit");
    return {
      identity: { id: task.id, name: `Writer ${nodeId}` },
      ...client(index),
      respond: replies[index],
      requestApproval(id: string) {
        adapter.onEvent({
          type: "approval",
          id,
          message: "Allow this Miracle edit?",
          details: { method: "mcpServer/elicitation/request", serverName: "miracle" },
        });
      },
      status: () => parent.call("board_task_status", { taskId: task.id }),
      cancel: () => parent.call("cancel_board_task", { taskId: task.id }),
    };
  };
  return { a, b, board, read, save, locks, target, patch, delegate, api };
}

const locked = "ENTITY_AGENT_LOCKED";

it("merges user and two chat edits from the same revision, protecting only the claimed cards", async () => {
  const { a, b, board, read, save, locks, target, patch, api } = await open();
  await a.call("begin_entity_work", { entities: [target("a")] });
  await b.call("begin_entity_work", { entities: [target("a")] }, locked);
  await Promise.all([
    a.call("board_patch", patch(board, "a", "first chat")),
    b.call("board_patch", patch(board, "b", "second chat")),
  ]);
  // The user's complete document is stale and still has the old text of both
  // locked cards. Only the user's own edit to c should be applied.
  await save(board, { c: "user" });
  const merged = await read();
  expect(merged.revision).toBe(board.revision + 3);
  expect(merged.document.nodes.map((n) => n.data.text)).toEqual([
    "first chat",
    "second chat",
    "user",
  ]);
  // A stale agent edit hits the user's newer text. Its implicit reservation
  // must roll back together with the rejected patch.
  await a.call("board_patch", patch(board, "c", "stale agent"), "REVISION_CONFLICT");
  const held = await locks();
  expect(held).toHaveLength(2);
  expect(held).toContainEqual(expect.objectContaining({ chatId: a.chatId, target: target("a") }));
  expect(held).toContainEqual(expect.objectContaining({ chatId: b.chatId, target: target("b") }));
  await b.call("board_patch", patch(merged, "a", "cross-chat"), locked);
  expect(await save(merged, { a: "blocked", c: "partial write" }, 423)).toMatchObject({
    code: locked,
  });

  // The project file contains all three edits. The raw file API
  // must not bypass the card locks by replacing that file wholesale.
  const { path } = await api<{ path: string }>("GET", `/api/project/document-path?id=${board.id}`);
  const fileUrl = `/api/project/file?path=${encodeURIComponent(path)}`;
  const file = await api<{ revision: string; content: string }>("GET", fileUrl);
  expect(JSON.parse(file.content).nodes).toEqual(merged.document.nodes);
  expect(
    await api(
      "PUT",
      fileUrl,
      {
        baseRevision: file.revision,
        content: JSON.stringify(board.document),
      },
      423,
    ),
  ).toMatchObject({ code: locked });
  await b.call("begin_entity_work", { entities: [{ kind: "file", id: path }] }, locked);
  expect(await read()).toEqual(merged);

  await a.cancel();
  expect(await locks()).toMatchObject([{ chatId: b.chatId, target: target("b") }]);
  expect(await save(board, { a: "stale" }, 409)).toMatchObject({
    code: "REVISION_CONFLICT",
  });
  await save(merged, { a: "user after release" });
  await b.cancel();
  expect(await locks()).toEqual([]);
  expect((await read()).document.nodes.map((n) => n.data.text)).toEqual([
    "user after release",
    "second chat",
    "user",
  ]);
});

it.each(["claude", "codex"] as const)(
  "admits a delegated %s writer to its parent chat's card without granting another chat or the user access",
  async (provider) => {
    const { a, b, board, read, save, locks, target, patch, delegate } = await open(provider);
    await a.call("begin_entity_work", { entities: [target("a")] });
    const worker = await delegate(a, "a");
    const peer = await delegate(b, "b");
    expect(await worker.tools()).toContain("call_tool");
    await worker.call("call_tool", { name: "board_patch", arguments: patch(board, "a", "child") });
    expect(await worker.status()).toMatchObject({ confirmedEdits: 1 });
    const updated = await read();
    expect(updated.document.nodes[0].data.text).toBe("child");
    await worker.call("board_patch", patch(updated, "c", "out of scope"), "AGENT_WORK_SCOPE");
    await a.call("board_patch", patch(board, "a", "stale parent"), "REVISION_CONFLICT");
    await a.call("board_patch", patch(updated, "a", "private parent text"));
    await peer.call("board_patch", patch(updated, "b", "peer"));
    const shared = await read();
    expect(shared.document.nodes.map((n) => n.data.text)).toEqual([
      "private parent text",
      "peer",
      "initial",
    ]);

    // Both workers are live. An unrelated third reservation, private card
    // contents and internal turn/claim fields must stay out of MCP receipts.
    await b.call("begin_entity_work", { entities: [target("c")] });
    const left = { chatId: a.chatId, chatTitle: a.chatTitle, worker: worker.identity };
    const right = { chatId: b.chatId, chatTitle: b.chatTitle, worker: peer.identity };
    for (const chat of [a, b]) {
      const result = await chat.call("inspect_entity_work", {
        entities: [target("a"), target("b")],
      });
      expect(result).toEqual({
        offset: 0,
        nextOffset: null,
        total: 2,
        items: expect.arrayContaining([
          { target: target("a"), own: chat === a, ...left },
          { target: target("b"), own: chat === b, ...right },
        ]),
      });
      expect(result.items).toHaveLength(2);
    }
    const refused = await b.call("board_patch", patch(shared, "a", "cross-chat"), locked);
    expect(refused).toEqual({
      error: expect.any(String),
      code: locked,
      target: target("a"),
      lockedBy: left,
    });
    expect(refused.error).not.toContain("private parent text");
    expect(await save(shared, { a: "blocked" }, 423)).toMatchObject({
      code: locked,
    });
    await worker.cancel();
    expect(await locks()).toContainEqual(
      expect.objectContaining({ chatId: a.chatId, target: target("a") }),
    );
    await b.call("begin_entity_work", { entities: [target("a")] }, locked);
    await a.cancel();
    await b.call("board_patch", patch(shared, "a", "released"));
    expect((await read()).document.nodes[0].data.text).toBe("released");
  },
);

it.each(["claude", "codex"] as const)(
  "keeps explicit %s proposals read-only even with full chat access",
  async (provider) => {
    const { a, board, read, locks, patch, delegate } = await open(provider, "full");
    const reviewer = await delegate(a, "a", true);
    expect(await reviewer.tools()).not.toContain("call_tool");
    const result = await reviewer.call("read_tool", {
      name: "read_board_items",
      arguments: { id: board.id, nodeIds: ["a"] },
    });
    expect(result.revision).toBe(board.revision);
    const args = patch(board, "a", "read-only");
    await reviewer.call("board_patch", args, "AGENT_WORK_SCOPE");
    await reviewer.call("call_tool", { name: "board_patch", arguments: args }, "TOOL_NOT_FOUND");
    expect(await locks()).toEqual([]);
    expect(await read()).toEqual(board);
  },
);

it("routes Codex edit approvals and denials to the worker in the correct parent chat", async () => {
  const { a, b, board, read, patch, delegate, api } = await open("codex");
  const manual = await delegate(a, "a");
  const automatic = await delegate(b, "b");
  await api("PATCH", `/api/chats/${b.chatId}`, { permissionMode: "full" }, 409);
  const approvals = async (chatId: string) => {
    const history = await api<AgentConversation>("GET", `/api/chats/${chatId}`);
    return history.messages
      .filter((message) => message.role === "approval")
      .map((message) => message.details!);
  };

  // Two independent Codex processes can issue the same native request ID.
  manual.requestApproval("1");
  automatic.requestApproval("1");
  expect(manual.respond).not.toHaveBeenCalled();
  expect(automatic.respond).not.toHaveBeenCalled();
  const [requested] = await approvals(b.chatId);
  expect(requested).toMatchObject({ worker: automatic.identity, approvalId: expect.any(String) });
  await api("POST", `/api/agent-approvals/${requested.approvalId}`, { decision: "allow" });
  expect(manual.respond).not.toHaveBeenCalled();
  expect(automatic.respond).toHaveBeenCalledExactlyOnceWith("1", "allow");
  expect(await approvals(b.chatId)).toMatchObject([
    { worker: automatic.identity, resolved: true, decision: "allow" },
  ]);
  const pending = await approvals(a.chatId);
  expect(pending).toMatchObject([{ worker: manual.identity, approvalId: expect.any(String) }]);
  expect(await manual.status()).toMatchObject({ status: "waiting" });
  const deniedURL = `/api/agent-approvals/${pending[0].approvalId}`;
  await api("POST", deniedURL, { decision: "deny" });
  expect(manual.respond).toHaveBeenCalledExactlyOnceWith("1", "deny");
  await api("POST", deniedURL, { decision: "allow" }, 409);
  expect(await read()).toEqual(board);

  manual.requestApproval("2");
  const [denied, retry] = await approvals(a.chatId);
  expect(denied).toMatchObject({ resolved: true, decision: "deny" });
  expect(retry.approvalId).not.toBe(denied.approvalId);
  await api("POST", `/api/agent-approvals/${retry.approvalId}`, { decision: "allow" });
  expect(manual.respond.mock.calls).toEqual([
    ["1", "deny"],
    ["2", "allow"],
  ]);
  expect(automatic.respond).toHaveBeenCalledTimes(1);
  expect(await manual.status()).toMatchObject({ status: "running" });
  await manual.call("call_tool", { name: "board_patch", arguments: patch(board, "a", "approved") });
  await automatic.call("call_tool", {
    name: "board_patch",
    arguments: patch(board, "b", "automatic"),
  });
  await automatic.call("board_patch", patch(board, "c", "outside"), "AGENT_WORK_SCOPE");
  expect((await read()).document.nodes.map((n) => n.data.text)).toEqual([
    "approved",
    "automatic",
    "initial",
  ]);
});
