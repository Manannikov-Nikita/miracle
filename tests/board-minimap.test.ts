// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlowProvider, useStoreApi, type ReactFlowState } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";
import BoardMiniMap from "../src/client/board/BoardMiniMap";
import type { BoardCanvasNode } from "../src/client/board/edge-flow";

afterEach(() => vi.unstubAllGlobals());

it("keeps all 1000 cards in one minimap path while navigating a culled canvas", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const scaleBy = vi.fn(), setViewportConstrained = vi.fn();
  const nodes: BoardCanvasNode[] = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i), type: "artifact", data: { kind: "text", title: "" },
    position: { x: 10 * i, y: -50 }, width: 10, height: 20,
  }));
  nodes[999].measured = { width: 100, height: 50 };
  nodes.push({ id: "anchor", type: "edge-anchor", data: {}, hidden: true,
    position: { x: -20000, y: 1 }, width: 1, height: 1 });
  const readPosition = vi.fn(() => ({ x: 0, y: -50 }));
  Object.defineProperty(nodes[0], "position", { get: readPosition });
  let store!: ReturnType<typeof useStoreApi>;
  function MapInFlow() {
    store = useStoreApi();
    return createElement(BoardMiniMap, { nodes });
  }
  try {
    await act(async () => root.render(createElement(ReactFlowProvider, {
      initialWidth: 800, initialHeight: 600, children: createElement(MapInFlow),
    })));
    const svg = host.querySelector("svg")!;
    const paths = host.querySelectorAll(".react-flow__minimap-node");
    const path = paths[0].getAttribute("d")!;
    const mask = host.querySelector(".react-flow__minimap-mask")!;
    expect(paths).toHaveLength(1);
    expect(path.split("M")).toHaveLength(1001);
    expect(path).toContain("M9990 -50h100v50h-100z");
    expect(svg.querySelector("title")?.textContent).toBe("Мини-карта доски");
    readPosition.mockClear();
    await act(async () => store.setState({
      width: 800, height: 600, transform: [-100, 40, 2],
      panZoom: { scaleBy, setViewportConstrained } as unknown as ReactFlowState["panZoom"],
    }));
    expect(mask.getAttribute("d")).toContain("M50 -20h400v300h-400z");
    expect(readPosition).not.toHaveBeenCalled();

    svg.setPointerCapture = vi.fn();
    const pointer = (type: string, clientX: number) => svg.dispatchEvent(Object.assign(
      new MouseEvent(type, { bubbles: true, clientX, clientY: 37.5 }), { pointerId: 7 },
    ));
    pointer("pointerdown", 50);
    pointer("pointermove", 60);
    pointer("pointerup", 60);
    expect(setViewportConstrained).toHaveBeenCalledTimes(1);
    expect(setViewportConstrained.mock.calls[0][0].x).toBeLessThan(-100);
    pointer("pointerdown", 60);
    pointer("pointerup", 60);
    expect(setViewportConstrained.mock.calls[1][0].x).toBeCloseTo(400 - 10090);
    svg.dispatchEvent(new WheelEvent("wheel", { deltaY: -500, cancelable: true }));
    expect(scaleBy).toHaveBeenCalledWith(2);
  } finally {
    await act(async () => root.unmount());
  }
});
