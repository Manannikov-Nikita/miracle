// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { chartSpecSchema } from "../src/shared/board-schema";
import type { ChartSpec } from "../src/shared/types";
import { createTableSpec } from "../src/shared/tableModel";
import {
  chartTableData,
  tableChartSeries,
} from "../src/client/board/chartTableModel";
import { chartSeries } from "../src/client/board/model";
import * as client from "../src/client/api";
import { Chart } from "../src/client/board/ResultView";
import ChartAxisControls from "../src/client/board/ChartAxisControls";
import {
  chartPercentWarning,
  formatAxisNumber,
  resolvedChartFormat,
} from "../src/client/board/chart-number";
import { cartesianGeometry } from "../src/client/board/chart-kit/cartesian-geometry";
import { scatterGeometry } from "../src/client/board/chart-kit/scatter-geometry";
import {
  histogramGeometry,
  histogramRange,
} from "../src/client/board/chart-kit/histogram-display";
import { mountBoardChart, textNodes } from "./helpers/chart-render";

const columns = [
  { id: "day", name: "День", type: "String" },
  { id: "revenue", name: "Выручка", type: "Float64" },
  { id: "rate", name: "Доля", type: "Float64" },
];
const rows = [
  ["А", 1000000, 12],
  ["Б", 1500000, 30],
  ["В", 2000000, 50],
];
const spec: ChartSpec = {
  kind: "bar",
  x: "day",
  y: ["revenue"],
  legend: true,
  showLabels: true,
};
const colors = ["#ffffff", "#000000"];
function plot(saved: ChartSpec) {
  return {
    spec: saved,
    columns,
    colors,
    series: chartSeries(columns, rows, saved),
  };
}

it("validates optional bounds, precision, units and the new percent mode on saved charts", () => {
  const saved = {
    ...spec,
    numberFormat: "percent100",
    axisSettings: {
      left: {
        min: -20,
        max: 30,
        step: 2.5,
        scale: "million",
        unit: "₽",
        decimals: 3,
      },
    },
  };
  expect(chartSpecSchema.parse(saved)).toEqual(saved);
  expect(chartSpecSchema.parse(spec)).toEqual(spec);
  for (const left of [
    { min: 1, max: 1 },
    { min: 2, max: 1 },
    { min: Infinity },
    { step: 0 },
    { step: -1 },
    { scale: "other" },
    { decimals: 2.5 },
    { decimals: 9 },
    { unit: "x".repeat(21) },
  ]) {
    expect(
      chartSpecSchema.safeParse({ ...spec, axisSettings: { left } }).success,
    ).toBe(false);
  }
  expect(
    chartSpecSchema.safeParse({ ...spec, axisSettings: { z: { step: 1 } } })
      .success,
  ).toBe(false);
});

it.each(["horizontal", "vertical"] as const)(
  "projects %s bars inside manual bounds and reports cropped marks",
  (orientation) => {
    const chart = plot({
      ...spec,
      orientation,
      axisSettings: { left: { min: 500000, max: 1500000, step: 250000 } },
    });
    const g = cartesianGeometry(chart, 700, 400);
    expect(g.ticks).toEqual([500000, 750000, 1000000, 1250000, 1500000]);
    expect(g.clipped).toBe(true);
    expect(g.marks[0].points.map((p) => p.clipped)).toEqual([
      false,
      false,
      true,
    ]);
    expect(g.zero).toBe(orientation === "horizontal" ? g.left : g.bottom);
    expect(g.marks[0].points[2].endPx).toBe(
      orientation === "horizontal" ? g.right : g.top,
    );
    expect(g.marks[0].points[2].value).toBe(2000000);
  },
);

