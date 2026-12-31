// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import AgentChatView from "../src/client/agents/AgentChatView";
import AgentHistory from "../src/client/agents/AgentHistory";
import type { ComposerProps } from "../src/client/agents/AgentComposer";
import type { AgentChatState } from "../src/client/agents/useAgentChat";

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
  vi.unstubAllGlobals();
});
const state = () =>
  ({
    selected: "chat",
    profiles: [
      { id: "profile", name: "Codex local", provider: "codex", trusted: true },
    ],
    chats: [],
    conversation: {
      chat: { id: "chat", profileId: "profile", provider: "codex" },
      messages: [],
      turns: [],
    },
    active: null,
    busy: false,
    resolvedApprovals: new Map(),
    setSelected: vi.fn(),
    stop: vi.fn(async () => {}),
  }) as unknown as AgentChatState;
async function render(
  value: AgentChatState,
  onSend = vi.fn(async () => {}),
  options: Partial<
    Pick<ComposerProps, "draft" | "images" | "onDraftChange">
  > & { suspended?: boolean } = {},
) {
  await act(async () =>
    root.render(
      createElement(AgentChatView, {
        state: value,
        selectedProfile: "profile",
        onProfileChange: vi.fn(),
        draft: "Next question",
        onDraftChange: vi.fn(),
        onSend,
        onSettings: vi.fn(),
        ...options,
      }),
    ),
  );
  return onSend;
}
it("appends a suggestion to the draft without submitting it", async () => {
  const onDraftChange = vi.fn();
  const send = await render(state(), undefined, {
    draft: "Проверь отчёт",
    onDraftChange,
  });
  const suggestion = host.querySelector<HTMLButtonElement>(".agent-suggestions button")!;
  await act(async () => suggestion.click());
  expect(onDraftChange).toHaveBeenCalledWith("Проверь отчёт\n" + suggestion.textContent);
  expect(send).not.toHaveBeenCalled();
});

it("offers profile setup before suggesting tasks for an untrusted profile", async () => {
  const value = state();
  value.profiles[0] = { ...value.profiles[0], trusted: false };
  await render(value);
  expect(host.querySelector(".agent-suggestions")).toBeNull();
  expect(host.querySelector(".agent-setup-button")?.textContent).toContain("Открыть настройки");
});

it("switches one button between steer and stop as the draft changes", async () => {
  const value = state();
  value.active = {
    id: "turn",
    chatId: "chat",
    status: "running",
    context: {},
    createdAt: "now",
  };
  const send = await render(value);
  expect(host.querySelector(".agent-composer-status")).toBeNull();
  await act(async () =>
    host.querySelector("textarea")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    ),
  );
  expect(send).toHaveBeenCalledOnce();
  expect(value.stop).not.toHaveBeenCalled();
  expect(
    host.querySelector('button[aria-label="Направить агента"]'),
  ).not.toBeNull();
  const button = host.querySelector<HTMLButtonElement>(".agent-send")!;
  expect(button.dataset.shortcut).toBe("Mod+Enter");
  expect(button.dataset.tooltip).toBe("Уточнить задачу без остановки");
  expect(host.querySelectorAll(".agent-composer-submit button")).toHaveLength(1);
  expect(button.type).toBe("submit");
  await render(value, send, { draft: "" });
  expect(host.querySelector(".agent-composer-status")).toBeNull();
  expect(host.querySelectorAll(".agent-composer-submit button")).toHaveLength(1);
  expect(host.querySelector(".agent-stop")).toBe(button);
  expect(button.type).toBe("button");
  expect(button.getAttribute("aria-label")).toBe("Остановить");
  expect(button.dataset.shortcut).toBeUndefined();
  expect(button.dataset.tooltip).toBe("Остановить задачу");
  await render(value, send, { draft: "Ещё одно уточнение" });
  expect(host.querySelector(".agent-send")).toBe(button);
  await act(async () => button.click());
  expect(send).toHaveBeenCalledTimes(2);
  expect(value.stop).not.toHaveBeenCalled();
  await render(value, send, { draft: " " });
  await act(async () => button.click());
  expect(send).toHaveBeenCalledTimes(2);
  expect(value.stop).toHaveBeenCalledOnce();
});

