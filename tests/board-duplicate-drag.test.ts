// @vitest-environment jsdom
import { pressCanvasHistory } from "./helpers/canvas-history";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReactFlowProps } from "@xyflow/react";
import type { Board } from "../src/shared/types";
import BoardWorkspace from "../src/client/board/BoardWorkspace";
import { edgeGeometry } from "../src/client/board/edge-appearance";
import { documentEdgeGeometry } from "../src/client/board/edge-geometry";

// Keep the actual workspace, history and persistence; jsdom cannot perform
// XYFlow's measured canvas drag, so deliver its documented change sequence.
const flow = vi.hoisted(() => ({
  props: {} as ReactFlowProps,
  startMarquee: (_x: number, _y: number) => {},
  moveMarquee: (_x: number, _y: number, _pan = 0) => {},
  panMarquee: (_pan: number) => {},
}));
vi.mock("@xyflow/react", async (original) => {
  const actual = await original<typeof import("@xyflow/react")>();
  const controller = {
    getZoom: () => 1,
    screenToFlowPosition: (p: { x: number; y: number }) => p,
    setViewport: async () => true,
    fitView: async () => true,
  };
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps) => {
      const store = actual.useStoreApi();
      flow.panMarquee = pan => store.setState({ transform: [pan, 20, 2] });
      flow.startMarquee = (x, y) => store.setState({
        userSelectionRect: { startX: x, startY: y, x, y, width: 0, height: 0 },
      });
      flow.moveMarquee = (x, y, pan = 0) => {
        const { startX, startY } = store.getState().userSelectionRect!;
        flow.panMarquee(pan);
        store.setState({
          userSelectionActive: true,
          userSelectionRect: {
            startX, startY,
            x: Math.min(startX, x) * 2 + pan, y: Math.min(startY, y) * 2 + 20,
            width: Math.abs(x - startX) * 2, height: Math.abs(y - startY) * 2,
          },
        });
      };
      flow.props = props;
      return props.children;
    },
    useReactFlow: () => controller,
    useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
  };
});
const response = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });

