// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { chartSpecSchema } from "../src/shared/board-schema";
import type { Cell, ChartSpec } from "../src/shared/types";
import {
  chartDuplicateWarning,
  chartSeries,
  type ChartSeriesItem,
} from "../src/client/board/model";
import {
  isPercentStack,
  visibleStackData,
} from "../src/client/board/chart-kit/cartesian-stacks";
import { cartesianGeometry } from "../src/client/board/chart-kit/cartesian-geometry";
import { histogramGeometry } from "../src/client/board/chart-kit/histogram-display";
import { mountChart } from "./helpers/chart-view";

const columns = [
  { id: "month", name: "Месяц", type: "String" },
  { id: "value", name: "Выручка", type: "Float64" },
  { id: "plan", name: "План", type: "Float64" },
  { id: "group", name: "Регион", type: "String" },
];
const spec: ChartSpec = {
  kind: "bar",
  x: "month",
  y: ["value"],
  series: "group",
  stacked: true,
  stackMode: "percent",
  legend: true,
  showLabels: true,
};
const rows: Cell[][] = [
  ["Май", 2, 6, "А"],
  ["Май", 6, 2, "Б"],
];

it("persists both modes and never normalizes legacy or inactive stacks", () => {
  for (const stackMode of ["absolute", "percent"]) {
    const saved = { ...spec, stackMode };
    expect(chartSpecSchema.parse(saved)).toEqual(saved);
  }
  expect(chartSpecSchema.safeParse({ ...spec, stackMode: "%" }).success).toBe(
    false,
  );
  const series = chartSeries(columns, rows, spec);
  for (const patch of [
    { stackMode: "absolute" },
    { stackMode: undefined },
    { stacked: false },
    { series: undefined },
    { kind: "scatter" },
    { kind: "composed" },
  ] as const) {
    const saved = { ...spec, ...patch };
    expect(isPercentStack(saved)).toBe(false);
    expect(visibleStackData(series, saved).series).toBe(series);
  }
});

it.each(["bar", "line", "area"] as const)(
  "normalizes %s per metric, category and sign while retaining the original paint, labels and gaps",
  (kind) => {
    const configured: ChartSpec = {
      ...spec,
      kind,
      y: ["value", "plan"],
      axisSettings: { left: { min: -10, max: 100, step: 10, unit: "₽" } },
      markRules: [
        {
          when: { field: "value", op: "gt", value: 4 },
          style: { color: "#abcdef" },
        },
      ],
    };
    const series = chartSeries(
      columns,
      [
        ...rows,
        ["Май", -2, null, "В"],
        ["Май", -3, null, "Г"],
        ["Июнь", 0, null, "А"],
        ["Июнь", 5, null, "Б"],
        ["Июль", 0, null, "А"],
      ],
      configured,
      (value, column, role) => ({
        text: role === "metric" ? `${value} ₽` : String(value),
      }),
    );
    const before = structuredClone(series);
    const output = visibleStackData(series, configured);
    expect(output.spec.axisSettings?.left).toEqual({
      min: -1,
      max: 1,
      numberFormat: "percent",
    });
    expect(output.spec.showTotals).toBe(false);
    expect(output.series.map((s) => s.data[0][1])).toEqual([
      0.25,
      0.75,
      0.75,
      0.25,
      -0.4,
      null,
      expect.closeTo(-0.6, 12),
      null,
    ]);
    expect(output.series[0].data.slice(1)).toEqual([
      ["Июнь", 0],
      ["Июль", null],
    ]);
    expect(output.series[0].displayData?.map((cell) => cell.tooltip)).toEqual([
      "25% · 2 ₽",
      "0% · 0 ₽",
      "— · 0 ₽",
    ]);
    expect(output.series[3].displayData?.[0].value).toBe("25%");
    expect(output.series[2].pointStyles?.[0]?.color).toBe("#abcdef");
    if (kind !== "bar") expect(output.series[2].data[2][1]).toBeNull();
    expect(series).toEqual(before);
  },
);

it("keeps all-negative, extreme and empty stacks finite", () => {
  const series: ChartSeriesItem[] = ["А", "Б"].map((name) => ({
    name,
    data: [
      ["I", -Number.MAX_VALUE],
      ["II", -Number.MIN_VALUE],
      ["III", null],
    ],
  }));
  const output = visibleStackData(series, spec);
  expect(output.spec.axisSettings?.left).toMatchObject({ min: -1, max: 0 });
  expect(output.series[0].data).toEqual([
    ["I", -0.5],
    ["II", -0.5],
    ["III", null],
  ]);
  expect(visibleStackData([], spec).spec.axisSettings?.left).toMatchObject({
    min: 0,
    max: 1,
  });
});

