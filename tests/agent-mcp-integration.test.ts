import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fixtureGit } from "./helpers/fixture-git";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEventFrames } from "../src/client/agents/events";
import * as ssh from "../src/server/jupyter-ssh.js";
import { buildApp } from "../src/server/app.js";
import { exportRowsFile } from "../src/server/query-export.js";
import { miracleTools } from "../src/server/agents/tools.js";
import { LiveAgentSessions } from "../src/server/agents/live-sessions.js";
import type { ActiveAgent } from "../src/server/agents/manager.js";
import type { AgentConversation } from "../src/shared/agents.js";
import { boardDocumentSchema } from "../src/shared/board-schema.js";
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb.js";
import { formatSql } from "../src/shared/sql-format/index.js";
import { createServer, type ServerResponse } from "node:http";
import { version } from "../package.json";

const cleanup: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  vi.unstubAllEnvs();
});
async function until<T>(
  read: () => Promise<T> | T,
  done: (value: T) => boolean,
) {
  const deadline = Date.now() + 8000;
  let last: T;
  do {
    last = await read();
    if (done(last)) return last;
    await new Promise((r) => setTimeout(r, 20));
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${JSON.stringify(last!)}`);
}
async function open() {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "miracle-mcp-integration-")),
  );
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const control = join(root, "fixture-control");
  mkdirSync(control);
  const project = join(root, "project with spaces");
  mkdirSync(project);
  writeFileSync(join(project, "project-data.txt"), "project local fact");
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  let origin = "http://127.0.0.1:3001";
  const app = await buildApp({
    dataDir: join(project, ".miracle"),
    projectRoot: project,
    appOrigin: origin,
    runtimeOrigin: () => origin,
    serveStatic: false,
  });
  cleanup.push(() => app.close());
  origin = await app.listen({ port: 0, host: "127.0.0.1" });
  const sessionResponse = await fetch(`${origin}/api/session`);
  const session = (await sessionResponse.json()) as any;
  const headers = {
    cookie: sessionResponse.headers.get("set-cookie")!.split(";")[0]!,
    origin,
    "content-type": "application/json",
    "x-csrf-token": session.csrfToken,
    "x-miracle-workspace": session.workspaceId,
    "x-miracle-instance": session.instanceId,
  };
  const request = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(origin + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    expect(response.ok, JSON.stringify(data)).toBe(true);
    return data as any;
  };
  // Negative HTTP tests need a real turn capability. Observe it on the
  // server only. The child process gets the private stdio bridge instead.
  const take = vi.spyOn(LiveAgentSessions.prototype, "take");
  cleanup.push(() => { take.mockRestore(); });
  const start = async (
    workflow = false,
    fixture = "miracle-mcp-agent.mjs",
    colorContext?: ActiveAgent["colorContext"],
  ) => {
    const command = `FIXTURE_CONTROL='${control}' FIXTURE_WORKFLOW=${workflow ? 1 : 0} '${process.execPath}' '${resolve("tests/fixtures/agents", fixture)}'`;
    const profile = await request("POST", "/api/agent-profiles", {
      name: "MCP integration",
      provider: "claude",
      command,
    });
    const chat = await request("POST", "/api/chats", { profileId: profile.id });
    const turn = await request("POST", `/api/chats/${chat.id}/messages`, {
      content: "Use the project file, SQL and board",
      context: {},
      colorContext,
      clientRequestId: randomUUID(),
    });
    const capabilityFile =
      fixture === "board-worker.mjs" ? "root.json" : "capability.json";
    const failure = join(control, "failure.txt");
    await until(() => existsSync(join(control, capabilityFile)) || existsSync(failure), Boolean);
    if (existsSync(failure)) throw new Error(readFileSync(failure, "utf8"));
    const mcpTarget = take.mock.calls.find(([id]) => id === chat.id)?.[1].mcp;
    if (!mcpTarget) throw new Error("Missing MCP session for active chat");
    const receipt = readFileSync(join(control, capabilityFile), "utf8");
    expect(receipt.includes(mcpTarget.token)).toBe(false);
    if (fixture === "miracle-mcp-agent.mjs") {
      expect(JSON.parse(receipt)).toMatchObject({
        transport: "stdio",
        initialized: { serverInfo: { name: "miracle", version } },
        toolNames: expect.arrayContaining(["search_tools", "read_tool", "call_tool"]),
      });
    }
    const capability = { endpoint: mcpTarget.url, token: mcpTarget.token };
    let sequence = 0;
    const rpc = (method: string, params = {}, extraHeaders = {}) =>
      fetch(capability.endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${capability.token}`,
          ...extraHeaders,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: ++sequence,
          method,
          params,
        }),
      });
    const mcpResponse = (name: string, args = {}, extraHeaders = {}) =>
      rpc("tools/call", { name, arguments: args }, extraHeaders);
    const mcp = async (name: string, args = {}) => {
      const response = await mcpResponse(name, args);
      expect(response.status).toBe(200);
      const body = (await response.json()) as any;
      const value = JSON.parse(body.result.content[0].text);
      expect(body.result.isError, JSON.stringify(value)).toBe(false);
      return value;
    };
    const waitResult = async () => {
      await until(
        () =>
          existsSync(join(control, "result.json")) ||
          existsSync(join(control, "failure.txt")),
        Boolean,
      );
      if (existsSync(join(control, "failure.txt")))
        throw new Error(readFileSync(join(control, "failure.txt"), "utf8"));
      return JSON.parse(readFileSync(join(control, "result.json"), "utf8"));
    };
    return { profile, chat, turn, capability, rpc, mcpResponse, mcp, waitResult };
  };
  const release = () => writeFileSync(join(control, "release"), "");
  return {
    app,
    project,
    control,
    origin,
    headers,
    session,
    request,
    start,
    release,
  };
}
async function addEngine(
  s: Awaited<ReturnType<typeof open>>,
  respond?: (sql: string, response: ServerResponse) => boolean,
) {
  const executedSql: string[] = [];
  const server = createServer(async (req, res) => {
    let sql = "";
    for await (const part of req) sql += part;
    executedSql.push(sql);
    if (respond?.(sql, res)) return;
    const compact = (names: string[], types: string[], rows: unknown[][]) =>
      res.end(
        [names, types, ...rows].map((v) => JSON.stringify(v)).join("\n") + "\n",
      );
    if (sql.startsWith("KILL")) return res.end("");
    if (sql.includes("sleepEachRow")) {
      setTimeout(() => compact(["n"], ["UInt8"], [[1]]), 1500).unref();
      return;
    }
    if (sql.includes("system.columns"))
      return compact(
        ["table", "name", "type", "position"],
        ["String", "String", "String", "UInt64"],
        [["sales", "customer_id", "UInt64", 1]],
      );
    if (sql.includes("toUInt64"))
      return compact(
        ["exact", "n"],
        ["UInt64", "UInt8"],
        [["9007199254740993", 1]],
      );
    if (sql.includes("chart-controls"))
      return compact(
        ["month", "revenue", "region"],
        ["String", "Float64", "String"],
        [
          ["Jan", 10, "North"],
          ["Jan", 20, "South"],
        ],
      );
    return compact(["n"], ["UInt8"], [[1]]);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve())),
    );
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture address");
  const engine = { url: `http://127.0.0.1:${address.port}` };
  const connection = await s.request("POST", "/api/connections", {
    name: "Test ClickHouse",
    engine: "clickhouse",
    url: engine.url,
    username: "local_reader",
    password: "source-secret-never-in-context",
    database: "demo",
  });
  return { connection, executedSql };
}

it("discovers guides bundled with the running Miracle version from MCP initialize", async () => {
  const s = await open();
  const agent = await s.start();
  try {
    const protocolVersion = "2025-11-25";
    const response = await agent.rpc("initialize", { protocolVersion });
    const { result } = await response.json();
    expect(result.protocolVersion).toBe(protocolVersion);
    expect(result.serverInfo).toEqual({ name: "miracle", version });
    expect(result.instructions).toContain('search_tools({query:"guides"})');
    expect(result.instructions).toContain("read_tool");
    const { items } = await agent.mcp("search_tools", { query: "guides" });
    expect(items.length).toBeGreaterThan(0);
    for (const { name, via } of items) {
      expect(via).toBe("read_tool");
      const index = await agent.mcp(via, { name, arguments: {} });
      expect(index.miracleVersion).toBe(version);
      expect(index.sections.length).toBeGreaterThan(0);
    }
  } finally {
    s.release();
  }
});

it("discovers authorized notebook actions while keeping SSH setup in the browser", async () => {
  const s = await open();
  const agent = await s.start();
  try {
    const response = await fetch(agent.capability.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + agent.capability.token,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const exposed = (await response.json()).result.tools;
    expect(exposed.map((t: any) => t.name)).toEqual([
      "search_tools",
      "read_tool",
      "call_tool",
      "permission_prompt",
    ]);
    const schema = (query: string) =>
      agent.mcp("search_tools", { query, schema: true });
    for (const [name, readOnly] of [
      ["get_object_link", true],
      ["jupyter_list_connections", true],
      ["jupyter_list_files", true],
      ["jupyter_read_notebook", true],
      ["jupyter_create_notebook", false],
      ["jupyter_rename_notebook", false],
      ["jupyter_edit_cell", false],
      ["jupyter_manage_cell", false],
      ["jupyter_append_cells", false],
      ["jupyter_export_result", false],
      ["jupyter_run_notebook", false],
      ["jupyter_run_cell", false],
      ["jupyter_execution_status", true],
      ["jupyter_complete", false],
      ["jupyter_close_kernel", false],
      ["jupyter_interrupt_kernel", false],
      ["jupyter_restart_kernel", false],
      ["jupyter_pin_output", false],
    ] as const) {
      const item = await schema(name);
      expect(item?.annotations.readOnlyHint, name).toBe(readOnly);
      expect(JSON.stringify(item!.inputSchema)).not.toMatch(
        /sshHost|baseUrl|password|token/i,
      );
    }
    for (const [name, destructive] of [
      ["board_patch", true],
      ["edit_editor", true],
      ["save_query", true],
      ["run_query", true],
      ["export_query_file", true],
      ["jupyter_manage_cell", true],
      ["jupyter_rename_notebook", true],
      ["create_board", false],
      ["jupyter_create_notebook", false],
      ["jupyter_pin_output", false],
    ] as const) {
      expect((await schema(name)).annotations.destructiveHint, name).toBe(
        destructive,
      );
    }
    const list = await agent.mcp("read_tool", {
      name: "jupyter_list_connections",
    });
    for (const [name, action] of [
      ["read_tool", "create_board"],
      ["call_tool", "permission_prompt"],
      ["call_tool", "read_tool"],
    ]) {
      const res = await agent.mcpResponse(name, {
        name: action,
        arguments: {},
      });
      expect((await res.json()).result.isError).toBe(true);
    }
    expect(list.connections).toEqual([]);
    const ref = await agent.mcp("get_object_link", {
      label: "Project data",
      target: { kind: "file", path: "project-data.txt", line: 1 },
    });
    expect(ref.markdown).toBe("[Project data](miracle://object?kind=file&path=project-data.txt&line=1)");
  } finally {
    s.release();
  }
});

it("keeps the notebook locked for peers after end_entity_work and disconnect", async () => {
  const s = await open();
  const path = "reports/book.ipynb";
  const previousPath = "reports/draft.ipynb";
  const model = {
    type: "notebook",
    path: previousPath,
    name: "draft.ipynb",
    writable: true,
    last_modified: "t1",
    content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] },
  };
  const tunnel = vi.spyOn(ssh, "openJupyterTunnel").mockResolvedValue({
    serverKey: "test-server",
    close: async () => {},
    channels: vi.fn(),
    download: vi.fn(),
    json: async (target, method, body) => {
      if (target === "api/kernelspecs") return { kernelspecs: {} };
      if (!target.startsWith("api/contents/" + model.path)) throw Error(target);
      if (method === "PATCH") {
        model.path = (body as { path: string }).path;
        model.name = model.path.split("/").at(-1)!;
      }
      if (method === "PUT") {
        model.content = (body as typeof model).content;
        model.last_modified = "t2";
      }
      return structuredClone(model);
    },
  });
  try {
    const profile = await s.request("POST", "/api/jupyter/profiles", {
      name: "Team notebook",
      sshHost: "test",
      baseUrl: "https://jupyter.example",
    });
    const connect = () =>
      s.request("POST", "/api/jupyter/profiles/" + profile.id + "/connect", {});
    const { id, fileScope, profileScope } = await connect();
    const peer = await connect();
    expect(fileScope).toMatch(/^[a-f0-9]{64}$/);
    expect(peer.fileScope).toBe(fileScope);
    expect(profileScope).toMatch(/^[a-f0-9-]{36}$/);
    expect(peer.profileScope).toBe(profileScope);
    // The test transport has the same physical endpoint but a separate Jupyter identity.
    const other = await s.request("POST", "/api/jupyter/connections", {
      sshHost: "test",
      baseUrl: "https://jupyter.example",
      token: "second-user",
    });
    expect(other.fileScope).not.toBe(fileScope);
    expect(other.profileScope).toBeUndefined();
    const renamed = await s.request("PATCH", "/api/jupyter/connections/" + peer.id + "/contents", {
      path: previousPath, name: "book.ipynb", expectedLastModified: "t1",
    });
    expect(renamed).toEqual({ path, name: "book.ipynb", previousPath, previousLastModified: "t1", lastModified: "t1" });
    const target = { kind: "notebook", connectionId: id, id: path };
    const agent = await s.start();
    const link = await agent.mcp("get_object_link", {
      label: "Notebook", target: { kind: "notebook", connectionId: id, path },
    });
    expect(link.markdown).toContain("profileScope=" + profileScope);
    const receipt = await agent.mcp("jupyter_edit_cell", {
      connectionId: id,
      path,
      source: "print(2)",
      cellIndex: 0,
      expectedLastModified: "t1",
      mutationId: randomUUID(),
    });
    expect(receipt).toMatchObject({ lastModified: "t2" });
    expect((await s.request("GET", "/api/agent-work")).locks).toContainEqual(
      expect.objectContaining({ target, turnId: agent.turn.id }),
    );
    const changes = new Set<string>();
    const renames = new Set<string>();
    const controller = new AbortController();
    try {
      const events = await fetch(s.origin + "/api/events", {
        headers: s.headers,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
      });
      const decoder = new TextDecoder();
      const reader = events.body!.getReader();
      let buffer = "",
        cursor = 0;
      while (changes.size < 2) {
        const part = await reader.read();
        if (part.done)
          throw Error("Event stream ended before both notebook updates");
        const frames = parseEventFrames(
          buffer + decoder.decode(part.value, { stream: true }),
          cursor,
        );
        buffer = frames.rest;
        cursor = frames.cursor;
        for (const event of frames.events) {
          if (event.type !== "jupyter.changed" || !event.entityId) continue;
          if ("previousPath" in (event.data as object)) {
            expect(event.data).toEqual(renamed);
            renames.add(event.entityId);
          } else changes.add(event.entityId);
        }
      }
    } finally {
      controller.abort();
    }
    expect(changes).toEqual(new Set([id, peer.id]));
    expect(renames).toEqual(new Set([id, peer.id]));
    const late = await connect();
    const snapshot = await s.request("GET", "/api/agent-work");
    for (const connectionId of [peer.id, late.id])
      expect(snapshot.locks).toContainEqual(
        expect.objectContaining({ target: { ...target, connectionId } }),
      );
    const save = (connectionId = id) =>
      fetch(
        s.origin + "/api/jupyter/connections/" + connectionId + "/contents",
        {
          method: "PUT",
          headers: s.headers,
          body: JSON.stringify({
            path,
            content: model.content,
            expectedLastModified: "t1",
          }),
        },
      );
    expect((await save()).status).toBe(423);
    expect((await save(peer.id)).status).toBe(423);
    expect((await save(other.id)).status).toBe(409);
    const rename = (source: string, name: string) => fetch(
      s.origin + "/api/jupyter/connections/" + peer.id + "/contents",
      {
        method: "PATCH", headers: s.headers,
        body: JSON.stringify({ path: source, name, expectedLastModified: "t2" }),
      },
    );
    expect((await rename(path, "new.ipynb")).status).toBe(423);
    expect((await rename("reports/other.ipynb", "book.ipynb")).status).toBe(423);
    await s.request("DELETE", "/api/jupyter/connections/" + late.id, {});
    expect((await save(peer.id)).status).toBe(423);
    await agent.mcp("end_entity_work", { entities: [target] });
    expect((await save()).status).toBe(423);
    await agent.mcp("begin_entity_work", { entities: [target] });
    await s.request("DELETE", "/api/jupyter/connections/" + id, {});
    expect((await save(peer.id)).status).toBe(423);
    s.release();
    await until(() => s.request("GET", `/api/chats/${agent.chat.id}`), (chat: any) => chat.turns[0].status === "completed");
    expect((await save(peer.id)).status).toBe(409);
    expect((await s.request("GET", "/api/agent-work")).locks).toEqual([]);
  } finally {
    s.release();
    tunnel.mockRestore();
  }
});

