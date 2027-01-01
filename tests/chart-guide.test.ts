import { expect, it } from "vitest";
import Ajv from "ajv";
import { chartGuide, chartInputSchema } from "../src/server/chart-guide";
import {
  chartPalette,
  composedMetricStyle,
} from "../src/shared/chart-appearance";
import { chartSpecSchema } from "../src/shared/board-schema";
import { formatMarkdownResult, parseMarkdownResult } from "../src/shared/markdown-result";
import { chartSeries } from "../src/client/board/model";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import BoardChartPlot from "../src/client/board/BoardChartPlot";
import { preserveResizeAspect } from "../src/client/board/resize-aspect";
import type { Cell } from "../src/shared/types";

it("renders the MCP guide example with its documented group colors and controls", () => {
  const { columns, rows, chart } = chartGuide.example;
  const spec = chartSpecSchema.parse(chart);
  const series = chartSeries(columns, rows as Cell[][], spec);
  const svg = renderToStaticMarkup(
    createElement(BoardChartPlot, { columns, spec, series, label: "Example" }),
  );
  expect(series.map((item) => item.name)).toEqual([
    "Revenue · Online",
    "Revenue · Stores",
  ]);
  expect(svg).toContain('fill="#e5c76b"');
  expect(svg).toContain('fill="#b9c87f"');
  expect(svg).not.toContain('class="bk-grid"');
  expect(svg).not.toContain(">Revenue</text>");
  expect(svg).toMatch(/class="bk-(?:value|inside)"[^>]*>320</);
});

it("uses colors from the active palette in MCP series examples", () => {
  const { chart } = chartGuide.example;
  for (const color of Object.values(chart.seriesColors!))
    expect(chartPalette(chart).colors).toContain(color.toLowerCase());
  for (const style of Object.values(chartGuide.markAppearance.seriesExample))
    expect(chartPalette({}).colors).toContain(style.color.toLowerCase());
  const { defaultColors, example } = chartGuide.histogram;
  const spec = chartSpecSchema.parse(example);
  expect(defaultColors.single).toEqual(
    chartPalette({ kind: "histogram" }).colors,
  );
  expect(defaultColors.overlay).toEqual(chartPalette(spec).colors);
  expect(defaultColors.stacked).toEqual(
    chartPalette({ ...spec, stacked: true }).colors,
  );
});

it("advertises the same accepted HEX casing as persistence", () => {
  const colorsSchema = chartInputSchema.properties.seriesColors;
  const color = colorsSchema.additionalProperties;
  if (typeof color !== "object" || color === null || !color.pattern)
    throw new Error("Missing series color pattern");
  const advertised = new RegExp(color.pattern);
  for (const value of ["#82aaff", "#AABbCC", "blue", "#abcd", "#12345678"]) {
    expect(advertised.test(value)).toBe(
      chartSpecSchema.safeParse({
        ...chartGuide.example.chart,
        seriesColors: { example: value },
      }).success,
    );
  }
});

it("gives MCP resize examples that match the actual Shift corner geometry", () => {
  const { before, bottomRightPatch, topLeftPatch } = chartGuide.resize.example;
  const start = {
    ...before.position,
    width: before.width,
    height: before.height,
  };
  expect(
    preserveResizeAspect({ ...start, ...bottomRightPatch }, start, {
      right: true,
      bottom: true,
    }),
  ).toEqual({ ...start, ...bottomRightPatch });
  expect(
    preserveResizeAspect(
      {
        ...topLeftPatch.position,
        width: topLeftPatch.width,
        height: topLeftPatch.height,
      },
      start,
      { top: true, left: true },
    ),
  ).toEqual({
    ...topLeftPatch.position,
    width: topLeftPatch.width,
    height: topLeftPatch.height,
  });
});

