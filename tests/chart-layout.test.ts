// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { mountBoardChart } from "./helpers/chart-render";
import { readFileSync } from "node:fs";
const chartStyles = readFileSync(
  "src/client/board/chart-kit/charts.css",
  "utf8",
);
const boardStyles =
  readFileSync("src/client/board/board-base.css", "utf8") +
  readFileSync("src/client/board/board.css", "utf8");
import type { ChartSeriesItem } from "../src/client/board/model";
import type { ChartSpec } from "../src/shared/types";

const columns = [
  { id: "x", name: "Длинное название категории X", type: "String" },
  {
    id: "y",
    name: "Длинное название оси Y с дополнительными подробностями показателя",
    type: "Float64",
  },
];
const series: ChartSeriesItem[] = Array.from({ length: 24 }, (_, i) => ({
  name: `Длинное название серии ${i} с дополнительными подробностями`,
  data: [
    ["A very long category label", 10000000],
    ["Another category", 30000000],
  ],
}));
const chart = mountBoardChart();
let styles: HTMLStyleElement;
beforeEach(() => {
  styles = document.createElement("style");
  styles.textContent = `${chartStyles}\n${boardStyles}`;
  document.head.append(styles);
});
afterEach(() => styles.remove());
const base: ChartSpec = { kind: "bar", x: "x", y: ["y"], legend: true };

it.each([false, true])(
  "uses the chart context, independently of its background, until animation is set (presentation %s)",
  async (presentation) => {
    for (const animate of [undefined, true, false]) {
      await chart.render({
        spec: { ...base, animate },
        columns,
        series: series.slice(0, 1),
        presentation,
        presentationBackground: "#ffffff",
      });
      const frame = chart.host.querySelector<HTMLElement>(".bk-chart")!;
      expect(frame.dataset.animate).toBe(String(animate ?? !presentation));
      if (frame.dataset.animate === "false") {
        expect(getComputedStyle(frame.querySelector(".bk-bar")!).animation).toBe("none");
      }
    }
  },
);

it.each([
  ["top", "column"],
  ["bottom", "column-reverse"],
  ["left", "row"],
  ["right", "row-reverse"],
] as const)(
  "reserves a scrollable %s legend outside the plotting area, including after resize",
  async (legendPosition, direction) => {
    const spec = { ...base, legendPosition };
    await chart.render({ spec, columns, series });
    const frame = chart.host.querySelector<HTMLElement>(".bk-chart")!;
    const legend = frame.querySelector<HTMLElement>(
      '[role="group"][aria-label="Легенда"]',
    )!;
    expect(legend.nextElementSibling?.className).toBe("bk-plot");
    expect(getComputedStyle(frame).flexDirection).toBe(direction);
    expect(getComputedStyle(legend).overflow).toBe("auto");
    expect(getComputedStyle(legend).scrollbarWidth).toBe("none");
    expect(legend.classList.contains("nowheel")).toBe(true);
    expect(
      [...legend.querySelectorAll("button")].map((button) => button.title),
    ).toEqual(series.map((s) => s.name));
    for (const [width, height] of [
      [700, 300],
      [300, 180],
      [280, 143],
      [700, 300],
    ]) {
      await chart.resize(width, height);
      const svg = frame.querySelector("svg[role=img]")!;
      expect(svg.getAttribute("viewBox")).toBe(`0 0 ${width} ${height}`);
      expect(svg.querySelectorAll(".bk-axis-name")).toHaveLength(2);
      for (const text of svg.querySelectorAll("text")) {
        // Rotated axis titles use a local coordinate system.
        if (text.hasAttribute("transform")) continue;
        const x = Number(text.getAttribute("x")),
          y = Number(text.getAttribute("y"));
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(width);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(height);
      }
    }
    await chart.render({ spec: { ...spec, legend: false }, columns, series });
    expect(frame.querySelector(".bk-legend")).toBeNull();
    expect(frame.children).toHaveLength(1);
  },
);
it.each([
  ["start", "flex-start"],
  ["center", "safe center"],
  ["end", "safe end"],
] as const)(
  "aligns horizontal and vertical legends at %s",
  async (legendAlign, cssAlign) => {
    for (const [legendPosition, contentAlignment] of [
      ["left", "flex-start"],
      ["right", "flex-start"],
      ["top", "center"],
      ["bottom", "center"],
    ] as const) {
      await chart.render({
        spec: { ...base, legendAlign, legendPosition },
        columns,
        series,
      });
      chart.host.classList.add("board-workspace");
      const legend = chart.host.querySelector<HTMLElement>(".bk-legend")!;
      expect(getComputedStyle(legend).justifyContent).toBe(cssAlign);
      const button = legend.querySelector("button")!;
      expect(getComputedStyle(button).justifyContent).toBe(contentAlignment);
      if (legendPosition === "left" || legendPosition === "right")
        expect(getComputedStyle(legend).flexDirection).toBe("column");
    }
  },
);
it("defaults old charts to a centered legend above the plot", async () => {
  await chart.render({ spec: base, columns, series });
  expect(
    chart.host.querySelector(".bk-chart")?.getAttribute("data-legend-position"),
  ).toBe("top");
  expect(
    chart.host.querySelector(".bk-legend")?.getAttribute("data-align"),
  ).toBe("center");
});

