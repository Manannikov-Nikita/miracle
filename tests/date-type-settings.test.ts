// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChartSettings } from "../src/client/board/ResultView";
import TableSettings from "../src/client/board/TableSettings";
import {
  chartTableData,
  tableChartSeries,
} from "../src/client/board/chartTableModel";
import { buildTable, createTableSpec } from "../src/shared/tableModel";
import { chartSpecSchema } from "../src/shared/board-schema";
import { tableSpecSchema } from "../src/shared/table-schema";
import { api } from "../src/client/api";
import type { ChartSpec, ResultSet, TableSpec } from "../src/shared/types";

vi.mock("../src/client/api", () => ({ api: vi.fn(), getResultRows: vi.fn() }));
vi.mock("../src/client/components/Select", () => ({
  Select: (props: any) =>
    createElement(
      "select",
      {
        "aria-label": props["aria-label"],
        value: props.value,
        disabled: props.disabled,
        onChange: (event: any) => props.onValueChange(event.target.value),
      },
      props.options.map((option: any) =>
        createElement(
          "option",
          { key: option.value, value: option.value },
          option.label,
        ),
      ),
    ),
}));

const chart: ChartSpec = {
  kind: "line",
  x: "date",
  y: ["value"],
  legend: true,
  sort: "asc",
};
const rows = [
  ["02.01.2025", 2, "hidden"],
  ["31.12.2024", 1, "hidden"],
];
let root: Root;
let host: HTMLDivElement;
let result: ResultSet;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  result = {
    id: crypto.randomUUID(),
    columns: [
      { id: "date", name: "Дата", type: "String" },
      { id: "value", name: "Значение", type: "UInt32" },
      { id: "extra", name: "Служебный", type: "String" },
    ],
    rowCount: rows.length,
    byteCount: 100,
    createdAt: "2026-11-09",
    source: { connectionId: "connection", sql: "select date, value, extra" },
  };
  vi.mocked(api).mockReset().mockResolvedValue({ result, rows });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function savedTable(): TableSpec {
  return {
    ...createTableSpec(result.columns),
    columns: {
      date: {
        label: "День заказа",
        width: 160,
        format: "text",
        prefix: "Дата: ",
      },
      value: { decimals: 2, format: "number" },
      extra: { hidden: true },
    },
    sort: { column: "date", direction: "asc" },
    filters: [{ column: "value", op: "gte", value: "1" }],
    order: ["date", "value", "extra"],
    density: "comfortable",
    wrap: true,
  };
}
async function choose(label: string, value: string) {
  const control = host.querySelector<HTMLSelectElement>(
    `select[aria-label="${label}"]`,
  );
  expect(control).not.toBeNull();
  await act(async () => {
    control!.value = value;
    control!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function openChartCategoryAxis() {
  const summary = host.querySelector<HTMLElement>(
    'summary[aria-label="Ось X"]',
  );
  expect(summary).not.toBeNull();
  if (!summary!.closest("details")!.open)
    await act(async () => summary!.click());
}

describe("calendar heatmap settings", () => {
  const layout = "Раскладка тепловой карты";
  let spec: ChartSpec;
  async function renderSettings(initial: ChartSpec) {
    spec = initial;
    const render = () =>
      root.render(
        createElement(ChartSettings, {
          result,
          spec,
          onChange: (next) => {
            spec = chartSpecSchema.parse(next);
            render();
          },
        }),
      );
    await act(async () => render());
  }

  const months = (value?: number) => host.querySelector<HTMLInputElement>(
    `[role="radiogroup"][aria-label="Месяцев в ряду"] input${value ? `[value="${value}"]` : ":checked"}`,
  );
  const checkbox = (text: string) => host.querySelector<HTMLInputElement>(
    `.board-chart-visibility input[aria-label="${text}"]`,
  );

  it("keeps day numbers, values and months per row independent across layouts", async () => {
    const tab = (name: string) =>
      act(async () => {
        host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click();
      });
    await renderSettings({ ...chart, kind: "heatmap", heatmapLayout: "month" });
    expect(months()?.value).toBe("1");
    await act(async () => months(2)!.click());
    expect(spec.calendarMonths).toBe(2);
    await act(async () => months(3)!.click());
    await tab("Оформление");
    expect(checkbox("Номера дней")?.checked).toBe(true);
    expect(checkbox("Значения")?.checked).toBe(false);
    await act(async () => checkbox("Значения")!.click());
    expect(checkbox("Номера дней")?.checked).toBe(true);
    await act(async () => checkbox("Номера дней")!.click());
    expect(spec).toMatchObject({ showDayNumbers: false, showLabels: true });

    await tab("Данные");
    await choose(layout, "week");
    expect(months()).toBeNull();
    expect(checkbox("Номера дней")?.checked).toBe(false);
    await choose(layout, "matrix");
    expect(months()).toBeNull();
    expect(checkbox("Номера дней")).toBeNull();
    await choose(layout, "month");
    expect(months()?.value).toBe("3");
    expect(checkbox("Номера дней")?.checked).toBe(false);
    expect(checkbox("Значения")?.checked).toBe(true);
  });

  it("uses the full-year calendar without overwriting the monthly column count", async () => {
    const original: ChartSpec = {
      ...chart,
      kind: "heatmap",
      heatmapLayout: "month",
      calendarMonths: 2,
      showDayNumbers: false,
      showLabels: true,
    };
    const field = (label: string) =>
      host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
    await renderSettings(original);
    await choose(layout, "year");
    expect(field(layout)?.selectedOptions[0].textContent).toBe("Весь год");
    expect(spec).toEqual({ ...original, heatmapLayout: "year" });
    expect(months()).toBeNull();
    expect(field("Дата календаря")?.value).toBe("date");
    expect(field("Значение календаря")?.value).toBe("metric:value");
    expect(checkbox("Номера дней")).not.toBeNull();
    await choose(layout, "month");
    expect(months()?.value).toBe("2");
    expect(spec).toEqual(original);
  });

  it("preserves matrix bindings and axis settings until explicitly changed", async () => {
    const original: ChartSpec = {
      ...chart,
      kind: "heatmap",
      series: "extra",
      xLabelAngle: 45,
    };
    await renderSettings(original);
    const field = (label: string) =>
      host.querySelector<HTMLSelectElement>(`:not(summary)[aria-label="${label}"]`);
    expect(field(layout)?.value).toBe("matrix");
    await choose(layout, "week");
    expect(spec).toEqual({ ...original, heatmapLayout: "week" });
    expect(field("Дата календаря")?.value).toBe("date");
    expect(field("Значение календаря")?.value).toBe("metric:value");
    expect(field("Разбивка")).toBeNull();
    expect(field("Порядок X")).toBeNull();
    expect(field("Показывать ось Y")).toBeNull();
    expect(host.textContent).toContain("Цветовая шкала");
    expect(host.textContent).toContain("Значения");
    await choose(layout, "matrix");
    expect(field("Разбивка")?.value).toBe("extra");
    expect(spec).toEqual({ ...original, heatmapLayout: "matrix" });

    await choose(layout, "month");
    expect(spec).toEqual({ ...original, heatmapLayout: "month" });
    const clear = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Убрать разбивку",
    );
    await act(async () => clear!.click());
    expect(spec.series).toBeUndefined();
    await choose("Дата календаря", "extra");
    expect(spec.x).toBe("extra");
    await choose("Значение календаря", "count");
    expect(spec).toMatchObject({ countRows: true, y: [] });
    await choose("Значение календаря", "metric:value");
    expect(spec.countRows).toBeUndefined();
    expect(spec.y).toEqual(["value"]);
  });
});

describe("date type settings persistence", () => {
  it("changes the chart category type while preserving the original table schema and settings", async () => {
    const original = savedTable();
    let current = original;
    const onChange = vi.fn();
    const render = () =>
      root.render(
        createElement(ChartSettings, {
          result,
          table: current,
          spec: chart,
          onChange,
          onTableChange: (table) => {
            current = tableSpecSchema.parse(JSON.parse(JSON.stringify(table)));
            render();
          },
        }),
      );
    await act(async () => render());
    await openChartCategoryAxis();
    await choose("Тип данных X", "date");
    expect(current).toEqual({
      ...original,
      columns: {
        ...original.columns,
        date: { ...original.columns!.date, dataType: "date" },
      },
    });
    expect(original.columns!.date.dataType).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
    const prepared = chartTableData(result.columns, rows, current);
    expect(
      tableChartSeries(prepared, chart)[0].data.map(([date]) => date),
    ).toEqual(["31.12.2024", "02.01.2025"]);
    expect(
      host.querySelector<HTMLSelectElement>('[aria-label="Тип данных X"]')!
        .value,
    ).toBe("date");
  });

  it("creates the first table settings from all original columns and keeps legacy hidden columns", async () => {
    const visibleColumns = ["date", "value"];
    const save = vi.fn();
    await act(async () =>
      root.render(
        createElement(ChartSettings, {
          result,
          visibleColumns,
          spec: chart,
          onChange: vi.fn(),
          onTableChange: save,
        }),
      ),
    );
    await openChartCategoryAxis();
    await choose("Тип данных X", "date");
    expect(save).toHaveBeenCalledTimes(1);
    const persisted = tableSpecSchema.parse(save.mock.calls[0][0]);
    const expected = createTableSpec(result.columns, visibleColumns);
    expect(persisted).toEqual({
      ...expected,
      columns: {
        ...expected.columns,
        date: { ...expected.columns!.date, dataType: "date" },
      },
    });
    expect(
      buildTable(result.columns, rows, persisted).columns.map(({ id }) => id),
    ).toEqual(visibleColumns);
  });

  it("round-trips the table column type independently of display formatting", async () => {
    const original = savedTable();
    let current = original;
    const render = () =>
      root.render(
        createElement(TableSettings, {
          result,
          spec: current,
          onChange: (table) => {
            current = tableSpecSchema.parse(JSON.parse(JSON.stringify(table)));
            render();
          },
        }),
      );
    await act(async () => render());
    await choose("Тип данных", "date");
    expect(current.columns!.date).toEqual({
      ...original.columns!.date,
      dataType: "date",
    });
    expect(
      buildTable(result.columns, rows, current).rows.map(([date]) => date),
    ).toEqual(["31.12.2024", "02.01.2025"]);
    expect(
      host.querySelector<HTMLSelectElement>('[aria-label="Формат"]')!.value,
    ).toBe("text");
    await choose("Тип данных", "auto");
    expect(current).toEqual({
      ...original,
      columns: {
        ...original.columns,
        date: { ...original.columns!.date, dataType: "auto" },
      },
    });
    expect(
      buildTable(result.columns, rows, current).rows.map(([date]) => date),
    ).toEqual(["02.01.2025", "31.12.2024"]);
  });
});

it("names generated pivot sort keys without fetching the rows again", async () => {
  const spec = {
    ...createTableSpec(result.columns),
    pivot: { row: "date", column: "extra", value: "value", aggregate: "sum" as const },
  };
  const [, west, east] = buildTable(result.columns, [["d", 3, "Запад"], ["d", 2, "Восток"]], spec).columns;
  await act(async () => root.render(createElement(TableSettings, {
    result,
    spec: { ...spec, sort: { column: east.id, direction: "desc", thenBy: [{ column: west.id, direction: "asc" }] } },
    target: { section: "data" },
    onChange: vi.fn(),
  })));
  expect(Array.from(host.querySelectorAll(".table-sort option:checked"), el => el.textContent))
    .toEqual(["Восток", "Запад"]);
  expect(api).not.toHaveBeenCalled();
});

it("edits numbered sort keys independently and promotes the next key on removal", async () => {
  const date = { column: "date", direction: "asc" } as const;
  const value = { column: "value", direction: "desc" } as const;
  let current: TableSpec = { ...savedTable(), sort: { ...date, thenBy: [value] } };
  function render() {
    root.render(
      createElement(TableSettings, {
        result,
        spec: current,
        target: { section: "data" },
        onChange(next) {
          current = tableSpecSchema.parse(next);
          render();
        },
      }),
    );
  }
  await act(async () => render());
  const primary = "Сортировать по · Приоритет 1";
  const secondary = "Сортировать по · Приоритет 2";
  const click = async (label: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
  };
  expect(document.activeElement?.getAttribute("aria-label")).toBe(primary);
  expect([...host.querySelectorAll(".table-sort label > span")].map(s => s.textContent)).toEqual(["1", "2"]);
  expect(host.querySelector(`[aria-label="${secondary}"] option[value="date"]`)).toBeNull();
  await click("По возрастанию · Приоритет 2");
  expect(current.sort).toEqual({ ...date, thenBy: [{ column: "value", direction: "asc" }] });
  await choose(secondary, "extra");
  expect(current.sort).toEqual({ ...date, thenBy: [{ column: "extra", direction: "asc" }] });
  await choose(primary, "");
  expect(current.sort).toEqual({ column: "extra", direction: "asc" });
  await choose("Сортировать по", "");
  expect(current.sort).toBeUndefined();
  await choose("Сортировать по", "date");
  expect(current.sort).toEqual(date);
  current = { ...current, sort: { ...value, thenBy: [date] } };
  await act(async () => render());
  await click("Сбросить сортировку");
  expect(current.sort).toBeUndefined();
  expect(current.filters).toEqual(savedTable().filters);
});

it.each(["blur", "Enter"])(
  "commits an edited numeric filter once on %s",
  async (action) => {
    const change = vi.fn();
    await act(async () =>
      root.render(
        createElement(TableSettings, {
          result,
          spec: savedTable(),
          target: { section: "data" },
          onChange: change,
        }),
      ),
    );
    await choose("Условие фильтра 1", "gt");
    const field = host.querySelector<HTMLInputElement>(
      '[aria-label="Значение фильтра 1"]',
    )!;
    await act(async () => {
      field.focus();
      for (const draft of ["", "3", "3,5"]) {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(field, draft);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    expect(change).not.toHaveBeenCalled();
    await act(async () => {
      if (action === "Enter")
        field.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      field.blur();
    });
    expect(change).toHaveBeenCalledTimes(1);
    expect(change.mock.calls[0][0].filters).toEqual([
      { column: "value", op: "gt", value: "3.5" },
    ]);
  },
);
