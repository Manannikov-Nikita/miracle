import Fastify from "fastify";
import { expect, it } from "vitest";
import { refreshedSqlCard } from "../src/server/board-sql-source";
import { checkChartData } from "../src/server/board-table-preview";
import { projectChart, registerChartDataRoutes } from "../src/server/chart-data-routes";
import { hasChartAggregation } from "../src/shared/chart-aggregates";
import { CHART_POINT_LIMIT } from "../src/shared/chart-appearance";
import { prepareTableData } from "../src/shared/tableModel";
import type { BoardNode, Cell, ChartSpec, ResultSet } from "../src/shared/types";

const columns = [
  { id: "task", name: "Задача", type: "String" },
  { id: "from", name: "Начало", type: "Date" },
  { id: "until", name: "Конец", type: "String" },
  { id: "team", name: "Команда", type: "String" },
  { id: "percent", name: "Готовность", type: "Float64" },
  { id: "note", name: "Подпись", type: "String" },
  { id: "state", name: "Статус", type: "String" },
];
const rows: Cell[][] = [
  ["Plan", "2026-03-01", "2026-03-03", "A", 0, "Draft", "open"],
  ["Plan", "2026-03-04", "2026-03-04", "A", 100, "Review", "open"],
  ["Skipped", "2026-03-03", null, "B", null, "Pending", "open"],
  ["Hidden", "2026-03-02", "bad", "B", 200, "Private", "closed"],
];
const result: ResultSet = {
  id: "00000000-0000-4000-8000-000000000001", columns, rowCount: rows.length,
  byteCount: 1024, createdAt: "2026-01-01", source: { sql: "select 1", connectionId: "plan" },
};
const gantt: ChartSpec = {
  kind: "gantt", x: "task", y: ["from", "until"], legend: true, series: "team",
  ganttProgress: "percent", labelColumn: "note", countRows: true,
  analysis: { month: true, filter: { column: "state", value: "open" },
    aggregate: "sum", metricAggregates: { from: "count" } },
};

it("projects Gantt task intervals, series, progress and labels after filtering without grouping", async () => {
  expect(hasChartAggregation({ ...gantt, countRows: false })).toBe(false);
  const app = Fastify();
  registerChartDataRoutes(app, () => {}, async () => result, async () => rows);
  try {
    const response = await app.inject({
      method: "POST", url: "/api/chart-data", payload: { query: gantt, resultSetId: result.id },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      filteredRowCount: 3, indexes: [0, 3, 1, 2, 4, 5],
      rows: [
        ["Plan", "A", "2026-03-01", "2026-03-03", 0, "Draft"],
        ["Plan", "A", "2026-03-04", "2026-03-04", 100, "Review"],
      ],
    });
  } finally {
    await app.close();
  }
});

it("counts complete intervals once, even with repeated endpoint or label bindings", () => {
  const data = prepareTableData(columns, rows);
  const spec = { ...gantt, countRows: false, y: ["from", "from"], labelColumn: "percent" };
  expect(projectChart(data, spec)).toMatchObject({
    indexes: [0, 3, 1, 4], rows: [
      ["Plan", "A", "2026-03-01", 0],
      ["Plan", "A", "2026-03-04", 100],
      ["Skipped", "B", "2026-03-03", null],
    ],
  });
  const full = { ...data, rows: [rows[2], ...Array(CHART_POINT_LIMIT).fill(rows[0])] };
  expect(projectChart(full, gantt).rows).toHaveLength(CHART_POINT_LIMIT);
  expect(projectChart({ ...full, rows: full.rows.concat([rows[1]]) }, gantt)).toMatchObject({
    rows: [], message: expect.stringContaining("5 000"),
  });
});

it("checks actual Gantt intervals and progress for agents without treating dates as numeric metrics", async () => {
  const services = {
    result: async () => result,
    rows: async (_id: string, start: number, count: number) => rows.slice(start, start + count),
  };
  const { checks } = await checkChartData(services,
    { kind: "result", title: "", resultSetId: result.id, view: "chart" },
    { id: "board", nodeId: "plan", revision: 1 }, [
      { ...gantt, countRows: false },
      { ...gantt, y: ["until", "from"] },
      { ...gantt, ganttProgress: "note" },
      { ...gantt, ganttProgress: "missing" },
      { ...gantt, y: ["from"] },
      { ...gantt, analysis: { filter: { column: "task", value: "Skipped" } } },
      { ...gantt, analysis: undefined },
    ]);
  expect(checks[0]).toMatchObject({
    complete: true, plottedRows: 2, xValues: ["Plan"], groups: ["A"], warnings: [],
  });
  expect(checks[1].warnings[0]).toContain("раньше");
  expect(checks[2].warnings[0]).toContain("прогресс");
  expect(checks[3].warnings[0]).toContain("progress");
  expect(checks[4].warnings[0]).toContain("start and end");
  expect(checks[5].warnings[0]).toContain("No Gantt intervals");
  expect(checks[6].warnings[0]).toContain("дату");
});

it("guards the independent Gantt progress binding when a SQL result reuses an ID", () => {
  const owner: BoardNode = {
    id: "owner", type: "artifact", position: { x: 0, y: 0 },
    data: { kind: "result", title: "", resultSetId: result.id, source: result.source },
  };
  const chart: BoardNode = {
    id: "chart", type: "artifact", position: { x: 500, y: 0 },
    data: { kind: "table", title: "", view: "chart", linkedTableId: owner.id, chart: gantt },
  };
  const document = { schemaVersion: 1 as const, nodes: [owner, chart], edges: [] };
  expect(() => refreshedSqlCard(document, owner, columns, {
    ...result, columns: columns.map(c => c.id === "percent" ? { ...c, name: "Days" } : c),
  })).toThrow(/Состав столбцов изменился/);
});