it("keeps local commands on the same button during an active turn", async () => {
  const value = state();
  value.active = {
    id: "turn",
    chatId: "chat",
    status: "running",
    context: {},
    createdAt: "now",
  };
  value.busy = true;
  const onDraftChange = vi.fn();
  const send = await render(value, undefined, { draft: "/help", onDraftChange });
  const button = host.querySelector<HTMLButtonElement>(".agent-composer-submit button")!;
  expect(button.getAttribute("aria-label")).toBe("Выполнить команду");
  await act(async () => button.click());
  expect(onDraftChange).toHaveBeenLastCalledWith("/");
  expect(send).not.toHaveBeenCalled();
  expect(value.stop).not.toHaveBeenCalled();
});

it.each(["success", "failure"])(
  "keeps the draft and blocks repeated stops and sends until cancellation settles (%s)",
  async (outcome) => {
    const pending = Promise.withResolvers<void>();
    const value = state();
    value.active = {
      id: "turn",
      chatId: "chat",
      status: "running",
      context: {},
      createdAt: "now",
    };
    value.stop = vi.fn(() => pending.promise);
    const onDraftChange = vi.fn();
    const send = await render(value, undefined, { draft: "", onDraftChange });
    const stop = host.querySelector<HTMLButtonElement>(".agent-stop")!;
    const enter = (metaKey: boolean) =>
      act(async () => {
        host.querySelector("textarea")!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            ctrlKey: !metaKey,
            metaKey,
            bubbles: true,
          }),
        );
      });
    await act(async () => stop.click());
    expect(stop.getAttribute("aria-busy")).toBe("true");
    expect(stop.disabled).toBe(true);
    await render(value, send, { draft: "Новый текст", onDraftChange });
    expect(host.querySelector(".agent-stop")).toBe(stop);
    expect(stop.disabled).toBe(true);
    await act(async () => stop.click());
    await enter(false);
    await enter(true);
    expect(value.stop).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(onDraftChange).not.toHaveBeenCalled();
    if (outcome === "success") {
      await render({ ...value, active: null }, send, { onDraftChange });
      expect(stop.disabled).toBe(true);
      await act(async () => pending.resolve());
      expect(host.querySelector(".agent-stop")).toBeNull();
    } else {
      await act(async () => pending.reject(new Error("Не удалось остановить")));
      expect(stop.disabled).toBe(false);
    }
    expect(host.querySelector(".agent-send")).toBe(stop);
    expect(stop.disabled).toBe(false);
    expect(onDraftChange).not.toHaveBeenCalled();
    await enter(true);
    expect(send).toHaveBeenCalledOnce();
  },
);
it("does not scroll the transcript when only tool events arrive", async () => {
  const value = state();
  await render(value);
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  Object.defineProperties(log, {
    scrollHeight: { value: 900, configurable: true },
    clientHeight: { value: 400 },
  });
  log.scrollTop = 480;
  const updated = {
    ...value,
    conversation: {
      ...value.conversation!,
      messages: [
        {
          id: "tool",
          chatId: "chat",
          turnId: "turn",
          role: "action" as const,
          content: "read_schema",
          createdAt: "now",
        },
      ],
    },
  };
  await render(updated);
  expect(log.scrollTop).toBe(480);
});

it("detects an earlier same-length edit and resets scroll tracking on a chat switch", async () => {
  const value = state();
  const original = {
    id: "first", chatId: "chat", role: "assistant" as const, content: "left", createdAt: "now",
  };
  const last = { ...original, id: "last", content: "end" };
  value.conversation!.messages = [original, last];
  await render(value);
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  Object.defineProperties(log, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
  log.scrollTop = 100;
  await act(async () => log.dispatchEvent(new Event("scroll")));

  await render(value, undefined, { draft: "typing" });
  value.conversation!.messages = [{ ...original }, { ...last }];
  await render(value);
  expect(host.querySelector(".agent-jump")).toBeNull();
  value.conversation!.messages = [{ ...original, content: "west" }, last];
  await render(value);
  expect(host.querySelector(".agent-jump")).not.toBeNull();
  expect(log.scrollTop).toBe(100);

  value.selected = "other-chat";
  await render(value);
  expect(host.querySelector(".agent-jump")).toBeNull();
  expect(log.scrollTop).toBe(900);
});
it("does not submit composing text or a draft with an untrusted profile", async () => {
  const value = state();
  value.selected = "";
  value.profiles[0].trusted = false;
  const send = await render(value);
  await act(async () =>
    host.querySelector("textarea")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        isComposing: true,
      }),
    ),
  );
  await act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(send).not.toHaveBeenCalled();
});

