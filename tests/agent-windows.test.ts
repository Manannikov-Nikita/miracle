import { expect, it, vi } from "vitest";
import {
  AgentWindows,
  requireAgentWindowTarget,
} from "../src/server/agents/windows";
import { agentWindowSchema, type AgentWindow } from "../src/shared/agent-windows";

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

it("accepts every fourth-pane window type and rejects a fifth position", () => {
  for (const [pane, kind] of [["quaternary", "terminal"], ["canvas4", "board"], ["chat4", "chat"]]) {
    const item = { ...board, kind, pane, column: 4 };
    expect(agentWindowSchema.parse(item)).toEqual(item);
    expect(agentWindowSchema.safeParse({ ...item, column: 5 }).success).toBe(false);
  }
});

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

it("only accepts bounded observations of the requested nodes from the initiating view", async () => {
  const publish = vi.fn<(view: string, id: string, turn?: string) => void>();
  const broker = new AgentWindows(publish);
  const delivery = broker.inspect(
    "view",
    "ab",
    ["table", "other"],
    "turn",
    () => true,
  );
  const [view, id] = publish.mock.calls[0];
  const nodes = [
    {
      nodeId: "table",
      observed: true,
      width: 440,
      height: 190,
      partlyOutside: false,
      table: {
        columnCount: 6,
        renderedHeaders: 4,
        clippedHeaders: 2,
        horizontalOverflow: true,
      },
    },
    { nodeId: "other", observed: false },
  ];
  expect(broker.action(view, id)).toMatchObject({
    kind: "inspect",
    id: "ab",
    nodeIds: ["table", "other"],
  });
  expect(() => broker.reply("other", id, { nodes })).toThrow();
  expect(() =>
    broker.reply(view, id, { nodes: nodes.slice().reverse() }),
  ).toThrow();
  expect(() =>
    broker.reply(view, id, {
      nodes: [{ ...nodes[0], text: "private" }, nodes[1]],
    }),
  ).toThrow();
  expect(() => broker.reply(view, id, { focused: true })).toThrow();
  broker.reply(view, id, { nodes });
  await expect(delivery).resolves.toEqual({ nodes });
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

it.each([
  {
    kind: "open",
    target: {
      kind: "presentation",
      id: "deck",
      slideId: "s1",
      nodeId: "chart",
    },
    turnId: "turn",
  },
  { kind: "panel", target: "settings", turnId: "turn" },
] as const)(
  "binds $kind to the originating page and turn until a single acknowledgment",
  async (action) => {
    const publish = vi.fn<(view: string, id: string, turn?: string) => void>();
    const broker = new AgentWindows(publish);
    const delivery = broker.navigate("source", action, () => true);
    const [view, id, turn] = publish.mock.calls[0];
    expect([view, turn]).toEqual(["source", "turn"]);
    expect(() => broker.action("other", id)).toThrow();
    expect(() => broker.reply("other", id, { focused: true })).toThrow();
    expect(broker.action(view, id)).toMatchObject(action);
    expect(() => broker.reply(view, id, { windows: [] })).toThrow();
    broker.reply(view, id, { focused: true });
    await expect(delivery).resolves.toEqual({ focused: true });
    expect(() => broker.reply(view, id, { focused: true })).toThrow();
  },
);

it("lists a terminal as a focusable tab without treating it as a canvas or notebook", async () => {
  const publish = vi.fn<(view: string, id: string) => void>();
  const broker = new AgentWindows(publish);
  const terminal: AgentWindow = {
    ...board,
    kind: "terminal",
    pane: "secondary",
    name: "Терминал",
    documentId: "session",
    windowId: "terminal:session",
  };
  const windows = broker.list("view");
  broker.reply("view", publish.mock.calls[0][1], { windows: [terminal] });
  await expect(windows).resolves.toEqual([terminal]);
  const target = { windowId: terminal.windowId };
  expect(() => requireAgentWindowTarget([terminal], target)).not.toThrow();
  for (const child of ["nodeId", "edgeId", "slideId", "cellId"])
    expect(() =>
      requireAgentWindowTarget([terminal], { ...target, [child]: "id" }),
    ).toThrow();
  const focus = broker.focus("view", target, "turn", () => true);
  const [, id] = publish.mock.calls[1];
  expect(broker.action("view", id)).toMatchObject({ kind: "focus", target });
  broker.reply("view", id, { focused: true });
  await expect(focus).resolves.toEqual({ focused: true });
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
