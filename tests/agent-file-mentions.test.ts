// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentComposer from "../src/client/agents/AgentComposer";
import { AgentContextChips } from "../src/client/agents/AgentFileMentions";
import { api } from "../src/client/api";
import type { AgentChatState } from "../src/client/agents/useAgentChat";
import type { OpenEditorTab } from "../src/client/agents/ProjectSync";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
let root: Root, host: HTMLDivElement;
const send = vi.fn(async () => {});
const dismissBoard = vi.fn();
const newChat = vi.fn();
const history = vi.fn();
const settings = vi.fn();
let editorTabs: OpenEditorTab[] = [];
const chat = {
  selected: "chat",
  profiles: [{ id: "profile", name: "Codex", trusted: true }],
  conversation: null,
  active: null,
  busy: false,
  chats: [],
  setSelected: vi.fn(),
} as unknown as AgentChatState;
beforeEach(() => {
  editorTabs = [];
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(api).mockResolvedValue({
    files: ["sql/monthly.sql", "data/Мои данные.csv"],
    truncated: false,
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function Harness({
  initial = "",
  files = [],
  state = chat,
  messageId,
}: {
  initial?: string;
  files?: string[];
  state?: AgentChatState;
  messageId?: string;
}) {
  const [draft, setDraft] = useState(initial);
  const [selected, setSelected] = useState(files);
  const [editorTarget, setEditorTarget] = useState<OpenEditorTab>();
  return createElement(AgentComposer, {
    state,
    messageId,
    selectedProfile: "profile",
    onProfileChange: vi.fn(),
    draft,
    onDraftChange: setDraft,
    onSend: send,
    onSettings: settings,
    onNewChat: newChat,
    onOpenHistory: history,
    filePaths: selected,
    onFilesChange: setSelected,
    editorTabs,
    editorTarget,
    onEditorTargetChange: setEditorTarget,
    boardNodes: [{ id: "chart", title: "Поездки по дням" }],
    onDismissBoardNode: dismissBoard,
  });
}
async function render(initial = "", files: string[] = []) {
  await act(async () =>
    root.render(createElement(Harness, { initial, files })),
  );
}
const textarea = () => host.querySelector("textarea")!;
async function input(value: string, caret = value.length) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(textarea(), value);
    textarea().setSelectionRange(caret, caret);
    textarea().focus();
    textarea().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function results() {
  await act(async () => vi.advanceTimersByTimeAsync(160));
}
async function key(key: string, extra: KeyboardEventInit = {}) {
  await act(async () =>
    textarea().dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...extra,
      }),
    ),
  );
}
const options = () => [
  ...host.querySelectorAll<HTMLButtonElement>('[role="option"]'),
];

it("runs /compact from a partial command and blocks it while the agent is busy", async () => {
  await render();
  await input("/comp");
  await key("Enter");
  expect(send).toHaveBeenCalledWith("/compact");
  await act(async () => root.render(createElement(Harness, { state: { ...chat, busy: true } })));
  await input("/compact");
  await key("Enter");
  expect(send).toHaveBeenCalledTimes(1);
});

it("filters / commands, autocompletes with Tab and routes them locally", async () => {
  await render();
  await input("/");
  expect(options()[0].textContent).toContain("/new");
  await key("ArrowDown");
  expect(options()[1].id).toBe(textarea().getAttribute("aria-activedescendant"));
  await key("Enter");
  expect(history).toHaveBeenCalledOnce();
  expect(textarea().value).toBe("");
  await input("/ne");
  await key("Tab");
  expect(textarea().value).toBe("/new");
  expect(textarea().selectionStart).toBe("/new".length);
  expect(options()[0].id).toBe(
    textarea().getAttribute("aria-activedescendant"),
  );
  expect(newChat).not.toHaveBeenCalled();
  await key("Enter");
  expect(newChat).toHaveBeenCalledWith("profile");
  expect(chat.setSelected).not.toHaveBeenCalled();
  await input("/настр");
  expect(options()).toHaveLength(1);
  await act(async () => options()[0].click());
  expect(settings).toHaveBeenCalledOnce();
  await input("/help");
  await key("Enter");
  expect(textarea().value).toBe("/");
  expect(options().length).toBeGreaterThan(5);
  await input("/context");
  await key("Enter", { ctrlKey: true });
  expect(host.querySelector(".agent-context-panel")).not.toBeNull();
  expect(api).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("opens the configured profile's model menu through /model without sending a turn", async () => {
  vi.useRealTimers();
  host.id = "agent-panel";
  const state = {
    ...chat,
    selected: "",
    setModelSettings: vi.fn(async () => {}),
  };
  vi.mocked(api).mockResolvedValueOnce({ models: [] });
  await act(async () => root.render(createElement(Harness, { state })));
  await input("/model");
  await key("Enter");
  expect(host.querySelector(".agent-model-menu")).not.toBeNull();
  expect(api).toHaveBeenCalledWith(
    "/api/agent-profiles/profile/models",
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(send).not.toHaveBeenCalled();
});

it("respects Escape, IME, disabled actions and the ordinary message path", async () => {
  await render();
  await input("/new");
  await key("Enter", { isComposing: true });
  await key("Enter", { shiftKey: true });
  expect(newChat).not.toHaveBeenCalled();
  const parentKey = vi.fn();
  document.body.addEventListener("keydown", parentKey);
  await key("Escape");
  document.body.removeEventListener("keydown", parentKey);
  expect(parentKey).not.toHaveBeenCalled();
  expect(options()).toHaveLength(0);
  await input("/stop");
  expect(options()[0].getAttribute("aria-disabled")).toBe("true");
  await key("Enter", { metaKey: true });
  await input("/model");
  await key("Enter");
  await input("/new обязательный аргумент");
  await key("Enter", { ctrlKey: true });
  expect(send).not.toHaveBeenCalled();
  await input("/custom");
  expect(host.textContent).toContain("как текст");
  await key("Enter", { ctrlKey: true });
  await input("/tmp/example.sql");
  await key("Enter", { ctrlKey: true });
  await input("Объясни /new");
  await key("Enter", { ctrlKey: true });
  expect(send).toHaveBeenCalledTimes(3);
});

it("routes /stop and context-chip focus only to the owning composer", async () => {
  const stop = vi.fn(async () => {});
  const state: AgentChatState = {
    ...chat,
    active: { id: "turn", chatId: "chat", status: "running", context: {}, createdAt: "now" },
    stop,
  };
  await act(async () =>
    root.render([
      createElement(Harness, { key: "left", messageId: "left", state }),
      createElement(Harness, { key: "right", messageId: "right", initial: "Черновик" }),
    ]),
  );
  await input("/stop");
  await act(async () => host.querySelector<HTMLButtonElement>(".agent-send")!.click());
  expect(stop).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  const right = host.querySelector<HTMLTextAreaElement>("#right")!;
  expect(right.value).toBe("Черновик");
  await act(async () => right.form!.querySelector<HTMLButtonElement>(".agent-context-chip button")!.click());
  expect(document.activeElement).toBe(right);
});

it("shows open tabs immediately, filters by title and selects an exact SQL target", async () => {
  editorTabs = [
    { id: "editor-a", name: "Выручка.sql" },
    { id: "editor-b", name: "Заказы.sql" },
  ];
  await render();
  await input("Поправь @выруч");
  expect(options().map((option) => option.textContent)).toEqual([
    expect.stringContaining("Выручка.sql"),
  ]);
  await key("Enter");
  expect(send).not.toHaveBeenCalled();
  expect(textarea().value).toBe("Поправь ");
  expect(
    host.querySelector('[aria-label="Убрать запрос Выручка.sql"]'),
  ).not.toBeNull();
  await input("Поправь @заказ");
  await key("Tab");
  expect(
    host.querySelector('[aria-label="Убрать запрос Выручка.sql"]'),
  ).toBeNull();
  expect(
    host.querySelector('[aria-label="Убрать запрос Заказы.sql"]'),
  ).not.toBeNull();
});

it("mentions an open native file by path and does not duplicate it among project results", async () => {
  editorTabs = [
    { id: "file-tab", name: "monthly.sql", path: "sql/monthly.sql" },
  ];
  await render();
  await input("Посмотри @");
  await results();
  expect(
    options().filter((option) => option.title === "sql/monthly.sql"),
  ).toHaveLength(1);
  await act(async () => options()[0].click());
  expect(
    host.querySelector('[aria-label="Убрать файл sql/monthly.sql"]'),
  ).not.toBeNull();
  expect(host.querySelector('[aria-label^="Убрать запрос"]')).toBeNull();
});

it("keeps editor targets available when project file search fails or its attachment limit is reached", async () => {
  editorTabs = [{ id: "editor-a", name: "Query.sql" }];
  vi.mocked(api).mockRejectedValue(new Error("Search unavailable"));
  await render(
    "",
    Array.from({ length: 20 }, (_, i) => `file-${i}`),
  );
  await input("Измени @");
  await key("Enter");
  expect(
    host.querySelector('[aria-label="Убрать запрос Query.sql"]'),
  ).not.toBeNull();
});

it("selects a project file at the caret without replacing surrounding text, then removes its chip", async () => {
  await render();
  await input("Проверь @Мои и сравни", "Проверь @Мои".length);
  await results();
  expect(api).toHaveBeenCalledWith(
    "/api/project/files?q=%D0%9C%D0%BE%D0%B8",
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  await act(async () => options()[1].click());
  expect(textarea().value).toBe("Проверь  и сравни");
  expect(textarea().selectionStart).toBe("Проверь ".length);
  expect(document.activeElement).toBe(textarea());
  const chip = host.querySelector<HTMLButtonElement>(
    '[aria-label="Убрать файл data/Мои данные.csv"]',
  );
  expect(chip).not.toBeNull();
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  await act(async () => chip!.click());
  expect(
    host.querySelector('[aria-label="Убрать файл data/Мои данные.csv"]'),
  ).toBeNull();
});

it("uses arrows and Enter to select without submitting, and Escape closes only suggestions", async () => {
  await render();
  await input("Сравни @");
  await results();
  await key("ArrowDown");
  expect(textarea().getAttribute("aria-activedescendant")).toBe(
    options()[1].id,
  );
  await key("Enter");
  expect(send).not.toHaveBeenCalled();
  expect(
    host.querySelector('[aria-label="Убрать файл data/Мои данные.csv"]'),
  ).not.toBeNull();
  await input("Сравни @sql");
  await results();
  const parentKey = vi.fn();
  document.body.addEventListener("keydown", parentKey);
  await key("Escape");
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(parentKey).not.toHaveBeenCalled();
  document.body.removeEventListener("keydown", parentKey);
  await key("Enter", { ctrlKey: true });
  expect(send).toHaveBeenCalledOnce();
});

it("ignores email mentions and composing Enter, and keeps board context removable", async () => {
  await render();
  await input("email@example.com");
  await results();
  expect(api).not.toHaveBeenCalled();
  await input("Проверь @");
  await results();
  await key("Enter", { isComposing: true });
  expect(host.querySelector('[role="listbox"]')).not.toBeNull();
  expect(send).not.toHaveBeenCalled();
  const parentKey = vi.fn();
  document.body.addEventListener("keydown", parentKey);
  await key("Escape", { isComposing: true });
  document.body.removeEventListener("keydown", parentKey);
  expect(parentKey).not.toHaveBeenCalled();
  expect(host.querySelector('[role="listbox"]')).not.toBeNull();
  const chip = host.querySelector<HTMLButtonElement>(
    '[aria-label="Убрать из контекста Поездки по дням"]',
  );
  expect(chip).not.toBeNull();
  await act(async () => chip!.click());
  expect(dismissBoard).toHaveBeenCalledWith("chart");
});

it("aborts obsolete searches and ignores a late response, including after dismissal", async () => {
  let first!: (value: unknown) => void;
  vi.mocked(api).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        first = resolve;
      }),
  );
  await render();
  await input("@old");
  await results();
  const signal = vi.mocked(api).mock.calls[0][1]!.signal!;
  await input("@new");
  await results();
  expect(signal.aborted).toBe(true);
  await act(async () => first({ files: ["old.sql"], truncated: false }));
  expect(options().map((option) => option.textContent)).not.toContain(
    "old.sql",
  );
  let dismissed!: (value: unknown) => void;
  vi.mocked(api).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        dismissed = resolve;
      }),
  );
  await input("@later");
  await results();
  await key("Escape");
  await act(async () => dismissed({ files: ["later.sql"], truncated: false }));
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});

