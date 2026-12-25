import { expect, it } from "vitest";
import { chartSeries } from "../src/client/board/model";
import { tableChartSeries } from "../src/client/board/chartTableModel";
import type { Cell, ChartSpec, Column } from "../src/shared/types";

const columns: Column[] = [
  { id: "ts", name: "Дата", type: "DateTime64(9)" },
  { id: "n", name: "Продажи", type: "UInt64" },
  { id: "shop", name: "Точка", type: "String" },
];
const calendar: ChartSpec = {
  kind: "heatmap",
  heatmapLayout: "week",
  x: "ts",
  y: ["n"],
  legend: false,
};
const count: ChartSpec = { ...calendar, y: [], countRows: true };

it.each(["week", "month", "year"] as const)(
  "orders %s calendar days by UTC while retaining labels, nulls and mark rules",
  (heatmapLayout) => {
    const rows: Cell[][] = [
      ["01.03.2024 05:00", null, "A"],
      ["2024-03-01T01:00:00+03:00", 29, "B"],
      ["2024-02-27", 12, "A"],
    ];
    const input = structuredClone(rows);
    const spec: ChartSpec = {
      ...calendar,
      heatmapLayout,
      sort: "desc",
      markRules: [
        {
          when: { field: "position", op: "first" },
          style: { showLabel: true },
        },
        {
          when: { field: "date", op: "eq", value: "2024-02-29" },
          style: { color: "#123456" },
        },
        {
          when: { field: "column", columnId: "shop", op: "eq", value: "B" },
          style: { opacity: 0.6 },
        },
      ],
    };
    const [result] = chartSeries(columns, rows, spec, (value, _, role) => ({
      text:
        role === "category"
          ? String(value)
          : value === null
            ? "—"
            : `${value} шт.`,
    }));
    expect(result.data).toEqual([
      ["2024-02-27", 12],
      ["2024-02-29", 29],
      ["2024-03-01", null],
    ]);
    expect(result.xCategories).toEqual(result.data.map(([date]) => date));
    expect(result.displayData?.map((display) => display.value)).toEqual([
      "12 шт.",
      "29 шт.",
      "—",
    ]);
    expect(result.pointStyles).toEqual([
      { showLabel: true },
      { color: "#123456", opacity: 0.6 },
    ]);
    expect(rows).toEqual(input);
    expect(spec.sort).toBe("desc");
  },
);

it("floors fractional days before 1970 and counts timestamps within each UTC day", () => {
  const rows: Cell[][] = [
    ["1970-01-01"],
    ["1969-12-31T23:59:59.999999999Z"],
    ["1970-01-01T00:15:00+01:00"],
    ["1969-12-31"],
    ["1969-12-30 23:59:59.999999999"],
  ];
  expect(chartSeries(columns, rows, count)[0].data).toEqual([
    ["1969-12-30", 1],
    ["1969-12-31", 3],
    ["1970-01-01", 1],
  ]);
});

it("sums pre-grouped row counts rather than counting timestamp groups", () => {
  const [series] = tableChartSeries(
    {
      columns: columns.map((column) => ({
        ...column,
        options: {},
        sourceId: column.id,
      })),
      indexes: [0],
      rows: [["2026-03-02"], ["2026-03-01"], ["2026-03-02 01:00+02:00"]],
      groupCounts: [5, 6, 8],
      sourceRowCount: 19,
      filteredRowCount: 19,
      ranges: {},
      summaries: {},
    },
    count,
  );
  expect(series.data).toEqual([
    ["2026-03-01", 14],
    ["2026-03-02", 5],
  ]);
});

it("requires a single metric without a breakdown and distinguishes repeated days from matrix categories", () => {
  const rows: Cell[][] = [
    ["2025-01-02", 4],
    ["2025-01-02 12:00", 9],
  ];
  for (const spec of [
    { ...calendar, y: [] },
    { ...calendar, y: ["n", "shop"] },
    { ...count, series: "shop" },
  ])
    expect(() => chartSeries(columns, rows, spec)).toThrow(/одну метрику/);
  expect(() => chartSeries(columns, rows, calendar)).toThrow(
    /Сгруппируйте данные по дням/,
  );
  expect(
    chartSeries(columns, rows, { ...calendar, heatmapLayout: "matrix" })[0]
      .data,
  ).toEqual(rows);
});

it.each([calendar, count])(
  "rejects missing and malformed calendar dates",
  (spec) => {
    for (const value of [null, "", "2025-02-29", 123]) {
      expect(() => chartSeries(columns, [[value, 1]], spec)).toThrow(
        /корректная дата/,
      );
    }
  },
);

it("limits the inclusive calendar range to 5,000 days even for sparse observations", () => {
  const rows = (days: number): Cell[][] => [
    [new Date((days - 1) * 86_400_000).toISOString(), 1],
    ["1970-01-01", 2],
  ];
  expect(chartSeries(columns, rows(5000), calendar)[0].data).toHaveLength(2);
  expect(() => chartSeries(columns, rows(5001), calendar)).toThrow(
    /5 000 днями/,
  );
  expect(() => chartSeries(columns, rows(5001), count)).toThrow(/5 000 днями/);
});
