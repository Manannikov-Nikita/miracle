import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db";
import { ProjectDocuments } from "../src/server/project-documents";
import { ProjectStore } from "../src/server/project-store";
import { SecretBox } from "../src/server/secrets";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { startAgentTurn } from "../src/server/agents/adapter";
import { callMiracleTool } from "../src/server/agents/tools";
import { miracleToolSummary } from "../src/server/agents/tool-activity";

vi.mock("../src/server/agents/adapter", () => ({ startAgentTurn: vi.fn() }));
let root: string,
  db: Database,
  store: ProjectStore,
  manager: AgentManager,
  chatId: string;
let finish: () => void;
let services: AgentToolServices;

it("keeps qualified table names and counts without exposing SQL, values or board content", () => {
  expect(miracleToolSummary("read_schema", { items: [] }, {
    catalog: "lake", schema: "sales", table: "orders",
  })).toEqual({ schemaTable: "lake.sales.orders", summary: "Получено объектов: 0" });
  expect(miracleToolSummary("run_query", {
    rowCount: 0, status: "completed", preview: [["secret"]],
  }, { sql: "private" })).toEqual({
    summary: "Запрос выполнен", queryStatus: "completed", rowCount: 0,
  });
  expect(miracleToolSummary("board_patch", { revision: 3 }, { operations: [
    { type: "add_node", content: "private" }, { type: "move_node" }, { type: "add_node" },
  ] })).toEqual({ summary: "Версия 3", addedNodes: 2 });
});
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-tool-activity-")));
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
  services = {
    connections: vi.fn(() => []),
    schema: vi.fn(async () => ({ items: [] })),
    run: vi.fn(),
    exportFile: vi.fn(),
    materializeResult: vi.fn(),
    status: vi.fn(),
    cancel: vi.fn(),
    result: vi.fn(),
    rows: vi.fn(),
  };
  const operations = new WorkspaceOperations(store, async () => {});
  store.documents = new ProjectDocuments(store, operations);
  manager = new AgentManager(
    store,
    operations,
    services,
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
  const profile = store.saveProfile({
    name: "Test",
    provider: "codex",
    command: "codex",
  });
  chatId = store.createChat({ profileId: profile.id }).id;
  manager.start(chatId, {
    content: "Inspect the project",
    context: {},
    clientRequestId: randomUUID(),
  });
  await Promise.resolve();
});
afterEach(async () => {
  finish?.();
  await manager.close();
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
const actions = () =>
  store
    .conversation(chatId)
    .messages.filter((message) => message.role === "action");
const call = (name: string, args: unknown = {}) =>
  callMiracleTool(manager, manager.active!, name, args);

it("keeps shell execution out of the parent and reader MCP catalogs", async () => {
  const active = manager.active!;
  for (const helper of [false, true])
    expect(manager.availableTools(active, helper).some(t => t.name === "run_shell")).toBe(false);
  await expect(call("run_shell", { command: "pwd" })).rejects.toThrow();
  expect(() => manager.updateChat(chatId, { permissionMode: "full" })).toThrow(/завершения задачи/);
});

it("cancels a pending native command when the turn stops", async () => {
  const active = manager.active!;
  const permission = manager.requestPermission(active, {
    tool_name: "Bash", input: { command: "pwd" },
  });
  const [id] = active.approvals.keys();
  expect(store.conversation(chatId).messages.at(-1)?.details)
    .toMatchObject({ tool: "Bash", input: { command: "pwd" } });
  await manager.cancel(active.turn.id);
  await expect(permission).resolves.toMatchObject({ behavior: "deny" });
  expect(() => manager.respond(id, "allow")).toThrow(/не активен/);
});

it("persists a running step before asynchronous work and completes the same call identity", async () => {
  let resolve!: (value: unknown) => void;
  vi.mocked(services.schema).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = call("read_schema", { connectionId: randomUUID() });
  expect(actions()).toHaveLength(1);
  expect(actions()[0].details).toMatchObject({
    source: "miracle",
    tool: "read_schema",
    phase: "started",
    status: "running",
  });
  resolve({ items: [{ name: "orders" }, { name: "customers" }] });
  await pending;
  const records = actions();
  expect(records).toHaveLength(2);
  expect(records[1].details).toMatchObject({
    id: records[0].details!.id,
    phase: "completed",
    status: "completed",
    summary: "Получено объектов: 2",
  });
  expect(records[1].details!.durationMs).toBeGreaterThanOrEqual(0);
});

it("keeps identical repeated tool calls distinct and reloads their lifecycle metadata", async () => {
  await call("list_connections");
  await call("list_connections");
  const records = actions();
  expect(records).toHaveLength(4);
  expect(records[0].details!.id).toBe(records[1].details!.id);
  expect(records[2].details!.id).toBe(records[3].details!.id);
  expect(records[0].details!.id).not.toBe(records[2].details!.id);
  expect(
    store
      .since(0)
      .filter(
        (event) =>
          event.type === "agent.event" &&
          (event.data as { role?: string }).role === "action",
      ),
  ).toHaveLength(4);
});

it("records invalid tool arguments without persisting the submitted payload", async () => {
  await expect(
    call("read_schema", { connectionId: "secret-token", sql: "private SQL" }),
  ).rejects.toThrow();
  expect(actions()).toHaveLength(2);
  expect(actions()[1].details).toMatchObject({
    phase: "completed",
    status: "failed",
    summary: "Некорректные параметры действия",
  });
  expect(JSON.stringify(actions())).not.toMatch(/secret-token|private SQL/);
});

it("identifies the invalid board field in the journal without logging its value", async () => {
  const board = manager.operations.createBoard({ name: "test" });
  await expect(
    call("board_patch", {
      id: board.id,
      baseRevision: board.revision,
      mutationId: randomUUID(),
      operations: [
        {
          type: "add_node",
          node: {
            id: "n",
            type: "artifact",
            position: { x: "PRIVATE_COORDINATE", y: 0 },
            data: { title: "PRIVATE_TITLE", kind: "note" },
          },
        },
      ],
    }),
  ).rejects.toThrow();
  const summary = actions().at(-1)?.details?.summary;
  expect(summary).toEqual(expect.stringContaining("position.x"));
  expect(summary).toMatch(/число|number/i);
  expect(JSON.stringify(actions())).not.toMatch(
    /PRIVATE_COORDINATE|PRIVATE_TITLE/,
  );
});

it("shows the missing dimensions when a resize has no new size", async () => {
  const board = manager.operations.createBoard({
    name: "test",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          id: "n",
          type: "artifact",
          position: { x: 0, y: 0 },
          data: { kind: "note", title: "Test" },
        },
      ],
      edges: [],
    },
  });
  await expect(
    call("board_spatial", {
      id: board.id,
      baseRevision: board.revision,
      mutationId: randomUUID(),
      operations: [{ type: "resize", id: "n" }],
    }),
  ).rejects.toMatchObject({ code: "BOARD_RESIZE_DIMENSIONS" });
  expect(actions().at(-1)?.details?.summary).toMatch(/width.*height/);
});