it("keeps the latest reply visible on viewport resize, without moving a reader who scrolled up", async () => {
  let resize: () => void = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  await render(state());
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  Object.defineProperties(log, {
    scrollHeight: { value: 900 },
    clientHeight: { value: 400, configurable: true },
  });
  log.scrollTop = 500;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  Object.defineProperty(log, "clientHeight", { value: 300 });
  await act(async () => resize());
  expect(log.scrollTop).toBeGreaterThanOrEqual(600);
  log.scrollTop = 200;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  await act(async () => resize());
  expect(log.scrollTop).toBe(200);
});

it("follows a lazy widget resize at the bottom and releases it on the first upward wheel step", async () => {
  const observed = new Map<Element, () => void>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: () => void) {}
    observe(target: Element) { observed.set(target, this.callback); }
    disconnect() {}
  });
  await render(state());
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  const resize = observed.get(log.querySelector(".agent-log-content")!)!;
  expect(resize).toBeTypeOf("function");
  Object.defineProperties(log, {
    scrollHeight: { value: 900, configurable: true },
    clientHeight: { value: 400 },
  });
  log.scrollTop = 500;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  Object.defineProperty(log, "scrollHeight", { value: 940 });
  await act(async () => resize());
  expect(log.scrollTop).toBeGreaterThanOrEqual(540);
  log.scrollTop = 527;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  await act(async () => resize());
  expect(log.scrollTop).toBe(527);
});

it("preserves an unfinished answer and the reader's scroll position during suspension", async () => {
  const chat = state();
  chat.active = { chatId: "chat", id: "turn", status: "waiting" } as NonNullable<AgentChatState["active"]>;
  chat.conversation!.messages.push({
    id: "question", chatId: "chat", turnId: "turn", role: "question", createdAt: "now",
    content: "Какую группу выбрать?",
    details: { question: { id: "q", status: "pending", questions: [
      { id: "group", header: "Группа", question: "Какую группу выбрать?", options: [] },
    ] } },
  });
  const send = await render(chat);
  const log = host.querySelector<HTMLElement>(".agent-log")!;
  Object.defineProperties(log, { scrollHeight: { value: 900 }, clientHeight: { value: 400 } });
  const answer = host.querySelector<HTMLTextAreaElement>(".agent-question textarea")!;
  await act(async () => {
    log.scrollTop = 137;
    log.dispatchEvent(new Event("scroll"));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(answer, "Центр");
    answer.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await render(chat, send, { suspended: true });
  expect(host.querySelector(".agent-log")).toBeNull();
  expect(host.querySelector(".agent-question textarea")).toBe(answer);
  await render(chat, send, { suspended: false });
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(host.querySelector(".agent-log")?.scrollTop).toBe(137);
  expect(answer.value).toBe("Центр");
});

it("returns focus to the composer when history closes", async () => {
  const composer = document.createElement("textarea");
  composer.id = "agent-message";
  document.body.append(composer);
  const props = {
    onOpenChange: vi.fn(),
    chats: [],
    selected: "",
    onSelect: vi.fn(),
  };
  try {
    await act(async () =>
      root.render(createElement(AgentHistory, { ...props, open: true })),
    );
    await act(async () =>
      root.render(createElement(AgentHistory, { ...props, open: false })),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(document.activeElement).toBe(composer);
  } finally {
    composer.remove();
  }
});

it("cannot steer a turn belonging to another chat", async () => {
  const value = state();
  value.active = {
    id: "turn",
    chatId: "other",
    status: "running",
    context: {},
    createdAt: "now",
  };
  const send = await render(value);
  await act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(send).not.toHaveBeenCalled();
  const status = host.querySelector(".agent-composer-status")!;
  expect(status.textContent).toContain("Задача выполняется в другом чате");
  const open = status.querySelector("button")!;
  expect(open.textContent).toBe("Открыть");
  await act(async () => open.click());
  expect(value.setSelected).toHaveBeenCalledWith("other");
  expect(host.querySelector('button[aria-label="Остановить"]')).toBeNull();
  expect(
    host.querySelector('button[aria-label="Направить агента"]'),
  ).toBeNull();
  await render(value, send, { draft: "" });
  expect(host.querySelector('button[aria-label="Остановить"]')).toBeNull();
});
it("keeps stopping available while a steer is awaiting delivery", async () => {
  const value = state();
  value.active = {
    id: "turn",
    chatId: "chat",
    status: "waiting",
    context: {},
    createdAt: "now",
  };
  value.busy = true;
  const send = await render(value);
  expect(host.querySelector(".agent-composer-status")?.textContent).toContain(
    "Нужно ваше разрешение",
  );
  const stop = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Остановить"]',
  )!;
  expect(stop.disabled).toBe(false);
  expect(host.querySelector(".agent-send")).toBeNull();
  await act(async () => stop.click());
  expect(send).not.toHaveBeenCalled();
  expect(value.stop).toHaveBeenCalledOnce();
});

it("never stops on an empty keyboard submission and disables empty idle sending", async () => {
  const value = state();
  const send = await render(
    value,
    vi.fn(async () => {}),
    { draft: "  " },
  );
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Отправить сообщение"]')
      ?.disabled,
  ).toBe(true);
  expect(host.querySelector('[aria-label="Остановить"]')).toBeNull();
  value.active = {
    id: "turn",
    chatId: "chat",
    status: "running",
    context: {},
    createdAt: "now",
  };
  await render(value, send, { draft: "  " });
  await act(async () =>
    host
      .querySelector("textarea")!
      .dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
        }),
      ),
  );
  expect(send).not.toHaveBeenCalled();
  expect(value.stop).not.toHaveBeenCalled();
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Остановить"]')
      ?.disabled,
  ).toBe(false);
  await render({ ...value, interactionBusy: true }, send, { draft: "" });
  expect(
    host.querySelector<HTMLButtonElement>('[aria-label="Остановить"]')
      ?.disabled,
  ).toBe(true);
});

