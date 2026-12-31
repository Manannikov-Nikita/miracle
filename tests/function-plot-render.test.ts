// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import FunctionPlot from "../src/client/board/FunctionPlot";
import type { FunctionPlotSpec } from "../src/shared/function-plot";

const spec: FunctionPlotSpec = {
  xMin: -5, xMax: 5, yMin: -3, yMax: 3,
  showX: true, showY: true, showGrid: true,
  functions: [
    { id: "sine", variable: "x", expression: "2sin(x)", color: "#1177ee", visible: true },
    { id: "curve", variable: "y", expression: "y^2", color: "#cc2255", visible: true },
    { id: "hidden", variable: "x", expression: "cos(x)", color: "#883333", visible: false },
  ],
};

function render(overrides: Partial<FunctionPlotSpec> = {}, width = 480, height = 300) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(FunctionPlot, {
    spec: { ...spec, ...overrides }, width, height, ink: "#112233",
  }));
  return host;
}

it("pairs both function orientations with their own colored curves and legend", () => {
  const host = render();
  const paths = [...host.querySelectorAll(".function-plot-curves path")];
  expect(paths.map(p => p.getAttribute("stroke"))).toEqual(["#1177ee", "#cc2255"]);
  expect(paths[0].getAttribute("d")).toMatch(/^M0 /);
  expect(paths[1].getAttribute("d")).not.toMatch(/^M0 /);
  const labels = [...host.querySelectorAll(".function-plot-legend > span")];
  expect(labels.map(el => el.textContent)).toEqual(["y = 2sin(x)", "x = y^2"]);
  expect(host.querySelector('[role="img"]')!.getAttribute("aria-label")).not.toContain("cos");
  expect(host.querySelectorAll(".function-plot-grid line").length).toBeGreaterThan(5);
  const ticks = [...host.querySelectorAll(".function-plot-axis text")].map(el => el.textContent);
  expect(ticks.filter(label => label === "0")).toHaveLength(1);
});

it("keeps the axes and grid independently switchable and clamps offscreen axes", () => {
  const host = render({ showX: false, showGrid: false, xMin: 1 });
  expect(host.querySelector('[data-axis="x"], .function-plot-grid')).toBeNull();
  expect(host.querySelector('[data-axis="y"]')?.getAttribute("transform")).toBe("translate(0 0)");
  const grid = render({ showX: false, showY: false });
  expect(grid.querySelector(".function-plot-grid")).not.toBeNull();
  expect(grid.querySelector(".function-plot-axis")).toBeNull();
  expect(grid.querySelectorAll(".function-plot-curves path")).toHaveLength(2);
});

it("keeps valid curves visible while another expression is incomplete on a small block", () => {
  const host = render({
    functions: [spec.functions[0], { ...spec.functions[1], expression: "sqrt(" }],
  }, 210, 140);
  expect(host.querySelectorAll(".function-plot-curves path")).toHaveLength(1);
  expect(host.querySelector(".function-plot-legend [data-invalid]")?.textContent).toBe("x = sqrt(");
  expect(host.innerHTML).not.toMatch(/NaN|Infinity/);
});
