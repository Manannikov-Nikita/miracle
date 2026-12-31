// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GroupResize } from "../src/client/board/GroupResize";
import { marqueeSelection } from "../src/client/board/board-groups";
import { toArtifactFlowNode } from "../src/client/board/flow-nodes";
import { edgeBounds } from "../src/client/board/edge-appearance";
import type { BoardDocument, BoardNode } from "../src/shared/types";

const viewport = vi.hoisted(() => ({ x: 0, y: 0, zoom: 1 }));
const nodeLookup = vi.hoisted(() => new Map<string, { internals: { positionAbsolute: { x: number; y: number } } }>());
vi.mock("@xyflow/react", async load => ({
  ...await load<typeof import("@xyflow/react")>(),
  useViewport: () => viewport,
  useStore: (select: (state: { nodeLookup: typeof nodeLookup }) => unknown) => select({ nodeLookup }),
}));
vi.mock("../src/client/board/edge-appearance", { spy: true });

let host: HTMLDivElement;
let root: Root;
let source: BoardDocument;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(viewport, { x: 0, y: 0, zoom: 1 });
  nodeLookup.clear();
  host = document.createElement("div");
  root = createRoot(host);
  const card = (id: string, x: number, data: BoardNode["data"]): BoardNode => ({
    id, type: "artifact", position: { x, y: 0 }, width: 100, height: 60, data,
  });
  source = {
    schemaVersion: 1,
    nodes: [
      card("note", 0, { title: "", kind: "note" }),
      card("triangle", 120, { title: "", kind: "shape", shape: { type: "triangle", rotation: 90 } }),
      card("ellipse", 240, { title: "", kind: "shape", shape: { type: "ellipse", rotation: 30 } }),
    ],
    edges: [{ id: "arrow", source: "note", target: "triangle", bend: { x: 0, y: 300 } }],
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render(readOnly = false, dragAnchor?: BoardNode) {
  await act(async () => root.render(createElement(GroupResize, {
    source, members: source.nodes, edges: source.edges, readOnly, dragAnchor, preview: vi.fn(), commit: vi.fn(),
  })));
}

it("keeps the outline on the displayed group when XYFlow is a frame behind a rotated anchor", async () => {
  Object.assign(viewport, { x: 11, y: 42, zoom: 0.5 });
  const triangle = source.nodes[1];
  const positionAbsolute = toArtifactFlowNode(triangle, null).position;
  nodeLookup.set(triangle.id, { internals: { positionAbsolute } });
  const transform = () => host.querySelector<HTMLElement>(".board-group-bounds")!.style.transform;
  await render(false, triangle);
  const initial = transform();
  source = { ...source, nodes: source.nodes.map(node => ({
    ...node, position: { x: node.position.x + 60, y: node.position.y - 20 },
  })) };
  await render(false, source.nodes[1]);
  expect(transform()).toBe(initial);
  nodeLookup.set(triangle.id, { internals: { positionAbsolute: toArtifactFlowNode(source.nodes[1], null).position } });
  await render(false, source.nodes[1]);
  expect(transform()).not.toBe(initial);
});

it("keeps all rotated member outlines in one non-scaling path and reuses geometry during pan and zoom", async () => {
  await render();
  const outline = host.querySelector(".board-group-outlines")!;
  expect(outline.getAttribute("aria-hidden")).toBe("true");
  expect(outline.querySelectorAll("path")).toHaveLength(1);
  const path = outline.querySelector("path")!;
  expect(path.getAttribute("vector-effect")).toBe("non-scaling-stroke");
  expect(path.getAttribute("fill")).toBe("none");
  const drawing = path.getAttribute("d")!;
  expect(drawing.match(/Z/g)).toHaveLength(3);
  expect(drawing).toContain("M200 30L140 80L140 -20Z");
  expect(drawing).toContain("A50 30 30");
  expect(host.querySelectorAll(".board-group-grip")).toHaveLength(4);
  expect(host.querySelector(".react-flow__handle")).toBeNull();
  const box = host.querySelector<HTMLElement>(".board-group-bounds")!;
  const height = parseFloat(box.style.height);
  expect(height).toBeGreaterThan(300);
  Object.assign(viewport, { x: 55, y: -89, zoom: 2 });
  await render();
  expect(parseFloat(box.style.height)).toBeCloseTo(height * 2);
  expect(host.querySelector("path")).toBe(path);
  expect(path.getAttribute("d")).toBe(drawing);
  expect(edgeBounds).toHaveBeenCalledTimes(1);
});

it("outlines a locked group without controls and leaves slides with only their existing outer frame", async () => {
  await render(true);
  expect(host.querySelector(".board-group-outlines")).not.toBeNull();
  expect(host.querySelector("button")).toBeNull();
  source = { ...source, kind: "presentation" };
  await render();
  expect(host.querySelector(".board-group-outlines")).toBeNull();
  expect(host.querySelectorAll(".board-group-grip")).toHaveLength(4);
});

it("translates curves, rounded corners and lines together without rewriting the path until a member changes size", async () => {
  const [a, b, c] = source.nodes;
  source.nodes = [
    { ...a, data: { kind: "shape", title: "", shape: { type: "cloud" } } },
    { ...b, data: { kind: "shape", title: "", shape: { type: "pill" } } },
    { ...c, data: { kind: "shape", title: "", shape: { type: "line", rotation: 45 } } },
  ];
  await render();
  const box = host.querySelector<HTMLElement>(".board-group-bounds")!;
  const path = box.querySelector("path")!;
  const drawing = path.getAttribute("d")!;
  expect(drawing.match(/M/g)).toHaveLength(3);
  expect(drawing).toContain("C");
  expect(drawing).toContain("A30 30");
  const transform = box.style.transform;
  source.nodes = source.nodes.map(node => ({
    ...node, position: { x: node.position.x + 123.4, y: node.position.y - 69.8 },
  }));
  await render();
  expect(box.style.transform).not.toBe(transform);
  expect(path.getAttribute("d")).toBe(drawing);
  source.nodes = source.nodes.map(node => ({ ...node, width: 120 }));
  await render();
  expect(path.getAttribute("d")).not.toBe(drawing);
});

it("tests the actual contours of rotated shapes and diagonal lines in either drag direction", () => {
  const [a, triangle, ellipse] = source.nodes;
  const line: BoardNode = {
    ...a, data: { kind: "shape", title: "", shape: { type: "line", lineDirection: "diagonal-up" } },
  };
  const nodes = [line, triangle, ellipse].map(n => toArtifactFlowNode(n, null));
  const hit = (x: number, y: number, x2: number, y2: number) =>
    [...marqueeSelection(nodes, { x, y }, { x: x2, y: y2 })];
  expect(hit(-5, -5, 10, 10)).toEqual([]);
  expect(hit(50, 30, -5, -5)).toEqual(["note"]);
  expect(hit(208, -20, 185, 0)).toEqual([]);
  expect(hit(208, 30, 190, 31)).toEqual(["triangle"]);
  expect(hit(335, -10, 320, 0)).toEqual([]);
  expect(hit(338, 48, 320, 50)).toEqual(["ellipse"]);
});

it("ignores surrounding backgrounds, partial frames, hidden cards and data sources", () => {
  const a = source.nodes[0];
  const frame: BoardNode = {
    ...a, id: "frame", data: {
      kind: "frame", title: "",
      frame: { background: "#ffffff", layout: "free", childIds: [], padding: 0, gap: 0 },
    },
  };
  const card = toArtifactFlowNode(a, null);
  const nodes = [
    { ...card, measured: { width: 140, height: 110 } },
    toArtifactFlowNode(frame, null),
    { ...card, id: "hidden", hidden: true },
    { ...card, id: "draft", selectable: false },
    { ...card, id: "source", data: { ...card.data, sourceOnly: true } },
  ];
  const hit = (x: number, y: number, x2: number, y2: number) =>
    [...marqueeSelection(nodes, { x, y }, { x: x2, y: y2 })];
  expect(hit(5, 5, 20, 20)).toEqual([]);
  expect(hit(-5, 5, 20, 20)).toEqual(["note"]);
  expect(hit(150, 100, 140, 80)).toEqual(["note"]);
  expect(hit(0, 0, 100, 60)).toEqual(["note", "frame"]);
});
