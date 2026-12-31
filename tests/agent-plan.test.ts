// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentPlan from "../src/client/agents/AgentPlan";
import type { AgentMessage, AgentTurn } from "../src/shared/agents";

const turn: AgentTurn = { id: "turn", chatId: "chat", status: "running", context: {}, createdAt: "now" };
function action(details: AgentMessage["details"], content = "План работы"): AgentMessage {
  return { id: "event", turnId: turn.id, chatId: turn.chatId, role: "action", content, details, createdAt: "now" };
}
const plan = action({
  id: "plan", type: "plan", phase: "updated",
  plan: [
    { step: "Найти данные", status: "completed" },
    { step: "Проверить даты", status: "inProgress" },
    { step: "Построить график", status: "pending" },
  ],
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
});
const render = (messages: AgentMessage[], active: AgentTurn | null = turn) =>
  act(async () => root.render(createElement(AgentPlan, { messages, turn: active })));

it("tracks the latest public Codex plan without opening a collapsed list during updates or waits", async () => {
  await render([plan]);
  const toggle = host.querySelector("button")!;
  expect(toggle.textContent).toContain("1 из 3");
  expect(Array.from(host.querySelectorAll('[role="checkbox"]'), el => el.getAttribute("aria-checked")))
    .toEqual(["true", "mixed", "false"]);
  expect(host.querySelector('[aria-current="step"]')?.textContent).toContain("Проверить даты");
  await act(async () => toggle.click());
  const updated = action({ type: "plan", plan: [
    { step: "Проверить даты", status: "completed" },
    { step: "Построить график", status: "inProgress" },
  ] });
  await render([plan, updated], { ...turn, status: "waiting" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent).toContain("1 из 2");
  expect(toggle.textContent).toContain("Построить график");
  expect(host.querySelector("ol")).toBeNull();
  await render([plan, updated, action({ type: "plan", plan: [] })]);
  expect(host.childElementCount).toBe(0);
});

it("reads Claude TodoWrite snapshots and ignores results, failed attempts, workers and other turns", async () => {
  const update = (id: string, label: string) => action({
    id, type: "toolUse", phase: "started", input: { todos: [
      { content: label, status: "in_progress", activeForm: "форма" },
      { content: "Закончить работу", status: "pending" },
    ] },
  }, "TodoWrite");
  const done = (id: string, status = "completed") =>
    action({ id, type: "toolUse", phase: "completed", status, result: "raw" }, "TodoWrite");
  const messages = [
    update("a", "Подготовить отчёт"), done("a"),
    update("b", "Не применять"), done("b", "failed"),
    { ...plan, details: { ...plan.details, worker: { id: "child" } } },
    { ...plan, chatId: "other" }, { ...plan, turnId: "other" },
    action({ type: "reasoning", plan: [{ step: "private", status: "inProgress" }] }),
    action({ type: "plan", plan: [null, 8, { step: "bad", status: "invalid" }] }),
  ];
  await render(messages);
  expect(host.querySelector('[aria-current="step"]')?.textContent).toContain("Подготовить отчёт");
  expect(host.textContent).not.toMatch(/raw|private|bad|Не применять|Проверить даты/);
  await act(async () => host.querySelector("button")!.click());
  await render(messages, { ...turn, id: "other" });
  expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
  for (const status of ["completed", "failed", "cancelled", "interrupted"] as const) {
    await render(messages, { ...turn, status });
    expect(host.childElementCount).toBe(0);
  }
  await render(messages, null);
  expect(host.childElementCount).toBe(0);
});
