import { expect, it, vi } from "vitest";
import {
  arrangeWindows,
  resolveWindow,
  type WindowControls,
  type WindowSurface,
} from "../src/client/agents/window-arrangement";
import { planMove, planWindows, windowPosition } from "../src/client/agents/window-layout";
import type { GridSizes } from "../src/client/components/WorkspaceGrid";
import { orderedPanes, paneColumns, panesInTabGroup, viewWithColumns } from "../src/client/workspace-panes";
import { agentArrangementReceipt, type AgentWindow } from "../src/shared/agent-windows";

const signal = new AbortController().signal;
const sql: AgentWindow = {
  kind: "sql",
  windowId: "editor:sales",
  documentId: "sales",
  pane: "sql",
  name: "sales.sql",
  path: "sales.sql",
  visible: true,
  focused: false,
};
const board: AgentWindow = {
  kind: "board",
  windowId: "canvas:summary",
  documentId: "3a60ac1a-ab66-4b1f-ad19-0e06563d39b8",
  pane: "board",
  name: "Сводка",
  visible: false,
  focused: false,
};
const chat: AgentWindow = {
  kind: "chat",
  windowId: "chat:one",
  documentId: "one",
  pane: "chat",
  name: "Проверка окон",
  visible: true,
  focused: true,
};
const grouped = viewWithColumns([["sql"], ["chat"]], "chat", [["sql", "board"]]);
const pair = [
  { windowId: board.windowId, column: 1 as const },
  { windowId: sql.windowId, column: 2 as const, line: 3 },
];

it("separates a hidden board from its SQL tab strip without closing the adjacent chat", () => {
  const plan = planWindows(grouped, [sql, board, chat], pair);
  expect(paneColumns(plan.view)).toEqual([["board"], ["sql"]]);
  expect(plan.view.focusedPane).toBe("sql");
  expect(panesInTabGroup(plan.view, "board")).toEqual(["board"]);
  expect(plan.placements).toEqual([
    { windowId: board.windowId, pane: "board" },
    { windowId: sql.windowId, pane: "sql" },
  ]);
  expect(grouped.tabGroups).toEqual([["sql", "board"]]);
});

it("allocates separate slots for two boards and two SQL files while preserving occupied slots", () => {
  const secondBoard = { ...board, windowId: "canvas:plan", documentId: "plan" };
  const secondSql = { ...sql, windowId: "editor:costs", documentId: "costs" };
  const plan = planWindows(
    grouped,
    [
      board,
      secondBoard,
      sql,
      secondSql,
      { ...board, windowId: "canvas:background", pane: "presentation" },
      { ...sql, windowId: "editor:background", pane: "secondary" },
    ],
    [
      { ...pair[0], focus: true },
      { windowId: secondBoard.windowId, column: 1, row: 2 },
      pair[1],
      { windowId: secondSql.windowId, column: 2, row: 2 },
    ],
  );
  expect(paneColumns(plan.view)).toEqual([
    ["board", "canvas3"],
    ["sql", "tertiary"],
  ]);
  expect(plan.view.focusedPane).toBe("board");
  expect(plan.placements.map((p) => p.pane)).toEqual(["board", "canvas3", "sql", "tertiary"]);
});

it("moves one SQL tab out of its group and can merge it into the original strip again", () => {
  const second = { ...sql, windowId: "editor:costs", documentId: "costs", visible: false };
  const split = planMove(grouped, [sql, second, board, chat], second.windowId, sql.windowId, "bottom");
  expect(paneColumns(split.view)).toEqual([["sql", "secondary"], ["chat"]]);
  expect(split.placements).toEqual([
    { windowId: sql.windowId, pane: "sql" },
    { windowId: second.windowId, pane: "secondary" },
  ]);
  const merged = planMove(
    split.view,
    [sql, { ...second, pane: "secondary" }, board, chat],
    second.windowId,
    sql.windowId,
  );
  expect(paneColumns(merged.view)).toEqual([["sql"], ["chat"]]);
  expect(merged.placements).toEqual([{ windowId: second.windowId, pane: "sql" }]);
  expect(panesInTabGroup(merged.view, "sql")).toEqual(["sql", "board"]);
});