it("keeps images-only steering on the send arrow", async () => {
  const value = state();
  value.active = {
    id: "turn",
    chatId: "chat",
    status: "running",
    context: {},
    createdAt: "now",
  };
  const send = await render(
    value,
    vi.fn(async () => {}),
    {
      draft: "",
      images: [
        {
          localId: "image",
          name: "image.png",
          mimeType: "image/png",
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        },
      ],
    },
  );
  const button = host.querySelector<HTMLButtonElement>(
    '[aria-label="Направить агента"]',
  )!;
  expect(button.disabled).toBe(false);
  expect(host.querySelector('[aria-label="Остановить"]')).toBeNull();
  await act(async () => button.click());
  expect(send).toHaveBeenCalledOnce();
  expect(value.stop).not.toHaveBeenCalled();
});

it("keeps both profile names left-aligned and the selected checkmark on the right", async () => {
  host.id = "agent-panel";
  const value = state();
  value.profiles.push({
    ...value.profiles[0], id: "claude", name: "Claude local", provider: "claude",
  });
  await render(value);
  const trigger = host.querySelector<HTMLElement>('[aria-label="Выбрать профиль агента"]')!;
  await act(async () => trigger.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
  ));
  const style = document.createElement("style");
  style.textContent = readFileSync("src/client/agents/agents.css", "utf8");
  host.append(style);

  const options = [...host.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  expect(options.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  for (const option of options) {
    const label = option.querySelector(".agent-profile-option")!;
    expect(getComputedStyle(label).marginLeft).not.toBe("auto");
  }
  const indicator = options[0].querySelector("svg")!.parentElement!;
  expect(getComputedStyle(indicator).marginLeft).toBe("auto");
});

it("keeps activity behind the chat menu and opens subagents from the keyboard", async () => {
  host.id = "agent-panel";
  await render(state());
  expect(host.querySelector('button[aria-label^="Саб-агенты"]')).toBeNull();
  expect(host.querySelector('button[aria-label^="SQL:"]')).toBeNull();
  const trigger = host.querySelector<HTMLButtonElement>(
    '[aria-label="Действия чата"]',
  )!;
  await act(async () =>
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  const items = [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual([
    "Новый разговор",
    "История чатов",
    "Саб-агенты",
    "SQL-запросы",
  ]);
  const agents = items.find((item) => item.textContent === "Саб-агенты")!;
  await act(async () =>
    agents.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
    "В этой задаче нет сведений",
  );
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
});

it("refits the same draft when the chat column narrows or widens", async () => {
  const observers = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: () => void) {}
      observe(element: Element) {
        observers.set(element, this.callback);
      }
      disconnect() {}
    },
  );
  await render(state());
  const form = host.querySelector("form")!;
  const field = host.querySelector("textarea")!;
  expect(field.rows).toBe(2);
  let width = 300;
  vi.spyOn(form, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, width, 130),
  );
  Object.defineProperty(field, "scrollHeight", {
    get: () => (width < 400 ? 140 : 72),
  });
  const resize = observers.get(form)!;
  await act(async () => resize());
  expect(field.style.height).toBe("140px");
  width = 500;
  await act(async () => resize());
  expect(field.style.height).toBe("72px");
});
