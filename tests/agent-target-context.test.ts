import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Database, migrate } from "../src/server/db";
import { SecretBox } from "../src/server/secrets";
import { ProjectStore } from "../src/server/project-store";
import { WorkspaceOperations } from "../src/server/workspace-operations";
import {
  AgentManager,
  type AgentToolServices,
} from "../src/server/agents/manager";
import { startAgentTurn } from "../src/server/agents/adapter";
import { serializeCustomChart } from "../src/shared/custom-charts";
import { callMiracleTool } from "../src/server/agents/tools";
import { chartGuide } from "../src/server/chart-guide";
import { tableGuide } from "../src/server/table-guide";
import { promptComments } from "../src/server/agents/prompt";
import { estimateContextText } from "../src/server/agents/context-tokenizer";
import { commentBatch } from "../scripts/test-stand/agent-discovery";

vi.mock("../src/server/agents/adapter", () => ({
  startAgentTurn: vi.fn(() => ({
    completion: Promise.resolve(),
    cancel: vi.fn(),
    respond: vi.fn(),
  })),
}));
let root: string,
  db: Database,
  store: ProjectStore,
  operations: WorkspaceOperations,
  manager: AgentManager,
  chatId: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "miracle-agent-targets-")));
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
    () => "http://127.0.0.1:3001",
  );
  const profile = store.saveProfile({
    name: "Stub",
    provider: "codex",
    command: "codex",
  });
  chatId = store.createChat({ profileId: profile.id }).id;
  vi.mocked(startAgentTurn).mockClear();
});
afterEach(async () => {
  await manager.close();
  store.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
const board = (title = "Selected chart") =>
  operations.createBoard({
    name: "Test board",
    document: {
      schemaVersion: 1,
      nodes: [
        {
          id: "selected-node",
          type: "artifact",
          position: { x: 0, y: 0 },
          data: { kind: "note", title, text: "Only this node" },
        },
      ],
      edges: [],
    },
  });
const payload = (context: unknown) => ({
  content: "Explain the referenced file and selected chart",
  clientRequestId: randomUUID(),
  context,
});

it.each(["manual", "auto", "full"] as const)("preserves explicit Claude permission callbacks in %s mode and isolates other chats", async permissionMode => {
  let finish!: () => void;
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: new Promise<{ sessionId?: string }>((resolve) => {
      finish = () => resolve({});
    }),
    cancel: async () => finish(),
    respond: () => {},
  }));
  const profile = store.saveProfile({ name: "Claude", provider: "claude", command: "claude" });
  chatId = store.createChat({ profileId: profile.id, permissionMode }).id;
  manager.start(chatId, payload({}));
  await Promise.resolve();
  const active = manager.active!;
  expect(vi.mocked(startAgentTurn).mock.calls[0][0].permissionMode).toBe(permissionMode);
  const bash = { command: "wc -l report.md", description: "Count lines" };
  const command = manager.requestPermission(active, { tool_name: "Bash", input: bash });
  expect(store.turn(active.turn.id).status).toBe("waiting");
  const approval = store.conversation(chatId).messages.at(-1)!;
  expect(approval).toMatchObject({ role: "approval", details: { tool: "Bash", input: bash } });
  manager.respond(approval.details!.approvalId as string, "allow");
  await expect(command).resolves.toEqual({ behavior: "allow", updatedInput: bash });
  expect(store.turn(active.turn.id).status).toBe("running");
  const input = { file_path: "report.md" };
  const pending = manager.requestPermission(active, {
    tool_name: "Read",
    input,
  });
  const pendingId = [...active.approvals.keys()][0];
  expect(store.turn(active.turn.id).status).toBe("waiting");
  const other = store.createChat({ profileId: store.chat(chatId).profileId });
  const next = permissionMode === "manual" ? "auto" : "manual";
  manager.updateChat(other.id, { permissionMode: next });
  expect(store.chat(other.id).permissionMode).toBe(next);
  expect(store.chat(chatId).permissionMode).toBe(permissionMode);
  expect(active.approvals.has(pendingId)).toBe(true);
  manager.respond(pendingId, "deny");
  await expect(pending).resolves.toMatchObject({ behavior: "deny" });
  const first = manager.requestPermission(active, { tool_name: "Read", input });
  const second = manager.requestPermission(active, {
    tool_name: "Glob",
    input: { pattern: "*.md" },
  });
  expect(active.approvals.size).toBe(2);
  expect(() => manager.updateChat(chatId, { permissionMode: next })).toThrow(
    expect.objectContaining({ statusCode: 409, code: "AGENT_BUSY" }),
  );
  expect(active.approvals.size).toBe(2);
  const [firstId, secondId] = active.approvals.keys();
  manager.respond(secondId, "allow");
  await expect(second).resolves.toMatchObject({
    behavior: "allow",
    updatedInput: { pattern: "*.md" },
  });
  expect(store.turn(active.turn.id).status).toBe("waiting");
  manager.respond(firstId, "allow");
  await expect(first).resolves.toEqual({ behavior: "allow", updatedInput: input });
  expect(active.approvals.size).toBe(0);
  expect(store.turn(active.turn.id).status).toBe("running");
  const approvals = store
    .conversation(chatId)
    .messages.filter((message) => message.role === "approval");
  expect(
    approvals.map((message) => ({
      decision: message.details?.decision,
      automatic: message.details?.automatic,
    })),
  ).toEqual([
    { decision: "allow", automatic: undefined },
    { decision: "deny", automatic: undefined },
    { decision: "allow", automatic: undefined },
    { decision: "allow", automatic: undefined },
  ]);
  finish();
  await active.completion;
  manager.updateChat(chatId, { permissionMode: next });
  expect(store.chat(chatId).permissionMode).toBe(next);
});

