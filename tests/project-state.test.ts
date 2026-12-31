import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  cpSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { JupyterService } from "../src/server/jupyter-service.js";
import { buildApp } from "../src/server/app.js";
import { loadKey, SecretBox } from "../src/server/secrets.js";

const dirs: string[] = [];
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
const dir = () => {
  const path = mkdtempSync(join(tmpdir(), "miracle-project-state-"));
  dirs.push(path);
  return path;
};
async function open(root = dir(), port = 3001) {
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(root, "install"));
  const app = await buildApp({
    dataDir: join(root, ".miracle"),
    projectRoot: root,
    appOrigin: `http://127.0.0.1:${port}`,
    serveStatic: false,
  } as any);
  apps.push(app);
  const session = await app.inject({
    url: "/api/session",
    headers: { host: `127.0.0.1:${port}` },
  });
  const headers = {
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    cookie: String(session.headers["set-cookie"]).split(";")[0]!,
    "x-csrf-token": session.json().csrfToken,
  };
  const request = (method: any, url: string, payload?: any) =>
    app.inject({ method, url, headers, payload });
  return { app, root, headers, session, request };
}
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of dirs.splice(0))
    rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it("keeps punctuation in Jupyter profile names inside JSON for creation and updates", async () => {
  const s = await open();
  const url = "/api/jupyter/profiles";
  const profile = { transport: "direct", baseUrl: "https://example.test/", name: "Lab <A> & B" };
  const created = await s.request("POST", url, profile);
  expect(created.statusCode).toBe(200);
  const updated = await s.request("PUT", url + "/" + created.json().id, { ...profile, name: "Test <C>" });
  for (const [response, name] of [[created, profile.name], [updated, "Test <C>"]] as const) {
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.body).not.toContain("<");
    expect(response.json().name).toBe(name);
  }
});

it("bounds expensive requests independently without throttling the active workspace", async () => {
  const s = await open();
  for (const url of ["/api/connections/test", "/api/jdbc/drivers", "/agent/mcp"]) {
    const send = () => s.request("POST", url, {});
    const first = await send();
    expect(first.statusCode).toBeLessThan(429);
    const max = Number(first.headers["x-ratelimit-limit"]);
    expect(max).toBeGreaterThan(0);
    expect(max).toBeLessThanOrEqual(600);
    for (let i = 1; i < max; i++) expect((await send()).statusCode).toBe(first.statusCode);
    const over = await send();
    expect(over.statusCode).toBe(429);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    expect((await s.request("GET", "/api/session")).statusCode).toBe(200);
  }
  for (const method of ["GET", "DELETE"]) {
    const response = await s.request(method, "/agent/mcp");
    expect(Number(response.headers["x-ratelimit-limit"])).toBeGreaterThan(0);
  }
});

