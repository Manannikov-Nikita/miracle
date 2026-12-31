// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentHelpers from "../src/client/agents/AgentHelpers";
import { agentSubagents } from "../src/client/agents/agent-subagents";
import { api } from "../src/client/api";
import type { AgentMessage, AgentTurn } from "../src/shared/agents";

vi.mock("../src/client/api", () => ({ api: vi.fn(), json: JSON.stringify }));

const turn: AgentTurn = {
  id: "turn", chatId: "chat", status: "running", context: {}, createdAt: "2026-12-30T12:00:00Z",
};
const action = (id: string, details: AgentMessage["details"], second = 0): AgentMessage => ({
  id, chatId: turn.chatId, turnId: turn.id, role: "action", content: "", details,
  createdAt: new Date(Date.parse(turn.createdAt) + second * 1000).toISOString(),
});
const started = action("start", { subagent: {
  id: "north", status: "running", name: "Аналитик", task: "Сверить Север", stopId: "run-one",
  model: "model-a", effort: "high",
} });
const done = action("done", { subagent: { id: "north", status: "completed", message: "Итог 20" } }, 8);
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  host.id = "agent-panel";
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const render = (messages: AgentMessage[], current = turn) =>
  act(async () => root.render(createElement(AgentHelpers, { messages, turn: current })));
const click = (selector: string) =>
  act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());

it("expands for active work and collapses once finished unless the user inspected it", async () => {
  await render([started]);
  expect(host.querySelector(".agent-helpers-summary")?.getAttribute("aria-expanded")).toBe("true");
  await render([started, done]);
  expect(host.querySelector(".agent-helpers-summary")?.getAttribute("aria-expanded")).toBe("false");
  await click(".agent-helpers-summary");
  expect(host.textContent).toContain("Итог 20");
  expect(host.textContent).toContain("8 с");
  expect(host.querySelector(".agent-helper-stop")).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it("shows only the inspected helper's actions, task and counters even when names coincide", async () => {
  const events = [
    started,
    action("two", { subagent: { id: "south", name: "Аналитик", status: "running", task: "Сверить Юг" } }),
    action("a", { source: "miracle", id: "a", tool: "read_board", status: "completed",
      worker: { id: "north" }, summary: "Доска Севера" }),
    action("b", { source: "miracle", id: "b", tool: "read_board", status: "completed",
      nativeReaderId: "south", summary: "Доска Юга" }),
  ];
  await render(events);
  await click(".agent-helper-open");
  const detail = () => host.querySelector('[role="dialog"]')!.textContent!;
  expect(detail()).toContain("Сверить Север");
  expect(detail()).toContain("Доска Севера");
  expect(detail()).not.toContain("Юга");
  expect(detail()).toContain("model-a");
  expect(detail()).toContain("high");
  vi.mocked(api).mockResolvedValue({});
  await click('[role="dialog"] .agent-helper-stop');
  expect(api).toHaveBeenCalledWith("/api/chats/chat/turns/turn/workers/north/cancel", {
    method: "POST", body: JSON.stringify({ stopId: "run-one" }),
  });
  expect(detail()).toContain("Останавливается");
  await render([...events, action("cancel", { subagent: { id: "north", status: "cancelled" } }, 4)], {
    ...turn, status: "completed", usage: { provider: "codex", launches: 2, restarts: 0, partial: false, rows: [
      { name: "Аналитик", inputTokens: 123, outputTokens: 15, partial: false, subagentId: "north" },
      { name: "Аналитик", inputTokens: 999, partial: false, subagentId: "south" },
    ] },
  });
  expect(detail()).toContain("Отменён");
  expect(detail()).toContain("Вход 123");
  expect(detail()).not.toContain("999");
  expect(host.querySelector(".agent-helper-stop")).toBeNull();
  await click('[aria-label="Назад к списку помощников"]');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await click(".agent-helper-row:last-child .agent-helper-open");
  expect(detail()).toContain("Доска Юга");
  expect(detail()).not.toContain("Севера");
});

it("renders Markdown in helper summaries and results without nesting links in buttons", async () => {
  const message = "Изменены `ch-head`, `ch-events`. Ревизия **3**. [Ссылка](https://example.org)";
  await render([started, action("result", { subagent: { id: "north", status: "completed", message } })]);
  await click(".agent-helpers-summary");
  expect(host.querySelector(".agent-helper-preview a")).toBeNull();
  await click(".agent-helper-open");
  for (const selector of [".agent-helper-preview", ".agent-helper-sheet .agent-markdown:last-child"]) {
    const body = host.querySelector(selector)!;
    expect(body.querySelector("strong")?.textContent).toBe("3");
    expect(body.querySelectorAll("code")).toHaveLength(2);
    expect(body.textContent).not.toMatch(/\*\*|`/);
  }
});

it("does not reuse a completed answer or stale cancellation ID across executions", () => {
  const next = action("next", { subagent: { id: "north", status: "running" } });
  const [child] = agentSubagents([started, done, next], turn.id);
  expect(child).toMatchObject({ name: "Аналитик", status: "running" });
  expect(child.message).toBeUndefined();
  expect(agentSubagents([started, next], turn.id)[0].stopId).toBeUndefined();
});

it("loads older actions on demand, allows retries and reuses the loaded result", async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error("Сбой")).mockResolvedValueOnce([started, done]);
  await render([], { ...turn, status: "completed", activitySummary: { count: 1, subagentCount: 1, hasFailures: false } });
  expect(api).not.toHaveBeenCalled();
  await click(".agent-helpers-summary");
  expect(host.textContent).toContain("Повторить");
  await click(".text-button");
  expect(api).toHaveBeenCalledWith("/api/chats/chat/turns/turn/actions", expect.anything());
  expect(host.textContent).toContain("Итог 20");
  await click(".agent-helpers-summary");
  await click(".agent-helpers-summary");
  expect(api).toHaveBeenCalledTimes(2);
});
