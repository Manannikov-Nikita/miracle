// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentAssistant from "../src/client/agents/AgentAssistant";
import type { AgentHandle } from "../src/client/agents/useAgentTabs";
import { quoteExcerpt, splitAgentQuote, withAgentQuote } from "../src/client/agents/agent-quote";
import { api } from "../src/client/api";

vi.mock("../src/client/api", () => ({ api: vi.fn(), json: JSON.stringify }));
vi.mock("thinking-orbs", () => ({ ThinkingOrb: () => null }));

let root: Root, host: HTMLDivElement;
const chat = { id: "chat", title: "Задача", provider: "codex", profileId: "profile" };
const turn = { id: "turn", status: "running", chatId: chat.id, context: {} };
const attempts: { content: string; clientRequestId: string }[] = [];
const answer = "Сравните **выручку** за месяц.";
const preview = () => host.querySelector(".agent-quote-preview");
const field = () => host.querySelector("textarea")!;
let fail: boolean;
let holdSend: Promise<void> | undefined;
let paged: boolean;

async function click(selector: string) {
  const button = host.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).toBeTruthy();
  await act(async () => button!.click());
}

async function type(value: string) {
  await act(async () => {
    const textarea = field();
    textarea.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function open(steering = false) {
  const messages = [
    { id: "user", chatId: chat.id, role: "user", content: "Что проверить?" },
    { id: "reply", chatId: chat.id, role: "assistant", content: answer },
  ];
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/api/project") return { projectRoot: "/work" } as never;
    if (path === "/api/agent-profiles")
      return [{ id: "profile", provider: "codex", name: "Codex", trusted: true }] as never;
    if (path === "/api/chats") return [chat] as never;
    if (path === "/api/agent-state") return { activeTurn: steering ? turn : null } as never;
    if (path === "/api/chats/chat") return {
      chat, messages: messages.slice(paged ? 1 : 0), earlierThan: paged ? 12 : undefined,
      turns: steering ? [turn] : [],
    } as never;
    if (path === "/api/chats/chat?before=12")
      return { chat, messages: messages.slice(0, 1), turns: [] } as never;
    if (path === (steering ? "/api/agent-turns/turn/steer" : "/api/chats/chat/messages")) {
      const request = JSON.parse(String(options?.body));
      attempts.push(request);
      await holdSend;
      if (fail) throw new Error("Нет связи");
      messages.push({ id: "sent", chatId: chat.id, role: "user", content: request.content });
      return turn as never;
    }
    return {} as never;
  });
  const composerRef = createRef<AgentHandle>();
  await act(async () => root.render(createElement(AgentAssistant, { composerRef })));
  await click(".agent-toggle");
  return composerRef.current!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  attempts.length = 0;
  fail = false;
  holdSend = undefined;
  paged = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps every line inside the quote, including blank lines, and clips by code point", () => {
  const text = quoteExcerpt(" Одна\r\n\r\nДве " + "📊".repeat(900));
  expect([...text]).toHaveLength(500);
  expect(text.endsWith("📊…")).toBe(true);
  const message = withAgentQuote("Далее", { author: "Claude", messageId: "source", text });
  expect(message).toContain("\n> Одна\n> \n> Две ");
  expect(message).not.toContain("source");
  expect(splitAgentQuote(message)).toEqual({ author: "Claude", content: "Далее", text });
  expect(splitAgentQuote("> Чужой блок\n\nТекст")).toBeUndefined();
  expect(splitAgentQuote("> Цитата · Codex\n> Первая\nВторая")).toBeUndefined();
});

it("quotes a selected fragment, navigates to the source and cancels without changing the draft", async () => {
  await open();
  await type("Как?");
  const source = host.querySelector<HTMLElement>(".agent-message.assistant")!;
  source.scrollIntoView = vi.fn();
  const range = document.createRange();
  range.selectNodeContents(source.querySelector("strong")!);
  range.getBoundingClientRect = () => new DOMRect(30, 60, 55, 20);
  field().blur();
  document.getSelection()!.removeAllRanges();
  document.getSelection()!.addRange(range);
  expect(document.getSelection()?.toString()).toBe("выручку");
  await act(async () => {
    source.querySelector("strong")!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await click('[aria-label="Цитировать выделенное"]');
  expect(preview()?.querySelector("span")?.textContent).toBe("выручку");
  expect(document.activeElement).toBe(field());
  await click(".agent-quote-source");
  expect(source.scrollIntoView).toHaveBeenCalled();
  expect(document.activeElement).toBe(source);
  await click('[aria-label="Убрать цитату"]');
  expect(preview()).toBeNull();
  expect(field().value).toBe("Как?");
  expect(attempts).toHaveLength(0);
});

it.each([false, true])("retries the same quote and never nests earlier replies (steer %s)", async steering => {
  await open(steering);
  await click('.agent-message.user [aria-label="Цитировать сообщение"]');
  expect(preview()?.textContent).toContain("Что проверить?");
  await type("Добавь пояснение");
  fail = true;
  await click(".agent-send");
  expect(field().value).toBe("Добавь пояснение");
  expect(preview()?.textContent).toContain("Что проверить?");
  fail = false;
  await click(".agent-send");
  expect(attempts).toHaveLength(2);
  expect(attempts[1].clientRequestId).toBe(attempts[0].clientRequestId);
  expect(attempts[1].content).toBe("> Цитата · Пользователь\n> Что проверить?\n\nДобавь пояснение");
  expect(preview()).toBeNull();
  expect(field().value).toBe("");
  expect(host.querySelector(".agent-quoted-message")?.textContent).toContain("Что проверить?");
  await click('[data-agent-message="sent"] [aria-label="Цитировать сообщение"]');
  expect(preview()?.querySelector("span")?.textContent).toBe("Добавь пояснение");
});

it("copies the complete original response, independent of a draft quote", async () => {
  await open();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await click('.assistant [aria-label="Цитировать сообщение"]');
  await click('[aria-label="Копировать ответ"]');
  expect(writeText).toHaveBeenCalledWith(answer);
  expect(host.querySelector(".agent-message-actions [role=status]")?.textContent).toBe("Скопировано");
  expect(preview()?.querySelector("span")?.textContent).toBe("Сравните выручку за месяц.");
});

it("loads the page of a quoted source after a transcript refresh", async () => {
  const handle = await open();
  await click('.agent-message.user [aria-label="Цитировать сообщение"]');
  paged = true;
  await act(async () => handle.refresh());
  expect(host.querySelector(".agent-message.user")).toBeNull();
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scroll, configurable: true });
  try {
    await click(".agent-quote-source");
    const source = host.querySelector(".agent-message.user");
    expect(source).toBeTruthy();
    expect(scroll).toHaveBeenCalled();
    expect(document.activeElement).toBe(source);
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("keeps a second draft with its own quote while a steer is awaiting acknowledgement", async () => {
  await open(true);
  let release!: () => void;
  holdSend = new Promise(resolve => { release = resolve; });
  await click('.assistant [aria-label="Цитировать сообщение"]');
  await type("Сделай");
  await click(".agent-send");
  expect(preview()).toBeNull();
  expect(field().value).toBe("");
  await click('.user [aria-label="Цитировать сообщение"]');
  await type("И ещё");
  await act(async () => release());
  expect(attempts[0].content).toContain("> Цитата · Codex");
  expect(preview()?.textContent).toContain("Что проверить?");
  expect(field().value).toBe("И ещё");
});
