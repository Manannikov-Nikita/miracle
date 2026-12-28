// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentChat, AgentTurn } from "../src/shared/agents";
import { api } from "../src/client/api";
import { ProjectSync, ProjectSyncContext } from "../src/client/agents/ProjectSync";
import { useAgentChat, type AgentChatState } from "../src/client/agents/useAgentChat";
import { sqlFormatStorageKey } from "../src/client/sql-format-preferences";
import { SAVED_COLORS_STORAGE_KEY } from "../src/client/colors/saved-colors";
import { SAVED_PALETTES_STORAGE_KEY } from "../src/client/colors/saved-palettes";
import { setProjectSettings } from "../src/client/project-settings";
import { defaultFonts, saveFonts } from "../src/client/font-preferences";
import { defaultTextStyles } from "../src/shared/font-preferences";

vi.mock("../src/client/api", () => ({ api: vi.fn(), json: JSON.stringify }));

const chat = (id: string): AgentChat => ({
  id, profileId: "profile", provider: "codex", title: id, createdAt: "now", updatedAt: "now",
});
const turn = (chatId: string): AgentTurn => ({
  id: `turn-${chatId}`, chatId, status: "running", context: {}, createdAt: "now",
});
let project: ProjectSync, root: Root;
let chats: AgentChat[], turns: AgentTurn[];
let left: AgentChatState, right: AgentChatState, draft: AgentChatState;

function ThreeTabs() {
  left = useAgentChat("left");
  right = useAgentChat("right");
  draft = useAgentChat("");
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  project = new ProjectSync();
  root = createRoot(document.createElement("div"));
  chats = [chat("left"), chat("right")];
  turns = [turn("left"), { ...turn("right"), status: "waiting" }];
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/api/project") return { projectRoot: "/project" } as never;
    if (path === "/api/agent-profiles") return [{ id: "profile" }] as never;
    if (path === "/api/chats" && options?.method === "POST") {
      const created = chat("created");
      chats = [created, ...chats];
      project.emit({ id: 1, type: "chat.updated", data: created });
      return created as never;
    }
    if (path === "/api/chats") return chats as never;
    if (path === "/api/agent-state")
      return { activeTurn: turns[0] ?? null, activeTurns: turns } as never;
    const item = chats.find(item => path === `/api/chats/${item.id}`);
    if (item) return {
      chat: item, turns: turns.filter(value => value.chatId === item.id), messages: [],
    } as never;
    if (path === "/api/agent-turns/turn-right/cancel") {
      turns = turns.filter(value => value.chatId !== "right");
      project.emit({ id: 10, type: "turn.updated", data: { ...turn("right"), status: "cancelled" } });
      return { ok: true } as never;
    }
    if (path === "/api/agent-turns/turn-left/steer") return turn("left") as never;
    if (path === "/api/chats/created/messages") return turn("created") as never;
    throw new Error(`Unexpected request ${path}`);
  });
  await act(async () => root.render(createElement(
    ProjectSyncContext.Provider, { value: project }, createElement(ThreeTabs),
  )));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("isolates pending interactions, messages, unread status and cancellation across chat tabs", async () => {
  const reads = vi.mocked(api).mock.calls.map(([path]) => path);
  expect(reads.filter(path => path === "/api/chats")).toHaveLength(1);
  expect(reads.filter(path => path === "/api/agent-state")).toHaveLength(1);
  expect(reads.filter(path => path.startsWith("/api/chats/")).sort()).toEqual([
    "/api/chats/left", "/api/chats/right",
  ]);
  expect(left.active).toEqual(turns[0]);
  expect(right.active).toEqual(turns[1]);
  expect(draft.selected).toBe("");
  expect(draft.active).toBeNull();
  expect(draft.activeTurns).toEqual(turns);
  expect(draft.conversation).toBeNull();
  await act(async () => {
    project.emit({ id: 1, type: "agent.event", data: {
      chatId: "right", id: "question", turnId: "turn-right", role: "question",
      content: "Продолжить?", createdAt: "today",
    } });
    project.emit({ id: 2, type: "turn.updated", data: turn("right") });
  });
  expect(left.unread).toBe(false);
  expect(draft.unread).toBe(false);
  expect(right.unread).toBe(true);
  expect(left.conversation?.messages).toEqual([]);
  expect(right.conversation?.messages[0].content).toBe("Продолжить?");
  expect(left.active?.id).toBe("turn-left");
  expect(right.active?.status).toBe("running");
  await act(async () => right.stop());
  expect(api).toHaveBeenCalledWith("/api/agent-turns/turn-right/cancel", { method: "POST" });
  expect(right.active).toBeNull();
  expect(left.active?.id).toBe("turn-left");
  expect(draft.activeTurns).toEqual([turn("left")]);
});

