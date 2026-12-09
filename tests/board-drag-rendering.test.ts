// @vitest-environment jsdom
import { pressCanvasHistory } from "./helpers/canvas-history";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps } from "@xyflow/react";
import type { Board } from "../src/shared/types";
import BoardWorkspace from "../src/client/board/BoardWorkspace";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";

// Keep the workspace, XYFlow, cards and editors real. Observe the documented
// XYFlow change boundary and editor renders; only browser layout and HTTP are fake.
const probe = vi.hoisted(() => ({
  flow: {} as ReactFlowProps,
  renders: new Map<string, number>(),
}));
vi.mock("../src/client/board/BoardFlow", async (load) => {
  const { default: BoardFlow } =
    await load<typeof import("../src/client/board/BoardFlow")>();
  return {
    default: (props: Parameters<typeof BoardFlow>[0]) => {
      probe.flow = props as ReactFlowProps;
      return createElement(BoardFlow, { ...props, width: 1000, height: 800 });
    },
  };
});
vi.mock("../src/client/board/StickyNoteEditor", async (load) => {
  const { default: Editor } =
    await load<typeof import("../src/client/board/StickyNoteEditor")>();
  return {
    default: (props: Parameters<typeof Editor>[0]) => {
      probe.renders.set(props.value, (probe.renders.get(props.value) ?? 0) + 1);
      return createElement(Editor, props);
    },
  };
});

let host: HTMLDivElement;
let root: Root;
let board: Board;
let project: ProjectSync;
beforeEach(() => {
  project = new ProjectSync();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    toJSON() {},
  });
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  board = {
    id: "drag-render",
    name: "Drag rendering",
    revision: 1,
    updatedAt: "2026-11-06T00:00:00Z",
    document: {
      schemaVersion: 1,
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: ["moving", "stationary"].map((id, index) => ({
        id,
        type: "artifact",
        position: { x: index * 600, y: 0 },
        width: 360,
        height: 260,
        data: { kind: "note", title: id, text: id },
      })),
    },
  };
  vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
    if (path !== "/api/boards" && path !== "/api/boards/drag-render")
      throw new Error(`Unexpected request: ${path}`);
    if (options.method === "PATCH") {
      board = {
        ...board,
        revision: board.revision + 1,
        document: JSON.parse(options.body as string).document,
      };
    }
    return new Response(
      JSON.stringify(path === "/api/boards" ? [board] : board),
      {
        headers: { "Content-Type": "application/json" },
      },
    );
  });
  probe.renders.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function open() {
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(BoardWorkspace, {
          workspaceId: "drag-render",
          onIncomingConsumed() {},
          onOpenSource() {},
          onNotify() {},
        }),
      ),
    ),
  );
  expect(host.querySelectorAll("textarea")).toHaveLength(2);
  await act(async () =>
    probe.flow.onNodesChange!([
      { type: "select", id: "moving", selected: true },
    ]),
  );
  probe.renders.clear();
}
async function move(x: number, dragging = true) {
  await act(async () =>
    probe.flow.onNodesChange!([
      { type: "position", id: "moving", position: { x, y: 87 }, dragging },
    ]),
  );
}