it("validates the published chart recipes against both contracts", () => {
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(chartInputSchema);
  const { composed, shares, sparkline } = chartGuide.research;
  const { week, month, year } = chartGuide.heatmap;
  expect(week).toMatchObject({ showDayNumbers: false, showLabels: false });
  expect(month).toMatchObject({
    calendarMonths: 3,
    showDayNumbers: false,
    showLabels: true,
  });
  expect(year).toMatchObject({
    heatmapLayout: "year",
    showDayNumbers: true,
    showLabels: false,
  });
  expect(year).not.toHaveProperty("calendarMonths");
  for (const chart of [
    composed,
    shares,
    sparkline,
    chartGuide.histogram.example,
    week,
    month,
    year,
  ]) {
    expect(validate(chart)).toBe(true);
    expect(chartSpecSchema.parse(chart)).toEqual(chart);
  }
  for (const invalid of [
    { axisSettings: { y: { min: 0 } } },
    { axisSettings: { left: { step: 0 } } },
    { axisSettings: { right: { decimals: 9 } } },
    { axisSettings: { x: { scale: "millions" } } },
    { stackMode: "100%" },
    { heatmapLayout: "quarter" },
    { calendarMonths: 0 },
    { calendarMonths: 1.5 },
    { calendarMonths: 4 },
    { showDayNumbers: "false" },
    { kpi: { enabled: true, delta: "percent" } },
    { surface: { mode: "solid", color: "red" } },
  ]) {
    const chart = { ...composed, ...invalid };
    expect(validate(chart)).toBe(false);
    expect(chartSpecSchema.safeParse(chart).success).toBe(false);
  }
});

it("round-trips the new chart kinds and composed marks through the advertised schema", () => {
  for (const kind of ["composed", "sparkline", "heatmap"]) {
    const chart = {
      kind,
      x: "month",
      y: ["revenue", "plan", "baseline"],
      legend: true,
      legendPosition: "bottom",
      legendAlign: "end",
      metricStyles: { plan: "area" },
    };
    const saved = chartSpecSchema.parse(JSON.parse(JSON.stringify(chart)));
    expect(saved).toEqual(chart);
    expect(saved.y.map((id) => composedMetricStyle(saved, id))).toEqual([
      "bar",
      "area",
      "line",
    ]);
  }
  const chart = chartGuide.example.chart;
  const invalid = { ...chart, metricStyles: { revenue: "pie" } };
  expect(chartSpecSchema.safeParse(invalid).success).toBe(false);
  const tooMany = Object.fromEntries(
    Array.from({ length: 21 }, (_, i) => [String(i), "bar"]),
  );
  expect(
    chartSpecSchema.safeParse({ ...chart, metricStyles: tooMany }).success,
  ).toBe(false);
  expect(chartInputSchema.properties.metricStyles.maxProperties).toBe(20);
});

it("preserves bounded chart-only names through the guide, storage and Markdown", () => {
  const spec = chartGuide.example.chart;
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(chartInputSchema);
  const saved = chartSpecSchema.parse({ ...spec, metricNames: { [spec.y[0]]: "  Продажи  " } });
  expect(saved.metricNames).toEqual({ [spec.y[0]]: "Продажи" });
  expect(validate(saved)).toBe(true);
  const markdown = formatMarkdownResult({
    resultSetId: "00000000-0000-4000-8000-000000000001", view: "chart", chart: saved,
  });
  expect(parseMarkdownResult(markdown)?.chart).toEqual(saved);
  for (const metricNames of [
    { revenue: "" }, { revenue: "x".repeat(201) },
    Object.fromEntries(Array.from({ length: 21 }, (_, i) => [String(i), "Alias"])),
  ]) {
    expect(validate({ ...spec, metricNames })).toBe(false);
    expect(chartSpecSchema.safeParse({ ...spec, metricNames }).success).toBe(false);
  }
  for (const metricNames of [{ revenue: "  " }, { ["__proto__"]: "x" }, { constructor: "x" }])
    expect(chartSpecSchema.safeParse({ ...spec, metricNames }).success).toBe(false);
});

it("keeps optional resize priorities in sync with the agent contract", () => {
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(
    chartInputSchema,
  );
  const spec = chartGuide.example.chart;
  for (const key of ["legendPriority", "categoryLabelPriority"] as const) {
    expect(chartSpecSchema.parse(spec)[key]).toBeUndefined();
    expect(chartGuide.controls[key]).toContain("false");
    for (const value of [false, true, "true", 1, null]) {
      const input = { ...spec, [key]: value };
      expect(validate(input)).toBe(typeof value === "boolean");
      const parsed = chartSpecSchema.safeParse(input);
      expect(parsed.success).toBe(typeof value === "boolean");
      if (parsed.success) expect(parsed.data[key]).toBe(value);
    }
  }
});

