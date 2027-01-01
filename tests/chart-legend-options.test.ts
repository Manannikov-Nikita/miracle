// @vitest-environment jsdom
import { act } from "react";
import { expect, it } from "vitest";
import type { Cell, ChartSpec } from "../src/shared/types";
import { chartSeries } from "../src/client/board/model";
import { mountBoardChart, textNodes } from "./helpers/chart-render";

const columns = [
  { id: "period", name: "Период", type: "String" },
  { id: "value", name: "Значение", type: "Float64" },
  { id: "group", name: "Группа", type: "String" },
  { id: "plan", name: "План · год", type: "Float64" },
  { id: "rate", name: "Доля", type: "Float64" },
];
const spec: ChartSpec = {
  kind: "bar",
  x: "period",
  y: ["value"],
  series: "group",
  stacked: true,
  legend: true,
};
const chart = mountBoardChart();
const before: Cell[][] = [
  ["A", 12, "one"],
  ["A", 3, "two"],
];
function render(rows: Cell[][], saved = spec, loading = false) {
  return chart.render({
    columns,
    spec: saved,
    series: chartSeries(columns, rows, saved),
    loading,
  });
}
const buttons = () => [
  ...chart.host.querySelectorAll<HTMLButtonElement>(".bk-legend button"),
];
function button(name: string) {
  const found = buttons().find((b) => b.title === name);
  if (!found) throw Error("Missing legend button: " + name);
  return found;
}
const toggle = (name: string) => act(async () => button(name).click());
const totals = () => textNodes(chart.host, ".bk-stack-total");

async function showTooltip() {
  const svg = chart.host.querySelector('svg[role="img"]')!;
  await act(async () =>
    svg.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    ),
  );
}
async function expectNames(names: string[], visible = names) {
  expect(buttons().map((b) => b.textContent)).toEqual(names);
  expect(buttons().map((b) => b.title)).toEqual(names);
  await showTooltip();
  expect(textNodes(chart.host, ".chart-tooltip-name")).toEqual(visible);
}

const measures: Cell[][] = [["A", 12, "Север · B2B", 15, 80]];
it("labels ungrouped metrics on one axis only when there are several", async () => {
  const plain = { ...spec, series: undefined, stacked: false };
  await render(measures, plain);
  expect(chart.host.querySelector(".bk-legend")).toBeNull();
  await showTooltip();
  expect(chart.host.querySelector(".chart-tooltip-row")?.textContent).toBe(
    "12",
  );
  await render(measures, { ...plain, y: ["value", "plan"] });
  await expectNames(["Значение", "План · год"]);
});

it("uses a chart-only name in the legend and tooltip even for a single metric", async () => {
  const named = { ...spec, metricNames: { value: "Покупки" } };
  await render(measures, { ...named, series: undefined, stacked: false });
  await expectNames(["Покупки"]);
  await render(measures, named);
  await expectNames(["Покупки · Север · B2B"]);
  await render(measures, { ...named, y: ["value", "plan"] });
  await expectNames(["Покупки · Север · B2B", "План · год · Север · B2B"]);
  await render(measures, { ...named, legend: false });
  expect(chart.host.querySelector(".bk-legend")).toBeNull();
  await render(measures, spec);
  await expectNames(["Север · B2B"]);
  expect(columns[1].name).toBe("Значение");
});

it("keeps the keys and values of independent aggregates when renaming them", () => {
  const repeated = [...columns, { ...columns[1], id: "metric:mean", name: "Среднее · Значение" }];
  const rows = [["A", 10, "Север", 15, 80, 5]];
  const saved = {
    ...spec, y: ["value", "metric:mean"],
    analysis: {
      metricSources: { "metric:mean": "value" },
      metricAggregates: { value: "sum", "metric:mean": "avg" },
    },
  } satisfies ChartSpec;
  const original = chartSeries(repeated, rows, saved);
  const renamed = chartSeries(repeated, rows, {
    ...saved, metricNames: { value: "Итого", "metric:mean": "На заказ" },
  });
  expect(renamed.map(s => s.name)).toEqual(["Итого · Север", "На заказ · Север"]);
  const values = ({ colorKey, data }: (typeof original)[number]) => ({ colorKey, data });
  expect(renamed.map(values)).toEqual(original.map(values));
});

it("keeps separators inside group and metric names, even after hiding a metric", async () => {
  await render(measures, { ...spec, y: ["plan"] });
  await expectNames(["Север · B2B"]);
  await render(measures, { ...spec, y: ["value", "plan"] });
  const names = ["Значение · Север · B2B", "План · год · Север · B2B"];
  await expectNames(names);
  await toggle(names[0]);
  await expectNames(names, [names[1]]);
});

it("distinguishes single metrics on opposite axes with and without a breakdown", async () => {
  const composed: ChartSpec = {
    kind: "composed",
    x: "period",
    y: ["value", "rate"],
    legend: true,
  };
  await render(measures, composed);
  await expectNames(["Значение", "Доля"]);
  await render(measures, { ...composed, series: "group" });
  const sides = ["Значение · Север · B2B", "Доля · Север · B2B"];
  await expectNames(sides);
  await toggle(sides[1]);
  await expectNames(sides, [sides[0]]);
});

it("keeps each metric name when the axes have different numbers of metrics", async () => {
  await render(measures, {
    ...spec,
    kind: "composed",
    stacked: false,
    y: ["value", "plan", "rate"],
    metricAxes: { value: "left", plan: "left", rate: "right" },
  });
  await expectNames([
    "Значение · Север · B2B",
    "План · год · Север · B2B",
    "Доля · Север · B2B",
  ]);
});

