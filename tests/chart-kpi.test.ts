import { expect, it } from "vitest";
import { trendKpi } from "../src/client/board/chart-kit/trend-kpi";
import type { ChartSeriesItem } from "../src/client/board/model";
import type { ChartSpec } from "../src/shared/types";

const spec: ChartSpec = {
  kind: "sparkline",
  x: "month",
  y: ["amount"],
  legend: false,
  kpi: { enabled: true },
};
const row: ChartSeriesItem = {
  name: "Заказы",
  data: [
    ["Январь", 80],
    ["Февраль", 160],
    ["Март", 120],
  ],
};

it("compares against the preceding period and keeps the sign if lower is better", () => {
  expect(trendKpi(row, spec, [])).toMatchObject({
    value: "120",
    period: "Февраль → Март",
    change: "−25%",
    tone: "negative",
  });
  expect(
    trendKpi(
      row,
      {
        ...spec,
        kpi: { enabled: true, delta: "both", direction: "down" },
      },
      [],
    ),
  ).toMatchObject({ change: "−25% · −40", tone: "positive" });
});

it("uses chronological endpoints of descending categories and the chart units", () => {
  const descending = { ...row, data: row.data.slice().reverse() };
  const config: ChartSpec = {
    ...spec,
    sort: "desc",
    axisSettings: { left: { decimals: 1, unit: "₽" } },
    kpi: {
      enabled: true,
      comparison: "first",
      delta: "both",
      direction: "neutral",
    },
  };
  expect(trendKpi(descending, config, [])).toMatchObject({
    value: "120,0 ₽",
    period: "Январь → Март",
    change: "+50% · +40,0 ₽",
    tone: "neutral",
  });
  expect(
    trendKpi(descending, { ...config, kpi: { enabled: true } }, []),
  ).toMatchObject({ change: "−25%", period: "Февраль → Март" });
});

it("does not replace a missing category, NULL or a duplicated observation", () => {
  const sparse = {
    ...row,
    xCategories: ["01", "02", "03"],
    categoryLabels: { "01": "Январь", "02": "Февраль", "03": "Март" },
  };
  const calculate = (data: ChartSeriesItem["data"]) =>
    trendKpi({ ...sparse, data }, spec, []);
  for (const result of [
    calculate([
      ["01", 100],
      ["03", 120],
    ]),
    calculate([
      ["01", 100],
      ["02", null],
      ["03", 120],
    ]),
  ]) {
    expect(result.period).toBe("Февраль → Март");
    expect(result.change).toBeUndefined();
    expect(result.note).toContain("Нет базы");
  }
  const missing = calculate([
    ["01", 100],
    ["02", 120],
  ]);
  expect(missing.value).toBe("—");
  expect(missing.note).toContain("Нет значения");
  const duplicate = calculate([
    ["02", 100],
    ["03", 120],
    ["03", 121],
  ]);
  expect(duplicate.value).toBe("—");
  expect(duplicate.note).toContain("Несколько значений");
});

it("uses absolute denominators and explains undefined percentages at zero", () => {
  const compare = (base: number) =>
    trendKpi(
      {
        ...row,
        data: [
          ["I", base],
          ["II", 20],
        ],
      },
      { ...spec, kpi: { enabled: true, delta: "both" } },
      [],
    );
  expect(compare(-10).change).toBe("+300% · +30");
  expect(compare(0)).toMatchObject({ change: "+20", note: "База равна нулю" });
});

it.each([
  ["percent", 0.1, 0.15],
  ["percent100", 10, 15],
] as const)(
  "distinguishes percentage points from relative growth with %s",
  (numberFormat, before, now) => {
    const result = trendKpi(
      {
        ...row,
        data: [
          ["I", before],
          ["II", now],
        ],
      },
      { ...spec, numberFormat, kpi: { enabled: true, delta: "both" } },
      [],
    );
    expect(result).toMatchObject({ value: "15%", change: "+50% · +5 п.п." });
  },
);

it("does not invent a comparison for one point or when comparison is off", () => {
  const item: ChartSeriesItem = { name: "Заказы", data: [["Май", 0]] };
  expect(trendKpi(item, spec, []).note).toContain("Нет периода");
  const result = trendKpi(
    item,
    { ...spec, kpi: { enabled: true, comparison: "none" } },
    [],
  );
  expect(result.value).toBe("0");
  expect(result.period).toBe("Май");
  expect(result.note).toBeUndefined();
  expect(result.change).toBeUndefined();
});
