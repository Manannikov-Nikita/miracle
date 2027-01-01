import Fastify from "fastify";
import { expect, it } from "vitest";
import { projectChart, registerChartDataRoutes } from "../src/server/chart-data-routes";
import { chartSpecSchema } from "../src/shared/board-schema";
import {
  chartMetricColumns, hasChartAggregation, metricAggregate,
} from "../src/shared/chart-aggregates";
import { prepareTableData } from "../src/shared/tableModel";
import type { Cell, ChartSpec, ResultSet } from "../src/shared/types";

const columns = [
  { id: "day", type: "Date", name: "Дата" },
  { id: "region", type: "String", name: "Регион" },
  { id: "sales", type: "Decimal", name: "Выручка" },
  { id: "orders", type: "UInt64", name: "Заказы" },
  { id: "user", type: "String", name: "Клиент" },
  { id: "days", type: "UInt64", name: "Доставка" },
  { id: "status", type: "String", name: "Статус" },
];
const rows: Cell[][] = [
  ["2026-01-02", "A", 120, 1, "u", 3, "ok"],
  ["2026-01-03", "A", 60, 2, null, 9, "ok"],
  ["2026-01-03", "B", 200, 0, "w", 4, "ok"],
  ["2026-01-05", "A", 120, 1, "u", 1, "rejected"],
];
const ticket = { name: "Средний чек", expression: "sum(Выручка) / sum(Заказы)" };
const chart: ChartSpec = {
  kind: "composed", legend: true, x: "day", series: "region",
  y: ["calc:ticket", "sales", "orders", "user", "days"],
  labelColumn: "calc:ticket",
  analysis: {
    month: true,
    filter: { column: "status", value: "ok" },
    metricAggregates: { sales: "avg", user: "count", days: "median" },
    formulas: { "calc:ticket": ticket },
  },
};

it("evaluates formulas on grouped source rows alongside distinct metric aggregates", () => {
  const data = prepareTableData(columns, rows);
  data.columns[4].options = { suffix: " чел." };
  const original = structuredClone(data);
  const result = projectChart(data, chart);
  expect(result).toMatchObject({
    filteredRowCount: 3, sourceRowCount: 4, indexes: [0, 1, 7, 2, 3, 4, 5],
    rows: [
      ["2026-01-01", "A", "60", "90", "3", 2, "6"],
      ["2026-01-01", "B", null, "200", "0", 1, "4"],
    ],
  });
  expect(result.columns[4]).toEqual({
    ...original.columns[4], type: "UInt64", chartSourceType: "String", options: {},
  });
  expect(result.columns[7]).toEqual({
    id: "calc:ticket", sourceId: "calc:ticket", name: ticket.name, type: "Decimal", options: {},
  });
  expect(chartMetricColumns(chart, result.columns)).toEqual(result.columns);
  expect(data).toEqual(original);
});

it("projects two independent aggregates from the same raw field after filtering and grouping", () => {
  const data = prepareTableData(columns, rows);
  data.columns[2].options = { suffix: " ₽" };
  const spec = chartSpecSchema.parse({
    ...chart, y: ["sales", "metric:mean", "metric:count"], labelColumn: "metric:mean",
    analysis: {
      month: true, filter: chart.analysis?.filter,
      metricSources: { "metric:mean": "sales", "metric:count": "sales" },
      metricAggregates: { sales: "sum", "metric:mean": "avg", "metric:count": "count" },
    },
  });
  const result = projectChart(data, spec);
  expect(result.indexes).toEqual([0, 1, 2, 7, 8]);
  expect(result.rows).toEqual([
    ["2026-01-01", "A", "180", "90", 2],
    ["2026-01-01", "B", "200", "200", 1],
  ]);
  expect(result.columns[7]).toMatchObject({ name: "Среднее · Выручка", options: { suffix: " ₽" } });
  expect(result.columns[8]).toMatchObject({ name: "Количество · Выручка", type: "UInt64", options: {} });
  expect(chartMetricColumns(spec, result.columns)).toEqual(result.columns);
  expect(data.columns).toHaveLength(columns.length);
  const raw = { ...spec, y: ["orders"], labelColumn: undefined };
  expect(hasChartAggregation(raw)).toBe(false);
  expect(projectChart(data, raw).rows).toHaveLength(3);
});

it("rejects a repeated metric that would collide with a source field or grouping key", () => {
  const repeated = (source: string) => ({
    ...chart, y: ["metric:mean"], labelColumn: undefined,
    analysis: { metricSources: { "metric:mean": source } },
  });
  const collision = prepareTableData([...columns, { ...columns[2], id: "metric:mean" }], []);
  expect(projectChart(collision, repeated("sales"))).toMatchObject({ message: expect.stringContaining("совпадает") });
  const data = prepareTableData(columns, rows);
  for (const id of ["day", "region"]) {
    expect(projectChart(data, repeated(id))).toMatchObject({ message: expect.stringContaining("группировки") });
  }
});

