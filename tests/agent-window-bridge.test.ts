// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentWindow } from "../src/shared/agent-windows";
import {
  AgentWindowBridge,
  agentBrowserViewId,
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
        createElement(AgentWindowBridge, { list: () => [item], reveal }),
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