it("guards the claimed cell across connection aliases while allowing unrelated writes", async () => {
  const s = await open();
  const path = "stats.ipynb";
  const cell = (id: string) => ({ id, source: id, cell_type: "markdown", metadata: {} });
  let version = 1;
  const putStarted = Promise.withResolvers<void>();
  const putResume = Promise.withResolvers<void>();
  let delayPut = false;
  const model = {
    type: "notebook", path, name: path, writable: true, last_modified: "t1",
    content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [cell("first"), cell("second")] },
  };
  const tunnel = vi.spyOn(ssh, "openJupyterTunnel").mockResolvedValue({
    serverKey: "cell-test", close: async () => {}, channels: vi.fn(), download: vi.fn(),
    json: async (target, method, body) => {
      if (target === "api/kernelspecs") return { kernelspecs: {} };
      if (!target.startsWith("api/contents/" + path)) throw Error(target);
      if (method === "PUT") {
        if (delayPut) {
          putStarted.resolve();
          await putResume.promise;
        }
        model.content = (body as typeof model).content;
        model.last_modified = "t" + ++version;
      }
      return structuredClone(model);
    },
  });
  try {
    const connect = () => s.request("POST", "/api/jupyter/connections", { sshHost: "test", baseUrl: "https://jupyter.example" });
    const { id: connectionId } = await connect();
    const ref = { connectionId, path };
    const target = { kind: "notebook-cell", ...ref, id: "second" };
    const agent = await s.start();
    const missing = await agent.mcpResponse("begin_entity_work", { entities: [{ ...target, id: "missing" }] });
    expect((await missing.json()).result.isError).toBe(true);
    expect((await s.request("GET", "/api/agent-work")).locks).toEqual([]);
    const peer = await connect();
    const endpoint = s.origin + "/api/jupyter/connections/" + peer.id + "/contents";
    const save = async (cells: typeof model.content.cells) => (await fetch(endpoint, {
      method: "PUT", headers: s.headers,
      body: JSON.stringify({ path, content: { ...model.content, cells }, expectedLastModified: model.last_modified }),
    })).status;
    delayPut = true;
    const pending = save([cell("first"), cell("second")]);
    await putStarted.promise;
    const claim = await agent.mcpResponse("begin_entity_work", { entities: [target] });
    const failure = (await claim.json()).result;
    expect(failure.isError).toBe(true);
    expect(JSON.parse(failure.content[0].text)).toMatchObject({ code: "NOTEBOOK_WRITE_PENDING" });
    putResume.resolve();
    expect(await pending).toBe(200);
    await agent.mcp("begin_entity_work", { entities: [target] });
    expect((await s.request("GET", "/api/agent-work")).locks.map((item: any) => item.target))
      .toEqual([target, { ...target, connectionId: peer.id }]);
    expect(await save([cell("first"), { ...cell("second"), source: "overwrite" }])).toBe(423);
    expect(await save([cell("second"), cell("first")])).toBe(423);
    expect(await save([cell("first")])).toBe(423);
    expect(await save([cell("first"), cell("second"), cell("second")])).toBe(423);
    expect(await save([{ ...cell("first"), source: "browser" }, cell("second")])).toBe(200);
    const read = await agent.mcp("jupyter_read_notebook", { ...ref, cellId: "second" });
    const edited = await agent.mcp("jupyter_edit_cell", {
      ...ref, cellId: "second", expectedLastModified: read.lastModified, source: "agent", mutationId: randomUUID(),
    });
    expect(edited.cell).toMatchObject({ cellId: "second", source: "agent" });
    expect(model.content.cells.map((c) => c.source)).toEqual(["browser", "agent"]);
    expect(await save([cell("first"), { ...cell("second"), source: "agent" }])).toBe(200);
    expect(await save([cell("first")])).toBe(423);
    await agent.mcp("end_entity_work", { entities: [target] });
    expect((await s.request("GET", "/api/agent-work")).locks).toEqual([]);
    expect(await save([cell("first")])).toBe(200);
  } finally { putResume.resolve(); s.release(); tunnel.mockRestore(); }
});

it("creates and renames a named Jupyter notebook through MCP without overwriting existing files", async () => {
  const s = await open();
  const directory = "reports";
  const source = "reports/Анализ продаж.ipynb";
  const destination = "reports/Sales summary.ipynb";
  const occupied = "reports/existing.ipynb";
  const models = new Map([
    [occupied, {
      type: "notebook", path: occupied, name: "existing.ipynb",
      writable: true, last_modified: "existing-revision",
      content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] },
    }],
  ]);
  let version = 0;
  const tunnel = vi.spyOn(ssh, "openJupyterTunnel").mockResolvedValue({
    serverKey: "notebook-names",
    close: async () => {},
    channels: vi.fn(),
    download: vi.fn(),
    json: async (target, method = "GET", body) => {
      if (target === "api/kernelspecs") return { kernelspecs: {} };
      if (!target.startsWith("api/contents/")) throw Error(target);
      const path = decodeURIComponent(target.slice("api/contents/".length).split("?")[0]);
      if (path === directory && method === "GET") {
        return { type: "directory", path, content: [...models.values()] };
      }
      if (method === "POST" && path === directory) {
        const newPath = directory + "/Untitled.ipynb";
        const model = {
          type: "notebook", path: newPath, name: newPath.split("/").at(-1)!,
          writable: true, last_modified: "t" + ++version,
          content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] },
        };
        models.set(newPath, model);
        return structuredClone(model);
      }
      const model = models.get(path);
      if (!model) throw Object.assign(Error("Jupyter resource missing"), { statusCode: 404 });
      if (method === "DELETE") return models.delete(path);
      if (method === "PATCH") {
        const newPath = (body as { path: string }).path;
        if (models.has(newPath))
          throw Object.assign(Error("Jupyter destination exists"), { statusCode: 409 });
        const moved = { ...model, path: newPath, name: newPath.split("/").at(-1)!, last_modified: "t" + ++version };
        models.delete(path);
        models.set(newPath, moved);
        return structuredClone(moved);
      }
      expect(method).toBe("GET");
      return structuredClone(model);
    },
  });
  try {
    const { id: connectionId } = await s.request("POST", "/api/jupyter/connections", {
      sshHost: "test", baseUrl: "https://jupyter.example",
    });
    const agent = await s.start();
    const fail = async (tool: string, args: object) => {
      const response = await agent.mcpResponse(tool, args);
      expect(response.status).toBe(200);
      const failure = (await response.json()).result;
      expect(failure.isError, JSON.stringify(failure)).toBe(true);
      return JSON.parse(failure.content[0].text);
    };
    const createTool = "jupyter_create_notebook";
    const renameTool = "jupyter_rename_notebook";
    const create = { connectionId, path: directory, name: "Анализ продаж", mutationId: randomUUID() };
    const book = await agent.mcp(createTool, create);
    expect(book).toMatchObject({ name: "Анализ продаж.ipynb", path: source });
    expect(await agent.mcp(createTool, create)).toEqual(book);
    await fail(createTool, { ...create, mutationId: randomUUID(), name: "existing.ipynb" });
    const rename = {
      connectionId, path: source, name: "Sales summary",
      expectedLastModified: book.lastModified, mutationId: randomUUID(),
    };
    expect(await fail(renameTool, {
      ...rename, expectedLastModified: "stale", mutationId: randomUUID(),
    })).toMatchObject({ code: "REVISION_CONFLICT" });
    await fail(renameTool, { ...rename, name: "existing.ipynb", mutationId: randomUUID() });
    for (const [tool, input] of [[createTool, create], [renameTool, rename]] as const) {
      for (const name of ["", ".ipynb", "../escaped.ipynb", "sub/file.ipynb", "sub\\file.ipynb"]) {
        await fail(tool, { ...input, name, mutationId: randomUUID() });
      }
    }
    const receipt = await agent.mcp(renameTool, rename);
    expect(receipt).toMatchObject({
      path: destination, name: "Sales summary.ipynb",
      previousPath: source, previousLastModified: book.lastModified,
    });
    expect(receipt.lastModified).not.toBe(book.lastModified);
    expect(await agent.mcp(renameTool, { ...rename, name: "Sales summary.ipynb" })).toEqual(receipt);
    await fail(renameTool, { ...rename, name: "Another name" });
    const listed = await agent.mcp("jupyter_list_files", { connectionId, path: directory });
    expect(listed.entries.map((entry: { path: string }) => entry.path).sort()).toEqual([destination, occupied]);
    const existing = await agent.mcp("jupyter_read_notebook", { connectionId, path: occupied });
    expect(existing.lastModified).toBe("existing-revision");
    const unnamed = { connectionId, path: directory, mutationId: randomUUID() };
    const defaultBook = await agent.mcp(createTool, unnamed);
    expect(defaultBook).toMatchObject({ name: "Untitled.ipynb", path: "reports/Untitled.ipynb" });
    expect(await agent.mcp(createTool, unnamed)).toEqual(defaultBook);
  } finally {
    s.release();
    tunnel.mockRestore();
  }
});

// Optional remote service; like tests/jupyter-integration.ts this creates a notebook.
it.runIf(
  process.env.JUPYTER_SSH_HOST &&
    process.env.JUPYTER_BASE_URL &&
    process.env.JUPYTER_TEST_KERNEL,
)(
  "edits, executes and pins a remote DataFrame through a live MCP capability",
  async () => {
    const s = await open();
    const browser = await s.request("POST", "/api/jupyter/connections", {
      sshHost: process.env.JUPYTER_SSH_HOST,
      baseUrl: process.env.JUPYTER_BASE_URL,
      token: process.env.JUPYTER_TOKEN,
    });
    try {
      const agent = await s.start();
      const { connections } = await agent.mcp("jupyter_list_connections");
      expect(connections.map((c: { id: string }) => c.id)).toContain(
        browser.id,
      );
      const create = {
        connectionId: browser.id,
        path: "",
        mutationId: randomUUID(),
      };
      const book = await agent.mcp("jupyter_create_notebook", create);
      expect(await agent.mcp("jupyter_create_notebook", create)).toEqual(book);
      const ref = { connectionId: browser.id, path: book.path };
      const read = await agent.mcp("jupyter_read_notebook", ref);
      const cell = { ...ref, cellIndex: read.cellCount };
      const insert = {
        ...cell,
        expectedLastModified: read.lastModified,
        mutationId: randomUUID(),
        operation: { kind: "insert", cellType: "markdown", source: "# Sales" },
      };
      const inserted = await agent.mcp("jupyter_manage_cell", insert);
      expect(inserted.cell).toMatchObject({
        cellIndex: cell.cellIndex,
        cellType: "markdown",
        source: "# Sales",
      });
      expect(await agent.mcp("jupyter_manage_cell", insert)).toEqual(inserted);
      const asCode = await agent.mcp("jupyter_manage_cell", {
        ...cell,
        expectedLastModified: inserted.lastModified,
        mutationId: randomUUID(),
        operation: { kind: "changeType", cellType: "code" },
      });
      const edited = await agent.mcp("jupyter_edit_cell", {
        ...cell,
        expectedLastModified: asCode.lastModified,
        mutationId: randomUUID(),
        source:
          'import pandas as pd\nsales = pd.DataFrame({"orders":[21, 13]})\nsales',
      });
      const kernel = { ...ref, kernelName: process.env.JUPYTER_TEST_KERNEL };
      const run = {
        ...cell,
        ...kernel,
        expectedLastModified: edited.lastModified,
        mutationId: randomUUID(),
      };
      let executed = await agent.mcp("jupyter_run_cell", run);
      while (executed.status === "running" || executed.status === "queued")
        executed = await agent.mcp("jupyter_execution_status", { ...ref, mutationId: run.mutationId, waitMs: 10000 });
      expect(executed.status).toBe("ok");
      expect(executed.cell.outputs[0].mimeTypes).toContain("text/html");
      expect(await agent.mcp("jupyter_run_cell", run)).toEqual(executed);
      const code = "sales.hea";
      const names = await agent.mcp("jupyter_complete", {
        ...kernel,
        code,
        cursorPos: code.length,
      });
      expect(names.matches).toContain("head");
      const board = await agent.mcp("create_board", {
        name: "Remote analysis",
        mutationId: randomUUID(),
      });
      const pin = {
        ...cell,
        expectedLastModified: executed.lastModified,
        boardId: board.id,
        baseRevision: board.revision,
        mutationId: randomUUID(),
        x: 20,
        y: 30,
      };
      const pinned = await agent.mcp("jupyter_pin_output", pin);
      expect(await agent.mcp("jupyter_pin_output", pin)).toEqual(pinned);
      const savedBoard = await s.request("GET", "/api/boards/" + board.id);
      const document = savedBoard.document;
      expect(document.nodes).toHaveLength(1);
      const { kind, visualTable } = document.nodes[0].data;
      expect(kind).toBe("table");
      const orders = visualTable.columns.find(
        (c: { name: string }) => c.name === "orders",
      );
      expect(orders.type).toBe("number");
      expect(
        visualTable.rows.map(
          (r: { values: Record<string, number> }) => r.values[orders.id],
        ),
      ).toEqual([21, 13]);
      const remote = await s.request(
        "GET",
        "/api/jupyter/connections/" +
          browser.id +
          "/contents?path=" +
          encodeURIComponent(book.path),
      );
      expect(
        remote.content.cells[cell.cellIndex].outputs[0].data["text/html"],
      ).toContain("orders");
      const restart = { ...kernel, mutationId: randomUUID() };
      expect(await agent.mcp("jupyter_restart_kernel", restart)).toEqual({
        ok: true,
      });
      const probe = await agent.mcp("jupyter_edit_cell", {
        ...cell,
        expectedLastModified: executed.lastModified,
        mutationId: randomUUID(),
        source: "sales",
      });
      const missing = await agent.mcp("jupyter_run_cell", {
        ...run,
        expectedLastModified: probe.lastModified,
        mutationId: randomUUID(),
      });
      expect(missing.status).toBe("error");
      await agent.mcp("jupyter_close_kernel", kernel);
      await s.request("DELETE", "/api/jupyter/connections/" + browser.id, {});
      const local = await s.request("POST", "/api/visual-table/evaluate", {
        table: {
          ...visualTable,
          sort: { columnId: orders.id, direction: "asc" },
        },
        offset: 0,
        limit: 10,
      });
      expect(
        local.rows.map((r: { values: Record<string, number> }) =>
          Number(r.values[orders.id]),
        ),
      ).toEqual([13, 21]);
    } finally {
      s.release();
      await s.request("DELETE", "/api/jupyter/connections/" + browser.id, {});
    }
  },
  90000,
);

it("discovers compact board tools and aligns painted geometry through actual MCP", async () => {
  const s = await open();
  const agent = await s.start();
  const response = await fetch(agent.capability.endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${agent.capability.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "board-tools",
      method: "tools/list",
    }),
  });
  const catalog = (await response.json()) as any;
  expect(catalog.result.tools.map((tool: any) => tool.name)).toEqual([
    "search_tools",
    "read_tool",
    "call_tool",
    "permission_prompt",
  ]);
  const page = await agent.mcp("search_tools", { query: "доска" });
  expect(JSON.stringify(page)).not.toMatch(/jupyter_|run_query|read_editor/);
  expect(page.items.map((tool: any) => tool.name)).toEqual(
    expect.arrayContaining([
      "read_board_scene",
      "read_board_items",
      "board_spatial",
      "delegate_board_task",
      "board_task_status",
      "cancel_board_task",
    ]),
  );
  const ops = (
    await agent.mcp("search_tools", { query: "board_patch", schema: true })
  ).inputSchema.$defs.operation.oneOf;
  const patchSchema = ops.find(
    (op: any) => op.properties.type.const === "update_edge",
  ).properties.patch.properties;
  expect(patchSchema.bend).toBeDefined();
  expect(patchSchema.sourcePoint).toBeDefined();
  expect(patchSchema.sourceHandle).toBeDefined();
  expect(patchSchema.appearance).toBeDefined();
  const board = await s.request("POST", "/api/boards", {
    name: "Painted geometry",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          id: "arrow",
          type: "artifact",
          position: { x: 10, y: 100 },
          width: 260,
          height: 40,
          data: {
            title: "Arrow",
            kind: "shape",
            shape: { type: "line", lineEnd: "arrow" },
          },
        },
        {
          id: "card",
          type: "artifact",
          position: { x: 400, y: 100 },
          width: 100,
          height: 100,
          data: {
            title: "Card",
            kind: "note",
            text: "private-board-content".repeat(5000),
          },
        },
      ],
      edges: [],
    },
  });
  const scene = await agent.mcp("read_tool", {
    name: "read_board_scene",
    arguments: { id: board.id },
  });
  expect(JSON.stringify(scene)).not.toContain("private-board-content");
  expect(Buffer.byteLength(JSON.stringify(scene))).toBeLessThan(48 * 1024);
  expect(
    scene.items.find((item: any) => item.id === "arrow").bounds.bottom,
  ).toBeCloseTo(123.6);
  const request = {
    id: board.id,
    baseRevision: scene.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "align", nodeIds: ["arrow", "card"], action: "bottom" },
    ],
  };
  const receipt = await agent.mcp("board_spatial", request);
  expect(receipt.document).toBeUndefined();
  expect(JSON.stringify(receipt)).not.toContain("private-board-content");
  expect(await agent.mcp("board_spatial", request)).toEqual(receipt);
  const actual = await s.request("GET", `/api/boards/${board.id}`);
  expect(
    actual.document.nodes.find((node: any) => node.id === "arrow").position.y,
  ).toBeCloseTo(176.4);
  const stale = await agent.mcpResponse("board_spatial", {
    ...request,
    mutationId: randomUUID(),
  });
  const failure = (await stale.json()) as any;
  expect(failure.result.isError).toBe(true);
  expect(JSON.parse(failure.result.content[0].text).code).toBe(
    "REVISION_CONFLICT",
  );
  s.release();
});

