// @vitest-environment jsdom
import { act } from "react";
import { expect, it } from "vitest";
import type { ChartSeriesItem } from "../src/client/board/model";
import type { ChartSpec } from "../src/shared/types";
import { mountBoardChart, textNodes } from "./helpers/chart-render";

const chart = mountBoardChart();
const columns = [
  { id: "x", name: "Период", type: "Int32" },
  { id: "y", name: "Продажи", type: "Float64" },
  { id: "tag", name: "Событие", type: "String" },
];
const item: ChartSeriesItem = {
  name: "Продажи",
  metricId: "y",
  data: [[1, 20], [2, 10], [3, 30]],
  displayData: [
    { x: "I", value: "20 шт.", label: "Старт" },
    { x: "II", value: "10 шт.", label: "" },
    { x: "III", value: "30 шт.", label: "Пик" },
  ],
};

function render(spec: Pick<ChartSpec, "kind"> & Partial<ChartSpec>, series = [item]) {
  return chart.render({
    columns,
    spec: { x: "x", y: ["y"], showLabels: true, labelColumn: "tag", legend: false, ...spec },
    series,
  });
}

async function tooltip(key = "Home") {
  await act(async () => {
    chart.host.querySelector('svg[role="img"]')!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true }),
    );
  });
  return chart.host.querySelector('[role="tooltip"]')?.textContent;
}

it.each(["bar", "line", "area", "scatter", "heatmap"] as const)(
  "draws column labels on a %s, omitting blank captions but retaining metric tooltips",
  async (kind) => {
    await render({ kind });
    expect(textNodes(chart.host, ".bk-value, .matrix-value")).toEqual(["Старт", "Пик"]);
    expect(await tooltip()).toContain("20 шт.");
  },
);

it("keeps labels on the matching points when lines are reordered and hides collisions", async () => {
  const line = { ...item, xCategories: ["3", "2", "1"] };
  await render({ kind: "line" }, [line, { ...line, name: "Копия" }]);
  expect(chart.host.querySelectorAll(".bk-line")).toHaveLength(2);
  expect(textNodes(chart.host, ".bk-value")).toEqual(["Пик", "Старт"]);
});

it.each(["bar", "composed", "line"] as const)(
  "keeps a sparse set of column labels on a dense %s plot without changing its data",
  async (kind) => {
    const dense: ChartSeriesItem = {
      name: item.name,
      metricId: "y",
      data: Array.from({ length: 500 }, (_, i) => [i, i === 250 ? 1000 : i + 1]),
      displayData: Array.from({ length: 500 }, (_, i) => ({
        x: String(i),
        value: i === 250 ? "1000 шт." : `${i + 1} шт.`,
        label: i === 250 ? "Пик" : `Точка ${i}`,
      })),
    };
    await render({ kind }, [dense]);
    const captions = textNodes(chart.host, ".bk-value");
    expect(captions).toContain("Пик");
    expect(captions.length).toBeGreaterThan(1);
    expect(captions.length).toBeLessThan(12);
    expect(await tooltip("End")).toContain("500 шт.");
    const path = chart.host.querySelector("path.bk-bar");
    if (kind === "bar") {
      expect(path).not.toBeNull();
      await render({ kind, labelPosition: "inside" }, [dense]);
      expect(textNodes(chart.host, ".bk-value")).toEqual([]);
    }
    await render({ kind, showLabels: false }, [dense]);
    expect(textNodes(chart.host, ".bk-value")).toEqual([]);
    if (kind === "bar") expect(chart.host.querySelector("path.bk-bar")).toBe(path);
  },
);

it("skips empty and explicitly hidden captions when sampling a crowded series", async () => {
  const dense: ChartSeriesItem = {
    name: item.name,
    metricId: "y",
    data: Array.from({ length: 100 }, (_, i) => [i, i + 1]),
    displayData: Array.from({ length: 100 }, (_, i) => ({
      x: String(i),
      value: String(i + 1),
      label: i === 20 ? "Видно" : i === 21 ? "Скрыто" : "",
    })),
    pointStyles: Array.from({ length: 100 }, (_, i) =>
      i === 21 ? { showLabel: false } : undefined,
    ),
  };
  await render({ kind: "bar", orientation: "horizontal" }, [dense]);
  expect(textNodes(chart.host, ".bk-value")).toEqual(["Видно"]);
});

it("keeps stack totals and percentage tooltips numeric when segments have labels", async () => {
  const series = [2, 8].map((n, i): ChartSeriesItem => ({
    name: String(i),
    metricId: "y",
    data: [[1, n]],
    displayData: [{ x: "I", value: n + " шт.", label: i ? "Б" : "А" }],
  }));
  const stack = { kind: "bar", series: "group", stacked: true } as const;
  await render(stack, series);
  expect(textNodes(chart.host, ".bk-stack-value")).toEqual(["А", "Б"]);
  expect(textNodes(chart.host, ".bk-stack-total")).toEqual(["10"]);
  await render({ ...stack, stackMode: "percent" }, series);
  expect(textNodes(chart.host, ".bk-stack-value")).toEqual(["А", "Б"]);
  expect(chart.host.querySelector(".bk-stack-total")).toBeNull();
  expect(await tooltip()).toMatch(/20%.*2 шт\./);
});

it("looks up calendar labels by source day, leaving the day number and metric intact", async () => {
  await render({ kind: "heatmap", heatmapLayout: "month" }, [{
    ...item, data: [["2026-06-01", 20], ["2026-06-03", 10], ["2026-06-07", 30]],
  }]);
  expect(textNodes(chart.host, '[data-date="2026-06-07"] .matrix-value')).toEqual(["Пик"]);
  expect(textNodes(chart.host, '[data-date="2026-06-07"] .matrix-day')).toEqual(["7"]);
  expect(await tooltip()).toContain("20 шт.");
});

it("renders labels on sparkline points and its latest value independently from the KPI", async () => {
  const line = { ...item, seriesStyle: { showLabel: true } };
  await render({ kind: "sparkline" }, [line]);
  expect(textNodes(chart.host, ".trend-value")).toEqual(["Старт"]);
  expect(textNodes(chart.host, ".trend-latest")).toEqual(["Пик"]);
  expect(await tooltip("End")).toContain("30 шт.");
  await render({ kind: "sparkline", kpi: { enabled: true } }, [line]);
  expect(textNodes(chart.host, ".trend-kpi-value")).toEqual(["30 шт."]);
});

it("uses the bin label in a histogram and the frequency for inspection", async () => {
  await render({ kind: "histogram", y: [] }, [{
    ...item, histogramBins: [1, 2, 3].map(lower => ({ lower, upper: lower + 1 })),
  }]);
  expect(textNodes(chart.host, ".bk-histogram-label")).toEqual(["Старт", "Пик"]);
  expect(await tooltip()).toContain("20");
});