it("advertises the persisted histogram contract and validates bin counts on round trip", () => {
  const { binCount } = chartGuide.histogram.example;
  const spec = { ...chartGuide.histogram.example, stacked: true };
  expect(chartSpecSchema.parse(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
  expect(
    chartSpecSchema.parse({ ...spec, binCount: undefined }).binCount,
  ).toBeUndefined();
  for (const count of [1, binCount, 100])
    expect(chartSpecSchema.parse({ ...spec, binCount: count }).binCount).toBe(
      count,
    );
  for (const count of [0, -1, 101, 1.5, "10", null])
    expect(
      chartSpecSchema.safeParse({ ...spec, binCount: count }).success,
    ).toBe(false);
  expect(chartInputSchema).toMatchObject({
    properties: {
      kind: { enum: expect.arrayContaining(["histogram"]) },
      binCount: { type: "integer", minimum: 1, maximum: 100 },
    },
  });
  expect(chartGuide.controls.binCount).toContain("y: []");
});
it("advertises shares of visible stacks and the original-value rule semantics", () => {
  expect(chartInputSchema).toMatchObject({
    properties: { stackMode: { enum: ["absolute", "percent"] } },
  });
  expect(chartGuide.controls.stackMode).toContain("visible groups");
  expect(chartGuide.controls.stackMode).toContain("before normalization");
});
it("keeps the compact axis schema, KPI and surface options in sync with persistence", () => {
  const { chart } = chartGuide.example;
  const example = {
    ...chart,
    kind: "sparkline",
    kpi: {
      enabled: true,
      delta: "both",
      comparison: "first",
      direction: "down",
    },
    axisSettings: { left: { numberFormat: "percent100", decimals: 2 } },
    surface: { mode: "solid", color: "#acBBEE", padding: 8, radius: 8 },
  };
  expect(chartSpecSchema.parse(example)).toEqual(example);
  expect(chartInputSchema).toMatchObject({
    properties: {
      axisSettings: {
        propertyNames: { enum: ["left", "right", "x", "frequency"] },
        additionalProperties: {
          properties: {
            numberFormat: { enum: expect.arrayContaining(["percent100"]) },
          },
        },
      },
      kpi: { properties: { enabled: { type: "boolean" } } },
      surface: {
        properties: {
          mode: {
            enum: expect.arrayContaining(["auto", "solid", "transparent"]),
          },
        },
      },
    },
  });
  for (const axisSettings of [
    { bad: {} },
    { x: { unknown: 1 } },
    { left: { min: 5, max: 2 } },
  ])
    expect(chartSpecSchema.safeParse({ ...chart, axisSettings }).success).toBe(
      false,
    );
  expect(chartGuide.controls.numberFormat).toContain("percent100");
  expect(chartGuide.controls.kpi).toContain("previous");
  expect(chartGuide.controls.surface).toContain("transparent");
});
it("builds a global category order across sparse series for each standard categorical chart", () => {
  const { columns, chart } = chartGuide.example;
  const rows = [
    ["C", 1, "one"],
    ["A", 2, "two"],
    ["B", null, "one"],
  ];
  for (const kind of [
    "line",
    "bar",
    "composed",
    "sparkline",
    "heatmap",
  ] as const) {
    for (const sort of ["none", "asc", "desc"] as const) {
      const result = chartSeries(columns, rows, { ...chart, kind, sort });
      expect(result[0].xCategories).toEqual(
        sort === "none"
          ? ["C", "A", "B"]
          : sort === "asc"
            ? ["A", "B", "C"]
            : ["C", "B", "A"],
      );
      expect(result[1].xCategories).toBe(result[0].xCategories);
    }
  }
});

it("requires unambiguous heatmap cells and bounds the size of sparse matrices", () => {
  const { columns, chart } = chartGuide.example;
  const heatmap = { ...chart, kind: "heatmap" as const };
  const duplicate = [
    ["A", 1, "region"],
    ["A", 2, "region"],
  ];
  expect(() => chartSeries(columns, duplicate, heatmap)).toThrow(
    /Ячейке тепловой карты/,
  );
  expect(() =>
    chartSeries(columns, duplicate, {
      ...heatmap,
      kind: "sparkline",
      stacked: true,
    }),
  ).not.toThrow();
  const sparse = Array.from({ length: 71 }, (_, i) => [i, i, String(i)]);
  expect(() => chartSeries(columns, sparse, heatmap)).toThrow(/5 000/);
});
