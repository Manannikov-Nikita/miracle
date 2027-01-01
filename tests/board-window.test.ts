// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlowProvider, useStoreApi } from "@xyflow/react";
import { expect, it, vi } from "vitest";
import type { BoardNode } from "../src/shared/types";
import { toBoardFlow } from "../src/client/board/edge-flow";
import {
  boardView, createPanWindow, nextBoardBatch, useBoardWindow, useWindowedBoard, visibleSnapNodes, windowBoard,
} from "../src/client/board/board-window";

const view = { width: 400, height: 200, transform: [-200, -100, 2] as [number, number, number] };
const node = (id: string, x: number, y = 60): BoardNode => ({
  id, type: "artifact", data: { kind: "text", title: id },
  position: { x, y }, width: 40, height: 30,
});

it("reuses preview bounds on reversals and drops the path of a distant jump", () => {
  const pan = createPanWindow();
  const changed = vi.fn();
  const off = pan.subscribe(changed);
  pan.extend(view);
  const original = pan.snapshot();
  pan.extend({ ...view, transform: [-220, -100, 2] });
  expect(pan.snapshot()).toBe(original);
  pan.extend({ ...view, transform: [-600, -100, 2] });
  pan.extend(view);
  expect(changed).toHaveBeenCalledTimes(2);
  pan.extend({ ...view, transform: [-10000, 0, 2] });
  expect(pan.snapshot()!.area.x).toBeGreaterThan(4800);
  off();
  pan.clear();
  expect(pan.snapshot()).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(3);
});

it("keeps the editor window stable during a swipe, restores the pressed card first, and cancels on zoom", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const nodes = [node("start", 20), ...Array.from({ length: 64 }, (_, i) => node(String(i), 5000 + i * 5))];
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [] }, new Set());
  const pan = createPanWindow();
  let shown!: typeof graph;
  let store!: ReturnType<typeof useStoreApi>;
  function Scene() {
    store = useStoreApi();
    shown = useWindowedBoard(graph, "board", null, pan);
    return null;
  }
  const move = (x: number, zoom = 1) => act(async () => store.setState({ ...view, transform: [-x, 0, zoom] }));
  try {
    await act(async () => root.render(createElement(ReactFlowProvider, { children: createElement(Scene) })));
    await move(0);
    const first = shown;
    pan.moving = true;
    await move(5000);
    expect(shown).toBe(first);
    expect(windowBoard(graph, pan.snapshot()!.area, null).nodes).toHaveLength(64);
    await act(async () => pan.finish({ x: 5001, y: 65, right: 5002, bottom: 66 }));
    // The press synchronously restores only the hit stack. Old nodes are
    // retired next frame to keep the gesture fast and preserve layer order.
    expect(shown.nodes.map(n => n.id)).toEqual(["start", "0"]);
    expect(pan.snapshot()).toBeDefined();
    await act(async () => vi.advanceTimersByTimeAsync(136));
    expect(shown.nodes).toHaveLength(64);
    expect(pan.snapshot()).toBeUndefined();
    pan.moving = true;
    await move(0);
    expect(pan.snapshot()).toBeDefined();
    await move(0, 0.3);
    expect(pan.snapshot()).toBeUndefined();
    expect(shown.nodes).toEqual(first.nodes);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps a pinch on the preview layer, activates the pressed stack and trims after zooming back in", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const nodes = [node("start", 20), ...Array.from({ length: 120 }, (_, i) => node(String(i), 1200 + i * 5))];
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [] }, new Set());
  const pan = createPanWindow();
  let shown!: typeof graph;
  let store!: ReturnType<typeof useStoreApi>;
  function Scene() {
    store = useStoreApi();
    shown = useWindowedBoard(graph, "board", null, pan);
    return null;
  }
  const zoom = (z: number) => act(async () => store.setState({ ...view, transform: [0, 0, z] }));
  try {
    await act(async () => root.render(createElement(ReactFlowProvider, { children: createElement(Scene) })));
    await zoom(1);
    const first = shown;
    pan.moving = pan.zooming = true;
    await zoom(0.35);
    await zoom(0.2);
    expect(shown).toBe(first);
    expect(windowBoard(graph, pan.snapshot()!.area, null).nodes).toHaveLength(121);
    await act(async () => pan.finish({ x: 1201, y: 62, right: 1202, bottom: 63 }));
    expect(shown.nodes.map(n => n.id)).toEqual(["start", "0"]);
    expect(pan.zooming).toBe(false);
    // Interrupt restoration before the farthest visible card mounts.
    await act(async () => vi.advanceTimersByTimeAsync(17));
    const partial = shown;
    expect(partial.nodes.length).toBeLessThan(121);
    pan.moving = pan.zooming = true;
    await zoom(0.21);
    await act(async () => vi.advanceTimersByTimeAsync(60));
    expect(shown).toBe(partial);
    expect(windowBoard(graph, pan.snapshot()!.area, null).nodes).toHaveLength(121);
    await act(async () => pan.finish());
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(shown.nodes).toHaveLength(121);
    expect(pan.snapshot()).toBeUndefined();
    pan.moving = pan.zooming = true;
    await zoom(1);
    expect(shown.nodes).toHaveLength(121);
    expect(pan.snapshot()).toBeUndefined();
    await act(async () => pan.finish());
    expect(shown.nodes).toEqual(first.nodes);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps the overscan out of snapping, including rotated text and expanded tables at the boundary", () => {
  const rotated = node("rotated", 140, 160);
  rotated.width = 120;
  rotated.data.rotation = 90;
  const table = node("table", 0);
  table.data.kind = "table";
  const nodes = [node("outside", 60), node("partial", 61), rotated, table, node("moving", 900)];
  const tables = { scope: "a", heights: new Map(), widths: new Map([["table", 120]]) };
  expect(boardView(view)).toEqual({ x: 100, y: 50, right: 300, bottom: 150 });
  expect(visibleSnapNodes(nodes, view, tables, new Set(["moving"])).map(n => n.id))
    .toEqual(["partial", "rotated", "table", "moving"]);
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [] }, new Set());
  expect(windowBoard(graph, boardView(view, 360), null).nodes.map(n => n.id))
    .toEqual(["outside", "partial", "rotated", "table"]);
});

