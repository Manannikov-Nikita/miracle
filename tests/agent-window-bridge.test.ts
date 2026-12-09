// @vitest-environment jsdom
import { act, createElement } from "react";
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
  open = vi.fn(async () => {}),
  jupyterConnection = { id: "jupyter", profileScope: "f3b4e89b-1090-42c6-961c-aea559683448" },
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
        createElement(AgentWindowBridge, { list: () => windows, reveal, open, jupyterConnection }),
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
        ([, options]) => options?.body === JSON.stringify({ focused: true }),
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