it("reads only requested board items and acknowledges patches without copying other content", async () => {
  const s = await open();
  const agent = await s.start();
  const board = await s.request("POST", "/api/boards", {
    name: "Bounded content",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          id: "target",
          type: "artifact",
          position: { x: 0, y: 0 },
          data: { kind: "note", title: "Target", text: "edit me" },
        },
        {
          id: "other",
          type: "artifact",
          position: { x: 500, y: 0 },
          data: {
            kind: "markdown",
            title: "Other",
            text: "PRIVATE_OTHER_CONTENT".repeat(9000),
          },
        },
      ],
      edges: [],
    },
  });
  const items = await agent.mcp("read_board_items", {
    id: board.id,
    nodeIds: ["target"],
  });
  expect(items.nextOffset).toBeNull();
  expect(JSON.parse(items.jsonChunk).nodes.map((node: any) => node.id)).toEqual(
    ["target"],
  );
  expect(JSON.stringify(items)).not.toContain("PRIVATE_OTHER_CONTENT");
  const metadata = await agent.mcp("read_board", { id: board.id });
  expect(metadata).toMatchObject({
    name: "Bounded content",
    revision: items.revision,
    nodeCount: 2,
    edgeCount: 0,
  });
  expect(metadata).not.toHaveProperty("readWith");
  const request = {
    id: board.id,
    baseRevision: items.revision,
    mutationId: randomUUID(),
    operations: [
      {
        type: "update_node",
        id: "target",
        patch: { data: { text: "updated" } },
      },
    ],
  };
  const receipt = await agent.mcp("board_patch", request);
  expect(receipt).toEqual({
    compact: true,
    id: board.id,
    name: "Bounded content",
    revision: items.revision + 1,
  });
  expect(await agent.mcp("board_patch", request)).toEqual(receipt);
  const actual = await s.request("GET", `/api/boards/${board.id}`);
  expect(actual.document.nodes[0].data.text).toBe("updated");
  expect(actual.document.nodes[1].data.text).toContain("PRIVATE_OTHER_CONTENT");
  s.release();
});

it("claims and verifies two cards in two MCP gateway calls without exposing their neighbor", async () => {
  const s = await open();
  const ids = ["north", "south"];
  const board = await s.request("POST", "/api/boards", {
    name: "Sales",
    document: {
      schemaVersion: 1,
      edges: [],
      nodes: [...ids, "private"].map((id, i) => ({
        id, type: "artifact", position: { x: i * 480, y: 0 },
        data: { kind: "text", title: id, text: i === 2 ? "PRIVATE_NEIGHBOR" : id },
      })),
    },
  });
  const agent = await s.start();
  try {
    const claim = await agent.mcp("call_tool", {
      name: "begin_entity_work",
      arguments: {
        response: "items",
        entities: ids.map(id => ({ kind: "board-node", boardId: board.id, id })),
      },
    });
    expect(claim.revision).toBe(board.revision);
    expect(claim.items.nodes).toEqual(board.document.nodes.slice(0, 2));
    const edits = ["Север — 120 сделок", "Юг — 100 сделок"].map((text, i) => ({
      id: ids[i], data: { text, textStyle: { fontSize: 28, textAlign: "center" } },
    }));
    const receipt = await agent.mcp("call_tool", {
      name: "board_patch",
      arguments: {
        id: board.id, baseRevision: claim.revision, mutationId: randomUUID(), response: "items",
        operations: edits.map(({ id, data }) => ({ type: "update_node", id, patch: { data } })),
      },
    });
    const saved = await s.request("GET", `/api/boards/${board.id}`);
    expect(receipt.revision).toBe(claim.revision + 1);
    expect(saved.revision).toBe(receipt.revision);
    expect(receipt.items.nodes).toMatchObject(edits);
    expect(saved.document.nodes).toEqual([...receipt.items.nodes, board.document.nodes[2]]);
    expect(JSON.stringify([claim, receipt])).not.toContain("PRIVATE_NEIGHBOR");
  } finally {
    s.release();
  }
});

it("isolates a notebook writer, reviewer and their permission callbacks over HTTP MCP", async () => {
  const s = await open();
  const path = "review.ipynb";
  const model = {
    type: "notebook", path, name: path, writable: true, last_modified: "t1",
    content: {
      nbformat: 4, nbformat_minor: 5, metadata: {},
      cells: ["a", "b"].map(id => ({ id, source: id, cell_type: "markdown", metadata: {} })),
    },
  };
  const tunnel = vi.spyOn(ssh, "openJupyterTunnel").mockResolvedValue({
    serverKey: "notebook-worker", close: async () => {}, channels: vi.fn(), download: vi.fn(),
    json: async (target, method, body) => {
      if (target === "api/kernelspecs") return { kernelspecs: {} };
      if (!target.startsWith("api/contents/" + path)) throw Error(target);
      if (method === "PUT") {
        model.content = (body as typeof model).content;
        model.last_modified = "t2";
      }
      return structuredClone(model);
    },
  });
  try {
    const { id: connectionId } = await s.request("POST", "/api/jupyter/connections", {
      sshHost: "test", baseUrl: "https://jupyter.example",
    });
    const book = { connectionId, path };
    const agent = await s.start(false, "board-worker.mjs");
    const review = await agent.mcp("call_tool", {
      name: "delegate_review",
      arguments: {
        mutationId: randomUUID(), name: "reader", task: "Verify the saved cells.",
        target: { kind: "notebook", ...book },
      },
    });
    const write = await agent.mcp("call_tool", {
      name: "delegate_notebook_task",
      arguments: {
        mutationId: randomUUID(), name: "writer", task: "Update the assigned title.",
        ...book, cellIds: ["a"],
      },
    });
    const worker = async (name: string) => {
      const file = join(s.control, name + ".json");
      await until(() => existsSync(file), Boolean);
      const { token } = JSON.parse(readFileSync(file, "utf8"));
      return async (gateway: string, input: object, isError = false) => {
        const response = await agent.mcpResponse(gateway, input, { authorization: "Bearer " + token });
        const { result } = await response.json();
        expect(result.isError).toBe(isError);
        return JSON.parse(result.content[0].text);
      };
    };
    const reader = await worker("reader");
    const writer = await worker("writer");
    const read = { name: "jupyter_read_notebook", arguments: { ...book, cellId: "a" } };
    const saved = await writer("read_tool", read);
    expect(saved.cells).toMatchObject([{ source: "a" }]);
    await writer("read_tool", { ...read, arguments: { ...book, cellId: "b" } }, true);
    const edit = {
      name: "jupyter_edit_cell",
      arguments: {
        ...book, cellId: "a", source: "New title", mutationId: randomUUID(),
        expectedLastModified: saved.lastModified,
      },
    };
    const permission = { tool_name: "mcp__miracle__call_tool", input: edit };
    expect(await reader("permission_prompt", permission)).toMatchObject({ behavior: "deny" });
    await reader("call_tool", edit, true);
    const pending = writer("permission_prompt", permission);
    const approval = await until(async () => {
      const chat: AgentConversation = await s.request("GET", "/api/chats/" + agent.chat.id);
      return chat.messages.find((m) => m.role === "approval");
    }, (message) => !!message);
    if (typeof approval?.details?.approvalId !== "string") throw new Error("Missing Jupyter approval ID");
    expect(approval.details).toMatchObject({ worker: { id: write.id }, tool: "mcp__miracle__jupyter_edit_cell" });
    expect(JSON.stringify(approval)).not.toContain("New title");
    await s.request("POST", "/api/agent-approvals/" + approval.details.approvalId, { decision: "allow" });
    expect(await pending).toEqual({ behavior: "allow", updatedInput: edit });
    expect(model.last_modified).toBe("t1");
    expect(await writer("call_tool", edit)).toMatchObject({ lastModified: "t2" });
    expect((await reader("read_tool", read)).cells).toMatchObject([{ source: "New title" }]);
    expect(model.content.cells.map(cell => cell.source)).toEqual(["New title", "b"]);
    for (const [name, task] of [["reader", review], ["writer", write]]) {
      writeFileSync(join(s.control, name + ".finish"), "");
      const status = await agent.mcp("read_tool", {
        name: "board_task_status", arguments: { taskId: task.id, waitMs: 5000 },
      });
      expect(status.status).toBe("completed");
      if (name === "writer") expect(status.confirmedEdits).toBe(1);
    }
  } finally {
    for (const name of ["reader", "writer", "root"]) writeFileSync(join(s.control, name + ".finish"), "");
    tunnel.mockRestore();
  }
});

it("isolates two real board workers over HTTP, queues overlapping work and revokes cancelled access", async () => {
  const s = await open();
  const board = await s.request("POST", "/api/boards", {
    name: "Parallel board",
    document: {
      schemaVersion: 1,
      nodes: ["a", "b", "c"].map((id, index) => ({
        id,
        type: "artifact",
        position: { x: index * 500, y: 0 },
        data: {
          kind: "note",
          title: id,
          text: "PRIVATE_BOARD_TEXT".repeat(2000),
        },
      })),
      edges: [],
    },
  });
  const foreign = await s.request("POST", "/api/boards", {
    name: "Outside scope",
  });
  const agent = await s.start(false, "board-worker.mjs");
  const delegate = (name: string, nodeId: string) =>
    agent.mcp("delegate_board_task", {
      id: board.id,
      name,
      task: "Move the assigned block only; use a fresh scene.",
      nodeIds: [nodeId],
      mutationId: randomUUID(),
    });
  const first = await delegate("first", "a");
  const second = await delegate("second", "b");
  const queued = await delegate("overlap", "a");
  expect(queued.status).toBe("queued");
  expect(existsSync(join(s.control, "overlap.json"))).toBe(false);
  const capability = async (name: string) => {
    await until(() => existsSync(join(s.control, name + ".json")), Boolean);
    return JSON.parse(readFileSync(join(s.control, name + ".json"), "utf8"));
  };
  const firstCap = await capability("first");
  const secondCap = await capability("second");
  expect(firstCap.pid).not.toBe(secondCap.pid);
  expect(firstCap.token).not.toBe(secondCap.token);
  expect(firstCap.token).not.toBe(agent.capability.token);
  expect(firstCap.prompt).not.toContain("PRIVATE_BOARD_TEXT");
  expect(Buffer.byteLength(firstCap.prompt)).toBeLessThan(16000);
  const rpc = async (cap: any, method: string, params?: unknown) => {
    const response = await fetch(cap.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${cap.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: randomUUID(),
        method,
        params,
      }),
    });
    const body = (await response.json()) as any;
    return { status: response.status, body };
  };
  const call = (cap: any, name: string, args: unknown) =>
    rpc(cap, "tools/call", { name, arguments: args });
  const catalog = await rpc(firstCap, "tools/list");
  const names = catalog.body.result.tools.map((tool: any) => tool.name);
  expect(names).toContain("search_tools");
  const boardTools = await call(firstCap, "search_tools", { query: "board" });
  expect(
    JSON.parse(boardTools.body.result.content[0].text).items.map(
      (t: any) => t.name,
    ),
  ).toContain("board_spatial");
  expect(JSON.stringify(boardTools.body)).not.toMatch(
    /run_query|delegate_board_task|jupyter_/,
  );
  expect(
    (
      await call(firstCap, "call_tool", {
        name: "read_board_items",
        arguments: { id: board.id, nodeIds: ["b"] },
      })
    ).body.result.isError,
  ).toBe(true);
  expect(names).not.toContain("run_query");
  expect(names).not.toContain("delegate_board_task");
  for (const [name, args] of [
    ["prepare_pull_request", {}],
    ["write_project_file", {path: "outside.md", baseRevision: null, content: "outside"}],
  ] as const) {
    expect((await call(firstCap, name, args)).body.result.isError).toBe(true);
    const gateway = name === "prepare_pull_request" ? "read_tool" : "call_tool";
    expect((await call(firstCap, gateway, {name, arguments: args})).body.result.isError).toBe(true);
  }
  expect(existsSync(join(s.project, "outside.md"))).toBe(false);
  expect(names).not.toContain("read_board");
  expect(
    (await call(firstCap, "read_board_scene", { id: foreign.id })).body.result
      .isError,
  ).toBe(true);
  expect(
    (
      await call(firstCap, "run_query", {
        sql: "SELECT 1",
        connectionId: randomUUID(),
        mutationId: randomUUID(),
      })
    ).body.result.isError,
  ).toBe(true);
  expect(
    (await call(firstCap, "read_board_items", { id: board.id, nodeIds: ["b"] }))
      .body.result.isError,
  ).toBe(true);
  const forbidden = await call(firstCap, "board_patch", {
    id: board.id,
    baseRevision: board.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "update_node", id: "c", patch: { position: { x: 999, y: 999 } } },
    ],
  });
  expect(forbidden.body.result.isError).toBe(true);
  const locks = await s.request("GET", "/api/agent-work");
  const owners = locks.locks.filter(
    (lock: any) => lock.target.kind === "board-node",
  );
  expect(new Set(owners.map((lock: any) => lock.worker.id)).size).toBe(2);
  expect(new Set(owners.map((lock: any) => lock.worker.color)).size).toBe(2);
  const parentWrite = await agent.mcpResponse("board_patch", {
    id: board.id,
    baseRevision: board.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "update_node", id: "a", patch: { position: { x: 888, y: 888 } } },
    ],
  });
  expect(((await parentWrite.json()) as any).result.isError).toBe(false);
  const updated = await s.request("GET", `/api/boards/${board.id}`);
  const move = await call(firstCap, "board_spatial", {
    id: board.id,
    baseRevision: updated.revision,
    mutationId: randomUUID(),
    operations: [{ type: "move", nodeIds: ["a"], dx: 25, dy: 50 }],
  });
  expect(move.body.result.isError).toBe(false);
  const current = await s.request("GET", `/api/boards/${board.id}`);
  expect(current.document.nodes.map((node: any) => node.position)).toEqual([
    { x: 913, y: 938 },
    { x: 500, y: 0 },
    { x: 1000, y: 0 },
  ]);
  await agent.mcp("cancel_board_task", { taskId: first.id });
  expect((await rpc(firstCap, "tools/list")).status).toBe(401);
  const overlapCap = await capability("overlap");
  expect(overlapCap.pid).not.toBe(firstCap.pid);
  expect((await rpc(secondCap, "tools/list")).status).toBe(200);
  writeFileSync(join(s.control, "second.finish"), "");
  writeFileSync(join(s.control, "overlap.finish"), "");
  const statuses = await until(
    () => agent.mcp("board_task_status"),
    (value: any) =>
      value.tasks.every((task: any) =>
        ["completed", "cancelled", "failed"].includes(task.status),
      ),
  );
  expect(statuses.tasks.find((task: any) => task.id === second.id).status).toBe(
    "completed",
  );
  expect(statuses.tasks.find((task: any) => task.id === queued.id).status).toBe(
    "completed",
  );
  expect(Buffer.byteLength(JSON.stringify(statuses))).toBeLessThan(16000);
  const held = { kind: "board-node", boardId: board.id, id: "a" };
  expect((await s.request("GET", "/api/agent-work")).locks).toMatchObject([{ target: held }]);
  await agent.mcp("end_entity_work", { entities: [held] });
  expect((await s.request("GET", "/api/agent-work")).locks).toEqual([]);
  writeFileSync(join(s.control, "root.finish"), "");
  await until(
    () => s.request("GET", `/api/chats/${agent.chat.id}`),
    (chat: any) => chat.turns[0].status === "completed",
  );
  expect((await rpc(overlapCap, "tools/list")).status).toBe(401);
  expect((await s.request("GET", "/api/agent-work")).locks).toEqual([]);
});

it("pages parallel custom chart guide requests and correlates real failures with the journal", async () => {
  const s = await open();
  const agent = await s.start();
  const name = "custom_chart_guide";
  const sections = [
    "contract",
    "limits",
    "environment",
    "lifecycle",
    "workflow",
    "diagnostics",
    "example",
  ];
  await Promise.all(
    sections.map(async (section) => {
      const page = await agent.mcp("read_tool", {
        name,
        arguments: { section, limit: 12_000 },
      });
      expect(page.section).toBe(section);
      expect(page.json.length).toBeLessThanOrEqual(1024);
      expect(page.nextOffset).toBe(page.totalLength > 1024 ? 1024 : null);
    }),
  );
  const response = await agent.mcpResponse("read_tool", {
    name,
    arguments: { section: "contract", limit: -1 },
  });
  const { result } = (await response.json()) as any;
  expect(result.isError).toBe(true);
  const { messages } = await s.request("GET", `/api/chats/${agent.chat.id}`);
  const receipts = messages.filter(
    ({ details }: any) =>
      details?.tool === name && details.phase === "completed",
  );
  expect(receipts).toHaveLength(sections.length + 1);
  expect(
    receipts.filter(({ details }: any) => details.status === "failed"),
  ).toEqual([
    expect.objectContaining({
      details: expect.objectContaining({
        id: result._meta["miracle/activityId"],
      }),
    }),
  ]);
  s.release();
});

