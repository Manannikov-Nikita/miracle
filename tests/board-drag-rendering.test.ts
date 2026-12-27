// @vitest-environment jsdom
import { pressCanvasHistory } from "./helpers/canvas-history";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps } from "@xyflow/react";
import type { Board } from "../src/shared/types";
import { chatWorkColor } from "../src/shared/agent-work";
import BoardWorkspace from "../src/client/board/BoardWorkspace";
import PresentationScene from "../src/client/board/PresentationScene";
import { WorkspaceCanvasTab } from "../src/client/components/WorkspaceFileTab";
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
let measureNodes: (() => void)[];
beforeEach(() => {
  project = new ProjectSync();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!globalThis.CSS?.escape) {
    vi.stubGlobal("CSS", {
      ...globalThis.CSS,
      escape: (id: string) => id.replace(/[^\w-]/g, (char) => "\\" + char),
    });
  }
  measureNodes = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.matches(".react-flow__node")) {
          measureNodes.push(() =>
            this.callback([{ target } as ResizeObserverEntry], this),
          );
        }
      }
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
async function open(selectMoving = true) {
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
  expect(host.querySelectorAll(".board-note-text")).toHaveLength(2);
  if (selectMoving) {
    await act(async () =>
      probe.flow.onNodesChange!([
        { type: "select", id: "moving", selected: true },
      ]),
    );
  }
  probe.renders.clear();
}
async function move(x: number, dragging = true) {
  await act(async () =>
    probe.flow.onNodesChange!([
      { type: "position", id: "moving", position: { x, y: 87 }, dragging },
    ]),
  );
}

async function dragFrom(target: HTMLElement, whileMoving?: () => void) {
  const view = target.ownerDocument.defaultView!;
  const events = [
    [target, "mousedown", 200],
    [view, "mousemove", 210],
    [view, "mousemove", 245],
    [view, "mouseup", 245],
    [target, "click", 245],
  ] as const;
  for (const [element, type, x] of events) {
    await act(async () => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: 220,
      });
      // D3 uses the view to capture mouse moves outside the original target.
      // jsdom rejects Vitest's window proxy in MouseEventInit.
      Object.defineProperty(event, "view", { value: view });
      element.dispatchEvent(event);
    });
    if (type === "mousemove" && x === 245) whileMoving?.();
  }
  // D3 suppresses the click immediately following a drag for one tick.
  await act(() => vi.advanceTimersByTimeAsync(0));
}

async function click(target: HTMLElement, type: "click" | "dblclick") {
  await act(async () =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true })),
  );
}

it("moves a sticky note from the text and empty space until text editing starts", async () => {
  await open(false);
  const node = host.querySelector<HTMLElement>(
    '.react-flow__node[data-id="moving"]',
  )!;
  const text = node.querySelector<HTMLElement>(".board-note-text")!;
  const surface = node.querySelector<HTMLElement>(".board-node-body")!;
  const position = () =>
    probe.flow.nodes!.find((item) => item.id === "moving")!.position;

  const initial = position();
  await dragFrom(text);
  expect(position().x).toBeGreaterThan(initial.x);
  expect(text.querySelector("[contenteditable=true]")).toBeNull();
  const afterText = position();
  await dragFrom(surface);
  expect(position().x).toBeGreaterThan(afterText.x);
  expect(text.querySelector("[contenteditable=true]")).toBeNull();
  const afterSurface = position();
  await click(text, "dblclick");
  const editor = text.querySelector<HTMLElement>('[contenteditable="true"]')!;
  expect(editor).not.toBeNull();
  await dragFrom(editor);
  expect(position()).toEqual(afterSurface);
  await dragFrom(surface);
  expect(position().x).toBeGreaterThan(afterSurface.x);
  expect(text.querySelector("[contenteditable=true]")).toBeNull();
});

