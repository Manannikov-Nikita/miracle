import { expect, it } from "vitest";
import {
  chartBindingError,
  chartTableData,
  missingChartFields,
  normalizeChartSpec,
  tableChartSeries,
} from "../src/client/board/chartTableModel";
import { chartSeries } from "../src/client/board/model";
import { chartSeriesColorKey, CHART_POINT_LIMIT } from "../src/shared/chart-appearance";
import { ganttInterval } from "../src/shared/chart-gantt";
import { createTableSpec } from "../src/shared/tableModel";
import type { Cell, ChartSpec, Column } from "../src/shared/types";

const day = 86_400_000;
const columns: Column[] = [
  { id: "task", name: "Задача", type: "String" },
  { id: "start", name: "Начало", type: "Date" },
  { id: "end", name: "Конец", type: "String" },
  { id: "team", name: "Команда", type: "String" },
  { id: "done", name: "Готовность", type: "Float64" },
  { id: "label", name: "Этап", type: "String" },
];
const spec: ChartSpec = {
  kind: "gantt", x: "task", y: ["start", "end"], series: "team",
  ganttProgress: "done", labelColumn: "label", legend: true,
};
const rows: Cell[][] = [
  ["plan", "2026-03-03", "2026-03-04", "A", "50", "beta"],
  ["ship", "2026-03-01", "2026-03-01", "B", 0, "alpha"],
  ["plan", "2026-03-01", "2026-03-01", "A", null, null],
  ["spare", null, null, null, null, null],
];

it("includes the last day for calendar dates and uses exact UTC instants for timestamps", () => {
  expect(ganttInterval("28.2.2024", "29.02.2024", 100)).toEqual({
    start: Date.UTC(2024, 1, 28), end: Date.UTC(2024, 2, 1), progress: 100,
  });
  expect(ganttInterval("1969-12-31 23:59:59.9995", "1970-01-01T02:00:00+02:00"))
    .toEqual({ start: -0.5, end: 0 });
  expect(ganttInterval("1970-01-01 03:00:00+0300", "1970-01-01T00:00Z", "0"))
    .toEqual({ start: 0, end: 0, progress: 0 });
  expect(ganttInterval("1970-01-01 12:00", "1970-01-01", null))
    .toEqual({ start: day / 2, end: day });
});

it("skips missing endpoints, rejects invalid dates, reversed spans and invalid percentages", () => {
  expect(ganttInterval("   ", "2026-02-01")).toBeUndefined();
  expect(ganttInterval("2026-02-01", null)).toBeUndefined();
  expect(() => ganttInterval("2026-02-29", "2026-04-01")).toThrow(/дату начала/);
  expect(() => ganttInterval("2026-01-01", "invalid")).toThrow(/дату окончания/);
  expect(() => ganttInterval("2026-02-02", "2026-02-01")).toThrow(/раньше/);
  expect(() => ganttInterval("2026-02-01 10:00:00.000000001", "2026-02-01 10:00")).toThrow(/раньше/);
  for (const bad of [-1, "100.0001", "unknown", true, Infinity])
    expect(() => ganttInterval("2026-03-01", "2026-03-02", bad)).toThrow(/прогресс/);
});

it("sorts tasks globally with stable ties, preserving series, duplicate tasks and source styles", () => {
  const [a, b] = chartSeries(columns, rows, {
    ...spec, sort: "asc", countRows: true,
    markRules: [{ when: { field: "column", columnId: "done", op: "eq", value: 50 }, style: { opacity: 0.6 } }],
  });
  expect(a.colorKey).toBe(chartSeriesColorKey("start", "team", "A"));
  expect(a.metricId).toBe("start");
  expect(a.data).toEqual([["plan", day], ["plan", 2 * day]]);
  expect(a.gantt).toMatchObject([
    { order: 1, task: "plan", label: "" },
    { order: 2, task: "plan", label: "beta", progress: 50 },
  ]);
  expect(a.gantt![0].progress).toBeUndefined();
  expect(a.pointStyles?.[0]).toBeUndefined();
  expect(a.pointStyles?.[1]).toEqual({ opacity: 0.6 });
  expect(b.gantt).toMatchObject([{ order: 0, task: "ship", progress: 0 }]);
  expect(chartSeries(columns, rows, { ...spec, sort: "desc" })[1].gantt![0].order).toBe(1);
});

it("targets only the first and last sorted intervals in each series, even with repeated task names", () => {
  const [a, b] = chartSeries(columns, [
    ...rows,
    ["plan", "2026-03-02", "2026-03-02", "A", 80, "alpha"],
    ["plan", "2026-03-04", null, "A", 10, "new"],
  ], {
    ...spec, sort: "asc",
    markRules: [
      { when: { field: "position", op: "first" }, style: { showLabel: true } },
      { when: { field: "position", op: "last" }, style: { opacity: 0.6 } },
    ],
  });
  expect(a.gantt?.map(entry => entry.startLabel)).toEqual(["2026-03-01", "2026-03-02", "2026-03-03"]);
  expect(a.pointStyles?.[0]).toEqual({ showLabel: true });
  expect(a.pointStyles?.[1]).toBeUndefined();
  expect(a.pointStyles?.[2]).toEqual({ opacity: 0.6 });
  expect(b.pointStyles).toEqual([{ showLabel: true, opacity: 0.6 }]);
});

it("keeps formatted captions paired with source dates and numeric progress after projection", () => {
  const table = chartTableData(columns, rows, {
    ...createTableSpec(columns),
    columns: {
      task: { mappings: [{ value: "plan", text: "План" }] },
      label: { mappings: [{ value: "beta", text: "Обсуждение" }] },
      start: { mappings: [{ value: "2026-03-03", text: "3 марта" }] },
      done: { suffix: "%" },
    },
  });
  const indexes = [0, 3, 1, 2, 4, 5];
  const projected = { ...table, indexes, rows: table.rows.map(row => indexes.map(i => row[i])) };
  const [series] = tableChartSeries(projected, spec);
  expect(series.gantt![0]).toEqual({
    task: "План", start: Date.UTC(2026, 2, 3), end: Date.UTC(2026, 2, 5),
    startLabel: "3 марта", endLabel: "2026-03-04", label: "Обсуждение", order: 0, progress: 50,
  });
  expect(tableChartSeries(projected, { ...spec, labelColumn: "done" })[0].gantt![0].label).toBe("50%");
});

it("preserves date fields on text-only tables and repairs stale bindings only on request", () => {
  expect(chartBindingError(columns, spec)).toBeUndefined();
  expect(chartBindingError(columns, { ...spec, y: ["start"] })).toContain("окончание");
  const visible = columns.slice(0, 3);
  expect(missingChartFields(visible, spec)).toEqual(["team", "label", "done"]);
  expect(chartBindingError(visible, spec, columns)).toContain("Готовность");
  const fixed = normalizeChartSpec(visible, { ...spec, x: "gone", y: ["missing", "end"] });
  expect(fixed).toEqual({ kind: "gantt", x: "task", y: ["start", "end"], legend: true });
  expect(chartBindingError(visible, fixed)).toBeUndefined();
  expect(chartSeries(columns, rows, { ...spec, y: ["start", "start"] })[0].data[0]).toEqual(["plan", day]);
});

it("counts complete tasks once against the chart point limit", () => {
  const full = [rows[3], ...Array(CHART_POINT_LIMIT).fill(rows[0])];
  expect(chartSeries(columns, full, spec)[0].gantt).toHaveLength(CHART_POINT_LIMIT);
  expect(() => chartSeries(columns, [...full, rows[1]], spec)).toThrow(/5 000/);
});