it("splits beside the requested background tab rather than the last sibling in the strip", () => {
  const strip = viewWithColumns([["sql"]], "sql", [["sql", "board", "chat"]]);
  const result = planMove(strip, [sql, board, chat], sql.windowId, board.windowId, "right");
  expect(paneColumns(result.view)).toEqual([["board"], ["sql"]]);
  expect(panesInTabGroup(result.view, "board")).toEqual(["board", "chat"]);
  expect(result.placements).toEqual([
    { windowId: board.windowId, pane: "board" },
    { windowId: sql.windowId, pane: "sql" },
  ]);
});

it("groups unlike documents or splits them at a requested edge, rejecting a third column", () => {
  const separate = viewWithColumns([["board"], ["sql"]], "board");
  const groupedPlan = planMove(separate, [sql, board], sql.windowId, board.windowId);
  expect(paneColumns(groupedPlan.view)).toEqual([["sql"]]);
  expect(panesInTabGroup(groupedPlan.view, "sql")).toEqual(["board", "sql"]);
  const split = planMove(groupedPlan.view, [sql, board], board.windowId, sql.windowId, "left");
  expect(paneColumns(split.view)).toEqual([["board"], ["sql"]]);
  expect(() => planMove(grouped, [sql, board, chat], board.windowId, sql.windowId, "right")).toThrow();
});

it("reports physical columns and independent row heights for active and hidden tabs", () => {
  const view = viewWithColumns(
    [
      ["sql", "board"],
      ["chat", "secondary"],
    ],
    "chat",
    [["board", "presentation"]],
  );
  const sizes = { leftPercent: 56.728, topLeftPercent: 63, topRightPercent: 32 };
  expect(windowPosition(view, "presentation", sizes)).toEqual({
    gridColumn: 1,
    row: 2,
    widthPercent: 56.73,
    heightPercent: 37,
  });
  expect(windowPosition(view, "secondary", sizes)).toEqual({
    gridColumn: 2,
    row: 2,
    widthPercent: 43.27,
    heightPercent: 68,
  });
  expect(windowPosition(view, "tertiary", sizes)).toEqual({});
});

it("leaves unmeasured proportions undefined and reports 100% only for unsplit axes", () => {
  const view = viewWithColumns([["board", "sql"], ["chat"]], "board");
  expect(windowPosition(view, "sql", {})).toEqual({
    gridColumn: 1,
    row: 2,
    widthPercent: undefined,
    heightPercent: undefined,
  });
  expect(windowPosition(view, "chat", {})).toEqual({
    gridColumn: 2,
    row: 1,
    widthPercent: undefined,
    heightPercent: 100,
  });
  expect(windowPosition(viewWithColumns([["sql"]], "sql"), "sql", {})).toEqual({
    gridColumn: 1,
    row: 1,
    widthPercent: 100,
    heightPercent: 100,
  });
});

// Keep real layout decisions and replace only the browser's tab and splitter state.
function workspace(initial = [sql, board, chat]) {
  let tabs = initial;
  let sizes: GridSizes = { leftPercent: 48 };
  const grid = {
    sizes: () => sizes,
    resize: vi.fn((next: GridSizes) => {
      sizes = next;
    }),
  };
  const controls: WindowControls = {
    view: grouped,
    history: [],
    grid: () => grid,
    preflight: vi.fn(),
    close: vi.fn(async (item) => {
      tabs = tabs.filter((t) => t.windowId !== item.windowId);
    }),
    apply: vi.fn<WindowControls["apply"]>(async ({ view, placements }) => {
      controls.view = view;
      tabs = tabs.map((tab) => {
        const pane = placements.find((p) => p.windowId === tab.windowId)?.pane ?? tab.pane;
        const visible = orderedPanes(view).includes(pane);
        return { ...tab, pane, visible, focused: visible && view.focusedPane === pane };
      });
    }),
  };
  const surface: WindowSurface = {
    controls,
    list: () => tabs.map((tab) => ({ ...tab, ...windowPosition(controls.view, tab.pane, sizes) })),
    open: vi.fn(async (link) => {
      if (link.kind === "file" && link.path === sql.path) tabs = [...tabs, sql];
    }),
    reveal: vi.fn(async () => ({}) as Element),
  };
  return { surface, controls, grid };
}