it("uses independent scales, precision and labels for a composed plot", () => {
  const saved: ChartSpec = {
    ...spec,
    kind: "composed",
    y: ["revenue", "rate"],
    composedAxes: { right: { numberFormat: "percent100" } },
    axisSettings: {
      left: {
        min: 0,
        max: 2e6,
        step: 1e6,
        scale: "million",
        decimals: 2,
        unit: "₽",
      },
      right: { min: 0, max: 100, step: 20, decimals: 1 },
    },
  };
  const g = cartesianGeometry(plot(saved), 700, 400);
  expect(g.ticks).toEqual([0, 1e6, 2e6]);
  expect(g.secondary.ticks).toEqual([0, 20, 40, 60, 80, 100]);
  expect(g.clipped).toBe(false);
  expect(formatAxisNumber(1234567.89, saved)).toBe("1,23 млн ₽");
  const series = tableChartSeries(chartTableData(columns, rows), saved);
  expect(series[0].displayData?.[0].value).toBe("1,00 млн ₽");
  expect(series[1].displayData?.[0].value).toBe("12,0%");
});

it("retains a single fractional step between decimal bounds", () => {
  const g = cartesianGeometry(
    plot({
      ...spec,
      axisSettings: { left: { min: 0.2, max: 0.3, step: 0.1 } },
    }),
    700,
    400,
  );
  expect(g.automaticStep).toBe(false);
  expect(g.ticks).toEqual([0.2, 0.3]);
});

it("handles an impractically small step without allocating its tick array", () => {
  const g = cartesianGeometry(
    plot({ ...spec, axisSettings: { left: { step: 1e-250 } } }),
    700,
    400,
  );
  expect(g.automaticStep).toBe(true);
  expect(g.ticks.length).toBeLessThan(20);
});

it("keeps the original percentage base when only precision changes and permits a deliberate override", () => {
  const table = chartTableData(columns, rows, {
    ...createTableSpec(columns),
    columns: { rate: { format: "percent100", decimals: 1 } },
  });
  const saved: ChartSpec = {
    ...spec,
    y: ["rate"],
    numberFormat: "percent",
    axisSettings: { left: { decimals: 2 } },
  };
  expect(formatAxisNumber(12, saved, "left", table.columns)).toBe("12.00%");
  expect(tableChartSeries(table, saved)[0].displayData?.[0].value).toBe(
    "12.00%",
  );
  const manual: ChartSpec = {
    ...saved,
    axisSettings: { left: { numberFormat: "percent", decimals: 1 } },
  };
  expect(tableChartSeries(table, manual)[0].displayData?.[0].value).toBe(
    "1 200,0%",
  );
  expect(formatAxisNumber(12, manual, "left", table.columns)).toBe("1 200,0%");
});

it("warns about incompatible percentages on a shared axis without changing the saved measurements", () => {
  const table = chartTableData(columns, [["А", 0.12, 12]], {
    ...createTableSpec(columns),
    columns: { revenue: { format: "percent" }, rate: { format: "percent100" } },
  });
  const saved: ChartSpec = {
    ...spec,
    y: ["rate", "revenue"],
    numberFormat: "percent",
  };
  const marks = tableChartSeries(table, saved);
  expect(marks.map((s) => s.data[0][1])).toEqual([12, 0.12]);
  expect(marks.map((s) => s.displayData?.[0].value)).toEqual(["12%", "12%"]);
  expect(chartPercentWarning(saved, table.columns)).toContain("0,12 и 12");
  expect(
    chartPercentWarning({ ...saved, kind: "composed" }, table.columns),
  ).toBeUndefined();
  expect(
    chartPercentWarning(
      {
        ...saved,
        kind: "composed",
        metricAxes: { rate: "right", revenue: "right" },
      },
      table.columns,
    ),
  ).toContain("0,12 и 12");
  expect(
    chartPercentWarning({ ...saved, kind: "sparkline" }, table.columns),
  ).toBeUndefined();
  expect(
    chartPercentWarning(
      { ...saved, stackMode: "percent", stacked: true, series: "day" },
      table.columns,
    ),
  ).toBeUndefined();
  expect(
    chartPercentWarning({ ...saved, y: ["rate"] }, table.columns),
  ).toBeUndefined();
});

