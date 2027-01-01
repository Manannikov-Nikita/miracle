// @vitest-environment jsdom
import { act, createElement, useContext } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import BoardPanEdge from "../src/client/board/BoardPanEdge";
import { BoardActions } from "../src/client/board/board-actions";
import { edgeGeometry } from "../src/client/board/edge-appearance";
import { hasDenseEdgeLayer, toBoardFlow } from "../src/client/board/edge-flow";
import { documentEdgeGeometry } from "../src/client/board/edge-geometry";
import { themeRoleColors } from "../src/shared/color-roles";
import type { BoardEdge, BoardNode } from "../src/shared/types";

const nodes: BoardNode[] = [{
  id: "shape", type: "artifact", position: { x: 30, y: 80 }, width: 200, height: 100,
  data: { kind: "shape", title: "", shape: { type: "rectangle", rotation: 90 } },
}, {
  id: "text", type: "artifact", position: { x: 500, y: 420 }, width: 240, height: 120,
  data: { kind: "text", title: "" },
}];

function Scene({ edges, sceneNodes = nodes }: { edges: BoardEdge[]; sceneNodes?: BoardNode[] }) {
  const value = { ...useContext(BoardActions), roleColors: themeRoleColors.blueprint };
  const flow = toBoardFlow({ schemaVersion: 1, nodes: sceneNodes, edges }, new Set());
  const node = (id: string) => flow.nodes.find(n => n.id === id)!;
  return createElement(BoardActions.Provider, { value }, flow.edges.map(({ edge, source, target }) =>
    createElement(BoardPanEdge, { key: edge.id, edge, source: node(source), target: node(target) })));
}

afterEach(() => vi.unstubAllGlobals());

it("keeps aligned connectors cheap and detects dense curves or selected strokes", () => {
  const sceneNodes: BoardNode[] = Array.from({ length: 64 }, (_, i) => ({
    ...nodes[1], id: String(i), position: { x: i * 320, y: 0 },
  }));
  const edges: BoardEdge[] = sceneNodes.slice(1).map(({ id }, i) => ({
    id: "edge-" + i, source: String(i), target: id, appearance: { path: "bezier" },
  }));
  const doc = { schemaVersion: 1 as const, nodes: sceneNodes, edges };
  expect(hasDenseEdgeLayer(toBoardFlow(doc, new Set()))).toBe(false);
  expect(hasDenseEdgeLayer(toBoardFlow(doc, new Set(sceneNodes.map(n => n.id))))).toBe(true);
  const staggered = sceneNodes.map((n, i) => ({ ...n, position: { ...n.position, y: i % 2 * 20 } }));
  expect(hasDenseEdgeLayer(toBoardFlow({ ...doc, nodes: staggered }, new Set()))).toBe(true);
});

it("renders attached, loose and bent pan arrows without an XYFlow provider or interaction layer", async () => {
  const edges: BoardEdge[] = [
    { id: "elbow", source: "shape", target: "text", bend: { x: 45, y: -56 },
      appearance: { color: "role:accent", startArrow: true, width: 3, line: "dashed" } },
    { id: "curve", sourcePoint: { x: -250, y: 20 }, target: "shape", targetHandle: "top",
      appearance: { path: "bezier" } },
    { id: "line", sourcePoint: { x: -100, y: 70 }, targetPoint: { x: 300, y: 70 },
      appearance: { path: "straight", endArrow: false } },
  ];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(createElement(Scene, { edges })));
    const paths = [...host.querySelectorAll<SVGPathElement>(".react-flow__edge-path")];
    expect(paths.map(p => p.getAttribute("d"))).toEqual(edges.map(edge =>
      edgeGeometry(documentEdgeGeometry(edge, nodes)!, edge.appearance, edge.bend)[0]));
    expect(host.querySelector(".react-flow__edge-interaction, button, input")).toBeNull();
    const markers = host.querySelectorAll("marker");
    expect(markers).toHaveLength(2);
    expect(markers[0].querySelector("path")?.getAttribute("fill")).toBe(themeRoleColors.blueprint.accent);
    expect(paths[0].style.strokeDasharray).toBe("12 9");
    expect(paths[0].getAttribute("marker-start")).toBe(`url(#${markers[0].id})`);
    expect(paths[0].getAttribute("marker-end")).toBe(`url(#${markers[0].id})`);
    expect(paths[1].getAttribute("marker-end")).toBe(`url(#${markers[1].id})`);
    expect(paths[2].hasAttribute("marker-end")).toBe(false);
  } finally {
    await act(() => root.unmount());
  }
});

it("reuses label distances on reentry and invalidates them when the path moves", async () => {
  const edge: BoardEdge = {
    id: "label", sourcePoint: { x: 100, y: 480 }, target: "text",
    appearance: { path: "straight" }, label: "Переход", labelPosition: 0.25, labelOffset: { x: 6, y: -4 },
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const measure = vi.fn((distance: number) => ({ x: 100 + distance, y: 480 }));
  const length = vi.fn(() => 400);
  Object.defineProperties(SVGElement.prototype, {
    getTotalLength: { configurable: true, value: length },
    getPointAtLength: { configurable: true, value: measure },
  });
  try {
    const render = (edges: BoardEdge[], sceneNodes = nodes) =>
      act(() => root.render(createElement(Scene, { edges, sceneNodes })));
    await render([edge]);
    await render([]);
    await render([edge]);
    const label = host.querySelector<HTMLElement>(".board-edge-label")!;
    expect(label.textContent).toBe("Переход");
    expect(label.style.left).toBe("206px");
    expect(label.style.top).toBe("476px");
    expect(label.style.transform).toBe("");
    expect(measure).toHaveBeenCalledTimes(1);
    length.mockReturnValue(500);
    await render([edge], [{ ...nodes[1], position: { x: 600, y: 420 } }]);
    expect(measure).toHaveBeenCalledTimes(2);
    expect(label.style.left).toBe("231px");
    // Automatic paths with opposing handles have an exact half-length
    // anchor. Neither the preview nor the live handoff needs to read SVG.
    for (const path of ["straight", "bezier", "smoothstep"] as const) {
      const centered: BoardEdge = {
        id: "middle", sourcePoint: { x: 100, y: 480 }, target: "text", targetHandle: "left",
        sourceHandle: "right", appearance: { path }, label: "Центр",
      };
      await render([centered]);
      const caption = host.querySelector<HTMLElement>(".board-edge-label")!;
      expect(caption.style.left).toBe("300px");
      expect(caption.style.top).toBe("480px");
      expect(measure).toHaveBeenCalledTimes(2);
    }
  } finally {
    await act(() => root.unmount());
    Reflect.deleteProperty(SVGElement.prototype, "getTotalLength");
    Reflect.deleteProperty(SVGElement.prototype, "getPointAtLength");
  }
});
