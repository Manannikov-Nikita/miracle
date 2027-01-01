import { expect, it } from "vitest";
import {
  chartBindingError,
  chartTableData,
  missingChartFields,
  normalizeChartSpec,
  snapshotChartSeries,
  tableChartSeries,
} from "../src/client/board/chartTableModel";
import { visibleStackData } from "../src/client/board/chart-kit/cartesian-stacks";
import { chartSeries, type ChartSeriesItem } from "../src/client/board/model";
import { createTableSpec } from "../src/shared/tableModel";
import type { Cell, ChartSpec, Column } from "../src/shared/types";

const columns: Column[] = [
  { id: "x", name: "Категория", type: "String" },
  { id: "amount", name: "Выручка", type: "Float64" },
  { id: "group", name: "Регион", type: "String" },
  { id: "note", name: "Примечание", type: "String" },
  { id: "rate", name: "Конверсия", type: "Float64" },
];
const spec: ChartSpec = {
  kind: "bar", x: "x", y: ["amount"], series: "group", legend: true,
  showLabels: true, labelColumn: "note", sort: "asc",
};
const labels = (series: ChartSeriesItem) => series.displayData?.map(point => point.label);

it("keeps formatted text and numeric labels paired with sorted points without replacing the metric", () => {
  const table = chartTableData(columns, [
    ["B", 2, "West", "draft", 0.125],
    ["A", 3, "East", "open", 0.25],
    ["A", 4, "West", null, 0],
  ], {
    ...createTableSpec(columns),
    order: ["rate", "note", "group", "x", "amount"],
    columns: {
      note: { mappings: [{ value: "draft", text: "Черновик" }], nullText: "—" },
      amount: { format: "currency", currency: "EUR", decimals: 2 },
      rate: { format: "percent", decimals: 1 },
    },
  });
  const linked = { ...spec, analysis: {} };
  const [west, east] = snapshotChartSeries(table, linked);
  expect(west.data).toEqual([["A", 4], ["B", 2]]);
  expect(labels(west)).toEqual(["", "Черновик"]);
  expect(labels(east)).toEqual(["open"]);
  const [rates] = snapshotChartSeries(table, { ...linked, labelColumn: "rate" });
  expect(rates.data).toEqual(west.data);
  expect(labels(rates)).toEqual(["0.0%", "12.5%"]);
  expect(rates.displayData?.map(point => point.value)).toEqual(["€4.00", "€2.00"]);
  const [reset] = snapshotChartSeries(table, { ...linked, labelColumn: undefined });
  expect(reset.displayData?.[0]).not.toHaveProperty("label");
  expect(reset.displayData?.[0].value).toBe("€4.00");
});

it("counts rows by X and series only, retaining unanimous labels and suppressing conflicts", () => {
  const rows: Cell[][] = [
    ["A", 4, "West", "small"], ["A", 8, "West", "small"],
    ["A", 2, "East", "large"], ["A", 7, "East", "small"], ["A", 1, "East", "large"],
  ];
  const count = { ...spec, countRows: true, y: [] };
  const [west, east] = chartSeries(columns, rows, count);
  expect(west.data).toEqual([["A", 2]]);
  expect(labels(west)).toEqual(["small"]);
  expect(east.data).toEqual([["A", 3]]);
  expect(labels(east)).toEqual([""]);
  expect(chartSeries(columns, rows, { ...count, labelColumn: "group" }).map(labels))
    .toEqual([["West"], ["East"]]);
  // A linked chart receives only the projected fields and one count per group.
  const projected = tableChartSeries({
    ...chartTableData(columns, []),
    indexes: [0, 2, 3],
    rows: [["A", "West", "small"], ["A", "East", null]],
    groupCounts: [2, 3],
  }, count);
  expect(projected.map(series => series.data)).toEqual([west.data, east.data]);
  expect(projected.map(labels)).toEqual([["small"], [""]]);
});

it("retains projected labels when pre-counted timestamps are grouped into UTC calendar days", () => {
  const table = {
    ...chartTableData(columns, []),
    indexes: [0, 3],
    rows: [["2026-03-02", "sale"], ["2026-03-01", "full"], ["2026-03-02 01:00+02:00", "sale"]],
    groupCounts: [5, 6, 8],
  };
  const [calendar] = tableChartSeries(table, {
    ...spec, kind: "heatmap", heatmapLayout: "month", series: undefined, y: [], countRows: true,
  });
  expect(calendar.data).toEqual([["2026-03-01", 14], ["2026-03-02", 5]]);
  expect(labels(calendar)).toEqual(["", "sale"]);
});

it("sums duplicate bar segments without borrowing conflicting labels or losing them in percentage stacks", () => {
  const stack: ChartSpec = { ...spec, stacked: true, stackMode: "percent" };
  const series = chartSeries(columns, [
    ["B", 3, "West", "new"], ["A", 1, "West", "old"],
    ["A", 2, "West", "old"], ["B", 4, "West", "special"],
    ["A", 3, "East", "other"],
  ], stack);
  expect(series[0].data).toEqual([["A", 3], ["B", 7]]);
  expect(labels(series[0])).toEqual(["old", ""]);
  const percent = visibleStackData(series, stack).series;
  expect(percent[0].data).toEqual([["A", 0.5], ["B", 1]]);
  expect(percent.map(labels)).toEqual([["old", ""], ["other"]]);
});

it("inserts blank labels at gaps in a stacked line", () => {
  const series = chartSeries(columns, [
    ["B", 3, "West", "second"], ["A", 2, "East", "first"],
  ], { ...spec, kind: "line", stacked: true });
  expect(series[0].data).toEqual([["A", null], ["B", 3]]);
  expect(series.map(labels)).toEqual([["", "second"], ["first", ""]]);
});

it("resolves histogram captions per group and bin, ignoring missing observations", () => {
  const groups = chartSeries(columns, [
    ["A", 0, "West", "low"], ["B", 1, "West", "low"],
    ["C", null, "West", "unused"],
    ["D", 5, "West", "high"], ["E", 10, "West", "other"],
    ["F", 10, "East", "max"],
  ], { ...spec, kind: "histogram", x: "amount", y: [], binCount: 2 });
  expect(groups[0].data).toEqual([[0, 2], [5, 2]]);
  expect(groups[1].data).toEqual([[0, 0], [5, 1]]);
  expect(groups.map(labels)).toEqual([["low", ""], ["", "max"]]);
});

it("reports a hidden label field and only resets it on explicit normalization", () => {
  const visible = columns.filter(column => column.id !== "note");
  expect(missingChartFields(visible, spec)).toEqual(["note"]);
  expect(chartBindingError(visible, spec, columns)).toContain("Примечание");
  expect(() => chartSeries(visible, [], spec)).toThrow(/подписей/);
  expect(normalizeChartSpec(visible, spec)).toEqual({ ...spec, labelColumn: undefined });
  expect(normalizeChartSpec(columns, spec)).toEqual(spec);
  expect(spec.labelColumn).toBe("note");
});