it("keeps execution errors generic even when the service error contains credentials and SQL", async () => {
  vi.mocked(services.schema).mockRejectedValue(
    new Error("password=hidden SELECT private FROM data"),
  );
  await expect(
    call("read_schema", { connectionId: randomUUID() }),
  ).rejects.toThrow("password=hidden");
  expect(actions()[1].details).toMatchObject({
    status: "failed",
    summary: "Не удалось выполнить действие",
  });
  expect(JSON.stringify(actions())).not.toMatch(/hidden|SELECT private/);
});

it("bounds named resource summaries and never copies connection credentials", async () => {
  vi.mocked(services.connections).mockReturnValue(
    Array.from({ length: 20 }, (_, i) => ({
      id: randomUUID(),
      name: `Connection ${i} ${"x".repeat(500)}`,
      password: "DO_NOT_LOG",
      url: "https://user:password@example.test",
    })),
  );
  await call("list_connections");
  const details = actions()[1].details!;
  expect(details.summary).toBe("Найдено подключений: 20");
  expect(details.resources).toHaveLength(6);
  expect(
    (details.resources as { label: string }[]).every(
      (value) => value.label.length <= 120,
    ),
  ).toBe(true);
  expect(JSON.stringify(actions())).not.toMatch(/DO_NOT_LOG|https:|password/);
});

