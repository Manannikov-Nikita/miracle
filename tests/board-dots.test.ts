// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlowProvider, useStoreApi } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";
import BoardDots from "../src/client/board/BoardDots";

afterEach(() => vi.unstubAllGlobals());

it("thins the board grid without shifting dots, rerendering its parent or changing slide dots", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  let store!: ReturnType<typeof useStoreApi>;
  let renders = 0;
  function Scene({ presentation }: { presentation: boolean }) {
    renders++;
    store = useStoreApi();
    return createElement(BoardDots, { color: "red", presentation });
  }
  const show = (presentation: boolean) => act(async () => root.render(
    createElement(ReactFlowProvider, { children: createElement(Scene, { presentation }) }),
  ));
  const check = (gap: number, diameter: number) => {
    const tile = host.querySelector("pattern")!;
    const dot = tile.querySelector("circle")!;
    const [x, y, zoom] = store.getState().transform;
    expect(Number(tile.getAttribute("width"))).toBeCloseTo(gap);
    expect(Number(tile.getAttribute("height"))).toBeCloseTo(gap);
    expect(Number(dot.getAttribute("r")) * 2).toBeCloseTo(diameter);
    const shift = tile.getAttribute("patternTransform")!.slice("translate(".length, -1).split(",").map(Number);
    // The original 24-unit tile has a dot at (0.5, 0.5) and is offset by -12.
    for (const [i, axis] of ["x", "y"].entries()) {
      const centre = Number(tile.getAttribute(axis)) + shift[i] + Number(dot.getAttribute("c" + axis));
      expect(centre).toBeCloseTo([x, y][i] % gap - 11.5 * zoom);
    }
  };
  try {
    await show(false);
    check(24, 1);
    for (const [zoom, pitch] of [[2, 48], [0.75, 18], [0.5, 24], [0.25, 24], [0.15, 28.8]]) {
      await act(async () => store.setState({ transform: [0, 0, zoom] }));
      check(pitch, Math.max(1, zoom));
      await act(async () => store.setState({ transform: [-103, 91, zoom] }));
      check(pitch, Math.max(1, zoom));
    }
    expect(renders).toBe(1);
    await show(true);
    check(3.6, 0.15);
  } finally {
    await act(async () => root.unmount());
  }
});