it("persists references and canonical selected-node titles and sends them to the CLI without reading file contents", async () => {
  writeFileSync(
    join(root, "notes with spaces.md"),
    "FILE_CONTENT_NOT_IN_PROMPT",
  );
  const selected = board();
  const turn = manager.start(
    chatId,
    payload({
      filePaths: ["notes with spaces.md"],
      boardId: selected.id,
      boardNodes: [{ id: "selected-node", title: "Client spoofed title" }],
    }),
  );
  const expected = {
    filePaths: ["notes with spaces.md"],
    boardId: selected.id,
    boardNodes: [{ id: "selected-node", title: "Selected chart" }],
  };
  expect(turn.context).toEqual(expected);
  expect(store.conversation(chatId).messages[0].details).toEqual({
    context: expected,
  });
  await manager.active!.completion;
  const options = vi.mocked(startAgentTurn).mock.calls[0][0];
  expect(options.cwd).toBe(root);
  expect(options.prompt).toContain('"filePaths":["notes with spaces.md"]');
  expect(options.prompt).toContain('"windowTools":{"available":false}');
  expect(options.prompt).toContain("Skip inspect_board_view");
  expect(options.prompt).toContain('"selectedNodes":[{"id":"selected-node"');
  expect(options.prompt).not.toContain("FILE_CONTENT_NOT_IN_PROMPT");
});

it("rejects stale or cross-board selected nodes and missing files before launching any process", () => {
  const selected = board();
  const other = operations.createBoard({ name: "Other board" });
  for (const context of [
    { boardNodes: [{ id: "selected-node", title: "Chart" }] },
    {
      boardId: other.id,
      boardNodes: [{ id: "selected-node", title: "Chart" }],
    },
    { boardId: selected.id, boardNodes: [{ id: "deleted", title: "Chart" }] },
    { filePaths: ["missing.md"] },
    { filePaths: [".miracle/encryption.key"] },
  ])
    expect(() => manager.start(chatId, payload(context))).toThrow();
  expect(startAgentTurn).not.toHaveBeenCalled();
  expect(store.conversation(chatId).turns).toHaveLength(0);
});

