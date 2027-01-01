import { expect, it, vi } from "vitest";
import { chartRendering } from "../src/server/agents/chart-rendering";
import type { ActiveAgent, AgentManager } from "../src/server/agents/manager";
import {
  AgentWindows,
  requireAgentWindowTarget,
} from "../src/server/agents/windows";
import {
  agentArrangementSchema,
  agentFocusTargetSchema,
  agentWindowSchema,
  type AgentWindow,
} from "../src/shared/agent-windows";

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

it("allows mixed closed and open documents in two independently sized columns", () => {
  const arrange = {
    windows: [
      { column: 1, windowId: board.windowId, nodeId: "revenue" },
      { column: 1, row: 2, windowId: "terminal:1" },
      { column: 2, target: { kind: "file", path: "sales.sql", line: 3 }, focus: true },
      { column: 2, row: 2, windowId: "editor:2", line: 4 },
    ],
    leftPercent: 55,
    topLeftPercent: 65,
    topRightPercent: 40,
  };
  for (const action of [
    arrange,
    { windows: [arrange.windows[0], arrange.windows[2]] },
    { topRightPercent: 90, leftPercent: 10 },
    { moveWindowId: "a", toWindowId: "b" },
    { moveWindowId: "a", toWindowId: "b", edge: "bottom" },
    { closeWindowId: "a" },
    { restore: true },
  ])
    expect(agentArrangementSchema.parse(action)).toEqual(action);
});

it("rejects ambiguous operations, sparse layouts and duplicate document targets", () => {
  const a = { column: 1, windowId: "a" };
  const b = { column: 2, windowId: "b" };
  const file = { kind: "file", path: "sales.sql" };
  for (const action of [
    {},
    { restore: false },
    { windows: [] },
    { leftPercent: 91 },
    { closeWindowId: "a", leftPercent: 50 },
    { restore: true, windows: [a] },
    { moveWindowId: "a" },
    { edge: "top" },
    { moveWindowId: "a", toWindowId: "a" },
    { windows: [a], topLeftPercent: 50 },
    { windows: [b] },
    { windows: [a, { ...b, row: 2 }] },
    { windows: [a, { ...b, column: 1 }] },
    { windows: [a, { ...b, windowId: "a" }] },
    {
      windows: [
        { ...a, focus: true },
        { ...b, focus: true },
      ],
    },
    { windows: [{ column: 1 }] },
    { windows: [{ ...a, target: file }] },
    { windows: [{ ...a, nodeId: "a", line: 2 }] },
    { windows: [{ column: 1, target: file, line: 4 }] },
    { windows: [{ column: 1, target: { ...file, path: "../sales.sql" } }] },
    {
      windows: [
        { column: 1, target: file },
        { column: 2, target: { ...file, line: 3 } },
      ],
    },
  ])
    expect(agentArrangementSchema.safeParse(action).success, JSON.stringify(action)).toBe(false);
});

it("allows only positive editor lines and verifies the returned focus", async () => {
  const publish = vi.fn<(viewId: string, requestId: string) => void>();
  const broker = new AgentWindows(publish);
  const editor: AgentWindow = {
    ...board,
    windowId: "editor:x",
    kind: "sql",
    pane: "sql",
    gridColumn: 2,
    row: 1,
    widthPercent: 55.8,
    heightPercent: 100,
  };
  const target = { windowId: editor.windowId, line: 3 };
  expect(() => requireAgentWindowTarget([editor], target)).not.toThrow();
  expect(() => requireAgentWindowTarget([board], { ...target, windowId: board.windowId })).toThrow();
  for (const line of [0, -1, 0.1])
    expect(agentFocusTargetSchema.safeParse({ ...target, line }).success).toBe(false);
  const receipt = { focused: false, window: editor, target };
  const result = broker.focus("source", target, "turn", () => true);
  const [view, id] = publish.mock.calls[0];
  expect(() => broker.reply(view, id, { ...receipt, focused: true })).toThrow();
  expect(() => broker.reply(view, id, { ...receipt, window: board })).toThrow();
  expect(() => broker.reply(view, id, { ...receipt, target: { ...target, line: 4 } })).toThrow();
  broker.reply(view, id, receipt);
  await expect(result).resolves.toEqual(receipt);
});

it("returns visible geometry and checks document identities, locations and cell positions", async () => {
  const publish = vi.fn<(viewId: string, requestId: string) => void>();
  const broker = new AgentWindows(publish);
  const windows = [
    { column: 1, windowId: board.windowId },
    { column: 2, target: { kind: "file", path: "sales.sql", line: 3 } },
  ] as const;
  const result = broker.navigate(
    "source",
    {
      kind: "arrange",
      target: { windows: [...windows] },
      turnId: "turn",
    },
    () => true,
  );
  const [view, id] = publish.mock.calls[0];
  const left = { ...board, column: 1, gridColumn: 1, row: 1, widthPercent: 55 };
  const right = {
    ...board,
    windowId: "editor:x",
    kind: "sql",
    pane: "sql",
    gridColumn: 2,
    row: 1,
    documentId: "x",
    name: "sales.sql",
    path: "sales.sql",
    widthPercent: 45,
    focused: true,
  };
  const targets = [{ windowId: left.windowId }, { windowId: right.windowId, line: 3 }];
  const receipt = { arranged: true, canRestore: true, windows: [right, left], targets };
  for (const change of [{ gridColumn: 1 }, { path: "other.sql" }, { row: 2 }]) {
    expect(() => broker.reply(view, id, { ...receipt, windows: [left, { ...right, ...change }] })).toThrow();
  }
  expect(() => broker.reply(view, id, { ...receipt, targets: targets.slice().reverse() })).toThrow();
  broker.reply(view, id, receipt);
  await expect(result).resolves.toEqual(receipt);
});