it("shows empty and failed searches with retry, and never duplicates a selected file", async () => {
  vi.mocked(api).mockResolvedValueOnce({ files: [], truncated: false });
  await render("", ["sql/monthly.sql"]);
  await input("@nothing");
  await results();
  expect(host.textContent).toContain("Файлы не найдены");
  vi.mocked(api).mockRejectedValueOnce(new Error("Нет связи с проектом"));
  await input("@sql");
  await results();
  expect(host.textContent).toContain("Нет связи с проектом");
  const retry = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Повторить",
  );
  await act(async () => retry!.click());
  await results();
  expect(options().map((option) => option.textContent)).not.toContain(
    "sql/monthly.sql",
  );
  await key("Tab");
  expect(host.querySelectorAll('[aria-label^="Убрать файл"]')).toHaveLength(2);
  expect(send).not.toHaveBeenCalled();
});

it("shows the file limit without starting another search", async () => {
  await render(
    "",
    Array.from({ length: 20 }, (_, n) => `${n}.sql`),
  );
  await input("@next");
  await results();
  expect(api).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Можно указать до 20 файлов");
});

it("shows persisted references without removal controls in message history", async () => {
  await act(async () =>
    root.render(
      createElement(AgentContextChips, {
        filePaths: ["data/Мои данные.csv"],
        boardNodes: [{ id: "chart", title: "Поездки по дням" }],
      }),
    ),
  );
  expect(host.textContent).toContain("data/Мои данные.csv");
  expect(host.textContent).toContain("Поездки по дням");
  expect(host.querySelector("button")).toBeNull();
});

it("collapses identical board titles, keeps arrows separate and removes actual IDs", async () => {
  const nodes = Array.from({ length: 7 }, (_, i) => ({ id: String(i), title: "Блок" }));
  const dismiss = vi.fn();
  const renderGroup = async (editable: boolean) => {
    await act(async () => root.render(createElement(AgentContextChips, {
      filePaths: [], boardNodes: nodes,
      boardEdges: [{ id: "arrow", label: "Блок" }],
      onDismissBoardNode: editable ? dismiss : undefined,
    })));
  };
  await renderGroup(false);
  expect(host.querySelectorAll(".agent-context-chip")).toHaveLength(2);
  expect(host.textContent).toContain("× 7");
  expect(host.querySelector("button")).toBeNull();
  await renderGroup(true);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Убрать из контекста Блок №3"]')!.click());
  expect(dismiss.mock.calls).toEqual([["2"]]);
  dismiss.mockClear();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Убрать из контекста Блок × 7"]')!.click());
  expect(dismiss.mock.calls.flat()).toEqual(nodes.map((n) => n.id));
});