it("captures the selected editor name in message history without trusting client labels or retargeting retries", async () => {
  store.createEditor({ name: "Other.sql", sql: "select 0", connectionId: "" });
  const selected = store.createEditor({
    name: "Monthly revenue.sql",
    sql: "select 1",
    connectionId: "",
  });
  const request = payload({
    editorDocumentId: selected.id,
    editorDocumentName: "Client supplied name",
  });
  const turn = manager.start(chatId, request);
  await manager.active!.completion;
  const expected = {
    editorDocumentId: selected.id,
    editorDocumentName: "Monthly revenue.sql",
  };
  expect(store.conversation(chatId).messages[0].details?.context).toEqual(
    expected,
  );
  expect(turn.context).toEqual({ editorDocumentId: selected.id });
  store.updateEditor(selected.id, {
    baseRevision: selected.revision,
    mutationId: randomUUID(),
    name: "Renamed later.sql",
  });
  const retry = manager.start(chatId, request);
  expect(retry.id).toBe(turn.id);
  expect(store.conversation(chatId).messages[0].details?.context).toEqual(
    expected,
  );
  expect(startAgentTurn).toHaveBeenCalledTimes(1);
});

it("keeps accepted targets on retry after files or nodes change and rejects retargeting the same request ID", async () => {
  const path = join(root, "referenced.md");
  writeFileSync(path, "content");
  const selected = board();
  const request = payload({
    filePaths: ["referenced.md"],
    boardId: selected.id,
    boardNodes: [{ id: "selected-node", title: "Client title" }],
  });
  const turn = manager.start(chatId, request);
  await manager.active!.completion;
  rmSync(path);
  db.query("DELETE FROM boards WHERE id=?1", [selected.id]);
  const retry = manager.start(chatId, request);
  expect(retry.id).toBe(turn.id);
  expect(retry.context.boardNodes).toEqual([
    { id: "selected-node", title: "Selected chart" },
  ]);
  expect(startAgentTurn).toHaveBeenCalledTimes(1);
  expect(() =>
    manager.start(chatId, {
      ...request,
      context: {
        ...(request.context as object),
        boardNodes: [{ id: "different-node", title: "Chart" }],
      },
    }),
  ).toThrow(/уже использован/);
});

it("retains file and node references when rebuilding context after a native session is unavailable", async () => {
  writeFileSync(join(root, "first.md"), "content");
  const selected = board();
  manager.start(
    chatId,
    payload({
      filePaths: ["first.md"],
      boardId: selected.id,
      boardNodes: [{ id: "selected-node", title: "Chart" }],
    }),
  );
  await manager.active!.completion;
  db.query(
    "UPDATE agent_chats SET native_session_id='old-session' WHERE id=?1",
    [chatId],
  );
  vi.mocked(startAgentTurn).mockImplementationOnce(() => ({
    completion: Promise.reject(
      Object.assign(new Error("expired"), {
        code: "AGENT_SESSION_UNAVAILABLE",
      }),
    ),
    cancel: async () => {},
    respond: () => {},
  }));
  manager.start(chatId, payload({}));
  await manager.active!.completion;
  const resumed = vi.mocked(startAgentTurn).mock.calls.at(-1)![0];
  expect(resumed.resumeSessionId).toBeUndefined();
  expect(resumed.prompt).toContain("first.md");
  expect(resumed.prompt).toContain("Selected chart");
});

