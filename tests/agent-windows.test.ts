import { expect, it, vi } from "vitest";
import {
  AgentWindows,
  requireAgentWindowTarget,
} from "../src/server/agents/windows";
import type { AgentWindow } from "../src/shared/agent-windows";

const board: AgentWindow = {
  windowId: "canvas:ab",
  kind: "board",
  name: "Sales",
  pane: "board",
  column: 2,
  visible: true,
  focused: false,
  documentId: "ab",
};

it("obtains a live inventory only from the originating browser and discards duplicate replies", async () => {
  const publish = vi.fn<(viewId: string, requestId: string) => void>();
  const broker = new AgentWindows(publish);
  const items = broker.list("view-a");
  const [view, id] = publish.mock.calls[0];
  expect(view).toBe("view-a");
  expect(() => broker.action("view-b", id)).toThrow();
  expect(() => broker.reply("view-b", id, { windows: [] })).toThrow();
  expect(broker.action(view, id)).toMatchObject({
    kind: "list",
    remainingMs: expect.any(Number),
  });
  expect(() => broker.reply(view, id, { focused: true })).toThrow();
  broker.reply(view, id, { windows: [board] });
  await expect(items).resolves.toEqual([board]);
  expect(() => broker.reply(view, id, { windows: [] })).toThrow();
  expect(() => broker.action(view, id)).toThrow();
});

it("reports focus only after the browser locates the requested object", async () => {
  const publish = vi.fn<(viewId: string, requestId: string) => void>();
  const broker = new AgentWindows(publish);
  const focus = broker.focus(
    "view",
    { windowId: board.windowId, nodeId: "gone" },
    "turn",
    () => true,
  );
  const [view, id] = publish.mock.calls[0];
  expect(broker.action(view, id)).toMatchObject({
    kind: "focus",
    target: { nodeId: "gone" },
  });
  broker.reply(view, id, { error: "Объект удалён" });
  await expect(focus).rejects.toMatchObject({
    code: "WINDOW_TARGET_UNAVAILABLE",
  });
  await expect(broker.list(undefined)).rejects.toMatchObject({
    code: "WINDOW_VIEW_UNAVAILABLE",
  });
});

it("expires disconnected views and refuses a replay after the agent stops", async () => {
  vi.useFakeTimers();
  try {
    let running = true;
    const publish = vi.fn<(viewId: string, requestId: string) => void>();
    const broker = new AgentWindows(publish, 100);
    const focus = broker.focus(
      "a",
      { windowId: board.windowId },
      "turn",
      () => running,
    );
    const [view, id] = publish.mock.calls[0];
    running = false;
    expect(() => broker.action(view, id)).toThrow();
    const expired = expect(focus).rejects.toMatchObject({
      code: "WINDOW_VIEW_UNAVAILABLE",
    });
    await vi.advanceTimersByTimeAsync(100);
    await expired;
    expect(() => broker.action(view, id)).toThrow();
  } finally {
    vi.useRealTimers();
  }
});

it("refuses a child from another kind of window and ambiguous block selections", () => {
  expect(() =>
    requireAgentWindowTarget([board], {
      windowId: board.windowId,
      cellId: "cell",
    }),
  ).toThrow();
  expect(() =>
    requireAgentWindowTarget([board], {
      windowId: board.windowId,
      nodeId: "a",
      edgeId: "b",
    }),
  ).toThrow();
  expect(() =>
    requireAgentWindowTarget([board], { windowId: "missing" }),
  ).toThrow();
  expect(() =>
    requireAgentWindowTarget([board], {
      windowId: board.windowId,
      nodeId: "a",
    }),
  ).not.toThrow();
});