it("reads named colors from the turn and .mir over MCP and uses the matching HEX while preserving existing references", async () => {
  const s = await open();
  const agent = await s.start(false, undefined, {
    theme: "material-light",
    boardBackground: "#123456",
    palettes: {
      colors: [{ id: "local", name: "Текст заголовков", color: "#AABBCC" }],
      sets: [{ id: "personal", name: "Моя", colors: ["#abcdef"] }],
    },
  });
  const name = "get_color_palette";
  const read = (args = {}) => agent.mcp("read_tool", { name, arguments: args });
  expect(await agent.mcp("search_tools", { query: name, schema: true })).toMatchObject({
    via: "read_tool",
    annotations: { readOnlyHint: true, openWorldHint: false },
  });
  const initial = await read();
  expect(initial).toMatchObject({
    theme: {
      id: "material-light", name: "Material Light", source: "turn",
      colors: { background: "#123456", accent: "#6750a4" },
    },
    baseColors: expect.arrayContaining([expect.objectContaining({ name: "Синий", color: "#185e85" })]),
    builtInPalettes: expect.arrayContaining([expect.objectContaining({ id: "default", name: "Стандартная" })]),
    paletteSource: "turn",
    savedColors: [{ name: "Текст заголовков", color: "#AABBCC" }],
    customPalettes: [{ id: "personal", name: "Моя", colors: ["#abcdef"] }],
    nextOffset: null,
  });
  expect(initial).not.toHaveProperty("roles");
  expect(initial.usage).toContain("savedColors");
  expect(initial.usage).not.toContain("role:");
  const config = join(s.project, ".mir");
  const colorRoles = {
    background: "#EEEEEE",
    accent: "#880022",
    themes: { "material-light": { accent: "#006644" }, blueprint: { text: "#FEDCBA" } },
  };
  writeFileSync(config, JSON.stringify({ version: 1, colorRoles }));
  const shared = await read();
  expect(shared).toMatchObject({
    theme: { colors: { accent: "#006644", background: "#EEEEEE" } },
    savedColors: initial.savedColors,
    customPalettes: initial.customPalettes,
  });
  expect(JSON.stringify(shared)).not.toContain("#FEDCBA");
  const headingColor = (palette: { savedColors: { name: string; color: string }[] }) =>
    palette.savedColors.find(({ name }) => name === "Текст заголовков")!.color;
  const textStyle = { textColor: headingColor(shared), background: "role:card" };
  const board = await agent.mcp("create_board", {
    name: "Сводка", mutationId: randomUUID(),
    document: {
      schemaVersion: 1,
      nodes: [{
        id: "heading", type: "artifact", position: { x: 8, y: 8 },
        data: { kind: "text", title: "", text: "Продажи", textStyle },
      }],
      edges: [],
    },
  });
  const readStyle = async () => {
    const saved = await agent.mcp("read_board", { id: board.id, format: "document" });
    return saved.document.nodes[0].data.textStyle;
  };
  expect(await readStyle()).toEqual({ textColor: "#AABBCC", background: "role:card" });
  const colors = [{ id: "team", name: "Текст заголовков", color: "#220088" }];
  const sets = Array.from({ length: 20 }, (_, i) => ({
    id: "p" + i, name: "Набор " + i, colors: Array(64).fill("#123456"),
  }));
  writeFileSync(config, JSON.stringify({ version: 1, palettes: { colors, sets } }));
  const first = await read({ limit: 1 });
  expect(first).toMatchObject({
    paletteSource: ".mir", savedColors: [{ name: "Текст заголовков", color: "#220088" }],
    customPalettes: [], nextOffset: 1, total: 21, theme: initial.theme,
  });
  const restored = [];
  let offset = first.nextOffset;
  while (offset !== null) {
    const page = await read({ offset });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192);
    expect(page.savedColors).toEqual([]);
    restored.push(...page.customPalettes);
    if (page.nextOffset !== null) expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  expect(restored).toEqual(sets);
  const updated = { ...await readStyle(), textColor: headingColor(first) };
  await agent.mcp("board_patch", {
    id: board.id, baseRevision: board.revision, mutationId: randomUUID(),
    operations: [{ type: "update_node", id: "heading", patch: { data: { textStyle: updated } } }],
  });
  expect(await readStyle()).toEqual({ textColor: "#220088", background: "role:card" });
  writeFileSync(config, JSON.stringify({ version: 1, colorRoles: { accent: "private-invalid-data" } }));
  const fallback = await read();
  expect(fallback).toMatchObject({ warning: expect.any(String), theme: initial.theme, savedColors: initial.savedColors });
  expect(JSON.stringify(fallback)).not.toContain("private-invalid-data");
  s.release();
});

it("exposes chart appearance and geometry controls through the actual MCP discovery and guide", async () => {
  const s = await open();
  const agent = await s.start();
  expect(await agent.mcp("read_tool", { name: "get_color_palette" })).toMatchObject({
    theme: { id: "miracle", source: "fallback" }, paletteSource: "default",
  });
  const response = await fetch(agent.capability.endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${agent.capability.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "chart-discovery",
      method: "tools/list",
    }),
  });
  expect(response.status).toBe(200);
  const { result } = (await response.json()) as any;
  expect(result.tools.map((tool: { name: string }) => tool.name)).not.toContain(
    "refresh_node",
  );
  expect(result.tools.map((t: any) => t.name)).toContain("search_tools");
  const guideTool = await agent.mcp("search_tools", {
    query: "chart_guide",
    schema: true,
  });
  expect(guideTool).toBeDefined();
  expect(guideTool.annotations.readOnlyHint).toBe(true);
  const patchTool = await agent.mcp("search_tools", {
    query: "board_patch",
    schema: true,
  });
  const patch = patchTool.inputSchema.$defs.operation.oneOf.find(
    (op: any) => op.properties.type.const === "update_node",
  ).properties.patch.properties;
  const fieldSchema = (field: any) => field.$ref
    ? patchTool.inputSchema.$defs[field.$ref.split("/").at(-1)] : field;
  expect(fieldSchema(patch.width)).toMatchObject({ type: "number", exclusiveMinimum: 0, maximum: 10000 });
  expect(fieldSchema(patch.height)).toEqual(fieldSchema(patch.width));
  expect(
    patchTool.inputSchema.$defs.nodeData.properties.chart.description,
  ).toContain("chart_guide");
  const { textStyle, textRuns, titleColor, subtitleColor, tablePadding } =
    patchTool.inputSchema.$defs.nodeData.properties;
  expect(textStyle.additionalProperties).toBe(false);
  expect(fieldSchema(textStyle.properties.fontSize)).toMatchObject({ type: "number", minimum: 8, maximum: 144 });
  expect(fieldSchema(titleColor)).toMatchObject({ type: "string", pattern: expect.stringContaining("role:") });
  expect(fieldSchema(subtitleColor)).toEqual(fieldSchema(titleColor));
  const padding = fieldSchema(textStyle.properties.padding);
  expect(fieldSchema(tablePadding)).toEqual(padding);
  expect(fieldSchema(padding.anyOf[0])).toMatchObject({ type: "integer", minimum: 0, maximum: 64 });
  expect(padding.anyOf[1].required).toEqual(["top", "right", "bottom", "left"]);
  expect(textRuns.items.additionalProperties).toBe(false);
  expect(textRuns.items.required).toEqual(["start", "end"]);
  expect(textRuns.items.properties.bold.type).toBe("boolean");
  const { schema: chart } = await agent.mcp("read_tool", {
    name: "chart_guide",
    arguments: { section: "schema" },
  });
  for (const setting of ["showXAxis", "showYAxis", "showGrid", "showLabels"]) {
    expect(chart.properties[setting].type).toBe("boolean");
    expect(chart.required).not.toContain(setting);
  }
  expect(chart.properties.labelPosition.enum).toEqual([
    "auto",
    "outside",
    "inside",
  ]);
  expect(chart.properties.palette.enum).toEqual([
    "default",
    "cool",
    "warm",
    "vivid",
  ]);
  expect(chart.properties.customPalette).toMatchObject({
    required: ["id", "name", "colors"],
    properties: {
      colors: { minItems: 1, maxItems: 64 },
    },
  });
  expect(chart.properties.seriesColors.type).toBe("object");
  expect(
    chart.properties.seriesStyles.additionalProperties.properties.pattern.enum,
  ).toContain("diagonal");
  expect(chart.properties.markRules.maxItems).toBe(32);
  expect(chart.properties.orientation.enum).toEqual(["vertical", "horizontal"]);
  expect(chart.properties.legend.type).toBe("boolean");
  expect(chart.properties.numberFormat.enum).toContain("compact");
  expect(chart.properties.numberFormat.enum).toContain("percent100");
  expect(chart.properties.axisSettings.propertyNames.enum).toEqual(["left", "right", "x", "frequency"]);
  expect(chart.properties.stackMode.enum).toContain("percent");
  expect(chart.properties.surface.properties.mode.enum).toContain("auto");
  expect(chart.properties.kpi.required).toEqual(["enabled"]);
  const index = await agent.mcp("chart_guide");
  expect(index.sections).toContain("controls");
  const parts = await Promise.all(
    ["controls", "markAppearance", "resize", "workflow"].map((section) =>
      agent.mcp("chart_guide", { section }),
    ),
  );
  const guide = JSON.stringify(parts);
  for (const setting of [
    "showXAxis",
    "showYAxis",
    "showGrid",
    "showLabels",
    "labelPosition",
    "palette",
    "seriesColors",
    "seriesStyles",
    "axisSettings",
    "stackMode",
    "percent100",
    "kpi",
    "surface",
    "markRules",
    "unfinishedPeriod",
    "width",
    "height",
  ])
    expect(guide).toContain(setting);
  expect(guide).toContain("baseRevision");
  s.release();
});

it("reads DuckDB columns and gets a complete aggregate in two MCP calls without an editor", async () => {
  const s = await open();
  const table = "sales";
  await exportRowsFile(
    {
      workspaceId: s.session.workspaceId,
      instanceId: s.session.instanceId,
      projectRoot: s.project,
      dataDir: join(s.project, ".miracle"),
    },
    `${table}.parquet`,
    "duckdb",
    new AbortController().signal,
    async (append) => {
      const columns = [
        { id: "region", name: "region", type: "VARCHAR" },
        { id: "amount", name: "amount", type: "INTEGER" },
      ];
      append(columns, ["North", 10]);
      append(columns, ["South", 20]);
      append(columns, ["North", 5]);
      return columns;
    },
  );
  const agent = await s.start();
  try {
    const schema = await agent.mcp("read_tool", {
      name: "read_schema",
      arguments: {
        connectionId: LOCAL_DUCKDB_ID, kind: "columns", schema: "main", table, limit: 64,
      },
    });
    expect(schema.items).toEqual([
      { table, name: "region", type: "VARCHAR", position: 1 },
      { table, name: "amount", type: "INTEGER", position: 2 },
    ]);
    const run = await agent.mcp("call_tool", {
      name: "run_query",
      arguments: {
        connectionId: LOCAL_DUCKDB_ID,
        sql: "SELECT region, SUM(amount)::INTEGER AS revenue FROM main.sales GROUP BY region ORDER BY region",
        mutationId: randomUUID(),
        previewRows: 5,
      },
    });
    expect(run).toMatchObject({
      status: "completed",
      resultSetId: expect.any(String),
      rowCount: 2,
      preview: {
        result: {
          id: run.resultSetId,
          partial: false,
          columns: [{ name: "region" }, { name: "revenue" }],
        },
        rows: [["North", 15], ["South", 20]],
        total: 2,
        nextOffset: null,
        nextColumnOffset: null,
        truncatedCells: [],
        truncatedColumns: [],
      },
    });
  } finally {
    s.release();
  }
});

it("returns a fast SQL preview through MCP and changes its size without rerunning the query", async () => {
  const s = await open();
  const { connection, executedSql } = await addEngine(s);
  const agent = await s.start();
  try {
    const discovery = await agent.mcp("search_tools", {
      query: "run_query,query_status,read_result", schema: true,
    });
    expect(discovery.items).toMatchObject([
      { name: "run_query", via: "call_tool", inputSchema: { properties: { previewRows: { maximum: 64 } } } },
      { name: "query_status", via: "read_tool", inputSchema: { properties: { waitMs: { maximum: 10000 } } } },
      { name: "read_result", via: "read_tool" },
    ]);
    const source = {
      connectionId: connection.id,
      sql: "SELECT 'Jan' AS month, 10 AS revenue, 'North' AS region /* chart-controls */",
      mutationId: randomUUID(),
    };
    const run = await agent.mcp("call_tool", {
      name: "run_query",
      arguments: { ...source, previewRows: 1 },
    });
    expect(run).toMatchObject({
      compact: true,
      status: "completed",
      rowCount: 2,
      preview: { rows: [["Jan", 10, "North"]], nextOffset: 1 },
    });
    const page = (limit: number) => agent.mcp("read_tool", {
      name: "read_result",
      arguments: { id: run.resultSetId, limit },
    });
    expect(run.preview).toEqual(await page(1));
    const retry = await agent.mcp("call_tool", {
      name: "run_query",
      arguments: { ...source, waitMs: 0, previewRows: 2 },
    });
    expect(retry).toMatchObject({
      id: run.id,
      resultSetId: run.resultSetId,
      status: "completed",
      preview: { rows: [["Jan", 10, "North"], ["Jan", 20, "South"]], nextOffset: null },
    });
    expect(retry.preview).toEqual(await page(2));
    const status = await agent.mcp("read_tool", {
      name: "query_status",
      arguments: { id: run.id, waitMs: 10000, previewRows: 1 },
    });
    expect(status.preview).toEqual(run.preview);
    expect(executedSql.filter(sql => sql.includes("chart-controls"))).toHaveLength(1);
  } finally {
    s.release();
  }
});

it("creates and verifies two linked charts in two gateway calls without repeating SQL", async () => {
  const s = await open();
  const { connection, executedSql } = await addEngine(s);
  const agent = await s.start();
  try {
    const source = {
      connectionId: connection.id,
      sql: "SELECT 'Jan' AS month, 10 AS revenue, 'North' AS region /* chart-controls */",
    };
    const { resultSetId } = await agent.mcp("call_tool", {
      name: "run_query",
      arguments: { ...source, mutationId: randomUUID(), previewRows: 2 },
    });
    const table = { id: "sales", title: "Sales", x: 16, y: 32, width: 1312, height: 280 };
    const board = await s.request("POST", "/api/boards", {
      name: "Linked charts",
      document: {
        schemaVersion: 1, edges: [],
        nodes: [{
          id: table.id, type: "artifact", position: { x: table.x, y: table.y },
          width: table.width, height: table.height,
          data: { kind: "result", title: table.title, view: "table", resultSetId, source },
        }],
      },
    });
    const id = board.id;
    const inspect = (args: object) => agent.mcp("read_tool", {
      name: "inspect_board_charts", arguments: { id, ...args },
    });
    const context = await inspect({});
    expect(context).toMatchObject({
      id, revision: board.revision, source: table,
      preview: { rows: [["Jan", 10, "North"], ["Jan", 20, "South"]] },
    });
    const column = (name: string) =>
      context.preview.columns.find((c: { name: string }) => c.name === name).id;
    const fields = {
      x: column("month"), y: [column("revenue")], series: column("region"),
      legend: true, showLabels: true,
    };
    const charts = [
      { id: "bars", title: "Totals", x: 16, chart: { ...fields, kind: "bar", stacked: true } },
      { id: "lines", title: "Trend", x: 688, chart: { ...fields, kind: "line" } },
    ].map(item => ({ ...item, y: 344, width: 640, height: 360 }));
    const create = {
      name: "create_linked_charts",
      arguments: {
        id, sourceId: context.source.id, baseRevision: context.revision,
        mutationId: randomUUID(), charts,
      },
    };
    const receipt = await agent.mcp("call_tool", create);
    const revision = board.revision + 1;
    const checked = charts.map(item => ({ ...item, overlaps: [], warnings: [] }));
    expect(receipt).toMatchObject({ id, revision, source: table, charts: checked });
    expect(receipt.markdown).toBe(`[Открыть доску](miracle://object?kind=board&id=${id})`);
    expect(receipt.rendering).toBe("not_checked");
    expect(await agent.mcp("call_tool", create)).toEqual(receipt);
    const saved = await s.request("GET", "/api/boards/" + id);
    expect(saved.revision).toBe(revision);
    expect(saved.document.nodes[0]).toEqual(board.document.nodes[0]);
    expect(saved.document.nodes.slice(1)).toMatchObject(
      charts.map(({ id, title, x, y, width, height, chart }) => ({
        id, position: { x, y }, width, height,
        data: { title, kind: "table", view: "chart", linkedTableId: table.id, chart },
      })),
    );
    const chartIds = charts.map(item => item.id);
    expect(await inspect({ revision, chartIds })).toMatchObject({ revision, charts: checked });

    // A later inspection must use the current scene, not the creation receipt.
    const changed = await agent.mcp("call_tool", {
      name: "board_patch",
      arguments: {
        id, baseRevision: revision, mutationId: randomUUID(),
        operations: [{ type: "add_node", node: {
          id: "note", type: "artifact", position: { x: 640, y: 360 },
          width: 100, height: 100,
          data: { kind: "text", title: "Note", text: "PRIVATE_NEIGHBOR" },
        } }],
      },
    });
    const rechecked = await inspect({ chartIds });
    expect(rechecked).toMatchObject({
      revision: changed.revision, charts: chartIds.map(id => ({ id, overlaps: ["note"] })),
    });
    expect(JSON.stringify(rechecked)).not.toContain("PRIVATE_NEIGHBOR");
    expect(await agent.mcp("call_tool", create)).toEqual(receipt);
    expect(executedSql.filter(sql => sql.includes("chart-controls"))).toHaveLength(1);
  } finally {
    s.release();
  }
});