it("summarizes the selected custom chart without embedding source and exposes its current status through MCP", async () => {
  const resultId = randomUUID();
  db.query(
    "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
    [resultId, [], 0, 0, { connectionId: randomUUID(), sql: "SELECT 1" }],
  );
  const selected = operations.createBoard({
    name: "Custom",
    document: {
      schemaVersion: 1,
      edges: [],
      nodes: [
        {
          id: "custom",
          type: "artifact",
          position: { x: 0, y: 0 },
          data: {
            title: "Selected custom",
            kind: "result",
            view: "custom",
            resultSetId: resultId,
            source: { connectionId: randomUUID(), sql: "SELECT 1" },
            customChart: {
              version: 1,
              description: "Descriptive summary",
              html: "<svg></svg>",
              css: "",
              javascript: "SOURCE_NOT_IN_PROMPT",
            },
          },
        },
      ],
    },
  });
  manager.start(
    chatId,
    payload({
      boardId: selected.id,
      boardNodes: [{ id: "custom", title: "Custom" }],
    }),
  );
  const active = manager.active!;
  const guide = callMiracleTool(manager, active, "custom_chart_guide", {
    section: "example",
  });
  const status = callMiracleTool(manager, active, "read_custom_chart_status", {
    id: selected.id,
    nodeId: "custom",
  });
  const read = callMiracleTool(manager, active, "read_board", {
    id: selected.id,
    format: "document",
  });
  const customChart = selected.document.nodes[0].data.customChart!;
  for (let i = 0; i < 150; i++)
    operations.reportCustomChartStatus(selected.id, "custom", {
      browserId: randomUUID(),
      sequence: 1,
      sentAt: Date.now(),
      resultSetId: resultId,
      specHash: createHash("sha256")
        .update(serializeCustomChart(customChart))
        .digest("hex"),
      status: i === 149 ? "error" : "rendered",
      message: "x".repeat(4000),
    });
  const manyStatus = callMiracleTool(
    manager,
    active,
    "read_custom_chart_status",
    { id: selected.id, nodeId: "custom" },
  );
  const invalidPage = callMiracleTool(
    manager,
    active,
    "read_custom_chart_status",
    { id: selected.id, nodeId: "custom", limit: 21 },
  );
  const lastPage = callMiracleTool(
    manager,
    active,
    "read_custom_chart_status",
    { id: selected.id, nodeId: "custom", offset: 140, limit: 20 },
  );
  await Promise.all([
    expect(status).resolves.toEqual({
      status: "not_observed",
      reports: [],
      offset: 0,
      total: 0,
      nextOffset: null,
    }),
    expect(manyStatus).resolves.toMatchObject({
      status: "error",
      reports: { length: 2 },
      total: 150,
      nextOffset: 2,
    }),
    expect(lastPage).resolves.toMatchObject({
      status: "error",
      reports: { length: 10 },
      total: 150,
      nextOffset: null,
    }),
    expect(guide).resolves.toHaveProperty("example.javascript"),
    expect(invalidPage).rejects.toThrow(),
  ]);
  await expect(read).resolves.toMatchObject({
    document: {
      nodes: [
        { data: { customChart: { javascript: "SOURCE_NOT_IN_PROMPT" } } },
      ],
    },
  });
  const firstPage = (await manyStatus) as { reports: { status: string }[] };
  expect(
    firstPage.reports.every((report) => report.status === "rendered"),
  ).toBe(true);
  await active.completion;
  const options = vi.mocked(startAgentTurn).mock.calls[0][0];
  expect(options.prompt).not.toContain("SOURCE_NOT_IN_PROMPT");
  const context = JSON.parse(
    options.prompt.split("Project context (data):\n")[1].split("\n")[0],
  );
  expect(context.board.selectedNodes[0]).toMatchObject({
    view: "custom",
    customChart: { version: 1, description: "Descriptive summary" },
  });
  expect(context.board.selectedNodes[0].customChart).not.toHaveProperty(
    "javascript",
  );
});