it("reports live work and prompts only for the corresponding chat, even with its panel closed", async () => {
  expect(left.tabStatus?.state).toBe("running");
  expect(right.tabStatus).toEqual({ state: "waiting", label: "Ожидает разрешения" });
  expect(draft.tabStatus).toBeUndefined();
  await act(async () => project.emit({
    id: 1, type: "agent.event", data: {
      chatId: "right", id: "question", turnId: "turn-right", role: "question",
      content: "Продолжить?", createdAt: "today",
      details: { question: { id: "question", status: "pending", questions: [] } },
    },
  }));
  expect(right.tabStatus).toEqual({ state: "waiting", label: "Ожидает ответа" });
  await act(async () => right.stop());
  expect(right.tabStatus?.state).toBe("cancelled");
  expect(left.tabStatus?.state).toBe("running");
  expect(draft.tabStatus).toBeUndefined();
});

it("retains a fast turn's result until that specific result is dismissed", async () => {
  const first = turn("left");
  const next = { ...first, id: "next" };
  await act(async () => {
    project.emit({ id: 1, type: "turn.updated", data: { ...first, status: "completed" } });
  });
  const dismiss = left.tabStatus?.dismiss;
  expect(left.tabStatus?.state).toBe("success");
  expect(dismiss).toBeTypeOf("function");
  await act(async () => left.show());
  expect(left.tabStatus?.dismiss).toBe(dismiss);
  await act(async () => {
    left.close();
    project.emit({ id: 2, type: "turn.updated", data: next });
    project.emit({ id: 3, type: "turn.updated", data: { ...next, status: "failed" } });
    dismiss!();
  });
  expect(left.tabStatus?.state).toBe("error");
  await act(async () => left.tabStatus!.dismiss!());
  expect(left.tabStatus).toBeUndefined();
  await act(async () => project.emit({ id: 3, type: "turn.updated", data: { ...next, status: "failed" } }));
  expect(left.tabStatus).toBeUndefined();
});

it("never restores a completed status from chat history or after changing chats", async () => {
  const ended = { ...turn("left"), status: "interrupted" as const };
  await act(async () => project.emit({ id: 1, type: "turn.updated", data: ended }));
  expect(left.tabStatus?.state).toBe("interrupted");
  await act(async () => left.setSelected("right"));
  expect(left.tabStatus?.state).toBe("waiting");
  vi.mocked(api).mockResolvedValueOnce({ chat: chat("left"), turns: [ended], messages: [] });
  await act(async () => left.setSelected("left"));
  expect(left.conversation?.turns).toEqual([ended]);
  expect(left.tabStatus).toBeUndefined();
});

it("keeps a live completion that arrives after its snapshot without announcing an old turn", async () => {
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path !== "/api/agent-state") return original(path, options);
    options?.onEventCursor?.(10);
    return { activeTurns: [] } as never;
  });
  await act(async () => left.refresh());
  expect(left.tabStatus).toBeUndefined();
  const ended = { ...turn("left"), status: "completed" };
  await act(async () => project.emit({ id: 7, type: "turn.updated", data: { ...ended, id: "older" } }));
  expect(left.tabStatus).toBeUndefined();
  await act(async () => project.emit({ id: 9, type: "turn.updated", data: ended }));
  expect(left.tabStatus?.state).toBe("success");
});

