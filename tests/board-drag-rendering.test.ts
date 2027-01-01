// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { pressCanvasHistory } from "./helpers/canvas-history";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps } from "@xyflow/react";
import type { Board } from "../src/shared/types";
import { createEmptyVisualTable } from "../src/shared/visual-table";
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
  renderEdge: undefined as unknown,
  renders: new Map<string, number>(),
}));
vi.mock("../src/client/board/BoardFlow", async (load) => {
  const { default: BoardFlow } =
    await load<typeof import("../src/client/board/BoardFlow")>();
  return {
    default: (props: Parameters<typeof BoardFlow>[0]) => {
      probe.flow = props as ReactFlowProps;
      probe.renderEdge = props.scene?.renderEdge;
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
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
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
async function open(selectMoving = true, expectedNotes = 2) {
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
  expect(host.querySelectorAll(".board-note-text")).toHaveLength(expectedNotes);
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

async function dragFrom(target: HTMLElement, whileMoving?: () => void, axis: "x" | "y" = "x") {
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
        clientX: axis === "x" ? x : 200,
        clientY: axis === "y" ? x : 220,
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

async function expectToolbarDuringResize(bar: Element, drag: (whileMoving: () => void) => Promise<void>) {
  const styles = document.head.appendChild(document.createElement("style"));
  styles.textContent = ["format-bar", "table-format-overlay"]
    .map(name => readFileSync(`src/client/board/${name}.css`, "utf8")).join("\n");
  try {
    expect(getComputedStyle(bar).visibility).toBe("visible");
    let visibility;
    await drag(() => { visibility = getComputedStyle(bar).visibility; });
    expect(visibility).toBe("hidden");
    expect(bar.isConnected).toBe(true);
    expect(getComputedStyle(bar).visibility).toBe("visible");
  } finally {
    styles.remove();
  }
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

it("selects a sticky note before editing it and returns to display mode on blur or Escape", async () => {
  await open(false);
  const workspace = host.querySelector<HTMLElement>(".board-workspace")!;
  const text = workspace.querySelector<HTMLElement>(".board-note-text")!;
  const editor = () => text.querySelector<HTMLElement>('[contenteditable="true"]');
  expect(editor()).toBeNull();
  expect(text.tabIndex).toBe(-1);
  // XYFlow may select the card between pointerdown and click.
  await act(async () => {
    text.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    probe.flow.onNodesChange!([{ type: "select", id: "moving", selected: true }]);
  });
  await act(async () => text.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  expect(editor()).toBeNull();
  expect(text.closest("article")?.classList.contains("board-artifact-selected")).toBe(true);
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
  await click(text, "dblclick");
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
  await open();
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

it("keeps the first drop under the pointer without a deferred fit on an empty canvas", async () => {
  board.document = { schemaVersion: 1, nodes: [], edges: [] };
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  await open(false, 0);
  await act(async () => vi.advanceTimersByTimeAsync(50));
  const canvas = host.querySelector<HTMLElement>(".board-canvas")!;
  const fit = () => canvas.querySelector<HTMLButtonElement>(".react-flow__controls-fitview")!;
  const viewport = canvas.querySelector<HTMLElement>(".react-flow__viewport")!;
  const start = viewport.style.transform;
  expect(fit().disabled).toBe(true);
  const pages = canvas.querySelector<HTMLElement>(".board-guide-pages")!;
  const read = new WheelEvent("wheel", { deltaY: 420, bubbles: true, cancelable: true });
  await act(async () => canvas.querySelector(".react-flow__pane")!.dispatchEvent(read));
  expect(read.defaultPrevented).toBe(true);
  expect(pages.scrollTop).toBe(420);
  expect(viewport.style.transform).toBe(start);
  const tool = host.querySelector<HTMLElement>('[aria-label="Добавить заметку"]')!;
  const click = () => new MouseEvent("click", {
    bubbles: true, cancelable: true, detail: 1, clientX: 350, clientY: 210,
  });
  await act(async () => tool.dispatchEvent(click()));
  expect(canvas.querySelector(".board-guide")).not.toBeNull();
  await act(async () => canvas.dispatchEvent(click()));
  await act(async () => measureNodes.forEach(measure => measure()));
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(viewport.style.transform).toBe(start);
  expect(fit().disabled).toBe(false);
  expect(canvas.querySelector(".board-guide")).toBeNull();
  expect(canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 30, cancelable: true }))).toBe(true);
  expect(pages.scrollTop).toBe(420);
  expect(probe.flow.nodes![0]).toMatchObject({
    position: { x: 281.5, y: 141.5 }, width: 137, height: 137,
  });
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

it("keeps offscreen cards out of local dragging and preserves them in the saved document", async () => {
  const far = Array.from({ length: 998 }, (_, i) => ({
    ...board.document.nodes[0], id: "far-" + i, position: { x: 5000 + i * 400, y: 90 },
  }));
  board.document.nodes.push(...far);
  await open();
  expect(host.querySelectorAll(".react-flow__node-artifact")).toHaveLength(2);
  // The distant notes have a top edge within snap distance of the pointer.
  await move(80);
  expect(probe.flow.nodes![0].position.y).toBe(87);
  expect(host.querySelector(".board-alignment-guides")).toBeNull();
  await move(80, false);
  await act(async () => vi.advanceTimersByTimeAsync(10_100));
  expect(board.document.nodes[0].position).toEqual({ x: 80, y: 87 });
  expect(board.document.nodes.slice(2)).toEqual(far);
});

it("releases a temporary selection after moving it so the next drag moves only its target", async () => {
  await open();
  await act(async () => probe.flow.onNodesChange!([
    { type: "select", id: "stationary", selected: true },
  ]));
  const surface = () => host.querySelector<HTMLElement>(
    '.react-flow__node[data-id="moving"] .board-node-body',
  )!;
  await dragFrom(surface(), () => {
    expect(probe.flow.nodes!.every(node => node.selected)).toBe(true);
    expect(probe.flow.nodes!.map(node => node.position.x)).toEqual([0, 600]);
    const offsets = Array.from(host.querySelectorAll<HTMLElement>(".react-flow__node.selected"), el => el.style.translate);
    expect(offsets).toHaveLength(2);
    expect(parseFloat(offsets[0])).toBeGreaterThan(0);
    expect(offsets[1]).toBe(offsets[0]);
  });
  expect(surface().closest<HTMLElement>(".react-flow__node")!.style.translate).toBe("");
  const [first, second] = probe.flow.nodes!;
  expect(first.position.x).toBeGreaterThan(0);
  expect(second.position.x - first.position.x).toBe(600);
  expect(first.selected || second.selected).toBeFalsy();
  expect(host.querySelector(".board-group-bounds")).toBeNull();
  await dragFrom(surface());
  const [moved, stationary] = probe.flow.nodes!;
  expect(moved.position.x).toBeGreaterThan(first.position.x);
  expect(moved.selected).toBe(true);
  expect(stationary.position).toEqual(second.position);
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  await act(async () => pressCanvasHistory(canvas));
  expect(probe.flow.nodes!.map(node => node.position)).toEqual([first.position, second.position]);
  await act(async () => pressCanvasHistory(canvas));
  expect(probe.flow.nodes!.map(node => node.position)).toEqual([{ x: 0, y: 0 }, { x: 600, y: 0 }]);
});

it("snaps a group, translates its internal arrows and only reroutes the external end", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
  board.document.nodes.push({
    ...board.document.nodes[0], id: "anchor", position: { x: 80, y: 150 },
    data: { kind: "shape", title: "anchor", shape: { type: "rectangle" } },
  });
  board.document.edges = [
    { id: "inner", source: "moving", target: "stationary", label: "Link" },
    { id: "outer", source: "anchor", target: "moving" },
  ];
  await open();
  await act(async () => measureNodes.forEach(measure => measure()));
  await act(async () => probe.flow.onNodesChange!([{ type: "select", id: "stationary", selected: true }]));
  const drag = (dx: number, dragging = true) => act(async () => probe.flow.onNodesChange!(
    ["moving", "stationary"].map((id, i) => ({
      type: "position", id, position: { x: 600 * i + dx, y: 50 }, dragging,
    })),
  ));
  const outer = () => host.querySelector('.react-flow__edge[data-id="outer"] .react-flow__edge-path')!.getAttribute("d");
  const original = outer();
  await drag(36);
  await drag(78);
  const preview = outer();
  expect(preview).not.toBe(original);
  expect(host.querySelector(".board-alignment-guides line")).not.toBeNull();
  const shifted = host.querySelectorAll<HTMLElement | SVGElement>("[data-board-group-edge]");
  expect(shifted).toHaveLength(2);
  for (const el of shifted) expect(el.style.translate).toBe("80px 50px");
  expect(host.querySelector<HTMLElement>('.react-flow__node[data-id="anchor"]')!.style.translate).toBe("");
  await drag(78, false);
  expect(outer()).toBe(preview);
  for (const el of shifted) expect(el.style.translate).toBe("");
  expect(probe.flow.nodes!.map(n => n.position.x)).toEqual([80, 680, 80]);
});

it("translates a fully selected board once in screen pixels and releases the viewport on drop", async () => {
  board.document.nodes = Array.from({ length: 24 }, (_, i) => ({
    ...board.document.nodes[0], id: String(i), width: 120, height: 80,
    position: { x: i % 6 * 130, y: Math.floor(i / 6) * 90 },
    data: { kind: "shape" as const, title: "", shape: { type: "rectangle" as const } },
  }));
  const nodes = board.document.nodes;
  board.document.edges = nodes.slice(1).map(({ id }, i) => ({
    id: "arrow-" + i, source: nodes[i].id, target: id,
  }));
  board.document.viewport = { x: 0, y: 0, zoom: 0.5 };
  await open(false, 0);
  await act(async () => probe.flow.onNodesChange!(nodes.map(({ id }) => ({ type: "select", id, selected: true }))));
  const renderer = probe.renderEdge;
  expect(host.querySelector(".react-flow[data-board-dense-edges]")).toBeTruthy();
  await act(async () => probe.flow.onNodeDragStart!(new MouseEvent("mousedown"), probe.flow.nodes![0], probe.flow.nodes!));
  expect(probe.renderEdge).toBe(renderer);
  const drag = (dragging: boolean) => act(async () => probe.flow.onNodesChange!(
    nodes.map(({ id, position: { x, y } }) => ({
      type: "position", id, position: { x: x + 60, y: y + 40 }, dragging,
    })),
  ));
  await drag(true);
  const viewport = host.querySelector<HTMLElement>(".react-flow__viewport")!;
  expect(viewport.style.translate).toBe("30px 20px");
  expect(host.querySelector<HTMLElement>(".react-flow__node.selected")!.style.translate).toBe("");
  await drag(false);
  expect(viewport.style.translate).toBe("");
  expect(viewport.classList.contains("board-group-moving")).toBe(false);
  expect(probe.flow.nodes!.map(n => n.position)).toEqual(nodes.map(({ position: { x, y } }) => ({ x: x + 60, y: y + 40 })));
});

it.each(["Escape", "blur", "pointercancel"])("discards a group preview on %s including late mouseup", async event => {
  await open();
  await act(async () => probe.flow.onNodesChange!([{ type: "select", id: "stationary", selected: true }]));
  const drag = (dragging: boolean) => act(async () => probe.flow.onNodesChange!(
    ["moving", "stationary"].map((id, i) => ({
      type: "position", id, position: { x: 600 * i + 50, y: 80 }, dragging,
    })),
  ));
  await drag(true);
  const card = host.querySelector<HTMLElement>(".react-flow__node.selected")!;
  expect(card.style.translate).toBe("50px 80px");
  await act(async () => {
    window.dispatchEvent(event === "Escape" ? new KeyboardEvent("keydown", { key: event }) : new Event(event));
  });
  expect(card.style.translate).toBe("");
  await drag(true);
  await drag(false);
  expect(probe.flow.nodes!.map(node => node.position)).toEqual([{ x: 0, y: 0 }, { x: 600, y: 0 }]);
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

it("translates grouped loose endpoints once, including a partially attached arrow", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
  board.document.nodes.forEach(node => { node.groupId = "pair"; });
  board.document.edges = [
    { id: "partial", groupId: "pair", source: "moving", targetPoint: { x: 470, y: 120 } },
    { id: "loose", groupId: "pair", sourcePoint: { x: 360, y: 90 }, targetPoint: { x: 460, y: 80 } },
  ];
  await open();
  await act(async () => measureNodes.forEach(measure => measure()));
  const paths = () => Array.from(host.querySelectorAll(".react-flow__edge-path"), el => el.getAttribute("d"));
  const original = paths();
  expect(original).toHaveLength(2);
  await move(70);
  expect(paths()).toEqual(original);
  const shifted = host.querySelectorAll<SVGElement>("g[data-board-group-edge]");
  expect(shifted).toHaveLength(2);
  for (const el of shifted) expect(el.style.translate).toBe("70px 87px");
  await move(70, false);
  for (const el of shifted) expect(el.style.translate).toBe("");
  await act(async () => vi.advanceTimersByTimeAsync(10_100));
  expect(board.document.edges.map(edge => edge.targetPoint))
    .toEqual([{ x: 540, y: 207 }, { x: 530, y: 167 }]);
  expect(board.document.edges[1].sourcePoint).toEqual({ x: 430, y: 177 });
});

it("keeps group bounds on the visible table size across selection and refresh", async () => {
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
  const measure = async (width: number, height: number) => {
    await act(async () => probe.flow.onNodesChange!([{
      type: "dimensions", id: table.id, dimensions: { width, height },
    }]));
  };
  const bounds = () => host.querySelector<HTMLElement>(".board-group-bounds")!.style;
  await measure(560, 144);
  await act(async () => probe.flow.onNodesChange!([
    { type: "select", id: "moving", selected: true },
  ]));
  expect(bounds().height).toBe("314px");
  expect(bounds().width).toBe("560px");
  expect(probe.flow.nodes!.find(node => node.id === table.id)).toMatchObject({
    width: 360, height: 900, measured: { width: 560, height: 144 },
  });
  await measure(490, 193);
  expect(bounds().height).toBe("363px");
  expect(bounds().width).toBe("490px");
  await measure(360, 900);
  expect(bounds().height).toBe("1070px");
  expect(bounds().width).toBe("360px");
  expect(board.revision).toBe(1);
});

it.each([550, 11_000])("keeps an auto-widened table anchored at %i and restores its authored width after a vertical resize", async width => {
  const table = {
    ...board.document.nodes[0], id: "wide", position: { x: 120, y: 440 },
    data: { kind: "result" as const, title: "" },
  };
  board.document.nodes.push(table);
  await open(false);
  const wrapper = host.querySelector<HTMLElement>('.react-flow__node[data-id="wide"]')!;
  const current = () => probe.flow.nodes!.find(node => node.id === table.id)!;
  wrapper.style.setProperty("--board-table-content-width", `${width}px`);
  await act(async () => probe.flow.onNodesChange!([
    { type: "dimensions", id: table.id, dimensions: { width, height: 260 } },
    { type: "select", id: table.id, selected: true },
  ]));
  await dragFrom(wrapper.querySelector<HTMLElement>(".board-resize-line.left")!);
  expect(current()).toMatchObject({ position: table.position, width: 360, measured: { width } });
  await dragFrom(wrapper.querySelector<HTMLElement>(".board-resize-line.bottom")!, undefined, "y");
  expect(current()).toMatchObject({ position: table.position, width: 360, height: 305, measured: { width } });
  wrapper.style.removeProperty("--board-table-content-width");
  await act(async () => probe.flow.onNodesChange!([
    { type: "dimensions", id: table.id, dimensions: { width: 360, height: 305 } },
  ]));
  expect(current().measured?.width).toBe(360);
  await act(async () => project.prepare());
  expect(board.document.nodes.find(node => node.id === table.id)).toMatchObject({ width: 360, height: 305 });
});

it("keeps a tall page anchored during vertical drags and releases its height when scrolling returns", async () => {
  const table = {
    ...board.document.nodes[0], id: "tall", position: { x: 120, y: 440 },
    data: { kind: "result" as const, title: "" },
  };
  board.document.nodes.push(table);
  await open(false);
  const wrapper = host.querySelector<HTMLElement>('.react-flow__node[data-id="tall"]')!;
  const current = () => probe.flow.nodes!.find(node => node.id === table.id)!;
  wrapper.style.setProperty("--board-table-content-width", "320px");
  wrapper.style.setProperty("--board-table-wrapped-height", "11000px");
  await act(async () => probe.flow.onNodesChange!([
    { type: "dimensions", id: table.id, dimensions: { width: 360, height: 11_000 } },
    { type: "select", id: table.id, selected: true },
  ]));
  await dragFrom(wrapper.querySelector<HTMLElement>(".board-resize-line.top")!, undefined, "y");
  await dragFrom(wrapper.querySelector<HTMLElement>(".board-resize-line.right")!);
  expect(current()).toMatchObject({ position: table.position, width: 405, height: 260, measured: { height: 11_000 } });
  wrapper.style.removeProperty("--board-table-content-width");
  wrapper.style.removeProperty("--board-table-wrapped-height");
  await act(async () => probe.flow.onNodesChange!([
    { type: "dimensions", id: table.id, dimensions: { width: 405, height: 260 } },
  ]));
  await dragFrom(wrapper.querySelector<HTMLElement>(".board-resize-line.bottom")!, undefined, "y");
  await act(async () => project.prepare());
  expect(board.document.nodes.find(node => node.id === table.id)).toMatchObject({
    position: table.position, width: 405, height: 305,
  });
});

function addOffscreenNodes() {
  for (let i = 0; i < 20; i++) board.document.nodes.push({
    ...board.document.nodes[0], id: "far-" + i, position: { x: 5000 + i * 400, y: 0 },
  });
}

it("keeps only attached handles when selecting a large drawing and restores single-card controls", async () => {
  addOffscreenNodes();
  board.document.edges = [{ id: "attached", source: "moving", target: "stationary" }];
  await open(false);
  await act(async () => probe.flow.onNodesChange!(["moving", "stationary"].map(id =>
    ({ type: "select", id, selected: true }))));
  expect(host.querySelectorAll(".react-flow__handle")).toHaveLength(2);
  expect(host.querySelectorAll("[data-connection-role]")).toHaveLength(0);
  expect(host.querySelectorAll(".board-group-grip")).toHaveLength(4);
  await act(async () => probe.flow.onNodesChange!([{ type: "select", id: "moving", selected: false }]));
  expect(host.querySelectorAll('[data-connection-role="source"]')).toHaveLength(4);
});

it("keeps both ends of a saved arrow returning to the same unselected card", async () => {
  addOffscreenNodes();
  board.document.edges = [{
    id: "loop", source: "moving", target: "moving", sourceHandle: "top", targetHandle: "bottom",
  }];
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
  await open(false);
  await act(async () => measureNodes.forEach(measure => measure()));
  expect(host.querySelectorAll(".react-flow__handle")).toHaveLength(2);
  expect(host.querySelector('.react-flow__edge[data-id="loop"] .react-flow__edge-path')).toBeTruthy();
});

it.each([false, true])("offers targets only during an arrow drag and clears them after drop or Escape (dense=%s)", async (dense) => {
  if (dense) addOffscreenNodes();
  const existing = {
    id: "attached",
    source: "moving",
    target: "stationary",
    sourceHandle: "right",
    targetHandle: "left",
  } as const;
  board.document.edges = [existing];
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
    expect(host.querySelectorAll(".react-flow__handle")).toHaveLength(dense ? 2 : 8);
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

it("keeps a divider and card together across save acknowledgements, Escape and undo", async () => {
  const grid = createEmptyVisualTable();
  // jsdom cannot reflow flex widths after Escape. Give the dragged column
  // a fixed width and leave both neighbours automatic.
  grid.columns[0].width = 160;
  board.document.nodes.push({
    id: "table", type: "artifact", position: { x: 90, y: 210 }, width: 482, height: 93,
    data: { kind: "table", title: "", visualTable: grid },
  });
  const boardFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (path: string, options?: RequestInit) =>
    path === "/api/visual-table/evaluate"
      ? Response.json({ ...grid, summaries: {}, sourceRowCount: 2, totalRowCount: 2, offset: 0, limit: 500 })
      : boardFetch(path, options),
  );
  await import("../src/client/board/SqlTableView");
  await open(false);
  await act(async () => probe.flow.onNodesChange!([{ type: "select", id: "table", selected: true }]));
  const article = host.querySelector<HTMLElement>("article[data-canvas-table]")!;
  let firstWidth = 160;
  Object.defineProperty(article, "offsetWidth", { configurable: true, get: () => 322 + firstWidth });
  const header = article.querySelector<HTMLElement>(".ag-header-cell[col-id]")!;
  vi.spyOn(header, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, firstWidth, 30));
  const handle = header.querySelector<HTMLElement>(".ag-header-cell-resize")!;
  const pointer = (type: string, clientX: number) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType: "mouse", clientX,
  });
  const active = () => probe.flow.nodes!.find(n => n.id === "table")!;
  const check = (delta: number) => {
    expect(active()).toMatchObject({
      position: { x: 90, y: 210 }, width: 482 + delta, height: 93,
      data: { visualTable: { columns: delta ? [{ width: 160 + delta }, { width: 160 }, { width: 160 }] : grid.columns } },
    });
  };
  await act(async () => {
    handle.dispatchEvent(pointer("pointerdown", 160));
    document.dispatchEvent(pointer("pointermove", 205));
  });
  check(45);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  check(0);
  await act(async () => {
    handle.dispatchEvent(pointer("pointerdown", 160));
    document.dispatchEvent(pointer("pointermove", 110));
  });
  check(-50);
  await act(async () => document.dispatchEvent(pointer("pointerup", 120)));
  check(-40);
  firstWidth = 120;
  // The first drag is saved while the next one is still in progress.
  await act(async () => {
    handle.dispatchEvent(pointer("pointerdown", 120));
    document.dispatchEvent(pointer("pointermove", 140));
  });
  check(-20);
  await act(async () => project.prepare());
  expect(board.document.nodes[2].width).toBe(442);
  expect(board.document.nodes[2].data.visualTable?.columns.map(column => column.width)).toEqual([120, 160, 160]);
  await act(async () => document.dispatchEvent(pointer("pointermove", 146)));
  check(-14);
  await act(async () => document.dispatchEvent(pointer("pointerup", 150)));
  check(-10);
  await act(async () => { pressCanvasHistory(host.querySelector<HTMLElement>(".board-workspace")!); });
  check(-40);
  await act(async () => { pressCanvasHistory(host.querySelector<HTMLElement>(".board-workspace")!); });
  check(0);
  expect(active().data.visualTable).toEqual(grid);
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
    const tableBar = () => host.querySelector('[role="toolbar"][aria-label="Форматирование таблицы"]');
    expect(tableBar()?.querySelector('[aria-label="Стиль текста"]')).toBeTruthy();
    expect(host.querySelector(".table-format-outline")).toBeNull();
    const corner = node.querySelector<HTMLElement>(".board-resize-handle.bottom.right")!;
    await expectToolbarDuringResize(tableBar()!, check => dragFrom(corner, check));
    const grid = node.querySelector<HTMLElement>(".sql-table-grid")!;
    // When the grid replaces a focused cell, the browser can deliver click
    // to the nearest surviving ancestor instead of the original cell.
    await pointerDown();
    await act(async () => {
      cell.dispatchEvent(new PointerEvent("pointerup", options));
      grid.dispatchEvent(new MouseEvent("click", options));
    });
    const bar = host.querySelector('[aria-label="Форматирование ячейки"]')!;
    expect(tableBar()).toBeNull();
    const edge = node.querySelector<HTMLElement>(".board-resize-line.right")!;
    await expectToolbarDuringResize(bar, check => dragFrom(edge, check));
    const divider = grid.querySelector<HTMLElement>(".ag-header-cell-resize")!;
    await expectToolbarDuringResize(bar, async check => {
      const pointer = (type: string, clientX: number) =>
        new PointerEvent(type, { ...options, isPrimary: true, clientX });
      await act(async () => {
        divider.dispatchEvent(pointer("pointerdown", 100));
        document.dispatchEvent(pointer("pointermove", 145));
      });
      check();
      await act(async () => document.dispatchEvent(pointer("pointercancel", 145)));
    });
    expect(host.querySelector('.table-format-outline[data-selection="cell"]')).not.toBeNull();
    expect(bar.querySelector('[aria-label="Стиль текста"]')).not.toBeNull();
    const alignment = bar.querySelectorAll('button[aria-label^="Выравнивание текста"]');
    expect(alignment).toHaveLength(1);
    expect(alignment[0].getAttribute("aria-label")).toBe("Выравнивание текста");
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
    expect(tableBar()).not.toBeNull();
    expect(host.querySelector(".table-format-outline")).toBeNull();
    expect(node.querySelector(".board-artifact-selected")).not.toBeNull();
    expect(document.activeElement).toBe(grid);
    expect((await pressFocusedKey("Escape")).defaultPrevented).toBe(true);
    expect(node.querySelector(".board-artifact-selected")).toBeNull();
    expect(host.querySelector(".table-format-bar")).toBeNull();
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

it.each([".handle.bottom.right", ".line.right"])("hides the sticky note toolbar only during resize from %s", async (selector) => {
  await open();
  const note = host.querySelector<HTMLElement>(".board-artifact-note.board-artifact-selected")!;
  const handle = note.querySelector<HTMLElement>(`.react-flow__resize-control${selector}`)!;
  const bar = host.querySelector<HTMLElement>('[aria-label="Форматирование стикера"]')!;
  await expectToolbarDuringResize(bar, check => dragFrom(handle, check));
  expect(note.classList.contains("board-artifact-selected")).toBe(true);
});

it("scales auto note text during resize without reflowing or reselecting it", async () => {
  const note = board.document.nodes[0];
  note.width = note.height = 225;
  note.data.text = "Привет, как дела почему";
  await open();
  const text = host.querySelector<HTMLElement>(".board-artifact-selected .board-sticky-editor")!;
  const resize = async (side: number, resizing: boolean) => {
    await act(async () => probe.flow.onNodesChange!([{
      type: "dimensions", id: note.id, resizing, setAttributes: true,
      dimensions: { width: side, height: side },
    }]));
  };
  await resize(90, true);
  expect(text.style.transform).toBe("scale(0.4)");
  expect(text.style.width).toBe("225px");
  await resize(450, false);
  expect(text.style.transform).toBe("scale(2)");
  expect(text.style.height).toBe("225px");
  expect(probe.flow.nodes![0].data).toEqual(note.data);
  expect(probe.renders.get("stationary") ?? 0).toBe(0);
});

it("keeps distant cards out of the viewport and snap guides but in the saved document and undo history", async () => {
  board.document.nodes[1].position.x = 450;
  const distant = Array.from({ length: 998 }, (_, i) => ({
    ...board.document.nodes[0],
    id: `distant-${i}`,
    // Both axes have an offscreen anchor just three units from the drag.
    position: i === 0
      ? { x: 126, y: 4000 }
      : { x: 4000 + 500 * (i % 40), y: 90 + 400 * Math.floor(i / 40) },
  }));
  board.document.nodes.push(...distant);
  const original = structuredClone(board.document.nodes);
  await open();
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  const mounted = () => [...canvas.querySelectorAll<HTMLElement>(".react-flow__node")].map(node => node.dataset.id);
  expect(mounted()).toEqual(["moving", "stationary"]);
  // The visible neighbor at x=450 still attracts the moving card's right edge.
  await move(87);
  expect(canvas.querySelectorAll(".board-alignment-guides line")).toHaveLength(1);
  expect(probe.flow.nodes!.find(node => node.id === "moving")!.position).toEqual({ x: 90, y: 87 });
  await move(123);
  expect(canvas.querySelector(".board-alignment-guides")).toBeNull();
  expect(mounted()).toEqual(["moving", "stationary"]);
  await move(123, false);
  await act(async () => project.prepare());
  const moved = [{ ...original[0], position: { x: 123, y: 87 } }, ...original.slice(1)];
  expect(board.document.nodes).toEqual(moved);
  await act(async () => pressCanvasHistory(canvas));
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual(original);
  await act(async () => pressCanvasHistory(canvas, true));
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual(moved);
  expect(mounted()).toEqual(["moving", "stationary"]);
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
  const card = host.querySelector<HTMLElement>('article[aria-label="stationary"]')!;
  await act(async () => card.dispatchEvent(
    new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }),
  ));
  const remove = document.querySelector<HTMLElement>('[role="menuitem"].board-menu-danger')!;
  expect(remove.textContent).toBe("Удалить блок");
  expect(remove.querySelector("svg")).toBeNull();
  await act(async () => remove.click());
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
  await click(released, "dblclick");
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

async function pressFocusedKey(key: string, options: KeyboardEventInit = {}) {
  const target = document.activeElement!;
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(async () => target.dispatchEvent(event));
  await act(async () =>
    target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true })),
  );
  return event;
}

it.each(["line", "toolbar", "endpoint", "bend", "label editor"])(
  "deletes only the selected arrow on Backspace after using its %s", async (focus) => {
    const arrow = {
      id: "connector", label: "Связь",
      sourcePoint: { x: 100, y: 500 }, targetPoint: { x: 600, y: 500 },
      bend: { x: 0, y: 60 },
    };
    const other = { id: "other", sourcePoint: { x: 0, y: 410 }, targetPoint: { x: 500, y: 410 } };
    board.document.edges = [arrow, other];
    const original = board.document.nodes;
    await open();
    const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
    const path = canvas.querySelector('[data-testid="rf__edge-connector"] .react-flow__edge-interaction')!;
    await act(async () => path.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const toolbar = canvas.querySelector<HTMLElement>('[aria-label="Оформление стрелки"]')!;
    expect(toolbar).not.toBeNull();
    expect(toolbar.querySelector('[aria-label="Удалить стрелку"]')).toBeNull();
    if (focus === "label editor") {
      await act(async () => toolbar.querySelector<HTMLButtonElement>('[aria-label="Изменить подпись стрелки"]')!.click());
      expect(document.activeElement?.matches(".board-edge-input")).toBe(true);
      expect((await pressFocusedKey("Backspace")).defaultPrevented).toBe(false);
      expect(canvas.querySelectorAll(".react-flow__edge-path")).toHaveLength(2);
      await pressFocusedKey("Escape");
      expect(toolbar.contains(document.activeElement)).toBe(true);
    } else if (focus !== "line") {
      const selector = focus === "toolbar" ? '.board-edge-toolbar [aria-label="Тип линии"]'
        : focus === "endpoint" ? ".board-edge-endpoint" : ".board-edge-bend";
      await act(async () => canvas.querySelector<HTMLButtonElement>(selector)!.focus());
    }
    expect((await pressFocusedKey("Backspace", { metaKey: true })).defaultPrevented).toBe(false);
    expect((await pressFocusedKey("Backspace")).defaultPrevented).toBe(true);
    await act(async () => project.prepare());
    expect(board.document.nodes).toEqual(original);
    expect(board.document.edges).toEqual([other]);
    expect(document.activeElement).toBe(canvas);
    await act(async () => { pressCanvasHistory(canvas); });
    await act(async () => project.prepare());
    expect(board.document.edges).toEqual([arrow, other]);
  },
);

it("selects an image on click and starts cropping on double-click unless the card is locked", async () => {
  board.document.nodes.push({
    id: "photo", type: "artifact", position: { x: 200, y: 400 },
    width: 320, height: 160,
    data: {
      kind: "image", title: "Лес",
      image: { id: "a".repeat(64), name: "forest.png", mimeType: "image/png", size: 125 },
    },
  });
  await open(false);
  const picture = () => host.querySelector<HTMLImageElement>(".board-image-content img")!;
  const doubleClick = () => act(async () => {
    picture().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
  });
  await act(async () => probe.flow.onNodesChange!([{ type: "select", id: "photo", selected: true }]));
  await click(picture(), "click");
  const crop = host.querySelector<HTMLButtonElement>('.image-tools button[aria-label="Обрезать изображение"]')!;
  expect(crop.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector(".image-crop-overlay, .board-inspector")).toBeNull();

  // The second click can arrive before the newly mounted thumbnail has loaded.
  await doubleClick();
  const thumb = host.querySelector<HTMLImageElement>(".image-tools-thumbnail img")!;
  Object.defineProperties(thumb, {
    naturalWidth: { value: 640 }, naturalHeight: { value: 320 },
  });
  await act(async () => { thumb.dispatchEvent(new Event("load")); });
  expect(crop.getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelectorAll(".image-crop-grip")).toHaveLength(8);
  expect((await pressFocusedKey("Escape")).defaultPrevented).toBe(true);
  expect(crop.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector(".image-crop-overlay")).toBeNull();

  // Slide content lets its surrounding article receive pointer events.
  await click(picture().closest("article")!, "dblclick");
  expect(crop.getAttribute("aria-pressed")).toBe("true");
  await pressFocusedKey("Escape");

  await act(async () => project.receiveWorkSnapshot({
    revision: 1,
    locks: [{
      target: { kind: "board-node", boardId: board.id, id: "photo" },
      turnId: "turn", chatId: "chat", startedAt: "now",
    }],
  }));
  await doubleClick();
  expect(host.querySelector(".image-tools, .image-crop-overlay")).toBeNull();
});

it("places the caret inside the styled word at the double-click coordinates", async () => {
  board.document.nodes.push({
    id: "text", type: "artifact", position: { x: 200, y: 400 },
    width: 320, height: 100,
    data: { kind: "text", title: "", text: "Наш план", textRuns: [{ start: 4, end: 8, bold: true }] },
  });
  await open(false);
  const block = host.querySelector<HTMLElement>(".board-artifact-text")!;
  const hit = vi.fn(() => ({ offsetNode: block.querySelector(".board-text-editor span")!.firstChild, offset: 2 }));
  const original = Object.getOwnPropertyDescriptor(document, "caretPositionFromPoint");
  Object.defineProperty(document, "caretPositionFromPoint", { configurable: true, value: hit });
  try {
    await act(async () => block.querySelector(".board-text-value span")!.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, detail: 2, clientX: 284, clientY: 418 }),
    ));
  } finally {
    if (original) Object.defineProperty(document, "caretPositionFromPoint", original);
    else Reflect.deleteProperty(document, "caretPositionFromPoint");
  }
  expect(hit).toHaveBeenCalledWith(284, 418);
  const selection = document.getSelection()!;
  expect(selection.isCollapsed).toBe(true);
  expect(selection.focusNode?.textContent).toBe("план");
  expect(selection.focusOffset).toBe(2);
});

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

it("focuses the label of a drawn shape after the palette closes and the trailing click fires", async () => {
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  await open(false);
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Выбрать фигуру"]')!;
  await act(async () => trigger.focus());
  await pressFocusedKey("Enter");
  const item = document.querySelector<HTMLElement>('[role="menuitem"][data-tool="rectangle"]')!;
  const canvas = host.querySelector<HTMLElement>(".board-canvas")!;
  const options = { bubbles: true, cancelable: true, detail: 1 };
  await act(async () => item.dispatchEvent(new MouseEvent("click", options)));
  for (const [type, clientX, clientY] of [
    ["pointerdown", 250, 300], ["pointermove", 450, 450], ["pointerup", 450, 450],
  ] as const) {
    await act(async () => canvas.dispatchEvent(new PointerEvent(type, {
      ...options, clientX, clientY, pointerId: 1, isPrimary: true,
    })));
  }
  await act(async () => canvas.dispatchEvent(new MouseEvent("click", options)));
  await act(() => vi.advanceTimersByTimeAsync(50));
  const editor = canvas.querySelector<HTMLElement>(".board-artifact-selected .board-shape-editor[contenteditable=true]");
  expect(editor?.textContent).toBe("");
  expect(document.activeElement).toBe(editor);
  expect(canvas.querySelector('[aria-label="Форматирование фигуры"]')).not.toBeNull();
  await pressFocusedKey("Escape");
  expect(canvas.querySelector(".board-shape-editor[contenteditable=true]")).toBeNull();
  await pressFocusedKey("z", { ctrlKey: true });
  expect(canvas.querySelector(".board-shape-content")).toBeNull();
});

it("focuses a newly inserted shape for Enter when the shape menu closes", async () => {
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  await open(false);
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Выбрать фигуру"]')!;
  await act(async () => trigger.focus());
  await pressFocusedKey("Enter");
  const item = document.querySelector<HTMLElement>('[role="menuitem"][data-tool="rectangle"]')!;
  await click(item, "click");
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(host.querySelector(".board-artifact-selected .board-shape-content")).not.toBeNull();
  await pressFocusedKey("Enter");
  expect(document.activeElement?.matches(".board-shape-editor")).toBe(true);
});

it("keeps Backspace local to the sticky note editor and ignores modified keys on the board", async () => {
  await open();
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  await act(async () => canvas.focus());
  await pressFocusedKey("Enter");
  expect(document.activeElement?.matches("[contenteditable=true]")).toBe(true);
  expect((await pressFocusedKey("Backspace")).defaultPrevented).toBe(false);
  await pressFocusedKey("Escape");
  expect(document.activeElement).toBe(canvas);
  for (const options of [
    { isComposing: true },
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
  ]) {
    expect((await pressFocusedKey("Backspace", options)).defaultPrevented).toBe(false);
  }
  expect(probe.flow.nodes!.map((node) => node.id)).toEqual(["moving", "stationary"]);
  expect((await pressFocusedKey("Backspace")).defaultPrevented).toBe(true);
  expect(probe.flow.nodes!.map((node) => node.id)).toEqual(["stationary"]);
});

it("deletes selected notes and their connector on a quick Backspace and restores all in one undo", async () => {
  board.document.edges = [{ id: "attached", source: "moving", target: "stationary" }];
  const before = board.document;
  await open();
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  await act(async () => {
    canvas.focus();
    probe.flow.onNodesChange!([{ type: "select", id: "stationary", selected: true }]);
  });
  const key = { key: "Backspace", code: "Backspace", bubbles: true, cancelable: true };
  await act(async () => {
    canvas.dispatchEvent(new KeyboardEvent("keydown", key));
    canvas.dispatchEvent(new KeyboardEvent("keyup", key));
  });
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual([]);
  expect(board.document.edges).toEqual([]);
  await act(async () => { pressCanvasHistory(canvas); });
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual(before.nodes);
  expect(board.document.edges).toEqual(before.edges);
});

async function openFrameMenu(label: string) {
  const trigger = host.querySelector<HTMLButtonElement>(`.frame-tools button[aria-label="${label}"]`)!;
  await act(async () => trigger.focus());
  await pressFocusedKey("ArrowDown");
  return document.getElementById(trigger.getAttribute("aria-controls")!)!;
}

async function beginFrameRename() {
  board.document.nodes.unshift({
    id: "frame", type: "artifact", width: 480, height: 320, position: { x: -40, y: -40 },
    data: {
      kind: "frame", title: "Итоги",
      frame: { background: "#364354", layout: "free", padding: 24, gap: 16, childIds: ["moving"] },
    },
  });
  const original = board.document.nodes;
  await open(false);
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  const caption = () => canvas.querySelector<HTMLElement>(".board-artifact-frame .board-frame-caption")!;
  expect(caption().closest(".board-artifact-selected")).toBeNull();
  await click(caption(), "dblclick");
  const input = canvas.querySelector<HTMLInputElement>('.board-artifact-frame input[aria-label="Название фрейма"]')!;
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Итоги");
  const edit = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { canvas, caption, input, edit, original };
}

it.each(["Enter", "blur"])("commits an inline frame rename on %s and undoes it in one step", async finish => {
  const { canvas, caption, input, edit, original } = await beginFrameRename();
  await edit("Итоги за");
  await edit("Итоги за май");
  if (finish === "Enter") await pressFocusedKey("Enter");
  else await act(async () => canvas.focus());
  expect(input.isConnected).toBe(false);
  expect(caption().textContent).toBe("Итоги за май");
  await act(async () => project.prepare());
  const [frame, ...notes] = original;
  expect(board.document.nodes).toEqual([{ ...frame, data: { ...frame.data, title: "Итоги за май" } }, ...notes]);
  await act(async () => { pressCanvasHistory(canvas); });
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual(original);
  expect(caption().textContent).toBe("Итоги");
});

it("keeps deletion and tool keys inside the frame title and discards the draft on Escape", async () => {
  const { canvas, caption, input, edit, original } = await beginFrameRename();
  await edit("Черновик");
  for (const key of ["Backspace", "Delete", "t", "s", "a", "r", "f"]) {
    const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
    expect((await pressFocusedKey(key, { code })).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(canvas.querySelector(".board-canvas[data-dragging-nodes]")).toBeNull();
  }
  await pressFocusedKey("Escape");
  expect(input.isConnected).toBe(false);
  expect(caption().textContent).toBe("Итоги");
  await act(async () => project.prepare());
  expect(board.revision).toBe(1);
  expect(board.document.nodes).toEqual(original);
});

it("changes a free frame's aspect ratio without moving or resizing the enclosed note", async () => {
  const [inside, outside] = board.document.nodes;
  board.document.nodes.unshift({
    id: "frame", type: "artifact", width: 480, height: 320, position: { x: -40, y: -40 },
    data: {
      kind: "frame", title: "Frame",
      frame: { background: "#364354", layout: "free", padding: 24, gap: 16, childIds: [] },
    },
  });
  const original = board.document.nodes;
  await open(false);
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  await click(canvas.querySelector<HTMLElement>(".board-artifact-frame")!, "click");
  expect(canvas.querySelector(".board-inspector")).toBeNull();
  const menu = await openFrameMenu("Пропорции фрейма");
  await click(menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="1:1"]')!, "click");
  await act(async () => project.prepare());
  expect(board.document.nodes[0]).toMatchObject({ width: 480, height: 480, position: { x: -40, y: -40 } });
  expect(board.document.nodes[1]).toEqual(inside);
  expect(board.document.nodes[2]).toEqual(outside);
  await act(async () => {
    canvas.focus();
    pressCanvasHistory(canvas);
  });
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual(original);
});

it.each(["left", "top"] as const)(
  "keeps both notes fixed on a frame's %s edge resize and moves them with the frame",
  async side => {
    const [linked, enclosed] = board.document.nodes;
    // The resized edge crosses the linked note. The other note stays inside by geometry alone.
    linked.position = { x: 50, y: 50 };
    enclosed.position = { x: 600, y: 110 };
    board.document.nodes.unshift({
      id: "frame", type: "artifact", width: 950, height: 405, position: { x: 30, y: 30 },
      data: {
        kind: "frame", title: "Frame",
        frame: { background: "#364354", layout: "free", padding: 24, gap: 16, childIds: [linked.id] },
      },
    });
    await open(false);
    const card = () => host.querySelector<HTMLElement>(".board-artifact-frame")!;
    await click(card(), "click");
    const edge = card().querySelector<HTMLElement>(`.board-resize-line.${side}`)!;
    await dragFrom(edge, () => {
      for (const note of [linked, enclosed]) {
        expect(probe.flow.nodes!.find(node => node.id === note.id)).toMatchObject({
          position: note.position, width: note.width, height: note.height,
        });
      }
    }, side === "left" ? "x" : "y");
    await act(async () => project.prepare());
    const [resized, ...notes] = board.document.nodes;
    expect(resized).toMatchObject(side === "left"
      ? { position: { x: 75, y: 30 }, width: 905, height: 405 }
      : { position: { x: 30, y: 75 }, width: 950, height: 360 });
    expect(resized.data.frame).toMatchObject({ childIds: [linked.id] });
    expect(notes).toEqual([linked, enclosed]);

    await dragFrom(card());
    await act(async () => project.prepare());
    const [moved, ...followers] = board.document.nodes;
    const dx = moved.position.x - resized.position.x;
    expect(dx).toBeGreaterThan(0);
    expect(moved).toEqual({ ...resized, position: { x: moved.position.x, y: resized.position.y } });
    expect(followers).toEqual([linked, enclosed].map(note => ({
      ...note, position: { x: note.position.x + dx, y: note.position.y },
    })));
  },
);

it("keeps a locked frame proportional on a side drag and hides its toolbar until release", async () => {
  board.document.nodes.push({
    id: "frame", type: "artifact", width: 400, height: 200, position: { x: 100, y: 400 },
    data: {
      kind: "frame", title: "Frame",
      frame: { background: "#364354", layout: "free", padding: 24, gap: 16, childIds: [] },
    },
  });
  await open(false);
  const card = host.querySelector<HTMLElement>(".board-artifact-frame")!;
  await click(card, "click");
  const menu = await openFrameMenu("Пропорции фрейма");
  await act(async () => menu.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await act(() => vi.advanceTimersByTimeAsync(0));
  const bar = host.querySelector(".frame-tools")!;
  const right = card.querySelector<HTMLElement>(".board-resize-line.right")!;
  await expectToolbarDuringResize(bar, check => dragFrom(right, check));
  await act(async () => project.prepare());
  const resized = board.document.nodes.find(node => node.id === "frame")!;
  expect(resized.data.frame).toMatchObject({ lockAspectRatio: true });
  expect(resized.width).toBeGreaterThan(400);
  expect(resized.width! / resized.height!).toBeCloseTo(2);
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

    expect(canvas.querySelector(".board-inspector")).toBeNull();
    const toolbar = canvas.querySelector('[aria-label="Форматирование фрейма"]')!;
    for (const action of ["Пропорции фрейма", "Фон фрейма", "Скругление углов", "Внутренний отступ", "Блоки во фрейме"])
      expect(toolbar.querySelector(`[aria-label="${action}"]`)).not.toBeNull();
    const menu = await openFrameMenu("Название фрейма");
    const name = menu.querySelector<HTMLInputElement>('input[aria-label="Название фрейма"]')!;
    await act(async () => name.focus());
    expect((await pressFocusedKey(key)).defaultPrevented).toBe(false);
    expect(frame.isConnected).toBe(true);

    await pressFocusedKey("Escape");
    await act(() => vi.advanceTimersByTimeAsync(0));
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

it("wraps the selection immediately with F and undoes the frame in a single step", async () => {
  const initialNodes = board.document.nodes;
  await open(false);
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  await act(async () => {
    probe.flow.onNodesChange!(initialNodes.map(node => ({ type: "select", id: node.id, selected: true })));
    canvas.focus();
  });
  expect((await pressFocusedKey("t", { code: "KeyT" })).defaultPrevented).toBe(true);
  expect((await pressFocusedKey("f", { code: "KeyF" })).defaultPrevented).toBe(true);
  expect(canvas.querySelector('[aria-label="Добавить текст"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(document.activeElement).toBe(canvas);
  expect(canvas.querySelector('[aria-label="Добавить фрейм"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(canvas.querySelector(".board-artifact-frame.board-artifact-selected")).not.toBeNull();
  await act(async () => project.prepare());
  expect(board.document.nodes.filter(node => node.data.kind === "frame")).toMatchObject([
    { data: { frame: { childIds: ["moving", "stationary"] } } },
  ]);
  await act(async () => { pressCanvasHistory(canvas); });
  await act(async () => project.prepare());
  expect(board.document.nodes).toEqual(initialNodes);
});

it("leaves tool keys to text editors and ignores modified, repeating and composing key presses", async () => {
  await open();
  const canvas = host.querySelector<HTMLElement>(".board-workspace")!;
  await act(async () => canvas.focus());
  for (const options of [
    { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true },
    { repeat: true }, { isComposing: true },
  ]) {
    expect((await pressFocusedKey("t", { code: "KeyT", ...options })).defaultPrevented).toBe(false);
    expect(canvas.querySelector('[aria-label="Добавить текст"]')?.getAttribute("aria-pressed")).toBe("false");
  }
  await pressFocusedKey("Enter");
  const editor = document.activeElement;
  expect(editor?.matches("[contenteditable=true]")).toBe(true);
  for (const key of ["t", "s", "a", "r", "f"]) {
    expect((await pressFocusedKey(key, { code: `Key${key.toUpperCase()}` })).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(editor);
  }
  expect(canvas.querySelector(".board-canvas[data-dragging-nodes]")).toBeNull();
  expect(probe.flow.nodes!.map(node => node.id)).toEqual(["moving", "stationary"]);
});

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