it("reports only the returned result page row count, without row contents or SQL", async () => {
  vi.mocked(services.result).mockResolvedValue({
    id: randomUUID(),
    rowCount: 1000,
    columns: [{ id: "secret", name: "secret", type: "VARCHAR" }],
    source: { sql: "SELECT sensitive FROM table" },
  } as never);
  vi.mocked(services.rows).mockResolvedValue([["ROW_SECRET"], ["ROW_SECRET"]]);
  await call("read_result", { id: randomUUID() });
  expect(actions()[1].details).toMatchObject({ summary: "Получено строк: 2" });
  expect(JSON.stringify(actions())).not.toMatch(/ROW_SECRET|SELECT sensitive/);
});

it("reports run_query as launched rather than SQL execution completed", async () => {
  vi.mocked(services.run).mockResolvedValue({
    id: randomUUID(),
    status: "running",
    sql: "SELECT private",
  } as never);
  await call("run_query", {
    connectionId: randomUUID(),
    sql: "SELECT private",
    mutationId: randomUUID(),
  });
  expect(actions()[1].details).toMatchObject({
    status: "completed",
    summary: "Запрос запущен",
  });
  expect(JSON.stringify(actions())).not.toContain("SELECT private");
  expect(services.status).not.toHaveBeenCalled();
  expect(services.result).not.toHaveBeenCalled();
});

function previewRun() {
  const source = { connectionId: randomUUID(), sql: "SELECT PRIVATE_SQL" };
  const args = { ...source, mutationId: randomUUID(), previewRows: 1 };
  const run = { id: randomUUID(), source, startedAt: new Date().toISOString(), status: "running" as const };
  const done = { ...run, status: "completed" as const, resultSetId: randomUUID(), rowCount: 2 };
  vi.mocked(services.run).mockResolvedValue(run);
  vi.mocked(services.status).mockResolvedValue(done);
  vi.mocked(services.result).mockResolvedValue({
    id: done.resultSetId, source, rowCount: 2, byteCount: 500, createdAt: run.startedAt,
    columns: [{ id: "c", name: "value", type: "VARCHAR" }], partial: true,
  });
  vi.mocked(services.rows).mockResolvedValue([["PRIVATE_ROW".repeat(40)]]);
  return { source, args, run, done };
}

it("waits once, keeps preview limits and hides SQL and row contents from activity", async () => {
  const { args, source, run, done } = previewRun();
  const response = await call("run_query", args);
  expect(services.run).toHaveBeenCalledWith(source, args.mutationId);
  expect(services.status).toHaveBeenCalledExactlyOnceWith(run.id, 10000);
  expect(services.rows).toHaveBeenCalledWith(done.resultSetId, 0, 1);
  expect(response).toMatchObject({
    id: run.id, status: "completed", resultSetId: done.resultSetId,
    preview: { result: { partial: true }, nextOffset: 1, truncatedCells: [[0, 0]] },
  });
  expect(JSON.stringify(response)).not.toContain("PRIVATE_SQL");
  expect(actions()[1].details).toMatchObject({ summary: "Запрос выполнен" });
  expect(JSON.stringify(actions())).not.toMatch(/PRIVATE_ROW|PRIVATE_SQL/);
});

it("resumes a timed out preview with query_status and never reads an unfinished batch", async () => {
  const { args, run, done } = previewRun();
  vi.mocked(services.status).mockResolvedValueOnce({ ...run, resultSetId: done.resultSetId });
  const pending = await call("run_query", { ...args, waitMs: 150 });
  expect(pending).toMatchObject({ id: run.id, status: "running" });
  expect(pending).not.toHaveProperty("preview");
  expect(services.result).not.toHaveBeenCalled();
  expect(await call("query_status", { id: run.id, previewRows: 1 })).toHaveProperty("preview");
  expect(vi.mocked(services.status).mock.calls).toEqual([[run.id, 150], [run.id, 10000]]);
  expect(services.run).toHaveBeenCalledOnce();
});

it("honors zero wait and does not take ownership of an existing run", async () => {
  const { args, run } = previewRun();
  vi.mocked(services.run).mockResolvedValue({ ...run, ownedByTurn: false });
  await expect(call("run_query", { ...args, waitMs: 0 })).resolves.toMatchObject({ status: "running" });
  expect(services.status).not.toHaveBeenCalled();
  expect(services.rows).not.toHaveBeenCalled();
  expect(manager.active!.runIds.has(run.id)).toBe(false);
});

it("registers the run before waiting and does not start a preview after cancellation", async () => {
  const { args, run, done } = previewRun();
  const active = manager.active!;
  vi.mocked(services.status).mockImplementation(() => {
    expect(active.runIds.has(run.id)).toBe(true);
    active.cancelled = true;
    return done;
  });
  await expect(call("run_query", args)).rejects.toThrow();
  expect(services.result).not.toHaveBeenCalled();
});

