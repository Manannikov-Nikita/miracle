// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentActivity from "../src/client/agents/AgentActivity";
import { api } from "../src/client/api";
import { openAgentObjectLink } from "../src/client/agents/AgentWindowBridge";
import { activityGroups, activityItems } from "../src/client/agents/agent-activity-model";
import type { AgentMessage, AgentTurn } from "../src/shared/agents";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
vi.mock("../src/client/agents/AgentWindowBridge", () => ({ openAgentObjectLink: vi.fn() }));
const turn: AgentTurn = { id: "turn", chatId: "chat", status: "running", context: {}, createdAt: "now" };
const event = (id: string, content: string, details: AgentMessage["details"]): AgentMessage =>
  ({ id, turnId: turn.id, chatId: turn.chatId, role: "action", content, details, createdAt: "now" });
const receipt = (id: string, tool: string, details: AgentMessage["details"] = {}) =>
  event(id, tool, { source: "miracle", id, tool, phase: "completed", status: "completed", ...details });
const sql = (id: string) => receipt(id, "run_query", {
  durationMs: 4000, queryStatus: "completed", summary: "Запрос выполнен", rowCount: 1,
});
const cli = (id: string, name: string, target: string, args: object, result = {}) =>
  event(id, "call_tool", {
    id, type: "mcpToolCall", server: "miracle", tool: "call_tool", phase: "completed",
    arguments: { name, arguments: args },
    result: { _meta: { "miracle/activityId": target }, content: [{ type: "text", text: JSON.stringify(result) }] },
  });
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const render = (messages: AgentMessage[], active = turn) =>
  act(async () => root.render(createElement(AgentActivity, { messages, turn: active })));
const click = (selector: string, parent: ParentNode = host) =>
  act(async () => parent.querySelector<HTMLButtonElement>(selector)!.click());

it("reports consecutive successful work, measured durations and live activity while keeping failures separate", async () => {
  const tables = ["a", "b", "c", "d"].map(schemaTable =>
    receipt(schemaTable, "read_schema", { schemaTable, durationMs: 750 }));
  await render([
    ...tables, sql("x"), sql("y"), sql("z"),
    receipt("patch", "board_patch", { addedNodes: 5, durationMs: 6000 }),
    receipt("fail", "run_query", { queryStatus: "failed", summary: "Статус запроса: ошибка" }),
    receipt("new", "run_query", { queryStatus: "running", summary: "Запрос запущен" }),
    receipt("waiting", "read_board", { phase: "started", status: "running" }),
  ]);
  expect(host.querySelector(".agent-activity-focus")?.textContent).toBe("Чтение доски");
  expect(host.querySelector(".agent-activity-count")?.textContent).toBe("11 действий");
  await click(".agent-activity-trigger");
  const rows = host.querySelectorAll(".agent-activity-timeline > li");
  expect(rows).toHaveLength(6);
  expect(rows[0].textContent).toContain("Изучил 4 таблицы");
  expect(rows[0].textContent).toContain("3 с");
  expect(rows[1].textContent).toContain("Выполнил 3 SQL-запроса");
  expect(rows[1].textContent).toContain("12 с");
  expect(rows[2].textContent).toContain("Создал 5 элементов на доске");
  expect(rows[2].textContent).toContain("6 с");
  expect(rows[3].getAttribute("data-state")).toBe("failed");
  expect(rows[4].textContent).toContain("Запустил 1 SQL-запрос");
  await click(".agent-activity-details-trigger", rows[0]);
  expect(rows[0].querySelectorAll(".agent-activity-substeps > li")).toHaveLength(4);
  await click(".agent-activity-filter");
  expect(host.querySelectorAll(".agent-activity-timeline > li")).toHaveLength(1);
  expect(host.textContent).toContain("Статус запроса: ошибка");
  expect(api).not.toHaveBeenCalled();
});

it("attaches SQL and results to the exact receipt only, independent of call order", async () => {
  const messages = [
    sql("a"), sql("b"),
    cli("n2", "run_query", "b", { sql: "SELECT 2" }),
    cli("n1", "run_query", "a", { sql: "SELECT 1" }, {
      preview: { result: { columns: [{ name: "total" }] }, rows: [[1]] },
    }),
    cli("n3", "run_query", "unknown", { sql: "SELECT 3" }),
  ];
  const items = activityItems(messages, turn);
  expect(items.map(item => item.events.map(e => e.id))).toEqual([["a", "n1"], ["b", "n2"]]);
  await render(messages);
  await click(".agent-activity-trigger");
  await click(".agent-activity-details-trigger");
  expect(host.textContent).not.toContain("SELECT");
  await click(".agent-activity-substeps .agent-activity-details-trigger");
  expect(host.querySelector(".agent-sql-preview")?.textContent).toContain("SELECT 1");
  expect(host.querySelector(".agent-activity-result th")?.textContent).toBe("total");
  expect(host.querySelector(".agent-activity-result td")?.textContent).toBe("1");
  expect(host.textContent).not.toMatch(/SELECT 2|SELECT 3/);
  expect(host.textContent).toContain("1 строка");
});

it("keeps owners distinct and only opens validated Miracle objects on request", async () => {
  const boardId = "d06474c5-9773-4f3d-b289-fce181dceeb2";
  const messages = [
    receipt("a", "board_patch", { addedNodes: 1, resources: [{ id: boardId, label: "Продажи" }] }),
    cli("cli", "board_patch", "a", {
      id: boardId, operations: [{ type: "add_node", node: { id: "sales", data: { title: "Таблица" } } }],
    }),
    receipt("b", "board_patch", { addedNodes: 1, worker: { id: "child" }, resources: [{ id: boardId, label: "Доска" }] }),
    receipt("c", "read_query", { resources: [{ id: "invalid", label: "Запрос" }] }),
  ];
  expect(activityGroups(activityItems(messages))).toHaveLength(3);
  await render(messages);
  await click(".agent-activity-trigger");
  expect(host.querySelectorAll(".agent-activity-link")).toHaveLength(2);
  expect(openAgentObjectLink).not.toHaveBeenCalled();
  await click(".agent-activity-link");
  expect(openAgentObjectLink).toHaveBeenCalledWith({ kind: "board", id: boardId });
  await click(".agent-activity-details-trigger");
  await click(".agent-activity-changes .agent-activity-link");
  expect(openAgentObjectLink).toHaveBeenCalledWith({ kind: "board", id: boardId, nodeId: "sales" });
});

it("loads archived plans only on demand and never shows reasoning events or their payloads", async () => {
  const history = [
    event("private", "private-text", { type: "reasoning", summary: "private-summary" }),
    event("plan", "План работы", {
      id: "plan", type: "plan", plan: [{ step: "Изучить данные", status: "completed" }],
      thinking: "private-thought",
    }),
  ];
  vi.mocked(api).mockResolvedValue(history);
  await render([], { ...turn, status: "completed", activitySummary: { count: 1, hasFailures: false } });
  expect(api).not.toHaveBeenCalled();
  await click(".agent-activity-trigger");
  expect(api).toHaveBeenCalledTimes(1);
  await click(".agent-activity-details-trigger");
  expect(host.querySelector(".agent-plan-steps")?.textContent).toContain("Изучить данные");
  await click(".agent-activity-details .agent-activity-details-trigger");
  expect(host.querySelector(".agent-activity-raw")).not.toBeNull();
  expect(host.textContent).not.toContain("private-");
  await click(".agent-activity-trigger");
  await click(".agent-activity-trigger");
  expect(api).toHaveBeenCalledTimes(1);
});
