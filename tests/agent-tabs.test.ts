// @vitest-environment jsdom
import { expireDeletes, startDeleteClock } from "./delete-clock";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readAgentTabs, useAgentTabs } from "../src/client/agents/useAgentTabs";
import AgentHistoryPanel from "../src/client/agents/AgentHistoryPanel";
import {
  orderedPanes,
  paneColumns,
  panesInTabGroup,
  setPaneVisible,
  type PaneView,
} from "../src/client/workspace-panes";

let root: Root, view: PaneView, agents: ReturnType<typeof useAgentTabs>;
let host: HTMLDivElement;
const rememberView = vi.fn();
const sql: PaneView = { mode: "sql", focusedPane: "sql" };
const pair: PaneView = { mode: "chats", focusedPane: "chat2" };
const left = { key: "left", chatId: "sales", slot: "chat" };
const right = { key: "right", chatId: "traffic", slot: "chat2" };

function Workspace({ initial }: { initial: PaneView }) {
  const [current, setView] = useState(initial);
  view = current;
  agents = useAgentTabs(
    current,
    setView,
    (slot) => setView((previous) => setPaneVisible(previous, slot, false)),
    rememberView,
  );
  return null;
}

async function restore(initial: PaneView, saved?: unknown) {
  await act(async () => root.render(createElement(Workspace, { initial })));
  await act(async () => agents.restore(saved, initial));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps a document in the same strip, splits one chat out and merges it back by stable key", async () => {
  await restore(sql);
  await act(async () => agents.open({ target: "sql" }));
  const first = agents.current;
  expect(first.chatId).toBe("");
  expect(panesInTabGroup(view, "chat")).toEqual(["sql", "chat"]);
  await act(async () => agents.identify(first.key, "sales"));
  await act(async () => agents.open({ target: "chat" }));
  const second = agents.current;
  expect(second.key).not.toBe(first.key);
  expect(second.chatId).toBe("");
  expect(agents.tabs).toHaveLength(2);
  await act(async () => agents.open({ chatId: "sales" }));
  expect(agents.current.key).toBe(first.key);
  expect(agents.tabs).toHaveLength(2);

  await act(async () =>
    agents.open({ key: first.key, target: "chat", edge: "left" }),
  );
  expect(orderedPanes(view)).toEqual(["chat2", "chat"]);
  expect(agents.selected).toEqual({ chat: second.key, chat2: first.key });
  expect(agents.tabs.filter(agents.visible)).toHaveLength(2);
  await act(async () => agents.open({ key: first.key, target: "chat" }));
  expect(orderedPanes(view)).toEqual(["chat"]);
  expect(agents.current.key).toBe(first.key);
  expect(agents.tabs.filter(agents.visible)).toHaveLength(1);
  expect(rememberView).toHaveBeenCalledTimes(1);

  await act(async () => agents.remove(second));
  expect(agents.current.key).toBe(first.key);
  await act(async () => agents.remove(agents.current));
  expect(orderedPanes(view)).toEqual(["sql"]);
  expect(agents.launcher?.slot).toBeNull();
});

it("opens a new tab beside the focused conversation and leaves the other tab available", async () => {
  await restore(pair, { tabs: [left, right] });
  await act(async () => agents.open({ target: "chat2", beside: true }));
  const fresh = agents.current;
  expect(fresh).toMatchObject({ slot: "chat", chatId: "" });
  expect(agents.selected).toEqual({ chat: fresh.key, chat2: right.key });
  expect(agents.tabs).toHaveLength(3);
  await act(async () => agents.remove(fresh));
  expect(agents.selected).toEqual({ chat: left.key, chat2: right.key });
  expect(orderedPanes(view)).toEqual(["chat", "chat2"]);
  await act(async () => agents.open({ chatId: right.chatId }));
  expect(view.focusedPane).toBe("chat2");
  expect(agents.tabs).toHaveLength(2);
});

it("splits chats above and below, restores the grid, and merges or moves one tab at a time", async () => {
  await restore(pair, { tabs: [left, right] });
  await act(async () => agents.open({ target: "chat", edge: "bottom", chatId: "third" }));
  const third = agents.current;
  await act(async () => agents.open({ target: "chat2", edge: "top", chatId: "fourth" }));
  const fourth = agents.current;
  const columns = [["chat", "chat3"], ["chat4", "chat2"]];
  const selected = { chat: left.key, chat2: right.key, chat3: third.key, chat4: fourth.key };
  expect(paneColumns(view)).toEqual(columns);
  expect(agents.tabs.filter(agents.visible)).toHaveLength(4);
  expect(agents.selected).toEqual(selected);
  const restored = readAgentTabs(JSON.parse(JSON.stringify(agents.layout)), view);
  expect(restored.selected).toEqual(selected);
  expect(restored.tabs.map(tab => tab.key)).toEqual(agents.tabs.map(tab => tab.key));

  await act(async () => agents.open({ key: left.key, target: "chat4", edge: "bottom" }));
  expect(paneColumns(view)).toEqual(columns);
  expect(agents.selected).toEqual(selected);
  expect(agents.current.key).toBe(fourth.key);

  await act(async () => agents.open({ target: "chat2", beside: true }));
  const fresh = agents.current;
  expect(fresh.slot).toBe("chat3");
  expect(agents.selected).toEqual({ ...selected, chat3: fresh.key });
  await act(async () => agents.remove(fresh));
  expect(agents.selected).toEqual(selected);

  await act(async () => agents.open({ key: third.key, target: "chat4" }));
  expect(agents.current.slot).toBe("chat4");
  expect(paneColumns(view)).toEqual([["chat"], ["chat4", "chat2"]]);
  await act(async () => agents.open({ key: third.key, target: "chat", edge: "bottom" }));
  expect(paneColumns(view)).toEqual(columns);
  expect(agents.selected).toEqual(selected);
  expect(agents.tabs).toHaveLength(4);
  expect(agents.current.key).toBe(third.key);
});