it("refreshes Claude trust after a rejected send without replaying it or leaving a stale warning", async () => {
  const original = vi.mocked(api).getMockImplementation()!;
  const changed = Object.assign(new Error("Проверьте настройки проекта Claude"), {
    code: "AGENT_CLAUDE_PROJECT_CHANGED",
  });
  let trusted = false;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/api/agent-profiles")
      return [{ id: "profile", provider: "claude", trusted }] as never;
    if (path === "/api/chats/created/messages" && !trusted) throw changed;
    return original(path, options);
  });
  await act(async () => {
    await expect(draft.send("Проверка", "profile", "request")).rejects.toBe(changed);
  });
  expect(draft.profiles[0].trusted).toBe(false);
  trusted = true;
  await act(async () => draft.refreshProfiles());
  expect(draft.profiles[0].trusted).toBe(true);
  expect(draft.error).toBe("");
  expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/chats/created/messages")).toHaveLength(1);
  await act(async () => draft.send("Проверка", "profile", "request"));
  expect(draft.active?.chatId).toBe("created");
});

it("tracks a submitted turn that finishes before its first transcript is rendered", async () => {
  const original = vi.mocked(api).getMockImplementation()!;
  const ended = { ...turn("created"), status: "completed" };
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path !== "/api/chats/created") return original(path, options);
    options?.onEventCursor?.(5);
    return { chat: chat("created"), turns: [ended], messages: [] } as never;
  });
  await act(async () => draft.send("Проверка", "profile", "new-request"));
  expect(draft.active).toBeNull();
  await act(async () => project.emit({ id: 4, type: "turn.updated", data: ended }));
  expect(draft.tabStatus?.state).toBe("success");
});

it("passes only valid format overrides on a new turn and keeps them outside model context", async () => {
  localStorage.setItem(sqlFormatStorageKey(), JSON.stringify({ keywordCase: "lower", unknown: "secret" }));
  localStorage.setItem(sqlFormatStorageKey("trino"), JSON.stringify({ indent: 74, disabled: false, maxLineLength: 0 }));
  try {
    await act(async () => draft.send("SQL", "profile", "request"));
    const request = vi.mocked(api).mock.calls.find(([path]) => path === "/api/chats/created/messages");
    const body = JSON.parse(String(request?.[1]?.body));
    expect(body.sqlFormat).toEqual({ general: { keywordCase: "lower" }, trino: { disabled: false, maxLineLength: 0 } });
    expect(body.context).not.toHaveProperty("sqlFormat");
  } finally {
    localStorage.removeItem(sqlFormatStorageKey());
    localStorage.removeItem(sqlFormatStorageKey("trino"));
  }
});

it("keeps personal canvas fonts in the transient tool input and respects shared fonts", async () => {
  const board = defaultTextStyles.map((style, index) =>
    index === 1 ? { name: "Подпись", fontSize: 21 } : style);
  try {
    saveFonts({ ...defaultFonts, text: "onest", interface: "serif", textStyles: { board } });
    await act(async () => draft.send("Доска", "profile", "request"));
    const body = (path: string) => JSON.parse(String(vi.mocked(api).mock.calls.find(([p]) => p === path)?.[1]?.body));
    const request = body("/api/chats/created/messages");
    expect(JSON.stringify(request.context)).not.toContain("Подпись");
    expect(request.colorContext.fonts).toEqual({ text: "onest", table: "sans", shape: "sans", textStyles: { board } });
    setProjectSettings({ settings: { version: 1, fonts: defaultFonts } });
    await act(async () => left.send("Уточнение", "profile", "new-steer"));
    expect(body("/api/agent-turns/turn-left/steer").colorContext).not.toHaveProperty("fonts");
  } finally {
    setProjectSettings({});
    saveFonts(defaultFonts);
  }
});