it("keeps the common base of formatted percentages after adding a unit, including independently formatted series", () => {
  const table = chartTableData(columns, [["А", 14, 12]], {
    ...createTableSpec(columns),
    columns: {
      revenue: { format: "percent100", decimals: 1 },
      rate: { format: "percent100", decimals: 2 },
    },
  });
  const saved: ChartSpec = {
    ...spec,
    y: ["rate", "revenue"],
    numberFormat: "percent",
    axisSettings: { left: { unit: "годовых" } },
  };
  expect(chartPercentWarning(saved, table.columns)).toBeUndefined();
  expect(resolvedChartFormat(saved, "left", table.columns)).toBe("percent100");
  expect(formatAxisNumber(12, saved, "left", table.columns)).toBe(
    "12% годовых",
  );
  expect(
    tableChartSeries(table, saved).map((s) => s.displayData?.[0].value),
  ).toEqual(["12.00% годовых", "14.0% годовых"]);
  const one = { ...saved, y: ["rate"] };
  expect(formatAxisNumber(12, one, "left", table.columns)).toBe(
    "12.00% годовых",
  );
  expect(tableChartSeries(table, one)[0].displayData?.[0].value).toBe(
    "12.00% годовых",
  );
});

it("uses the chosen precision in compact notation and never adds two unit scales", () => {
  const saved: ChartSpec = {
    ...spec,
    axisSettings: { left: { decimals: 2, unit: "₽" } },
  };
  expect(formatAxisNumber(1234567.89, saved)).toBe("1,23M ₽");
  expect(
    formatAxisNumber(1234567.89, {
      ...spec,
      axisSettings: { left: { scale: "thousand", unit: "₽", decimals: 1 } },
    }),
  ).toBe("1 234,6 тыс. ₽");
});

it("keeps X/Y separate even if bound to the same scatter column and excludes clipped points from focus", () => {
  const saved: ChartSpec = {
    ...spec,
    kind: "scatter",
    x: "rate",
    y: ["rate"],
    axisSettings: {
      x: { min: 10, max: 40, step: 10, unit: "мин" },
      left: { min: 0, max: 100, step: 25, numberFormat: "percent100" },
    },
  };
  const g = scatterGeometry(plot(saved), 700, 400);
  expect(g.xAxis.ticks).toEqual([10, 20, 30, 40]);
  expect(g.yAxis.ticks).toEqual([0, 25, 50, 75, 100]);
  expect(g.clipped).toBe(true);
  expect(g.order.map((p) => p.x)).toEqual([12, 30]);
  expect(g.hit(g.points[0].cx, g.points[0].cy)).toBe(g.points[0]);
  const [series] = tableChartSeries(chartTableData(columns, rows), saved);
  expect(series.displayData?.[0]).toMatchObject({ x: "12 мин", value: "12%" });
});

it("clips histogram bins without recomputing counts and separates numeric X from the frequency axis", () => {
  const saved: ChartSpec = {
    ...spec,
    kind: "histogram",
    x: "revenue",
    y: [],
    binCount: 4,
    axisSettings: {
      x: {
        min: 1250000,
        max: 2e6,
        step: 250000,
        scale: "million",
        unit: "₽",
        decimals: 2,
      },
      frequency: { min: 0, max: 6, step: 2 },
    },
  };
  const g = histogramGeometry(plot(saved), 700, 400);
  expect(g.clipped).toBe(true);
  expect(g.columns.map((c) => c.index)).toEqual([1, 2, 3]);
  expect(g.columns.map((c) => c.counts[0])).toEqual([0, 1, 1]);
  expect(g.yTicks).toEqual([0, 2, 4, 6]);
  expect(g.xTicks[0].label).toBe("1,25 млн ₽");
  expect(
    histogramRange(g.columns[0].bin, false, saved.numberFormat, saved, columns),
  ).toBe("[1,25 млн ₽; 1,50 млн ₽)");
});

