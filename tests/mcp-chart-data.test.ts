import { expect, it, vi } from "vitest";
import {
  checkChartData,
  previewTableData,
} from "../src/server/board-table-preview";
import { buildTable, createTableSpec } from "../src/shared/tableModel";
import type { BoardNodeData, Cell, ChartSpec } from "../src/shared/types";

const columns = [
  { id: "month", name: "Месяц", type: "String" },
  { id: "area", name: "Район", type: "String" },
  { id: "deals", name: "Сделки", type: "Int32" },
  { id: "days", name: "Дней", type: "Float64" },
];
const data: BoardNodeData = {
  kind: "result",
  title: "",
  resultSetId: "sales",
  view: "chart",
};
const args = { id: "board", nodeId: "chart", revision: 1 };
const bar: ChartSpec = {
  kind: "bar",
  x: "month",
  y: ["deals"],
  series: "area",
  legend: true,
  stacked: true,
};
const line: ChartSpec = { ...bar, kind: "line", y: ["days"], stacked: false };
function reader(rows: Cell[][], partial = false) {
  return {
    result: vi.fn(async () => ({
      id: data.resultSetId!,
      columns,
      rowCount: rows.length,
      partial,
      source: { sql: "private query", connectionId: "id" },
      byteCount: 1234,
      createdAt: "2025-01-01",
    })),
    rows: vi.fn(async (_id: string, offset: number, limit: number) =>
      rows.slice(offset, offset + limit),
    ),
  };
}

it("checks chart data once for all specs, before MCP preview truncation", async () => {
  const months = Array.from({ length: 6 }, (_, i) => `2025-0${i + 1}`);
  const services = reader(
    months.flatMap((month) => [
      [month, "Север", 20, 54.5],
      [month, "Юг", 33, 56.9],
    ]),
  );
  const result = await checkChartData(services, data, args, [bar, line]);
  expect(result).toMatchObject({ rows: 12, checkedRows: 12, partial: false });
  expect(result.checks).toHaveLength(2);
  for (const check of result.checks)
    expect(check).toMatchObject({
      complete: true,
      plottedRows: 12,
      categories: 6,
      xValues: months,
      groupCount: 2,
      groups: ["Север", "Юг"],
      warnings: [],
    });
  expect(services.result).toHaveBeenCalledTimes(1);
  expect(services.rows).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toMatch(/private query|54\.5/);
});

it("checks table filters before chart-local grouping and handles invalid bindings independently", async () => {
  const services = reader([
    ["2025-02-01", "West", 0, 40],
    ["2025-01-01", "East", 2, 20],
    ["2025-01-02", "East", 1, 23],
  ]);
  const table = createTableSpec(columns);
  table.filters = [{ column: "deals", op: "gte", value: "1" }];
  const result = await checkChartData(services, { ...data, table }, args, [
    { ...line, analysis: { month: true, aggregate: "avg" } },
    { ...bar, x: "gone", y: ["area"], series: "not_found" },
    { ...bar, analysis: { filter: { column: "area", value: "West" } } },
    { ...line, analysis: { filter: { column: "gone", value: "East" } } },
    { ...line, y: [], countRows: true },
  ]);
  expect(result.rows).toBe(2);
  expect(result.checks[0]).toMatchObject({
    complete: true,
    plottedRows: 1,
    categories: 1,
    groups: ["East"],
    warnings: [],
  });
  expect(result.checks[1].warnings).toHaveLength(3);
  expect(result.checks[2].warnings[0]).toContain("No rows");
  expect(result.checks[3].warnings[0]).toContain("фильтра");
  expect(result.checks[4].warnings).toEqual([]);
});

it("labels a sampled projection and a partial SQL result separately, even when a local filter misses the sample", async () => {
  const services = reader(
    Array.from({ length: 5010 }, (_, i) => [
      String(i),
      i === 5009 ? "East" : "West",
      100,
      4,
    ]),
    true,
  );
  const result = await checkChartData(services, data, args, [
    bar,
    { ...line, analysis: { filter: { column: "area", value: "East" } } },
    { ...bar, x: "area", series: undefined, analysis: { aggregate: "sum" } },
  ]);
  expect(result).toMatchObject({ rows: 5010, checkedRows: 512, partial: true });
  expect(result.checks[0].warnings[0]).toContain("Too many marks");
  expect(result.checks[1]).toMatchObject({
    complete: false,
    warnings: [],
    plottedRows: 0,
  });
  expect(result.checks[2]).toMatchObject({
    complete: false,
    warnings: [],
    plottedRows: 1,
  });
  expect(services.rows).toHaveBeenCalledWith("sales", 0, 512);
});