it("sends named colors and the view theme only in transient MCP input, respecting the project lock", async () => {
  const colors = [{ id: "c", name: "Основной текст на карточках", color: "#ABCDEF" }];
  const sets = [{ id: "p", name: "Продукты", colors: ["#112233"] }];
  localStorage.setItem("miracle.appearance", "blueprint");
  localStorage.setItem("miracle.board.background", "#334455");
  localStorage.setItem(SAVED_COLORS_STORAGE_KEY, JSON.stringify({ version: 1, colors }));
  localStorage.setItem(SAVED_PALETTES_STORAGE_KEY, JSON.stringify({ version: 1, palettes: sets }));
  try {
    await act(async () => draft.send("Доска", "profile", "request"));
    const input = (url: string) => JSON.parse(String(vi.mocked(api).mock.calls.find(([p]) => p === url)?.[1]?.body));
    const initial = input("/api/chats/created/messages");
    expect(initial.context).not.toHaveProperty("colorContext");
    expect(initial.colorContext).toEqual({
      theme: "blueprint", boardBackground: "#334455", palettes: { colors, sets },
    });
    setProjectSettings({ settings: { version: 1, palettes: { colors: [], sets: [] } } });
    localStorage.setItem("miracle.appearance", "material-light");
    await act(async () => left.send("Уточнение", "profile", "new-steer"));
    expect(input("/api/agent-turns/turn-left/steer").colorContext).toEqual({
      theme: "material-light", boardBackground: "#334455",
    });
  } finally {
    setProjectSettings({});
    for (const key of ["miracle.appearance", "miracle.board.background", SAVED_COLORS_STORAGE_KEY, SAVED_PALETTES_STORAGE_KEY])
      localStorage.removeItem(key);
  }
});

it("creates a chat and steers another in parallel without switching existing tabs", async () => {
  await act(async () => {
    await Promise.all([
      draft.send("Новая задача", "profile", "new-request"),
      left.send("Уточнение", "profile", "steer-request"),
    ]);
  });
  expect(draft.selected).toBe("created");
  expect(draft.active?.chatId).toBe("created");
  expect(left.selected).toBe("left");
  expect(right.selected).toBe("right");
  expect(right.chats[0].id).toBe("created");
  // All three fixtures share a timestamp. Refreshing existing metadata must
  // not lift that chat over the newly created one.
  await act(async () => project.emit({
    id: 2, type: "chat.updated", data: { ...chat("left"), title: "Обновлённый" },
  }));
  expect(right.chats.map(item => item.id)).toEqual(["created", "left", "right"]);
  expect(right.chats[1].title).toBe("Обновлённый");
  expect(right.active?.status).toBe("waiting");
  expect(api).toHaveBeenCalledWith("/api/chats/created/messages", expect.objectContaining({ method: "POST" }));
  expect(api).toHaveBeenCalledWith("/api/agent-turns/turn-left/steer", expect.objectContaining({ method: "POST" }));
});

it("does not steal focus or a newer waiting status when POST responses arrive late", async () => {
  const original = vi.mocked(api).getMockImplementation()!;
  let release!: () => void;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/api/chats" && options?.method === "POST")
      await new Promise<void>(resolve => { release = resolve; });
    if (path === "/api/chats/created/messages") {
      turns = [...turns, { ...turn("created"), status: "waiting" }];
      project.emit({ id: 2, type: "turn.updated", data: turns.at(-1) });
    }
    return original(path, options);
  });
  let pending!: Promise<void>;
  await act(async () => { pending = draft.send("Новая задача", "profile", "request"); });
  await act(async () => draft.setSelected("right"));
  await act(async () => {
    release();
    await pending;
  });
  expect(draft.selected).toBe("right");
  expect(draft.conversation?.chat.id).toBe("right");
  expect(draft.active?.chatId).toBe("right");
  expect(draft.activeTurns.find(item => item.chatId === "created")?.status).toBe("waiting");
});

it("keeps a newer event for one chat while refreshing another from the same snapshot", async () => {
  const original = vi.mocked(api).getMockImplementation()!;
  let release!: () => void;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path !== "/api/agent-state") return original(path, options);
    options?.onEventCursor?.(5);
    await new Promise<void>(resolve => { release = resolve; });
    return { activeTurns: [turn("left"), turn("right")] } as never;
  });
  await act(async () => {
    const pending = right.refresh();
    project.emit({ id: 6, type: "turn.updated", data: { ...turn("left"), status: "completed" } });
    release();
    await pending;
  });
  expect(right.active).toEqual(turn("right"));
  expect(right.activeTurns).toEqual([turn("right")]);
  expect(right.unread).toBe(false);
});