it("validates preview and wait bounds before starting SQL or polling", async () => {
  const { args, run } = previewRun();
  for (const invalid of [{ previewRows: 0 }, { previewRows: 65 }, { previewRows: 1.5 },
    { waitMs: -1 }, { waitMs: 10001 }, { waitMs: 0.1 }]) {
    await expect(call("run_query", { ...args, ...invalid })).rejects.toThrow();
    await expect(call("query_status", { id: run.id, ...invalid })).rejects.toThrow();
  }
  expect(services.run).not.toHaveBeenCalled();
  expect(services.status).not.toHaveBeenCalled();
});

it("keeps receipts on wait or snapshot errors, without exposing service details", async () => {
  const { args, run, done } = previewRun();
  vi.mocked(services.status).mockRejectedValueOnce(new Error("PRIVATE_STATUS"));
  const pending = await call("run_query", args);
  expect(pending).toMatchObject({ id: run.id, waitError: expect.stringContaining("query_status") });
  vi.mocked(services.result).mockRejectedValueOnce(new Error("PRIVATE_SNAPSHOT"));
  const receipt = await call("query_status", { id: run.id, previewRows: 1 });
  expect(receipt).toMatchObject({
    status: "completed", resultSetId: done.resultSetId, previewError: expect.stringContaining("read_result"),
  });
  expect(JSON.stringify([pending, receipt, actions()])).not.toContain("PRIVATE_");
  expect(services.run).toHaveBeenCalledOnce();
});

it("skips previews for failed, stopped and resultless runs, or when only waiting", async () => {
  const { run, done, args } = previewRun();
  await expect(call("run_query", { ...args, waitMs: 200, previewRows: undefined }))
    .resolves.toMatchObject({ status: "completed", resultSetId: done.resultSetId });
  for (const status of ["cancelling", "cancelled", "interrupted", "failed", "paused", "completed"] as const) {
    vi.mocked(services.status).mockResolvedValueOnce({ ...(status === "completed" ? run : done), status });
    const receipt = await call("query_status", { id: run.id, previewRows: 5, waitMs: 0 });
    expect(receipt).toMatchObject({ status });
    expect(receipt).not.toHaveProperty("preview");
  }
  expect(services.result).not.toHaveBeenCalled();
});

it("uses the saved editor name and revision without exposing its SQL", async () => {
  const id = randomUUID();
  const result = (await call("create_editor", {
    id,
    name: "Monthly revenue",
    sql: "SELECT SECRET_SOURCE FROM private_table",
    connectionId: "",
  })) as { revision: number };
  expect(actions()[1].details).toMatchObject({
    summary: `Monthly revenue · Версия ${result.revision}`,
    resources: [{ id, label: "Monthly revenue" }],
  });
  expect(JSON.stringify(actions())).not.toMatch(/SECRET_SOURCE|private_table/);
});

it("records cancellation while the original task still owns the pending tool", async () => {
  let resolve!: (value: unknown) => void;
  vi.mocked(services.schema).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const active = manager.active!;
  const pending = call("read_schema", { connectionId: randomUUID() });
  active.cancelled = true;
  resolve({ items: [] });
  await expect(pending).rejects.toThrow();
  expect(actions()).toHaveLength(2);
  expect(actions()[1].details).toMatchObject({
    status: "cancelled",
    summary: "Действие отменено",
  });
});

it("does not append successful work after its original agent task has ended", async () => {
  let resolve!: (value: unknown) => void;
  vi.mocked(services.schema).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const active = manager.active!;
  const pending = call("read_schema", { connectionId: randomUUID() });
  finish();
  await active.completion;
  resolve({ items: [] });
  await expect(pending).rejects.toThrow();
  expect(actions()).toHaveLength(1);
  expect(actions()[0].details?.status).toBe("running");
});

it("keeps permission callbacks in their existing approval flow without tool steps", async () => {
  const pending = call("permission_prompt", { tool_name: "Read", input: { file_path: "report.md" } });
  await vi.waitFor(() => expect(manager.active!.approvals.size).toBe(1));
  manager.respond([...manager.active!.approvals.keys()][0], "allow");
  await expect(pending).resolves.toMatchObject({ behavior: "allow" });
  expect(actions()).toHaveLength(0);
});
