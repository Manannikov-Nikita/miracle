// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentContextSnapshot } from "../src/shared/agent-context";
import AgentContextUsage from "../src/client/agents/AgentContextUsage";

const usage: AgentContextSnapshot = {
  provider: "codex",
  usedTokens: 1000,
  contextWindow: 4000,
  measuredAt: "2026-12-04T10:00:00Z",
  estimates: { conversation: 100, project: 60, tools: 30, instructions: 10 },
};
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
async function open(override: Partial<AgentContextSnapshot>) {
  await act(async () =>
    root.render(
      createElement(AgentContextUsage, {
        usage: { ...usage, ...override },
        chatKey: "chat",
      }),
    ),
  );
  await act(async () => host.querySelector("button")!.click());
}
function segments(scope: string) {
  return [
    ...host.querySelectorAll<HTMLElement>(`${scope} .agent-context-segment`),
  ];
}
function tone(element: Element | null) {
  return [...(element?.classList ?? [])].find((name) =>
    name.startsWith("agent-context-tone-"),
  );
}

it("uses Claude's occupied categories and unitemized balance as the legend for both capacity bars", async () => {
  await open({
    provider: "claude",
    categories: [
      { id: "system_prompt", name: "System prompt", tokens: 250, kind: "used" },
      { name: "System tools", tokens: 320, kind: "used" },
      { id: "messages", name: "Messages", tokens: 230, kind: "used" },
      { id: "free_space", name: "Free space", tokens: 2500, kind: "free" },
      { name: "Autocompact buffer", tokens: 500, kind: "buffer" },
      { name: "MCP tools", tokens: 6000, kind: "deferred" },
    ],
  });
  const table = host.querySelector('[aria-label="Категории Claude"]')!;
  const tableTone = (label: string) => {
    const row = [...table.querySelectorAll("tbody tr")].find((row) =>
      row.textContent?.includes(label),
    );
    return tone(row?.querySelector(".agent-context-dot") ?? null);
  };
  const tones = [
    "Системные инструкции",
    "System tools",
    "Сообщения",
    "Без разбивки",
  ].map(tableTone);
  expect(tones.every(Boolean)).toBe(true);
  expect(new Set(tones).size).toBe(4);
  for (const scope of [".agent-context-trigger", ".agent-context-panel"]) {
    const bar = segments(scope);
    expect(bar.map(tone)).toEqual(tones);
    expect(bar.map((part) => parseFloat(part.style.width))).toEqual([
      6.25, 8, 5.75, 5,
    ]);
  }
  expect(table.textContent).toContain("≈200");
  expect(
    table.querySelectorAll('[data-context-kind="deferred"] .agent-context-dot'),
  ).toHaveLength(1);
});

it("keeps exact reasoning in the capacity bar when local estimates exceed the Codex measurement", async () => {
  await open({ usedTokens: 100, tokenDetails: { reasoningOutputTokens: 40 } });
  const bar = segments(".agent-context-trigger");
  expect(bar.map((part) => part.style.width)).toEqual(["1%", "1.5%"]);
  expect(tone(bar[0])).toBe(
    tone(
      host.querySelector(
        '[data-context-category="reasoning"] .agent-context-dot',
      ),
    ),
  );
  expect(
    host.querySelector('[data-context-category="other"]')?.textContent,
  ).toContain("Неизвестно");
  const local = segments('[data-context-scale="estimate"]');
  expect(local.map((part) => part.style.width)).toEqual([
    "50%",
    "30%",
    "15%",
    "5%",
  ]);
});

it("shows the composition of local estimates without implying measured capacity", async () => {
  await open({ usedTokens: undefined });
  expect(segments(".agent-context-trigger")).toHaveLength(0);
  const local = segments('[data-context-scale="estimate"]');
  expect(local.map((part) => part.style.width)).toEqual([
    "50%",
    "30%",
    "15%",
    "5%",
  ]);
  const dots = [
    ...host.querySelectorAll(
      '[aria-label="Оценка Miracle"] .agent-context-dot',
    ),
  ];
  expect(local.map(tone)).toEqual(dots.map(tone));
  expect(host.textContent).not.toContain("% окна занято");
});

it("uses the same tones for the full Codex legend and clamps over-limit coverage without duplicating reasoning", async () => {
  await open({
    contextWindow: 800,
    tokenDetails: {
      inputTokens: 700,
      cachedInputTokens: 300,
      outputTokens: 300,
      reasoningOutputTokens: 100,
    },
  });
  const bar = segments(".agent-context-trigger");
  expect(bar.map((part) => parseFloat(part.style.width))).toEqual([
    10, 6, 3, 1, 10, 70,
  ]);
  const dots = [
    ...host.querySelectorAll(
      '[aria-label="Оценка Miracle"] .agent-context-dot',
    ),
  ];
  expect(bar.map(tone)).toEqual(dots.map(tone));
  expect(new Set(bar.map(tone)).size).toBe(6);
});

it("keeps excessive native subtotals out of Claude's measured capacity", async () => {
  await open({
    provider: "claude",
    categories: [
      { id: "messages", name: "Messages", tokens: 780, kind: "used" },
      { id: "skills", name: "Skills", tokens: 450, kind: "used" },
    ],
  });
  expect(
    segments(".agent-context-trigger").map((part) => part.style.width),
  ).toEqual(["25%"]);
  const table = host.querySelector('[aria-label="Категории Claude"]')!;
  expect(table.textContent).not.toContain("%");
  expect(table.textContent).toContain("≈780");
  expect(table.textContent).toContain("≈450");
  expect(table.textContent).not.toContain("Без разбивки");
});