it("opens beside in the same row of a mixed grid, then reveals the previous document", async () => {
  const grid: PaneView = {
    mode: "grid", columns: [["chat", "chat3"], ["sql", "board"]],
    focusedPane: "chat3", tabGroups: [["sql", "chat2"]],
  };
  await restore(grid, { tabs: [left, right] });
  expect(agents.current.slot).toBe("chat3");
  const previous = agents.current.key;
  await act(async () => agents.open({ beside: true }));
  expect(agents.current.slot).toBe("chat4");
  expect(paneColumns(view)).toEqual([["chat", "chat3"], ["sql", "chat4"]]);
  expect(panesInTabGroup(view, "chat4")).toEqual(["board", "chat4"]);
  expect(agents.selected.chat2).toBe(right.key);
  expect(agents.selected.chat3).toBe(previous);
  await act(async () => agents.remove(agents.current));
  expect(paneColumns(view)).toEqual(grid.columns);
  await act(async () => agents.open({ target: "chat", beside: true }));
  expect(agents.current.slot).toBe("chat2");
  expect(paneColumns(view)).toEqual([["chat", "chat3"], ["chat2", "board"]]);
  await act(async () => agents.remove(agents.current));
  expect(agents.current.key).toBe(right.key);
  expect(panesInTabGroup(view, "chat2")).toEqual(["sql", "chat2"]);
});

it("keeps a lone chat's identity when splitting it to the right of a hidden document", async () => {
  await restore(
    { mode: "chat3", focusedPane: "chat3", tabGroups: [["sql", "chat3"]] },
    { tabs: [{ ...left, slot: "chat3" }] },
  );
  await act(async () => agents.open({ key: left.key, target: "chat3", edge: "right" }));
  expect(paneColumns(view)).toEqual([["sql"], ["chat3"]]);
  expect(agents.current).toMatchObject({ key: left.key, slot: "chat3" });
  expect(agents.tabs).toHaveLength(1);
});

it("collapses the last chat to its original launcher and restores the same conversation after reload", async () => {
  await restore(sql, { tabs: [{ ...left, slot: null }] });
  const collapse = vi.fn(),
    open = vi.fn();
  agents.handles.current.set(left.key, {
    hasDraft: () => true,
    isOpen: () => true,
    collapse,
    open,
    refresh: vi.fn(),
  });
  await act(async () => agents.open({ key: left.key }));
  expect(agents.current).toMatchObject(left);
  await act(async () => agents.remove(agents.current));
  expect(collapse).toHaveBeenCalledOnce();
  expect(agents.launcher).toMatchObject({ ...left, slot: null });
  expect(agents.layout.recentlyClosed).toEqual(["sales"]);
  const saved = JSON.parse(JSON.stringify(agents.layout));
  expect(readAgentTabs(saved, sql).tabs).toMatchObject([
    { ...left, slot: null },
  ]);
  await act(async () => agents.open({ chatId: "sales" }));
  expect(agents.tabs).toHaveLength(1);
  expect(agents.layout.recentlyClosed).toEqual([]);
  await act(async () => agents.remove(agents.current, true));
  expect(collapse).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledTimes(3);
  expect(agents.layout.recentlyClosed).toEqual([]);
});

it("restores one launcher and at most five distinct recently closed chats", () => {
  const restored = readAgentTabs(
    {
      tabs: [
        { ...left, slot: null },
        { ...right, slot: null },
      ],
      recentlyClosed: [
        "sales",
        "sales",
        null,
        "../bad",
        "one",
        "two",
        "three",
        "four",
        "five",
      ],
    },
    sql,
  );
  expect(restored.tabs).toMatchObject([{ ...left, slot: null }]);
  expect(restored.recentlyClosed).toEqual([
    "sales",
    "one",
    "two",
    "three",
    "four",
  ]);
});