it("binds aggregates, aliases, a calculated metric, labels and Gantt to one saved DuckDB snapshot", async () => {
  const s = await open();
  const agent = await s.start();
  const read = (name: string, args: object) => agent.mcp("read_tool", { name, arguments: args });
  const write = (name: string, args: object) =>
    agent.mcp("call_tool", { name, arguments: { ...args, mutationId: randomUUID() } });
  try {
    const source = {
      connectionId: LOCAL_DUCKDB_ID,
      sql: `SELECT * FROM (VALUES
        ('A', 'Design', '2026-01-01', '2026-01-04', 100, 120, 3),
        ('A', 'Build', '2026-01-04', '2026-01-06', 50, 180, 2),
        ('B', 'Review', '2026-01-06', '2026-01-07', 0, 40, 2)
      ) AS t(team, task, starts, ends, progress, revenue, orders)`,
    };
    const { resultSetId } = await write("run_query", { ...source, waitMs: 10000 });
    const table = {
      id: "plan", type: "artifact", position: { x: 0, y: 0 }, width: 900, height: 240,
      data: { kind: "result", title: "Plan", view: "table", resultSetId, source },
    };
    const { id } = await write("create_board", {
      name: "Schedule", document: { schemaVersion: 1, nodes: [table], edges: [] },
    });
    const context = await read("inspect_board_charts", { id });
    const column = (name: string) => context.preview.columns.find((c: { name: string }) => c.name === name).id;
    const sales = column("revenue");
    const chart = {
      kind: "composed", x: column("team"), y: [sales, "metric:avg", "calc:ticket"], legend: true,
      analysis: {
        metricSources: { "metric:avg": sales },
        metricAggregates: { [sales]: "sum", "metric:avg": "avg" },
        formulas: { "calc:ticket": { name: "Средний чек", expression: "sum(@[" + sales + "]) / sum(@[" + column("orders") + "])" } },
      },
      metricNames: { [sales]: "Выручка", "metric:avg": "В среднем" },
      metricStyles: { [sales]: "bar", "calc:ticket": "line" }, metricAxes: { "calc:ticket": "right" },
      labelColumn: column("team"), showLabels: true, legendPriority: false, animate: false,
    };
    const gantt = {
      kind: "gantt", x: column("task"), y: [column("starts"), column("ends")], series: column("team"),
      ganttProgress: column("progress"), showLabels: true, labelColumn: column("task"), legend: true,
    };
    const charts = [chart, gantt].map((spec, i) => ({
      id: spec.kind, title: spec.kind, x: i * 660, y: 280, width: 640, height: 360, chart: spec,
    }));
    const args = { id, sourceId: context.source.id, baseRevision: context.revision, charts };
    const invalid = await agent.mcpResponse("call_tool", {
      name: "create_linked_charts", arguments: {
        ...args, mutationId: randomUUID(), charts: [charts[0], {
          ...charts[1], chart: { ...gantt, ganttProgress: sales },
        }],
      },
    });
    expect((await invalid.json()).result.isError).toBe(true);
    for (const overrides of [{ metricAxes: undefined }, { metricStyles: undefined }]) {
      const mixed = await agent.mcpResponse("call_tool", {
        name: "create_linked_charts", arguments: {
          ...args, mutationId: randomUUID(), charts: [charts[1], {
            ...charts[0], chart: { ...chart, kind: "bar", ...overrides },
          }],
        },
      });
      const { result } = await mixed.json();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("composed");
    }
    const receipt = await write("create_linked_charts", args);
    expect(receipt).toMatchObject({
      rendering: "not_checked", revision: context.revision + 1,
      charts: [
        { chart, complete: true, checkedRows: 3, plottedRows: 2, warnings: [] },
        { chart: gantt, complete: true, plottedRows: 3, groupCount: 2, warnings: [] },
      ],
    });
    const saved = await read("read_board_items", {
      id, nodeIds: ["composed", "gantt"], revision: receipt.revision, dataFields: ["chart"],
    });
    const specs = JSON.parse(saved.jsonChunk).nodes.map((node: any) => node.data.chart);
    expect(specs).toEqual([chart, gantt]);
    const projected = await s.request("POST", "/api/chart-data", { resultSetId, query: specs[0] });
    expect(projected.rows.map(([team, ...values]: [string, ...unknown[]]) => [team, ...values.map(Number)]))
      .toEqual([["A", 300, 150, 60], ["B", 40, 40, 20]]);
    const after = await read("inspect_board_charts", { id, sourceId: table.id });
    expect(after.preview.columns).toEqual(context.preview.columns);
    expect(after.preview.resultSetId).toBe(resultSetId);
  } finally {
    s.release();
  }
});

it("rejects a bad binding or stale revision without partially writing a linked chart batch", async () => {
  const s = await open();
  const agent = await s.start();
  try {
    const discovery = await agent.mcp("search_tools", { query: "графики" });
    expect(discovery.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "inspect_board_charts", via: "read_tool" }),
      expect.objectContaining({ name: "create_linked_charts", via: "call_tool" }),
    ]));
    const { example } = await agent.mcp("read_tool", {
      name: "table_guide", arguments: { section: "example" },
    });
    const board = await s.request("POST", "/api/boards", {
      name: "Conversion",
      document: { schemaVersion: 1, nodes: [example.node], edges: [] },
    });
    const chart = { kind: "bar", x: "region", y: ["orders"], legend: true };
    const first = { id: "a", title: "Orders", x: 0, y: 380, width: 400, height: 260, chart };
    const second = { ...first, id: "b", x: 420, title: "Visits" };
    const attempt = async (baseRevision: number, metric: string, gateway = "call_tool") => {
      const response = await agent.mcpResponse(gateway, {
        name: "create_linked_charts",
        arguments: {
          id: board.id, sourceId: example.node.id, baseRevision, mutationId: randomUUID(),
          charts: [first, { ...second, chart: { ...chart, y: [metric] } }],
        },
      });
      const { result } = await response.json();
      expect(result.isError).toBe(true);
      const saved = await s.request("GET", "/api/boards/" + board.id);
      expect(saved.revision).toBe(board.revision);
      expect(saved.document).toEqual(board.document);
      return JSON.parse(result.content[0].text);
    };
    expect(await attempt(board.revision, "visits", "read_tool")).toMatchObject({ code: "TOOL_REQUIRES_WRITE" });
    expect(await attempt(board.revision, "missing")).toMatchObject({ code: "INVALID_CHART_DATA" });
    expect(await attempt(board.revision - 1, "visits")).toMatchObject({ code: "REVISION_CONFLICT" });
  } finally {
    s.release();
  }
});

it("asks for an explicit chart source when multiple tables are available without reading their cells", async () => {
  const s = await open();
  const agent = await s.start();
  try {
    const { example } = await agent.mcp("read_tool", {
      name: "table_guide", arguments: { section: "example" },
    });
    const second = structuredClone(example.node);
    second.id = "other";
    second.position.y += 300;
    second.data.visualTable.rows[0].values.region = "PRIVATE_CELL";
    const { id, revision } = await s.request("POST", "/api/boards", {
      name: "Choose a source",
      document: { schemaVersion: 1, nodes: [example.node, second], edges: [] },
    });
    const inspect = (sourceId?: string) => agent.mcp("read_tool", {
      name: "inspect_board_charts", arguments: { id, revision, sourceId },
    });
    const result = await inspect();
    expect(result).toMatchObject({ id, revision, total: 2 });
    expect(result.candidates.map((item: { id: string }) => item.id).sort())
      .toEqual([example.node.id, second.id].sort());
    expect(result).not.toHaveProperty("preview");
    expect(JSON.stringify(result)).not.toContain("PRIVATE_CELL");
    const selected = await inspect(example.node.id);
    expect(selected.source.id).toBe(example.node.id);
    expect(selected.preview.rows[0][0]).toBe("North");
    expect(JSON.stringify(selected)).not.toContain("PRIVATE_CELL");
  } finally {
    s.release();
  }
});

it("round-trips chart controls, resets and proportional sizes through MCP without re-running SQL", async () => {
  const s = await open();
  const { connection, executedSql } = await addEngine(s);
  const agent = await s.start();
  const source = {
    connectionId: connection.id,
    sql: "SELECT 'Jan' AS month, 10 AS revenue, 'North' AS region /* chart-controls */",
  };
  const run = await agent.mcp("run_query", {
    ...source,
    mutationId: randomUUID(),
  });
  const done = await until(
    () => agent.mcp("query_status", { id: run.id }),
    (state) => state.status === "completed",
  );
  const page = await agent.mcp("read_result", { id: done.resultSetId });
  const columnId = (name: string) =>
    page.result.columns.find((column: any) => column.name === name).id;
  const chart = {
    kind: "bar",
    x: columnId("month"),
    y: [columnId("revenue")],
    series: columnId("region"),
    legend: true,
  };
  let board = await agent.mcp("create_board", {
    name: "MCP chart controls",
    mutationId: randomUUID(),
    document: {
      schemaVersion: 1,
      nodes: [
        {
          id: "chart",
          type: "artifact",
          position: { x: 15, y: 30 },
          width: 480,
          height: 320,
          data: {
            title: "Revenue",
            kind: "result",
            view: "chart",
            resultSetId: done.resultSetId,
            source,
            chart,
          },
        },
      ],
      edges: [],
    },
  });
  const original = await agent.mcp("read_board", {
    id: board.id,
    format: "document",
  });
  const originalNode = original.document.nodes[0];
  const colors = {
    [JSON.stringify([chart.y[0], chart.series, "North"])]: "#234bcd",
    [JSON.stringify([chart.y[0], chart.series, "South"])]: "#fab123",
  };
  const styled = {
    ...chart,
    orientation: "horizontal",
    stacked: true,
    stackMode: "percent",
    axisSettings: { left: { decimals: 1 } },
    surface: { mode: "auto", padding: 8, radius: 8 },
    showXAxis: false,
    showYAxis: false,
    showGrid: false,
    showLabels: true,
    labelPosition: "inside",
    customPalette: {
      id: "local-palette",
      name: "Revenue",
      colors: ["#FAB123", "#234bcd"],
    },
    seriesColors: colors,
    seriesStyles: {
      [Object.keys(colors)[0]]: {
        opacity: 0.72,
        borderWidth: 2,
        borderColor: "#252525",
      },
    },
    markRules: [
      {
        when: { field: "position", op: "last" },
        style: { color: "#959BA4", borderStyle: "dashed", pattern: "diagonal" },
      },
      {
        when: {
          field: "column",
          columnId: chart.series,
          op: "eq",
          value: "North",
        },
        style: { borderStyle: "dotted" },
      },
    ],
    numberFormat: "compact",
    sort: "desc",
    legendPosition: "right",
    legendAlign: "end",
  };
  const patch = async (data: unknown) =>
    agent.mcp("board_patch", {
      id: board.id,
      baseRevision: board.revision,
      mutationId: randomUUID(),
      operations: [{ type: "update_node", id: "chart", patch: data }],
    });
  board = await patch({ data: { chart: styled } });
  let reread = await agent.mcp("read_board", {
    id: board.id,
    format: "document",
  });
  expect(reread.document.nodes[0]).toEqual({
    ...originalNode,
    data: { ...originalNode.data, chart: styled },
  });
  board = await patch({
    width: originalNode.width * 1.5,
    height: originalNode.height * 1.5,
  });
  reread = await agent.mcp("read_board", { id: board.id, format: "document" });
  expect(reread.document.nodes[0]).toEqual({
    ...originalNode,
    width: 720,
    height: 480,
    data: { ...originalNode.data, chart: styled },
  });
  expect(reread.document.nodes[0].width / reread.document.nodes[0].height).toBe(
    originalNode.width / originalNode.height,
  );
  const invalid = await agent.mcpResponse("board_patch", {
    id: board.id,
    baseRevision: board.revision,
    mutationId: randomUUID(),
    operations: [
      {
        type: "update_node",
        id: "chart",
        patch: { data: { chart: { ...styled, seriesColors: { bad: "red" } } } },
      },
    ],
  });
  expect(invalid.status).toBe(200);
  const rejected = ((await invalid.json()) as any).result;
  expect(rejected.isError).toBe(true);
  expect(JSON.parse(rejected.content[0].text)).toMatchObject({
    code: "VALIDATION_ERROR",
    error: expect.stringContaining(
      "operations[0].patch.data.chart.seriesColors[*]",
    ),
  });
  expect(rejected.content[0].text).not.toContain("bad");
  expect(
    await agent.mcp("read_board", { id: board.id, format: "document" }),
  ).toEqual(reread);
  const stale = await agent.mcpResponse("board_patch", {
    id: board.id,
    baseRevision: original.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "update_node", id: "chart", patch: { width: 600, height: 400 } },
    ],
  });
  const conflict = ((await stale.json()) as any).result;
  expect(conflict.isError).toBe(true);
  expect(JSON.parse(conflict.content[0].text).code).toBe("REVISION_CONFLICT");
  expect(
    await agent.mcp("read_board", { id: board.id, format: "document" }),
  ).toEqual(reread);
  const { customPalette: _appliedPalette, ...settings } = styled;
  const reset = {
    ...settings,
    showXAxis: true,
    showYAxis: true,
    showGrid: true,
    showLabels: false,
    labelPosition: "auto",
    palette: "default",
    seriesColors: {},
    seriesStyles: {},
    markRules: [],
  };
  board = await patch({ data: { chart: reset } });
  reread = await agent.mcp("read_board", { id: board.id, format: "document" });
  expect(reread.document.nodes[0].data.chart).toEqual(reset);
  expect(reread.document.nodes[0]).toMatchObject({
    width: 720,
    height: 480,
    position: originalNode.position,
  });
  expect(
    executedSql.filter((sql) => sql.includes("chart-controls")),
  ).toHaveLength(1);
  s.release();
});

