import { expect, it, vi } from "vitest";
import {
  checkChartData,
  previewTableData,
} from "../src/server/board-table-preview";
import { createTableSpec } from "../src/shared/tableModel";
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