it("keeps the other tab selected and protects a draft when closing would discard it", async () => {
  await restore(pair, { tabs: [left, right] });
  startDeleteClock();
  const confirm = vi.fn();
  vi.stubGlobal("confirm", confirm);
  agents.handles.current.set(right.key, {
    hasDraft: () => true,
    isOpen: () => true,
    collapse: vi.fn(),
    open: vi.fn(),
    refresh: vi.fn(),
  });
  await act(async () => agents.remove(agents.current));
  expect(agents.tabs).toHaveLength(2);
  expect(agents.layout.recentlyClosed).toEqual([]);
  await act(async () => agents.pendingClose(right.key)!.cancel());
  await expireDeletes();
  expect(agents.tabs).toHaveLength(2);
  await act(async () => agents.remove(agents.current));
  await expireDeletes();
  expect(agents.current).toMatchObject(left);
  expect(agents.layout.recentlyClosed).toEqual(["traffic"]);
  await act(async () => agents.remove(agents.current));
  expect(agents.layout.recentlyClosed).toEqual(["sales", "traffic"]);
  expect(confirm).not.toHaveBeenCalled();
});

it("uses the focused column for a new conversation and keeps draft labels stable across a split", async () => {
  await restore(pair, { tabs: [left, right] });
  await act(async () => agents.open());
  const first = agents.current;
  expect(first.slot).toBe("chat2");
  expect(agents.selected.chat).toBe(left.key);
  const firstLabel = agents.title(first);
  await act(async () => agents.open({ beside: true }));
  const second = agents.current;
  expect(second.slot).toBe("chat");
  const secondLabel = agents.title(second);
  expect(secondLabel).not.toBe(firstLabel);
  await act(async () => agents.remove(first));
  expect(agents.title(agents.tabs.find((tab) => tab.key === second.key)!)).toBe(
    secondLabel,
  );
  expect(agents.selected.chat2).toBe(right.key);
});

it("preserves a floating draft when another conversation opens from history", async () => {
  await restore(sql);
  const floating = agents.launcher!;
  const focus = vi.fn();
  agents.handles.current.set(floating.key, {
    hasDraft: () => true,
    isOpen: () => false,
    collapse: vi.fn(),
    open: focus,
    refresh: vi.fn(),
  });
  await act(async () => agents.open({ chatId: "sales" }));
  expect(agents.current.chatId).toBe("sales");
  expect(agents.tabs.map((tab) => tab.key)).toContain(floating.key);
  await act(async () => agents.open({ key: floating.key }));
  expect(focus).toHaveBeenCalledTimes(1);
  await act(async () => agents.remove(agents.current, true));
  expect(agents.launcher?.key).toBe(floating.key);
  expect(agents.current.chatId).toBe("sales");
  expect(agents.tabs).toHaveLength(2);
});

it("filters history by provider and title and opens the requested chat beside the current one", async () => {
  const onOpen = vi.fn();
  const createdAt = "2026-12-11T00:00:00Z";
  const base = { createdAt, updatedAt: createdAt, profileId: "local" };
  await act(async () =>
    root.render(
      createElement(AgentHistoryPanel, {
        catalog: {
          chats: [
            { ...base, id: "sales", provider: "codex", title: "Продажи" },
            { ...base, id: "traffic", provider: "claude", title: "Трафик" },
          ],
          activeTurns: [
            {
              id: "t1",
              chatId: "sales",
              createdAt,
              context: {},
              status: "running",
            },
            {
              id: "t2",
              chatId: "traffic",
              createdAt,
              context: {},
              status: "waiting",
            },
          ],
          loading: false,
          error: "",
        },
        selected: "sales",
        recentlyClosed: ["missing", "traffic"],
        onOpen,
        onNew: vi.fn(),
        onNewWindow: vi.fn(),
        onRetry: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('[aria-current="true"]')?.textContent).toContain(
    "Работает",
  );
  expect(host.querySelector(".explorer-section-label")?.textContent).toContain(
    "Недавно закрытые",
  );
  expect(
    [...host.querySelectorAll("strong")].map((e) => e.textContent),
  ).toEqual(["Трафик", "Продажи"]);
  const input = host.querySelector("input")!;
  const filter = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await filter("CLAUDE");
  expect(host.textContent).not.toContain("Недавно закрытые");
  expect(host.textContent).not.toContain("Продажи");
  expect(host.textContent).toContain("Ждёт ответа");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Открыть рядом: Трафик"]')!
      .click(),
  );
  expect(onOpen).toHaveBeenCalledWith("traffic", true);
  await filter("прод");
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  expect(onOpen).toHaveBeenLastCalledWith("sales", false);
});

it("rejects duplicate or invalid restored tabs and supports legacy layouts", () => {
  const restored = readAgentTabs(
    {
      tabs: [
        left,
        { ...left, key: "duplicate" },
        { ...right, key: left.key },
        { ...right, key: "../bad" },
        { ...right, chatId: "invalid/id" },
        right,
      ],
      selected: { chat: "missing", chat2: right.key },
    },
    pair,
  );
  expect(restored.tabs).toMatchObject([left, right]);
  expect(restored.selected).toEqual({ chat: left.key, chat2: right.key });
  const legacy = readAgentTabs(null, { mode: "sql-chat", focusedPane: "chat" });
  expect(legacy.tabs).toHaveLength(1);
  expect(legacy.tabs[0]).toMatchObject({
    slot: "chat",
    key: legacy.selected.chat,
  });
  expect(legacy.tabs[0].chatId).toBeUndefined();
});