it("persists revisioned editor documents, rejects stale writes, and deduplicates a retried edit", async () => {
  const s = await open();
  const created = await s.request("POST", "/api/editor-documents", {
    name: "analysis.sql",
    sql: "select 1",
    connectionId: "",
  });
  expect(created.statusCode, created.body).toBe(201);
  const doc = created.json();
  const payload = {
    baseRevision: doc.revision,
    mutationId: randomUUID(),
    sql: "select 2",
  };
  const saved = await s.request(
    "PATCH",
    `/api/editor-documents/${doc.id}`,
    payload,
  );
  expect(saved.json()).toMatchObject({ sql: "select 2", revision: 2 });
  expect(
    (
      await s.request("PATCH", `/api/editor-documents/${doc.id}`, payload)
    ).json(),
  ).toEqual(saved.json());
  expect(
    (
      await s.request("PATCH", `/api/editor-documents/${doc.id}`, {
        ...payload,
        mutationId: randomUUID(),
        sql: "select 3",
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await s.request("PATCH", `/api/editor-documents/${doc.id}`, {
        ...payload,
        sql: "select 4",
      })
    ).statusCode,
  ).toBe(409);
  await s.app.close();
  const next = await open(s.root);
  expect((await next.request("GET", "/api/editor-documents")).json()).toEqual([
    saved.json(),
  ]);
});
it("imports legacy tabs once without duplicating or overwriting newer server edits", async () => {
  const s = await open();
  const id = randomUUID();
  const body = {
    migrationId: "legacy-browser-1",
    documents: [
      { id, name: "old.sql", sql: "select 1", connectionId: "", revision: 7 },
    ],
  };
  const imported = await s.request(
    "POST",
    "/api/editor-documents/import",
    body,
  );
  expect(imported.statusCode, imported.body).toBe(200);
  expect(imported.json()[0]).toMatchObject({
    id,
    queryRevision: 7,
    revision: 1,
  });
  await s.request("PATCH", `/api/editor-documents/${id}`, {
    baseRevision: 1,
    mutationId: randomUUID(),
    sql: "select 2",
  });
  await s.request("POST", "/api/editor-documents/import", body);
  expect(
    (await s.request("GET", "/api/editor-documents")).json(),
  ).toMatchObject([{ id, sql: "select 2" }]);
});
it("recognizes the same project database across restarts but distinguishes a replacement file", async () => {
  const first = await open();
  const { workspaceId, workspaceBinding, instanceId } = first.session.json();
  expect(workspaceBinding).toMatch(/^[a-f0-9]{64}$/);
  await first.app.close();
  const restart = await open(first.root);
  expect(restart.session.json()).toMatchObject({ workspaceId, workspaceBinding });
  expect(restart.session.json().instanceId).not.toBe(instanceId);
  await restart.app.close();
  const database = join(first.root, ".miracle", "miracle.sqlite");
  cpSync(database, database + ".copy");
  renameSync(database + ".copy", database);
  const replacement = await open(first.root);
  expect(replacement.session.json().workspaceId).toBe(workspaceId);
  expect(replacement.session.json().workspaceBinding).not.toBe(workspaceBinding);
  const stale = await replacement.app.inject({
    method: "POST",
    url: "/api/boards",
    headers: {
      ...replacement.headers,
      "x-miracle-instance": replacement.session.json().instanceId,
      "x-miracle-workspace": workspaceId,
      "x-miracle-workspace-binding": workspaceBinding,
    },
    payload: { name: "Old tab", mutationId: randomUUID() },
  });
  expect(stale.statusCode).toBe(409);
  expect(stale.json().code).toBe("WORKSPACE_CHANGED");
});
it("isolates cookies by port and rejects an old instance header after a restart", async () => {
  const a = await open(undefined, 3001),
    b = await open(undefined, 3002);
  expect(a.headers.cookie.split("=")[0]).not.toBe(
    b.headers.cookie.split("=")[0],
  );
  expect(a.session.json().instanceId).toBeTruthy();
  const bad = await a.app.inject({
    url: "/api/project",
    headers: { ...a.headers, "x-miracle-instance": "old-instance" },
  });
  expect(bad.statusCode).toBe(409);
  expect(bad.json().code).toBe("INSTANCE_CHANGED");
  expect((await a.request("GET", "/api/project")).json()).toMatchObject({
    projectRoot: a.root,
    dataDir: join(a.root, ".miracle"),
  });
});
it("tags chat snapshots with the durable cursor while preserving their JSON shapes", async () => {
  const s = await open();
  const before = (await s.request("GET", "/api/chats")).headers["x-miracle-event-cursor"];
  const profile = (await s.request("POST", "/api/agent-profiles", {
    name: "Test", provider: "codex", command: "codex",
  })).json();
  const chat = (await s.request("POST", "/api/chats", { profileId: profile.id })).json();
  const list = await s.request("GET", "/api/chats");
  const history = await s.request("GET", `/api/chats/${chat.id}`);
  const state = await s.request("GET", "/api/agent-state");
  const cursor = list.headers["x-miracle-event-cursor"];
  expect(Number(cursor)).toBeGreaterThan(Number(before));
  expect(history.headers["x-miracle-event-cursor"]).toBe(cursor);
  expect(state.headers["x-miracle-event-cursor"]).toBe(cursor);
  expect(list.json()).toEqual([chat]);
  expect(history.json()).toEqual({ chat, messages: [], turns: [] });
  expect(state.json()).toEqual({ activeTurn: null, activeTurns: [] });
});

it("encrypts launch commands at rest and keeps chat provider fixed", async () => {
  const s = await open();
  const profile = await s.request("POST", "/api/agent-profiles", {
    name: "Local",
    provider: "codex",
    command: "MY_PRIVATE_VAR=very-private-value /bin/codex --model example",
  });
  expect(profile.statusCode, profile.body).toBe(201);
  expect(profile.json().trusted).toBe(true);
  const chat = await s.request("POST", "/api/chats", {
    profileId: profile.json().id,
  });
  expect(chat.statusCode, chat.body).toBe(201);
  expect(chat.json().provider).toBe("codex");
  expect(
    (
      await s.request("PATCH", `/api/agent-profiles/${profile.json().id}`, {
        name: "Changed",
        provider: "claude",
        command: "claude",
      })
    ).statusCode,
  ).toBe(409);
  expect(
    readFileSync(join(s.root, ".miracle/miracle.sqlite")).includes(
      Buffer.from("very-private-value"),
    ),
  ).toBe(false);
});

const waitFor = async <
  T extends { turns: { status: string; error?: string }[] },
>(
  read: () => Promise<T>,
  ok: (value: T) => boolean,
) => {
  let value: T | undefined;
  for (let i = 0; i < 150; i++) {
    value = await read();
    if (ok(value)) return value;
    const failed = value.turns.find((turn) => turn.status === "failed");
    if (failed) throw new Error(`Agent turn failed: ${JSON.stringify(failed)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(
    `Timed out waiting for agent state: ${JSON.stringify(value)}`,
  );
};
const fixtureCommand = (provider: string, scenario: string) =>
  `FIXTURE_PROVIDER=${provider} FIXTURE_SCENARIO=${scenario} '${process.execPath}' '${resolve("tests/fixtures/agents/provider.mjs")}'`;
it("persists native permissions locally per chat and requires an authenticated mode update", async () => {
  const s = await open();
  const profile = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Preferences fixture",
      provider: "codex",
      command: "codex",
    })
  ).json();
  const manual = (
    await s.request("POST", "/api/chats", { profileId: profile.id })
  ).json();
  const automatic = (
    await s.request("POST", "/api/chats", {
      profileId: profile.id,
      permissionMode: "auto",
    })
  ).json();
  expect(manual.permissionMode).toBe("manual");
  expect(automatic.permissionMode).toBe("auto");
  for (const payload of [{}, { permissionMode: "unknown" }, { permissionMode: null }, { workerShellMode: "full" }, { autoApprove: "legacy" }])
    expect(
      (await s.request("PATCH", `/api/chats/${manual.id}`, payload)).statusCode,
    ).toBe(400);
  expect(
    (
      await s.app.inject({
        method: "PATCH",
        url: `/api/chats/${manual.id}`,
        payload: { permissionMode: "auto" },
        headers: { host: "127.0.0.1:3001" },
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await s.app.inject({
        method: "PATCH",
        url: `/api/chats/${manual.id}`,
        payload: { permissionMode: "auto" },
        headers: { ...s.headers, "x-csrf-token": "invalid" },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await s.request("PATCH", `/api/chats/${manual.id}`, { permissionMode: "auto" })
    ).json(),
  ).toMatchObject({
    id: manual.id,
    permissionMode: "auto",
  });
  expect(
    (
      await s.request("PATCH", `/api/chats/${automatic.id}`, {
        permissionMode: "manual",
      })
    ).json(),
  ).toMatchObject({
    id: automatic.id,
    permissionMode: "manual",
  });
  await s.app.close();
  const reopened = await open(s.root);
  expect(
    (await reopened.request("GET", `/api/chats/${manual.id}`)).json().chat
      .permissionMode,
  ).toBe("auto");
  expect(
    (await reopened.request("GET", `/api/chats/${automatic.id}`)).json().chat
      .permissionMode,
  ).toBe("manual");
});
it.each(["manual", "auto", "full"])(
  "forwards explicit provider approvals and locks permission mode during a %s turn",
  async (permissionMode) => {
    const s = await open();
    const profile = (await s.request("POST", "/api/agent-profiles", {
      name: "Approval fixture", provider: "codex",
      command: fixtureCommand("codex", "elicitation-pair"),
    })).json();
    const chat = (await s.request("POST", "/api/chats", {
      profileId: profile.id, permissionMode,
    })).json();
    const path = `/api/chats/${chat.id}`;
    const read = async () => (await s.request("GET", path)).json();
    await s.request("POST", path + "/messages", {
      content: "Go", clientRequestId: randomUUID(), context: {},
    });
    for (let i = 0; i < 2; i++) {
      const current = await waitFor(read, c => c.messages.some((m: any) =>
        m.role === "approval" && !m.details.resolved));
      expect(current.turns[0].status).toBe("waiting");
      const next = permissionMode === "full" ? "manual" : "full";
      expect((await s.request("PATCH", path, { permissionMode: next })).statusCode).toBe(409);
      const approval = current.messages.find((m: any) => m.role === "approval" && !m.details.resolved);
      const url = `/api/agent-approvals/${approval.details.approvalId}`;
      expect((await s.request("POST", url, { decision: "allow" })).statusCode).toBe(200);
      expect((await s.request("POST", url, { decision: "deny" })).statusCode).toBe(409);
    }
    const done = await waitFor(read, c => c.turns[0]?.status === "completed");
    expect(done.chat.permissionMode).toBe(permissionMode);
    const approvals = done.messages.filter((m: any) => m.role === "approval");
    expect(approvals).toHaveLength(2);
    for (const approval of approvals) {
      expect(approval.details).toMatchObject({
        method: "mcpServer/elicitation/request", serverName: "reports",
        resolved: true, decision: "allow",
      });
      expect(approval.details.automatic).toBeUndefined();
    }
  },
);
it("routes Codex native command, file and permission requests without elevating legacy chats", async () => {
  const s = await open();
  const trace = join(s.root, "managed-approvals.jsonl");
  const profile = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Managed approvals fixture",
      provider: "codex",
      command: `FIXTURE_TRACE='${trace}' ${fixtureCommand("codex", "permissions")}`,
    })
  ).json();
  const chat = (
    await s.request("POST", "/api/chats", {
      profileId: profile.id,
    })
  ).json();
  const db = s.app.miracle.db;
  db.query("UPDATE agent_chats SET auto_approve=1 WHERE id=?1", [chat.id]);
  db.query("INSERT INTO app_settings(key,value) VALUES(?1,?2)", [
    "agent-shell:" + chat.id, JSON.stringify({ shellMode: "full", workerShellMode: "full" }),
  ]);
  const turn = await s.request("POST", `/api/chats/${chat.id}/messages`, {
    content: "Try native writes",
    clientRequestId: randomUUID(),
  });
  expect(turn.statusCode, turn.body).toBe(202);
  const read = async () => (await s.request("GET", `/api/chats/${chat.id}`)).json();
  for (const method of ["commandExecution", "fileChange", "permissions"]) {
    const state = await waitFor(read, c => c.messages.some((m: any) =>
      m.role === "approval" && !m.details.resolved));
    const { details } = state.messages.find((m: any) => m.role === "approval" && !m.details.resolved);
    expect(details.method).toBe(`item/${method}/requestApproval`);
    if (method === "commandExecution") expect(details.command).toBe("pwd");
    await s.request("POST", `/api/agent-approvals/${details.approvalId}`, { decision: "deny" });
  }
  const done = await waitFor(read, c => c.turns[0]?.status === "completed");
  expect(done.chat.permissionMode).toBe("manual");
  const wire = readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).wire);
  expect(wire.find((m) => m?.method === "thread/start").params.sandbox).toBe("read-only");
  for (const id of [101, "approval-file"])
    expect(wire.find((m) => m?.id === id && m.result).result).toEqual({ decision: "decline" });
  expect(wire.find((m) => m?.id === "permissions" && m.result).result).toEqual({
    permissions: {},
    scope: "turn",
  });
});
it("migrates existing chats with manual approvals and preserves the preference on repeated startup", async () => {
  const s = await open();
  const profile = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Legacy fixture",
      provider: "codex",
      command: "codex",
    })
  ).json();
  const chat = (
    await s.request("POST", "/api/chats", { profileId: profile.id })
  ).json();
  const db = s.app.miracle.db;
  const columns = new Set(
    db
      .query("PRAGMA table_info(agent_chats)")
      .rows.map((column: any) => column.name),
  );
  for (const name of [
    "auto_approve",
    "model_settings_json",
    "native_session_reset",
  ])
    if (columns.has(name))
      db.sqlite.exec(`ALTER TABLE agent_chats DROP COLUMN ${name}`);
  // Recreate the actual version-four shape, including removal of later SQL
  // ownership storage and per-chat model settings.
  db.sqlite.exec(
    "ALTER TABLE connections DROP COLUMN jdbc_options_encrypted; DROP TABLE markdown_result_refs; DROP TABLE connection_metadata_pages; DROP TABLE IF EXISTS project_documents; DROP TABLE IF EXISTS agent_query_runs; DROP TABLE IF EXISTS agent_images; PRAGMA user_version=4",
  );
  await s.app.close();
  const migrated = await open(s.root);
  expect(
    (await migrated.request("GET", `/api/chats/${chat.id}`)).json().chat
      .permissionMode,
  ).toBe("manual");
  expect(
    (
      await migrated.request("PATCH", `/api/chats/${chat.id}`, {
        permissionMode: "auto",
      })
    ).statusCode,
  ).toBe(200);
  await migrated.app.close();
  const reopened = await open(s.root);
  expect(
    (await reopened.request("GET", `/api/chats/${chat.id}`)).json().chat
      .permissionMode,
  ).toBe("auto");
});
it.each([false, true])(
  "runs a persisted conversation independently of the browser and deduplicates sends (delayed stdout: %s)",
  async (delayedStdout) => {
    const s = await open();
    let command = fixtureCommand("claude", "normal");
    if (delayedStdout) {
      const preload = join(s.root, "delayed-stdout.cjs");
      // Pipes can flush asynchronously. Force queued writes so process.exit cannot
      // accidentally appear safe merely because this runner drains stdout quickly.
      writeFileSync(
        preload,
        `
      const originalWrite = process.stdout._write;
      process.stdout._write = function (...args) {
        setTimeout(() => originalWrite.apply(this, args), 25);
      };
    `,
      );
      command = `NODE_OPTIONS='--require=${preload}' ${command}`;
    }
    const profile = (
      await s.request("POST", "/api/agent-profiles", {
        name: "Fixture",
        provider: "claude",
        command,
      })
    ).json();
    const chat = (
      await s.request("POST", "/api/chats", { profileId: profile.id })
    ).json();
    const payload = {
      content: "Read the fixture",
      clientRequestId: randomUUID(),
      context: {},
    };
    const sent = await s.request(
      "POST",
      `/api/chats/${chat.id}/messages`,
      payload,
    );
    expect(sent.statusCode, sent.body).toBe(202);
    const duplicate = await s.request(
      "POST",
      `/api/chats/${chat.id}/messages`,
      payload,
    );
    expect(duplicate.json().id).toBe(sent.json().id);
    const conversation = await waitFor(
      async () => (await s.request("GET", `/api/chats/${chat.id}`)).json(),
      (c) => c.turns[0]?.status === "completed",
    );
    expect(
      conversation.messages.filter((m: any) => m.role === "user"),
    ).toHaveLength(1);
    expect(
      conversation.messages.find((m: any) => m.role === "assistant").content,
    ).toBe("Hello 🌍");
    await s.app.close();
    const again = await open(s.root);
    expect(
      (await again.request("GET", `/api/chats/${chat.id}`)).json().messages,
    ).toEqual(conversation.messages);
  },
);
it("enforces one active turn per chat and cancels only the selected chat", async () => {
  const s = await open();
  const p = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Fixture",
      provider: "codex",
      command: fixtureCommand("codex", "elicitation-empty"),
    })
  ).json();
  const c = (await s.request("POST", "/api/chats", { profileId: p.id })).json();
  const sent = await s.request("POST", `/api/chats/${c.id}/messages`, {
    content: "Go",
    clientRequestId: randomUUID(),
    context: {},
  });
  expect(sent.statusCode, sent.body).toBe(202);
  const waiting = await waitFor(
    async () => (await s.request("GET", `/api/chats/${c.id}`)).json(),
    (v) => v.turns[0]?.status === "waiting",
  );
  expect(
    (
      await s.request("POST", `/api/chats/${c.id}/messages`, {
        content: "duplicate active",
        clientRequestId: randomUUID(),
        context: {},
      })
    ).statusCode,
  ).toBe(409);
  expect(
    waiting.messages.find((m: any) => m.role === "approval").details.approvalId,
  ).toBeTruthy();
  const other = (await s.request("POST", "/api/chats", { profileId: p.id })).json();
  const second = await s.request("POST", `/api/chats/${other.id}/messages`, {
    content: "Independent task",
    clientRequestId: randomUUID(),
    context: {},
  });
  expect(second.statusCode, second.body).toBe(202);
  expect((await s.request("GET", "/api/agent-state")).json()).toMatchObject({
    activeTurn: { id: sent.json().id },
    activeTurns: [
      { id: sent.json().id, chatId: c.id, status: "waiting" },
      { id: second.json().id, chatId: other.id },
    ],
  });
  expect(
    (await s.request("POST", `/api/agent-turns/${sent.json().id}/cancel`, {}))
      .statusCode,
  ).toBe(200);
  expect(
    (await s.request("GET", "/api/agent-state")).json(),
  ).toMatchObject({
    activeTurn: { id: second.json().id },
    activeTurns: [{ id: second.json().id }],
  });
  expect(
    (await s.request("GET", `/api/chats/${c.id}`)).json().turns[0].status,
  ).toBe("cancelled");
  await s.request("POST", `/api/agent-turns/${second.json().id}/cancel`, {});
  expect((await s.request("GET", "/api/agent-state")).json()).toEqual({
    activeTurn: null,
    activeTurns: [],
  });
});

it("guards query and board deletion against newer revisions and deduplicates retries", async () => {
  const s = await open();
  const connection = (
    await s.request("POST", "/api/connections", {
      name: "Fixture",
      engine: "clickhouse",
      url: "http://127.0.0.1:18123",
      username: "default",
      password: "",
      database: "demo",
    })
  ).json();
  for (const kind of ["queries", "boards"]) {
    const payload =
      kind === "queries"
        ? { name: "Original", sql: "select 1", connectionId: connection.id }
        : {
            name: "Original",
            document: { schemaVersion: 1, nodes: [], edges: [] },
          };
    const created = (await s.request("POST", `/api/${kind}`, payload)).json();
    const updated = await s.request("PATCH", `/api/${kind}/${created.id}`, {
      ...payload,
      name: "Agent edit",
      baseRevision: created.revision,
    });
    expect(updated.statusCode, updated.body).toBe(200);
    const stale = await s.request("DELETE", `/api/${kind}/${created.id}`, {
      baseRevision: created.revision,
      mutationId: randomUUID(),
    });
    expect(stale.statusCode, stale.body).toBe(409);
    const deletion = {
      baseRevision: updated.json().revision,
      mutationId: randomUUID(),
    };
    expect(
      (await s.request("DELETE", `/api/${kind}/${created.id}`, deletion))
        .statusCode,
    ).toBe(200);
    expect(
      (await s.request("DELETE", `/api/${kind}/${created.id}`, deletion))
        .statusCode,
    ).toBe(200);
  }
});

it("publishes approval resolution before a later prompt and persists cancellation resolution", async () => {
  const s = await open();
  const profile = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Approval fixture",
      provider: "codex",
      command: fixtureCommand("codex", "elicitation-pair"),
    })
  ).json();
  const chat = (
    await s.request("POST", "/api/chats", { profileId: profile.id })
  ).json();
  const turn = (
    await s.request("POST", `/api/chats/${chat.id}/messages`, {
      content: "Go",
      clientRequestId: randomUUID(),
      context: {},
    })
  ).json();
  const c = await waitFor(
    async () => (await s.request("GET", `/api/chats/${chat.id}`)).json(),
    (c) => c.turns[0]?.status === "waiting",
  );
  const prompt = c.messages.find((m: any) => m.role === "approval");
  const answer = await s.request(
    "POST",
    `/api/agent-approvals/${prompt.details.approvalId}`,
    { decision: "allow" },
  );
  expect(answer.statusCode, answer.body).toBe(200);
  const events = (s.app as any).miracle.db
    .query("SELECT payload FROM project_events WHERE type='agent.event'")
    .rows.map((r: any) => JSON.parse(r.payload));
  expect(
    events.some(
      (m: any) => m.id === prompt.id && m.details?.decision === "allow",
    ),
  ).toBe(true);
  await waitFor(
    async () => (await s.request("GET", `/api/chats/${chat.id}`)).json(),
    (c) => c.messages.filter((m: any) => m.role === "approval").length === 2,
  );
  await s.request("POST", `/api/agent-turns/${turn.id}/cancel`, {});
  const done = (await s.request("GET", `/api/chats/${chat.id}`)).json();
  expect(
    done.messages
      .filter((m: any) => m.role === "approval")
      .every((m: any) => m.details?.resolved === true),
  ).toBe(true);
});

it("marks all running and waiting chats interrupted on restart without replay", async () => {
  const s = await open();
  const profile = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Fixture",
      provider: "claude",
      command: fixtureCommand("claude", "normal"),
    })
  ).json();
  const turns = [];
  for (const status of ["running", "waiting"]) {
    const chat = (
      await s.request("POST", "/api/chats", { profileId: profile.id })
    ).json();
    const turnId = randomUUID();
    (s.app as any).miracle.db.query(
      "INSERT INTO agent_turns(id,chat_id,request_id,status,context_json,created_at) VALUES(?1,?2,?3,?4,'{}',?5)",
      [turnId, chat.id, randomUUID(), status, new Date().toISOString()],
    );
    turns.push({ id: turnId, chatId: chat.id });
  }
  await s.app.close();
  const next = await open(s.root);
  for (const turn of turns) {
    const conversation = (
      await next.request("GET", `/api/chats/${turn.chatId}`)
    ).json();
    expect(conversation.turns).toMatchObject([{ ...turn, status: "interrupted" }]);
    expect(
      conversation.messages.filter((m: any) => m.role === "assistant"),
    ).toHaveLength(0);
  }
  expect((await next.request("GET", "/api/agent-state")).json()).toEqual({
    activeTurn: null,
    activeTurns: [],
  });
});

it("drops native access and requires profile confirmation on a copied project", async () => {
  const s = await open();
  const profile = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Fixture",
      provider: "claude",
      command: fixtureCommand("claude", "normal"),
    })
  ).json();
  const chat = (
    await s.request("POST", "/api/chats", {
      profileId: profile.id,
      permissionMode: "full",
    })
  ).json();
  await s.app.close();
  const copiedRoot = dir();
  cpSync(join(s.root, ".miracle"), join(copiedRoot, ".miracle"), {
    recursive: true,
  });
  const copied = await open(copiedRoot);
  expect(copied.session.json().workspaceId).toBe(s.session.json().workspaceId);
  expect((await copied.request("GET", `/api/chats/${chat.id}`)).json().chat.permissionMode).toBe("manual");
  const oldTab = await copied.app.inject({
    method: "POST",
    url: "/api/boards",
    headers: {
      ...copied.headers,
      "x-miracle-workspace": s.session.json().workspaceId,
      "x-miracle-instance": s.session.json().instanceId,
    },
    payload: { name: "Stale tab" },
  });
  expect(oldTab.statusCode).toBe(409);
  expect(oldTab.json().code).toBe("INSTANCE_CHANGED");
  expect((await copied.request("GET", "/api/boards")).json()).toEqual([]);
  expect(
    (await copied.request("GET", "/api/agent-profiles")).json()[0].trusted,
  ).toBe(false);
  expect(
    (
      await copied.request("POST", `/api/chats/${chat.id}/messages`, {
        content: "Go",
        clientRequestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await copied.request(
        "POST",
        `/api/agent-profiles/${profile.id}/trust`,
        {},
      )
    ).json().trusted,
  ).toBe(true);
});

it("starts a fresh native session with transcript when the saved session is missing", async () => {
  const s = await open(),
    trace = join(s.root, "resume trace.jsonl");
  const profile = (
    await s.request("POST", "/api/agent-profiles", {
      name: "Fixture",
      provider: "codex",
      command: `FIXTURE_TRACE='${trace}' ${fixtureCommand("codex", "normal")}`,
    })
  ).json();
  const chat = (
    await s.request("POST", "/api/chats", { profileId: profile.id })
  ).json();
  const db = (s.app as any).miracle.db;
  db.query("UPDATE agent_chats SET native_session_id='missing' WHERE id=?1", [
    chat.id,
  ]);
  db.query(
    "INSERT INTO agent_messages(id,chat_id,role,content,created_at) VALUES(?1,?2,'assistant','Previous task completed: ORBIT',?3)",
    [randomUUID(), chat.id, new Date().toISOString()],
  );
  await s.request("POST", `/api/chats/${chat.id}/messages`, {
    content: "Continue",
    clientRequestId: randomUUID(),
  });
  const c = await waitFor(
    async () => {
      const value = (await s.request("GET", `/api/chats/${chat.id}`)).json();
      for (const m of value.messages.filter(
        (m: any) => m.role === "approval" && !m.details.resolved,
      ))
        await s.request(
          "POST",
          `/api/agent-approvals/${m.details.approvalId}`,
          { decision: "allow" },
        );
      return value;
    },
    (c) => c.turns[0]?.status === "completed",
  );
  expect(
    c.messages.some(
      (m: any) =>
        m.role === "system" &&
        m.content.includes("Исходная сессия CLI недоступна"),
    ),
  ).toBe(true);
  const wire = readFileSync(trace, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line).wire)
    .filter(Boolean);
  expect(wire.filter((m) => m.method === "thread/resume")).toHaveLength(1);
  expect(wire.filter((m) => m.method === "turn/start")).toHaveLength(1);
  expect(
    wire.find((m) => m.method === "turn/start").params.input[0].text,
  ).toContain("Previous task completed: ORBIT");
});

it.each([
  "https://jupyter.example/user/analysis/",
  "http://10.23.1.4:8888/user/analysis/",
])("reopens a saved Jupyter profile for %s after restart using its ID and protects stored tokens", async (baseUrl) => {
  const s = await open();
  const url = "/api/jupyter/profiles";
  const { name, ...target } = {
    name: "Analysis",
    sshHost: "analysis",
    sshPort: 2322,
    baseUrl,
  };
  const token = "test-jupyter-profile-secret";
  expect((await s.request("GET", url)).json()).toEqual([]);
  const created = await s.request("POST", url, { name, ...target, token });
  expect(created.statusCode).toBe(200);
  const profile = created.json();
  expect(profile).toEqual({
    id: expect.any(String),
    name,
    ...target,
    hasToken: true,
  });
  const stored = s.app.miracle.db.query(
    "SELECT value FROM app_settings WHERE key=?1",
    ["jupyter-profile:" + profile.id],
  ).rows[0].value;
  expect(stored).not.toContain(token);
  expect(stored).not.toContain(target.sshHost);
  const box = new SecretBox(loadKey(join(s.root, ".miracle"), false));
  const persistedScope = JSON.parse(box.decrypt(stored)).profileScope;
  await s.app.close();

  const reopened = await open(s.root);
  expect((await reopened.request("GET", url)).json()).toEqual([profile]);
  const item = url + "/" + profile.id;
  const connect = vi
    .spyOn(JupyterService.prototype, "connect")
    .mockImplementation(async (_target, profileScope) => ({
      id: "live-session", kernels: [], fileScope: "fixture", profileScope,
    }));
  try {
    const scope = async () => {
      const response = await reopened.request("POST", item + "/connect");
      expect(response.statusCode).toBe(200);
      return response.json().profileScope;
    };
    const originalScope = await scope();
    expect(originalScope).toMatch(/^[a-f0-9-]{36}$/);
    expect(originalScope).toBe(persistedScope);
    expect(
      (
        await reopened.request("PUT", item, { name: "Renamed", ...target, baseUrl: baseUrl + "lab" })
      ).json(),
    ).toMatchObject({ name: "Renamed", hasToken: true });
    expect(await scope()).toBe(originalScope);
    expect(connect).toHaveBeenLastCalledWith({ ...target, token }, originalScope);
    expect(
      (
        await reopened.request("PUT", item, {
          name,
          ...target,
          sshHost: "other",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await reopened.request("PUT", item, { name, ...target, token: "" })
      ).json().hasToken,
    ).toBe(false);
    const clearedScope = await scope();
    expect(clearedScope).not.toBe(originalScope);
    expect(connect).toHaveBeenLastCalledWith({ ...target, token: "" }, clearedScope);
    const changed = await reopened.request("PUT", item, { ...target, name, sshHost: "other" });
    expect(changed.statusCode).toBe(200);
    const otherScope = await scope();
    expect(otherScope).not.toBe(clearedScope);
    expect(connect).toHaveBeenLastCalledWith({ ...target, sshHost: "other" }, otherScope);
    expect((await reopened.request("DELETE", item)).statusCode).toBe(200);
    expect((await reopened.request("GET", url)).json()).toEqual([]);
    expect((await reopened.request("POST", item + "/connect")).statusCode).toBe(
      404,
    );
  } finally {
    connect.mockRestore();
  }
});

it.each([
  { decision: "clear", token: "", hasToken: false },
  { decision: "replace", token: "replacement-test-token", hasToken: true },
])(
  "requires an explicit decision to $decision a legacy HTTP Jupyter token on upgrade",
  async ({ token, hasToken }) => {
    const s = await open();
    const id = randomUUID();
    const legacy = {
      name: "Analysis",
      sshHost: "analysis",
      baseUrl: "http://legacy.example/user/me/",
      token: "old-test-token",
    };
    const box = new SecretBox(loadKey(join(s.root, ".miracle"), false));
    const key = "jupyter-profile:" + id;
    const stored = box.encrypt(JSON.stringify(legacy));
    s.app.miracle.db.query(
      "INSERT INTO app_settings(key,value) VALUES(?1,?2)",
      [key, stored],
    );
    const url = "/api/jupyter/profiles/" + id;
    const connect = vi.spyOn(JupyterService.prototype, "connect").mockImplementation(async (_target, profileScope) =>
      ({ id: "live-session", kernels: [], fileScope: "fixture", profileScope }));
    try {
      expect((await s.request("POST", url + "/connect")).json().profileScope).toBe(id);
    } finally {
      connect.mockRestore();
    }
    const updated = {
      name: legacy.name,
      sshHost: legacy.sshHost,
      baseUrl: "https://legacy.example/user/me/",
    };
    const rejected = await s.request("PUT", url, updated);
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error).toBe(
      "Для нового адреса введите токен или удалите сохранённый.",
    );
    expect(
      s.app.miracle.db.query("SELECT value FROM app_settings WHERE key=?1", [
        key,
      ]).rows[0].value,
    ).toBe(stored);
    const saved = await s.request("PUT", url, { ...updated, token });
    expect(saved.json()).toEqual({ id, ...updated, hasToken });
  },
);

it("stores a direct Jupyter landing link without exposing its token and isolates destination changes", async () => {
  const s = await open();
  const url = "/api/jupyter/profiles";
  const token = "jupyter-direct-secret";
  const baseUrl = "https://example.test/team/tree/user/tree/";
  const fields = { name: "Direct", transport: "direct", baseUrl };
  const created = await s.request("POST", url, {
    ...fields, baseUrl: baseUrl + "lab/tree/demo.ipynb?token=" + token,
  });
  const expected = { ...fields, id: expect.any(String), hasToken: true };
  expect(created.json()).toEqual(expected);
  expect((await s.request("GET", url)).json()).toEqual([expected]);
  const id = created.json().id;
  const item = url + "/" + id;
  const ciphertext = () => s.app.miracle.db.query("SELECT value FROM app_settings WHERE key=?1", ["jupyter-profile:" + id]).rows[0].value;
  const box = new SecretBox(loadKey(join(s.root, ".miracle"), false));
  const read = () => JSON.parse(box.decrypt(ciphertext()));
  const saved = read();
  expect(saved).toMatchObject({ baseUrl, token });
  expect(ciphertext()).not.toContain(token);
  for (const change of [{ baseUrl: "https://other.example/" }, { transport: "ssh", sshHost: "host" }]) {
    expect((await s.request("PUT", item, { ...fields, ...change })).statusCode).toBe(400);
    expect(read()).toEqual(saved);
  }
  expect((await s.request("PUT", item, { ...fields, baseUrl: baseUrl + "tree", name: "Renamed" })).json()).toMatchObject({ hasToken: true });
  expect(read().profileScope).toBe(saved.profileScope);
  expect((await s.request("PUT", item, { ...fields, transport: "ssh", sshHost: "host", token: "" })).json()).toMatchObject({ transport: "ssh", hasToken: false });
  expect(read().profileScope).not.toBe(saved.profileScope);
  const rejected = await s.request("PUT", item, { ...fields, baseUrl: "http://example.test/?token=" + token });
  expect(rejected.statusCode).toBe(400);
  expect(rejected.body).not.toContain(token);
  expect((await s.request("DELETE", item)).statusCode).toBe(200);
  expect((await s.request("GET", url)).json()).toEqual([]);
});

it("normalizes pasted Jupyter links on one-time connections and validates direct HTTP", async () => {
  const s = await open();
  const connect = vi.spyOn(JupyterService.prototype, "connect").mockResolvedValue({
    id: "session", kernels: [], fileScope: "fixture",
  });
  const url = "/api/jupyter/connections";
  try {
    for (const host of ["localhost", "127.1.2.3", "[::1]"]) {
      const baseUrl = "http://" + host + ":8888/proxy/";
      expect((await s.request("POST", url, {
        transport: "direct", baseUrl: baseUrl + "tree/test.ipynb?token=pasted%2Btoken#cell",
      })).statusCode).toBe(200);
      expect(connect).toHaveBeenLastCalledWith({ transport: "direct", baseUrl, token: "pasted+token" });
    }
    const baseUrl = "https://example.test/user/alice/";
    expect((await s.request("POST", url, { transport: "direct", baseUrl: baseUrl + "lab?token=pasted", token: "" })).statusCode).toBe(200);
    expect(connect).toHaveBeenLastCalledWith({ transport: "direct", baseUrl, token: "" });
    for (const address of ["http://localhost.example/", "https://login:password@example.test/", "https://example.test/?other=1&"]) {
      const response = await s.request("POST", url, { transport: "direct", baseUrl: address + (address.endsWith("&") ? "" : "?") + "token=private-test" });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain("private-test");
    }
    expect(connect).toHaveBeenCalledTimes(4);
  } finally {
    connect.mockRestore();
  }
});

it.each(["/proxy/tree/team/", "/proxy/lab/tree/", "/user/lab/", "/proxy/lab/lab"])(
  "preserves a legacy SSH API prefix %s and never carries its credential to a shorter prefix",
  async (path) => {
    const s = await open();
    const id = randomUUID();
    const root = "https://example.test";
    const original = { name: "Old SSH", sshHost: "host", baseUrl: root + path, token: "legacy-secret" };
    const canonical = path === "/proxy/lab/lab" ? root + "/proxy/lab/" : original.baseUrl;
    const box = new SecretBox(loadKey(join(s.root, ".miracle"), false));
    s.app.miracle.db.query("INSERT INTO app_settings(key,value) VALUES(?1,?2)", [
      "jupyter-profile:" + id, box.encrypt(JSON.stringify(original)),
    ]);
    const url = "/api/jupyter/profiles/" + id;
    const connect = vi.spyOn(JupyterService.prototype, "connect").mockResolvedValue({
      id: "session", kernels: [], fileScope: "fixture",
    });
    try {
      const editable = { name: "Renamed", sshHost: "host", baseUrl: canonical };
      expect((await s.request("PUT", url, editable)).statusCode).toBe(200);
      expect((await s.request("PUT", url, { ...editable, baseUrl: root + "/proxy/" })).statusCode).toBe(400);
      expect((await s.request("POST", url + "/connect")).statusCode).toBe(200);
      expect(connect).toHaveBeenLastCalledWith({
        sshHost: "host", baseUrl: canonical, token: original.token,
      }, id);
    } finally {
      connect.mockRestore();
    }
  },
);
