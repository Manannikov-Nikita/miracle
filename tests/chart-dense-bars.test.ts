// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CartesianPlot from "../src/client/board/chart-kit/CartesianPlot";
import {
  barRect,
  focusColumns,
} from "../src/client/board/chart-kit/cartesian-focus";
import { cartesianGeometry } from "../src/client/board/chart-kit/cartesian-geometry";
import { denseBarPaths } from "../src/client/board/chart-kit/dense-bars";
import { observationTicks } from "../src/client/board/chart-kit/observation-ticks";
import { chartSeries } from "../src/client/board/model";
import type { ChartSpec } from "../src/shared/types";

const columns = [
  { id: "x", name: "Категория", type: "String" },
  { id: "v", name: "Значение", type: "Float64" },
];
const colors = ["#1988af"];
function plot(
  orientation: "vertical" | "horizontal",
  count = 4800,
  groups = 6,
) {
  const spec: ChartSpec = {
    kind: "bar",
    x: "x",
    y: ["v"],
    legend: false,
    orientation,
  };
  const rows = Array.from({ length: count }, (_, i) => [
    "group-" + (i % groups),
    (Math.floor(i / groups) % 2 ? -1 : 1) * (i + 1),
  ]);
  const series = chartSeries(columns, rows, spec);
  return { columns, colors, series, spec, label: "Показатели" };
}

let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it.each(["vertical", "horizontal"] as const)(
  "draws six signed %s bar pairs while keeping all 4800 observations accessible",
  async (orientation) => {
    const props = plot(orientation);
    const g = cartesianGeometry(props, 460, 240);
    const samples = focusColumns(g);
    expect(samples).toHaveLength(6);
    expect(samples.flat()).toHaveLength(4800);
    await act(() => root.render(createElement(CartesianPlot, props)));
    const svg = host.querySelector("svg")!;
    const path = svg.querySelector("path.bk-bar")!;
    const d = path.getAttribute("d")!;
    expect(path.getAttribute("fill")).toBe(colors[0]);
    expect(svg.querySelectorAll(".bk-bar")).toHaveLength(1);
    expect(d.match(/M/g)).toHaveLength(12);
    expect(d.match(/a/g)).toHaveLength(48);
    expect(d).not.toMatch(/NaN|Infinity/);
    const ticks = svg
      .querySelector(".bk-observation-ticks path")!
      .getAttribute("d")!;
    expect(ticks).not.toMatch(/NaN|Infinity/);
    expect(ticks).toContain(g.horizontal ? "v" : "h");
    expect(ticks.match(/M/g)!.length).toBeLessThan(4800);
    for (const column of samples) {
      for (const { mark, point } of column.slice(-2)) {
        const rect = barRect(
          g,
          g.center(point.category) + mark.offset,
          point.endPx,
        );
        expect(d).toContain(
          `M${rect.x + rect.rx} ${rect.y}H${rect.x + rect.width - rect.rx}`,
        );
      }
    }
    const press = async (key: string) =>
      act(() => {
        svg.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    await press("Home");
    const value = () =>
      host.querySelector(".chart-tooltip-row[data-active] .chart-tooltip-value")
        ?.textContent;
    expect(value()).toBe("1");
    await press(g.horizontal ? "ArrowRight" : "ArrowDown");
    expect(value()).toBe("-7");
    const active = svg.querySelector("rect.bk-active-bar")!;
    const { mark, point } = samples[0][1];
    const rect = barRect(g, g.center(0) + mark.offset, point.endPx);
    for (const [name, number] of Object.entries(rect))
      expect(Number(active.getAttribute(name))).toBeCloseTo(number, 6);
    expect(active.getAttribute("fill")).toBe(colors[0]);
    expect(svg.querySelector("path.bk-bar")).toBe(path);
    await press("Escape");
    expect(svg.querySelector(".bk-active-bar")).toBeNull();
    expect(path.getAttribute("d")).toBe(d);
  },
);

it.each(["bar", "line", "area", "composed"] as const)(
  "splits a shared endpoint on a %s chart and skips unpaired values",
  (kind) => {
    const spec = { ...plot("vertical", 0).spec, kind };
    const series = chartSeries(
      columns,
      [
        ["A", 30],
        ["A", 30],
        ["B", 15],
        ["B", null],
        ["C", 10],
      ],
      spec,
    );
    const g = cartesianGeometry({ spec, series, columns, colors }, 460, 240);
    const mark = g.marks[0];
    const ink = observationTicks(g, mark);
    expect(ink.match(/M/g)).toHaveLength(2);
    expect(ink.split(` ${mark.points[0].endPx}h`)).toHaveLength(3);
    expect(focusColumns(g)[0]).toHaveLength(2);
  },
);

it("formats each repeated category once and retains every metric", () => {
  const { spec } = plot("vertical");
  const categories = [1, "1", null, "NULL"];
  const rows = Array.from({ length: 4800 }, (_, i) => [categories[i % 4], i]);
  const labels: unknown[] = [];
  const [series] = chartSeries(
    columns,
    rows,
    spec,
    (value, _, role, numericValue) => {
      if (role === "category") labels.push(value);
      return {
        text: role === "category" ? typeof value : String(numericValue),
      };
    },
  );
  expect(labels).toEqual(categories);
  expect(series.displayData).toHaveLength(4800);
  expect(series.displayData?.slice(-4).map((point) => point.x)).toEqual([
    "number",
    "string",
    "object",
    "string",
  ]);
  expect(series.displayData?.at(-1)?.value).toBe("4799");
});

it("keeps every distinct category in the path and preserves null and zero gaps", () => {
  const props = plot("vertical", 1000, 1000);
  props.series[0].data[0][1] = null;
  props.series[0].data[1][1] = 0;
  const g = cartesianGeometry(props, 460, 240);
  expect(
    denseBarPaths(g, props.spec)?.get(g.marks[0])?.match(/M/g),
  ).toHaveLength(998);
  expect(focusColumns(g)).toHaveLength(1000);
});

it("retains individual bars for small charts, visible labels and authored paints", () => {
  for (const count of [128, 4800]) {
    const props = plot("horizontal", count);
    const paths = () =>
      denseBarPaths(cartesianGeometry(props, 460, 240), props.spec);
    if (count === 128) {
      expect(paths()).toBeUndefined();
      continue;
    }
    props.spec.showLabels = true;
    expect(paths()).toBeUndefined();
    props.spec.showLabels = false;
    props.series[0].pointStyles = [{ color: "#cc0000" }];
    expect(paths()).toBeUndefined();
    props.series[0].pointStyles = undefined;
    props.series[0].seriesStyle = { opacity: 0.4 };
    expect(paths()).toBeUndefined();
  }
});
