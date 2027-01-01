// @vitest-environment jsdom
import { pressCanvasHistory } from "./helpers/canvas-history";
import { chooseSelectOption } from "./helpers/select";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps } from "@xyflow/react";
import type { Board, BoardNode } from "../src/shared/types";
import {
  CanvasWorkspaceProvider,
  useCanvasWorkspace,
  type CanvasWorkspace,
} from "../src/client/canvas-workspace";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import { DEFAULT_PRESENTATION_GRID, presentationGridLines } from "../src/shared/presentation";
import { canvasTextEditEvent } from "../src/client/board/canvas-text-edit";
import { saveAutosaveInterval } from "../src/client/autosave-preferences";
import { saveBoardViewport } from "../src/client/board/viewport";
import BoardWorkspace from "../src/client/board/BoardWorkspace";
import { findSearchMatch } from "../src/shared/workspace-search";
import { AgentWindowBridge } from "../src/client/agents/AgentWindowBridge";
import type { AgentWindow } from "../src/shared/agent-windows";
import { formatAgentObjectLink } from "../src/shared/agent-object-link";

const flow = vi.hoisted(() => ({
  board: {} as ReactFlowProps,
  deck: {} as ReactFlowProps,
  viewport: { x: 0, y: 0, zoom: 1 },
  toolZoom: 1,
  fits: [] as string[][],
  camera: undefined as Promise<boolean> | undefined,
}));
vi.mock("@xyflow/react", async (original) => {
  const actual = await original<typeof import("@xyflow/react")>();
  const controller = {
    getZoom: () => flow.toolZoom,
    getViewport: () => flow.viewport,
    setViewport: async (viewport: { x: number; y: number; zoom: number }) => {
      flow.viewport = viewport;
      return flow.camera ?? true;
    },
    fitView: async (options?: { nodes?: { id: string }[] }) => {
      flow.fits.push(options?.nodes?.map((node) => node.id) ?? []);
      return true;
    },
    fitBounds: async () => true,
    screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({
      x: (x - 500) / flow.toolZoom,
      y: y / flow.toolZoom,
    }),
  };
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      if (props.className === "presentation-readonly-flow") {
        // The link test needs the actual artifact, including its inert state.
        return props.nodes?.some((node) => node.data.kind === "markdown")
          ? createElement(actual.ReactFlow, props)
          : props.children;
      }
      if (props.nodes?.some((node) => node.id === "source")) flow.board = props;
      else flow.deck = props;
      return props.children;
    },
    useReactFlow: () => controller,
    useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
    ViewportPortal: ({ children }: { children: ReactNode }) => children,
  };
});
const response = (value: unknown) => new Response(JSON.stringify(value));
const slideNoteSide = 225;
const boardNoteSide = 137;
const note = (id: string, slideId?: string): BoardNode => ({
  id,
  slideId,
  type: "artifact",
  position: { x: 0, y: 0 },
  width: 400,
  height: 200,
  data: { kind: "note", title: id, text: "Independent context" },
});
const notify = () => {};