it("publishes the live schema and correct gateway for every full-access action", async () => {
  const s = await open();
  const agent = await s.start();
  const actions = miracleTools.filter(tool => tool.name !== "permission_prompt");
  const names: string[] = [];
  let offset = 0;
  for (;;) {
    const page = await agent.mcp("search_tools", { query: "all", offset });
    names.push(...page.items.map((entry: { name: string }) => entry.name));
    if (page.nextOffset == null) break;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  expect(names).toEqual(actions.map(tool => tool.name));
  for (const tool of actions) {
    const details = await agent.mcp("search_tools", { query: tool.name, schema: true });
    expect(details.name, tool.name).toBe(tool.name);
    expect(details.via, tool.name).toBe(tool.annotations.readOnlyHint ? "read_tool" : "call_tool");
    expect(details.description, tool.name).toBe(tool.description);
    expect(details.inputSchema, tool.name).toEqual(tool.inputSchema);
  }
  s.release();
});

it.each(["Велопрокат", "Кофейня"])("opens the downloadable %s board and reads its annotations and chart data over MCP", async (name) => {
  const s = await open();
  const agent = await s.start();
  const document = boardDocumentSchema.parse(JSON.parse(
    readFileSync(resolve("examples/boards", name + ".board.json"), "utf8"),
  ));
  const board = await agent.mcp("call_tool", {
    name: "create_board",
    arguments: { name, document, mutationId: randomUUID() },
  });
  const notes = document.nodes.filter(node => node.data.text);
  expect(notes.length).toBeGreaterThan(0);
  expect(document.edges.length).toBeGreaterThan(0);
  let annotations = "";
  for (;;) {
    const page = await agent.mcp("read_tool", {
      name: "read_board_items",
      arguments: {
        id: board.id,
        revision: board.revision,
        nodeIds: notes.map(node => node.id),
        edgeIds: document.edges.map(edge => edge.id),
        offset: annotations.length,
      },
    });
    expect(page.revision).toBe(board.revision);
    annotations += page.jsonChunk;
    if (page.nextOffset === null) break;
    expect(page.nextOffset).toBe(annotations.length);
  }
  expect(JSON.parse(annotations)).toMatchObject({
    nodes: notes,
    edges: document.edges,
  });
  const charts = document.nodes.filter(node => node.data.view === "chart");
  expect(charts.length).toBeGreaterThan(1);
  if (name === "Велопрокат") {
    const chart = (id: string) => charts.find(node => node.id === id)!.data;
    const year = chart("year");
    expect(year.chart).toMatchObject({
      kind: "heatmap", heatmapLayout: "year", x: "date", y: ["trips"],
      showDayNumbers: false, showLabels: false,
    });
    const days = year.visualTable!.rows!.map(row => row.values)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    expect(days.map(day => day.date)).toEqual(
      Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10)),
    );
    const peak = Math.max(...days.map(day => Number(day.trips)));
    expect(days.filter(day => day.trips === peak)).toEqual([{ date: "2026-08-22", trips: 749 }]);

    // Both breakdowns cover the same twelve Monday–Sunday weeks.
    const weeks = new Map<string, number>();
    const june = days.findIndex(day => day.date === "2026-06-01");
    for (let i = june; i < june + 12 * 7; i += 7) {
      const [, month, day] = String(days[i].date).split("-");
      weeks.set(day + "." + month, days.slice(i, i + 7).reduce((sum, d) => sum + Number(d.trips), 0));
    }
    for (const id of ["by-station", "tariffs"]) {
      const totals = new Map<string, number>();
      for (const { values } of chart(id).visualTable!.rows!) {
        const week = String(values.c0);
        totals.set(week, (totals.get(week) ?? 0) + Number(values.c1));
      }
      expect(totals, id).toEqual(weeks);
    }
  }
  for (const { id, data } of charts) {
    const { rows, columns } = data.visualTable!;
    const limit = 32;
    for (let offset = 0; offset < rows!.length; offset += limit) {
      const preview = await agent.mcp("read_tool", {
        name: "preview_board_table",
        arguments: { id: board.id, nodeId: id, revision: board.revision, format: "rows", offset, limit },
      });
      // Decimal columns can return "9.0" for 9. Preserve text keys such as "08".
      const actual = preview.rows.map((row: unknown[]) => row.map((value, i) =>
        columns[i].type === "number" && typeof value === "string" && value.trim() ? Number(value) : value,
      ));
      expect(actual, id).toEqual(
        rows!.slice(offset, offset + limit).map(row => columns.map(column => row.values[column.id])),
      );
      expect(preview.bindingWarnings ?? []).toEqual([]);
    }
    expect(columns.map(column => column.id)).toEqual(
      expect.arrayContaining([data.chart!.x, ...data.chart!.y, data.chart!.series].filter(Boolean)),
    );
  }
  s.release();
});

it("discovers and edits a typed sheet through the MCP gateways using the published example", async () => {
  const s = await open();
  const agent = await s.start();
  const read = (name: string, args: object) =>
    agent.mcp("read_tool", { name, arguments: args });
  const write = (name: string, args: object) =>
    agent.mcp("call_tool", { name, arguments: { ...args, mutationId: randomUUID() } });
  const patch = await agent.mcp("search_tools", { query: "board_table_patch", schema: true });
  expect(patch.via).toBe("call_tool");
  expect(patch.inputSchema.properties.columns.items.properties.type.enum).toContain("boolean");
  const { example } = await read("table_guide", { section: "example" });
  const board = await write("create_board", {
    name: "Sheet",
    document: { schemaVersion: 1, nodes: [example.node], edges: [] },
  });
  const target = { id: board.id, nodeId: example.node.id };
  const first = await write("board_table_patch", {
    ...target, baseRevision: board.revision,
    newColumns: [{ id: "check", name: "Check", type: "boolean" }],
    columns: [{ id: "check", width: 120 }],
    cells: [{ rowId: "r1", columnId: "check", value: false }],
  });
  const preview = (revision: number, format: string) =>
    read("preview_board_table", { ...target, revision, columnOffset: 4, format });
  expect((await preview(first.revision, "display")).rows).toEqual([["Нет"], [""]]);
  expect((await preview(first.revision, "rows")).rows).toEqual([[false], [null]]);
  const second = await write("board_table_patch", {
    ...target, baseRevision: first.revision,
    columns: [{ id: "check", type: "number", formula: '"Orders" * 2', width: null, decimals: null }],
    cells: [{ rowId: "r1", columnId: "check", reset: true }],
  });
  expect((await preview(second.revision, "display")).rows).toEqual([["240"], ["100"]]);
  const found = await agent.mcp("search_tools", { query: "форматирование ячеек" });
  expect(found.items).toContainEqual(expect.objectContaining({ name: "board_table_format", via: "call_tool" }));
  const { formatting } = await read("table_guide", { section: "formatting" });
  const request = {
    name: "board_table_format",
    arguments: { ...target, baseRevision: second.revision, mutationId: randomUUID(), ...formatting.exampleChanges },
  };
  const changed = await agent.mcp("call_tool", request);
  expect(await agent.mcp("call_tool", request)).toEqual(changed);
  const styles = await read("preview_board_table", { ...target, revision: changed.revision, format: "styles" });
  expect(styles.result.rowIds).toEqual(["r2", "r1"]);
  expect(styles.header[3]).toMatchObject({ italic: true });
  expect(styles.rows[0][1]).toMatchObject({ background: "#F1F6FA", bold: true, textAlign: "right" });
  expect((await preview(changed.revision, "display")).rows).toEqual([["100"], ["240"]]);
  const pivot = await write("board_table_patch", {
    ...target, baseRevision: changed.revision,
    pivot: { row: "visits", column: "region", value: "orders", aggregate: "sum" },
  });
  const projection = await read("preview_board_table", { ...target, revision: pivot.revision });
  const output = projection.result.columns.find((c: { name: string }) => c.name === "North");
  const thresholds = [{ op: "lte", value: "120", color: "#518DF2" }];
  const formatted = await write("board_table_patch", {
    ...target, baseRevision: pivot.revision,
    columns: [{ id: output.id, display: "color-background", thresholds }],
  });
  const stored = await read("read_board_items", {
    id: target.id, revision: formatted.revision, nodeIds: [target.nodeId], dataFields: ["table"],
  });
  expect(JSON.parse(stored.jsonChunk).nodes[0].data.table.columns[output.id])
    .toMatchObject({ display: "color-background", thresholds });
  s.release();
});

it("applies guide examples for math plots, drawings and independent shape opacity on an inherited slide", async () => {
  const s = await open();
  const agent = await s.start();
  const read = (name: string, args: object) => agent.mcp("read_tool", { name, arguments: args });
  const write = (name: string, args: object) =>
    agent.mcp("call_tool", { name, arguments: { ...args, mutationId: randomUUID() } });
  try {
    const [{ canvas }, { drawing }, { shapes }, { functionPlot }] = await Promise.all([
      read("presentation_guide", { section: "canvas" }),
      read("presentation_guide", { section: "drawing" }),
      read("presentation_guide", { section: "shapes" }),
      read("chart_guide", { section: "functionPlot" }),
    ]);
    const { id, revision } = await write("create_board", { name: "Sketch", kind: "presentation" });
    const first = (await read("read_board_scene", { id })).items[0].id;
    const size = { width: 960, height: 720, lockAspectRatio: true };
    const grid = { ...canvas.grid, visible: true, snap: true };
    const slideId = "next";
    const plot = {
      id: "curve", type: "artifact", slideId, position: { x: 40, y: 180 }, width: 280, height: 220,
      data: functionPlot.data,
    };
    const shape = shapes.operation.node;
    const shapeStyle = { ...shape.data.shape, fill: "#ffd540", fillOpacity: 0.3, strokeOpacity: 0.7 };
    const receipt = await write("board_patch", {
      id, baseRevision: revision,
      operations: [
        { type: "update_slide", id: first, patch: { ...size, grid, background: "#243148" } },
        { type: "add_slide", slide: { id: slideId, title: "Next", background: "#ffffff" } },
        { type: "add_node", node: { ...drawing.operation.node, slideId } },
        { type: "add_node", node: { ...shape, slideId, data: { ...shape.data, shape: shapeStyle } } },
        { type: "add_node", node: plot },
      ],
    });
    const updated = { id, revision: receipt.revision };
    const scene = await read("read_board_scene", { ...updated, slideId });
    expect(scene.design).toMatchObject(size);
    expect(scene.items).toHaveLength(3);
    expect(scene.items.some((item: any) => item.outsideSlide)).toBe(false);
    const curve = plot.data.functionPlot;
    const invalid = await agent.mcpResponse("call_tool", {
      name: "board_patch", arguments: {
        id, baseRevision: updated.revision, mutationId: randomUUID(),
        operations: [
          { type: "remove_node", id: shape.id },
          { type: "update_node", id: plot.id, patch: { data: {
            functionPlot: { ...curve, functions: [{ ...curve.functions[0], expression: "sin(" }] },
          } } },
        ],
      },
    });
    expect((await invalid.json()).result.isError).toBe(true);
    const result = await read("read_board_items", {
      ...updated, slideIds: [first], nodeIds: [drawing.operation.node.id, shape.id, plot.id],
      dataFields: ["drawing", "shape", "text", "textRuns", "functionPlot"],
    });
    expect(JSON.parse(result.jsonChunk)).toMatchObject({
      slides: [{ ...size, grid, background: "#243148" }],
      nodes: [
        { data: { drawing: drawing.operation.node.data.drawing } },
        { data: { shape: shapeStyle, text: shape.data.text, textRuns: shape.data.textRuns } },
        { data: { functionPlot: curve } },
      ],
    });
  } finally {
    s.release();
  }
});

it("imports a rotated slide image through MCP and updates its angle independently of its pixels", async () => {
  const s = await open();
  writeFileSync(join(s.project, "logo.png"), Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6mQAAAAASUVORK5CYII=",
    "base64",
  ));
  const agent = await s.start();
  const read = (name: string, args: object) =>
    agent.mcp("read_tool", { name, arguments: args });
  const write = (name: string, args: object) =>
    agent.mcp("call_tool", { name, arguments: { ...args, mutationId: randomUUID() } });
  const tool = await agent.mcp("search_tools", { query: "add_board_image", schema: true });
  expect(tool.inputSchema.properties.rotation).toMatchObject({ minimum: 0, maximum: 360 });
  const { images } = await read("presentation_guide", { section: "images" });
  for (const field of Object.keys(images.appearance))
    expect(tool.inputSchema.properties).toHaveProperty(field);
  const { id, revision } = await write("create_board", { name: "Brand", kind: "presentation" });
  const slideId = (await read("read_board_scene", { id })).items[0].id;
  const added = await write("add_board_image", {
    id, slideId, baseRevision: revision, nodeId: "logo", path: "logo.png",
    x: 10, y: 20, width: 200, height: 60, rotation: 90, fit: "cover", ...images.appearance,
  });
  const scene = await read("read_board_scene", { id, slideId, revision: added.revision });
  expect(scene.items[0]).toMatchObject({
    id: "logo", rotation: 90, outsideSlide: true,
    bounds: { x: 80, y: -50, right: 140, bottom: 150 },
  });
  const edited = await write("board_patch", {
    id, baseRevision: added.revision,
    operations: [{ type: "update_node", id: "logo", patch: { data: { rotation: 22.5 } } }],
  });
  const saved = await read("read_board_items", {
    id, revision: edited.revision, nodeIds: ["logo"], dataFields: ["rotation", "image"],
  });
  expect(JSON.parse(saved.jsonChunk).nodes[0].data).toMatchObject({
    rotation: 22.5, image: { id: added.imageId, fit: "cover", ...images.appearance },
  });
  s.release();
});

it("applies scoped typography and reuses a complete slide through HTTP MCP without resending content", async () => {
  const s = await open();
  const agent = await s.start(false, "miracle-mcp-agent.mjs", {
    theme: "material-dark", fonts: { text: "humanist", shape: "mono", table: "sans" },
  });
  const read = (name: string, args: object) => agent.mcp("read_tool", { name, arguments: args });
  const write = (name: string, args: object) => agent.mcp("call_tool", { name, arguments: args });
  const preset = () => read("get_text_styles", { kind: "presentation" });
  expect(await preset()).toMatchObject({ source: "turn", defaults: { text: "humanist" } });
  const styles = (await preset()).styles;
  styles[1] = { name: "Подпись", fontSize: 22, fontFamily: "onest" };
  writeFileSync(join(s.project, ".mir"), JSON.stringify({
    version: 1, fonts: { text: "arial", textStyles: { presentation: styles } },
  }));
  const team = await preset();
  expect(team).toMatchObject({ source: ".mir", defaults: { text: "arial" }, styles });
  expect((await read("get_text_styles", { kind: "board" })).styles[1].name).toBe("Body");
  const guide = async (section: string) => (await read("presentation_guide", { section }))[section];
  const { fontSize, fontFamily } = team.styles[1];
  const heading = (await guide("text")).operation.node;
  heading.id = "heading";
  heading.data.textStyle = { ...heading.data.textStyle, fontSize, fontFamily };
  const detail = (await guide("sticky")).operation.node;
  detail.id = "detail";
  const caption = {
    ...heading, id: "caption", position: { x: 1200, y: 300 }, width: 160, height: 80,
    data: { kind: "text", title: "", text: "Sales", rotation: 90, textStyle: { sizing: "fixed", fontSize, fontFamily } },
  };
  const original = await write("create_board", {
    kind: "presentation", name: "Original", mutationId: randomUUID(),
    document: {
      schemaVersion: 1, kind: "presentation",
      slides: [{ id: "p", title: "Sales", background: "#ffffff", speakerNotes: "Talk track" }],
      nodes: [heading, detail, caption].map(node => ({ ...node, slideId: "p" })),
      edges: [{ id: "link", source: "heading", target: "detail", slideId: "p" }],
    },
  });
  const placed = await write("board_spatial", {
    id: original.id, baseRevision: original.revision, mutationId: randomUUID(),
    operations: (await guide("positioning")).operations,
  });
  const template = await write("presentation_template", {
    action: "save", name: "Sales template", sourceBoardId: original.id,
    sourceRevision: placed.revision, mutationId: randomUUID(),
  });
  const catalog = await read("list_boards", { kind: "presentation", offset: 0 });
  expect(catalog.items).toContainEqual(expect.objectContaining({ id: template.id, isTemplate: true }));
  const source = { sourceBoardId: template.id, sourceRevision: template.revision };
  const duplicate = { ...source, action: "create", name: "Independent", mutationId: randomUUID() };
  const report = await write("presentation_template", duplicate);
  expect(await write("presentation_template", duplicate)).toEqual(report);
  expect(report.isTemplate).toBe(false);
  const [page, copy] = await Promise.all([template.id, report.id].map(async id =>
    (await read("read_board_scene", { id })).items[0].id));
  expect(page).not.toBe(copy);
  const insert = {
    ...source, action: "insert", slideId: page, id: report.id, baseRevision: report.revision,
    afterSlideId: copy, mutationId: randomUUID(),
  };
  const receipt = await write("presentation_template", insert);
  expect(await write("presentation_template", insert)).toEqual(receipt);
  const stale = await agent.mcpResponse("call_tool", {
    name: "presentation_template", arguments: { ...insert, mutationId: randomUUID() },
  });
  expect((await stale.json() as any).result.isError).toBe(true);
  const delivered = await read("read_board", { id: report.id, format: "document" });
  const { slides, nodes, edges } = delivered.document;
  expect(slides.map((slide: { id: string }) => slide.id)).toEqual([copy, receipt.slideId]);
  expect(slides[1].speakerNotes).toBe("Talk track");
  expect(nodes).toHaveLength(6);
  const [title, note, label] = nodes.filter((node: { slideId: string }) => node.slideId === receipt.slideId);
  expect(title.data).toEqual(heading.data);
  expect(note).toMatchObject({ width: 360, position: { x: 744, y: 60 } });
  expect(note.position.x - title.position.x - title.width).toBe(24);
  expect(edges[1]).toMatchObject({ source: title.id, target: note.id, slideId: receipt.slideId });
  expect(new Set(nodes.map((n: { id: string }) => n.id)).size).toBe(6);
  expect(label.data).toEqual(caption.data);
  const scene = await read("read_board_scene", { id: report.id, slideId: receipt.slideId });
  expect(scene.items).toContainEqual(expect.objectContaining({
    id: label.id, rotation: 90, bounds: { x: 1240, y: 260, right: 1320, bottom: 420 },
  }));
  expect(await read("read_board", { id: template.id })).toMatchObject({
    isTemplate: true, revision: template.revision, slideCount: 1,
  });
  s.release();
});