it("validates selected edges against the board and slide and persists canonical labels", () => {
  const board = operations.createBoard({
    name: "Deck",
    document: {
      kind: "presentation",
      schemaVersion: 1,
      slides: [
        { id: "one", title: "Slide one", background: "#ffffff" },
        { id: "two", title: "Slide two", background: "#ffffff" },
      ],
      nodes: [],
      edges: [
        {
          id: "arrow",
          slideId: "one",
          sourcePoint: { x: 0, y: 0 },
          targetPoint: { x: 20, y: 30 },
          label: "Canonical",
        },
      ],
    },
  });
  const selected = { id: "arrow", label: "From browser" };
  const request = { content: "Move the arrow", clientRequestId: randomUUID() };
  expect(() =>
    manager.start(chatId, {
      ...request,
      context: {
        boardId: board.id,
        slideId: "two",
        boardEdges: [selected],
      },
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_BOARD_REFERENCE" }));
  expect(() =>
    manager.start(chatId, {
      ...request,
      context: {
        boardId: board.id,
        slideId: "one",
        boardEdges: [{ id: "missing", label: "Wrong" }],
      },
    }),
  ).toThrow(expect.objectContaining({ code: "INVALID_BOARD_REFERENCE" }));
  const context = { boardId: board.id, slideId: "one", boardEdges: [selected] };
  const turn = manager.start(chatId, { ...request, context });
  expect(turn.context.boardEdges).toEqual([
    { id: "arrow", label: "Canonical" },
  ]);
  expect(manager.start(chatId, { ...request, context }).id).toBe(turn.id);
  expect(() =>
    manager.start(chatId, {
      ...request,
      context: {
        ...context,
        boardEdges: [{ id: "missing", label: "Canonical" }],
      },
    }),
  ).toThrow(expect.objectContaining({ code: "MUTATION_CONFLICT" }));
});
it.each([
  ["Построй график продаж с легендой", "create_linked_charts", "functionPlot"],
  ["Построй комбинированный график и проверь его", "kind:'composed'", "functionPlot"],
  ["Поменяй цвет графика", "inspect_board_charts", "create_linked_charts"],
  ["Построй график функции y = sin(x)", "functionPlot", "create_linked_charts"],
  ["Построй интервальный график с 95% ДИ", "custom_chart_guide section intervals", "create_linked_charts"],
  ["Draw a forest plot", "read_board_scene({id,area", "create_linked_charts"],
  ["Рассчитай 95% ДИ в SQL", "nonempty weighted strata", "custom_chart_guide section intervals"],
  ["Усиль контрасты на слайдах", "board_patch", "assignment uniqueness"],
  ["Проверь, отрисовался ли график", "inspect_board_charts", "create_linked_charts"],
  ["Проверь построенный график на скролл", "inspect_board_charts", "create_linked_charts"],
  ["Измени созданный график", "inspect_board_charts", "create_linked_charts"],
  ["Check the plot for scroll", "inspect_board_charts", "create_linked_charts"],
  ["Измени подписи данных из столбца", "labelColumn", "create_linked_charts"],
  ["Поправь заголовок", "board_patch", "create_linked_charts"],
])("routes the user's request without using a board title as an instruction: %s", async (content, include, exclude) => {
  const selected = board("Построй график продаж");
  manager.start(chatId, {
    ...payload({ boardId: selected.id, boardNodes: [{ id: "selected-node", title: "Старая подпись" }] }), content,
  });
  await manager.active!.completion;
  const prompt = vi.mocked(startAgentTurn).mock.calls[0][0].prompt;
  expect(prompt).toContain(include);
  expect(prompt).not.toContain(exclude);
});

it("includes statistical design checks without suggesting board edits for a standalone analysis", async () => {
  manager.start(chatId, { ...payload({}), content: "Проверь гипотезы и примени поправку Холма" });
  await manager.active!.completion;
  const prompt = vi.mocked(startAgentTurn).mock.calls[0][0].prompt;
  expect(prompt).toContain("assignment uniqueness");
  expect(prompt).toContain("chart_guide section inference");
  expect(prompt).not.toContain("custom_chart_guide section intervals");
});

it("prefers inspecting and preserving the selected chart over creating a second chart", async () => {
  const plot = chartGuide.linked.operation.node;
  const selected = operations.createBoard({
    name: "Sales",
    document: { schemaVersion: 1, nodes: [tableGuide.example.node, plot], edges: [] },
  });
  manager.start(chatId, {
    ...payload({ boardId: selected.id, boardNodes: [{ id: plot.id, title: "Sales" }] }),
    content: "Измени цвет графика",
  });
  await manager.active!.completion;
  const prompt = vi.mocked(startAgentTurn).mock.calls[0][0].prompt;
  expect(prompt).toContain("Preserve the complete data.chart");
  expect(prompt).not.toContain("create_linked_charts");
});

it("routes comments by their own surface, even with an unrelated board in focus", async () => {
  const deck = operations.createBoard({ name: "Report", kind: "presentation" });
  const slideId = deck.document.slides![0].id;
  const box = { x: 10, y: 20, width: 40, height: 20 };
  const notebook = { kind: "notebook", connectionId: randomUUID(), path: "data.ipynb", box,
    cells: [{ id: "cell-id", index: 4 }] };
  const comments = [
    { id: randomUUID(), text: "Построй график", target: {
      kind: "presentation", boardId: deck.id, slideId, box, name: "Report",
      slideTitle: "Slide", nodes: [], edges: [],
    } },
    { id: randomUUID(), text: "Построй график в pandas", target: notebook },
  ];
  manager.start(chatId, { ...payload({ boardId: board().id, comments }), content: "" });
  await manager.active!.completion;
  const prompt = vi.mocked(startAgentTurn).mock.calls[0][0].prompt;
  expect(prompt).not.toContain("create_linked_charts");
  expect(prompt).toContain("copy_board_items");
  expect(prompt).toContain("jupyter_read_notebook");
  const context = JSON.parse(prompt.split("Project context (data):\n")[1].split("\n")[0]);
  expect(context.targets.comments).toEqual([
    { text: comments[0].text, target: { kind: "presentation", boardId: deck.id, slideId, box } },
    { text: comments[1].text, target: notebook },
  ]);
});

it("keeps all comment text, boxes and IDs while omitting redundant display snapshots", () => {
  const batch = commentBatch();
  const sent = promptComments(batch);
  expect(sent).toEqual(batch.map(({ text, target }) => {
    if (target.kind !== "board") throw Error("board fixture expected");
    const { kind, boardId, box } = target;
    return { text, target: { kind, boardId, box, nodeIds: target.nodes.map(node => node.id) } };
  }));
  const cost = (value: unknown) => estimateContextText(JSON.stringify(value));
  expect(cost(sent)).toBeLessThan(cost(batch) * 0.55);
});

it("accepts a comments-only message for several boards and gives the agent canonical targets", async () => {
  const first = board(), second = board("Second");
  const box = { x: 10, y: 20, width: 0, height: 0 };
  const make = (boardId: string, text: string) => ({
    id: randomUUID(), text, target: {
      kind: "board", boardId, box, name: "Untrusted", edges: [],
      nodes: [{ id: "selected-node", label: "Untrusted", kind: "image" }],
    },
  });
  const comments = [make(first.id, "Сократи"), make(second.id, "Перенеси ниже")];
  const request = { ...payload({ comments }), content: "" };
  const turn = manager.start(chatId, request);
  const expected = comments.map(item => ({
    ...item, target: { ...item.target, name: "Test board", nodes: [
      { id: "selected-node", label: "Only this node", kind: "note" },
    ] },
  }));
  expect(turn.context.comments).toEqual(expected);
  expect(store.conversation(chatId).messages[0].details?.context).toMatchObject({ comments: expected });
  await manager.active!.completion;
  const prompt = vi.mocked(startAgentTurn).mock.calls[0][0].prompt;
  expect(prompt).toContain(first.id);
  expect(prompt).toContain(second.id);
  expect(prompt).toContain("Перенеси ниже");
  expect(prompt).toContain('"nodeIds":["selected-node"]');
  expect(prompt).not.toContain("Only this node");
  expect(prompt).not.toContain('"Untrusted"');
  expect(manager.start(chatId, request).id).toBe(turn.id);
  expect(() => manager.start(chatId, {
    ...request, context: { comments: [{ ...comments[0], text: "Другая задача" }, comments[1]] },
  })).toThrow(/уже использован/);
  expect(startAgentTurn).toHaveBeenCalledOnce();
});

it("rejects stale targets, empty comments and duplicate IDs before starting work", () => {
  const doc = board();
  const note = {
    id: randomUUID(), text: "Найди причину", target: {
      kind: "board", boardId: doc.id, box: { x: 5, y: 10, width: 25, height: 25 }, name: doc.name,
      nodes: [{ id: "gone", label: "Что-то", kind: "note" }], edges: [],
    },
  };
  expect(() => manager.start(chatId, payload({ comments: [note] })))
    .toThrow(expect.objectContaining({ code: "INVALID_BOARD_REFERENCE" }));
  expect(() => manager.start(chatId, payload({ comments: [{ ...note, text: " " }] }))).toThrow();
  expect(() => manager.start(chatId, payload({ comments: [note, note] }))).toThrow();
  expect(startAgentTurn).not.toHaveBeenCalled();
});