it("opens a nested file target, verifies its line, then focuses the explicitly chosen board", async () => {
  const { surface } = workspace([board, chat]);
  const file = { kind: "file" as const, path: "sales.sql", line: 3 };
  const result = await arrangeWindows(
    surface,
    {
      windows: [
        { column: 1, target: { kind: "board", id: board.documentId, nodeId: "revenue" }, focus: true },
        { column: 2, target: file },
      ],
      leftPercent: 58,
    },
    signal,
  );
  expect(surface.open).toHaveBeenCalledExactlyOnceWith(file, signal);
  expect(vi.mocked(surface.reveal).mock.calls.map(([, target]) => target)).toEqual([
    { windowId: sql.windowId, line: 3 },
    { windowId: board.windowId, nodeId: "revenue" },
  ]);
  expect(vi.mocked(surface.reveal).mock.calls.every((call) => call[4])).toBe(true);
  expect(agentArrangementReceipt.parse(result)).toMatchObject({
    arranged: true,
    canRestore: true,
    targets: [
      { windowId: board.windowId, nodeId: "revenue" },
      { windowId: sql.windowId, line: 3 },
    ],
    windows: [
      { windowId: board.windowId, gridColumn: 1, widthPercent: 58, focused: true },
      { windowId: sql.windowId, gridColumn: 2, widthPercent: 42, focused: false },
    ],
  });
});

it("rejects aliases of a single tab and incompatible targets before changing the layout", async () => {
  const { surface, controls } = workspace();
  await expect(
    arrangeWindows(
      surface,
      {
        windows: [
          { column: 1, windowId: sql.windowId },
          { column: 2, target: { kind: "file", path: "sales.sql" } },
        ],
      },
      signal,
    ),
  ).rejects.toThrow();
  await expect(resolveWindow(surface, { windowId: board.windowId, line: 3 }, signal)).rejects.toThrow();
  await expect(resolveWindow(surface, { windowId: "missing" }, signal)).rejects.toThrow();
  expect(controls.apply).not.toHaveBeenCalled();
  expect(surface.open).not.toHaveBeenCalled();
  expect(controls.history).toHaveLength(0);
});

it("preserves the current SQL tab on a failed preflight and rolls back a late failure", async () => {
  const { surface, controls, grid } = workspace();
  const original = surface.list();
  vi.mocked(controls.preflight!).mockRejectedValueOnce(new Error("Missing card"));
  await expect(
    arrangeWindows(surface, { windows: [{ ...pair[0], nodeId: "missing" }, pair[1]] }, signal),
  ).rejects.toThrow("Missing card");
  expect(controls.apply).not.toHaveBeenCalled();
  vi.mocked(surface.reveal).mockRejectedValueOnce(new Error("Missing line"));
  await expect(arrangeWindows(surface, { windows: pair, leftPercent: 60 }, signal)).rejects.toThrow(
    "Missing line",
  );
  expect(surface.list()).toEqual(original);
  expect(controls.view).toEqual(grouped);
  expect(controls.history).toHaveLength(0);
  expect(grid.sizes()).toEqual({ leftPercent: 48 });
});

it("restores sizes and tab groups in reverse order without closing any documents", async () => {
  const { surface, controls } = workspace();
  const original = surface.list();
  await arrangeWindows(surface, { windows: pair, leftPercent: 55 }, signal);
  const split = surface.list();
  await arrangeWindows(surface, { leftPercent: 62 }, signal);
  const resized = await arrangeWindows(surface, { restore: true }, signal);
  expect(resized).toMatchObject({ restored: true, canRestore: true });
  expect(surface.list()).toEqual(split);
  const restored = await arrangeWindows(surface, { restore: true }, signal);
  expect(restored).toMatchObject({ restored: true, canRestore: false });
  expect(surface.list()).toEqual(original);
  expect(controls.close).not.toHaveBeenCalled();
  await expect(arrangeWindows(surface, { restore: true }, signal)).rejects.toThrow();
});

it("rejects a cancelled close and discards snapshots that would resurrect a closed tab", async () => {
  const { surface, controls } = workspace();
  await arrangeWindows(surface, { windows: pair }, signal);
  vi.mocked(controls.close).mockResolvedValueOnce(undefined);
  const close = () => arrangeWindows(surface, { closeWindowId: sql.windowId }, signal);
  await expect(close()).rejects.toThrow();
  expect(controls.history).toHaveLength(1);
  expect(await close()).toMatchObject({ closedWindowId: sql.windowId, canRestore: false });
  await expect(close()).rejects.toThrow();
  expect(controls.close).toHaveBeenCalledTimes(2);
});