it("edits a sticky note on one click and returns to display mode on blur or Escape", async () => {
  await open(false);
  const workspace = host.querySelector<HTMLElement>(".board-workspace")!;
  const text = workspace.querySelector<HTMLElement>(".board-note-text")!;
  const editor = () => text.querySelector<HTMLElement>('[contenteditable="true"]');
  expect(editor()).toBeNull();
  expect(text.tabIndex).toBe(-1);
  await click(text, "click");
  expect(editor()).not.toBeNull();
  expect(document.activeElement).toBe(editor());
  await act(async () => {
    editor()!.textContent = "Edited note";
    editor()!.dispatchEvent(new Event("input", { bubbles: true }));
    await project.prepare();
  });
  expect(board.document.nodes[0].data.text).toBe("Edited note");

  await act(async () => editor()!.blur());
  expect(editor()).toBeNull();
  expect(text.tabIndex).toBe(-1);
  await click(
    text.closest("article")!.querySelector<HTMLElement>("header")!,
    "dblclick",
  );
  expect(document.activeElement).toBe(editor());
  await act(async () =>
    editor()!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(editor()).toBeNull();
  expect(document.activeElement).toBe(workspace);
});

it("keeps a full note selection when the pointer is released outside the editor", async () => {
  await open(false);
  const text = host.querySelector<HTMLElement>(".board-note-text")!;
  await click(text, "click");
  const editor = text.querySelector<HTMLElement>("[contenteditable=true]")!;
  const surface = text.closest<HTMLElement>(".board-sticky-editor")!;
  const selection = document.getSelection()!;
  await act(async () => {
    editor.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    selection.selectAllChildren(editor);
    document.dispatchEvent(new Event("selectionchange"));
    surface.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    surface.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
  expect(document.activeElement).toBe(editor);
  expect(selection.toString()).toBe("moving");
  expect(host.querySelector('[aria-label="Форматирование выделения"]')).not.toBeNull();
});

it("focuses an empty sticky note as soon as it is placed with a click", async () => {
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  await open(false);
  const tool = host.querySelector<HTMLElement>('[aria-label="Добавить заметку"]')!;
  const canvas = host.querySelector<HTMLElement>(".board-canvas")!;
  const options = { bubbles: true, cancelable: true, detail: 1, clientX: 450, clientY: 450 };
  await act(async () => tool.dispatchEvent(new MouseEvent("click", options)));
  await act(async () => canvas.dispatchEvent(new MouseEvent("click", options)));
  const editor = canvas.querySelector(".board-artifact-note.board-artifact-selected [contenteditable=true]");
  expect(editor?.textContent).toBe("");
  expect(document.activeElement).toBe(editor);
});

it("renders attached and free arrows in the read-only slide scene", async () => {
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
  const slide = { id: "s", title: "Slide", background: "#ffffff" };
  await act(async () => root.render(createElement(PresentationScene, {
    boardId: board.id, slide,
    document: {
      schemaVersion: 1, kind: "presentation", slides: [slide],
      nodes: board.document.nodes.map(node => ({ ...node, slideId: slide.id })),
      edges: [
        { id: "attached", slideId: slide.id, source: "moving", target: "stationary" },
        { id: "free", slideId: slide.id, sourcePoint: { x: 15, y: 30 }, targetPoint: { x: 100, y: 90 } },
      ],
    },
  })));
  await act(async () => measureNodes.forEach(measure => measure()));
  expect(host.querySelectorAll(".react-flow__edge-path[marker-end]")).toHaveLength(2);
});

it("moves all group members even when the drag starts with no selection", async () => {
  board.document.nodes.forEach(node => { node.groupId = "pair"; });
  await open(false);
  const surface = host.querySelector<HTMLElement>(
    '.react-flow__node[data-id="moving"] .board-node-body',
  )!;
  await dragFrom(surface);
  const [moving, stationary] = probe.flow.nodes!;
  expect(moving.position.x).toBeGreaterThan(0);
  expect(stationary.position.x - moving.position.x).toBe(600);
  expect(moving.selected && stationary.selected).toBe(true);
  expect(host.querySelectorAll(".board-group-grip")).toHaveLength(4);
  expect(host.querySelector(".board-resize-handle")).toBeNull();
});

it("keeps group bounds on short visible table rows across selection and refresh", async () => {
  const table = {
    ...board.document.nodes[0],
    id: "short-table",
    height: 900,
    position: { x: 0, y: 170 },
    data: { kind: "result" as const, title: "" },
    groupId: "pair",
  };
  board.document.nodes[0].groupId = table.groupId;
  board.document.nodes.push(table);
  await open(false);
  const measure = async (height: number) => {
    await act(async () => probe.flow.onNodesChange!([{
      type: "dimensions", id: table.id, dimensions: { width: 360, height },
    }]));
  };
  const bounds = () => host.querySelector<HTMLElement>(".board-group-bounds")!.style.height;
  await measure(144);
  await act(async () => probe.flow.onNodesChange!([
    { type: "select", id: "moving", selected: true },
  ]));
  expect(bounds()).toBe("314px");
  expect(probe.flow.nodes!.find(node => node.id === table.id)).toMatchObject({
    height: 900, measured: { height: 144 },
  });
  await measure(193);
  expect(bounds()).toBe("363px");
  await measure(900);
  expect(bounds()).toBe("1070px");
  expect(board.revision).toBe(1);
});

it("offers targets only during an arrow drag and clears them after drop or Escape", async () => {
  const existing = {
    id: "attached",
    source: "moving",
    target: "stationary",
    sourceHandle: "right",
    targetHandle: "left",
  } as const;
  board.document.edges = [existing];
  vi.stubGlobal(
    "DOMMatrixReadOnly",
    class {
      m22 = 1;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
  const elementFromPoint = vi.fn<() => Element | null>().mockReturnValue(null);
  const originalHitTest = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: elementFromPoint,
  });
  try {
    await open(false);
    await act(async () => measureNodes.forEach((measure) => measure()));
    expect(host.querySelector("[data-connection-role]")).toBeNull();
    await act(async () =>
      probe.flow.onNodesChange!([
        { type: "select", id: "moving", selected: true },
      ]),
    );
    const handle = (node: string, side: string) =>
      host.querySelector<HTMLElement>(
        `.react-flow__handle[data-nodeid="${node}"][data-handleid="${side}"]`,
      )!;
    const source = handle("moving", "right");
    const target = handle("stationary", "left");
    const canStart = (element: HTMLElement) =>
      element.matches(".connectable.connectablestart");
    const canEnd = (element: HTMLElement) =>
      element.matches(".connectable.connectableend");
    const path = () =>
      host
        .querySelector('.react-flow__edge[data-id="attached"] .react-flow__edge-path')
        ?.getAttribute("d");
    const originalPath = path();
    expect(originalPath).toBeTruthy();
    expect(source.dataset.connectionRole).toBe("source");
    expect(source.dataset.attached).toBe("true");
    expect(target.dataset.connectionRole).toBeUndefined();
    expect(host.querySelectorAll('[data-connection-role="source"]')).toHaveLength(
      4,
    );
    expect(canStart(source)).toBe(true);
    expect(canStart(target)).toBe(false);
    const mouse = async (target: EventTarget, type: string, clientX: number) =>
      act(async () =>
        target.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            button: 0,
            clientX,
            clientY: 400,
          }),
        ),
      );
    const start = () => mouse(source, "mousedown", 360);
    const drag = () => mouse(document, "mousemove", 600);
    const release = () => mouse(document, "mouseup", 600);

    await start();
    expect(target.dataset.connectionRole).toBeUndefined();
    await release();
    expect(target.dataset.connectionRole).toBeUndefined();

    await start();
    await drag();
    expect(target.dataset.connectionRole).toBe("target");
    expect(host.querySelectorAll('[data-connection-role="target"]')).toHaveLength(
      4,
    );
    expect(canEnd(target)).toBe(true);
    expect(canStart(target)).toBe(false);
    expect(path()).toBe(originalPath);
    await release();
    expect(target.dataset.connectionRole).toBeUndefined();
    await act(async () => project.prepare());
    expect(board.document.edges).toEqual([existing]);

    elementFromPoint.mockReturnValue(target);
    await start();
    await drag();
    expect(target.dataset.connectionRole).toBe("target");
    await act(async () =>
      source.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(target.dataset.connectionRole).toBeUndefined();
    await release();
    await act(async () => project.prepare());
    expect(board.document.edges).toEqual([existing]);

    // The first movement can already be over a valid destination.
    elementFromPoint.mockReturnValue(target);
    await start();
    await drag();
    expect(target.dataset.connectionRole).toBe("target");
    await release();
    expect(target.dataset.connectionRole).toBeUndefined();
    expect(source.dataset.connectionRole).toBe("source");
    await act(async () => project.prepare());
    expect(board.document.edges).toEqual([
      existing,
      expect.objectContaining({
        source: "moving",
        sourceHandle: "right",
        target: "stationary",
        targetHandle: "left",
      }),
    ]);
  } finally {
    // XYFlow owns the document listeners until mouseup, including failed assertions.
    await act(async () => document.dispatchEvent(new MouseEvent("mouseup")));
    if (originalHitTest)
      Object.defineProperty(document, "elementFromPoint", originalHitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

it("keeps a recovered draft's table editable after saving and restores controls after an agent releases the table", async () => {
  const grid = {
    version: 1 as const,
    columns: [{ id: "n", name: "Число", type: "number" as const }],
    rows: [{ id: "r", values: { n: 1 } }],
    edits: [],
  };
  board.document.nodes.push({
    id: "table",
    type: "artifact",
    position: { x: 140, y: 180 },
    data: { kind: "table", title: "Таблица", visualTable: grid },
  });
  const draft = structuredClone(board.document);
  draft.nodes[0].data.text = "Локальный черновик";
  localStorage.setItem(
    "miracle:board-draft:drag-render:drag-render",
    JSON.stringify({ baseRevision: board.revision, document: draft }),
  );
  const boardFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (path: string, options?: RequestInit) =>
    path === "/api/visual-table/evaluate"
      ? Response.json({
          ...grid,
          summaries: {},
          sourceRowCount: 1,
          totalRowCount: 1,
          offset: 0,
          limit: 500,
          sql: "SELECT 1",
          parameters: [],
          elapsedMs: 1,
        })
      : boardFetch(path, options),
  );
  await import("../src/client/board/SqlTableView");
  await open(false);
  const name = () => host.querySelector<HTMLElement>('[data-column-name="n"]')!;
  expect(name().tagName).toBe("BUTTON");
  await act(async () => project.prepare());
  expect(board.document.nodes[0].data.text).toBe("Локальный черновик");
  expect(name().tagName).toBe("BUTTON");
  await act(async () =>
    project.emit({
      id: 1,
      type: "agent.work",
      data: {
        locks: [
          {
            target: { kind: "board-node", boardId: board.id, id: "table" },
            turnId: "turn",
            chatId: "chat",
            startedAt: "now",
          },
        ],
      },
    }),
  );
  expect(name().tagName).toBe("SPAN");
  await act(async () =>
    project.emit({ id: 2, type: "agent.work", data: { locks: [] } }),
  );
  expect(name().tagName).toBe("BUTTON");
  await click(name(), "click");
  const input = host.querySelector<HTMLSpanElement>(".table-column-rename")!;
  await act(async () => {
    input.textContent = "Итого";
    input.blur();
    await project.prepare();
  });
  expect(board.document.nodes[2].data.visualTable?.columns[0].name).toBe(
    "Итого",
  );
});

it("moves an inactive table from a cell and keeps active table drags on the title and header", async () => {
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
    expect(cell.textContent).toBe("1");
    expect(heading.textContent).toBe("Таблица 1");
    expect(heading.closest("header")!.querySelector("button")).toBeNull();
    const options = { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", detail: 1 };
    const pointerDown = async () => {
      const event = new PointerEvent("pointerdown", { ...options, buttons: 1 });
      await act(async () => {
        cell.dispatchEvent(event);
      });
      return event;
    };
    const pressCell = async () => {
      await pointerDown();
      await act(async () => {
        cell.dispatchEvent(new PointerEvent("pointerup", options));
        cell.dispatchEvent(new MouseEvent("click", options));
      });
    };
    expect((await pointerDown()).defaultPrevented).toBe(false);
    expect(node.querySelector(".board-artifact-selected")).toBeNull();
    await dragFrom(cell, () => {
      expect(node.closest(".board-canvas")?.hasAttribute("data-dragging-nodes")).toBe(true);
      expect(node.querySelector(".board-artifact-selected")).toBeNull();
      expect(node.querySelector(".board-resize-handle")).toBeNull();
      expect(host.querySelector(".table-format-bar")).toBeNull();
    });
    const moved = tablePosition();
    expect(moved.x).toBeGreaterThan(position.x);
    expect(node.querySelector(".board-artifact-selected")).toBeNull();
    expect(host.querySelector(".table-format-bar")).toBeNull();
    await pressCell();
    expect(node.querySelector(".board-artifact-selected")).not.toBeNull();
    expect(document.activeElement).not.toBe(cell);
    expect(host.querySelector(".table-format-bar")).toBeNull();
    const grid = node.querySelector<HTMLElement>(".sql-table-grid")!;
    // When the grid replaces a focused cell, the browser can deliver click
    // to the nearest surviving ancestor instead of the original cell.
    await pointerDown();
    await act(async () => {
      cell.dispatchEvent(new PointerEvent("pointerup", options));
      grid.dispatchEvent(new MouseEvent("click", options));
    });
    const bar = host.querySelector('[aria-label="Форматирование ячейки"]')!;
    expect(bar.querySelector('[aria-label="Стиль текста"]')).not.toBeNull();
    expect(bar.querySelector('[aria-label="Выравнивание текста по горизонтали"]')).not.toBeNull();
    expect(bar.querySelector('[aria-label="Выравнивание текста по вертикали"]')).not.toBeNull();
    // Simulate keyup going to another tab. The next unmodified press must
    // not toggle the entire table off when the click reaches XYFlow.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", code: "ShiftLeft", shiftKey: true }));
    });
    await pressCell();
    expect(node.querySelector(".board-artifact-selected")).not.toBeNull();
    expect(host.querySelector('[aria-label="Форматирование ячейки"]')).toBe(bar);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", code: "ShiftLeft" }));
    });
    await dragFrom(cell);
    expect(tablePosition()).toEqual(moved);
    expect(node.querySelector(".board-table-drag-handle")).toBeNull();
    await act(async () => grid.focus());
    expect((await pressFocusedKey("Escape")).defaultPrevented).toBe(true);
    expect(host.querySelector(".table-format-bar")).toBeNull();
    expect(node.querySelector(".board-artifact-selected")).not.toBeNull();
    expect(document.activeElement).toBe(grid);
    expect((await pressFocusedKey("Escape")).defaultPrevented).toBe(true);
    expect(node.querySelector(".board-artifact-selected")).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(".board-workspace"));
    await pressCell();
    await dragFrom(column, () => {
      expect(node.querySelector(".board-artifact-selected")).not.toBeNull();
    });
    expect(node.querySelector(".board-artifact-selected")).not.toBeNull();
    expect(tablePosition().x).toBeGreaterThan(moved.x);
    expect(tablePosition().y).toBe(position.y);
    const afterColumnDrag = tablePosition().x;
    await dragFrom(heading);
    expect(tablePosition().x).toBeGreaterThan(afterColumnDrag);
    expect(sort.textContent).toBe("↕");
    await act(async () => sort.click());
    expect(
      probe.flow.nodes!.find((n) => n.id === "table")?.data.visualTable,
    ).toMatchObject({ sort: { columnId: "n", direction: "asc" } });
    await act(async () =>
      probe.flow.onNodesChange!([{ type: "select", id: "table", selected: false }]),
    );
    await act(async () => {
      column.dispatchEvent(new PointerEvent("pointerdown", { ...options, button: 2, buttons: 2 }));
      column.dispatchEvent(
        new MouseEvent("contextmenu", {
          button: 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(node.querySelector(".board-artifact-selected")).toBeNull();
    expect(host.querySelector(".table-format-bar")).toBeNull();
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
  const notify = vi.spyOn(project, "contextChanged");
  await move(123);
  await move(151);
  await move(151, false);
  expect(probe.flow.nodes!.find((n) => n.id === "moving")!.position).toEqual({
    x: 151,
    y: 87,
  });
  expect(probe.renders.get("stationary") ?? 0).toBe(0);
  expect(probe.renders.get("moving") ?? 0).toBe(0);
  expect(notify).not.toHaveBeenCalled();
  await act(async () =>
    probe.flow.onNodesChange!([
      { type: "select", id: "stationary", selected: true },
    ]),
  );
  expect(notify).toHaveBeenCalled();
  expect(project.context().boardNodes?.map((node) => node.id)).toContain("stationary");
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
    host.querySelector('article[aria-label="stationary"] .board-note-text'),
  ).not.toBeNull();
  expect(probe.flow.nodes!.find((n) => n.id === "moving")!.position).toEqual({
    x: 123,
    y: 87,
  });
});

it("shows board work on the tab and blocks editing all cards until release without moving the toolbar", async () => {
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(WorkspaceCanvasTab, {
          boardId: board.id,
          canvasKind: "board",
          path: "boards/drag-render.board.json",
          name: board.name,
          active: true,
          onClose() {},
          onSelect() {},
          onDragStart() {},
          onError() {},
        }),
        createElement(BoardWorkspace, {
          workspaceId: "drag-render",
          onOpenSource() {},
          onNotify() {},
        }),
      ),
    ),
  );
  const tools = host.querySelector(".board-tools")!;
  const buttons = [...tools.children];
  expect(buttons.length).toBeGreaterThan(0);
  await act(async () =>
    project.receiveWorkSnapshot({
      revision: 1,
      locks: [
        {
          target: { kind: "board", id: board.id },
          turnId: "turn",
          chatId: "chat",
          startedAt: "now",
        },
      ],
    }),
  );
  expect([...tools.children]).toEqual(buttons);
  expect(
    host.querySelector('[role="tab"] [role="status"]')?.getAttribute("title"),
  ).toBe("Агент работает с доской");
  const text = host.querySelector<HTMLElement>('article[aria-label="stationary"] .board-note-text')!;
  await click(text, "dblclick");
  expect(text.querySelector("[contenteditable=true]")).toBeNull();
  await move(99);
  expect(probe.flow.nodes!.find((node) => node.id === "moving")!.position.x).toBe(0);
  await act(async () =>
    project.receiveWorkSnapshot({ revision: 2, locks: [] }),
  );
  expect(host.querySelector('[role="tab"] [role="status"]')).toBeNull();
  const released = host.querySelector<HTMLElement>('article[aria-label="stationary"] .board-note-text')!;
  await click(released, "click");
  expect(released.querySelector("[contenteditable=true]")).not.toBeNull();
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
  const lockedText = locked.querySelector<HTMLElement>(".board-note-text")!;
  const neighborText = host.querySelector<HTMLElement>(
    'article[aria-label="stationary"] .board-note-text',
  )!;
  expect(locked.classList.contains("agent-work-active")).toBe(true);
  await click(lockedText, "dblclick");
  expect(lockedText.querySelector("[contenteditable=true]")).toBeNull();
  await click(neighborText, "dblclick");
  expect(neighborText.querySelector("[contenteditable=true]")).not.toBeNull();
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
  await click(lockedText, "dblclick");
  expect(lockedText.querySelector("[contenteditable=true]")).not.toBeNull();
});

it("shows the chat color and emblem on delegated cards while keeping worker names", async () => {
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
  expect(colors).toEqual([chatWorkColor("chat"), chatWorkColor("chat")]);
  const emblem = cards[0].querySelector(".agent-emblem")!.outerHTML;
  expect(cards[1].querySelector(".agent-emblem")!.outerHTML).toBe(emblem);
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
  await act(async () => project.emit({
    id: 11,
    type: "agent.work",
    data: { locks: [{
      target: { kind: "board-node", boardId: board.id, id: "moving" },
      turnId: "same-turn", chatId: "chat", chatTitle: "Отчёт", startedAt: "now",
    }] },
  }));
  const parent = host.querySelector<HTMLElement>("article.agent-work-active")!;
  expect(parent.style.getPropertyValue("--agent-work-color")).toBe(chatWorkColor("chat"));
  expect(parent.querySelector(".agent-emblem")!.outerHTML).toBe(emblem);
  expect(parent.querySelector('[role="status"]')?.textContent).toBe("Отчёт");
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

async function pressFocusedKey(key: string) {
  const target = document.activeElement!;
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => target.dispatchEvent(event));
  await act(async () =>
    target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true })),
  );
  return event;
}