it("keeps offscreen connections within the selection ready to move with the group", () => {
  const graph = toBoardFlow({ schemaVersion: 1, nodes: [node("a", 900), node("b", 1200), node("c", 1500)], edges: [
    { id: "inside", source: "a", target: "b" }, { id: "outside", source: "b", target: "c" },
  ] }, new Set(["a", "b"]));
  const shown = windowBoard(graph, { x: 0, y: 0, right: 200, bottom: 200 }, null);
  expect(shown.nodes.map(n => n.id)).toEqual(["a", "b"]);
  expect(shown.edges.map(item => item.edge.id)).toEqual(["inside"]);
});

it("preserves selected, dragged and draft nodes even while the viewport is changing", () => {
  const nodes = ["selected", "moving", "draft", "far"].map(id => node(id, 900));
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [] }, new Set(["selected"]));
  graph.nodes[1].dragging = true;
  graph.nodes[2].selectable = false;
  expect(windowBoard(graph, undefined, null).nodes.map(n => n.id)).toEqual(["selected", "moving", "draft"]);
  expect(graph.nodes).toHaveLength(4);
});

it("restores the top of a deep stack on press without publishing the whole stack", () => {
  const nodes = Array.from({ length: 60 }, (_, i) => node(String(i), 50));
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [] }, new Set());
  graph.nodes[3].zIndex = 5;
  graph.nodes[59].zIndex = -100;
  const first = nextBoardBatch(graph, graph, undefined, { x: 0, y: 0, right: 200, bottom: 200 },
    null, 3, 0, { x: 51, y: 62, right: 52, bottom: 63 });
  expect(first.nodes.map(n => n.id)).toEqual(["3", "57", "58"]);
});

it("fills the centre first without changing stacking or leaving arrows without endpoints", () => {
  const nodes = Array.from({ length: 200 }, (_, i) => node(String(i), 100 + i, 100));
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [
    { id: "selected", source: "1", target: "199" },
    { id: "later", source: "100", target: "198" },
  ] }, new Set(["0"]));
  const area = boardView(view);
  const all = windowBoard(graph, area, null);
  expect(all.nodes).toBe(graph.nodes);
  expect(all.edges).toBe(graph.edges);
  const first = nextBoardBatch(graph, graph, undefined, area, "selected");
  expect(first.nodes.length).toBeLessThan(100);
  expect(first.nodes.map(n => n.id)).toEqual(expect.arrayContaining(["0", "1", "199", "100"]));
  expect(first.edges.map(e => e.edge.id)).toEqual(["selected"]);
  let batch = first;
  for (let i = 0; i < 10 && batch !== graph; i++) {
    const order = batch.nodes.map(n => Number(n.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    batch = nextBoardBatch(graph, graph, batch, area, "selected");
  }
  expect(batch).toBe(graph);
  const small = { nodes: graph.nodes.slice(0, 3), edges: [] };
  const shrinking = nextBoardBatch(graph, small, graph, area, null);
  expect(shrinking.nodes.length).toBeGreaterThan(small.nodes.length);
  expect(shrinking.nodes.length).toBeLessThan(graph.nodes.length);
  expect(nextBoardBatch(small, small, shrinking, area, null).nodes).toEqual(small.nodes);
});