it("preserves board scaling for short captions and keeps long horizontal ticks stable", async () => {
  const spec = { ...base, orientation: "horizontal" as const };
  const simple = [{ name: "План", data: [["Юг", 10]] }] satisfies ChartSeriesItem[];
  await chart.render({ spec, columns, series: simple });
  const frame = chart.host.querySelector(".bk-chart")!;
  expect(frame.hasAttribute("data-fit-labels")).toBe(false);
  const horizontal = { ...spec, legend: false };
  await chart.render({ spec: horizontal, columns, series });
  expect(frame.hasAttribute("data-fit-labels")).toBe(true);
  await chart.render({
    spec: { ...horizontal, categoryLabelPriority: false },
    columns,
    series,
  });
  expect(frame.hasAttribute("data-fit-labels")).toBe(false);
});

it.each(["top", "bottom", "left", "right"] as const)(
  "prioritizes long %s legends until they fit and supports compact mode",
  async (legendPosition) => {
    const spec = { ...base, legendPosition };
    await chart.render({ spec, columns, series });
    const legend = chart.host.querySelector<HTMLElement>(".bk-legend")!;
    const caption = legend.querySelector("button span:last-child")!;
    expect(legend.closest("[data-fit-labels]")).not.toBeNull();
    const side = legendPosition === "left" || legendPosition === "right";
    const limit = side ? "maxWidth" : "maxHeight";
    expect(getComputedStyle(legend)[limit]).toContain("100%");
    if (!side) {
      expect(getComputedStyle(legend).flexWrap).toBe("wrap");
      expect(getComputedStyle(caption).whiteSpace).toBe("normal");
    }
    await chart.render({
      spec: { ...spec, legendPriority: false },
      columns,
      series,
    });
    expect(getComputedStyle(legend)[limit]).toBe(side ? "35%" : "30%");
    expect(legend.closest("[data-fit-labels]")).toBeNull();
    expect(getComputedStyle(legend).flexWrap).not.toBe("wrap");
    expect(getComputedStyle(caption).whiteSpace).toBe("nowrap");
    expect(getComputedStyle(legend).overflow).toBe("auto");
  },
);

it.each(["top", "bottom"] as const)("scrolls a compact %s legend with the wheel only while it overflows", async legendPosition => {
  await chart.render({ spec: { ...base, legendPosition, legendPriority: false }, columns, series });
  const legend = chart.host.querySelector<HTMLElement>(".bk-legend")!;
  Object.defineProperty(legend, "scrollWidth", { value: 800 });
  await chart.resize(700, 300);
  const wheel = (options: WheelEventInit = {}) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40, ...options });
    legend.querySelector("button")!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(legend.hasAttribute("data-more-before")).toBe(false);
  expect(legend.hasAttribute("data-more-after")).toBe(true);
  expect(wheel({ ctrlKey: true })).toBe(false);
  expect(wheel({ deltaX: 60 })).toBe(false);
  expect(legend.scrollLeft).toBe(0);
  expect(wheel()).toBe(true);
  expect(legend.scrollLeft).toBe(40);
  expect(wheel({ deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE })).toBe(true);
  expect(legend.scrollLeft).toBe(100);
  legend.dispatchEvent(new Event("scroll"));
  expect(legend.hasAttribute("data-more-before")).toBe(true);
  expect(legend.hasAttribute("data-more-after")).toBe(false);
  await chart.resize(820, 300);
  expect(wheel()).toBe(false);
  expect(legend.hasAttribute("data-more-before")).toBe(false);
  expect(legend.hasAttribute("data-more-after")).toBe(false);
});

it.each(["left", "right"] as const)("keeps native vertical scrolling for the %s legend", async legendPosition => {
  await chart.render({ spec: { ...base, legendPosition, legendPriority: false }, columns, series });
  const legend = chart.host.querySelector<HTMLElement>(".bk-legend")!;
  Object.defineProperty(legend, "scrollHeight", { value: 600 });
  await chart.resize(700, 300);
  expect(legend.hasAttribute("data-more-after")).toBe(true);
  const wheel = new WheelEvent("wheel", { cancelable: true, deltaY: 80 });
  legend.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(false);
  legend.scrollTop = 300;
  legend.dispatchEvent(new Event("scroll"));
  expect(legend.hasAttribute("data-more-before")).toBe(true);
  expect(legend.hasAttribute("data-more-after")).toBe(false);
});

it("reserves the same label offset for plain and styled keys in a side legend", async () => {
  await chart.render({
    spec: { ...base, legendPosition: "left" },
    columns,
    series: [series[0], { ...series[1], seriesStyle: { opacity: 0.6 } }],
  });
  const legend = chart.host.querySelector(".bk-legend")!;
  const swatch = getComputedStyle(legend.querySelector(".bk-key")!);
  const styledKey = legend.querySelector("button > svg")!;
  expect(parseFloat(swatch.width) + parseFloat(swatch.marginInlineEnd)).toBe(
    Number(styledKey.getAttribute("width")),
  );
});