it("flags empty or unusable data without leaking oversized labels", async () => {
  const empty = await checkChartData(reader([]), data, args, [bar]);
  expect(empty.checks[0].warnings[0]).toContain("No rows");
  const long = "Subject ".repeat(600);
  const check = await checkChartData(
    reader([
      [long, "East", null, 2],
      [long, "East", null, 3],
    ]),
    data,
    args,
    [bar, line, { ...line, stacked: true }],
  );
  expect(check.checks[0].warnings[0]).toContain("non-null");
  expect(check.checks[1]).toMatchObject({
    categories: 1,
    groups: ["East"],
    warnings: [],
  });
  expect(check.checks[2].warnings[0]).toContain("duplicate");
  expect(JSON.stringify(check)).not.toContain("Subject");
});

it("checks virtual Y columns and counts of text fields against grouped rows", async () => {
  const grouped: ChartSpec = {
    ...bar, series: undefined, y: ["calc:ratio", "area"], labelColumn: "calc:ratio",
    analysis: {
      metricAggregates: { area: "count" },
      formulas: { "calc:ratio": { name: "В день", expression: "sum(Сделки) / sum(Дней)" } },
    },
  };
  const { checks } = await checkChartData(
    reader(Array.from({ length: 5010 }, () => ["March", "East", 12, 4])),
    data, args, [grouped],
  );
  expect(checks[0]).toMatchObject({
    complete: false, warnings: [], plottedRows: 1, xValues: ["March"],
  });
});

it("validates data labels against the projected pivot fields instead of the source columns", async () => {
  const rows = [["May", "East", 2, 1], ["April", "East", 5, 6]];
  const table = createTableSpec(columns);
  table.reshape = { kind: "pivot", rows: ["month"], column: "area", value: "deals" };
  const output = buildTable(columns, rows, table, true);
  const chart = { ...bar, series: undefined, x: output.columns[0].id, y: [], countRows: true };
  const { checks } = await checkChartData(reader(rows), { ...data, table }, args, [
    { ...chart, labelColumn: output.columns[1].id },
    { ...chart, labelColumn: "area" },
  ]);
  expect(checks[0]).toMatchObject({ warnings: [], plottedRows: 2 });
  expect(checks[1].warnings).toEqual(["Missing data label column."]);
});

it("previews styles on a sorted pivot without exposing output keys as editable row IDs", async () => {
  const rows = [["May", "East", 2, 1], ["April", "East", 5, 6]];
  const table = createTableSpec(columns);
  table.reshape = { kind: "pivot", rows: ["month"], column: "area", value: "deals" };
  const output = buildTable(columns, rows, table, true, false, {});
  const columnId = output.columns[1].id;
  table.formatting = [
    { target: { kind: "column", columnId }, style: { bold: true } },
    { target: { kind: "headerCell", columnId }, style: { italic: true } },
    { target: { kind: "cell", columnId, rowId: output.rowIds![0] }, style: { textColor: "#123456" } },
  ];
  table.sort = { column: "month", direction: "asc" };
  const page = await previewTableData(reader(rows), { ...data, view: "table", table }, {
    ...args, format: "styles", offset: 1, limit: 1, columnLimit: 1, columnOffset: 1,
  });
  expect(page).toMatchObject({
    header: [{ bold: true, italic: true }],
    rows: [[{ bold: true, textColor: "#123456" }]],
    offset: 1, nextOffset: null,
  });
  expect(page).not.toHaveProperty("result.rowIds");
});

it("keeps snapshot styling and editable row IDs distinct when paging", async () => {
  const table = createTableSpec(columns);
  table.formatting = [{ target: { kind: "row", rowId: "1" }, style: { bold: true } }];
  const services = reader([["April", "East", 2, 1], ["May", "East", 5, 6]]);
  const page = await previewTableData(services, { ...data, view: "table", table }, {
    ...args, format: "styles", offset: 1, limit: 1, columnLimit: 1, columnOffset: 0,
  });
  expect(page).toMatchObject({
    header: [{}], rows: [[{ bold: true }]], result: { rowIds: ["sales:1"] },
  });
  expect(services.rows).toHaveBeenCalledWith("sales", 1, 1);
});

it("keeps schema previews metadata-only, and propagates data access failures", async () => {
  const services = reader([["April", "North", 5, 6]]);
  services.rows.mockRejectedValue(new Error("Missing snapshot"));
  const schema = await previewTableData(services, data, {
    ...args,
    format: "schema",
    offset: 0,
    limit: 1,
    columnLimit: 1,
    columnOffset: 0,
  });
  expect(schema).toMatchObject({
    sourceSchema: expect.stringContaining("month"),
  });
  expect(services.rows).not.toHaveBeenCalled();
  await expect(checkChartData(services, data, args, [line])).rejects.toThrow(
    "Missing snapshot",
  );
});
