// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentWindow } from "../src/shared/agent-windows";
import {
  AgentWindowBridge,
  agentBrowserViewId,
  openAgentObjectLink,
  requestAgentFocus,
} from "../src/client/agents/AgentWindowBridge";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import { api } from "../src/client/api";
import { selectedWholeLine } from "../src/client/components/text-editor-reveal";

it("reports only a whole line from the live editor and clears it when the selection changes", () => {
  const selection = { startLineNumber: 3, endLineNumber: 3, startColumn: 1, endColumn: 8 };
  const editor = {
    getSelection: () => selection,
    getModel: () => ({ getLineMaxColumn: () => 8 }),
  } as unknown as Parameters<typeof selectedWholeLine>[0];
  expect(selectedWholeLine(editor)).toBe(3);
  selection.endColumn = 7;
  expect(selectedWholeLine(editor)).toBeUndefined();
  selection.endColumn = 8;
  selection.endLineNumber = 4;
  expect(selectedWholeLine(editor)).toBeUndefined();
});

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
const item: AgentWindow = {
  windowId: "canvas:one",
  kind: "board",
  name: "Board",
  pane: "board",
  column: 1,
  focused: true,
  visible: true,
  documentId: "one",
};
let cleanup: (() => Promise<void>) | undefined;

async function mount(
  reveal: (
    item: AgentWindow,
    target: { windowId: string },
    signal: AbortSignal,
  ) => Promise<Element>,
  windows: AgentWindow[] = [item],
  open: ComponentProps<typeof AgentWindowBridge>["open"] = vi.fn(
    async () => {},
  ),
  jupyterConnection = {
    id: "jupyter",
    profileScope: "f3b4e89b-1090-42c6-961c-aea559683448",
  },
  panel?: ComponentProps<typeof AgentWindowBridge>["panel"],
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sync = new ProjectSync();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: sync },
        createElement(AgentWindowBridge, {
          list: () => windows,
          reveal,
          open,
          jupyterConnection,
          panel,
        }),
      ),
    ),
  );
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return sync;
}
afterEach(async () => {
  await cleanup?.();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function request(sync: ProjectSync, view: string = agentBrowserViewId) {
  sync.emit({
    id: 1,
    entityId: view,
    type: "agent.window.request",
    data: { requestId: "request", turnId: "owner" },
  });
}

function replies() {
  return vi
    .mocked(api)
    .mock.calls.filter(([, options]) => options?.method === "POST")
    .map(([, options]) => JSON.parse(String(options?.body)));
}

it("opens a closed slide on its originating page and confirms only the requested block", async () => {
  const slide: AgentWindow = {
    ...item,
    documentId: "deck",
    kind: "presentation",
    windowId: "canvas:deck",
    pane: "presentation",
  };
  const windows = [item];
  const target = {
    kind: "presentation",
    id: "deck",
    slideId: "s1",
    nodeId: "chart",
  };
  const open = vi.fn(async () => {
    windows.push(slide);
  });
  const reveal = vi.fn(async () => document.body);
  const sync = await mount(reveal, windows, open);
  vi.mocked(api).mockResolvedValueOnce({
    kind: "open",
    target,
    remainingMs: 10000,
  });
  request(sync, "another-page");
  expect(api).not.toHaveBeenCalled();
  request(sync);
  request(sync);
  await vi.waitFor(() => expect(replies()).toEqual([{
    focused: true, window: slide, target: {windowId:slide.windowId, slideId:"s1", nodeId:"chart"},
  }]));
  expect(open).toHaveBeenCalledExactlyOnceWith(target, expect.any(AbortSignal));
  expect(reveal).toHaveBeenCalledExactlyOnceWith(
    slide,
    {
      windowId: slide.windowId,
      slideId: target.slideId,
      nodeId: target.nodeId,
    },
    expect.any(AbortSignal),
    true,
  );
});

it("opens a requested panel independently of tab selection and respects a visible dialog", async () => {
  const panel = vi.fn(async () => {});
  const reveal = vi.fn(async () => document.body);
  const open = vi.fn(async () => {});
  const sync = await mount(reveal, [item], open, undefined, panel);
  const action = { kind: "panel", target: "settings", remainingMs: 10000 };
  const dialog = document.createElement("section");
  dialog.setAttribute("role", "dialog");
  dialog.hidden = true;
  document.body.append(dialog);
  try {
    vi.mocked(api).mockResolvedValueOnce(action);
    request(sync);
    await vi.waitFor(() => expect(replies()).toEqual([{ focused: true, panel:"settings" }]));
    expect(panel).toHaveBeenCalledExactlyOnceWith(
      "settings",
      expect.any(AbortSignal),
    );
    dialog.hidden = false;
    vi.mocked(api).mockResolvedValueOnce(action);
    request(sync);
    await vi.waitFor(() =>
      expect(replies()[1]).toEqual({
        error: expect.stringContaining("диалог"),
      }),
    );
    expect(panel).toHaveBeenCalledOnce();
    expect(reveal).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  } finally {
    dialog.remove();
  }
});

it.each(["open", "panel"])(
  "aborts pending %s only when its own turn stops",
  async (kind) => {
    const reveal = vi.fn(async () => document.body);
    let signal: AbortSignal | undefined;
    let release!: () => void;
    const wait = async (_target: unknown, pending: AbortSignal) => {
      signal = pending;
      // The underlying action may return normally even when a turn was cancelled.
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    const sync = await mount(reveal, [], wait, undefined, wait);
    vi.mocked(api).mockResolvedValueOnce({
      kind,
      target: kind === "panel" ? "search" : { kind: "query", id: "saved" },
      remainingMs: 10000,
    });
    request(sync);
    await vi.waitFor(() => expect(signal).toBeDefined());
    sync.emit({
      id: 2,
      type: "turn.updated",
      data: { id: "other", status: "cancelled" },
    });
    expect(signal!.aborted).toBe(false);
    sync.emit({
      id: 3,
      type: "turn.updated",
      data: { id: "owner", status: "cancelled" },
    });
    expect(signal!.aborted).toBe(true);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reveal).not.toHaveBeenCalled();
    expect(replies()).toEqual([]);
  },
);

it("reveals an existing terminal without opening a new document", async () => {
  const terminal: AgentWindow = {
    ...item,
    documentId: "t",
    kind: "terminal",
    pane: "secondary",
    column: 2,
    windowId: "terminal:t",
  };
  const reveal = vi.fn(async () => document.body);
  const open = vi.fn(async () => {});
  const sync = await mount(reveal, [item, terminal], open);
  const target = { windowId: terminal.windowId };
  vi.mocked(api).mockResolvedValueOnce({
    kind: "focus",
    target,
    remainingMs: 10000,
  });
  request(sync);
  await vi.waitFor(() => expect(replies()).toEqual([{ focused: true, window:terminal, target }]));
  expect(reveal).toHaveBeenCalledExactlyOnceWith(
    terminal,
    target,
    expect.any(AbortSignal),
    false,
  );
  expect(open).not.toHaveBeenCalled();
});

it("reuses the saved query editor in its own column and carries the requested line", async () => {
  const reveal = vi.fn(async () => document.body);
  const open = vi.fn(async () => {});
  const editor: AgentWindow = { ...item, windowId: "editor:tab", documentId: "tab",
    queryId: "saved", pane: "secondary", column: 2, kind: "sql" };
  await mount(reveal, [item, editor], open);
  await openAgentObjectLink({ kind: "query", id: "saved", line: 12 });
  expect(open).not.toHaveBeenCalled();
  expect(reveal.mock.calls[0]).toEqual([editor, { windowId: "editor:tab", line: 12 }, expect.any(AbortSignal), true]);
});

it("opens a missing notebook by path and connection before focusing its cell", async () => {
  const reveal = vi.fn(async () => document.body);
  const notebook: AgentWindow = { ...item, kind: "notebook", documentId: "notes.ipynb",
    path: "notes.ipynb", connectionId: "jupyter", windowId: "notebook:current" };
  const windows = [{ ...notebook, connectionId: "other", windowId: "notebook:other" }];
  const open = vi.fn(async () => { windows.push(notebook); });
  await mount(reveal, windows, open);
  const link = { kind: "notebook", connectionId: "previous-session", profileScope: "f3b4e89b-1090-42c6-961c-aea559683448", path: "notes.ipynb", cellId: "intro" } as const;
  await openAgentObjectLink(link);
  expect(open).toHaveBeenCalledWith({ ...link, connectionId: "jupyter" }, expect.any(AbortSignal));
  expect(reveal.mock.calls[0]).toEqual([notebook, { windowId: "notebook:current", cellId: "intro" }, expect.any(AbortSignal), true]);
});

it("reports a different Jupyter connection without selecting a same-path tab", async () => {
  const reveal = vi.fn(async () => document.body);
  const open = vi.fn(async () => {});
  await mount(reveal, [], open);
  for (const profileScope of [undefined, "523502f7-e624-4295-a12f-585194446d05"]) {
    await expect(openAgentObjectLink({ kind: "remote-file", path: "notes.py", connectionId: "other", profileScope }))
      .rejects.toThrow("Подключите");
  }
  expect(open).not.toHaveBeenCalled();
  expect(reveal).not.toHaveBeenCalled();
});

it.each(["file", "remote-file"] as const)("does not focus the deleted %s draft at the linked path", async (kind) => {
  const reveal = vi.fn(async () => document.body);
  const deleted: AgentWindow = { ...item, kind, pane: "sql", path: "draft.txt", deleted: true, connectionId: "jupyter" };
  const open = vi.fn(async () => { throw new Error("Файл удалён"); });
  await mount(reveal, [deleted], open);
  const link = kind === "file" ? { kind, path: "draft.txt" } : { kind, connectionId: "jupyter", path: "draft.txt" };
  await expect(openAgentObjectLink(link)).rejects.toThrow("Файл удалён");
  expect(open).toHaveBeenCalledOnce();
  expect(reveal).not.toHaveBeenCalled();
});

it("cancels a slow reveal when the originating turn ends", async () => {
  const block = document.createElement("article");
  let release!: () => void;
  let received: AbortSignal | undefined;
  const sync = await mount(async (_item, _target, signal) => {
    received = signal;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return block;
  });
  vi.mocked(api).mockResolvedValueOnce({
    kind: "focus",
    target: { windowId: item.windowId },
    remainingMs: 10000,
  });
  sync.emit({
    id: 1,
    entityId: agentBrowserViewId,
    type: "agent.window.request",
    data: { requestId: "r", turnId: "t" },
  });
  await vi.waitFor(() => expect(received).toBeDefined());
  sync.emit({
    id: 2,
    type: "turn.updated",
    data: { id: "t", status: "cancelled" },
  });
  expect(received!.aborted).toBe(true);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(block.hasAttribute("data-agent-highlight")).toBe(false);
  expect(
    vi
      .mocked(api)
      .mock.calls.some(
        ([, options]) => options?.body && JSON.parse(String(options.body)).focused === true,
      ),
  ).toBe(false);
});

it("keeps a modal in place and never acknowledges a hidden target", async () => {
  const reveal = vi.fn(async () => document.body);
  await mount(reveal);
  const dialog = document.createElement("section");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  try {
    await expect(
      requestAgentFocus({ windowId: item.windowId }),
    ).rejects.toThrow("Закройте диалог");
    expect(reveal).not.toHaveBeenCalled();
  } finally {
    dialog.remove();
  }
});

it("clears the highlight on interaction with the indicated object or its descendants only", async () => {
  const owner = document.createElement("section");
  owner.dataset.agentWindow = item.windowId;
  const target = owner.appendChild(document.createElement("article"));
  const control = target.appendChild(document.createElement("button"));
  const neighbor = owner.appendChild(document.createElement("button"));
  document.body.append(owner);
  try {
    await mount(async () => target);
    await requestAgentFocus({ windowId: item.windowId });
    expect(target.hasAttribute("data-agent-highlight")).toBe(true);

    neighbor.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    control.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(target.hasAttribute("data-agent-highlight")).toBe(true);

    const handleClick = vi.fn();
    control.addEventListener("click", handleClick);
    control.click();
    expect(handleClick).toHaveBeenCalledOnce();
    expect(target.hasAttribute("data-agent-highlight")).toBe(false);

    await requestAgentFocus({ windowId: item.windowId });
    control.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(target.hasAttribute("data-agent-highlight")).toBe(false);
  } finally {
    owner.remove();
  }
});