describe("Option drag copies board blocks", () => {
  let host: HTMLDivElement;
  let root: Root;
  let board: Board;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    flow.props = {};
    board = {
      id: "board",
      name: "Board",
      revision: 1,
      updatedAt: "2026-11-04T00:00:00.000Z",
      document: {
        schemaVersion: 1,
        nodes: [
          {
            id: "a",
            type: "artifact",
            position: { x: 0, y: 0 },
            width: 400,
            height: 260,
            data: {
              kind: "result",
              title: "Result",
              resultSetId: "snapshot",
              view: "table",
              source: { connectionId: "connection", sql: "select 1" },
              sourceRevision: 4,
            },
          },
          {
            id: "b",
            type: "artifact",
            position: { x: 600, y: 0 },
            data: { kind: "markdown", title: "Markdown", text: "**Context**" },
          },
          {
            id: "c",
            type: "artifact",
            position: { x: 1200, y: 0 },
            data: { kind: "note", title: "Note", text: "External" },
          },
        ],
        edges: [
          {
            id: "internal",
            source: "a",
            target: "b",
            sourceHandle: "right",
            targetHandle: "left",
            label: "Related",
            bend: { x: 10, y: 20 },
            appearance: { color: "#91cbb3" },
          },
          { id: "external", source: "b", target: "c" },
        ],
        viewport: { x: 0, y: 0, zoom: 1 },
      },
    };
    vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
      if (path === "/api/boards")
        return response([
          {
            id: board.id,
            name: board.name,
            revision: board.revision,
            updatedAt: board.updatedAt,
          },
        ]);
      if (path !== "/api/boards/board")
        throw new Error(`Unexpected request: ${path}`);
      if (options.method === "PATCH") {
        board.document = JSON.parse(options.body as string).document;
        board.revision++;
      }
      return response(board);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  async function open() {
    await act(async () =>
      root.render(
        createElement(BoardWorkspace, {
          workspaceId: "option-drag",
          onIncomingConsumed() {},
          onOpenSource() {},
          onNotify() {},
        }),
      ),
    );
  }
  const nodes = () =>
    flow.props.nodes!.filter((node) => node.type === "artifact");
  const originals = () =>
    nodes().filter((node) => ["a", "b", "c"].includes(node.id));
  const copies = () =>
    nodes().filter((node) => !["a", "b", "c"].includes(node.id));
  async function start(ids = ["a"], altKey = true) {
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mousedown", { altKey }));
      flow.props.onNodesChange!(
        ids.map((id) => ({ type: "select", id, selected: true })),
      );
    });
    await act(async () =>
      flow.props.onNodeDragStart?.(
        new MouseEvent("mousemove", { altKey }),
        nodes().find((node) => node.id === ids[0])!,
        nodes().filter((node) => ids.includes(node.id)),
      ),
    );
  }
  async function position(
    ids: string[],
    x: number,
    y: number,
    dragging: boolean,
  ) {
    await act(async () =>
      flow.props.onNodesChange!(
        ids.map((id) => ({
          type: "position",
          id,
          position: { x: x + (id === "b" ? 600 : 0), y },
          dragging,
        })),
      ),
    );
  }
  async function history(redo = false) {
    await act(async () =>
      pressCanvasHistory(host.querySelector<HTMLElement>(".board-workspace")!, redo),
    );
  }

  it("duplicates a selected free frame and moves its unselected child with it in one undo step", async () => {
    board.document.nodes[0].data = {
      kind: "frame",
      title: "Group",
      frame: {
        background: "#abcdef",
        layout: "free",
        padding: 24,
        gap: 12,
        childIds: ["b"],
      },
    };
    board.document.nodes[1].position = { x: 25, y: 40 };
    await open();
    await start();
    await position(["a"], 100, 150, true);
    await position(["a"], 150, 180, false);
    const [frame, child] = copies();
    expect((frame.data.frame as { childIds: string[] }).childIds).toEqual([
      child.id,
    ]);
    expect(frame.position).toEqual({ x: 150, y: 180 });
    expect(child.position).toEqual({ x: 175, y: 220 });
    expect(child.selected).toBe(false);
    expect(nodes()[1].position).toEqual({ x: 25, y: 40 });
    await history();
    expect(copies()).toHaveLength(0);
    await history(true);
    expect(copies().map((copy) => copy.position)).toEqual([
      frame.position,
      child.position,
    ]);
  });

  it("leaves the original snapshot fixed, moves one new identity, and saves one undoable copy", async () => {
    await open();
    const original = nodes()[0];
    await start();
    await position(["a"], 100, 150, true);
    expect(copies()).toHaveLength(1);
    const copyId = copies()[0].id;
    expect(nodes()[0].position).toEqual({ x: 0, y: 0 });
    expect(copies()[0]).toMatchObject({
      position: { x: 100, y: 150 },
      width: 400,
      height: 260,
      data: original.data,
    });
    expect(copies()[0].data).not.toBe(original.data);
    expect(copies()[0].data.source).not.toBe(original.data.source);
    await position(["a"], 250, 180, true);
    await position(["a"], 250, 180, false);
    expect(copies()).toHaveLength(1);
    expect(copies()[0]).toMatchObject({
      id: copyId,
      position: { x: 250, y: 180 },
      selected: true,
    });
    expect(nodes()[0]).toMatchObject({
      position: { x: 0, y: 0 },
      selected: false,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
    });
    expect(board.document.nodes).toHaveLength(4);
    expect(
      board.document.nodes.find((node) => node.id === copyId)?.data,
    ).toEqual(original.data);
    await history();
    expect(copies()).toHaveLength(0);
    const unchanged = nodes();
    await history();
    expect(nodes()).toEqual(unchanged);
    await history(true);
    expect(copies()[0]).toMatchObject({
      id: copyId,
      position: { x: 250, y: 180 },
    });
  });

  it("copies a selection and its internal links without attaching copies to outside nodes", async () => {
    await open();
    await start(["a", "b"]);
    await position(["a", "b"], 200, 300, true);
    await position(["a", "b"], 200, 300, false);
    await act(async () => flow.props.onNodeDragStop!(
      new MouseEvent("mouseup", { altKey: true }), nodes()[0], nodes().slice(0, 2),
    ));
    expect(nodes().filter(node => node.selected)).toEqual(copies());
    expect(originals().map((node) => node.position)).toEqual([
      { x: 0, y: 0 },
      { x: 600, y: 0 },
      { x: 1200, y: 0 },
    ]);
    expect(copies().map((node) => node.position)).toEqual([
      { x: 200, y: 300 },
      { x: 800, y: 300 },
    ]);
    const edges = flow.props.edges!;
    expect(edges).toHaveLength(3);
    const copied = edges.find(
      (edge) => !["internal", "external"].includes(edge.id),
    )!;
    expect(copied).toMatchObject({
      source: copies()[0].id,
      target: copies()[1].id,
      label: "Related",
      bend: { x: 10, y: 20 },
      appearance: { color: "#91cbb3" },
    });
    await history();
    expect(nodes()).toHaveLength(3);
    expect(flow.props.edges).toHaveLength(2);
  });

  it("preserves a marquee node group when XYFlow also selects its internal edge, while explicit edge clicks replace that group", async () => {
    board.document.edges[0].bend = { x: 900, y: 30 };
    await open();
    await act(async () => {
      flow.props.onNodesChange!([
        { type: "select", id: "a", selected: true },
        { type: "select", id: "b", selected: true },
      ]);
      flow.props.onEdgesChange!([
        { type: "select", id: "internal", selected: true },
      ]);
    });
    expect(
      nodes()
        .filter((node) => node.selected)
        .map((node) => node.id),
    ).toEqual(["a", "b"]);
    expect(
      flow.props.edges!.find((edge) => edge.id === "internal")!.selected,
    ).toBe(false);
    expect(flow.props.edges![0].data?.inSelection).toBe(true);
    expect(flow.props.edges![1].data?.inSelection).toBe(false);
    const box = host.querySelector<HTMLElement>(".board-group-bounds")!;
    expect(parseFloat(box.style.width)).toBeGreaterThan(1399);
    await act(async () =>
      flow.props.onEdgeClick?.(
        new MouseEvent("click") as any,
        flow.props.edges!.find((edge) => edge.id === "internal")!,
      ),
    );
    expect(nodes().filter((node) => node.selected)).toHaveLength(0);
    expect(
      flow.props.edges!.find((edge) => edge.id === "internal")!.selected,
    ).toBe(true);
  });

  it("previews the entire group at first contact, reverses and commits only on release", async () => {
    board.document.nodes[0].groupId = board.document.nodes[1].groupId = "drawing";
    board.document.edges.push({
      id: "group-arrow", groupId: "drawing", sourcePoint: { x: 300, y: 200 },
      targetPoint: { x: 500, y: 300 }, appearance: { width: 3, path: "straight" },
    });
    await open();
    const begin = async (x: number, y: number) => act(async () => {
      flow.startMarquee(x, y);
      flow.props.onSelectionStart!(new MouseEvent("mousedown") as any);
      flow.props.onNodesChange!([{ type: "select", id: "a", selected: true }]);
      flow.props.onEdgesChange!([{ type: "select", id: "internal", selected: true }]);
    });
    const end = async (clientX: number, clientY: number) => act(async () => {
      flow.props.onSelectionEnd!(new MouseEvent("mouseup", { clientX, clientY }) as any);
    });
    const selected = () => nodes().filter(n => n.selected).map(n => n.id);
    await begin(-10, -10);
    expect(selected()).toEqual([]);
    expect(flow.props.edges!.some(e => e.selected)).toBe(false);
    const preview = host.querySelector<SVGSVGElement>(".board-marquee-outlines")!;
    const path = preview.querySelector("path")!;
    const before = flow.props;
    await act(async () => flow.moveMarquee(0, 5));
    expect(preview.dataset.count).toBe("2");
    const d = path.getAttribute("d");
    expect(d!.match(/M/g)).toHaveLength(2);
    // Both strokes reuse the same geometry. The wider underlay keeps the
    // accent visible on a card whose fill is close to the theme colour.
    const underlay = preview.querySelector("use")!;
    expect(underlay.getAttribute("href")).toBe(`#${path.id}`);
    expect(underlay.getAttribute("stroke-width")).toBe("3.5");
    expect(path.getAttribute("stroke-width")).toBe("inherit");
    expect(path.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    const links = preview.querySelector(".board-marquee-edges")!;
    const route = (index: number) => {
      const edge = board.document.edges[index];
      return edgeGeometry(documentEdgeGeometry(edge, board.document.nodes)!, edge.appearance, edge.bend)[0];
    };
    const halos = () => [...links.querySelectorAll("path[d]")].map(p =>
      [p.getAttribute("stroke-width"), p.getAttribute("d")]);
    expect(halos()).toEqual([["6.5", route(0)], ["8", route(2)]]);
    await act(async () => flow.panMarquee(30));
    expect(links.getAttribute("transform")).toBe("translate(30 20) scale(2)");
    expect(path.getAttribute("transform")).toBe(links.getAttribute("transform"));
    expect(preview.dataset.count).toBe("0");
    expect(halos()).toEqual([]);
    await act(async () => flow.moveMarquee(5, 5, 80));
    expect(path.getAttribute("d")).toBe(d);
    expect(path.getAttribute("transform")).toBe("translate(80 20) scale(2)");
    expect(selected()).toEqual([]);
    expect(flow.props).toBe(before);
    await act(async () => flow.moveMarquee(-1, 5));
    expect(preview.dataset.count).toBe("0");
    expect(path.getAttribute("d")).toBe("");
    expect(halos()).toEqual([]);
    await end(-1, 5);
    expect(selected()).toEqual([]);
    await begin(-10, -10);
    await act(async () => flow.moveMarquee(15, 5));
    expect(path.getAttribute("d")).toBe(d);
    expect(halos()).toEqual([["6.5", route(0)], ["8", route(2)]]);
    await end(15, 5);
    expect(path.hasAttribute("d")).toBe(false);
    expect(preview.querySelector(".board-marquee-edges path[d]")).toBeNull();
    expect(host.querySelector(".board-group-outlines path")!.getAttribute("d")).toBe(d);
    expect(selected()).toEqual(["a", "b"]);
    expect(flow.props.edges!.find(e => e.id === "internal")!.data?.inSelection).toBe(true);
    expect(flow.props.edges!.find(e => e.id === "group-arrow")!.data?.inSelection).toBe(true);
    expect(flow.props.edges!.find(e => e.id === "external")!.data?.inSelection).toBe(false);
    await act(async () => flow.props.onPaneClick!(new MouseEvent("click") as any));
    // The pointer can travel beyond the most recent move by mouseup.
    await begin(500, 300);
    await end(-10, -10);
    expect(selected()).toEqual(["a", "b"]);
    expect(host.querySelectorAll(".board-group-bounds")).toHaveLength(1);
  });

  it("does not commit a cancelled marquee or swallow the next single click", async () => {
    await open();
    await act(async () => {
      flow.startMarquee(-10, -10);
      flow.props.onSelectionStart!(new MouseEvent("mousedown") as any);
      flow.moveMarquee(30, 30);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      flow.props.onSelectionEnd!(new MouseEvent("mouseup", { clientX: 1100, clientY: 400 }) as any);
    });
    expect(host.querySelector(".board-marquee-outlines path[d]")).toBeNull();
    expect(nodes().some(node => node.selected)).toBe(false);
    await act(async () => flow.props.onNodesChange!([{ type: "select", id: "c", selected: true }]));
    expect(nodes().filter(node => node.selected).map(node => node.id)).toEqual(["c"]);
  });

  it("includes loose arrows entirely inside the marquee and moves them with their group", async () => {
    board.document.edges.push(
      { id: "inside", sourcePoint: { x: 50, y: 120 }, targetPoint: { x: 550, y: 150 } },
      { id: "outside", sourcePoint: { x: 50, y: 120 }, targetPoint: { x: 1500, y: 150 } },
    );
    await open();
    await act(async () => {
      flow.startMarquee(-10, -10);
      flow.props.onSelectionStart!(new MouseEvent("mousedown") as any);
      flow.props.onNodesChange!([
        { type: "select", id: "a", selected: true },
        { type: "select", id: "b", selected: true },
      ]);
      flow.props.onSelectionEnd!(new MouseEvent("mouseup", { clientX: 1100, clientY: 400 }) as any);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Сгруппировать"]')!.click());
    const arrow = (id: string) => flow.props.edges!.find(e => e.id === id)!.data!;
    expect(arrow("inside").grouped).toBe(true);
    expect(arrow("outside").grouped).toBe(false);
    await position(["a"], 100, 40, true);
    await position(["a"], 100, 40, false);
    expect(arrow("inside").edge).toMatchObject({
      sourcePoint: { x: 150, y: 160 }, targetPoint: { x: 650, y: 190 },
    });
    expect(arrow("outside").edge).toMatchObject({ sourcePoint: { x: 50, y: 120 } });
  });

  it("uses a grouped arrow to reselect both blocks and keeps external links independent", async () => {
    await open();
    await act(async () => flow.props.onNodesChange!([
      { type: "select", id: "a", selected: true },
      { type: "select", id: "b", selected: true },
    ]));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Сгруппировать"]')!.click());
    await act(async () => flow.props.onPaneClick!(new MouseEvent("click") as any));
    expect(nodes().filter(node => node.selected)).toHaveLength(0);
    expect(flow.props.edges![0].data?.grouped).toBe(true);
    await act(async () => flow.props.onEdgeClick!(new MouseEvent("click") as any, flow.props.edges![0]));
    expect(nodes().filter(node => node.selected).map(node => node.id)).toEqual(["a", "b"]);
    expect(flow.props.edges![0].data?.inSelection).toBe(true);
    expect(flow.props.edges![1].data?.inSelection).toBe(false);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Разгруппировать"]')!.click());
    expect(flow.props.edges![0].data?.grouped).toBe(false);
  });

  it.each(["back to origin", "pointercancel"])("keeps the selection on drag %s", async reason => {
    const ids = ["a", "b"];
    await open();
    await start(ids, false);
    await position(ids, 200, 100, true);
    if (reason === "pointercancel") {
      await act(async () => window.dispatchEvent(new Event("pointercancel")));
      await position(ids, 200, 100, false);
    } else await position(ids, 0, 0, false);
    await act(async () => flow.props.onNodeDragStop!(
      new MouseEvent("mouseup"), nodes()[0], nodes().slice(0, 2),
    ));
    expect(nodes().filter(node => node.selected).map(node => node.id)).toEqual(ids);
  });

  it("does not copy on Option-click or Option keyboard moves, and normal dragging still moves the original", async () => {
    await open();
    await start();
    await act(async () =>
      flow.props.onNodeDragStop?.(
        new MouseEvent("mouseup", { altKey: true }),
        nodes()[0],
        [nodes()[0]],
      ),
    );
    expect(copies()).toHaveLength(0);
    await position(["a"], 10, 0, false);
    expect(copies()).toHaveLength(0);
    await start(["a"], false);
    await position(["a"], 100, 150, true);
    await position(["a"], 100, 150, false);
    expect(nodes()[0].position).toEqual({ x: 100, y: 150 });
    expect(copies()).toHaveLength(0);
  });

  it.each(["Escape", "blur", "pointercancel"])(
    "cancels a duplicate with %s and ignores remaining drag events",
    async (event) => {
      await open();
      await start();
      await position(["a"], 100, 150, true);
      expect(copies()).toHaveLength(1);
      await act(async () =>
        window.dispatchEvent(
          event === "Escape"
            ? new KeyboardEvent("keydown", { key: "Escape", altKey: true })
            : new Event(event),
        ),
      );
      await position(["a"], 400, 450, true);
      await position(["a"], 400, 450, false);
      expect(copies()).toHaveLength(0);
      expect(nodes()[0].position).toEqual({ x: 0, y: 0 });
      const unchanged = nodes();
      await history();
      expect(nodes()).toEqual(unchanged);
    },
  );

  it("keeps the same duplicate when Option is released during the gesture", async () => {
    await open();
    await start();
    await position(["a"], 100, 150, true);
    const id = copies()[0]?.id;
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent("keyup", { key: "Alt", altKey: false }),
      ),
    );
    await position(["a"], 300, 350, true);
    await position(["a"], 300, 350, false);
    expect(copies()).toHaveLength(1);
    expect(copies()[0]).toMatchObject({ id, position: { x: 300, y: 350 } });
    expect(nodes()[0].position).toEqual({ x: 0, y: 0 });
  });

  it("waits through a zero-displacement drag event before making a copy", async () => {
    await open();
    await start();
    await position(["a"], 0, 0, true);
    expect(copies()).toHaveLength(0);
    await position(["a"], 100, 150, true);
    await position(["a"], 100, 150, false);
    expect(copies()).toHaveLength(1);
    expect(nodes()[0].position).toEqual({ x: 0, y: 0 });
  });

  it("keeps Option resizing separate from copying", async () => {
    await open();
    await start();
    await act(async () =>
      flow.props.onNodesChange!([
        {
          type: "dimensions",
          id: "a",
          dimensions: { width: 500, height: 350 },
          setAttributes: true,
          resizing: true,
        },
        { type: "position", id: "a", position: { x: 20, y: 30 } },
      ]),
    );
    await act(async () =>
      flow.props.onNodesChange!([
        {
          type: "dimensions",
          id: "a",
          dimensions: { width: 500, height: 350 },
          resizing: false,
        },
      ]),
    );
    expect(copies()).toHaveLength(0);
    expect(nodes()[0]).toMatchObject({
      width: 500,
      height: 350,
      position: { x: 20, y: 30 },
    });
  });
});