it("distinguishes confirmed arrangements from a tab list, another close or stale response", async () => {
  const publish = vi.fn<(viewId: string, requestId: string) => void>();
  const broker = new AgentWindows(publish);
  const action = { kind: "arrange", target: { closeWindowId: "editor:1" }, turnId: "turn" } as const;
  const result = broker.navigate("source", action, () => true);
  const [view, id] = publish.mock.calls[0];
  const closed = {
    arranged: true,
    canRestore: false,
    windows: [board],
    closedWindowId: action.target.closeWindowId,
  };
  expect(broker.action(view, id)).toMatchObject(action);
  for (const wrong of [
    { windows: [board] },
    { focused: true },
    { ...closed, restored: true },
    { ...closed, closedWindowId: board.windowId },
    { ...closed, windows: [board, board] },
    { ...closed, windows: [{ ...board, visible: false }] },
  ])
    expect(() => broker.reply(view, id, wrong)).toThrow();
  expect(() => broker.reply("other", id, closed)).toThrow();
  broker.reply(view, id, closed);
  await expect(result).resolves.toEqual(closed);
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

it("accepts chart scroll measurements only for the requested revision and strict wire shape", async () => {
  const publish = vi.fn<(view: string, id: string, turn?: string) => void>();
  const broker = new AgentWindows(publish);
  const inspect = () => broker.inspect("view", "ab", ["plot"], "turn", () => true, 17);
  const delivery = inspect();
  const [view, id] = publish.mock.calls[0];
  expect(broker.action(view, id)).toMatchObject({
    kind: "inspect", id: "ab", nodeIds: ["plot"], revision: 17,
  });
  const chart = {
    status: "rendered",
    axisNames: ["День…"],
    truncatedAxisNames: 1,
    plotScroll: { horizontal: false, vertical: true },
    legendScroll: { horizontal: true, vertical: false },
  };
  const plot = {
    nodeId: "plot", observed: true, width: 340, height: 190, partlyOutside: false, chart,
  };
  const receipt = { revision: 17, nodes: [plot] };
  for (const revision of [undefined, 16, 18, "17", 17.5])
    expect(() => broker.reply(view, id, { ...receipt, revision })).toThrow();
  for (const change of [
    { status: "unknown" },
    { plotScroll: null },
    { plotScroll: { horizontal: true } },
    { legendScroll: { horizontal: 1, vertical: false } },
    { legendScroll: { ...chart.legendScroll, text: "private" } },
    { plotScroll: { ...chart.plotScroll, offset: 1 } },
    { axisNames: ["x".repeat(81)] },
    { truncatedAxisNames: 4 },
  ]) {
    const nodes = [{ ...plot, chart: { ...chart, ...change } }];
    expect(() => broker.reply(view, id, { ...receipt, nodes })).toThrow();
  }
  broker.reply(view, id, receipt);
  await expect(delivery).resolves.toEqual(receipt);

  const unavailable = inspect();
  const [, next] = publish.mock.calls[1];
  const nodes = [{ nodeId: "plot", observed: false }];
  expect(() => broker.reply(view, next, { nodes, revision: 16 })).toThrow();
  broker.reply(view, next, { nodes });
  await expect(unavailable).resolves.toEqual({ nodes });
});

it("observes a batch at one revision and isolates a missing browser reply to its own page", async () => {
  const publish = vi.fn<(view: string, id: string, turn?: string) => void>();
  const windows = new AgentWindows(publish);
  const manager = { windows, isActive: () => true } as unknown as AgentManager;
  const active = { turn: { id: "turn", context: { browserViewId: "view" } } } as ActiveAgent;
  const rendering = chartRendering(manager, active, board.documentId!, 17, ["a", "b", "c", "a", "d", "e"]);
  const unavailable = ["a", "b", "c", "d"].map(nodeId => ({ nodeId, observed: false }));
  const custom = {
    nodeId: "e", observed: true, width: 250, height: 130, partlyOutside: false,
    chart: { status: "initialized", axisNames: [], plotScroll: { horizontal: false, vertical: true } },
  };
  expect(publish).toHaveBeenCalledTimes(2);
  const [[view, first], [, last]] = publish.mock.calls;
  expect(view).toBe("view");
  expect(windows.action(view, first)).toMatchObject({ nodeIds: ["a", "b", "c", "d"], revision: 17 });
  expect(windows.action(view, last)).toMatchObject({ nodeIds: ["e"], revision: 17 });
  windows.reply(view, last, { nodes: [custom], revision: 17 });
  windows.reply(view, first, { error: "Окно закрыто" });
  await expect(rendering).resolves.toEqual({ revision: 17, nodes: [...unavailable, custom] });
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