it("edits a clicked shape with Enter, keeps newlines local and returns focus on Escape", async () => {
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  board.document.nodes.push({
    id: "shape", type: "artifact", position: { x: 200, y: 400 },
    width: 240, height: 160,
    data: { kind: "shape", title: "Круг", shape: { type: "ellipse" }, text: "Итоги" },
  });
  await open(false);
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  const shape = canvas.querySelector<HTMLElement>(".board-shape-content")!;
  const editor = () => shape.querySelector<HTMLElement>(".board-shape-editor[contenteditable]");
  await click(shape, "click");
  expect(canvas.querySelector(".board-inspector")).toBeNull();
  expect(canvas.querySelector('[aria-label="Форматирование фигуры"]')).not.toBeNull();
  expect(editor()).toBeNull();
  expect(document.activeElement === canvas).toBe(true);
  expect((await pressFocusedKey("Enter")).defaultPrevented).toBe(true);
  expect(editor()?.textContent).toBe("Итоги");
  expect(document.activeElement).toBe(editor());
  expect((await pressFocusedKey("Enter")).defaultPrevented).toBe(false);
  expect((await pressFocusedKey("Escape")).defaultPrevented).toBe(true);
  expect(editor()).toBeNull();
  expect(document.activeElement === canvas).toBe(true);
  await pressFocusedKey("Enter");
  expect(document.activeElement).toBe(editor());
});