it("includes a long crossing arrow in the first batch even when its endpoints are far away", () => {
  const nodes = Array.from({ length: 200 }, (_, i) => node(String(i), 100 + i));
  nodes.push(node("left", -8000), node("right", 8000));
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [
    { id: "cross", source: "left", target: "right" },
  ] }, new Set());
  const area = boardView(view);
  const first = nextBoardBatch(graph, windowBoard(graph, area, null), undefined, area, null);
  expect(first.edges).toEqual(graph.edges);
  expect(first.nodes.map(n => n.id)).toEqual(expect.arrayContaining(["left", "right"]));
  expect(first.nodes.length).toBeLessThan(100);
});

it("reuses each visible list across pan boundaries but publishes arrivals, edits and stacking changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let graph = toBoardFlow({ schemaVersion: 1,
    nodes: [node("a", 100), node("b", 300), node("c", 1000), node("d", 3000), node("e", 3100)],
    edges: [{ id: "ab", source: "a", target: "b" }, { id: "de", source: "d", target: "e" }],
  }, new Set());
  let shown!: typeof graph;
  let store!: ReturnType<typeof useStoreApi>;
  function Scene() {
    store = useStoreApi();
    shown = useWindowedBoard(graph, "board", null);
    return null;
  }
  const render = () => act(async () => root.render(createElement(ReactFlowProvider,
    { children: createElement(Scene) })));
  const pan = (x: number) => act(async () => store.setState({ ...view, transform: [-x, 0, 1] }));
  try {
    await render();
    await pan(0);
    const first = shown;
    expect(first.nodes.map(n => n.id)).toEqual(["a", "b"]);
    expect(first.edges.map(e => e.edge.id)).toEqual(["ab"]);
    await pan(180);
    expect(shown.nodes).toBe(first.nodes);
    expect(shown.edges).toBe(first.edges);
    await pan(360);
    expect(shown.nodes.map(n => n.id)).toEqual(["a", "b", "c"]);
    expect(shown.edges).toBe(first.edges);

    const three = shown;
    const edge = { ...graph.edges[0], edge: { ...graph.edges[0].edge, label: "New" } };
    graph = { ...graph, edges: [edge, graph.edges[1]] };
    await render();
    expect(shown.nodes).toBe(three.nodes);
    expect(shown.edges[0]).toBe(edge);
    const changed = shown;
    const moved = { ...graph.nodes[0], position: { x: 95, y: 60 } };
    graph = { ...graph, nodes: [moved, ...graph.nodes.slice(1)] };
    await render();
    expect(shown.nodes[0]).toBe(moved);
    expect(shown.edges).toBe(changed.edges);
    graph = { ...graph, nodes: [graph.nodes[1], moved, ...graph.nodes.slice(2)] };
    await render();
    expect(shown.nodes.map(n => n.id)).toEqual(["b", "a", "c"]);
    await pan(3000);
    expect(shown.nodes.map(n => n.id)).toEqual(["d", "e"]);
    expect(shown.edges.map(e => e.edge.id)).toEqual(["de"]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("cancels the old window on a pan, edit, or board switch and finishes the current one", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const nodes = Array.from({ length: 240 }, (_, i) => node(String(i), (i < 120 ? 0 : 5000) + i));
  let graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [] }, new Set());
  let shown!: typeof graph;
  let store!: ReturnType<typeof useStoreApi>;
  function Scene({ scope }: { scope: string }) {
    store = useStoreApi();
    shown = useWindowedBoard(graph, scope, null);
    return null;
  }
  const render = (scope: string) => act(async () => root.render(createElement(ReactFlowProvider,
    { children: createElement(Scene, { scope }) })));
  try {
    await render("a");
    await act(async () => store.setState({ ...view, transform: [0, 0, 1] }));
    expect(shown.nodes.length).toBeGreaterThan(0);
    expect(shown.nodes.length).toBeLessThan(120);
    const firstBatch = shown;
    await act(async () => store.setState({ transform: [-180, 0, 1] }));
    expect(shown.nodes).toBe(firstBatch.nodes);
    await act(async () => vi.advanceTimersByTimeAsync(17));
    expect(shown.nodes.length).toBeGreaterThan(firstBatch.nodes.length);
    expect(shown.edges).toBe(firstBatch.edges);
    await act(async () => store.setState({ transform: [-5000, 0, 1] }));
    graph = toBoardFlow({ schemaVersion: 1, nodes: nodes.slice(121), edges: [] }, new Set(["239"]));
    await render("a");
    expect(shown.nodes.some(n => n.id === "239")).toBe(true);
    expect(shown.nodes.every(n => Number(n.id) > 120)).toBe(true);
    await render("b");
    for (let i = 0; i < 6; i++) await act(async () => vi.advanceTimersByTimeAsync(17));
    expect(shown.nodes).toEqual(graph.nodes);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps crossing and displaced edges with their anchors, and skips unrelated offscreen edges", () => {
  const loose = { sourcePoint: { x: 120, y: 500 }, targetPoint: { x: 160, y: 500 } };
  const graph = toBoardFlow({ schemaVersion: 1, nodes: [node("a", -500), node("b", 500)], edges: [
    { id: "cross", source: "a", target: "b" },
    { id: "far", ...loose },
    { id: "bend", ...loose, bend: { x: 0, y: -400 } },
    { id: "label", ...loose, label: "here", labelOffset: { x: 0, y: -400 } },
  ] }, new Set());
  const result = windowBoard(graph, boardView(view), null);
  expect(result.edges.map(({ edge }) => edge.id)).toEqual(["cross", "bend", "label"]);
  expect(result.nodes.map(n => n.id)).toEqual(result.edges.flatMap(e => [e.source, e.target]));
  expect(windowBoard(graph, boardView(view), "far").edges).toHaveLength(4);
});