it("shows every histogram group and its tooltip after a saved chart had filtered matching series", async () => {
  await render(before);
  await expectNames(["one", "two"]);
  await toggle("two");
  expect(totals()).toEqual(["12"]);
  const histogram: ChartSpec = {
    kind: "histogram",
    x: "value",
    y: [],
    series: "group",
    legend: true,
    binCount: 1,
  };
  await render(before, histogram);
  expect(button("one").getAttribute("aria-pressed")).toBe("true");
  expect(button("two").getAttribute("aria-pressed")).toBe("true");
  const counts = [
    ...chart.host.querySelectorAll<SVGPathElement>(".bk-histogram-bar"),
  ].map((mark) => mark.dataset.count);
  expect(counts).toEqual(["1", "1"]);
  await expectNames(["one", "two"]);
  expect(textNodes(chart.host, ".chart-tooltip-value")).toEqual(["1", "1"]);
  await toggle("two");
  expect(button("two").getAttribute("aria-pressed")).toBe("false");
  expect(chart.host.querySelectorAll(".bk-histogram-bar")).toHaveLength(1);
  expect(textNodes(chart.host, ".chart-tooltip-name")).toEqual(["one"]);
});

it("keeps selection across resize and refresh while showing new series and recalculating visible totals", async () => {
  await render(before);
  expect(totals()).toEqual(["15"]);
  await toggle("one");
  expect(totals()).toEqual(["3"]);
  const selected = button("one");
  await chart.resize(300, 180);
  expect(button("one")).toBe(selected);
  expect(selected.getAttribute("aria-pressed")).toBe("false");
  await render(before, spec, true);
  expect(chart.host.querySelector(".chart-skeleton")).not.toBeNull();
  expect(chart.host.querySelector(".bk-bar")).toBeNull();
  await render([
    ["A", 800, "three"],
    ["A", 50, "one"],
  ]);
  expect(chart.host.querySelector(".chart-skeleton")).toBeNull();
  expect(selected.getAttribute("aria-pressed")).toBe("false");
  expect(button("three").getAttribute("aria-pressed")).toBe("true");
  expect(chart.host.querySelector('[title="two"]')).toBeNull();
  expect(totals()).toEqual(["800"]);
  await toggle("one");
  expect(totals()).toEqual(["850"]);
});
it("keeps typed groups with identical labels independently selectable", async () => {
  await render([
    ["A", 8, 1],
    ["A", 5, "1"],
  ]);
  const keys = buttons();
  expect(keys.map((b) => b.title)).toEqual(["1", "1"]);
  await act(async () => keys[0].click());
  expect(keys.map((b) => b.getAttribute("aria-pressed"))).toEqual([
    "false",
    "true",
  ]);
  expect(totals()).toEqual(["5"]);
});
it("restores all data while the legend is off and respects the prior selection when it returns", async () => {
  await render(before);
  await toggle("one");
  await toggle("two");
  expect(chart.host.querySelector(".bk-no-series")).not.toBeNull();
  expect(totals()).toEqual([]);
  await render(before, { ...spec, legend: false });
  expect(chart.host.querySelector(".bk-legend")).toBeNull();
  expect(totals()).toEqual(["15"]);
  await render(before);
  expect(chart.host.querySelector(".bk-no-series")).not.toBeNull();
  await toggle("one");
  expect(totals()).toEqual(["12"]);
});
it.each(["vertical", "horizontal"] as const)(
  "anchors %s loading stacks to the zero of the visible data",
  async (orientation) => {
    const rows: Cell[][] = [
      ["A", 10, "gain"],
      ["A", -10, "loss"],
      ["B", 2, "gain"],
      ["B", -4, "loss"],
    ];
    const saved = { ...spec, orientation };
    const bounds = async () => {
      await render(rows, saved, true);
      const shapes = [
        ...chart.host.querySelectorAll('[data-skeleton-mark="bar"] rect'),
      ];
      expect(shapes.length).toBeGreaterThan(0);
      return shapes.map((rect) => {
        const start = parseFloat(
          rect.getAttribute(orientation === "horizontal" ? "x" : "y")!,
        );
        const length = parseFloat(
          rect.getAttribute(orientation === "horizontal" ? "width" : "height")!,
        );
        return { start, end: start + length };
      });
    };
    await render(rows, saved);
    const mixed = await bounds();
    expect(mixed.some((b) => Math.abs(b.start - 50) < 0.001)).toBe(true);
    expect(mixed.some((b) => Math.abs(b.end - 50) < 0.001)).toBe(true);
    await render(rows, saved);
    await toggle("gain");
    const negatives = await bounds();
    await render(rows, saved);
    await toggle("gain");
    await toggle("loss");
    const positives = await bounds();
    for (const b of orientation === "horizontal" ? positives : negatives)
      expect(b.start).toBeCloseTo(0);
    for (const b of orientation === "horizontal" ? negatives : positives)
      expect(b.end).toBeCloseTo(100);
  },
);

it("forgets a hidden series after a completed result removes it", async () => {
  await render(before);
  await toggle("two");
  await render([before[0]]);
  await render(before);
  expect(button("two").getAttribute("aria-pressed")).toBe("true");
  expect(totals()).toEqual(["15"]);
});