it("uses the legacy aggregate for unspecified metrics and ignores stale per-field settings", () => {
  const saved = { ...chart, analysis: { ...chart.analysis, aggregate: "max" as const } };
  expect(metricAggregate(saved, "sales")).toBe("avg");
  expect(metricAggregate(saved, "orders")).toBe("max");
  expect(metricAggregate(chart, "orders")).toBe("sum");
  expect(metricAggregate(chart, "calc:ticket")).toBeUndefined();
  const data = prepareTableData(columns, rows);
  expect(projectChart(data, saved).rows[0][4]).toBe("2");
  const raw = { ...chart, y: ["orders"], labelColumn: undefined };
  expect(hasChartAggregation(raw)).toBe(false);
  expect(projectChart(data, raw).rows).toHaveLength(3);
  expect(projectChart(data, { ...raw, countRows: true })).toMatchObject({ groupCounts: [2, 1] });
  expect(hasChartAggregation({ ...saved, kind: "histogram" })).toBe(false);
});

it("keeps the formula column available for correction and rejects source ID collisions", () => {
  const bad = { ...chart, analysis: { formulas: {
    "calc:ticket": { ...ticket, expression: "sum(НетТакогоПоля)" },
  } } };
  const result = projectChart(prepareTableData(columns, rows), bad);
  expect(result).toMatchObject({ rows: [], message: expect.stringContaining(ticket.name) });
  expect(result.columns.at(-1)?.id).toBe("calc:ticket");
  const existing = prepareTableData([...columns, { ...columns[4], id: "calc:ticket" }], []);
  expect(projectChart(existing, chart)).toMatchObject({
    rows: [], message: expect.stringContaining("совпадает"),
  });
});

it("groups calendar formulas by UTC day before applying the mark limit", () => {
  const calendar: ChartSpec = {
    kind: "heatmap", heatmapLayout: "week", x: "day", y: ["calc:ticket"], legend: false,
    analysis: { formulas: chart.analysis!.formulas },
  };
  const source = prepareTableData(columns, [
    ...Array(5000).fill(rows[0]), ["2026-01-03T00:05:00+02:00", "A", 120, 1, "x", 1, "ok"],
  ]);
  expect(projectChart(source, calendar).rows).toEqual([["2026-01-02", "120"]]);
});

it("validates bounded safe dictionaries and rejects a second aggregate on a formula", () => {
  expect(chartSpecSchema.parse(chart)).toEqual(chart);
  const tooMany = Object.fromEntries(Array.from({ length: 21 }, (_, i) => ["calc:" + i, ticket]));
  for (const analysis of [
    ...["__proto__", "prototype", "constructor", "", "a".repeat(201)]
      .map(key => ({ metricAggregates: { [key]: "sum" } })),
    { metricAggregates: { sales: "bogus" } },
    { metricSources: { sales: "orders" } },
    { metricSources: { "metric:a": "metric:a" } },
    { metricSources: { "metric:b": "metric:a", "metric:a": "orders" } },
    { metricSources: { "metric:a": "calc:ticket" }, formulas: chart.analysis!.formulas },
    { metricAggregates: Object.fromEntries(Object.keys(tooMany).map(id => [id, "sum"])) },
    { formulas: { sales: ticket } },
    { formulas: tooMany },
    { formulas: { "calc:a": { name: "a", expression: "x".repeat(501) } } },
    { formulas: chart.analysis!.formulas, metricAggregates: { "calc:ticket": "avg" } },
  ]) expect(chartSpecSchema.safeParse({ ...chart, analysis }).success).toBe(false);
});

it("isolates formulas and aggregate choices between queries over the same cached table", async () => {
  const app = Fastify();
  const result: ResultSet = {
    id: "00000000-0000-4000-8000-000000000001", columns, rowCount: rows.length,
    byteCount: 256, createdAt: "2026-01-01", source: { sql: "select 1", connectionId: "sales" },
  };
  registerChartDataRoutes(app, () => {}, async () => result, async () => rows);
  const query = async (analysis: ChartSpec["analysis"]) => {
    const response = await app.inject({
      method: "POST", url: "/api/chart-data",
      payload: { query: { ...chart, analysis }, resultSetId: result.id },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json().rows[0];
  };
  try {
    expect(await query(chart.analysis)).toEqual(["2026-01-01", "A", "60", "90", "3", 2, "6"]);
    expect(await query({
      ...chart.analysis,
      formulas: { "calc:ticket": { ...ticket, expression: "sum(Выручка) + sum(Заказы)" } },
      metricAggregates: { ...chart.analysis!.metricAggregates, sales: "max" },
    })).toEqual(["2026-01-01", "A", "183", "120", "3", 2, "6"]);
  } finally {
    await app.close();
  }
});
