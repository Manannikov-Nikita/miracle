// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentContextSnapshot } from "../src/shared/agent-context";
import AgentContextUsage from "../src/client/agents/AgentContextUsage";
import { contextBreakdown } from "../src/client/agents/agent-context-breakdown";

const snapshot: AgentContextSnapshot = {
  provider: "codex",
  usedTokens: 1000,
  contextWindow: 4000,
  model: "reported-model",
  measuredAt: "2026-11-11T12:30:00Z",
  estimates: { conversation: 300, project: 200, tools: 100, instructions: 50 },
};

describe("context breakdown totals", () => {
  it("keeps provider totals and assigns unobserved usage to other context", () => {
    const result = contextBreakdown(snapshot);
    expect(result.usedTokens).toBe(1000);
    expect(result.contextWindow).toBe(4000);
    expect(result.percentage).toBe(25);
    expect(result.availableTokens).toBe(3000);
    expect(result.rows.map((row) => row.tokens)).toEqual([
      300, 200, 100, 50, 350,
    ]);
    expect(result.rows.map((row) => row.width)).toEqual([
      7.5, 5, 2.5, 1.25, 8.75,
    ]);
  });

  it("keeps raw estimates when their sum exceeds measured usage and leaves the residual unknown", () => {
    const result = contextBreakdown({
      ...snapshot,
      usedTokens: 7,
      estimates: { conversation: 4, project: 4, tools: 4, instructions: 4 },
    });
    expect(result.usedTokens).toBe(7);
    expect(result.rows.map((row) => row.tokens)).toEqual([4, 4, 4, 4, null]);
    expect(result.estimatedTokens).toBe(16);
  });

  it("reports over-limit usage truthfully while clamping segment geometry", () => {
    const result = contextBreakdown({ ...snapshot, contextWindow: 500 });
    expect(result.percentage).toBe(200);
    expect(result.availableTokens).toBe(0);
    expect(result.rows.reduce((sum, row) => sum + row.width, 0)).toBe(100);
    expect(result.rows.map((row) => row.tokens)).toEqual([
      300, 200, 100, 50, 350,
    ]);
  });

  it("distinguishes zero usage from unknown usage and does not guess missing capacity", () => {
    expect(contextBreakdown({ ...snapshot, usedTokens: 0 })).toMatchObject({
      usedTokens: 0,
      percentage: 0,
      availableTokens: 4000,
    });
    expect(contextBreakdown(null)).toMatchObject({
      usedTokens: null,
      contextWindow: null,
      percentage: null,
      availableTokens: null,
    });
    const unknownWindow = contextBreakdown({
      ...snapshot,
      contextWindow: undefined,
    });
    expect(unknownWindow).toMatchObject({
      usedTokens: 1000,
      contextWindow: null,
      percentage: null,
      availableTokens: null,
    });
    expect(unknownWindow.rows.every((row) => row.width === 0)).toBe(true);
    expect(
      contextBreakdown({ ...snapshot, usedTokens: Number.NaN }).usedTokens,
    ).toBeNull();
  });
});