describe("rendered scale and data agree", () => {
  const chart = mountBoardChart();
  it("shows a mixed-base warning in the chart and removes it when axes are separated", async () => {
    vi.spyOn(client, "api").mockResolvedValueOnce({ rows: [["А", 0.12, 12]] });
    const host = document.createElement("div");
    const root = createRoot(host);
    const render = (kind: "bar" | "composed") =>
      act(async () =>
        root.render(
          createElement(Chart, {
            result: {
              id: "percent-bases",
              columns,
              rowCount: 1,
              byteCount: 16,
              createdAt: "2026-12-13",
              source: { connectionId: "fixture", sql: "select 1" },
            },
            spec: {
              ...spec,
              kind,
              y: ["revenue", "rate"],
              numberFormat: "percent",
            },
            table: {
              ...createTableSpec(columns),
              columns: {
                revenue: { format: "percent" },
                rate: { format: "percent100" },
              },
            },
            waitingForMetadata: false,
          }),
        ),
      );
    try {
      await render("bar");
      expect(host.querySelector(".chart-data-warning")?.textContent).toContain(
        "0,12 и 12",
      );
      expect(host.querySelectorAll(".bk-bar")).toHaveLength(2);
      await render("composed");
      expect(host.querySelector(".chart-data-warning")).toBeNull();
      expect(host.querySelector(".bk-line")).toBeTruthy();
    } finally {
      await act(async () => root.unmount());
    }
  });
  it.each([
    ["percent100", 12],
    ["percent", 0.12],
  ] as const)(
    "matches %s in ticks, labels, and the tooltip",
    async (format, value) => {
      const table = chartTableData(columns, [["А", 0, value]], {
        ...createTableSpec(columns),
        columns: { rate: { format } },
      });
      const saved: ChartSpec = {
        ...spec,
        y: ["rate"],
        numberFormat: "percent",
        axisSettings: { left: { min: 0, max: value, step: value / 3 } },
      };
      expect(resolvedChartFormat(saved, "left", table.columns)).toBe(format);
      const series = tableChartSeries(table, saved);
      await chart.render({ spec: saved, columns: table.columns, series });
      expect(textNodes(chart.host, ".bk-value")).toEqual(["12%"]);
      expect(textNodes(chart.host, "svg > g > text")).toContain("12%");
      expect(chart.host.textContent).not.toContain("1 200%");
      await act(async () =>
        chart.host
          .querySelector('svg[role="img"]')!
          .dispatchEvent(
            new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
          ),
      );
      expect(textNodes(chart.host, ".chart-tooltip-value")).toEqual(["12%"]);
    },
  );
  it("reports clipped lines without drawing false boundary values", async () => {
    await chart.render(
      plot({
        ...spec,
        kind: "line",
        axisSettings: { left: { min: 1e6, max: 1.75e6, step: 250000 } },
      }),
    );
    expect(chart.host.querySelector(".bk-axis-notice")?.textContent).toContain(
      "за границами",
    );
    expect(
      chart.host.querySelector(".bk-line")?.getAttribute("clip-path"),
    ).toMatch(/^url/);
    expect(textNodes(chart.host, ".bk-value")).toHaveLength(2);
  });
});

it("accepts a decimal comma, refuses an inverted domain and restores automatic bounds", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  let current = spec;
  function Wrapper() {
    const [saved, save] = useState<ChartSpec>(spec);
    current = saved;
    return createElement(ChartAxisControls, {
      spec: saved,
      axis: "left",
      columns,
      onChange: (patch) => save({ ...saved, ...patch }),
    });
  }
  try {
    await act(async () => root.render(createElement(Wrapper)));
    async function edit(label: string, text: string) {
      const input = el.querySelector<HTMLInputElement>(
        'input[aria-label^="' + label + '"]',
      )!;
      await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => input.blur());
    }
    await edit("Минимум", "1,5");
    expect(current.axisSettings?.left?.min).toBe(1.5);
    await edit("Максимум", "1");
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      "Минимум",
    );
    expect(current.axisSettings?.left?.max).toBeUndefined();
    await edit("Максимум", "3");
    expect(current.axisSettings?.left).toEqual({ min: 1.5, max: 3 });
    await edit("Минимум", "");
    await edit("Максимум", "");
    expect(current.axisSettings).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});
