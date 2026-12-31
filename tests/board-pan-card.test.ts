// @vitest-environment jsdom
import { act, createElement, useContext } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlow } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";
import ArtifactNode, { BoardActions } from "../src/client/board/ArtifactNode";
import BoardPanCard from "../src/client/board/BoardPanCard";
import { CanvasCameraContext, createCanvasCamera } from "../src/client/board/board-chart-overview";
import { toArtifactFlowNode } from "../src/client/board/flow-nodes";
import { themeRoleColors } from "../src/shared/color-roles";
import type { BoardNodeData } from "../src/shared/types";
import { createEmptyVisualTable } from "../src/shared/visual-table";

afterEach(() => vi.unstubAllGlobals());

it("paints pan cards at the same bounds and with the same content as the live overview", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class {
    constructor() { throw new Error("An overview card should not watch for visibility"); }
  });
  const cards: BoardNodeData[] = [
    { kind: "shape", title: "", shape: { type: "ellipse", rotation: 30, fill: "role:accent" } },
    { kind: "shape", title: "", text: "Отчёт", shape: { type: "rectangle", fontSize: 24 } },
    { kind: "text", title: "", text: "Выводы", textStyle: { fontSize: 32, textColor: "role:positive" } },
    { kind: "note", title: "", text: "План", color: "role:warning" },
    { kind: "markdown", title: "Заголовок", text: "# Шаг 1", textStyle: { background: "#143259", padding: 9 } },
    { kind: "markdown", title: "Markdown", text: "# Шаг 2" },
    { kind: "table", title: "Итоги", subtitle: "Март", tablePadding: 8, visualTable: createEmptyVisualTable() },
  ];
  const nodes = cards.map((data, i) => toArtifactFlowNode({
    id: String(i), type: "artifact", data, position: { x: 123 * i - 70, y: 180 }, width: 240, height: 110,
  }, null));
  const camera = createCanvasCamera(0.3);
  function Scene() {
    const actions = { ...useContext(BoardActions), editable: true, roleColors: themeRoleColors.blueprint };
    return createElement(BoardActions.Provider, { value: actions },
      createElement(CanvasCameraContext.Provider, { value: camera },
        createElement(ReactFlow, {
          width: 1000, height: 600, nodes, nodeTypes: { artifact: ArtifactNode },
          defaultViewport: { x: 0, y: 0, zoom: 0.3 },
        }),
        createElement("div", { inert: true },
          ...nodes.map(node => createElement(BoardPanCard, { key: node.id, node })),
          createElement(BoardPanCard, { node: { ...nodes[0], id: "hidden", hidden: true } }),
          createElement(BoardPanCard, { node: { ...nodes[0], id: "source", data: { ...nodes[0].data, sourceOnly: true } } }),
        ),
      ),
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Scene)));
    expect(host.querySelectorAll("[data-pan-preview]")).toHaveLength(nodes.length);
    expect(host.querySelector("[data-pan-preview] :is(button, textarea, .react-flow__handle, [contenteditable], .ag-root)")).toBeNull();
    for (const node of nodes) {
      const live = host.querySelector<HTMLElement>(`.react-flow__node[data-id="${node.id}"] article`)!;
      const fast = host.querySelector<HTMLElement>(`[data-pan-preview="${node.id}"]`)!;
      const card = fast.querySelector("article")!;
      expect(parseFloat(fast.style.left)).toBeCloseTo(node.position.x);
      expect(parseFloat(fast.style.top)).toBeCloseTo(node.position.y);
      expect(card.className).toBe(live.className);
      for (const property of Array.from(live.style)) {
        if (property === "--board-action-unit" || property === "--board-resize-unit") continue;
        expect(card.style.getPropertyValue(property)).toBe(live.style.getPropertyValue(property));
      }
      expect(card.querySelector("header")?.textContent).toBe(live.querySelector("header")?.textContent);
      if (node.data.kind === "markdown") {
        expect(card.matches(node.dragHandle!)).toBe(true);
        if (node.data.title === "Markdown") expect(card.querySelector("header")).toBeNull();
      }
      expect(card.querySelector(".board-node-body")!.innerHTML).toBe(live.querySelector(".board-node-body")!.innerHTML);
    }
    expect(host.querySelector("[data-pan-preview] ellipse")?.getAttribute("fill")).toBe(themeRoleColors.blueprint.accent);
  } finally {
    await act(async () => root.unmount());
  }
});