describe("agent context disclosure", () => {
  let root: Root, host: HTMLDivElement;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const render = async (
    usage: AgentContextSnapshot | null = snapshot,
    chatKey = "chat",
    updating = false,
  ) =>
    act(async () =>
      root.render(
        createElement(AgentContextUsage, { usage, chatKey, updating }),
      ),
    );
  const trigger = () =>
    host.querySelector<HTMLButtonElement>(".agent-context-trigger")!;
  const panel = () => host.querySelector<HTMLElement>(".agent-context-panel");
  const hint = (name: string) =>
    panel()!.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const tooltip = () => panel()?.querySelector('[role="tooltip"]');

  it("keeps the window track visible while waiting, after measurement and when capacity is unknown", async () => {
    const track = () =>
      trigger().querySelector('[data-context-scale="window"]');
    await render(null, "chat", true);
    expect(track()?.getAttribute("data-state")).toBe("unknown");
    expect(trigger().textContent).not.toContain("0%");
    expect(trigger().textContent).toContain("Ожидаем замер");
    await render({ ...snapshot, provider: "claude" }, "chat", true);
    expect(track()?.getAttribute("data-state")).toBe("measured");
    expect(trigger().textContent).toContain("25%");
    await render({ ...snapshot, contextWindow: undefined, provider: "claude" });
    expect(track()?.getAttribute("data-state")).toBe("unknown");
    expect(trigger().textContent).not.toContain("%");
    await act(async () => trigger().click());
    expect(
      panel()!
        .querySelector('[data-context-scale="window"]')
        ?.getAttribute("data-state"),
    ).toBe("unknown");
  });

  it("delays mouse hints by 500 ms, keeps focus and tap immediate, and dismisses the hint first on Escape", async () => {
    vi.useFakeTimers();
    await render({ ...snapshot, provider: "claude" });
    await act(async () => trigger().click());
    const info = hint("Как измеряется контекст");
    expect(tooltip()).toBeNull();
    expect(panel()!.textContent).not.toContain("объём ввода");
    await act(async () => info.focus());
    expect(tooltip()?.textContent).toContain("объём ввода");
    expect(info.getAttribute("aria-describedby")).toBe(tooltip()?.id);
    await act(async () =>
      info.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(tooltip()).toBeNull();
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(info);
    await act(async () =>
      info.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
        }),
      ),
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(499); });
    expect(tooltip()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(tooltip()?.textContent).toContain("объём ввода");
    await act(async () => info.blur());
    expect(tooltip()).toBeNull();
    await act(async () => info.click());
    expect(tooltip()?.textContent).toContain("объём ввода");
  });

  it("shows shares of occupied tokens, observed tool traffic and the arithmetic behind the residual", async () => {
    await render({
      ...snapshot,
      estimates: { ...snapshot.estimates, toolCalls: 15, toolResults: 135 },
      estimateMethod: "o200k_base",
    });
    await act(async () => trigger().click());
    const row = (key: string) =>
      panel()!.querySelector(`[data-context-category="${key}"]`)?.textContent;
    expect(row("conversation")).toContain("30%");
    expect(row("toolResults")).toContain("≈135");
    expect(row("toolCalls")).toContain("≈15");
    expect(row("other")).toContain("≈200");
    expect(row("other")).toContain("20%");
    expect(panel()!.textContent).toContain("≈800");
    expect(panel()!.textContent).not.toContain("o200k_base");
    await act(async () => hint("Как рассчитана разбивка Miracle").focus());
    expect(tooltip()?.textContent).toContain("o200k_base");
  });

  it("accounts for Codex reasoning exactly once alongside local estimates", async () => {
    await render({
      ...snapshot,
      tokenDetails: {
        inputTokens: 700,
        cachedInputTokens: 400,
        outputTokens: 300,
        reasoningOutputTokens: 210,
      },
    });
    await act(async () => trigger().click());
    const row = (key: string) =>
      panel()!.querySelector(`[data-context-category="${key}"]`)?.textContent;
    expect(row("reasoning")).toContain("210");
    expect(row("reasoning")).not.toContain("≈");
    expect(row("other")).toContain("≈140");
    expect(panel()!.textContent).toContain("≈650");
    await act(async () => hint("Как рассчитана разбивка Miracle").focus());
    expect(tooltip()?.textContent).toContain("отложить загрузку");
  });

  it("attributes observed Codex base instructions without inferring their size in old snapshots", async () => {
    await render({
      ...snapshot,
      estimates: { ...snapshot.estimates, codexInstructions: 280 },
    });
    await act(async () => trigger().click());
    const row = (key: string) =>
      panel()!.querySelector(`[data-context-category="${key}"]`)?.textContent;
    expect(row("codexInstructions")).toContain("Базовые инструкции Codex");
    expect(row("codexInstructions")).toContain("≈280");
    expect(row("other")).toContain("≈70");
    await render(snapshot);
    expect(row("codexInstructions")).toBeUndefined();
  });

  it("keeps oversized local estimates visible and avoids presenting a fabricated residual", async () => {
    await render({ ...snapshot, usedTokens: 7 });
    await act(async () => trigger().click());
    const residual = panel()!.querySelector('[data-context-category="other"]');
    expect(residual?.textContent).toContain("Неизвестно");
    expect(panel()!.textContent).toContain("≈650");
    expect(panel()!.textContent).not.toContain("4 символа");
    await act(async () => hint("Как рассчитана разбивка Miracle").focus());
    expect(tooltip()?.textContent).toContain("превышает");
    expect(tooltip()?.textContent).toContain("4 символа");
  });

  it("prioritises Claude’s own categories and keeps reserves and deferred tools outside occupied usage", async () => {
    await render({
      ...snapshot,
      provider: "claude",
      categories: [
        { name: "System prompt", tokens: 620, kind: "used" },
        { name: "Messages", tokens: 380, kind: "used" },
        { name: "Free space", tokens: 2700, kind: "free" },
        { name: "Autocompact buffer", tokens: 300, kind: "buffer" },
        { name: "Deferred tools", tokens: 4200, kind: "deferred" },
      ],
    });
    await act(async () => trigger().click());
    const native = panel()!.querySelector('[aria-label="Категории Claude"]');
    expect(native?.textContent).toContain("System prompt");
    expect(native?.textContent).toContain("≈620");
    expect(
      native?.querySelector('[data-context-kind="used"]')?.textContent,
    ).toContain("62%");
    expect(
      native?.querySelector('[data-context-kind="deferred"]')?.textContent,
    ).not.toContain("%");
    expect(
      native?.querySelector('[data-context-kind="buffer"]')?.textContent,
    ).toContain("Резерв");
    expect(
      native?.querySelector('[data-context-kind="free"]')?.textContent,
    ).toContain("Свободно");
    expect(
      panel()!
        .querySelector('[data-context-category="other"]')
        ?.closest("details")?.open,
    ).toBe(false);
  });

  it("shows inclusive Claude input and nested cache counters even without a window or native categories", async () => {
    await render({
      ...snapshot,
      provider: "claude",
      contextWindow: undefined,
      tokenDetails: {
        inputTokens: 1000,
        cachedInputTokens: 510,
        cacheCreationInputTokens: 0,
        outputTokens: 20,
      },
    });
    await act(async () => trigger().click());
    expect(trigger().textContent).not.toContain("%");
    expect(panel()!.textContent).toContain("Размер окна неизвестен");
    const counters = panel()!.querySelector(
      '[aria-label="Счётчики последнего запроса"]',
    );
    expect(counters?.textContent).toMatch(/Прочитано из кеша510/);
    expect(counters?.textContent).toMatch(/Записано в кеш0/);
    expect(counters?.textContent).toMatch(/Вывод20/);
  });

  it("shows measured local content even when Claude provides no telemetry", async () => {
    await render({
      ...snapshot,
      provider: "claude",
      usedTokens: undefined,
      contextWindow: undefined,
    });
    expect(trigger().textContent).toContain("Оценка Miracle");
    expect(trigger().textContent).toContain("≈650");
    await act(async () => trigger().click());
    expect(panel()!.textContent).toContain("Claude");
    expect(panel()!.querySelector(".agent-context-total")?.textContent).toBe(
      "≈650 токенов",
    );
    expect(panel()!.textContent).not.toContain("%");
    expect(
      panel()!.querySelector('[data-context-category="other"]'),
    ).toBeNull();
    expect(panel()!.textContent).not.toContain("превышает");
    await act(async () => hint("Как измеряется контекст").focus());
    expect(tooltip()?.textContent).toContain("не передал");
    await render(null);
    expect(trigger().textContent).not.toContain("Оценка Miracle");
  });

  it("uses a native keyboard button and consumes Escape before the parent chat closes", async () => {
    let parentEscapes = 0;
    await act(async () =>
      root.render(
        createElement(
          "aside",
          {
            onKeyDown: (event) => {
              if (event.key === "Escape") parentEscapes++;
            },
          },
          createElement(AgentContextUsage, {
            usage: snapshot,
            chatKey: "chat",
          }),
          createElement("textarea"),
        ),
      ),
    );
    expect(trigger().tagName).toBe("BUTTON");
    expect(trigger().type).toBe("button");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    trigger().focus();
    // Browsers synthesize a detail=0 click for Enter/Space on a native button.
    await act(async () =>
      trigger().dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 0 }),
      ),
    );
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().getAttribute("aria-controls")).toBe(panel()!.id);
    const textarea = host.querySelector("textarea")!;
    textarea.focus();
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => textarea.dispatchEvent(escape));
    expect(panel()).toBeNull();
    expect(escape.defaultPrevented).toBe(true);
    expect(parentEscapes).toBe(0);
    expect(document.activeElement).toBe(trigger());
  });

  it("retains the disclosure for inside clicks and closes on outside pointer or chat switch", async () => {
    await render();
    await act(async () => trigger().click());
    await act(async () =>
      panel()!.dispatchEvent(new Event("pointerdown", { bubbles: true })),
    );
    expect(panel()).not.toBeNull();
    await act(async () =>
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })),
    );
    expect(panel()).toBeNull();
    await act(async () => trigger().click());
    await render(snapshot, "another-chat");
    expect(panel()).toBeNull();
    await render(snapshot, "chat");
    expect(panel()).toBeNull();
  });

  it("keeps the disclosure inside its agent pane when attachments or window size reduce available height", async () => {
    const resizeTargets = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: () => void) {}
        observe(target: Element) {
          resizeTargets.set(target, this.callback);
        }
        disconnect() {
          resizeTargets.clear();
        }
      },
    );
    host.className = "agent-panel";
    await act(async () =>
      root.render(
        createElement(
          "div",
          { className: "agent-main-pane" },
          createElement(
            "div",
            { className: "agent-composer-zone" },
            createElement(AgentContextUsage, {
              usage: snapshot,
              chatKey: "chat",
            }),
            createElement("textarea"),
          ),
        ),
      ),
    );
    let anchorTop = 300;
    let paneTop = 40;
    const pane = host.querySelector<HTMLElement>(".agent-main-pane")!;
    const composer = host.querySelector<HTMLElement>(".agent-composer-zone")!;
    const anchor = host.querySelector<HTMLElement>(".agent-context-usage")!;
    vi.spyOn(anchor, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, anchorTop, 448, 36),
    );
    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, paneTop, 480, 600),
    );
    await act(async () => trigger().click());
    // Both the trigger gap and the safe inset at the pane's top remain 8px.
    expect(panel()!.style.maxHeight).toBe("244px");
    anchorTop = 220;
    await act(async () => resizeTargets.get(composer)?.());
    expect(panel()!.style.maxHeight).toBe("164px");
    paneTop = 80;
    await act(async () => resizeTargets.get(host)?.());
    expect(panel()!.style.maxHeight).toBe("124px");
    anchorTop = 650;
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(panel()!.style.maxHeight).toBe("554px");

    // A tall draft can leave almost no room above the trigger. Keep the report
    // reachable from the top of the pane in this case.
    anchorTop = 118;
    await act(async () => resizeTargets.get(composer)?.());
    expect(panel()!.style.top).toBe("-30px");
    expect(panel()!.style.maxHeight).toBe("584px");
    anchorTop = 650;
    await act(async () => resizeTargets.get(composer)?.());
    expect(panel()!.style.top).toBe("");

    const body = panel()!.querySelector<HTMLElement>(".agent-context-body")!;
    expect(body.contains(panel()!.querySelector("table"))).toBe(true);
    expect(body.contains(panel()!.querySelector(".agent-context-close"))).toBe(
      false,
    );
  });

  it("shows bounded approximate categories with explicit provider and capacity", async () => {
    await render();
    await act(async () => trigger().click());
    const rows = [
      ...panel()!.querySelectorAll(
        '[data-context-category]:not([data-context-category="available"])',
      ),
    ];
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.textContent?.includes("≈"))).toBe(true);
    expect(rows[4].textContent).toContain("350");
    expect(panel()!.textContent).toContain("Codex");
    expect(panel()!.textContent).toContain("reported-model");
    expect(panel()!.textContent).toContain("25%");
    expect(panel()!.textContent).not.toContain("CLI");
    expect(panel()!.textContent).toContain("Miracle");
    expect(panel()!.querySelector("time")?.dateTime).toBe(snapshot.measuredAt);
  });

  it("shows unavailable states without an invented percentage, capacity or default model", async () => {
    await render(null);
    await act(async () => trigger().click());
    expect(panel()!.textContent).toContain("Использование недоступно");
    expect(host.textContent).not.toContain("%");
    expect(host.textContent).not.toContain("0 /");
    await render({ ...snapshot, contextWindow: undefined, model: undefined });
    expect(panel()!.textContent).toContain("Размер окна неизвестен");
    expect(trigger().textContent).not.toContain("%");
    expect(panel()!.textContent).toContain("30%");
    expect(panel()!.textContent).not.toContain("reported-model");
    expect(
      panel()!.querySelector('[data-context-category="conversation"]')
        ?.textContent,
    ).toContain("≈300");
  });

  it("keeps measured totals while updating and renders over-limit and zero usage", async () => {
    await render({ ...snapshot, contextWindow: 500 }, "chat", true);
    await act(async () => trigger().click());
    expect(panel()!.textContent).toContain("200%");
    expect(trigger().textContent).toContain("последний замер");
    await act(async () => hint("Как измеряется контекст").focus());
    expect(tooltip()?.textContent).toContain("новый замер");
    expect(
      panel()!.querySelector('[data-context-category="available"]')
        ?.textContent,
    ).toContain("0");
    await render({ ...snapshot, usedTokens: 0 });
    expect(panel()!.textContent).toContain("0%");
    expect(
      panel()!.querySelector('[data-context-category="conversation"]')
        ?.textContent,
    ).toContain("≈300");
  });
});