it("moves a named table by its title or column header and keeps its actions in the context menu", async () => {
  const position = { x: 140, y: 180 };
  const snapshot = "00000000-0000-4000-8000-000000000001";
  board.document.nodes.push({
    id: "table",
    type: "artifact",
    position,
    data: {
      kind: "result",
      title: "Таблица 1",
      view: "table",
      resultSetId: snapshot,
    },
  });
  const boardFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (path: string, options?: RequestInit) => {
    if (path.startsWith(`/api/result-sets/${snapshot}/rows`))
      return Response.json({
        result: {
          id: snapshot,
          columns: [{ id: "n", name: "Число", type: "Int64" }],
          rowCount: 1,
          byteCount: 8,
          createdAt: "2026-11-19T12:00:00Z",
          source: { sql: "SELECT 1", connectionId: "source" },
        },
        rows: [[1]],
        total: 1,
        offset: 0,
      });
    if (path === "/api/visual-table/evaluate") {
      const { table } = JSON.parse(String(options?.body));
      return Response.json({
        columns: table.columns,
        rows: [{ id: `${snapshot}:0`, values: { n: 1 } }],
        summaries: {},
        sourceRowCount: 1,
        totalRowCount: 1,
        offset: 0,
        limit: 500,
        sql: "SELECT 1",
        parameters: [],
        elapsedMs: 1,
      });
    }
    return boardFetch(path, options);
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  // Give the virtual scroller a viewport so that a real data cell mounts.
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
  try {
    await import("../src/client/board/SqlTableView");
    await open();
    await act(async () => vi.advanceTimersByTimeAsync(350));
    const node = host.querySelector<HTMLElement>(
      '.react-flow__node[data-id="table"]',
    )!;
    const column = node.querySelector<HTMLElement>(".sql-table-column-name")!;
    const sort = node.querySelector<HTMLButtonElement>(
      ".sql-table-column-sort",
    )!;
    const heading = node.querySelector<HTMLElement>(".board-card-heading h3")!;
    const cell = node.querySelector<HTMLElement>('[role="gridcell"]')!;
    const tablePosition = () =>
      probe.flow.nodes!.find((n) => n.id === "table")!.position;
    const drag = async (target: HTMLElement) => {
      const view = target.ownerDocument.defaultView!;
      const events = [
        [target, "mousedown", 200],
        [view, "mousemove", 210],
        [view, "mousemove", 245],
        [view, "mouseup", 245],
        [target, "click", 245],
      ] as const;
      for (const [element, type, x] of events)
        await act(async () => {
          const event = new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: 220,
          });
          // jsdom rejects Vitest's window proxy in MouseEventInit. D3 uses
          // the view to capture mouse moves outside its original drag handle.
          Object.defineProperty(event, "view", { value: view });
          element.dispatchEvent(event);
        });
      // D3 suppresses the click immediately following a drag for one tick.
      await act(() => vi.advanceTimersByTimeAsync(0));
    };
    expect(cell.textContent).toBe("1");
    expect(heading.textContent).toBe("Таблица 1");
    expect(heading.closest("header")!.querySelector("button")).toBeNull();
    await drag(cell);
    expect(tablePosition()).toEqual(position);
    expect(node.querySelector(".board-table-drag-handle")).toBeNull();
    await drag(column);
    expect(tablePosition().x).toBeGreaterThan(position.x);
    expect(tablePosition().y).toBe(position.y);
    const afterColumnDrag = tablePosition().x;
    await drag(heading);
    expect(tablePosition().x).toBeGreaterThan(afterColumnDrag);
    expect(sort.textContent).toBe("↕");
    await act(async () => sort.click());
    expect(
      probe.flow.nodes!.find((n) => n.id === "table")?.data.visualTable,
    ).toMatchObject({ sort: { columnId: "n", direction: "asc" } });
    await act(async () =>
      heading.dispatchEvent(
        new MouseEvent("contextmenu", {
          button: 2,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    const menu = document.querySelector(
      '[role="menu"][aria-label="Действия с таблицей"]',
    );
    expect(menu?.textContent).toContain("Свойства таблицы");
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  }
});

it("keeps unchanged card contents out of position-only drag updates", async () => {
  await open();
  await move(123);
  await move(151);
  await move(151, false);
  expect(probe.flow.nodes!.find((n) => n.id === "moving")!.position).toEqual({
    x: 151,
    y: 87,
  });
  expect(probe.renders.get("stationary") ?? 0).toBe(0);
  expect(probe.renders.get("moving") ?? 0).toBe(0);
});

it("keeps card actions current and displays undo changes after a drag", async () => {
  await open();
  await move(123);
  await move(123, false);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        'article[aria-label="stationary"] button[aria-label="Удалить блок"]',
      )!
      .click(),
  );
  expect(host.querySelector('article[aria-label="stationary"]')).toBeNull();
  expect(
    probe.flow.nodes!.map((n) => ({ id: n.id, position: n.position })),
  ).toEqual([{ id: "moving", position: { x: 123, y: 87 } }]);
  await act(async () =>
    pressCanvasHistory(host.querySelector<HTMLElement>(".board-workspace")!),
  );
  expect(
    host.querySelector('article[aria-label="stationary"] textarea'),
  ).not.toBeNull();
  expect(probe.flow.nodes!.find((n) => n.id === "moving")!.position).toEqual({
    x: 123,
    y: 87,
  });
});

it("locks one card without blocking its neighbor or copying and selection", async () => {
  await open();
  await act(async () =>
    project.emit({
      id: 10,
      type: "agent.work",
      data: {
        locks: [
          {
            target: { kind: "board-node", boardId: board.id, id: "moving" },
            turnId: "turn",
            chatId: "chat",
            startedAt: "now",
          },
        ],
      },
    }),
  );
  const locked = host.querySelector('article[aria-label="moving"]')!;
  expect(locked.classList.contains("agent-work-active")).toBe(true);
  expect(locked.querySelector("textarea")!.readOnly).toBe(true);
  expect(
    host.querySelector<HTMLTextAreaElement>(
      'article[aria-label="stationary"] textarea',
    )!.readOnly,
  ).toBe(false);
  expect(
    probe.flow.nodes!.find((node) => node.id === "moving")!.draggable,
  ).toBe(false);
  await move(99);
  expect(
    probe.flow.nodes!.find((node) => node.id === "moving")!.position.x,
  ).toBe(0);
  await act(async () =>
    probe.flow.onNodesChange!([
      {
        type: "position",
        id: "stationary",
        position: { x: 700, y: 50 },
        dragging: false,
      },
      { type: "remove", id: "moving" },
    ]),
  );
  expect(host.querySelector('article[aria-label="moving"]')).not.toBeNull();
  expect(
    probe.flow.nodes!.find((node) => node.id === "stationary")!.position,
  ).toEqual({ x: 700, y: 50 });
  expect(probe.flow.elementsSelectable).toBe(true);
  await act(async () =>
    project.emit({ id: 11, type: "agent.work", data: { locks: [] } }),
  );
  expect(
    host.querySelector<HTMLTextAreaElement>(
      'article[aria-label="moving"] textarea',
    )!.readOnly,
  ).toBe(false);
});

it("gives simultaneous card owners distinct work colors and readable names", async () => {
  await open();
  await act(async () =>
    project.emit({
      id: 10,
      type: "agent.work",
      data: {
        locks: [
          { id: "moving", name: "Раскладка", color: 0 },
          { id: "stationary", name: "Проверка", color: 1 },
        ].map(({ id, name, color }) => ({
          target: { kind: "board-node", boardId: board.id, id },
          turnId: "same-turn",
          chatId: "chat",
          startedAt: "now",
          worker: { id: `worker-${color}`, name, color },
        })),
      },
    }),
  );
  const cards = [
    ...host.querySelectorAll<HTMLElement>("article.agent-work-active"),
  ];
  const colors = cards.map((card) =>
    card.style.getPropertyValue("--agent-work-color"),
  );
  expect(colors.every(Boolean)).toBe(true);
  expect(new Set(colors).size).toBe(2);
  expect(
    cards
      .find((card) => card.ariaLabel === "moving")
      ?.querySelector('[role="status"]')?.textContent,
  ).toContain("Раскладка");
  expect(
    cards
      .find((card) => card.ariaLabel === "stationary")
      ?.querySelector('[role="status"]')?.textContent,
  ).toContain("Проверка");
});

it("selects an explicitly focused connector by keyboard while a card is selected", async () => {
  board.document.edges = [
    {
      id: "connector",
      label: "Связь",
      sourcePoint: { x: 100, y: 500 },
      targetPoint: { x: 600, y: 500 },
    },
  ];
  await open();
  expect(project.context().boardNodes?.[0]?.id).toBe("moving");
  const edge = host.querySelector<SVGElement>(
    '[data-testid="rf__edge-connector"]',
  )!;
  expect(edge).not.toBeNull();
  await act(async () => edge.focus());
  expect(document.activeElement).toBe(edge);
  await act(async () =>
    edge.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(project.context().boardEdges).toEqual([
    { id: "connector", label: "Связь" },
  ]);
  expect(project.context().boardNodes).toEqual([]);
});