it.each(["bar", "histogram"] as const)(
  "does not report clipping when floating point sums exceed one on a %s",
  (kind) => {
    const config =
      kind === "histogram"
        ? { ...spec, kind, x: "value", y: [], binCount: 1 }
        : spec;
    // Adding 1/56 repeatedly gives 1.000000000000001 in Float64.
    const observations: Cell[][] = Array.from({ length: 56 }, (_, i) => [
      "Январь",
      1,
      0,
      String(i),
    ]);
    const output = visibleStackData(
      chartSeries(columns, observations, config),
      config,
    );
    const geometry =
      kind === "histogram"
        ? histogramGeometry(output, 700, 360)
        : cartesianGeometry(
            { ...output, colors: output.series.map(() => "#aabbcc") },
            700,
            360,
          );
    expect(geometry.clipped).toBe(false);
  },
);

it("uses the frequency axis for histogram shares and preserves interval units", () => {
  const histogram: ChartSpec = {
    ...spec,
    kind: "histogram",
    x: "value",
    y: [],
    binCount: 2,
    numberFormat: "decimal",
  };
  const series = chartSeries(
    columns,
    [
      ["Май", 1, 0, "А"],
      ["Май", 1, 0, "Б"],
      ["Май", 3, 0, "Б"],
    ],
    histogram,
  );
  const output = visibleStackData(series, histogram);
  expect(output.spec.numberFormat).toBe("decimal");
  expect(output.spec.axisSettings?.frequency).toMatchObject({
    min: 0,
    max: 1,
    numberFormat: "percent",
  });
  expect(output.series[0].histogramBins).toBe(series[0].histogramBins);
  expect(output.series[1].displayData?.map((d) => d.tooltip)).toEqual([
    "50% · 1",
    "100% · 1",
  ]);
});

it("warns only about repeated observations within one series, and discloses legacy bar sums", () => {
  const repeated: Cell[][] = [...rows, ["Май", 4, 3, "А"]];
  for (const kind of ["bar", "line", "area", "composed"] as const) {
    const plain = { ...spec, kind, stacked: false };
    expect(
      chartDuplicateWarning(chartSeries(columns, rows, plain), plain),
    ).toBeUndefined();
    const series = chartSeries(columns, repeated, plain);
    expect(chartDuplicateWarning(series, plain)).toContain("«Май»");
    expect(series[0].data).toEqual([
      ["Май", 2],
      ["Май", 4],
    ]);
  }
  const stacked = chartSeries(columns, repeated, spec);
  expect(
    chartDuplicateWarning(stacked, { ...spec, stackMode: undefined }),
  ).toContain("сумма");
  expect(chartDuplicateWarning(stacked, spec)).toContain(
    "перед расчётом долей",
  );
  expect(stacked[0].data).toEqual([["Май", 6]]);
  expect(visibleStackData(stacked, spec).series[0].data).toEqual([
    ["Май", 0.5],
  ]);
});

afterEach(() => vi.unstubAllGlobals());

it("keeps the original bin for hover values after cropping a histogram", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const configured: ChartSpec = {
    ...spec,
    kind: "histogram",
    x: "value",
    y: [],
    binCount: 2,
    axisSettings: { x: { min: 2, max: 3 } },
  };
  const series = chartSeries(
    columns,
    [
      ["Май", 1, 0, "А"],
      ["Май", 1, 0, "Б"],
      ["Май", 3, 0, "Б"],
    ],
    configured,
  );
  const chart = await mountChart({
    columns,
    label: "Выручка",
    series,
    spec: configured,
  });
  try {
    await act(async () => {
      chart.host
        .querySelector('svg[role="img"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
        );
    });
    const tooltip = chart.host.querySelector('[role="tooltip"]')?.textContent;
    expect(tooltip).toContain("100% · 1");
    expect(tooltip).toContain("0% · 0");
    expect(tooltip).not.toContain("50% · 1");
  } finally {
    await chart.unmount();
  }
});

it.each(["bar", "line", "area", "histogram"] as const)(
  "recomputes %s shares from visible legend entries and keeps source values in tooltips",
  async (kind) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const histogram = kind === "histogram";
    const configured: ChartSpec = histogram
      ? { ...spec, kind, x: "value", y: [], binCount: 1 }
      : { ...spec, kind };
    const series = chartSeries(columns, rows, configured);
    const chart = await mountChart({
      columns,
      label: "Выручка",
      series,
      spec: configured,
    });
    try {
      const { host } = chart;
      const inspect = async () => {
        await act(async () => {
          host
            .querySelector('svg[role="img"]')!
            .dispatchEvent(
              new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
            );
        });
        return host.querySelector('[role="tooltip"]')?.textContent;
      };
      expect(await inspect()).toContain(histogram ? "50% · 1" : "25% · 2");
      const second =
        host.querySelectorAll<HTMLButtonElement>(".bk-legend button")[1];
      await act(async () => second.click());
      expect(await inspect()).toContain(histogram ? "100% · 1" : "100% · 2");
      expect(host.querySelector(".bk-stack-total")).toBeNull();
      await act(async () => second.click());
      expect(await inspect()).toContain(histogram ? "50% · 1" : "25% · 2");
    } finally {
      await chart.unmount();
    }
  },
);