it("creates and revises native charts on a gradient slide using the MCP guide examples", async () => {
  const s = await open();
  const agent = await s.start();
  const read = (name: string, args: object) =>
    agent.mcp("read_tool", { name, arguments: args });
  const { research } = await read("chart_guide", { section: "research" });
  const { surfaces } = await read("presentation_guide", { section: "surfaces" });
  expect(surfaces.chartSurface.mode).toBe("solid");
  const slide = {
    id: "page", title: "Sales", background: "#ffffff",
    backgroundGradient: { endColor: "#172033", angle: 90 },
  };
  const visualTable = {
    version: 1,
    columns: [
      { id: "day", name: "Day", type: "text" },
      { id: "revenue", name: "Revenue", type: "number" },
      { id: "conversion", name: "Conversion", type: "number" },
      { id: "rate", name: "Rate (%)", type: "number" },
    ],
    rows: [
      { id: "mon", values: { day: "Mon", revenue: 1000, conversion: 0.1, rate: 10 } },
      { id: "tue", values: { day: "Tue", revenue: 2500, conversion: 0.12, rate: 12 } },
    ],
    edits: [],
  };
  const created = await agent.mcp("call_tool", {
    name: "create_board",
    arguments: {
      name: "Chart on a slide", kind: "presentation", mutationId: randomUUID(),
      document: {
        kind: "presentation", schemaVersion: 1, slides: [slide], edges: [],
        nodes: [{
          id: "plot", type: "artifact", slideId: slide.id, position: { x: 80, y: 80 },
          data: { kind: "table", title: "Sales", view: "chart", visualTable, chart: research.composed },
        }],
      },
    },
  });
  const id = created.id;
  const getChart = async (revision: number) => {
    const page = await read("read_board_items", {
      id, revision, nodeIds: ["plot"], dataFields: ["chart"], slideIds: [slide.id],
    });
    expect(page.nextOffset).toBeNull();
    const items = JSON.parse(page.jsonChunk);
    expect(items.slides).toMatchObject([slide]);
    return items.nodes[0].data.chart;
  };
  expect(await getChart(created.revision)).toEqual(research.composed);
  const chart = {
    ...research.sparkline,
    y: ["rate"],
    axisSettings: {
      left: { ...research.sparkline.axisSettings.left, numberFormat: "percent100" },
    },
    surface: surfaces.chartSurface,
  };
  const patch = (baseRevision: number, chart: object) => ({
    name: "board_patch",
    arguments: {
      id, baseRevision, mutationId: randomUUID(),
      operations: [{ type: "update_node", id: "plot", patch: { data: { chart } } }],
    },
  });
  const saved = await agent.mcp("call_tool", patch(created.revision, chart));
  expect(await getChart(saved.revision)).toEqual(chart);
  const invalid = await agent.mcpResponse("call_tool", patch(saved.revision, {
    ...research.composed, axisSettings: { right: { min: 2, max: 1 } },
  }));
  const { result } = (await invalid.json()) as any;
  expect(result.isError).toBe(true);
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    code: "VALIDATION_ERROR",
    error: expect.stringContaining("operations[0].patch.data.chart.axisSettings.right"),
  });
  const current = await read("read_board", { id, format: "document" });
  expect(current.revision).toBe(saved.revision);
  expect(current.document.nodes[0].data).toMatchObject({ chart, visualTable });
  s.release();
});

it("executes a subprocess MCP workflow against persisted SQL, query results and board operations", async () => {
  const s = await open();
  const { connection, executedSql } = await addEngine(s);
  const agent = await s.start(true);
  const result = await agent.waitResult();
  expect(result.cwd).toBe(s.project);
  expect(result.fileText).toBe("project local fact");
  expect(result.context.projectRoot).toBe(s.project);
  expect(result.connections).toMatchObject([
    { id: connection.id, name: "Test ClickHouse" },
    { id: LOCAL_DUCKDB_ID, engine: "duckdb", schema: "main" },
  ]);
  expect(JSON.stringify(result)).not.toContain(
    "source-secret-never-in-context",
  );
  expect(result.schema.items).toEqual([
    { table: "sales", name: "customer_id", type: "UInt64", position: 1 },
  ]);
  expect(result.editor).toMatchObject({
    sql: formatSql("SELECT toUInt64(9007199254740993) AS exact, 1 AS n", "clickhouse"),
    revision: 2,
  });
  expect(result.repeatedEdit).toEqual(result.editor);
  expect(result.staleEdit).toMatchObject({
    isError: true,
    value: { code: "REVISION_CONFLICT" },
  });
  expect(result.repeatedRun.id).toBe(result.run.id);
  expect(executedSql.filter((sql) => sql.includes("toUInt64"))).toHaveLength(1);
  expect(result.result.rows).toEqual([["9007199254740993", 1]]);
  expect(result.staleBoard).toMatchObject({
    isError: true,
    value: { code: "REVISION_CONFLICT" },
  });
  const board = await s.request("GET", `/api/boards/${result.board.id}`);
  expect(board.document.nodes).toMatchObject([
    { id: "result", position: { x: 400, y: 250 }, width: 600, height: 300 },
    { id: "note", data: { text: "project local fact" } },
  ]);
  expect(board.document.edges).toEqual([
    { id: "link", source: "result", target: "note" },
  ]);
  expect(board.revision).toBe(result.repeatedBoard.revision + 1);
  expect(
    (await s.request("GET", "/api/queries")).map((q: any) => q.id),
  ).toEqual(expect.arrayContaining([result.saved.id, result.editor.queryId]));
  expect(readFileSync(join(s.project, result.editor.projectPath), "utf8")).toBe(result.editor.sql);
  expect(await s.request("GET", "/api/editor-documents")).toEqual([
    result.editor,
  ]);
  s.release();
  const conversation = await until(
    () => s.request("GET", `/api/chats/${agent.chat.id}`),
    (c) => c.turns[0].status === "completed",
  );
  expect(
    conversation.messages.find((m: any) => m.role === "assistant").content,
  ).toBe("MCP workflow complete");
  expect(
    conversation.messages.filter((m: any) => m.role === "action").length,
  ).toBeGreaterThan(10);
  expect((await agent.mcpResponse("project_context")).status).toBe(401);
});

it("analyzes the original saved rows in DuckDB after the source changes", async () => {
  const s = await open();
  let amounts = [1, 2, 3, 4, 5, 6, 7];
  const { connection, executedSql } = await addEngine(s, (sql, response) => {
    if (!sql.includes("snapshot-ledger")) return false;
    const data =
      [["amount"], ["UInt32"], ...amounts.map((n) => [n])]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n";
    setTimeout(() => response.end(data), 200);
    return true;
  });
  const agent = await s.start();
  async function run(connectionId: string, sql: string) {
    const started = await agent.mcp("run_query", {
      connectionId,
      sql,
      mutationId: randomUUID(),
    });
    const status = await agent.mcp("query_status", {
      id: started.id,
      waitMs: 10000,
    });
    expect(status, JSON.stringify(status)).toMatchObject({
      status: "completed",
    });
    return status.resultSetId;
  }
  const id = await run(
    connection.id,
    "SELECT amount FROM ledger /* snapshot-ledger */",
  );
  const preview = await agent.mcp("read_result", { id });
  expect(preview.rows).toHaveLength(5);
  amounts = [1000];
  const table = await agent.mcp("materialize_result", { id });
  expect(table).toMatchObject({ resultSetId: id, rowCount: 7, partial: false });
  const aggregate = await run(
    table.connectionId,
    `SELECT SUM(amount)::INTEGER AS total FROM ${table.table}`,
  );
  expect((await agent.mcp("read_result", { id: aggregate })).rows).toEqual([
    [28],
  ]);
  expect(executedSql.filter((q) => q.includes("snapshot-ledger"))).toHaveLength(
    1,
  );
  s.release();
});

it("isolates file reservations and PR previews for two concurrent MCP chats", async () => {
  const s = await open();
  const binary = fixtureGit(s.control);
  vi.stubEnv("MIRACLE_GIT_BINARY", binary);
  const git = (...args: string[]) =>
    execFileSync(
      binary,
      [
        "-c",
        "user.name=Miracle Test",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "core.hooksPath=" + s.control,
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      { cwd: s.project, encoding: "utf8" },
    );
  git("init", "-q", "-b", "master");
  writeFileSync(join(s.project, ".gitignore"), ".miracle/\n");
  git("add", ".gitignore", "project-data.txt");
  git("commit", "-qm", "Initial project");
  const a = await s.start();
  rmSync(join(s.control, "capability.json"));
  const b = await s.start();
  try {
    expect(a.chat.id).not.toEqual(b.chat.id);
    const path = "project-data.txt";
    const original = await a.mcp("read_tool", {
      name: "read_project_file",
      arguments: { path },
    });
    const file = await a.mcp("call_tool", {
      name: "write_project_file",
      arguments: { path, content: "first", baseRevision: original.revision },
    });
    await a.mcp("end_entity_work", { entities: [{ kind: "file", id: path }] });
    const read = await b.mcp("read_project_file", { path });
    expect(read).toMatchObject({ revision: file.revision, content: "first" });
    const reserved = await b.mcpResponse("write_project_file", {
      path,
      content: "second",
      baseRevision: file.revision,
    });
    expect(((await reserved.json()) as any).result.isError).toBe(true);
    await b.mcp("write_project_file", {
      path: "Отчёт.md",
      content: "second",
      baseRevision: null,
    });
    writeFileSync(join(s.project, "user.txt"), "manual");
    const plan = await a.mcp("read_tool", {
      name: "prepare_pull_request",
      arguments: {},
    });
    expect(plan.files).toEqual([path]);
    expect((await b.mcp("prepare_pull_request")).files).toEqual(["Отчёт.md"]);
    const spoof = await a.mcpResponse("prepare_pull_request", {
      chatId: b.chat.id,
    });
    expect(((await spoof.json()) as any).result.isError).toBe(true);
    expect(git("diff", "--cached", "--name-only")).toBe("");
    expect(git("branch", "--format=%(refname:short)").trim()).toBe("master");
  } finally {
    s.release();
  }
  await until(
    () => s.request("GET", "/api/agent-work"),
    (work) => !work.locks.length,
  );
});

it("exports SQL to a claimed project Parquet file through MCP", async () => {
  const s = await open();
  const agent = await s.start();
  const output = "nested/agent.parquet";
  const file = "exports/" + output;
  const args = {
    connectionId: LOCAL_DUCKDB_ID,
    sql: "SELECT 42 AS amount",
    path: output,
  };
  expect(await agent.mcp("export_query_file", args)).toEqual({
    path: file,
    rowCount: 1,
  });
  const original = readFileSync(join(s.project, file));
  expect(original.subarray(0, 4).toString()).toBe("PAR1");
  expect((await s.request("GET", "/api/agent-work")).locks).toContainEqual(
    expect.objectContaining({ target: { kind: "file", id: file } }),
  );
  const duplicate = await agent.mcpResponse("export_query_file", {
    ...args,
    sql: "SELECT 99 AS amount",
  });
  expect(((await duplicate.json()) as any).result.isError).toBe(true);
  expect(readFileSync(join(s.project, file))).toEqual(original);
  s.release();
});

it("rejects foreign capabilities and origins, checks single SQL statements and cancels only owned query work", async () => {
  const s = await open();
  const { connection } = await addEngine(s);
  const agent = await s.start();
  expect(
    (
      await agent.mcpResponse(
        "project_context",
        {},
        { authorization: "Bearer wrong-token" },
      )
    ).status,
  ).toBe(401);
  expect(
    (
      await agent.mcpResponse(
        "project_context",
        {},
        { origin: "http://foreign.test" },
      )
    ).status,
  ).toBe(403);
  const other = await open();
  const crossProject = await fetch(`${other.origin}/agent/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${agent.capability.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  expect(crossProject.status).toBe(401);
  const denied = await agent.mcpResponse("run_query", {
    connectionId: connection.id,
    sql: "SELECT 1; SELECT 2",
    mutationId: randomUUID(),
  });
  expect(((await denied.json()) as any).result.isError).toBe(true);
  const source = {
    connectionId: connection.id,
    sql: "SELECT sleepEachRow(1)",
    mutationId: randomUUID(),
  };
  const owned = await agent.mcp("run_query", source);
  expect((await agent.mcp("run_query", source)).id).toBe(owned.id);
  const manualSource = { ...source, mutationId: randomUUID() };
  const manual = await s.request("POST", "/api/query-runs", {
    ...manualSource,
    chatId: agent.chat.id,
    turnId: agent.turn.id,
    agentChatId: agent.chat.id,
    agentTurnId: agent.turn.id,
  });
  expect((await agent.mcp("run_query", manualSource)).id).toBe(manual.id);
  expect(
    await s.request("GET", `/api/chats/${agent.chat.id}/sql-activity`),
  ).toMatchObject({
    activeCount: 1,
    runs: [
      {
        id: owned.id,
        chatId: agent.chat.id,
        turnId: agent.turn.id,
        sql: source.sql,
        status: "running",
      },
    ],
  });
  const otherChat = await s.request("POST", "/api/chats", {
    profileId: agent.profile.id,
  });
  expect(
    await s.request("GET", `/api/chats/${otherChat.id}/sql-activity`),
  ).toEqual({ activeCount: 0, runs: [] });
  await s.request("POST", `/api/agent-turns/${agent.turn.id}/cancel`, {});
  const ownedStatus = await until(
    () => s.request("GET", `/api/query-runs/${owned.id}`),
    (r) => !["running", "cancelling"].includes(r.status),
  );
  expect(ownedStatus.status).toBe("cancelled");
  const activity = await s.request(
    "GET",
    `/api/chats/${agent.chat.id}/sql-activity`,
  );
  expect(activity.activeCount).toBe(0);
  expect(activity.runs).toHaveLength(1);
  expect(activity.runs[0]).toMatchObject({ id: owned.id, status: "cancelled" });
  const manualStatus = await until(
    () => s.request("GET", `/api/query-runs/${manual.id}`),
    (r) => !["running", "cancelling"].includes(r.status),
  );
  expect(manualStatus.status).toBe("completed");
  expect((await agent.mcpResponse("project_context")).status).toBe(401);
  const state = await s.request("GET", `/api/chats/${agent.chat.id}`);
  expect(state.turns[0].status).toBe("cancelled");
});

it("retains agent date-batch ownership and actual progress after turn completion and restart", async () => {
  const s = await open();
  let fail = true;
  const { connection, executedSql } = await addEngine(s, (sql, response) => {
    if (fail && sql.includes("'2026-11-02'")) {
      response.writeHead(500);
      response.end("Synthetic date failure");
      return true;
    }
    return false;
  });
  const agent = await s.start();
  const run = await agent.mcp("run_query", {
    connectionId: connection.id,
    sql: "SELECT {{date}} AS day",
    dateRange: {
      startDate: "2026-11-01",
      endDate: "2026-11-03",
      granularity: "day",
      retries: 1,
    },
    mutationId: randomUUID(),
  });
  await until(
    () => s.request("GET", `/api/query-runs/${run.id}`),
    (value) => value.status === "paused",
  );
  s.release();
  await until(
    () => s.request("GET", `/api/chats/${agent.chat.id}`),
    (value) => value.turns[0].status === "completed",
  );
  const paused = await s.request(
    "GET",
    `/api/chats/${agent.chat.id}/sql-activity`,
  );
  expect(paused).toMatchObject({
    activeCount: 0,
    runs: [
      {
        id: run.id,
        chatId: agent.chat.id,
        turnId: agent.turn.id,
        status: "paused",
        sql: "SELECT {{date}} AS day",
        dateBatch: {
          total: 3,
          completed: 1,
          succeeded: 1,
          failed: 1,
          currentDate: "2026-11-02",
          attempt: 2,
          maxAttempts: 2,
          currentStatus: "failed",
        },
      },
    ],
  });
  expect(paused.runs[0].dateBatch).not.toHaveProperty("items");
  expect(paused.runs[0].durationMs).toBeGreaterThanOrEqual(0);
  await s.app.close();
  const reopened = await buildApp({
    projectRoot: s.project,
    dataDir: join(s.project, ".miracle"),
    appOrigin: "http://127.0.0.1:3001",
    serveStatic: false,
  });
  cleanup.push(() => reopened.close());
  const session = await reopened.inject({
    url: "/api/session",
    headers: { host: "127.0.0.1:3001" },
  });
  const headers = {
    host: "127.0.0.1:3001",
    cookie: String(session.headers["set-cookie"]).split(";")[0]!,
    "x-csrf-token": session.json().csrfToken,
  };
  const activity = async () =>
    (
      await reopened.inject({
        url: `/api/chats/${agent.chat.id}/sql-activity`,
        headers,
      })
    ).json();
  expect(await activity()).toEqual(paused);
  fail = false;
  const resumed = await reopened.inject({
    method: "POST",
    url: `/api/query-runs/${run.id}/resume`,
    headers,
    payload: {},
  });
  expect(resumed.statusCode, resumed.body).toBe(202);
  const completed = await until(
    activity,
    (value) => value.runs[0].status === "completed",
  );
  expect(completed).toMatchObject({
    activeCount: 0,
    runs: [
      {
        id: run.id,
        chatId: agent.chat.id,
        turnId: agent.turn.id,
        dateBatch: { total: 3, completed: 3, succeeded: 3, failed: 0 },
      },
    ],
  });
  expect(
    executedSql.filter((sql) => sql.includes("'2026-11-01'")),
  ).toHaveLength(1);
});

it("continues the same chat turn after its SQL finishes without attributing replayed manual runs", async () => {
  const s = await open();
  let pending: ServerResponse | undefined;
  const { connection } = await addEngine(s, (sql, response) => {
    if (sql.includes("activity-hold")) {
      pending = response;
      return true;
    }
    return false;
  });
  const manualSource = {
    connectionId: connection.id,
    sql: "SELECT 1",
    mutationId: randomUUID(),
  };
  const manual = await s.request("POST", "/api/query-runs", manualSource);
  await until(
    () => s.request("GET", `/api/query-runs/${manual.id}`),
    (run) => run.status === "completed",
  );
  const agent = await s.start();
  expect((await agent.mcp("run_query", manualSource)).id).toBe(manual.id);
  await agent.mcp("read_schema", {
    connectionId: connection.id,
    kind: "columns",
    schema: "demo",
    table: "sales",
  });
  expect(
    await s.request("GET", `/api/chats/${agent.chat.id}/sql-activity`),
  ).toEqual({ activeCount: 0, runs: [] });
  const source = {
    connectionId: connection.id,
    sql: "SELECT 2 /* activity-hold */",
    mutationId: randomUUID(),
  };
  const owned = await agent.mcp("run_query", source);
  s.release();
  const active = await s.request(
    "GET",
    `/api/chats/${agent.chat.id}/sql-activity`,
  );
  expect(active).toMatchObject({
    activeCount: 1,
    runs: [{ id: owned.id, status: "running", turnId: agent.turn.id }],
  });
  expect(active.runs).toHaveLength(1);
  expect((await s.request("POST", "/api/query-runs", source)).id).toBe(
    owned.id,
  );
  expect(
    await s.request("GET", `/api/chats/${agent.chat.id}/sql-activity`),
  ).toEqual(active);
  expect(pending).toBeDefined();
  pending!.end('["n"]\n["UInt8"]\n[2]\n');
  const completed = await until(
    () => s.request("GET", `/api/chats/${agent.chat.id}/sql-activity`),
    (activity) => activity.activeCount === 0,
  );
  expect(completed.runs[0]).toMatchObject({
    id: owned.id,
    status: "completed",
    turnId: agent.turn.id,
  });
  const finalChat = await until(
    () => s.request("GET", `/api/chats/${agent.chat.id}`),
    (chat) => chat.turns[0].status === "completed",
  );
  expect(finalChat.turns).toHaveLength(1);
  expect(finalChat.messages.filter((message: { role: string }) => message.role === "user")).toHaveLength(1);
  expect(completed.runs[0].finishedAt).toBeDefined();
});

it("bounds terminal SQL history without dropping unfinished work", async () => {
  const s = await open();
  const { connection } = await addEngine(s);
  const agent = await s.start();
  const source = { connectionId: connection.id, sql: "SELECT 1" };
  const db = s.app.miracle.db;
  for (let index = 0; index < 30; index++) {
    for (const status of ["paused", "completed"]) {
      const id = `${status}-${index}`;
      db.query(
        "INSERT INTO query_runs(id,status,source,started_at) VALUES(?1,?2,?3,?4)",
        [
          id,
          status,
          source,
          `2026-10-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        ],
      );
      db.query(
        "INSERT INTO agent_query_runs(run_id,chat_id,turn_id) VALUES(?1,?2,?3)",
        [id, agent.chat.id, agent.turn.id],
      );
    }
  }
  const activity = await s.request(
    "GET",
    `/api/chats/${agent.chat.id}/sql-activity`,
  );
  expect(activity.activeCount).toBe(0);
  expect(
    activity.runs.filter((run: any) => run.status === "paused"),
  ).toHaveLength(30);
  expect(
    activity.runs.filter((run: any) => run.status === "completed"),
  ).toHaveLength(20);
  expect(activity.runs.some((run: any) => run.id === "completed-0")).toBe(
    false,
  );
  s.release();
});