describe("presentation workspace routing", () => {
  let host: HTMLDivElement;
  let root: Root;
  let project: ProjectSync;
  let board: Board;
  let deck: Board;
  let writes: string[];
  let registry: CanvasWorkspace;
  let missingElementFromPoint: boolean;
  const activate = vi.fn<(kind: "board" | "presentation") => void>();
  function CaptureRegistry() {
    registry = useCanvasWorkspace()!;
    return null;
  }
  const rect = (left: number, right: number) => ({
    left,
    right,
    top: 0,
    bottom: 500,
    x: left,
    y: 0,
    width: right - left,
    height: 500,
    toJSON() {},
  });
  async function render(active: "board" | "presentation", bridge?: ReactNode) {
    const common = {
      workspaceId: "project",
      onNotify: notify,
      onOpenSource() {},
    };
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(CanvasWorkspaceProvider, {
            workspaceId: "project",
            onOpen() {},
            onTransferOpen() {},
            onNotify: notify,
            children: [
              createElement(CaptureRegistry, { key: "registry" }),
              bridge,
              createElement(BoardWorkspace, {
                ...common,
                key: "board",
                kind: "board",
                active: active === "board",
                onActivate: () => activate("board"),
              }),
              createElement(BoardWorkspace, {
                ...common,
                key: "deck",
                kind: "presentation",
                active: active === "presentation",
                onActivate: () => activate("presentation"),
              }),
            ],
          }),
        ),
      ),
    );
  }
  beforeEach(async () => {
    localStorage.clear();
    localStorage.setItem("miracle.autosave.boards", "1000");
    activate.mockClear();
    flow.viewport = { x: 0, y: 0, zoom: 1 };
    flow.toolZoom = 1;
    flow.fits = [];
    flow.camera = undefined;
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    missingElementFromPoint = !document.elementFromPoint;
    if (missingElementFromPoint)
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: () => null,
        writable: true,
      });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: {
        configurable: true,
        value: () => new DOMRect(),
      },
    });
    project = new ProjectSync();
    board = {
      id: "source-board",
      name: "Board",
      revision: 1,
      updatedAt: "",
      document: { schemaVersion: 1, nodes: [note("source")], edges: [] },
    };
    deck = {
      id: "deck",
      name: "Deck",
      revision: 1,
      updatedAt: "",
      document: {
        schemaVersion: 1,
        kind: "presentation",
        slides: [
          { id: "first", title: "First", background: "#ffffff" },
          { id: "second", title: "Second", background: "#ebddad" },
        ],
        nodes: [note("first-note", "first"), note("second-note", "second")],
        edges: [],
      },
    };
    writes = [];
    vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
      if (path === "/api/settings/presentation-grid") return response({ ...DEFAULT_PRESENTATION_GRID, columns: 5, marginX: 120 });
      const target = path === "/api/boards/deck" ? deck : board;
      if (options.method === "PATCH") {
        target.document = JSON.parse(options.body as string).document;
        target.revision++;
        writes.push(path);
      }
      if (path === "/api/boards")
        return response([board, { ...deck, kind: "presentation" }]);
      if (path === "/api/boards?kind=presentation")
        return response([{ ...deck, kind: "presentation" }]);
      return response(target);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await render("board");
    const [source, target] = host.querySelectorAll(".board-canvas");
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(rect(0, 400));
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(rect(500, 1000));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (missingElementFromPoint)
      Reflect.deleteProperty(document, "elementFromPoint");
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  });

  const moveSource = (x: number, y: number, dragging: boolean) => {
    window.dispatchEvent(
      new MouseEvent(dragging ? "mousemove" : "mouseup", {
        clientX: x,
        clientY: y,
      }),
    );
    flow.board.onNodesChange!([
      { type: "position", id: "source", position: { x, y }, dragging },
    ]);
  };
  it("fits a newly loaded board once its previously hidden canvas has usable dimensions", async () => {
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: () => void) {}
        observe(element: Element) {
          observers.set(element, this.callback);
        }
        unobserve(element: Element) {
          observers.delete(element);
        }
        disconnect() {}
      },
    );
    await act(async () => root.unmount());
    root = createRoot(host);
    await render("board");
    const canvas = host.querySelector<HTMLElement>(
      ".board-workspace:not(.presentation-workspace) .board-canvas",
    )!;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(flow.fits).toEqual([]);
    Object.defineProperties(canvas, {
      clientWidth: { value: 800 },
      clientHeight: { value: 600 },
    });
    const resized = observers.get(canvas);
    expect(resized).toBeDefined();
    await act(async () => {
      resized!();
      resized!();
    });
    expect(flow.fits).toEqual([[]]);
  });
  const boardTool = (name: string) =>
    host.querySelector<HTMLButtonElement>(
      `.board-workspace:not(.presentation-workspace) button[aria-label="${name}"]`,
    )!;
  function applyHistory(panel: HTMLElement, redo = false) {
    expect(pressCanvasHistory(panel, redo).defaultPrevented).toBe(true);
  }
  const pointer = (target: EventTarget, type: string, x: number, y: number, shiftKey = false) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: 0,
        shiftKey,
        clientX: x,
        clientY: y,
      }),
    );
  const pointerClick = (target: Element, x = 0, y = 0) =>
    target.dispatchEvent(new MouseEvent("click", {
      bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y,
    }));
  const placeAt = (target: Element, x: number, y: number) => {
    pointer(target, "pointerdown", x, y);
    pointer(target, "pointerup", x, y);
    pointerClick(target, x, y);
  };

  const toolboxTools = [
    { label: "Markdown", kind: "markdown", width: 360, height: 260 },
    { label: "График функций", kind: "function-plot", width: 440, height: 280 },
  ] as const;

  async function placementTool(label: string) {
    if (!toolboxTools.some(tool => tool.label === label)) return boardTool(label);
    await act(async () => placeAt(boardTool("Ящик с инструментами"), 170, 450));
    const items = document.querySelectorAll<HTMLElement>('.board-toolbox [role="menuitem"]');
    const option = Array.from(items).find(item => item.textContent?.trim() === label);
    expect(option).toBeDefined();
    return option!;
  }

  it.each(["board", "presentation"] as const)(
    "groups blocks, resizes in one undo step and ungroups in %s",
    async kind => {
      const isSlide = kind === "presentation";
      const target = isSlide ? deck : board;
      const first = target.document.nodes[0];
      target.document.nodes.push({
        ...note("peer", first.slideId), position: { x: 600, y: 0 },
      });
      await act(async () => root.render(null));
      await render(kind);
      const current = () => isSlide ? flow.deck : flow.board;
      const panel = host.querySelector<HTMLElement>(isSlide
        ? ".presentation-workspace"
        : ".board-workspace:not(.presentation-workspace)")!;
      const select = (...ids: string[]) => act(async () =>
        current().onNodesChange!(ids.map(id => ({ type: "select", id, selected: true }))));
      await select(first.id, "peer");
      await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="Сгруппировать"]')!.click());
      await act(async () => project.prepare());
      expect(target.document.nodes[0].groupId).toBeTruthy();
      expect(target.document.nodes.at(-1)?.groupId).toBe(target.document.nodes[0].groupId);
      await act(async () => current().onNodesChange!([{ type: "select", id: "peer", selected: false }]));
      expect(current().nodes!.some(node => node.selected)).toBe(false);
      await select(first.id);
      expect(current().nodes!.filter(node => node.selected)).toHaveLength(2);
      const grip = panel.querySelector<HTMLElement>('[aria-label="Изменить размер выделения справа снизу"]')!;
      grip.setPointerCapture = vi.fn();
      await act(async () => pointer(grip, "pointerdown", 1000, 200));
      await act(async () => pointer(grip, "pointermove", 500, 100));
      expect(current().nodes![0].width).toBe(200);
      await act(async () => pointer(grip, "pointerup", 500, 100));
      expect(current().nodes![1].position.x).toBe(300);
      expect(current().nodes![1].height).toBe(100);
      await act(async () => applyHistory(panel));
      expect(current().nodes![0].width).toBe(400);
      expect(current().nodes![1].position.x).toBe(600);
      await act(async () => panel.dispatchEvent(new KeyboardEvent("keydown", {
        key: "П", code: "KeyG", metaKey: true, shiftKey: true, bubbles: true,
      })));
      await act(async () => project.prepare());
      expect(target.document.nodes.some(node => node.groupId)).toBe(false);
    },
  );

  it.each([
    {
      label: "Добавить текст",
      kind: "text",
      width: 360,
      height: 120,
      x: 350,
      boardKind: "board",
      centerX: -150,
    },
    {
      label: "Добавить таблицу",
      kind: "table",
      width: 482,
      height: 93,
      x: 350,
      boardKind: "board",
      centerX: -150,
    },
    {
      label: "Добавить таблицу",
      kind: "table",
      width: 480,
      height: 115,
      x: 750,
      boardKind: "presentation",
      centerX: 250,
    },
    {
      label: "Добавить заметку",
      kind: "note",
      width: boardNoteSide,
      height: boardNoteSide,
      x: 350,
      boardKind: "board",
      centerX: -150,
    },
    {
      label: "Добавить заметку",
      kind: "note",
      width: slideNoteSide,
      height: slideNoteSide,
      x: 750,
      boardKind: "presentation",
      centerX: 250,
    },
    ...toolboxTools.flatMap(tool => [
      { ...tool, x: 350, boardKind: "board", centerX: -150 },
      { ...tool, x: 750, boardKind: "presentation", centerX: 250 },
    ]),
  ])(
    "drags the $kind tool once into the $boardKind canvas at the release point",
    async ({ label, kind, width, height, x, boardKind, centerX }) => {
      const tool = await placementTool(label);
      const target = boardKind === "board" ? board : deck;
      const source = boardKind === "board" ? deck : board;
      const originalIds = new Set(target.document.nodes.map((node) => node.id));
      const targetCanvas =
        host.querySelectorAll(".board-canvas")[boardKind === "board" ? 0 : 1];
      const targetPane = targetCanvas.closest(".board-workspace");
      const hit = vi
        .spyOn(document, "elementFromPoint")
        .mockReturnValue(targetCanvas);
      // Keep these release coordinates outside the existing note's snap radius.
      const previewY = 290, releaseY = 280;
      try {
        await act(async () => {
          pointer(tool, "pointerdown", 170, 450);
          pointer(window, "pointermove", x, previewY);
        });
        const preview = document.body.querySelector<HTMLElement>(
          ".canvas-tool-preview",
        );
        expect(preview).not.toBeNull();
        expect(document.querySelector(".board-toolbox")).toBeNull();
        expect(preview?.style.left).toBe(`${x}px`);
        expect(preview?.style.top).toBe(`${previewY}px`);
        expect(preview?.style.width).toBe(`${width}px`);
        expect(preview?.style.height).toBe(`${height}px`);
        if (kind === "note") {
          const note = preview!.querySelector(".board-note-text")!;
          expect(note.textContent).toBe("");
          expect(note.querySelector("[contenteditable=true]")).toBeNull();
        }
        expect(
          preview?.querySelector(`.board-artifact-${kind}`),
        ).not.toBeNull();
        if (kind === "table") {
          expect(preview!.querySelector("header")).toBeNull();
          expect(preview!.querySelector("th")).toBeNull();
          expect(preview!.querySelectorAll("tr")).toHaveLength(3);
          expect(preview!.querySelectorAll("td")).toHaveLength(9);
          expect(preview!.querySelector("table")?.textContent).toBe("");
        }
        expect(writes).toEqual([]);
        await act(async () => {
          pointer(window, "pointerup", x, releaseY);
          pointerClick(tool);
        });
        expect(document.body.querySelector(".canvas-tool-preview")).toBeNull();
        expect(document.activeElement?.closest(".board-workspace")).toBe(
          targetPane,
        );
        expect(activate).toHaveBeenLastCalledWith(boardKind);
        await act(async () => vi.advanceTimersByTimeAsync(1200));
        expect(writes).toEqual([`/api/boards/${target.id}`]);
        const added = target.document.nodes.filter(
          (node) => !originalIds.has(node.id),
        );
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({
          width,
          height,
          position: { x: centerX - width / 2, y: releaseY - height / 2 },
          data: { kind },
        });
        if (kind === "table") {
          expect(added[0].data.title).toBe("");
          expect(added[0].data.visualTable?.headerRow).toBe(false);
          expect(added[0].data.visualTable?.columns.map(column => column.type))
            .toEqual(["text", "text", "text"]);
        }
        expect(added[0].slideId).toBe(
          boardKind === "presentation" ? "first" : undefined,
        );
        expect(source.document.nodes.map((node) => node.id)).toEqual(
          boardKind === "board" ? ["first-note", "second-note"] : ["source"],
        );
        if (kind === "note") {
          expect(added[0].data.text).toBe("");
          expect(document.activeElement).toBe(targetPane);
          if (boardKind === "presentation") await render("presentation");
          await act(async () => {
            document.activeElement!.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "z",
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
            await vi.advanceTimersByTimeAsync(1200);
          });
          expect(deck.document.nodes.map((node) => node.id)).toEqual([
            "first-note",
            "second-note",
          ]);
          expect(board.document.nodes.map((node) => node.id)).toEqual([
            "source",
          ]);
          expect(writes).toEqual([`/api/boards/${target.id}`, `/api/boards/${target.id}`]);
        }
      } finally {
        hit.mockRestore();
      }
    },
  );

  it.each([
    ["Добавить фрейм", "frame", 640, 360],
    ["Добавить заметку", "note", boardNoteSide, boardNoteSide],
    ["Markdown", "markdown", 360, 260],
    ["Добавить таблицу", "table", 482, 93],
    ["Добавить фигуру", "shape", 240, 120],
  ] as const)("snaps the %s preview and its release to the same visible edges", async (label, kind, width, height) => {
    const tool = await placementTool(label);
    const canvas = host.querySelector(".board-canvas")!;
    // Keep the pointer inside the source pane even for a compact preview.
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(rect(0, 500));
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    const x = 500 - width / 2, y = 100 + height / 2;
    await act(async () => {
      pointer(tool, "pointerdown", 170, 450);
      pointer(window, "pointermove", x + 3, y + 1);
    });
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect([preview.style.left, preview.style.top]).toEqual([`${x}px`, `${y}px`]);
    expect(canvas.querySelectorAll(".board-alignment-guides line")).toHaveLength(2);
    expect(flow.board.nodes).toHaveLength(1);
    await act(async () => pointer(window, "pointerup", x + 4, y - 2));
    expect(canvas.querySelector(".board-alignment-guides")).toBeNull();
    expect(flow.board.nodes?.find(node => node.data.kind === kind && node.id !== "source")?.position)
      .toEqual({ x: -width, y: 100 });
  });

  it("uses the measured text size in another pane and clears its guides on leaving or cancellation", async () => {
    const tool = boardTool("Добавить текст");
    const [board, slide] = host.querySelectorAll(".board-canvas");
    const hit = vi.spyOn(document, "elementFromPoint").mockReturnValue(slide);
    const bounds = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("board-text-content") ? new DOMRect(0, 0, 104, 46) : bounds.call(this);
    });
    await act(async () => {
      pointer(tool, "pointerdown", 170, 450);
      pointer(window, "pointermove", 555, 126);
    });
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect([preview.style.left, preview.style.top, preview.style.width, preview.style.height])
      .toEqual(["552px", "123px", "104px", "46px"]);
    expect(slide.querySelector(".board-alignment-guides")).not.toBeNull();
    expect(board.querySelector(".board-alignment-guides")).toBeNull();
    hit.mockReturnValue(tool);
    await act(async () => pointer(window, "pointermove", 170, 450));
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
    hit.mockReturnValue(slide);
    await act(async () => pointer(window, "pointermove", 555, 126));
    expect(slide.querySelector(".board-alignment-guides")).not.toBeNull();
    await act(async () => pointer(window, "pointercancel", 555, 126));
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(flow.deck.nodes).toHaveLength(1);
    await act(async () => {
      pointer(tool, "pointerdown", 170, 450);
      pointer(window, "pointermove", 555, 126);
      pointer(window, "pointerup", 555, 126);
    });
    expect(flow.deck.nodes?.find(node => node.data.kind === "text")).toMatchObject({
      position: { x: 0, y: 100 }, width: 104, height: 46,
    });
  });

  it("keeps a new block inside slide margins when Alt disables snapping at drop", async () => {
    deck.document.slides![0].grid = { ...DEFAULT_PRESENTATION_GRID };
    await act(async () => root.render(null));
    await render("board");
    const slide = host.querySelectorAll(".board-canvas")[1];
    vi.spyOn(slide, "getBoundingClientRect").mockReturnValue(rect(500, 1000));
    vi.spyOn(document, "elementFromPoint").mockReturnValue(slide);
    const tool = boardTool("Добавить заметку");
    const drag = (type: string) => window.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, isPrimary: true,
      button: 0, clientX: 550, clientY: 252, altKey: true,
    }));
    await act(async () => {
      pointer(tool, "pointerdown", 170, 450);
      drag("pointermove");
    });
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect([preview.style.left, preview.style.top]).toEqual([`${500 + 80 + slideNoteSide / 2}px`, "252px"]);
    expect(slide.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => drag("pointerup"));
    expect(flow.deck.nodes?.find(node => node.id !== "first-note")?.position).toEqual({ x: 80, y: 252 - slideNoteSide / 2 });
  });

  it("uses a six screen-pixel snap radius and releases the preview when Alt is pressed", async () => {
    flow.toolZoom = 2;
    const half = boardNoteSide * flow.toolZoom / 2;
    const x = 500 - half, y = half;
    const tool = boardTool("Добавить заметку");
    const canvas = host.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => {
      pointer(tool, "pointerdown", 170, 450);
      pointer(window, "pointermove", x + 8, y + 8);
    });
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect([preview.style.left, preview.style.top]).toEqual([`${x + 8}px`, `${y + 8}px`]);
    await act(async () => pointer(window, "pointermove", x + 5, y + 5));
    expect([preview.style.left, preview.style.top]).toEqual([`${x}px`, `${y}px`]);
    expect(canvas.querySelector(".board-alignment-guides")).not.toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true })); });
    expect([preview.style.left, preview.style.top]).toEqual([`${x + 5}px`, `${y + 5}px`]);
    expect(canvas.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" })); });
    expect([preview.style.left, preview.style.top]).toEqual([`${x}px`, `${y}px`]);
    await act(async () => pointer(window, "pointerup", x + 5, y + 5));
    expect(flow.board.nodes?.find(node => node.id !== "source")?.position).toEqual({ x: -boardNoteSide, y: 0 });
  });

  it.each(["outside", "toolbar", "escape", "escape before a delayed release"])(
    "discards the tool preview without insertion on %s",
    async (reason) => {
      const tool = boardTool("Добавить текст");
      const x = reason === "outside" ? 450 : reason === "toolbar" ? 300 : 750;
      const hit = vi
        .spyOn(document, "elementFromPoint")
        .mockReturnValue(
          reason === "toolbar"
            ? tool
            : host.querySelectorAll(".board-canvas")[1],
        );
      try {
        await act(async () => {
          pointer(tool, "pointerdown", 170, 450);
          pointer(window, "pointermove", x, 225);
        });
        expect(
          document.body.querySelector(".canvas-tool-preview"),
        ).not.toBeNull();
        await act(async () => {
          if (reason.startsWith("escape")) {
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
            );
            if (reason === "escape before a delayed release")
              await vi.advanceTimersByTimeAsync(500);
          }
          pointer(window, "pointerup", x, 225);
          pointerClick(tool);
        });
        expect(document.body.querySelector(".canvas-tool-preview")).toBeNull();
        await act(async () => vi.advanceTimersByTimeAsync(1200));
        expect(writes).toEqual([]);
        expect(board.document.nodes.map((node) => node.id)).toEqual(["source"]);
        expect(deck.document.nodes.map((node) => node.id)).toEqual([
          "first-note",
          "second-note",
        ]);
      } finally {
        hit.mockRestore();
      }
    },
  );

  const toolKeys = [
    { key: "t", russian: "е", label: "Добавить текст", kind: "text" },
    { key: "s", russian: "ы", label: "Добавить заметку", kind: "note" },
    { key: "a", russian: "ф", label: "Добавить фигуру", kind: "connector" },
    { key: "r", russian: "к", label: "Добавить фигуру", kind: "rectangle" },
    { key: "f", russian: "а", label: "Добавить фрейм", kind: "frame" },
  ] as const;

  async function pressToolKey(target: HTMLElement, key: string, code: string) {
    const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true });
    await act(async () => target.dispatchEvent(event));
    await act(async () => target.dispatchEvent(new KeyboardEvent("keyup", { key, code, bubbles: true })));
    return event.defaultPrevented;
  }

  it.each(toolKeys)("picks up $kind with $key and places it on the next board click", async ({ key, label, kind }) => {
    const canvas = host.querySelector(".board-canvas")!;
    const workspace = canvas.closest<HTMLElement>(".board-workspace")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => workspace.focus());
    expect(await pressToolKey(workspace, key, `Key${key.toUpperCase()}`)).toBe(true);
    expect(boardTool(label).getAttribute("aria-pressed")).toBe("true");
    if (kind === "connector" || kind === "rectangle") expect(boardTool(label).dataset.tool).toBe(kind);
    expect(flow.board.nodes).toHaveLength(1);
    expect(flow.board.edges).toHaveLength(0);
    await act(async () => placeAt(canvas, 185, 295));
    expect(boardTool(label).getAttribute("aria-pressed")).toBe("false");
    await act(async () => project.prepare());
    expect(writes).toEqual(["/api/boards/source-board"]);
    const inserted = board.document.nodes.filter(node => node.id !== "source");
    if (kind === "connector") {
      expect(inserted).toHaveLength(0);
      expect(board.document.edges).toMatchObject([{ appearance: { endArrow: true } }]);
    } else {
      if (kind === "frame") expect(inserted[0]).toMatchObject({ width: 640, height: 360 });
      expect(inserted).toMatchObject([{ data: kind === "rectangle"
        ? { kind: "shape", shape: { type: "rectangle" } }
        : { kind } }]);
      expect(board.document.edges).toHaveLength(0);
    }
  });

  it("switches the preview at a stationary pointer and keeps a started stroke on its tool", async () => {
    const canvas = host.querySelector(".board-canvas")!;
    const workspace = canvas.closest<HTMLElement>(".board-workspace")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => pointer(window, "pointermove", 240, 315));
    expect(await pressToolKey(workspace, "е", "")).toBe(true);
    expect(document.querySelector(".canvas-tool-preview .board-artifact-text")).not.toBeNull();
    expect(await pressToolKey(workspace, "r", "KeyR")).toBe(true);
    expect(document.querySelector(".canvas-tool-preview .board-shape-rectangle")).not.toBeNull();
    expect(document.querySelectorAll(".canvas-tool-preview")).toHaveLength(1);
    await act(async () => pointer(canvas, "pointerdown", 240, 315));
    expect(await pressToolKey(workspace, "a", "KeyA")).toBe(false);
    expect(boardTool("Добавить фигуру").dataset.tool).toBe("rectangle");
    await act(async () => pointer(window, "pointerup", 390, 410));
    expect(flow.board.nodes?.at(-1)?.data.shape).toMatchObject({ type: "rectangle" });
    expect(flow.board.edges).toHaveLength(0);
  });

  it("uses physical tool keys on a Russian layout and cancels placement with Escape on the active slide", async () => {
    await render("presentation");
    const workspace = host.querySelector<HTMLElement>(".presentation-workspace")!;
    const canvas = workspace.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => workspace.focus());
    for (const { key, russian, label, kind } of toolKeys) {
      expect(await pressToolKey(workspace, russian, `Key${key.toUpperCase()}`)).toBe(true);
      const tool = workspace.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
      expect(tool.getAttribute("aria-pressed")).toBe("true");
      if (kind === "connector" || kind === "rectangle") expect(tool.dataset.tool).toBe(kind);
      expect(boardTool(label).getAttribute("aria-pressed")).toBe("false");
      await act(async () => pointer(window, "pointermove", 750, 250));
      expect(canvas.hasAttribute("data-placing-tool")).toBe(true);
      expect(await pressToolKey(workspace, "Escape", "Escape")).toBe(true);
      expect(tool.getAttribute("aria-pressed")).toBe("false");
      expect(canvas.hasAttribute("data-placing-tool")).toBe(false);
      expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    }
    await act(async () => placeAt(canvas, 750, 250));
    await act(async () => project.prepare());
    expect(writes).toEqual([]);
  });

  it("picks up a tool below the drag threshold and consumes the next canvas click exactly once", async () => {
    const tool = boardTool("Добавить текст");
    const canvas = host.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => {
      pointer(tool, "pointerdown", 170, 450);
      pointer(window, "pointermove", 173, 452);
      pointer(window, "pointerup", 173, 452);
      pointerClick(tool);
    });
    expect(document.body.querySelector(".canvas-tool-preview")).toBeNull();
    expect(flow.board.nodes).toHaveLength(1);
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    await act(async () => pointer(window, "pointermove", 188, 220));
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect([preview.style.left, preview.style.top]).toEqual(["188px", "220px"]);
    expect(flow.board.nodes).toHaveLength(1);
    // The toolbar is also inside the canvas. Observe only placement events.
    const underlying = vi.fn();
    canvas.addEventListener("pointerdown", underlying);
    canvas.addEventListener("click", underlying);
    await act(async () => placeAt(canvas, 188, 220));
    expect(underlying).not.toHaveBeenCalled();
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    await act(async () => placeAt(canvas, 231, 357));
    expect(underlying).toHaveBeenCalledTimes(2);
    expect(
      flow.board.nodes?.filter((node) => node.data.kind === "text"),
    ).toHaveLength(1);
    expect(
      host.querySelector('[aria-label="Добавить в презентацию"]'),
    ).toBeNull();
  });

  it.each(toolboxTools)("picks $label from the toolbox and places one block on the next canvas click", async ({ label, kind, width, height }) => {
    const toolbox = boardTool("Ящик с инструментами");
    const option = await placementTool(label);
    const canvas = host.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => placeAt(option, 170, 380));
    expect(toolbox.getAttribute("aria-expanded")).toBe("false");
    expect(toolbox.getAttribute("aria-pressed")).toBe("true");
    expect(flow.board.nodes).toHaveLength(1);
    await act(async () => placeAt(canvas, 240, 275));
    expect(toolbox.getAttribute("aria-pressed")).toBe("false");
    expect(flow.board.nodes?.filter(node => node.data.kind === kind)).toMatchObject([
      { position: { x: -260 - width / 2, y: 275 - height / 2 }, width, height },
    ]);
  });

  it("cancels a picked table on Escape without changing either document", async () => {
    const tool = boardTool("Добавить таблицу");
    const slide = host.querySelectorAll(".board-canvas")[1];
    vi.spyOn(document, "elementFromPoint").mockReturnValue(slide);
    await act(async () => placeAt(tool, 170, 450));
    await act(async () => pointer(window, "pointermove", 791, 245));
    expect(document.querySelector(".canvas-tool-preview .board-table-tool-preview")).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      placeAt(slide, 791, 245);
    });
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(tool.getAttribute("aria-pressed")).toBe("false");
    expect(flow.deck.nodes).toHaveLength(1);
    expect(flow.board.nodes).toHaveLength(1);
    expect(writes).toEqual([]);
  });

  it("drags a rectangle directly from the shape trigger while focus changes", async () => {
    const trigger = boardTool("Добавить фигуру");
    const focused = boardTool("Добавить текст");
    const targetCanvas = host.querySelectorAll(".board-canvas")[1];
    vi.spyOn(document, "elementFromPoint").mockReturnValue(targetCanvas);
    await act(async () => {
      focused.focus();
      pointer(trigger, "pointerdown", 170, 450);
      focused.blur();
      pointer(window, "pointermove", 750, 225);
    });
    expect(
      document.body.querySelector(".canvas-tool-preview .board-artifact-shape"),
    ).not.toBeNull();
    expect(document.body.querySelector(".shape-picker-menu")).toBeNull();
    await act(async () => {
      pointer(window, "pointerup", 750, 220);
      pointerClick(trigger);
    });
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(writes).toEqual(["/api/boards/deck"]);
    expect(
      deck.document.nodes.filter((node) => node.data.kind === "shape"),
    ).toEqual([
      expect.objectContaining({
        slideId: "first",
        position: { x: 130, y: 160 },
        data: expect.objectContaining({
          shape: { type: "rounded-rectangle", fill: "#b9b9b9", stroke: "#a6a6a6", strokeWidth: 1, fontFamily: "sans", fontSize: 16 },
        }),
      }),
    ]);
  });

  it("creates selected, editable connectors from the shape menu on both canvases", async () => {
    const trigger = boardTool("Выбрать фигуру");
    const targetCanvas = host.querySelectorAll(".board-canvas")[1];
    vi.spyOn(document, "elementFromPoint").mockReturnValue(targetCanvas);
    const openArrow = async () => {
      await act(async () => trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ));
      expect(document.querySelector('[aria-label="Фигурная стрелка"]')).not.toBeNull();
      return document.querySelector<HTMLElement>('[role="menuitem"][aria-label="Стрелка"]')!;
    };
    const dragged = await openArrow();
    await act(async () => {
      pointer(dragged, "pointerdown", 170, 380);
      pointer(window, "pointermove", 800, 240);
    });
    expect(document.querySelector(".canvas-tool-preview .board-line-arrow-end")).not.toBeNull();
    await act(async () => pointer(window, "pointerup", 800, 240));
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(deck.document.edges).toMatchObject([{
      slideId: "first", sourcePoint: { y: 240 }, targetPoint: { y: 240 },
      appearance: { endArrow: true },
    }]);
    expect(flow.deck.edges?.[0]).toMatchObject({ selected: true, type: "board" });
    const clicked = await openArrow();
    await act(async () => clicked.click());
    expect(flow.board.edges?.[0]).toMatchObject({
      selected: true, type: "board", data: { editable: true },
    });
    await act(async () => project.prepare());
    expect(board.document.edges).toHaveLength(1);
    expect(board.document.nodes.some((node) => node.data.kind === "shape")).toBe(false);
    expect(deck.document.nodes.some((node) => node.data.kind === "shape")).toBe(false);
  });

  it("can undo converting a filled arrow to a connector in a single step", async () => {
    const trigger = boardTool("Выбрать фигуру");
    const panel = trigger.closest<HTMLElement>(".board-workspace")!;
    await act(async () => trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ));
    const filled = document.querySelector<HTMLElement>('[role="menuitem"][aria-label="Фигурная стрелка"]')!;
    await act(async () => filled.click());
    const shape = flow.board.nodes?.find((node) => node.data.kind === "shape")!;
    expect(shape.data.shape).toEqual({ type: "arrow", fill: "#b9b9b9", stroke: "#a6a6a6", strokeWidth: 1, fontFamily: "sans", fontSize: 16 });
    await act(async () => boardTool("Свойства").click());
    const convert = panel.querySelector<HTMLButtonElement>(".shape-convert-connector button")!;
    await act(async () => convert.click());
    expect(flow.board.nodes?.some((node) => node.id === shape.id)).toBe(false);
    expect(flow.board.edges?.[0]).toMatchObject({ type: "board", selected: true });
    await act(async () => applyHistory(panel));
    expect(flow.board.edges).toHaveLength(0);
    expect(flow.board.nodes?.find((node) => node.id === shape.id)?.data).toEqual(shape.data);
  });

  async function pickShape(label: string) {
    const trigger = boardTool("Выбрать фигуру");
    await act(async () => placeAt(trigger, 170, 450));
    const option = document.querySelector<HTMLElement>(
      `[role="menuitem"][aria-label="${label}"]`,
    )!;
    expect(option).not.toBeNull();
    await act(async () => placeAt(option, 170, 380));
  }

  it("drags an ellipse from the picker or places a standard one with a single canvas click", async () => {
    const trigger = boardTool("Выбрать фигуру");
    const targetCanvas = host.querySelectorAll(".board-canvas")[1];
    const hit = vi.spyOn(document, "elementFromPoint").mockReturnValue(targetCanvas);
    await act(async () =>
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    const ellipse = document.body.querySelector<HTMLElement>(
      '[role="menuitem"][aria-label="Эллипс"]',
    )!;
    expect(ellipse).not.toBeNull();
    await act(async () => {
      ellipse.focus();
      pointer(ellipse, "pointerdown", 170, 380);
      pointer(window, "pointermove", 770, 245);
    });
    expect(document.body.querySelector(".shape-picker-menu")).toBeNull();
    expect(
      document.body.querySelector(".canvas-tool-preview .board-shape-ellipse"),
    ).not.toBeNull();
    await act(async () => pointer(window, "pointerup", 770, 245));
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(writes).toEqual(["/api/boards/deck"]);
    expect(
      deck.document.nodes.filter((node) => node.data.kind === "shape"),
    ).toEqual([
      expect.objectContaining({
        slideId: "first",
        position: { x: 180, y: 155 },
        width: 180,
        height: 180,
        data: expect.objectContaining({
          shape: { type: "ellipse", fill: "#b9b9b9", stroke: "#a6a6a6", strokeWidth: 1, fontFamily: "sans", fontSize: 16 },
        }),
      }),
    ]);

    await pickShape("Эллипс");
    expect(flow.board.nodes).toHaveLength(1);
    const canvas = host.querySelector(".board-canvas")!;
    hit.mockReturnValue(canvas);
    await act(async () => pointer(window, "pointermove", 240, 315));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(boardTool("Добавить фигуру").getAttribute("data-tool")).toBe("ellipse");
    expect(canvas.hasAttribute("data-placing-tool")).toBe(true);
    expect(document.querySelector('.canvas-tool-preview[data-shape-preview="place"] .board-shape-ellipse')).not.toBeNull();
    await act(async () => pointer(canvas, "pointerdown", 240, 315));
    expect(document.querySelector(".shape-picker-menu")).toBeNull();
    await act(async () => {
      pointer(canvas, "pointerup", 240, 315);
      pointerClick(canvas, 240, 315);
    });
    expect(flow.board.nodes?.filter((node) => node.data.kind === "shape")).toMatchObject([
      {
        position: { x: -350, y: 225 }, width: 180, height: 180,
        selected: true, data: { shape: { type: "ellipse" } },
      },
    ]);
  });

  it.each([
    { destination: "board", offset: 0, zoom: 2 },
    { destination: "presentation", offset: 500, zoom: 1 },
  ])("draws a rectangle backwards in the $destination pane from the board palette", async ({ destination, offset, zoom }) => {
    flow.toolZoom = zoom;
    const slide = destination === "presentation";
    const canvas = host.querySelectorAll(".board-canvas")[slide ? 1 : 0];
    const shapes = () => (slide ? flow.deck : flow.board).nodes!.filter((node) => node.data.kind === "shape");
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await pickShape("Прямоугольник");
    await act(async () => pointer(window, "pointermove", offset + 360, 430));
    expect(document.querySelector(".shape-picker-menu")).toBeNull();
    expect(canvas.hasAttribute("data-placing-tool")).toBe(true);
    expect(document.querySelector('.canvas-tool-preview[data-shape-preview="place"] .board-shape-rectangle')).not.toBeNull();

    const underlying = vi.fn();
    canvas.addEventListener("pointerdown", underlying);
    canvas.addEventListener("click", underlying);
    await act(async () => pointer(canvas, "pointerdown", offset + 360, 430));
    expect(document.querySelector(".shape-picker-menu")).toBeNull();
    await act(async () => pointer(window, "pointermove", offset + 160, 278));
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect(preview.dataset.shapePreview).toBe("draw");
    expect(preview.querySelector(".board-shape-rectangle")).not.toBeNull();
    expect([preview.style.left, preview.style.top, preview.style.width, preview.style.height])
      .toEqual([`${offset + 260}px`, "354px", `${200 / zoom}px`, `${152 / zoom}px`]);
    expect(shapes()).toHaveLength(0);

    // The final point can differ from the last pointermove; no click is required.
    await act(async () => pointer(canvas, "pointerup", offset + 130, 256));
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(canvas.hasAttribute("data-placing-tool")).toBe(false);
    const drawn = {
      position: { x: (offset + 130 - 500) / zoom, y: 256 / zoom },
      width: 230 / zoom, height: 174 / zoom,
      data: { shape: { type: "rectangle" } },
    };
    expect(shapes()).toMatchObject([{ ...drawn, selected: true }]);
    expect(activate).toHaveBeenLastCalledWith(destination);
    await act(async () => pointerClick(canvas, offset + 130, 256));
    expect(underlying).not.toHaveBeenCalled();
    await act(async () => project.prepare());
    const target = slide ? deck : board;
    expect(writes).toEqual([`/api/boards/${target.id}`]);
    const saved = target.document.nodes.filter((node) => node.data.kind === "shape");
    expect(saved).toMatchObject([drawn]);
    expect(saved[0].slideId).toBe(slide ? "first" : undefined);
  });

  it.each([
    { destination: "board", via: "F", zoom: 2, shift: false },
    { destination: "presentation", via: "button", zoom: 1, shift: false },
    { destination: "board", via: "button", zoom: 1, shift: true },
  ] as const)("draws a frame backwards on $destination via $via (Shift=$shift)", async ({ destination, via, zoom, shift }) => {
    flow.toolZoom = zoom;
    const slide = destination === "presentation";
    if (slide) await render("presentation");
    const offset = slide ? 500 : 0;
    const canvas = host.querySelectorAll(".board-canvas")[slide ? 1 : 0];
    const panel = canvas.closest<HTMLElement>(".board-workspace")!;
    const button = panel.querySelector<HTMLButtonElement>('[aria-label="Добавить фрейм"]')!;
    const frames = () => (slide ? flow.deck : flow.board).nodes!.filter(node => node.data.kind === "frame");
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    if (via === "F") {
      await act(async () => panel.focus());
      expect(await pressToolKey(panel, "f", "KeyF")).toBe(true);
    } else {
      await act(async () => placeAt(button, offset + 170, 450));
    }
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await act(async () => pointer(canvas, "pointerdown", offset + 360, 430));
    await act(async () => pointer(window, "pointermove", offset + 160, 278));
    const preview = document.querySelector(".canvas-tool-preview .board-artifact-frame")!
      .closest<HTMLElement>(".canvas-tool-preview")!;
    expect([preview.style.left, preview.style.top, preview.style.width, preview.style.height])
      .toEqual([`${offset + 260}px`, "354px", `${200 / zoom}px`, `${152 / zoom}px`]);
    if (shift) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true }));
      });
      expect([preview.style.left, preview.style.top, preview.style.width, preview.style.height])
        .toEqual(["260px", "330px", "200px", "200px"]);
    }
    expect(frames()).toHaveLength(0);
    await act(async () => pointer(canvas, "pointerup", offset + 160, 278, shift));
    const drawn = {
      position: { x: (offset + 160 - 500) / zoom, y: (shift ? 230 : 278) / zoom },
      width: 200 / zoom, height: (shift ? 200 : 152) / zoom,
      data: { kind: "frame", frame: { childIds: [] } },
    };
    expect(frames()).toMatchObject([{ ...drawn, selected: true }]);
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(button.getAttribute("aria-pressed")).toBe("false");
    await act(async () => pointerClick(canvas, offset + 160, 278));
    await act(async () => project.prepare());
    const target = slide ? deck : board;
    expect(writes).toEqual([`/api/boards/${target.id}`]);
    const saved = target.document.nodes.filter(node => node.data.kind === "frame");
    expect(saved).toMatchObject([drawn]);
    expect(saved[0].slideId).toBe(slide ? "first" : undefined);
  });

  it("cancels a slide frame drawn with F before the trailing pointerup and click", async () => {
    await render("presentation");
    const panel = host.querySelector<HTMLElement>(".presentation-workspace")!;
    const canvas = panel.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => panel.focus());
    expect(await pressToolKey(panel, "f", "KeyF")).toBe(true);
    await act(async () => pointer(canvas, "pointerdown", 600, 240));
    await act(async () => pointer(window, "pointermove", 850, 420));
    expect(document.querySelector(".canvas-tool-preview .board-artifact-frame")).not.toBeNull();
    expect(await pressToolKey(panel, "Escape", "Escape")).toBe(true);
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(canvas.hasAttribute("data-placing-tool")).toBe(false);
    await act(async () => {
      pointer(canvas, "pointerup", 850, 420);
      pointerClick(canvas, 850, 420);
    });
    await act(async () => project.prepare());
    expect(flow.deck.nodes!.some(node => node.data.kind === "frame")).toBe(false);
    expect(writes).toEqual([]);
  });

  it("snaps a drawn corner in the receiving pane without moving the starting corner", async () => {
    const [source, slide] = host.querySelectorAll(".board-canvas");
    vi.spyOn(document, "elementFromPoint").mockReturnValue(slide);
    await pickShape("Прямоугольник");
    await act(async () => pointer(slide, "pointerdown", 893, 381));
    // Drag up and left onto the bottom and horizontal center of the existing note.
    await act(async () => pointer(window, "pointermove", 696, 203));
    const preview = document.querySelector<HTMLElement>('.canvas-tool-preview[data-shape-preview="draw"]')!;
    const geometry = () => [preview.style.left, preview.style.top, preview.style.width, preview.style.height];
    expect(geometry()).toEqual(["796.5px", "290.5px", "193px", "181px"]);
    expect(slide.querySelectorAll(".board-alignment-guides line")).toHaveLength(2);
    expect(source.querySelector(".board-alignment-guides")).toBeNull();
    expect(writes).toEqual([]);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true })); });
    expect(geometry()).toEqual(["794.5px", "292px", "197px", "178px"]);
    expect(slide.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt" })); });
    expect(slide.querySelectorAll(".board-alignment-guides line")).toHaveLength(2);
    await act(async () => pointer(slide, "pointerup", 704, 197));
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => project.prepare());
    expect(deck.document.nodes.find(node => node.data.kind === "shape")).toMatchObject({
      position: { x: 200, y: 200 }, width: 193, height: 181, slideId: "first",
    });
  });

  it("keeps a drawn square anchored when snapping at 2x zoom and clears the guide on Escape", async () => {
    flow.toolZoom = 2;
    const canvas = host.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await pickShape("Эллипс");
    await act(async () => pointer(canvas, "pointerdown", 105, 230));
    await act(async () => pointer(window, "pointermove", 280, 343));
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect(preview.style.height).toBe("56.5px");
    expect(canvas.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", shiftKey: true })); });
    expect([preview.style.left, preview.style.top, preview.style.width, preview.style.height])
      .toEqual(["190px", "315px", "85px", "85px"]);
    expect(canvas.querySelectorAll(".board-alignment-guides line")).toHaveLength(1);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(canvas.querySelector(".board-alignment-guides")).toBeNull();
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(flow.board.nodes).toHaveLength(1);
  });

  it("draws a diagonal arrow as a selected native connector with ordered endpoints", async () => {
    const canvas = host.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await pickShape("Стрелка");
    await act(async () => pointer(canvas, "pointerdown", 330, 265));
    await act(async () => pointer(window, "pointermove", 120, 375));
    expect(document.querySelector(".canvas-tool-preview .board-line-arrow-end")).not.toBeNull();
    expect(flow.board.edges).toHaveLength(0);
    await act(async () => pointer(canvas, "pointerup", 110, 390));
    expect(flow.board.edges).toMatchObject([{ type: "board", selected: true }]);
    await act(async () => pointerClick(canvas, 110, 390));
    await act(async () => project.prepare());
    expect(board.document.edges).toMatchObject([{
      sourcePoint: { x: expect.closeTo(-170, 8), y: expect.closeTo(265, 8) },
      targetPoint: { x: expect.closeTo(-390, 8), y: expect.closeTo(390, 8) },
      appearance: { path: "straight", endArrow: true },
    }]);
    expect(board.document.nodes.map((node) => node.id)).toEqual(["source"]);
  });

  it("does not transfer a stroke to another canvas when released across the divider", async () => {
    const [canvas, slide] = host.querySelectorAll(".board-canvas");
    const hit = vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await pickShape("Прямоугольник");
    await act(async () => pointer(canvas, "pointerdown", 80, 240));
    await act(async () => pointer(window, "pointermove", 300, 385));
    expect(document.querySelector(".canvas-tool-preview")).not.toBeNull();
    hit.mockReturnValue(slide);
    await act(async () => pointer(window, "pointermove", 600, 385));
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    await act(async () => {
      pointer(slide, "pointerup", 600, 385);
      pointerClick(slide, 600, 385);
      await project.prepare();
    });
    expect(writes).toEqual([]);
  });

  it("cancels a shape in progress on Escape before the trailing pointerup and click", async () => {
    const canvas = host.querySelector(".board-canvas")!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await pickShape("Прямоугольник");
    await act(async () => pointer(canvas, "pointerdown", 80, 240));
    await act(async () => pointer(window, "pointermove", 290, 385));
    expect(document.querySelector(".canvas-tool-preview")).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(document.querySelector(".canvas-tool-preview")).toBeNull();
    expect(canvas.hasAttribute("data-placing-tool")).toBe(false);
    const underlying = vi.fn();
    canvas.addEventListener("click", underlying);
    await act(async () => {
      pointer(canvas, "pointerup", 290, 385);
      pointerClick(canvas, 290, 385);
    });
    expect(underlying).not.toHaveBeenCalled();
    await act(async () => project.prepare());
    expect(flow.board.nodes).toHaveLength(1);
    expect(flow.board.edges).toHaveLength(0);
    expect(writes).toEqual([]);
  });

  it("lets Enter select a shape after cancelling a drag without a new pointer press", async () => {
    const trigger = boardTool("Добавить фигуру");
    await act(async () => {
      pointer(trigger, "pointerdown", 170, 450);
      pointer(window, "pointermove", 750, 225);
    });
    expect(document.body.querySelector(".canvas-tool-preview")).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
      );
      pointer(window, "pointerup", 750, 225);
    });
    expect(document.body.querySelector(".canvas-tool-preview")).toBeNull();
    await act(async () =>
      boardTool("Выбрать фигуру").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    const ellipse = document.body.querySelector<HTMLElement>(
      '[role="menuitem"][aria-label="Эллипс"]',
    )!;
    expect(ellipse).not.toBeNull();
    await act(async () =>
      ellipse.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(
      flow.board.nodes?.filter((node) => node.data.kind === "shape"),
    ).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          shape: { type: "ellipse", fill: "#b9b9b9", stroke: "#a6a6a6", strokeWidth: 1, fontFamily: "sans", fontSize: 16 },
        }),
      }),
    ]);
  });

  it("reveals a saved match on its current slide after restoring the camera", async () => {
    await act(async () =>
      registry.openSearchResult({
        kind: "presentation",
        id: deck.id,
        revision: deck.revision,
        nodeId: "second-note",
        slideId: "first",
        field: "node.text",
        match: findSearchMatch("Independent context", "context"),
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(registry.getCanvas("presentation")?.destination()?.slideId).toBe(
      "second",
    );
    expect(
      flow.deck.nodes?.find((node) => node.id === "second-note")?.selected,
    ).toBe(true);
    expect(flow.fits).toContainEqual(["second-note"]);
    expect(writes).toEqual([]);
  });

  it("waits for the search dialog to close and does not steal focus after cancellation", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("data-state", "open");
    document.body.append(dialog);
    const controller = new AbortController();
    await act(async () =>
      registry.openSearchResult(
        {
          kind: "presentation",
          id: deck.id,
          revision: deck.revision,
          nodeId: "second-note",
          field: "node.text",
          match: findSearchMatch("Independent context", "context"),
        },
        { signal: controller.signal },
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(flow.fits).not.toContainEqual(["second-note"]);
    controller.abort();
    dialog.remove();
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(flow.fits).not.toContainEqual(["second-note"]);
    expect(
      flow.deck.nodes?.find((node) => node.id === "second-note")?.selected,
    ).not.toBe(true);
  });

  it("acknowledges exact focus only when the camera and selected slide are ready", async () => {
    let apply!: (ok: boolean) => void;
    flow.camera = new Promise((resolve) => { apply = resolve; });
    const target = { kind: "presentation" as const, id: deck.id, revision: 0, nodeId: "second-note" };
    const handle = registry.getCanvas("presentation")!;
    let shown = false;
    let completion!: Promise<void>;
    await act(async () => {
      completion = handle.openSearchResult!(target, { exact: true }).then(() => { shown = true; });
    });
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(shown).toBe(false);
    expect(handle.destination()?.slideId).toBe("second");
    expect(flow.deck.nodes?.find((node) => node.id === "second-note")?.selected).toBe(true);
    await act(async () => { apply(true); await completion; });
    expect(shown).toBe(true);
    expect(writes).toEqual([]);
  });

  it("rejects a blocked or cancelled exact focus without stealing keyboard focus later", async () => {
    const target = { kind: "board" as const, id: board.id, revision: 0, nodeId: "source" };
    const handle = registry.getCanvas("board")!;
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-state", "open");
    dialog.tabIndex = 0;
    document.body.append(dialog);
    try {
      dialog.focus();
      let blocked!: Promise<unknown>;
      await act(async () => {
        blocked = handle.openSearchResult!(target, { exact: true }).catch((error) => error);
      });
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(await blocked).toMatchObject({ message: expect.stringContaining("диалог") });
      expect(document.activeElement).toBe(dialog);
      dialog.setAttribute("data-state", "closed");
      const controller = new AbortController();
      let apply!: (ok: boolean) => void;
      flow.camera = new Promise((resolve) => { apply = resolve; });
      let cancelled!: Promise<unknown>;
      await act(async () => {
        cancelled = handle.openSearchResult!(target, { exact: true, signal: controller.signal }).catch((error) => error);
      });
      await act(async () => vi.advanceTimersByTimeAsync(50));
      controller.abort();
      expect(await cancelled).toMatchObject({ name: "AbortError" });
      await act(async () => { apply(true); await vi.advanceTimersByTimeAsync(50); });
      expect(document.activeElement).toBe(dialog);
    } finally { dialog.remove(); }
  });

  it("reuses a current board without replacing its local changes", async () => {
    await act(async () => moveSource(250, 100, false));
    await act(async () =>
      registry.openSearchResult({
        kind: "board",
        id: board.id,
        revision: board.revision,
        nodeId: "source",
        field: "node.text",
        match: findSearchMatch("Independent context", "context"),
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(
      flow.board.nodes?.find((node) => node.id === "source"),
    ).toMatchObject({
      position: { x: 250, y: 100 },
      selected: true,
    });
    expect(writes).toEqual([]);
  });

  it("refreshes a saved match through the merge without losing disjoint local changes", async () => {
    await act(async () => moveSource(250, 100, false));
    board.revision++;
    board.document.nodes.push({
      ...note("fresh"),
      data: { kind: "note", title: "New note", text: "Freshly saved target" },
    });
    await act(async () =>
      registry.openSearchResult({
        kind: "board",
        id: board.id,
        revision: board.revision,
        nodeId: "fresh",
        field: "node.text",
        match: findSearchMatch("Freshly saved target", "target"),
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(flow.board.nodes?.find((node) => node.id === "fresh")).toMatchObject(
      {
        selected: true,
        data: { text: "Freshly saved target" },
      },
    );
    expect(
      flow.board.nodes?.find((node) => node.id === "source")?.position,
    ).toEqual({ x: 250, y: 100 });
    expect(writes).toEqual([]);
  });

  it.each(["board", "presentation"] as const)(
    "creates a styled text block in the chosen %s panel and preserves it through undo/redo",
    async (kind) => {
      await render(kind);
      const panel = host.querySelector<HTMLElement>(
        kind === "presentation"
          ? ".presentation-workspace"
          : ".board-workspace:not(.presentation-workspace)",
      )!;
      const add = panel.querySelector<HTMLButtonElement>(
        '[aria-label="Добавить текст"]',
      );
      expect(add).not.toBeNull();
      await act(async () => add!.click());
      const controller = kind === "presentation" ? flow.deck : flow.board;
      const text = controller.nodes!.find((node) => node.data.kind === "text")!;
      expect(text).toMatchObject({
        width: 360,
        height: 120,
        data: {
          kind: "text",
          text: "Текст",
          textStyle: { fontFamily: "sans", fontSize: 16, textAlign: "left" },
        },
      });
      if (kind === "presentation")
        expect(text).toMatchObject({
          slideId: "first",
          position: { x: 620, y: 390 },
        });
      else expect(text.dragHandle).toBe(".board-text-content");
      expect(panel.querySelector('[aria-label="Свойства блока"]')).toBeNull();
      if (kind === "presentation") await toggleDeckProperties();
      else {
        await act(async () => controller.onNodeClick?.(
          { target: panel } as any, text,
        ));
        expect(panel.querySelector('[aria-label="Свойства блока"]')).toBeNull();
        await act(async () => boardTool("Свойства").click());
      }
      const inspector = panel.querySelector('[aria-label="Свойства блока"]')!;
      expect(
        inspector.querySelector('[aria-label="Текст блока"]'),
      ).toBeNull();
      await act(async () => {
        inspector
          .querySelector<HTMLButtonElement>('[aria-label="Жирный"]')!
          .click();
        await vi.advanceTimersByTimeAsync(1200);
      });
      const target = kind === "presentation" ? deck : board;
      const other = kind === "presentation" ? board : deck;
      expect(
        target.document.nodes.find((node) => node.id === text.id)?.data
          .textStyle?.bold,
      ).toBe(true);
      expect(other.document.nodes.some((node) => node.id === text.id)).toBe(
        false,
      );
      await act(async () => {
        applyHistory(panel);
        await vi.advanceTimersByTimeAsync(1200);
      });
      expect(
        target.document.nodes.find((node) => node.id === text.id)?.data
          .textStyle?.bold,
      ).toBeFalsy();
      await act(async () => {
        applyHistory(panel, true);
        await vi.advanceTimersByTimeAsync(1200);
      });
      expect(
        target.document.nodes.find((node) => node.id === text.id)?.data
          .textStyle?.bold,
      ).toBe(true);
    },
  );

  it.each(["board", "presentation"] as const)(
    "creates a shape in the chosen %s panel and preserves it through undo/redo",
    async (kind) => {
      await render(kind);
      const panel = host.querySelector<HTMLElement>(
        kind === "presentation"
          ? ".presentation-workspace"
          : ".board-workspace:not(.presentation-workspace)",
      )!;
      const trigger = panel.querySelector<HTMLButtonElement>(
        '[aria-label="Выбрать фигуру"]',
      );
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger!.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
        );
      });
      const option = document.querySelector<HTMLElement>(
        '[role="menuitem"][aria-label="Ромб"]',
      );
      expect(option).not.toBeNull();
      await act(async () => option!.click());
      const controller = kind === "presentation" ? flow.deck : flow.board;
      const shape = controller.nodes!.find(
        (node) => node.data.kind === "shape",
      )!;
      expect(shape).toMatchObject({
        width: 180,
        height: 180,
        data: { kind: "shape", text: "", shape: { type: "diamond" } },
      });
      if (kind === "presentation")
        expect(shape).toMatchObject({
          slideId: "first",
          position: { x: 710, y: 360 },
        });
      expect(panel.querySelector('[aria-label="Свойства блока"]')).toBeNull();
      await act(async () => {
        applyHistory(panel);
      });
      const undone = kind === "presentation" ? flow.deck : flow.board;
      expect(undone.nodes!.some((node) => node.id === shape.id)).toBe(false);
      await act(async () => {
        applyHistory(panel, true);
        await vi.advanceTimersByTimeAsync(1200);
      });
      const target = kind === "presentation" ? deck : board;
      expect(
        target.document.nodes.find((node) => node.id === shape.id)?.data,
      ).toMatchObject({ kind: "shape", shape: { type: "diamond" } });
    },
  );

  it("marks the slide center only while both axes coincide and saves the centered position", async () => {
    await render("presentation");
    const workspace = host.querySelector(".presentation-workspace")!;
    const move = (y: number, dragging = true) => act(async () => {
      flow.deck.onNodesChange!([{
        type: "position",
        id: "first-note",
        position: { x: 603, y },
        dragging,
      }]);
    });
    await move(200);
    expect(workspace.querySelectorAll(".presentation-center-guide")).toHaveLength(1);
    expect(workspace.querySelector(".presentation-center-point")).toBeNull();
    await move(346);
    expect(workspace.querySelectorAll(".presentation-center-guide")).toHaveLength(2);
    const marker = workspace.querySelector(".presentation-center-point");
    expect(marker?.getAttribute("cx")).toBe("800");
    expect(marker?.getAttribute("cy")).toBe("450");
    await move(346, false);
    expect(workspace.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(deck.document.nodes.find(node => node.id === "first-note")?.position)
      .toEqual({ x: 600, y: 350 });
  });

  it("snaps presentation blocks to the slide frame and persists the final position", async () => {
    await render("presentation");
    await act(async () =>
      flow.deck.onNodesChange!([
        {
          type: "position",
          id: "first-note",
          position: { x: 1197, y: 696 },
          dragging: true,
        },
      ]),
    );
    expect(
      flow.deck.nodes?.find((node) => node.id === "first-note")?.position,
    ).toEqual({ x: 1200, y: 700 });
    expect(
      host.querySelectorAll(
        ".presentation-workspace .board-alignment-guides line",
      ),
    ).toHaveLength(2);
    await act(async () => {
      flow.deck.onNodesChange!([
        {
          type: "position",
          id: "first-note",
          position: { x: 1197, y: 696 },
          dragging: false,
        },
      ]);
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(
      deck.document.nodes.find((node) => node.id === "first-note")?.position,
    ).toEqual({ x: 1200, y: 700 });
    expect(
      deck.document.nodes.find((node) => node.id === "second-note")?.position,
    ).toEqual({ x: 0, y: 0 });
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
  });

  it("allows a free drag past the slide frame and disables snapping with Alt mid-gesture", async () => {
    await render("presentation");
    await act(async () =>
      flow.deck.onNodesChange!([
        {
          type: "position",
          id: "first-note",
          position: { x: -80, y: 250 },
          dragging: true,
        },
      ]),
    );
    expect(
      flow.deck.nodes?.find((node) => node.id === "first-note")?.position.x,
    ).toBe(-80);
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Alt", altKey: true }),
      );
      flow.deck.onNodesChange!([
        {
          type: "position",
          id: "first-note",
          position: { x: 4, y: 250 },
          dragging: true,
        },
      ]);
    });
    expect(
      flow.deck.nodes?.find((node) => node.id === "first-note")?.position.x,
    ).toBe(4);
    expect(flow.deck.nodes).toHaveLength(1);
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
  });

  it.each(["board", "presentation"] as const)(
    "adds dropped and pasted images to the active %s",
    async (kind) => {
      vi.useRealTimers();
      await render(kind);
      vi.stubGlobal(
        "Image",
        class {
          naturalWidth = 800;
          naturalHeight = 400;
          onload?: () => void;
          set src(_value: string) {
            queueMicrotask(() => this.onload?.());
          }
        },
      );
      const previousFetch = fetch;
      const uploads: unknown[] = [];
      vi.stubGlobal("fetch", (path: string, options: RequestInit = {}) => {
        if (path === "/api/board-images") {
          uploads.push(JSON.parse(String(options.body)));
          return Promise.resolve(
            response({
              id: "a".repeat(64),
              name: "photo.png",
              mimeType: "image/png",
              size: 3,
            }),
          );
        }
        return previousFetch(path, options);
      });
      const workspace =
        host.querySelectorAll<HTMLElement>(".board-workspace")[
          kind === "board" ? 0 : 1
        ];
      const file = () =>
        new File([new Uint8Array([1, 2, 3])], "photo.png", {
          type: "image/png",
        });
      const nodes = () =>
        (kind === "board" ? flow.board : flow.deck).nodes!.filter(
          (node): node is BoardNode => node.type === "artifact" && node.data.kind === "image",
        );
      const waitForImage = async (count: number) => {
        for (let index = 0; index < 30 && nodes().length < count; index++)
          await act(
            async () => new Promise((resolve) => setTimeout(resolve, 5)),
          );
        expect(nodes()).toHaveLength(count);
      };
      const drop = new MouseEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: 600,
        clientY: 200,
      });
      Object.defineProperty(drop, "dataTransfer", {
        value: { files: [file()], getData: () => "" },
      });
      await act(async () =>
        workspace.querySelector(".board-canvas")!.dispatchEvent(drop),
      );
      await waitForImage(1);
      expect(drop.defaultPrevented).toBe(true);
      expect(nodes()[0].position).toEqual({ x: -220, y: 40 });
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { files: [file()], getData: () => "" },
      });
      await act(async () => workspace.dispatchEvent(paste));
      await waitForImage(2);
      const itemImage = file();
      const items = [
        { kind: "string", type: "text/html", getAsFile: () => null },
        { kind: "file", type: "image/png", getAsFile: () => itemImage },
      ];
      const pastePayload = async (
        payload: { files: File[]; items?: typeof items },
        target: Element = workspace,
      ) => {
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: { ...payload, getData: () => "" },
        });
        await act(async () => target.dispatchEvent(event));
        return event;
      };
      // Some clipboard bridges expose the image item without populating files.
      expect((await pastePayload({ files: [], items })).defaultPrevented).toBe(
        true,
      );
      await waitForImage(3);
      // When both representations exist, the same image is inserted only once.
      await pastePayload({ files: [itemImage], items });
      await waitForImage(4);
      expect(uploads).toHaveLength(4);
      const inputTarget = workspace.appendChild(
        document.createElement("textarea"),
      );
      expect(
        (await pastePayload({ files: [], items }, inputTarget))
          .defaultPrevented,
      ).toBe(false);
      inputTarget.remove();
      const inactiveWorkspace =
        host.querySelectorAll<HTMLElement>(".board-workspace")[
          kind === "board" ? 1 : 0
        ];
      expect(
        (await pastePayload({ files: [], items }, inactiveWorkspace))
          .defaultPrevented,
      ).toBe(false);
      expect(
        (
          await pastePayload({
            files: [
              new File(["ordinary text"], "notes.txt", { type: "text/plain" }),
            ],
          })
        ).defaultPrevented,
      ).toBe(false);
      expect(uploads).toHaveLength(4);
      expect(nodes()[0]).toMatchObject({
        width: 640,
        height: 320,
        data: { kind: "image", image: { id: "a".repeat(64) } },
      });
      expect(
        nodes().every(
          (node) =>
            node.slideId === (kind === "presentation" ? "first" : undefined),
        ),
      ).toBe(true);
    },
  );

  it("moves a frame within the board pane without snapping to its own children", async () => {
    const frame: BoardNode = {
      ...note("source"),
      data: {
        kind: "frame",
        title: "Frame",
        frame: {
          layout: "free",
          background: "#ffffff",
          childIds: ["child"],
          padding: 10,
          gap: 0,
        },
      },
    };
    const child = {
      ...note("child"),
      position: { x: 10, y: 10 },
      width: 50,
      height: 50,
    };
    board = {
      ...board,
      revision: board.revision + 1,
      document: { ...board.document, nodes: [frame, child] },
    };
    await act(async () =>
      project.emit({ id: 12, type: "board.updated", data: board }),
    );
    await act(async () => moveSource(7, 7, true));
    const expected = [{ x: 7, y: 7 }, { x: 17, y: 17 }];
    expect(flow.board.nodes!.map((node) => node.position)).toEqual(expected);
    expect(host.querySelector(".board-alignment-guides")).toBeNull();
    await act(async () => moveSource(7, 7, false));
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(board.document.nodes.map((node) => node.position)).toEqual(expected);
    expect(writes).toEqual(["/api/boards/source-board"]);
  });

  it("moves a static copy of rendered card content outside the clipped panes and clears it on Escape", async () => {
    const source = document.createElement("div");
    source.className = "react-flow__node react-flow__node-artifact";
    source.dataset.id = "source";
    source.style.cssText =
      "width:400px;height:200px;opacity:0;transform:translate(10px, 20px);z-index:1000";
    source.innerHTML = `
      <article class="board-artifact">
        <div id="source-title">Rendered title</div>
        <textarea></textarea>
        <canvas width="800" height="400"></canvas>
        <img alt="Rendered image" />
        <iframe title="Chart in isolated frame"></iframe>
      </article>
    `;
    const textarea = source.querySelector("textarea")!;
    textarea.value = "Currently edited text";
    textarea.scrollTop = 25;
    const canvas = source.querySelector("canvas")!;
    const image = source.querySelector("img")!;
    Object.defineProperties(image, {
      naturalWidth: { value: 320 },
      naturalHeight: { value: 240 },
    });
    host.querySelector(".board-canvas")!.append(source);
    const drawImage = vi.fn();
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    getContext.mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    try {
      flow.viewport = { x: 20, y: 30, zoom: 0.5 };
      await act(async () => moveSource(750, 200, true));
      const overlay = document.body.querySelector<HTMLElement>(
        ".canvas-drag-overlay",
      )!;
      expect(overlay).not.toBeNull();
      expect(host.contains(overlay)).toBe(false);
      expect(overlay.hasAttribute("inert")).toBe(true);
      expect(
        overlay.querySelector<HTMLElement>(".canvas-drag-node")?.style.zIndex,
      ).toBe("1000");
      expect(overlay.textContent).toContain("Rendered title");
      expect(overlay.querySelector("textarea")?.value).toBe(
        "Currently edited text",
      );
      expect(overlay.querySelector("textarea")?.scrollTop).toBe(25);
      expect(overlay.querySelector("#source-title")).toBeNull();
      expect(overlay.querySelector("img,iframe")).toBeNull();
      expect(overlay.textContent).toContain("Chart in isolated frame");
      expect(drawImage.mock.calls).toEqual([
        [canvas, 0, 0, 800, 400],
        [image, 0, 0, 320, 240],
      ]);
      expect(
        overlay.querySelector<HTMLElement>(".canvas-drag-world")?.style
          .transform,
      ).toBe("translate(20px, 30px) scale(0.5)");
      expect(
        flow.board.nodes!.find((node) => node.id === "source")!.style?.opacity,
      ).toBe(0);
      const copy = overlay.querySelector(".board-artifact");
      source.querySelector("#source-title")!.textContent =
        "Changed during drag";
      await act(async () => moveSource(780, 200, true));
      expect(overlay.querySelector(".board-artifact")).toBe(copy);
      expect(overlay.textContent).toContain("Rendered title");
      expect(drawImage).toHaveBeenCalledTimes(2);
      await act(async () =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
      );
      expect(document.body.querySelector(".canvas-drag-overlay")).toBeNull();
      expect(board.document.nodes[0].position).toEqual({ x: 0, y: 0 });
    } finally {
      getContext.mockRestore();
      source.remove();
    }
  });

  it("copies across panes without persisting any intermediate source motion", async () => {
    await act(async () => {
      moveSource(750, 200, true);
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(writes).toEqual([]);
    expect(flow.board.autoPanOnNodeDrag).toBe(false);
    expect(
      localStorage.getItem("miracle:board-draft:project:source-board"),
    ).toBeNull();
    flow.viewport = { x: -360, y: 0, zoom: 1 };
    await act(async () => moveSource(750, 200, false));
    expect(flow.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(writes).toEqual(["/api/boards/deck"]);
    expect(board.document.nodes[0].position).toEqual({ x: 0, y: 0 });
    expect(deck.document.nodes.at(-1)).toMatchObject({
      slideId: "first",
      position: { x: 50, y: 100 },
      data: board.document.nodes[0].data,
    });
    expect(deck.document.nodes.at(-1)?.id).not.toBe("source");
  });

  it("cancels an out-of-pane drop and a gesture cancelled with Escape", async () => {
    await act(async () => moveSource(450, 200, true));
    await act(async () => moveSource(450, 200, false));
    await act(async () => {
      moveSource(750, 200, true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      moveSource(750, 200, false);
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(writes).toEqual([]);
    expect(flow.board.nodes![0].position).toEqual({ x: 0, y: 0 });
    expect(deck.document.nodes).toHaveLength(2);
  });

  it("supplies only the active canvas and slide selection to the agent", async () => {
    expect(project.context()).toEqual({
      boardId: "source-board",
      boardNodes: [],
    });
    await render("presentation");
    await act(async () => {
      (
        host.querySelector(
          '.presentation-slide-thumbnail[title="Second"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(flow.deck.nodes?.map((node) => node.id)).toEqual(["second-note"]);
    await act(async () =>
      flow.deck.onNodesChange!([
        { type: "select", id: "second-note", selected: true },
      ]),
    );
    expect(project.context()).toEqual({
      boardId: "deck",
      slideId: "second",
      boardNodes: [{ id: "second-note", title: "second-note" }],
    });
    await render("board");
    expect(project.context()).toEqual({
      boardId: "source-board",
      boardNodes: [],
    });
  });

  it("captures a keyboard-selected connector only on its active slide and drops it on deletion", async () => {
    await render("presentation");
    deck = {
      ...deck,
      revision: deck.revision + 1,
      document: {
        ...deck.document,
        edges: [
          {
            id: "first-arrow",
            slideId: "first",
            label: "Переход",
            sourcePoint: { x: 100, y: 500 },
            targetPoint: { x: 700, y: 500 },
          },
          {
            id: "second-arrow",
            slideId: "second",
            sourcePoint: { x: 100, y: 500 },
            targetPoint: { x: 700, y: 500 },
          },
        ],
      },
    };
    await act(async () =>
      project.emit({ id: 10, type: "board.updated", data: deck }),
    );
    await act(async () =>
      flow.deck.onEdgesChange!([
        { type: "select", id: "first-arrow", selected: true },
      ]),
    );
    expect(project.context()).toEqual({
      boardId: "deck",
      slideId: "first",
      boardNodes: [],
      boardEdges: [{ id: "first-arrow", label: "Переход" }],
    });
    const switchSlide = async (title: string) => {
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>(
            `.presentation-slide-thumbnail[title="${title}"]`,
          )!
          .click(),
      );
    };
    await switchSlide("Second");
    expect(project.context().boardEdges).toBeUndefined();
    await act(async () =>
      flow.deck.onEdgesChange!([
        { type: "select", id: "second-arrow", selected: true },
      ]),
    );
    expect(project.context().boardEdges).toEqual([
      { id: "second-arrow", label: "Стрелка" },
    ]);
    await switchSlide("First");
    expect(project.context().boardEdges?.[0]?.id).toBe("first-arrow");
    deck = {
      ...deck,
      revision: deck.revision + 1,
      document: { ...deck.document, edges: deck.document.edges.slice(1) },
    };
    await act(async () =>
      project.emit({ id: 11, type: "board.updated", data: deck }),
    );
    expect(project.context().boardEdges).toBeUndefined();
  });

  async function toggleDeckProperties() {
    await act(async () => host.querySelector<HTMLButtonElement>('.presentation-workspace button[aria-label="Свойства"]')!.click());
  }

  async function clickDeckNode(modifiers: MouseEventInit = {}) {
    await act(async () => {
      flow.deck.onNodesChange!([
        { type: "select", id: "first-note", selected: true },
      ]);
    });
    await act(async () => {
      flow.deck.onNodeClick!(
        new MouseEvent("click", modifiers) as never,
        flow.deck.nodes![0],
      );
    });
  }

  it("opens formatting on the slide body and persists only that slide's size and background", async () => {
    await render("presentation");
    const original = structuredClone(deck.document);
    const tools = () => host.querySelector('.presentation-workspace [aria-label="Форматирование слайда"]');
    const pane = async (clientX: number, shiftKey = false) => {
      await act(async () => flow.deck.onPaneClick!(new MouseEvent("click", {
        clientX, clientY: 300, button: 0, detail: 1, shiftKey,
      }) as never));
    };
    const key = async (label: string, key: string) => {
      await act(async () => {
        document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      });
    };
    // The test canvas starts at screen x=500.
    await pane(499);
    await pane(800, true);
    expect(tools()).toBeNull();
    await pane(800);
    expect(tools()).not.toBeNull();
    expect(writes).toEqual([]);
    await act(async () => tools()!.querySelector<HTMLButtonElement>('[aria-label="Фон слайда"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Базовый цвет #000000"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Закрыть выбор цвета"]')!.click());
    const missingScroll = !HTMLElement.prototype.scrollIntoView;
    if (missingScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      value: vi.fn(), configurable: true,
    });
    try {
      await key("Пропорции слайда", "ArrowDown");
      await key("4:3", "Enter");
      await act(async () => vi.advanceTimersByTimeAsync(1200));
    } finally {
      if (missingScroll) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
    expect(deck.document.slides).toEqual([
      { ...original.slides![0], width: 1600, height: 1200, background: "#000000" },
      original.slides![1],
    ]);
    expect(deck.document.nodes).toEqual(original.nodes);
    expect(flow.deck.translateExtent).toEqual([[-24, -78], [1624, 1278]]);
    const background = host.querySelector<HTMLElement>(".presentation-slide-background")!;
    expect(background.style.height).toBe("1200px");
    expect(background.style.backgroundColor).toBe("rgb(0, 0, 0)");
    await clickDeckNode();
    expect(tools()).toBeNull();
  });

  it("toggles only the active slide grid with G across keyboard layouts", async () => {
    const workspace = host.querySelector<HTMLElement>(".presentation-workspace")!;
    const press = async (target: HTMLElement, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", {
        key: "g", code: "KeyG", bubbles: true, cancelable: true, ...options,
      });
      await act(async () => { target.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    const overlay = () => workspace.querySelector(".presentation-grid-overlay");
    const save = () => act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(await press(workspace)).toBe(false);
    expect(await press(host.querySelector<HTMLElement>('[aria-label="Аналитическая доска"]')!)).toBe(false);
    await render("presentation");
    const field = document.createElement("textarea");
    workspace.append(field);
    expect(await press(field)).toBe(false);
    const dropdown = document.createElement("button");
    dropdown.setAttribute("role", "combobox");
    workspace.append(dropdown);
    expect(await press(dropdown)).toBe(false);
    for (const modifier of ["ctrlKey", "metaKey", "altKey", "shiftKey", "isComposing"])
      expect(await press(workspace, { [modifier]: true })).toBe(false);
    expect(overlay()).toBeNull();

    expect(await press(workspace, { key: "п" })).toBe(true);
    await press(workspace, { repeat: true });
    expect(overlay()).not.toBeNull();
    expect(overlay()?.previousElementSibling).toBe(workspace.querySelector(".presentation-slide-background"));
    expect(overlay()?.getAttribute("aria-hidden")).toBe("true");
    await save();
    const first = { ...DEFAULT_PRESENTATION_GRID, visible: true, snap: true };
    expect(deck.document.slides!.map((s) => s.grid)).toEqual([first, undefined]);
    await press(workspace);
    expect(overlay()).toBeNull();
    await press(workspace, { key: "m", code: "KeyM", ctrlKey: true });
    await press(workspace);
    await save();
    expect(deck.document.slides!.map((s) => s.grid)).toEqual([
      { ...first, visible: false, snap: false },
      { ...DEFAULT_PRESENTATION_GRID, columns: 5, marginX: 120, visible: true, snap: true },
      undefined,
    ]);
  });

  it("snaps a new rectangle's preview and placement after first showing a slide grid", async () => {
    await render("presentation");
    const workspace = host.querySelector<HTMLElement>(".presentation-workspace")!;
    const canvas = workspace.querySelector(".board-canvas")!;
    // The wider default columns put the drag point past the mock pane's
    // original right edge. An out-of-pane hover deliberately skips snapping.
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(rect(500, 1400));
    vi.spyOn(document, "elementFromPoint").mockReturnValue(canvas);
    await act(async () => {
      workspace.dispatchEvent(new KeyboardEvent("keydown", { key: "g", code: "KeyG", bubbles: true }));
    });
    const tool = workspace.querySelector<HTMLButtonElement>('[aria-label="Добавить фигуру"]')!;
    const lines = presentationGridLines(DEFAULT_PRESENTATION_GRID);
    const x = lines.columns[1].end;
    const y = lines.y[2];
    // At 100% put the 240 × 120 rectangle's top-left 2 px past both guides.
    const pointerX = 500 + x + 120 + 2;
    const pointerY = y + 60 + 2;
    await act(async () => {
      pointer(tool, "pointerdown", 750, 450);
      pointer(window, "pointermove", pointerX, pointerY);
    });
    const preview = document.querySelector<HTMLElement>(".canvas-tool-preview")!;
    expect(parseFloat(preview.style.left)).toBeCloseTo(500 + x + 120);
    expect(preview.style.top).toBe(`${y + 60}px`);
    expect(canvas.querySelectorAll(".presentation-grid-snap")).toHaveLength(2);
    await act(async () => pointer(window, "pointerup", pointerX, pointerY));
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    const saved = deck.document.nodes.find(node => node.data.kind === "shape")!;
    expect(saved.position.x).toBeCloseTo(x);
    expect(saved.position.y).toBe(y);
    expect(canvas.querySelector(".presentation-grid-snap")).toBeNull();
  });

  it("uses one checkbox and the G shortcut for both grid visibility and snapping", async () => {
    await render("presentation");
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Сетка слайда"]')!;
    const workspace = host.querySelector<HTMLElement>(".presentation-workspace")!;
    const toggle = async () => {
      await act(async () => {
        workspace.dispatchEvent(new KeyboardEvent("keydown", { key: "g", code: "KeyG", bubbles: true }));
        await vi.advanceTimersByTimeAsync(1200);
      });
    };
    const drag = (position: { x: number; y: number }, dragging: boolean) =>
      flow.deck.onNodesChange!([{ type: "position", id: "first-note", position, dragging }]);

    await act(async () => trigger.click());
    const dialog = document.querySelector<HTMLElement>('.presentation-grid-dialog')!;
    const options = dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(options).toHaveLength(1);
    await act(async () => options[0].click());
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(host.querySelector('.presentation-grid-overlay')).not.toBeNull();
    expect(deck.document.slides![0].grid).toMatchObject({ visible: true, snap: true });
    expect(deck.document.nodes[0].position).toEqual({ x: 0, y: 0 });
    await act(async () => drag({ x: 83, y: 63 }, true));
    expect(flow.deck.nodes![0].position).toEqual({ x: 80, y: 60 });
    await act(async () => drag({ x: 83, y: 63 }, false));

    await toggle();
    expect(host.querySelector('.presentation-grid-overlay')).toBeNull();
    expect(deck.document.slides![0].grid).toMatchObject({ visible: false, snap: false });
    await act(async () => drag({ x: 82, y: 62 }, true));
    expect(flow.deck.nodes![0].position).toEqual({ x: 82, y: 62 });
    expect(host.querySelector('.presentation-grid-snap')).toBeNull();
    await act(async () => {
      drag({ x: 82, y: 62 }, false);
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(deck.document.nodes[0].position).toEqual({ x: 82, y: 62 });
    await toggle();
    expect(deck.document.slides![0].grid).toMatchObject({ visible: true, snap: true });
    await act(async () => drag({ x: 83, y: 63 }, true));
    expect(flow.deck.nodes![0].position).toEqual({ x: 80, y: 60 });
    expect(host.querySelector('.presentation-grid-snap')).not.toBeNull();
    await act(async () => {
      drag({ x: 83, y: 63 }, false);
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(host.querySelector('.presentation-grid-snap')).toBeNull();
    expect(deck.document.nodes[0].position).toEqual({ x: 80, y: 60 });
    expect(deck.document.slides![1].grid).toBeUndefined();
    expect(board.document.nodes[0].position).toEqual({ x: 0, y: 0 });
  });

  it.each(["click", "Enter"])(
    "exits the slideshow before following a Markdown board link with %s",
    async (gesture) => {
      const target = {
        kind: "board",
        id: "30000000-0000-4000-8000-000000000001",
      } as const;
      const windows: AgentWindow[] = [];
      const open = vi.fn(async () => {
        windows.push({
          kind: "board",
          windowId: "canvas:destination",
          documentId: target.id,
          name: "Источник",
          visible: true,
          focused: true,
          pane: "board",
        });
      });
      const reveal = vi.fn(async () => host);
      await render(
        "presentation",
        createElement(AgentWindowBridge, {
          key: "bridge",
          list: () => windows,
          open,
          reveal,
        }),
      );
      deck = {
        ...deck,
        revision: deck.revision + 1,
        document: {
          ...deck.document,
          nodes: [
            {
              ...deck.document.nodes[0],
              data: {
                kind: "markdown",
                title: "Источник",
                text: `[Доска](${formatAgentObjectLink(target)}) [Сайт](https://example.net/)`,
              },
            },
          ],
        },
      };
      await act(async () =>
        project.emit({ id: 10, type: "board.updated", data: deck }),
      );
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>('[aria-label="Начать показ"]')!
          .click(),
      );
      const show = document.querySelector<HTMLElement>(".presentation-show")!;
      const link = show.querySelector<HTMLElement>("[data-miracle-object]")!;
      expect(link.closest("[inert]")).toBeNull();
      expect(link.tabIndex).toBe(0);
      expect(show.querySelector("a[href]")).toBeNull();
      await act(async () => {
        if (gesture === "click") link.click();
        else
          link.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              cancelable: true,
            }),
          );
      });
      expect(document.querySelector(".presentation-show")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(32);
      });
      expect(open).toHaveBeenCalledExactlyOnceWith(
        target,
        expect.any(AbortSignal),
      );
      expect(reveal).toHaveBeenCalledExactlyOnceWith(
        windows[0],
        { windowId: "canvas:destination" },
        expect.any(AbortSignal),
        true,
      );
      expect(writes).toEqual([]);
    },
  );

  it("separates floating commands from the add button at the end of the thumbnails", async () => {
    await render("presentation");
    const slides = host.querySelector<HTMLElement>('nav[aria-label="Слайды презентации"]')!;
    const list = slides.querySelector("ol")!;
    const commands = host.querySelector('.presentation-workspace .board-body > [role="group"][aria-label="Команды презентации"]')!;
    expect(commands.classList.contains("board-tools")).toBe(true);
    expect(list.nextElementSibling?.getAttribute("aria-label")).toBe("Добавить слайд");
    expect(list.nextElementSibling?.getAttribute("data-shortcut")).toBe("Mod+M");
    expect(commands.querySelector('[aria-label="Начать показ"]')?.getAttribute("data-shortcut")).toBe("Shift+F5");
    expect(commands.querySelector('[aria-label="Сетка слайда"]')?.getAttribute("data-shortcut")).toBe("G / П");
    expect(list.children).toHaveLength(2);
    expect([...commands.querySelectorAll("button")].map(button => button.getAttribute("aria-label"))).toEqual([
      "Начать показ", "Режим ведущего", "Экспорт презентации", "Сетка слайда", "Компактная панель слайдов",
    ]);
    const exportButton = commands.querySelector<HTMLButtonElement>('button[aria-label="Экспорт презентации"]')!;
    await act(async () => exportButton.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())).toEqual([
      "Печать / PDF", "Автономная презентация (.html)", "Текущий слайд (.png)", "Сохранить как шаблон",
    ]);
  });

  it("follows an appended slide to keep the add button in reach", async () => {
    await render("presentation");
    const strip = host.querySelector<HTMLElement>('nav[aria-label="Слайды презентации"]')!;
    await act(async () => strip.querySelector<HTMLButtonElement>('.presentation-slide-thumbnail[title="Second"]')!.click());
    Object.defineProperty(strip, "scrollHeight", { value: 1100 });
    const add = strip.querySelector<HTMLButtonElement>('[aria-label="Добавить слайд"]')!;
    await act(async () => add.click());
    expect(strip.scrollTop).toBe(1100);
    expect(strip.querySelector("ol")!.lastElementChild?.querySelector('[aria-current="true"]')).toBeTruthy();
    expect(strip.lastElementChild).toBe(add);
  });

  it("limits camera panning to slides without restricting the board or node positions", async () => {
    await render("presentation");
    expect(flow.deck.translateExtent).toEqual([[-24, -78], [1624, 978]]);
    expect(flow.deck.nodeExtent).toBeUndefined();
    expect(flow.board.translateExtent).toBeUndefined();
  });

  it.each([
    { saved: { x: 24, y: 100.34375, zoom: 1277 / 1600 }, expected: { x: 24, y: 112.4375, zoom: 1234 / 1600 } },
    { saved: { x: 90, y: 100.34375, zoom: 1277 / 1600 }, expected: { x: 24 * 1277 / 1600, y: 100.34375, zoom: 1277 / 1600 } },
    { saved: { x: 24, y: -40, zoom: 1.25 }, expected: { x: 24, y: -40, zoom: 1.25 } },
    { saved: { x: -3000, y: 2000, zoom: 1 }, expected: { x: -342, y: 78, zoom: 1 } },
  ])("restores a saved view after widening the thumbnail strip ($saved.x, $saved.y)", async ({ saved, expected }) => {
    saveBoardViewport("project", "deck:second", saved);
    const canvas = host.querySelector(".presentation-workspace .board-canvas")!;
    Object.defineProperties(canvas, {
      clientWidth: { value: 1282 },
      clientHeight: { value: 919 },
    });
    await act(async () => host.querySelector<HTMLButtonElement>('.presentation-slide-thumbnail[title="Second"]')!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(32); });
    expect(flow.viewport.x).toBeCloseTo(expected.x);
    expect(flow.viewport.y).toBeCloseTo(expected.y);
    expect(flow.viewport.zoom).toBeCloseTo(expected.zoom);
  });

  it("keeps a fitted slide clear of both floating toolbars in a short desktop pane", async () => {
    await render("presentation");
    const workspace = host.querySelector(".presentation-workspace")!;
    Object.defineProperties(workspace.querySelector(".board-canvas")!, {
      clientWidth: { value: 1200 },
      clientHeight: { value: 600 },
    });
    await act(async () => workspace.querySelector<HTMLButtonElement>('[aria-label="Вписать слайд"]')!.click());
    expect(flow.viewport.y).toBeGreaterThanOrEqual(66);
    expect(flow.viewport.y + 900 * flow.viewport.zoom).toBeLessThanOrEqual(600 - 66);
    expect(flow.viewport.zoom).toBeGreaterThan(0.48);
  });

  it("keeps manual save out of the slide toolbar after an edit", async () => {
    await render("presentation");
    await act(async () => { saveAutosaveInterval("boards", null); });
    const workspace = host.querySelector(".presentation-workspace")!;
    await act(async () => workspace.querySelector<HTMLButtonElement>('[aria-label="Добавить слайд"]')!.click());
    expect(workspace.querySelectorAll(".presentation-slide-thumbnail")).toHaveLength(3);
    expect(workspace.querySelector('button[aria-label="Сохранить"]')).toBeNull();
    expect(writes).toEqual([]);
  });

  it("omits image, Markdown, comment, undo and redo buttons from both lower toolbars", async () => {
    await render("presentation");
    const boardToolbar = host.querySelector('[role="toolbar"][aria-label="Инструменты доски"]')!;
    const slideToolbar = host.querySelector('[role="toolbar"][aria-label="Инструменты презентации"]')!;
    for (const label of ["Добавить изображение", "Добавить Markdown", "Комментарий", "Отменить изменение", "Повторить изменение"]) {
      const selector = `button[aria-label="${label}"]`;
      expect(boardToolbar.querySelector(selector), label).toBeNull();
      expect(slideToolbar.querySelector(selector), label).toBeNull();
    }
    expect(slideToolbar.querySelector('button[aria-label="Добавить фигуру"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Файлы изображений"]')).toBeNull();
  });

  async function thumbnailContext(title: string) {
    const trigger = host.querySelector<HTMLButtonElement>(
      `.presentation-slide-thumbnail[title="${title}"]`,
    )!;
    await act(async () =>
      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          button: 2,
          clientX: 48,
          clientY: 72,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    return menu;
  }
  function slideMenuItem(menu: HTMLElement, label: string) {
    const item = [
      ...menu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((entry) => entry.textContent?.trim() === label);
    expect(item, label).toBeDefined();
    return item!;
  }

  it("uses the targeted slide's locks and copies its own blocks from the thumbnail menu", async () => {
    await render("presentation");
    await act(async () =>
      project.emit({
        id: 20,
        type: "agent.work",
        data: {
          locks: [
            {
              target: {
                kind: "board-node",
                boardId: deck.id,
                id: "second-note",
              },
              turnId: "turn",
              chatId: "chat",
              startedAt: "now",
            },
          ],
        },
      }),
    );
    expect(
      host.querySelector('button[title="First"]')?.getAttribute("aria-current"),
    ).toBe("true");
    const menu = await thumbnailContext("Second");
    expect(
      slideMenuItem(menu, "Удалить слайд").getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      slideMenuItem(menu, "Название и фон").hasAttribute("aria-disabled"),
    ).toBe(false);
    await act(async () => {
      slideMenuItem(menu, "Дублировать слайд").click();
      await vi.advanceTimersByTimeAsync(1200);
    });
    const copy = deck.document.slides!.at(-1)!;
    expect(copy).toMatchObject({
      title: "Second — копия",
      background: "#ebddad",
    });
    expect(
      deck.document.nodes
        .filter((node) => node.slideId === copy.id)
        .map((node) => node.data.title),
    ).toEqual(["second-note"]);
    expect(deck.document.slides!.slice(0, 2).map((slide) => slide.id)).toEqual([
      "first",
      "second",
    ]);
    expect(writes).toEqual(["/api/boards/deck"]);
  });

  it("offers a newly saved template by title and inserts just the matching slide after the selection", async () => {
    await render("presentation");
    const template: Board = {
      ...deck,
      id: "sample",
      name: "Отчёт",
      document: {
        ...deck.document,
        isTemplate: true,
        slides: [
          { id: "first", title: "Титульный", background: "#ffffff" },
          { id: "second", title: "Динамика цен", background: "#ebddad" },
        ],
      },
    };
    const previousFetch = window.fetch;
    vi.stubGlobal("fetch", (path: string, options?: RequestInit) =>
      path === "/api/boards/sample" ? Promise.resolve(response(template)) : previousFetch(path, options),
    );
    await act(async () => project.emit({ id: 12, type: "board.updated", data: template }));
    const plus = host.querySelector<HTMLButtonElement>('[aria-label="Добавить слайд"]')!;
    await act(async () => {
      plus.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    const search = document.querySelector<HTMLInputElement>('[aria-label="Поиск по названию слайда"]')!;
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("Пустой слайд");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "ЦЕН");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const matches = document.querySelectorAll<HTMLElement>('[aria-label="Слайды шаблона"] [role="menuitem"]');
    expect(matches).toHaveLength(1);
    expect(matches[0].textContent).toContain("Динамика цен");
    await act(async () => matches[0].click());
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    const slides = deck.document.slides!;
    expect(slides.map(s => s.title)).toEqual(["First", "Динамика цен", "Second"]);
    expect(registry.getCanvas("presentation")?.destination()?.slideId).toBe(slides[1].id);
    expect(deck.document.nodes.filter(node => node.slideId === slides[1].id)).toHaveLength(1);
    expect(writes).toEqual(["/api/boards/deck"]);
  });

  it("adds and selects a blank slide with the project grid from the plus button", async () => {
    await render("presentation");
    const plus = host.querySelector<HTMLButtonElement>('button[aria-label="Добавить слайд"]')!;
    await act(async () => plus.click());
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(deck.document.slides).toHaveLength(3);
    const newSlide = deck.document.slides![1];
    expect(deck.document.slides!.map(s => s.id)).toEqual(["first", newSlide.id, "second"]);
    expect(newSlide).toMatchObject({ width: 1600, height: 900 });
    expect(newSlide.title).toBe("Слайд 3");
    expect(newSlide.grid).toMatchObject({ columns: 5, marginX: 120 });
    expect(host.querySelector('button[title="Слайд 3"]')?.getAttribute("aria-current")).toBe("true");
    expect(deck.document.nodes.some((node) => node.slideId === newSlide.id)).toBe(false);
  });

  it("selects slide blocks without opening properties and keeps a manually opened panel visible", async () => {
    await render("presentation");
    const workspace = host.querySelector<HTMLElement>(
      '[aria-label="Презентация"]',
    )!;
    await act(async () => workspace.focus());
    await clickDeckNode();
    expect(host.querySelector('[aria-label="Свойства блока"]')).toBeNull();
    expect(document.activeElement).toBe(workspace);
    await toggleDeckProperties();
    await clickDeckNode();
    const inspector = host.querySelector('[aria-label="Свойства блока"]')!;
    expect(inspector.querySelector('[aria-label="Текст заметки"]')).toBeNull();
    const title = inspector.querySelector<HTMLInputElement>("input");
    expect(title?.labels?.[0]?.textContent?.trim()).toBe("Название");
    expect(title?.value).toBe("first-note");
    expect(document.activeElement).toBe(workspace);
  });

  it.each([true, false])(
    "accepts the next click after a drag (trailing click: %s)",
    async (trailingClick) => {
      await render("presentation");
      const canvas = host.querySelector(".presentation-workspace .board-canvas")!;
      const node = flow.deck.nodes![0];
      await act(async () => {
        flow.deck.onNodeDragStart!(new MouseEvent("mousedown") as never, node, [
          node,
        ]);
      });
      expect(canvas.hasAttribute("data-dragging-nodes")).toBe(true);
      await act(async () => {
        flow.deck.onNodeDragStop!(new MouseEvent("mouseup") as never, node, [
          node,
        ]);
        if (trailingClick)
          flow.deck.onNodeClick!(new MouseEvent("click") as never, node);
      });
      expect(canvas.hasAttribute("data-dragging-nodes")).toBe(false);
      expect(host.querySelector('[aria-label="Свойства блока"]')).toBeNull();
      await act(async () => {
        host
          .querySelector('[aria-label="Презентация"]')!
          .dispatchEvent(new Event("pointerdown", { bubbles: true }));
      });
      await clickDeckNode();
      expect(host.querySelector('[aria-label="Свойства блока"]')).toBeNull();
      expect(host.querySelector<HTMLButtonElement>('.presentation-workspace button[aria-label="Свойства"]')!.disabled).toBe(false);
    },
  );

  it("keeps the deck intact on a failed grid read and applies concurrent additions to the latest slide list", async () => {
    await render("presentation");
    const previousFetch = window.fetch;
    const pending = Promise.withResolvers<Response>();
    let reads = 0;
    vi.stubGlobal("fetch", (path: string, options?: RequestInit) => {
      if (path !== "/api/settings/presentation-grid") return previousFetch(path, options);
      return ++reads === 1 ? Promise.reject(new Error("offline")) : pending.promise;
    });
    const plus = host.querySelector<HTMLButtonElement>('button[aria-label="Добавить слайд"]')!;
    await act(async () => plus.click());
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(deck.document.slides).toHaveLength(2);
    expect(writes).toEqual([]);

    await act(async () => { plus.click(); plus.click(); });
    expect(reads).toBe(2);
    expect(deck.document.slides).toHaveLength(2);
    const grid = { ...DEFAULT_PRESENTATION_GRID, columns: 3, visible: true };
    await act(async () => pending.resolve(response(grid)));
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(deck.document.slides?.map(slide => slide.title)).toEqual(["First", "Слайд 3", "Слайд 4", "Second"]);
    expect(deck.document.slides?.map(slide => slide.grid)).toEqual([undefined, grid, grid, undefined]);
  });

  it("navigates and inserts slides with keyboard shortcuts scoped to the presentation editor", async () => {
    await render("presentation");
    const workspace = host.querySelector<HTMLElement>('[aria-label="Презентация"]')!;
    const press = async (target: HTMLElement, key: string, ctrlKey = false) => {
      const event = new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true });
      await act(async () => { target.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(await press(workspace, "PageDown")).toBe(true);
    expect(flow.deck.nodes?.map((node) => node.id)).toEqual(["second-note"]);
    expect(await press(workspace, "PageUp")).toBe(true);
    expect(flow.deck.nodes?.map((node) => node.id)).toEqual(["first-note"]);
    const field = document.createElement("textarea");
    workspace.append(field);
    expect(await press(field, "m", true)).toBe(false);
    expect(await press(workspace, "m", true)).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(deck.document.slides).toHaveLength(3);
    await render("board");
    const canvas = host.querySelector<HTMLElement>('[aria-label="Аналитическая доска"]')!;
    expect(await press(canvas, "m", true)).toBe(false);
    expect(await press(canvas, "PageDown")).toBe(false);
  });

  it.each(["Backspace", "Delete"])(
    "%s removes the clicked slide block, preserving other slides and the board",
    async (key) => {
      await render("presentation");
      await clickDeckNode();
      const workspace = host.querySelector<HTMLElement>(
        '[aria-label="Презентация"]',
      )!;
      await act(async () => {
        workspace.focus();
        workspace.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
        await vi.advanceTimersByTimeAsync(1200);
      });
      expect(deck.document.nodes.map((node) => node.id)).toEqual([
        "second-note",
      ]);
      expect(board.document.nodes.map((node) => node.id)).toEqual(["source"]);
      expect(host.querySelector('[aria-label="Свойства блока"]')).toBeNull();
    },
  );

  it("preserves modifier selection, native text deletion and inactive-canvas state", async () => {
    await render("presentation");
    await clickDeckNode({ shiftKey: true });
    expect(host.querySelector('[aria-label="Свойства блока"]')).toBeNull();
    await clickDeckNode();
    await toggleDeckProperties();
    const title = host.querySelector<HTMLInputElement>(
      '[aria-label="Свойства блока"] input',
    )!;
    await act(async () => {
      title.focus();
      title.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
      );
    });
    expect(flow.deck.nodes).toHaveLength(1);
    await render("board");
    await act(async () => {
      host
        .querySelector('[aria-label="Презентация"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
        );
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(writes).toEqual([]);
    expect(deck.document.nodes).toHaveLength(2);
  });

  it("adds a manual table to the current slide from its toolbar", async () => {
    await render("presentation");
    const button = host.querySelector<HTMLButtonElement>('.presentation-workspace [aria-label="Добавить таблицу"]')!;
    await act(async () => { button.click(); await vi.advanceTimersByTimeAsync(1200); });
    expect(deck.document.nodes.at(-1)).toMatchObject({
      slideId: "first", data: { kind: "table", visualTable: { rows: expect.any(Array) } },
    });
  });
  it("moves focus into the selected slide text on Enter and leaves typing to the editor", async () => {
    await render("presentation");
    await clickDeckNode();
    const workspace = host.querySelector<HTMLElement>(".presentation-workspace")!;
    // This suite mocks React Flow. Supply the selected artifact's focus entry.
    const card = document.createElement("article");
    card.className = "board-artifact-selected";
    const entry = card.appendChild(document.createElement("div"));
    entry.dataset.editableText = "true";
    const startEditing = vi.fn();
    entry.addEventListener(canvasTextEditEvent, startEditing);
    workspace.querySelector(".board-canvas")!.append(card);
    workspace.focus();
    const key = () => new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    const start = key();
    await act(async () => { workspace.dispatchEvent(start); });
    expect(start.defaultPrevented).toBe(true);
    expect(startEditing).toHaveBeenCalledOnce();
    const input = entry.appendChild(document.createElement("textarea"));
    input.focus();
    const newline = key();
    await act(async () => { input.dispatchEvent(newline); });
    expect(newline.defaultPrevented).toBe(false);
    const backspace = new KeyboardEvent("keydown", {
      key: "Backspace",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => input.dispatchEvent(backspace));
    expect(backspace.defaultPrevented).toBe(false);
    expect(flow.deck.nodes?.map((node) => node.id)).toEqual(["first-note"]);
    expect(document.activeElement).toBe(input);
  });

  it("saves a presentation block name and protects an agent-locked block", async () => {
    await render("presentation");
    await clickDeckNode();
    await toggleDeckProperties();
    const title = host.querySelector<HTMLInputElement>(
      '[aria-label="Свойства блока"] input',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(title, "Updated block name");
      title.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(deck.document.nodes[0].data).toMatchObject({
      title: "Updated block name",
      text: "Independent context",
    });
    await act(async () => {
      project.emit({
        id: 20,
        type: "agent.work",
        data: {
          locks: [
            {
              target: { kind: "board-node", boardId: "deck", id: "first-note" },
              turnId: "turn",
              chatId: "chat",
              startedAt: "now",
            },
          ],
        },
      });
    });
    expect(title.readOnly).toBe(true);
    await act(async () => {
      const workspace = host.querySelector<HTMLElement>(
        '[aria-label="Презентация"]',
      )!;
      workspace.focus();
      workspace.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
      );
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(deck.document.nodes).toHaveLength(2);
    expect(writes).toEqual(["/api/boards/deck"]);
  });

  async function selectBoardGroup() {
    board.document.nodes[0].groupId = "pair";
    board.document.nodes.push({
      ...note("peer"), groupId: "pair", position: { x: 600, y: 0 },
    });
    board.document.edges.push({ id: "arrow", source: "source", target: "peer" });
    const before = structuredClone(board.document);
    await act(async () => root.render(null));
    await render("board");
    await act(async () => flow.board.onNodesChange!([
      { type: "select", id: "source", selected: true },
    ]));
    return before;
  }

  it("offers the current unsaved slide as the group destination", async () => {
    await selectBoardGroup();
    await render("presentation");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Добавить слайд"]')!.click());
    await render("board");
    expect(deck.document.slides).toHaveLength(2);
    await act(async () => boardTool("Добавить в презентацию").click());
    const slide = document.querySelector<HTMLButtonElement>(
      '.canvas-transfer-fields [role="combobox"][aria-label="Слайд"]',
    )!;
    expect(slide.textContent).toMatch(/^2\. Слайд 3/);
    expect(writes).toEqual([]);
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".canvas-transfer-fields .primary")!.click());
    expect(deck.document.slides).toHaveLength(3);
    const inserted = deck.document.slides![1].id;
    expect(deck.document.nodes.slice(2).map(node => node.slideId)).toEqual([inserted, inserted]);
  });

  it("adds the whole group to a chosen slide from the selection toolbar", async () => {
    const before = await selectBoardGroup();
    await act(async () => boardTool("Добавить в презентацию").click());
    const slide = document.querySelector<HTMLButtonElement>(
      '.canvas-transfer-fields [role="combobox"][aria-label="Слайд"]',
    )!;
    await chooseSelectOption(slide, "2. Second");
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".canvas-transfer-fields .primary")!.click());
    const [first, second] = deck.document.nodes.slice(2);
    expect(first.slideId).toBe("second");
    expect(first.groupId).toBeTruthy();
    expect(first.groupId).not.toBe("pair");
    expect(second.groupId).toBe(first.groupId);
    expect(deck.document.edges).toMatchObject([
      { slideId: "second", source: first.id, target: second.id },
    ]);
    expect(board.document).toEqual(before);
    expect(writes).toEqual(["/api/boards/deck"]);
  });

  it("pastes a copied group from the active presentation tab but ignores other columns", async () => {
    const before = await selectBoardGroup();
    const data = new Map<string, string>();
    const clipboardData = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
    };
    async function send(target: Element, type: string) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: clipboardData });
      await act(async () => target.dispatchEvent(event));
      return event.defaultPrevented;
    }
    expect(await send(host.querySelector(".board-workspace")!, "copy")).toBe(true);
    await render("presentation");
    host.className = "pane-host";
    const heading = host.appendChild(document.createElement("div"));
    heading.className = "column-heading";
    heading.innerHTML = '<div class="workspace-tabs"><button role="tab" aria-selected="true">Deck</button></div>';
    const other = host.appendChild(document.createElement("div"));
    other.className = "pane-host";
    other.append(heading.cloneNode(true));
    expect(await send(other.querySelector("button")!, "paste")).toBe(false);
    expect(await send(heading.querySelector("button")!, "paste")).toBe(true);
    await act(async () => project.prepare());
    const [first, second] = deck.document.nodes.slice(2);
    expect(first.slideId).toBe("first");
    expect(second.groupId).toBe(first.groupId);
    expect(first.groupId).not.toBe("pair");
    expect(deck.document.edges).toMatchObject([
      { slideId: "first", source: first.id, target: second.id },
    ]);
    expect(board.document).toEqual(before);
    expect(writes).toEqual(["/api/boards/deck"]);
  });

  it("copies a group to a different slide's thumbnail at slide center without moving the board", async () => {
    const before = await selectBoardGroup();
    const [source, target] = host.querySelectorAll(".board-canvas");
    vi.spyOn(source, "getBoundingClientRect").mockReturnValue(rect(0, 400));
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(rect(500, 1000));
    const thumb = host.querySelector('[data-slide-id="second"] .presentation-thumbnail-slot')!;
    vi.spyOn(document, "elementFromPoint").mockReturnValue(thumb);
    await act(async () => moveSource(450, 160, true));
    await act(async () => moveSource(450, 160, false));
    expect(writes).toEqual(["/api/boards/deck"]);
    expect(board.document).toEqual(before);
    expect(flow.board.nodes![0].position).toEqual({ x: 0, y: 0 });
    const [first, second] = deck.document.nodes.slice(2);
    expect(first).toMatchObject({ slideId: "second", position: { x: 300, y: 350 } });
    expect(second).toMatchObject({ slideId: "second", position: { x: 900, y: 350 } });
    expect(first.groupId).toBeTruthy();
    expect(first.groupId).not.toBe("pair");
    expect(second.groupId).toBe(first.groupId);
    expect(deck.document.edges).toMatchObject([
      { slideId: "second", source: first.id, target: second.id },
    ]);
  });

  it("routes an across-pane drag to the presentation at release, not the preferred deck", async () => {
    const insertFragment = vi.fn(async () => {});
    registry.register("presentation", {
      ...registry.getCanvas("presentation")!,
      active: () => true,
      visible: () => true,
      containsPoint: () => false,
      insertFragment,
    }, "preferred");
    await act(async () => moveSource(750, 200, true));
    await act(async () => moveSource(750, 200, false));
    expect(insertFragment).not.toHaveBeenCalled();
    expect(writes).toEqual(["/api/boards/deck"]);
    expect(board.document.nodes[0].position).toEqual({ x: 0, y: 0 });
    expect(deck.document.nodes.at(-1)).toMatchObject({
      slideId: "first", position: { x: 50, y: 100 },
    });
  });
});