it("focuses a newly inserted shape for Enter when the shape menu closes", async () => {
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  await open(false);
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Добавить фигуру"]')!;
  await act(async () => trigger.focus());
  await pressFocusedKey("Enter");
  const item = document.querySelector<HTMLElement>('[role="menuitem"][data-tool="rectangle"]')!;
  await click(item, "click");
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(host.querySelector(".board-artifact-selected .board-shape-content")).not.toBeNull();
  await pressFocusedKey("Enter");
  expect(document.activeElement?.matches(".board-shape-editor")).toBe(true);
});

it.each(["Backspace", "Delete"])(
  "removes a clicked frame with %s and restores it with one undo",
  async (key) => {
    const [child, sibling] = board.document.nodes;
    board.document.nodes = [
      {
        id: "frame",
        type: "artifact",
        position: { x: -40, y: -40 },
        width: 450,
        height: 350,
        data: {
          kind: "frame",
          title: "Frame",
          frame: {
            background: "#364354",
            layout: "free",
            padding: 24,
            gap: 16,
            childIds: [child.id],
          },
        },
      },
      child,
      sibling,
    ];
    const attached = { id: "attached", source: "frame", target: sibling.id };
    const unrelated = { id: "unrelated", source: child.id, target: sibling.id };
    board.document.edges = [attached, unrelated];
    await open(false);
    const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
    const frame = canvas.querySelector<HTMLElement>(".board-artifact-frame")!;
    await act(async () => frame.click());
    expect(document.activeElement === canvas).toBe(true);
    expect(frame.classList.contains("board-artifact-selected")).toBe(true);

    const name = canvas.querySelector<HTMLInputElement>(".board-inspector input")!;
    await act(async () => name.focus());
    expect((await pressFocusedKey(key)).defaultPrevented).toBe(false);
    expect(frame.isConnected).toBe(true);

    await act(async () => canvas.focus());
    expect((await pressFocusedKey(key)).defaultPrevented).toBe(true);
    await act(async () => project.prepare());
    expect(board.document.nodes).toEqual([child, sibling]);
    expect(board.document.edges).toEqual([unrelated]);

    await act(async () => {
      pressCanvasHistory(canvas);
    });
    await act(async () => project.prepare());
    expect(board.document.nodes.find((node) => node.id === "frame")?.data.frame)
      .toMatchObject({ childIds: [child.id] });
    expect(board.document.edges).toEqual([attached, unrelated]);
  },
);

it("keeps keyboard focus on the canvas after creating a frame from the toolbar", async () => {
  const initialNodes = board.document.nodes;
  await open(false);
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  const button = canvas.querySelector<HTMLButtonElement>(
    '[aria-label="Добавить фрейм"]',
  )!;
  await act(async () => {
    button.focus();
    button.click();
  });
  expect(document.activeElement === canvas).toBe(true);
  expect(
    canvas.querySelectorAll(".board-artifact-frame.board-artifact-selected"),
  ).toHaveLength(1);

  expect((await pressFocusedKey("Backspace")).defaultPrevented).toBe(true);
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual(initialNodes);
  expect(canvas.querySelector(".board-artifact-frame")).toBeNull();
});