it("replays persisted events after reconnect without replaying their mutations", async () => {
  const s = await open();
  const editor = await s.request("POST", "/api/editor-documents", {
    name: "events.sql",
    sql: "SELECT 1",
    connectionId: "",
  });
  async function eventAfter(after: number, expectedSql: string) {
    const controller = new AbortController();
    try {
      const response = await fetch(`${s.origin}/api/events?after=${after}`, {
        headers: s.headers,
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const part = await reader.read();
        if (part.done) throw new Error("Events ended before update");
        buffer += decoder.decode(part.value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop()!;
        for (const frame of frames) {
          const line = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (
            event.type === "editor.updated" &&
            event.entityId === editor.id &&
            event.data.sql === expectedSql
          )
            return event;
        }
      }
    } finally {
      controller.abort();
    }
  }
  const first = await eventAfter(0, "SELECT 1");
  const patch = {
    baseRevision: editor.revision,
    mutationId: randomUUID(),
    sql: "SELECT 2",
  };
  await s.request("PATCH", `/api/editor-documents/${editor.id}`, patch);
  await s.request("PATCH", `/api/editor-documents/${editor.id}`, patch);
  const second = await eventAfter(first.id, "SELECT 2");
  expect(second.id).toBeGreaterThan(first.id);
  expect(second.data.revision).toBe(2);
  expect(
    (await s.request("GET", `/api/editor-documents/${editor.id}`)).revision,
  ).toBe(2);
  const unauthorized = await fetch(`${s.origin}/api/events`);
  expect(unauthorized.status).toBe(401);
});

it("acknowledges large committed mutations and rereads exact documents through bounded chunks", async () => {
  const s = await open();
  const { connection } = await addEngine(s);
  const agent = await s.start();
  const sql = `SELECT 1 /*${" ".repeat(520000)}END*/`;
  const missingId = await agent.mcpResponse("create_editor", {
    name: "missing-id.sql",
    sql,
    connectionId: connection.id,
  });
  expect(((await missingId.json()) as any).result.isError).toBe(true);
  expect(await s.request("GET", "/api/editor-documents")).toHaveLength(0);
  const input = {
    id: randomUUID(),
    name: "large.sql",
    sql,
    connectionId: connection.id,
  };
  const created = await agent.mcp("create_editor", input);
  expect(created).toMatchObject({ id: input.id, revision: 1, compact: true });
  expect(await agent.mcp("create_editor", input)).toEqual(created);
  expect(await s.request("GET", "/api/editor-documents")).toHaveLength(1);
  async function readSql(tool: string, id: string) {
    let text = "",
      offset: number | null = 0;
    while (offset !== null) {
      const page = await agent.mcp(tool, { id, offset, limit: 64000 });
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(
        512000,
      );
      expect(page.sqlOffset).toBe(offset);
      text += page.sql;
      offset = page.nextOffset;
    }
    return text;
  }
  expect(await readSql("read_editor", input.id)).toBe(sql);
  const changedSql = `${sql}\nSELECT 2`;
  const edited = await agent.mcp("edit_editor", {
    id: input.id,
    sql: changedSql,
    baseRevision: 1,
    mutationId: randomUUID(),
  });
  expect(edited).toMatchObject({ id: input.id, revision: 2, compact: true });
  expect(await readSql("read_editor", input.id)).toBe(changedSql);
  expect(readFileSync(join(s.project, created.projectPath), "utf8")).toBe(changedSql);
  const saved = await agent.mcp("save_query", {
    name: "Large query",
    sql,
    connectionId: connection.id,
    mutationId: randomUUID(),
  });
  expect(saved).toMatchObject({ revision: 1, compact: true });
  const listed = await agent.mcp("list_queries");
  expect(listed).toHaveLength(2);
  expect(listed.find((q: any) => q.id === saved.id)).toMatchObject({
    id: saved.id,
    name: "Large query",
    sqlLength: sql.length,
  });
  expect(listed[0]).not.toHaveProperty("sql");
  expect(await readSql("read_query", saved.id)).toBe(sql);
  const run = await agent.mcp("run_query", {
    connectionId: connection.id,
    sql,
    mutationId: randomUUID(),
  });
  expect(run).toMatchObject({ compact: true });
  const finished = await until(
    () => agent.mcp("query_status", { id: run.id }),
    (state) => state.status === "completed",
  );
  const resultPage = await agent.mcp("read_result", {
    id: finished.resultSetId,
    limit: 10,
  });
  expect(resultPage.rows).toEqual([[1]]);
  expect(resultPage.result.source.sqlLength).toBe(sql.length);
  expect(resultPage.result.source).not.toHaveProperty("sql");

  const nodes = ["a", "b", "c"].map((id) => ({
    id,
    type: "artifact",
    position: { x: 0, y: 0 },
    data: { kind: "note", title: id, text: id.repeat(190000) },
  }));
  const board = await agent.mcp("create_board", {
    name: "Large board",
    document: { schemaVersion: 1, nodes, edges: [] },
    mutationId: randomUUID(),
  });
  expect(board).toMatchObject({ revision: 1, compact: true });
  const patched = await agent.mcp("board_patch", {
    id: board.id,
    baseRevision: 1,
    mutationId: randomUUID(),
    operations: [
      { type: "update_node", id: "b", patch: { position: { x: 40, y: 70 } } },
    ],
  });
  expect(patched).toMatchObject({ id: board.id, revision: 2, compact: true });
  expect(await agent.mcp("read_board", { id: board.id })).toMatchObject({
    id: board.id,
    revision: 2,
    compact: true,
  });
  const fallback = await agent.mcp("read_board", {
    id: board.id,
    format: "document",
  });
  expect(fallback.readWith).toEqual({
    tool: "read_board",
    arguments: {
      id: board.id,
      revision: patched.revision,
      format: "json",
      offset: 0,
    },
  });
  let document = "",
    offset: number | null = 0;
  while (offset !== null) {
    const page = await agent.mcp(fallback.readWith.tool, {
      ...fallback.readWith.arguments,
      offset,
      limit: 64000,
    });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(512000);
    expect(page.offset).toBe(offset);
    document += page.json;
    offset = page.nextOffset;
  }
  const reread = JSON.parse(document);
  expect(reread.nodes.map((n: any) => n.data.text)).toEqual(
    nodes.map((n) => n.data.text),
  );
  expect(reread.nodes[1].position).toEqual({ x: 40, y: 70 });
  s.release();
});

it("builds and revises an editable slide through the documented presentation tools", async () => {
  const s = await open();
  const agent = await s.start();
  const guide = Object.assign(
    {},
    ...(await Promise.all(
      ["canvas", "layouts", "typography"].map((section) =>
        agent.mcp("presentation_guide", { section }),
      ),
    )),
  );
  expect(guide.layouts.available).toEqual([
    "cover",
    "comparison",
    "metric",
    "chart",
  ]);
  const board = await agent.mcp("create_board", {
    name: "Layout rehearsal",
    kind: "presentation",
    mutationId: randomUUID(),
  });
  const page = guide.layouts.operation.slide.id;
  const grid = {
    ...guide.canvas.grid,
    columns: 4,
    marginX: 100,
    visible: true,
  };
  const mutation = {
    response: "document",
    id: board.id,
    baseRevision: board.revision,
    mutationId: randomUUID(),
    operations: [
      guide.layouts.operation,
      {
        type: "update_slide",
        id: page,
        patch: { grid, backgroundGradient: { endColor: "#eaf1ff", angle: 90 } },
      },
    ],
  };
  const created = await agent.mcp("board_patch", mutation);
  expect(await agent.mcp("board_patch", mutation)).toEqual(created);
  const scene = await agent.mcp("read_board_scene", {
    id: board.id,
    slideId: page,
  });
  expect(scene.design).toMatchObject({
    grid,
    backgroundGradient: { endColor: "#eaf1ff", angle: 90 },
  });
  const frame = created.document.nodes.find(
    (node: any) => node.data.frame?.childIds.length === 2,
  );
  const [first, second] = frame.data.frame.childIds;
  expect(scene.items).toContainEqual(
    expect.objectContaining({ id: first, parentId: frame.id }),
  );
  const asColumn = {
    ...frame.data.frame,
    layout: "column",
    padding: 18,
    gap: 12,
  };
  const updated = await agent.mcp("board_patch", {
    response: "document",
    id: board.id,
    baseRevision: created.revision,
    mutationId: randomUUID(),
    operations: [
      {
        type: "update_node",
        id: frame.id,
        patch: { data: { frame: asColumn } },
      },
      {
        type: "update_node",
        id: first,
        patch: {
          data: {
            text: "Проверяем расположение",
            textStyle: guide.typography.example,
          },
        },
      },
    ],
  });
  const child = updated.document.nodes.find((item: any) => item.id === first);
  const next = updated.document.nodes.find((item: any) => item.id === second);
  expect(child.position).toEqual({
    x: frame.position.x + 18,
    y: frame.position.y + 18,
  });
  expect(next.position.y).toBe(child.position.y + child.height + 12);
  const receipt = await agent.mcp("board_spatial", {
    id: board.id,
    baseRevision: updated.revision,
    mutationId: randomUUID(),
    operations: [
      { type: "move", nodeIds: [frame.id], dx: 27, dy: 39 },
      { type: "snap_to_grid", nodeIds: [frame.id] },
    ],
  });
  expect(receipt.changed.map((node: any) => node.id)).toEqual(
    expect.arrayContaining([frame.id, first, second]),
  );
  const moved = receipt.changed.find(
    (item: any) => item.id === frame.id,
  ).position;
  expect(
    receipt.changed.find((item: any) => item.id === first).position,
  ).toEqual({ x: moved.x + 18, y: moved.y + 18 });
  const ungrouped = await agent.mcp("board_patch", {
    response: "document",
    id: board.id,
    baseRevision: receipt.revision,
    mutationId: randomUUID(),
    operations: [{ type: "remove_node", id: frame.id }],
  });
  expect(
    ungrouped.document.nodes.find((item: any) => item.id === first).data
      .textStyle,
  ).toEqual(guide.typography.example);
});

it("reuses render_widget snapshots across chat, Markdown and boards without rerunning SQL", async () => {
  const s = await open();
  const { connection, executedSql } = await addEngine(s);
  const a = await s.start();
  const run = await a.mcp("run_query", {
    connectionId: connection.id,
    sql: "SELECT 'Jan' AS month, 10 AS revenue, 'North' AS region /* chart-controls */",
    mutationId: randomUUID(),
  });
  const done = await until(
    () => a.mcp("query_status", { id: run.id }),
    (state) => state.status === "completed",
  );
  const count = executedSql.length;
  const resultSetId = done.resultSetId;
  const page = await a.mcp("read_result", { id: resultSetId });
  const chart = {
    kind: "bar",
    x: page.result.columns[0].id,
    y: [page.result.columns[1].id],
    legend: true,
  };
  const input = {
    mutationId: randomUUID(),
    title: "Доход",
    source: { resultSetId, view: "chart", chart },
  };
  const shown = await a.mcp("render_widget", input);
  expect(await a.mcp("render_widget", input)).toEqual(shown);
  const conversation = await s.request("GET", "/api/chats/" + a.chat.id);
  expect(
    conversation.messages.filter((m: any) => m.details?.widget),
  ).toMatchObject([
    {
      id: shown.messageId,
      role: "assistant",
      details: { widget: input.source },
    },
  ]);
  const path = "report.md";
  const append = {
    mutationId: randomUUID(),
    source: { messageId: shown.messageId },
    destination: { type: "markdown", path, baseRevision: null },
  };
  const file = await a.mcp("render_widget", append);
  expect(await a.mcp("render_widget", append)).toEqual(file);
  expect(
    readFileSync(join(s.project, path), "utf8").match(/miracle-result/g),
  ).toHaveLength(1);
  const board = await a.mcp("create_board", {
    name: "Report",
    mutationId: randomUUID(),
  });
  const receipt = await a.mcp("render_widget", {
    mutationId: randomUUID(),
    source: { path, index: 0 },
    title: "Доход",
    destination: {
      type: "board",
      boardId: board.id,
      baseRevision: board.revision,
      x: 20,
      y: 10,
      width: 420,
      height: 290,
    },
  });
  const copied = await a.mcp("render_widget", {
    mutationId: randomUUID(),
    source: { boardId: board.id, nodeId: receipt.nodeId },
  });
  expect(copied.resultSetId).toBe(resultSetId);
  const inline = {
    widget: {
      view: "bars",
      title: "Сравнение",
      series: [{ label: "Год", items: [{ label: "Январь", value: -1 }] }],
    },
  };
  await a.mcp("render_widget", {
    mutationId: randomUUID(),
    source: inline,
    destination: { ...append.destination, baseRevision: file.revision },
  });
  const again = await a.mcp("render_widget", {
    mutationId: randomUUID(),
    source: { path, index: 1 },
  });
  expect(again.view).toBe("bars");
  const fail = await a.mcpResponse("render_widget", {
    ...append,
    mutationId: randomUUID(),
  });
  expect(((await fail.json()) as any).result.isError).toBe(true);
  expect(
    (await s.request("GET", "/api/chats/" + a.chat.id)).messages.find(
      (m: any) => m.id === copied.messageId,
    ).details.widget,
  ).toEqual({ ...input.source, title: "Доход" });
  expect(executedSql.length).toBe(count);
  s.release();
});