it("stages a dense incoming strip on a short pan and drops it on reversal", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const nodes = [node("here", 250), ...Array.from({ length: 32 }, (_, i) => node(String(i), 800 + i))];
  const graph = toBoardFlow({ schemaVersion: 1, nodes, edges: [] }, new Set());
  let shown!: typeof graph;
  let store!: ReturnType<typeof useStoreApi>;
  function Scene() {
    store = useStoreApi();
    shown = useWindowedBoard(graph, "pan", null);
    return null;
  }
  const pan = (x: number) => act(async () => store.setState({ ...view, transform: [-x, 0, 1] }));
  try {
    await act(async () => root.render(createElement(ReactFlowProvider, { children: createElement(Scene) })));
    await pan(0);
    expect(shown.nodes.map(n => n.id)).toEqual(["here"]);
    await pan(180);
    expect(shown.nodes.length).toBeGreaterThan(1);
    expect(shown.nodes.length).toBeLessThan(nodes.length);
    await pan(0);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(shown.nodes.map(n => n.id)).toEqual(["here"]);
    await pan(180);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(shown.nodes).toEqual(graph.nodes);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("trims previews only after zoom settles and immediately mounts a new region on a long pan", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let area: ReturnType<typeof boardView> | undefined;
  let store!: ReturnType<typeof useStoreApi>;
  function Scene() {
    store = useStoreApi();
    area = useBoardWindow("board")?.area;
    return null;
  }
  try {
    await act(async () => root.render(createElement(ReactFlowProvider, { children: createElement(Scene) })));
    await act(async () => store.setState({ ...view, transform: [0, 0, 1] }));
    const first = area;
    await act(async () => store.setState(view));
    await act(async () => vi.advanceTimersByTimeAsync(149));
    expect(area).toBe(first);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(area).toEqual(boardView(view, 360));
    await act(async () => store.setState({ transform: [-5000, 0, 2] }));
    expect(area?.x).toBe(2320);
    const overview: typeof view = { ...view, transform: [0, 0, 0.35] };
    await act(async () => store.setState(overview));
    expect(area).toEqual(boardView(overview, 112));
    await act(async () => store.setState({ transform: [-80, 0, 0.35] }));
    expect(area?.x).toBe((80 - 112) / 0.35);
    const detail: typeof view = { ...view, transform: [0, 0, 0.6] };
    await act(async () => store.setState(detail));
    expect(area).toEqual(boardView(detail, 360));
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
