// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Fragment, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { chartSpecSchema } from "../src/shared/board-schema";
import { chartMetricColumns } from "../src/shared/chart-aggregates";
import { prepareTableData } from "../src/shared/tableModel";
import { ChartSettings } from "../src/client/board/ResultView";
import { saveAppearance } from "../src/client/appearance";
import { chartSeries } from "../src/client/board/model";
import { SAVED_PALETTES_STORAGE_KEY } from "../src/client/colors/saved-palettes";
import { api } from "../src/client/api";
import type {
  ChartSpec,
  CustomChartPalette,
  ResultSet,
} from "../src/shared/types";

vi.mock("../src/client/api", () => ({ api: vi.fn(), getResultRows: vi.fn() }));
vi.mock("../src/client/components/Select", () => ({
  Select: (props: {
    value: string;
    disabled?: boolean;
    onValueChange: (value: string) => void;
    options: { value: string; label: string; content?: ReactNode; disabled?: boolean }[];
    "aria-label": string;
  }) =>
    createElement(
      Fragment,
      null,
      createElement(
        "select",
        {
          value: props.value,
          disabled: props.disabled,
          "aria-label": props["aria-label"],
          onChange: (e: { target: { value: string } }) =>
            props.onValueChange(e.target.value),
        },
        props.options.map((option) =>
          createElement(
            "option",
            { key: option.value, value: option.value, disabled: option.disabled },
            option.label,
          ),
        ),
      ),
      props.options.find((option) => option.value === props.value)?.content,
    ),
}));
const result: ResultSet = {
  id: "snapshot-one",
  columns: [
    { id: "month", name: "Месяц", type: "String" },
    { id: "value", name: "Выручка", type: "Float64" },
    { id: "group", name: "Регион", type: "String" },
  ],
  rowCount: 2,
  byteCount: 32,
  createdAt: "2026-11-04",
  source: { connectionId: "connection", sql: "select month, value, region" },
};
const initial: ChartSpec = {
  kind: "bar",
  x: "month",
  y: ["value"],
  legend: true,
};
const wideResult: ResultSet = {
  ...result,
  columns: [
    ...result.columns,
    ...Array.from({ length: 30 }, (_, index) => ({
      id: `metric_${index + 1}`,
      name: `Метрика ${index + 1}`,
      type: "Int64",
    })),
  ],
};
describe("chart appearance controls", () => {
  let root: Root;
  let host: HTMLDivElement;
  let current: ChartSpec;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(api).mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    window.localStorage.removeItem(SAVED_PALETTES_STORAGE_KEY);
    host.remove();
    vi.unstubAllGlobals();
  });
  async function render(spec = initial, disabled = false, source = result, rows = [
    ["Jan", 10, "North"],
    ["Jan", 20, "South"],
  ]) {
    vi.mocked(api).mockImplementation(async (path, request) => {
      if (path === "/api/chart-data") {
        const { query } = JSON.parse(String(request?.body));
        const data = prepareTableData(source.columns, []);
        return { ...data, columns: chartMetricColumns(query, data.columns) };
      }
      return { result: source, rows };
    });
    function Harness() {
      const [value, setValue] = useState(spec);
      current = value;
      return createElement(ChartSettings, {
        result: source,
        spec: value,
        disabled,
        onChange: setValue,
      });
    }
    await act(async () => root.render(createElement(Harness)));
  }
  function control<T extends HTMLElement>(name: string) {
    const element =
      host.querySelector<T>(`:not(summary)[aria-label="${name}"]`) ??
      [...host.querySelectorAll("label")]
        .find((label) => label.textContent?.trim() === name)
        ?.querySelector<T>("input");
    expect(element, name).toBeTruthy();
    return element!;
  }
  async function click(name: string) {
    await act(async () => control<HTMLInputElement>(name).click());
  }
  function activeChoice(name: string) {
    return control(name).querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value;
  }
  async function chooseIcon(name: string, value: string) {
    const choice = control(name).querySelector<HTMLInputElement>(
      `input[type="radio"][value="${value}"]`,
    );
    expect(choice, name).not.toBeNull();
    await act(async () => choice!.click());
  }
  async function pick(name: string) {
    const swatch = document.querySelector<HTMLButtonElement>(
      `.miracle-color-picker button[aria-label="${name}"]`,
    );
    expect(swatch, name).not.toBeNull();
    await act(async () => swatch!.click());
  }
  async function change(name: string, value: string) {
    const el = control<HTMLInputElement | HTMLSelectElement>(name);
    await act(async () => {
      const proto =
        el.tagName === "SELECT"
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  async function openSection(title: string) {
    const summary = [...host.querySelectorAll("summary")].find(
      (el) => el.textContent === title,
    )!;
    expect(summary).toBeTruthy();
    await act(async () => {
      summary.parentElement!.setAttribute("open", "");
      summary.parentElement!.dispatchEvent(new Event("toggle"));
    });
  }
  const openColors = () => openSection("Стили серий");
  const openRules = () => openSection("Условное оформление");
  async function openAxis(name: "Ось X" | "Ось Y") {
    const summary = host.querySelector<HTMLElement>(
      `summary[aria-label="${name}"]`,
    );
    expect(summary, name).not.toBeNull();
    if (!summary!.closest("details")!.open)
      await act(async () => summary!.click());
  }
  async function keydown(element: HTMLElement, key: string) {
    await act(async () => {
      element.focus();
      element.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  }
  function expectColor(label: string, value: string) {
    const button = control<HTMLButtonElement>(label);
    expect(button.title).toBe(value.toUpperCase());
    const color = document.createElement("span").style;
    color.backgroundColor = value;
    expect(button.querySelector("span")?.style.backgroundColor).toBe(
      color.backgroundColor,
    );
  }
  const palettePreview = () =>
    Array.from(
      host.querySelectorAll<HTMLElement>(".board-chart-palette-preview span"),
      (el) => el.style.backgroundColor,
    );
  async function colorOptions(label: string) {
    await keydown(control(label), "ArrowDown");
    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ];
    expect(items.length).toBeGreaterThan(0);
    return items;
  }
  async function chooseColor(label: string, option: string) {
    const items = await colorOptions(label);
    const item = items.find((el) => el.getAttribute("aria-label") === option);
    expect(item, option).toBeDefined();
    await act(async () => item!.click());
    expect(control(label).getAttribute("aria-expanded")).toBe("true");
    expect(item!.getAttribute("aria-checked")).toBe("true");
    await keydown(item!, "Escape");
    expect(control(label).getAttribute("aria-expanded")).toBe("false");
  }
  const addMetric = () =>
    host.querySelector<HTMLButtonElement>(
      'button[aria-label="Добавить метрику"]',
    );
  const metricOption = (name: string) =>
    host.querySelector<HTMLButtonElement>(
      `button[aria-label="Добавить · ${name}"]`,
    );
  const metricCards = () =>
    Array.from(
      host.querySelectorAll('button[aria-label^="Удалить метрику · "]'),
      (button) =>
        button.getAttribute("aria-label")!.slice("Удалить метрику · ".length),
    );

  it("changes ordering and label angles independently across chart tabs", async () => {
    await render();
    await openAxis("Ось X");
    const rotation = "Поворот подписей оси X";
    expect(activeChoice("Порядок X")).toBe("none");
    await chooseIcon("Порядок X", "desc");
    await click("Оси");
    expect(activeChoice(rotation)).toBe("0");
    await chooseIcon(rotation, "45");
    expect(current).toMatchObject({ sort: "desc", xLabelAngle: 45 });
    await chooseIcon(rotation, "0");
    expect(current.xLabelAngle).toBeUndefined();
    await click("Данные");
    expect(activeChoice("Порядок X")).toBe("desc");
  });

  it("offers a sum or count for available fields and restores the saved metric order", async () => {
    await render(initial, false, wideResult);
    await openAxis("Ось Y");
    const picker = addMetric()!;
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(metricCards()).toEqual(["Выручка"]);
    expect(metricOption("Метрика 30")).toBeNull();
    await click("Добавить метрику");
    expect(picker.getAttribute("aria-expanded")).toBe("true");
    expect(metricOption("Метрика 30")?.querySelector("span")?.textContent).toBe("Метрика 30");
    expect(metricOption("Метрика 30")?.querySelector("small")?.textContent).toBe("Сумма");
    expect(metricOption("Выручка")).toBeNull();
    expect(metricOption("Регион")?.querySelector("small")?.textContent).toBe("Количество");
    expect(metricOption("Месяц")).toBeNull();
    await click("Добавить · Метрика 30");
    expect(metricOption("Метрика 30")).toBeNull();
    await click("Добавить · Метрика 29");
    expect(current.y).toEqual(["value", "metric_30", "metric_29"]);
    expect(current.analysis?.metricAggregates).toMatchObject({ metric_30: "sum", metric_29: "sum" });
    expect(metricCards()).toEqual(["Выручка", "Метрика 30", "Метрика 29"]);
    expect(host.textContent).not.toContain("/20");
    await keydown(metricOption("Метрика 28")!, "Escape");
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(metricOption("Метрика 28")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(picker));

    await render(chartSpecSchema.parse(current), false, wideResult);
    expect(
      host.querySelector(
        'summary[aria-label="Ось Y"] [title="Выручка, Метрика 30, Метрика 29"]',
      ),
    ).not.toBeNull();
    await openAxis("Ось Y");
    expect(metricCards()).toEqual(["Выручка", "Метрика 30", "Метрика 29"]);
    await click("Добавить метрику");
    expect(metricOption("Метрика 29")).toBeNull();
    expect(metricOption("Метрика 30")).toBeNull();
    expect(metricOption("Метрика 28")).not.toBeNull();
    await click("Добавить метрику");
    expect(metricOption("Метрика 28")).toBeNull();
  });

  it("adds a second series from the last available column and edits it independently", async () => {
    await render({ ...initial, kind: "composed", series: "group" });
    await openAxis("Ось Y");
    await click("Добавить метрику");
    await click("Добавить повторно · Выручка");
    const alias = current.y[1];
    expect(alias).toMatch(/^metric:/);
    expect(current.analysis?.metricSources).toEqual({ [alias]: "value" });
    expect(control<HTMLSelectElement>("Агрегация · Выручка · 2").value).toBe("sum");
    expect(activeChoice("Ось метрики · Выручка · 2")).toBe("left");
    await change("Агрегация · Выручка · 2", "avg");
    await chooseIcon("Ось метрики · Выручка · 2", "right");
    await change("Название в легенде · Выручка · 2", "На заказ");
    await keydown(control("Название в легенде · Выручка · 2"), "Enter");
    expect(current.metricNames).toEqual({ [alias]: "На заказ" });
    expect(control<HTMLSelectElement>("Агрегация · Выручка").value).toBe("sum");
    expect(control<HTMLSelectElement>("Столбец метрики · Выручка · 2").options).toHaveLength(1);
    expect(chartSpecSchema.parse(current).analysis?.metricAggregates?.[alias]).toBe("avg");
    await click("Удалить метрику · Выручка");
    expect(current.y).toEqual(["value"]);
    expect(current.analysis?.metricSources).toBeUndefined();
    expect(current.analysis?.metricAggregates).toEqual({ value: "avg" });
    expect(current.metricStyles).toEqual({ value: "line" });
    expect(current.metricAxes).toEqual({ value: "right" });
    expect(current.metricNames).toEqual({ value: "На заказ" });
    await change("Агрегация · Выручка", "");
    expect(current.analysis?.metricAggregates).toBeUndefined();
  });

  it("switches the same card between a column and an expression without losing its appearance", async () => {
    const key = (id: string) => JSON.stringify([id, null, null]);
    await render({
      ...initial, kind: "composed", y: ["value", "metric_2"],
      metricNames: { value: "На заказ" }, metricStyles: { value: "area" },
      metricAxes: { value: "right" }, seriesColors: { [key("value")]: "#da5e12" },
      analysis: { metricAggregates: { value: "avg", metric_2: "max" } },
    }, false, wideResult);
    await openAxis("Ось Y");
    await click("Формула · Выручка");
    expect(control<HTMLTextAreaElement>("Формула метрики").value).toBe("avg([Выручка])");
    await click("Отменить ввод формулы");
    expect(current.y).toEqual(["value", "metric_2"]);
    await click("Формула · Выручка");
    await click("Применить формулу");
    const id = current.y[0];
    expect(id).toMatch(/^calc:/);
    expect(current.y).toEqual([id, "metric_2"]);
    expect(current.analysis?.formulas?.[id]?.expression).toBe("avg([Выручка])");
    expect(current.metricNames).toEqual({ [id]: "На заказ" });
    await click("Столбец · Выручка");
    expect(current.y[0]).toBe(id);
    await click("Формула · Выручка");
    expect(control("Изменить формулу · Выручка")).toBeTruthy();
    await click("Столбец · Выручка");
    await change("Столбец метрики · Выручка", "metric_1");
    expect(current.analysis?.formulas).toBeUndefined();
    expect(current.metricNames).toEqual({ metric_1: "На заказ" });
    expect(chartSpecSchema.parse(current)).toMatchObject({
      y: ["metric_1", "metric_2"],
      analysis: { metricAggregates: { metric_1: "sum", metric_2: "max" } },
      metricStyles: { metric_1: "area" }, metricAxes: { metric_1: "right" },
      seriesColors: { [key("metric_1")]: "#da5e12" },
    });
    await click("Удалить метрику · Метрика 1");
    expect(current.metricNames).toBeUndefined();
  });

  it("rebinds a composed row to a column and retains its colour, style and side", async () => {
    const oldKey = JSON.stringify(["value", null, null]);
    const newKey = JSON.stringify(["metric_1", null, null]);
    await render({
      ...initial, kind: "composed", y: ["value", "metric_2"],
      metricStyles: { value: "area", metric_2: "bar" },
      metricAxes: { value: "right", metric_2: "left" },
      seriesColors: { [oldKey]: "#da5e12" },
      seriesStyles: { [oldKey]: { opacity: 0.6 } },
      markRules: [{ seriesKey: oldKey, when: { field: "position", op: "last" }, style: { showLabel: true } }],
      analysis: { metricAggregates: { value: "min", metric_2: "max" } },
    }, false, wideResult);
    await openAxis("Ось Y");
    await change("Столбец метрики · Выручка", "metric_1");
    expect(chartSpecSchema.parse(current)).toMatchObject({
      y: ["metric_1", "metric_2"],
      metricStyles: { metric_1: "area", metric_2: "bar" },
      metricAxes: { metric_1: "right", metric_2: "left" },
      seriesColors: { [newKey]: "#da5e12" },
      seriesStyles: { [newKey]: { opacity: 0.6 } },
      markRules: [{ seriesKey: newKey }],
    });
    expect(current.analysis?.metricAggregates).toEqual({ metric_1: "sum", metric_2: "max" });
    expect(current.seriesColors?.[oldKey]).toBeUndefined();
    await change("Столбец метрики · Метрика 1", "group");
    expect(current.analysis?.metricAggregates).toEqual({ group: "count", metric_2: "max" });
  });

  it.each(["bar", "composed"] as const)(
    "replaces a metric on a %s chart at the limit without showing a counter",
    async (kind) => {
      const selected = Array.from(
        { length: 20 },
        (_, index) => `metric_${index + 1}`,
      );
      await render({ ...initial, kind, y: selected }, false, wideResult);
      await openAxis("Ось Y");
      expect(addMetric()).toBeNull();
      expect(metricCards()).toHaveLength(20);
      expect(host.textContent).not.toContain("/20");
      expect(host.textContent).not.toContain(
        "Чтобы добавить метрику, снимите одну отметку",
      );
      expect(current.y).toEqual(selected);
      await click("Удалить метрику · Метрика 20");
      await click("Добавить метрику");
      expect(metricOption("Метрика 20")).not.toBeNull();
      await click("Добавить · Метрика 21");
      if (kind === "composed") await chooseIcon("Вид метрики · Метрика 21", "area");
      expect(chartSpecSchema.parse(current).y).toEqual([
        ...selected.slice(0, -1),
        "metric_21",
      ]);
      expect(addMetric()).toBeNull();
      expect(metricOption("Метрика 20")).toBeNull();
    },
  );

  it("preserves a saved row count until a text field is explicitly added as a count", async () => {
    const source = {
      ...result,
      columns: result.columns.filter((column) => column.type === "String"),
    };
    const count = { ...initial, y: [], countRows: true };
    await render(count, false, source, [["Jan", "North"], ["Jan", "South"]]);
    await openAxis("Ось Y");
    expect(
      host.querySelector('summary[aria-label="Ось Y"]')?.textContent,
    ).toContain("Количество строк");
    expect(metricCards()).toEqual([]);
    expect(current).toEqual(count);
    await click("Добавить метрику");
    expect(metricOption("Месяц")).toBeNull();
    expect(metricOption("Регион")?.querySelector("small")?.textContent).toBe("Количество");
    await click("Добавить · Регион");
    expect(current.countRows).toBeUndefined();
    expect(current.y).toEqual(["group"]);
    expect(current.analysis?.metricAggregates).toEqual({ group: "count" });
    expect(metricCards()).toEqual(["Регион"]);
    const aggregate = control<HTMLSelectElement>("Агрегация · Регион");
    expect(aggregate.value).toBe("count");
    expect(aggregate.querySelector<HTMLOptionElement>('option[value="sum"]')?.disabled).toBe(true);
    expect(addMetric()).toBeNull();
  });

  it.each([
    ["vertical", "Ось X", "Ось Y"],
    ["horizontal", "Ось Y", "Ось X"],
  ] as const)(
    "replaces a saved row count with DuckDB sales on %s bars",
    async (orientation, categoryAxis, metricAxis) => {
      const source: ResultSet = {
        ...result,
        id: `sales-${orientation}`,
        columns: [
          { id: "month", name: "month", type: "VARCHAR" },
          { id: "district", name: "district", type: "VARCHAR" },
          { id: "sales", name: "sales", type: "HUGEINT" },
        ],
        source: {
          connectionId: "connection",
          sql: "select month, district, sales from sales_by_month",
        },
      };
      const rows = [
        ["2026-01", "North", "763486000"],
        ["2026-02", "North", "287316000"],
      ];
      const saved = chartSpecSchema.parse({
        kind: "bar",
        orientation,
        x: "month",
        y: [],
        series: "district",
        countRows: true,
        legend: true,
      });
      await render(saved, false, source, rows);
      await openAxis(categoryAxis);
      const category = host.querySelector<HTMLSelectElement>(
        `select[aria-label="${categoryAxis}"]`,
      );
      expect(category?.value).toBe("month");
      expect(category?.querySelector('option[value="sales"]')).toBeTruthy();
      await openAxis(metricAxis);
      expect(current.countRows).toBe(true);
      expect(chartSeries(source.columns, rows, current)[0].data).toEqual([
        ["2026-01", 1],
        ["2026-02", 1],
      ]);

      const axis = addMetric()?.closest("details");
      expect(axis?.querySelector("summary")?.getAttribute("aria-label")).toBe(
        metricAxis,
      );
      expect(axis?.textContent).toContain("Количество строк");
      await click("Добавить метрику");
      expect(metricOption("district")).toBeNull();
      expect(metricOption("sales")?.querySelector("span")?.textContent).toBe("sales");
      expect(metricOption("sales")?.querySelector("small")?.textContent).toBe("Сумма");
      await click("Добавить · sales");
      expect(metricCards()).toEqual(["sales"]);
      expect(addMetric()?.getAttribute("aria-expanded")).toBe("false");
      expect(metricOption("sales")).toBeNull();
      expect(document.activeElement).toBe(addMetric());
      const updated = chartSpecSchema.parse(current);
      expect(updated.countRows).toBeUndefined();
      expect(updated.x).toBe("month");
      expect(updated.y).toEqual(["sales"]);
      expect(updated.analysis?.metricAggregates).toEqual({ sales: "sum" });
      expect(chartSeries(source.columns, rows, updated)[0].data).toEqual([
        ["2026-01", 763486000],
        ["2026-02", 287316000],
      ]);
    },
  );

  it("preserves the default line and right axis after removing the first composed metric", async () => {
    await render(
      { ...initial, kind: "composed", y: ["value", "metric_30"] },
      false,
      wideResult,
    );
    await openAxis("Ось Y");
    await click("Удалить метрику · Выручка");
    const saved = chartSpecSchema.parse(current);
    expect(saved).toMatchObject({
      y: ["metric_30"],
      metricStyles: { metric_30: "line" },
      metricAxes: { metric_30: "right" },
    });
    await render(saved, false, wideResult);
    await openAxis("Ось Y");
    expect(metricCards()).toEqual(["Метрика 30"]);
    expect(activeChoice("Вид метрики · Метрика 30")).toBe("line");
    expect(activeChoice("Ось метрики · Метрика 30")).toBe("right");
  });

  it("exposes every composed metric with its own style and axis", async () => {
    await render(
      { ...initial, kind: "composed", y: ["value", "metric_30"] },
      false,
      wideResult,
    );
    await openAxis("Ось Y");
    await chooseIcon("Вид метрики · Выручка", "line");

    expect(
      host.querySelectorAll('[role="radiogroup"][aria-label^="Вид метрики ·"]'),
    ).toHaveLength(2);
    await chooseIcon("Ось метрики · Метрика 30", "left");
    await click("Оси");
    await change("Числа · правая ось Y", "percent");
    await click("Показывать · Левая ось Y");
    expect(current.metricAxes).toEqual({ value: "left", metric_30: "left" });
    expect(current.composedAxes).toEqual({
      left: { visible: false },
      right: { numberFormat: "percent" },
    });
    await click("Данные");
    await chooseIcon("Вид метрики · Метрика 30", "area");
    expect(current.metricStyles).toEqual({ value: "line", metric_30: "area" });

    expect(activeChoice("Вид метрики · Выручка")).toBe("line");
  });

  it("applies sparkline precision immediately and keeps the unit when cleared", async () => {
    await render({
      ...initial,
      kind: "sparkline",
      axisSettings: { left: { unit: "₽" } },
    });
    await click("Оси");
    const label = "Знаков после запятой · ось Y";
    const input = control<HTMLInputElement>(label);
    expect(input.matches('input[type="number"]')).toBe(true);
    expect([input.value, input.placeholder]).toEqual(["", "Авто"]);
    expect([input.min, input.max, input.step]).toEqual(["0", "8", "1"]);
    for (const decimals of [0, 8]) {
      await change(label, String(decimals));
      expect(current.axisSettings?.left).toEqual({ unit: "₽", decimals });
    }
    for (const invalid of ["-1", "9", "1.5"]) {
      await change(label, invalid);
      expect(current.axisSettings?.left?.decimals).toBe(8);
    }
    await change(label, "");
    expect(current.axisSettings?.left).toEqual({ unit: "₽" });
    expect(input.value).toBe("");
  });

  it.each([
    { spec: initial, text: "До 5 000 точек" },
    {
      spec: { kind: "histogram", x: "value", y: [], legend: false },
      text: "До 50 000 исходных строк",
    },
    {
      spec: { ...initial, kind: "heatmap", heatmapLayout: "month" },
      text: "Если за день есть несколько значений",
    },
  ] satisfies { spec: ChartSpec; text: string }[])(
    "shows the data limit on focus for $spec.kind charts",
    async ({ spec, text }) => {
      await render(spec);
      const settings = host.querySelector(
        'fieldset[aria-label="Настройки графика"]',
      );
      expect(settings).not.toBeNull();
      expect(settings?.textContent).not.toContain("Настройки графика");
      expect(settings?.textContent).not.toContain("2 строки");
      expect(host.textContent).not.toContain(text);
      const hint = control<HTMLButtonElement>("О данных графика");
      expect(hint.closest(".board-chart-types")).not.toBeNull();
      await act(async () => hint.focus());
      expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
        text,
      );
    },
  );

  it("hides legend controls for a single metric and remembers the preference across breakdowns", async () => {
    await render(initial, false, wideResult);
    const legend = () => host.querySelector(".board-chart-legend");
    await click("Оформление");
    expect(legend()).toBeNull();
    expect(current.legend).toBe(true);
    await click("Данные");
    await openAxis("Ось Y");
    await click("Добавить метрику");
    await click("Добавить · Метрика 1");
    await click("Оформление");
    expect(control<HTMLInputElement>("Легенда").checked).toBe(true);
    await click("Легенда");
    await click("Данные");
    await click("Удалить метрику · Метрика 1");
    await click("Оформление");
    expect(legend()).toBeNull();
    expect(current.legend).toBe(false);
    await click("Данные");
    await change("Разбивка", "group");
    await click("Оформление");
    expect(control<HTMLInputElement>("Легенда").checked).toBe(false);
  });

  it("groups appearance controls in independent disclosures and opens the common ones", async () => {
    await render({ ...initial, series: "group" });
    await click("Оформление");
    const sections = [
      ...host.querySelectorAll<HTMLDetailsElement>(
        ".chart-section:not([hidden]) details.board-inspector-section",
      ),
    ];
    expect(sections.map((section) => [
      section.querySelector("summary > span")?.textContent,
      section.open,
    ])).toEqual([
      ["Фон и палитра", true],
      ["Стили серий", false],
      ["Условное оформление", false],
      ["Легенда", false],
      ["Отображение", true],
    ]);
    for (const section of sections) {
      const title = section.querySelector("summary")!;
      const initialOpen = section.open;
      expect(title.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      await act(async () => title.click());
      expect(section.open).toBe(!initialOpen);
      expect(section.querySelector("summary")).toBe(title);
      await act(async () => title.click());
      expect(section.open).toBe(initialOpen);
    }
  });

  it("keeps a theme-aware automatic surface separate from no fill and explicit colors", async () => {
    await render();
    await click("Оформление");
    const trigger = control("Цвет подложки");
    expect(trigger.matches("button.is-compact")).toBe(true);
    expect(trigger.getAttribute("aria-description")).toBe("Без подложки");
    expect(host.querySelector('[aria-label="Подложка"]')).toBeNull();
    await click("Цвет подложки");
    const base = document.querySelector('[aria-label="Базовые цвета"]')!;
    expect(base.children).toHaveLength(14);
    const auto = base.firstElementChild!;
    expect(auto.getAttribute("aria-label")).toBe("Авто");
    expect(auto.getAttribute("title")).toContain("#202225");
    const clear = base.querySelector('[aria-label="Без подложки"]')!;
    expect(clear.getAttribute("aria-pressed")).toBe("true");
    expect(current.surface).toBeUndefined();
    await pick("Авто");
    expect(current.surface).toEqual({ mode: "auto" });
    expect(auto.getAttribute("aria-pressed")).toBe("true");
    expect(clear.getAttribute("aria-pressed")).toBe("false");
    try {
      await act(async () => { saveAppearance("blueprint"); });
      expect(auto.getAttribute("title")).toContain("#172033");
      expect(current.surface).toEqual({ mode: "auto" });
      await pick("Базовый цвет #55B8FF");
    } finally {
      await act(async () => { saveAppearance("miracle"); });
    }
    expect(current.surface).toEqual({ mode: "solid", color: "#55b8ff" });
    expect(trigger.getAttribute("aria-description")).toBe("#55B8FF");
    expect(auto.getAttribute("aria-pressed")).toBe("false");
    await pick("Без подложки");
    expect(current.surface).toEqual({ mode: "transparent", color: "#55b8ff" });
    expect(clear.getAttribute("aria-pressed")).toBe("true");
  });

  it("pairs the surface px fields and hides both on a transparent background", async () => {
    await render({ ...initial, surface: { mode: "auto" } });
    await click("Оформление");
    const names = ["Отступ, пикс.", "Скругление, пикс."];
    const labels = names.map((name) => {
      const input = control<HTMLInputElement>(name);
      const label = input.closest("label")!;
      expect(label.title).toContain(name.split(",")[0]);
      expect(label.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      expect(label.querySelector("span")?.textContent).toBe("px");
      expect([input.min, input.max]).toEqual(["0", "64"]);
      return label;
    });
    expect(labels[0].parentElement).toBe(labels[1].parentElement);
    await change(names[0], "0");
    await change(names[1], "64");
    expect(current.surface).toEqual({ mode: "auto", padding: 0, radius: 64 });
    await click("Цвет подложки");
    await pick("Без подложки");
    for (const name of names)
      expect(host.querySelector(`input[aria-label="${name}"]`)).toBeNull();
    await pick("Базовый цвет #FFFFFF");
    expect(names.map((name) => control<HTMLInputElement>(name).value)).toEqual([
      "0",
      "64",
    ]);
  });

  it("only warns for a contrast problem and offers Auto when it solves it", async () => {
    await render({
      ...initial,
      surface: {
        mode: "transparent",
        color: "#ffffff",
        padding: 12,
        radius: 5,
      },
    });
    const warning = () => host.querySelector<HTMLElement>(".chart-contrast");
    expect(warning()).toBeNull();
    await click("Оформление");
    await click("Цвет подложки");
    await pick("Базовый цвет #FFFFFF");
    await pick("Закрыть выбор цвета");
    expect(warning()?.textContent).toContain("Ряд «Выручка» сливается с фоном");
    const auto = warning()!.querySelector("button")!;
    expect(auto.textContent).toBe("Подобрать фон автоматически");
    await act(async () => auto.click());
    expect(current.surface).toEqual({
      mode: "auto",
      color: "#ffffff",
      padding: 12,
      radius: 5,
    });
    expect(warning()).toBeNull();
    await render({
      ...initial,
      seriesStyles: { '["value",null,null]': { opacity: 0.1 } },
    });
    expect(warning()?.textContent).toContain("Стили серий");
    expect(warning()?.querySelector("button")).toBeNull();
  });

  it("edits and clears individual series properties while keeping other styles and legacy colors", async () => {
    const key = '["value",null,null]';
    await render({
      ...initial,
      seriesColors: { [key]: "#112233" },
      seriesStyles: { [key]: { color: "#dfb986", borderColor: "#224466" } },
    });
    await openColors();
    expectColor("Цвет · Выручка", "#dfb986");
    await click("Стиль · Выручка");
    await change("Узор · Выручка", "crosshatch");
    await change("Непрозрачность · Выручка", "65");
    await change("Линия обводки · Выручка", "dotted");
    await change("Толщина обводки · Выручка", "2.5");
    expect(current.seriesStyles?.[key]).toEqual({
      color: "#dfb986",
      borderColor: "#224466",
      pattern: "crosshatch",
      opacity: 0.65,
      borderStyle: "dotted",
      borderWidth: 2.5,
    });
    await change("Толщина обводки · Выручка", "9");
    expect(current.seriesStyles?.[key]?.borderWidth).toBe(2.5);
    await click("Сбросить цвет · Выручка");
    expectColor("Цвет · Выручка", "#82aaff");
    expect(current.seriesColors).toBeUndefined();
    expect(current.seriesStyles?.[key]?.color).toBeUndefined();
    expect(current.seriesStyles?.[key]?.borderColor).toBe("#224466");
    await change("Непрозрачность · Выручка", "0");
    expect(current.seriesStyles?.[key]?.opacity).toBe(0);
    await change("Непрозрачность · Выручка", "");
    expect(current.seriesStyles?.[key]?.opacity).toBeUndefined();
    await click("Сбросить стиль · Выручка");
    expect(current.seriesStyles).toBeUndefined();
    expect(api).not.toHaveBeenCalled();
  });
  it("shows only requested labels with a position or date rule", async () => {
    await render({ ...initial, showLabels: true });
    await openRules();
    await click("Подписи без правила");
    await click("Добавить подпись");
    expect(current.markRules?.[0]).toEqual({
      when: { field: "position", op: "last" },
      style: { showLabel: true },
    });
    await change("Поле условия", "date");
    await change("Дата на оси X", "2026-03-01");
    await change("Подпись значения · Правило 1", "false");
    expect(current.showLabels).toBe(false);
    expect(chartSpecSchema.parse(current).markRules).toEqual([
      {
        when: { field: "date", op: "eq", value: "2026-03-01" },
        style: { showLabel: false },
      },
    ]);
  });
  it("saves ordered rules for a real breakdown, edits typed source values and restores them after reopening", async () => {
    const source = {
      ...result,
      columns: [
        ...result.columns,
        { id: "verified", name: "Проверено", type: "Nullable(Bool)" },
      ],
    };
    await render({ ...initial, series: "group" }, false, source);
    await openRules();
    await click("Добавить правило");
    expect(current.markRules?.[0].style).toEqual({});
    await change("Подпись значения · Правило 1", "true");
    expect(current.markRules?.[0].style).toEqual({ showLabel: true });
    for (const label of ["Цвет · Правило 1", "Цвет обводки · Правило 1"]) {
      expect(control(label).getAttribute("aria-description")).toBe("Без изменений");
      await click(label);
      await pick("Базовый цвет #22C55E");
      expect(control(label).getAttribute("aria-description")).toBe("#22C55E");
      await pick("Без изменений");
      await pick("Закрыть выбор цвета");
      expect(current.markRules?.[0].style).toEqual({ showLabel: true });
    }
    await change("Серия для правила", '["value","group","North"]');
    await change("Поле условия", "column");
    await change("Столбец условия", "verified");
    await change("С чем сравнить", "false");
    expect(current.markRules?.[0].when).toEqual({
      field: "column",
      columnId: "verified",
      op: "eq",
      value: false,
    });
    await change("Сравнение", "null");
    expect(current.markRules?.[0].when).toMatchObject({
      op: "eq",
      value: null,
    });
    expect(host.querySelector('[aria-label="С чем сравнить"]')).toBeNull();
    await change("Столбец условия", "value");
    await change("Сравнение", "gte");
    await change("С чем сравнить", "9007199254740993");
    expect(current.markRules?.[0].when).toMatchObject({
      op: "gte",
      value: "9007199254740993",
    });
    await change("С чем сравнить", "15.25");
    expect(current.markRules?.[0].when).toMatchObject({
      op: "gte",
      value: 15.25,
    });
    await change("Поле условия", "x");
    await change("С чем сравнить", "Jan");
    await change("Узор · Правило 1", "dots");
    await click("Выделить последний период");
    expect(current.markRules?.[1]).toMatchObject({
      when: { field: "position", op: "last" },
      style: {
        color: "#9299A4",
        opacity: 0.78,
        borderColor: "#BEC5D0",
        borderStyle: "dashed",
        pattern: "diagonal",
      },
    });
    await click("Выше · Правило 2");
    await change("Положение на оси", "first");
    expect(current.markRules?.[1]).toMatchObject({
      seriesKey: '["value","group","North"]',
      when: { field: "x", op: "eq", value: "Jan" },
      style: { pattern: "dots" },
    });
    expect(current.markRules?.[0].when).toEqual({
      field: "position",
      op: "first",
    });
    const saved = chartSpecSchema.parse(JSON.parse(JSON.stringify(current)));
    await render(saved, false, source);
    await openRules();
    await click("Редактировать · Правило 2");
    expect(control<HTMLInputElement>("С чем сравнить").value).toBe("Jan");
    expect(control<HTMLSelectElement>("Серия для правила").value).toBe(
      '["value","group","North"]',
    );
    await click("Удалить · Правило 1");
    expect(current.markRules).toHaveLength(1);
    await click("Удалить · Правило 1");
    expect(current.markRules).toBeUndefined();
  });

  it("limits rule creation and exposes histogram bin and frequency conditions", async () => {
    const rules = Array.from({ length: 32 }, () => ({
      when: { field: "position" as const, op: "last" as const },
      style: {},
    }));
    await render({
      ...initial,
      kind: "histogram",
      x: "value",
      y: [],
      markRules: rules,
    });
    await openRules();
    expect(control<HTMLButtonElement>("Добавить правило").disabled).toBe(true);
    expect(
      control<HTMLButtonElement>("Выделить последний период").disabled,
    ).toBe(true);
    await click("Редактировать · Правило 1");
    const fields = [...control<HTMLSelectElement>("Поле условия").options].map(
      (option) => option.label,
    );
    expect(fields).toEqual(["Частота", "Начало интервала", "Положение на оси"]);
    await change("Поле условия", "x");
    await change("С чем сравнить", "12.5");
    expect(current.markRules?.[0].when).toEqual({
      field: "x",
      op: "eq",
      value: 12.5,
    });
    await click("Удалить · Правило 1");
    expect(control<HTMLButtonElement>("Добавить правило").disabled).toBe(false);
  });
  it("keeps old defaults and independently changes axes, grid and labels", async () => {
    await render();
    await openAxis("Ось X");
    await openAxis("Ось Y");
    await click("Оформление");
    for (const name of ["Показывать ось X", "Показывать ось Y", "Сетка"])
      expect(control<HTMLInputElement>(name).checked).toBe(true);
    expect(control<HTMLInputElement>("Значения").checked).toBe(false);
    await click("Показывать ось X");
    await click("Сетка");
    await click("Значения");
    expect(current).toMatchObject({
      ...initial,
      showXAxis: false,
      showGrid: false,
      showLabels: true,
    });
    expect(control<HTMLInputElement>("Показывать ось Y").checked).toBe(true);
    await chooseIcon("Положение подписей", "inside");
    expect(current.labelPosition).toBe("inside");
  });
  it("keeps the KPI comparison when the desired direction changes", async () => {
    await render({ ...initial, kind: "sparkline", kpi: { enabled: true, comparison: "first" } });
    expect(activeChoice("Хорошая динамика KPI")).toBe("up");
    await chooseIcon("Хорошая динамика KPI", "down");
    expect(current.kpi).toEqual({ enabled: true, comparison: "first", direction: "down" });
  });
  it("preserves totals when changing the stack mode", async () => {
    await render({ ...initial, series: "group", stacked: true, showTotals: false });
    expect(activeChoice("Режим накопления")).toBe("absolute");
    await chooseIcon("Режим накопления", "percent");
    expect(current.stackMode).toBe("percent");
    expect(host.querySelector('input[aria-label="Итоги столбцов"]')).toBeNull();
    await chooseIcon("Режим накопления", "absolute");
    expect(control<HTMLInputElement>("Итоги столбцов").checked).toBe(false);
  });
  it.each(["vertical", "horizontal"] as const)(
    "defaults %s stacked bar totals on independently of segment labels",
    async (orientation) => {
      await render({ ...initial, orientation, stacked: true, series: "group" });
      expect(control<HTMLInputElement>("Итоги столбцов").checked).toBe(true);
      expect(control<HTMLInputElement>("Значения").checked).toBe(false);
      await click("Итоги столбцов");
      expect(current.showTotals).toBe(false);
      await click("Значения");
      expect(current.showLabels).toBe(true);
      expect(control<HTMLInputElement>("Итоги столбцов").checked).toBe(false);
      await click("Итоги столбцов");
      expect(current.showTotals).toBe(true);
      expect(current.showLabels).toBe(true);
    },
  );
  it.each([
    { kind: "bar", stacked: false, series: "group" },
    { kind: "bar", stacked: true },
    { kind: "line", stacked: true, series: "group" },
    { kind: "area", stacked: true, series: "group" },
    { kind: "scatter", stacked: true, series: "group" },
  ] as const)("omits totals when they do not apply: %j", async (patch) => {
    await render({ ...initial, ...patch, showTotals: false });
    expect(host.querySelector('input[aria-label="Итоги столбцов"]')).toBeNull();
    expect(current.showTotals).toBe(false);
  });
  it("retains the totals preference when stacking or breakdown is toggled", async () => {
    await render({ ...initial, stacked: true, series: "group" });
    await click("Итоги столбцов");
    await click("С накоплением");
    expect(host.querySelector('input[aria-label="Итоги столбцов"]')).toBeNull();
    await click("С накоплением");
    expect(control<HTMLInputElement>("Итоги столбцов").checked).toBe(false);
    await change("Разбивка", "");
    expect(host.querySelector('input[aria-label="Итоги столбцов"]')).toBeNull();
    await change("Разбивка", "group");
    expect(control<HTMLInputElement>("Итоги столбцов").checked).toBe(false);
    expect(current.showTotals).toBe(false);
  });
  it("keeps totals read-only with the rest of the chart appearance", async () => {
    await render({ ...initial, stacked: true, series: "group" }, true);
    const totals = control<HTMLInputElement>("Итоги столбцов");
    expect(totals.checked).toBe(true);
    expect(totals.matches(":disabled")).toBe(true);
    await act(async () => totals.click());
    expect(current.showTotals).toBeUndefined();
    expect(totals.checked).toBe(true);
  });
  it("shares the selected palette and metric color between Data and Appearance without fetching or running SQL", async () => {
    await render();
    await click("Оформление");
    await change("Палитра", "warm");
    await openColors();
    expectColor("Цвет · Выручка", "#f0ad72");
    const items = await colorOptions("Цвет · Выручка");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Тёплая · #F0AD72",
      "Тёплая · #EB8C87",
      "Тёплая · #E5C76B",
      "Тёплая · #D99DC4",
      "Тёплая · #B9C87F",
    ]);
    await act(async () => items[1].click());
    expect(current.palette).toBe("warm");
    expect(current.seriesStyles?.['["value",null,null]']?.color).toBe(
      "#eb8c87",
    );
    expect(host.textContent).not.toContain("Свой цвет ·");
    await keydown(items[1], "Escape");
    await click("Данные");
    await openAxis("Ось Y");
    expectColor("Цвет метрики · Выручка", "#eb8c87");
    await chooseColor("Цвет метрики · Выручка", "Тёплая · #B9C87F");
    await click("Оформление");
    expectColor("Цвет · Выручка", "#b9c87f");
    await click("Сбросить цвет · Выручка");
    expectColor("Цвет · Выручка", "#f0ad72");
    expect(Object.keys(current.seriesStyles ?? {})).toHaveLength(0);
    expect(current.seriesColors).toBeUndefined();
    expect(api).not.toHaveBeenCalled();
  });
  it("restores palette order across metrics while keeping their other styles", async () => {
    const first = '["value",null,null]';
    const second = '["metric_1",null,null]';
    await render(
      {
        ...initial,
        y: ["value", "metric_1"],
        seriesColors: { [first]: "#DFB986" },
        seriesStyles: { [second]: { color: "#c99bd8", pattern: "diagonal" } },
      },
      false,
      wideResult,
    );
    await click("Оформление");
    await openColors();
    expectColor("Цвет · Выручка", "#dfb986");
    expectColor("Цвет · Метрика 1", "#c99bd8");
    const reset = [...host.querySelectorAll("button")].find(
      (el) => el.textContent === "Вернуть порядок цветов палитры",
    )!;
    await act(async () => reset.click());
    expectColor("Цвет · Выручка", "#82aaff");
    expectColor("Цвет · Метрика 1", "#8ec9b0");
    expect(current.seriesColors).toBeUndefined();
    expect(current.seriesStyles).toEqual({ [second]: { pattern: "diagonal" } });
    expect(host.contains(reset)).toBe(false);
  });
  it("shows a chart palette snapshot from another browser and clears it when choosing a built-in one", async () => {
    const customPalette = {
      id: "another-browser-palette",
      name: "Фирменная",
      colors: ["#123abc", "#123abc"],
    };
    await render({ ...initial, customPalette });
    const palette = control<HTMLSelectElement>("Палитра");
    expect(palette.selectedOptions[0].textContent).toBe("Фирменная");
    expect(palettePreview()).toEqual(["rgb(18, 58, 188)", "rgb(18, 58, 188)"]);
    await change("Палитра", "warm");
    expect(current.palette).toBe("warm");
    expect(current.customPalette).toBeUndefined();
    expect(palette.selectedOptions[0].textContent).toBe("Тёплая");
    expect(palettePreview()[0]).toBe("rgb(240, 173, 114)");
  });
  it("keeps user colors out of the default palette and resets only color assignments on selection and explicit update", async () => {
    const palette = {
      id: "local",
      name: "Из библиотеки",
      colors: ["#123abc", "#321cab"],
    };
    const revised = { ...palette, name: "Новое название", colors: ["#ba3210"] };
    const writeLibrary = (palettes: CustomChartPalette[]) =>
      act(async () => {
        const key = SAVED_PALETTES_STORAGE_KEY;
        const newValue = JSON.stringify({ version: 1, palettes });
        window.localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      });
    await writeLibrary([
      palette,
      { id: "empty", name: "Без цветов", colors: [] },
    ]);
    const key = '["value",null,null]';
    const style = { opacity: 0.65, borderColor: "#224466" };
    const markRules: ChartSpec["markRules"] = [
      {
        when: { field: "value", op: "gt", value: 10 },
        style: { color: "#ac1234" },
      },
    ];
    await render({
      ...initial,
      seriesColors: { [key]: "#8ec9b0" },
      seriesStyles: {
        [key]: { ...style, color: "#c99bd8" },
        '["unused",null,null]': { color: "#dfb986" },
      },
      markRules,
    });
    await openAxis("Ось Y");
    const metrics = await colorOptions("Цвет метрики · Выручка");
    expect(metrics.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Стандартная · #82AAFF",
      "Стандартная · #8EC9B0",
      "Стандартная · #DFB986",
      "Стандартная · #C99BD8",
      "Стандартная · #EF9292",
    ]);
    await keydown(metrics[0], "Escape");
    await click("Оформление");
    await openColors();
    expectColor("Цвет · Выручка", "#c99bd8");
    const picker = control<HTMLSelectElement>("Палитра");
    const options = () => [...picker.options].map((item) => item.textContent);
    expect(options()).not.toContain("Без цветов");
    const option = [...picker.options].find(
      (item) => item.textContent === palette.name,
    )!;
    await change("Палитра", option.value);
    expect(current.customPalette).toEqual(palette);
    expect(current.seriesColors).toBeUndefined();
    expect(current.seriesStyles).toEqual({ [key]: style });
    expect(current.markRules).toEqual(markRules);
    expectColor("Цвет · Выручка", "#123abc");
    await chooseColor("Цвет · Выручка", "Из библиотеки · #321CAB");
    expect(current.seriesStyles?.[key]).toEqual({ ...style, color: "#321cab" });
    expect(host.textContent).not.toContain("Свой цвет ·");
    await writeLibrary([revised]);
    expect(current.customPalette).toEqual(palette);
    expect(palettePreview()).toEqual(["rgb(18, 58, 188)", "rgb(50, 28, 171)"]);
    expectColor("Цвет · Выручка", "#321cab");
    expect(picker.selectedOptions[0].textContent).toBe(palette.name);
    const apply = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Применить изменения палитры",
    )!;
    await act(async () => apply.click());
    expect(current.customPalette).toEqual(revised);
    expect(palettePreview()).toEqual(["rgb(186, 50, 16)"]);
    expect(current.seriesStyles).toEqual({ [key]: style });
    expect(current.markRules).toEqual(markRules);
    expectColor("Цвет · Выручка", "#ba3210");
    expect(picker.selectedOptions[0].textContent).toBe(revised.name);
    expect(host.contains(apply)).toBe(false);
    await writeLibrary([]);
    expect(picker.selectedOptions[0].textContent).toBe(revised.name);
    expect(palettePreview()).toEqual(["rgb(186, 50, 16)"]);
    expect(chartSpecSchema.parse(current).customPalette).toEqual(revised);
    expect(api).not.toHaveBeenCalled();
  });
  it("loads saved breakdown values only when opened and resets group colors on palette change", async () => {
    await render({ ...initial, series: "group" });
    expect(api).not.toHaveBeenCalled();
    await openColors();
    expect(api).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api).mock.calls[0][0]).toBe(
      "/api/result-sets/snapshot-one/chart",
    );
    await chooseColor("Цвет · Выручка · South", "Стандартная · #DFB986");
    const key = Object.keys(current.seriesStyles ?? {})[0];
    expect(key).toContain("South");
    expect(current.seriesStyles?.[key]?.color).toBe("#dfb986");
    expectColor("Цвет · Выручка · North", "#82aaff");
    expectColor("Цвет · Выручка · South", "#dfb986");
    await change("Палитра", "cool");
    expect(current.seriesStyles).toBeUndefined();
    expectColor("Цвет · Выручка · North", "#75b9f2");
    expectColor("Цвет · Выручка · South", "#72d4cc");
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("edits grouped histogram colors from the full table snapshot without fetching raw chart points", async () => {
    const source = { ...result, id: "histogram-group-colors", rowCount: 6500 };
    const rows = Promise.withResolvers<{
      result: ResultSet;
      rows: (string | number)[][];
    }>();
    vi.mocked(api).mockReturnValueOnce(rows.promise);
    await render(
      { ...initial, kind: "histogram", x: "value", y: [], series: "group" },
      false,
      source,
    );
    expect(control<HTMLSelectElement>("Числовой столбец").options).toHaveLength(
      1,
    );
    await openColors();
    expect(host.textContent).toContain("Загрузка серий…");
    await act(async () =>
      rows.resolve({
        result: source,
        rows: [
          ["Jan", 10, "North"],
          ["Feb", 20, "South"],
        ],
      }),
    );
    expectColor("Цвет · North", "#155dfc");
    expectColor("Цвет · South", "#8ec5ff");
    expect(palettePreview().slice(0, 2)).toEqual([
      "rgb(21, 93, 252)",
      "rgb(142, 197, 255)",
    ]);
    await click("С накоплением");
    expectColor("Цвет · North", "#2b7fff");
    expect(palettePreview()[0]).toBe("rgb(43, 127, 255)");
    await chooseColor("Цвет · South", "Стандартная · #193CB8");
    expect(current.seriesStyles?.['["value","group","South"]']?.color).toBe(
      "#193cb8",
    );
    const saved = JSON.parse(JSON.stringify(current)) as ChartSpec;
    await render(saved, false, source);
    expect(
      host.querySelector('[aria-label="Тип графика: Гистограмма"]'),
    ).not.toBeNull();
    await openColors();
    expectColor("Цвет · South", "#193cb8");
    expect(vi.mocked(api).mock.calls.map(([url]) => url)).toEqual([
      "/api/result-sets/histogram-group-colors/table",
    ]);
  });

  it("leaves the type picker available when the histogram snapshot exceeds its limit", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("Снимок превышает лимит"));
    await render({ ...initial, kind: "histogram", x: "value", y: [] }, false, {
      ...result,
      id: "oversized-histogram",
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Не удалось подготовить данные графика",
    );
    expect(
      host.querySelector<HTMLButtonElement>(
        '[aria-label="Тип графика: Гистограмма"]',
      )?.disabled,
    ).toBe(false);
  });

  it.each([
    { seriesColors: { '["value",null,null]': "#112233" } },
    { seriesStyles: { '["value",null,null]': { color: "#aabbcc" } } },
  ])(
    "ignores an out-of-palette assignment without rewriting the saved spec %j",
    async (saved) => {
      const spec = { ...initial, ...saved };
      const before = structuredClone(spec);
      await render(spec);
      await openAxis("Ось Y");
      expectColor("Цвет метрики · Выручка", "#82aaff");
      await click("Оформление");
      await openColors();
      expectColor("Цвет · Выручка", "#82aaff");
      expect(host.querySelector('[aria-label="HEX · Выручка"]')).toBeNull();
      expect(host.textContent).not.toContain("Свой цвет ·");
      const options = await colorOptions("Цвет · Выручка");
      expect(options[0].getAttribute("aria-checked")).toBe("true");
      expect(
        document.querySelector('[aria-label="Палитра цветов"]'),
      ).toBeNull();
      expect(document.querySelector('[aria-label="Свой цвет"]')).toBeNull();
      await keydown(options[0], "Escape");
      expect(current).toEqual(before);
    },
  );
  it("keeps axis settings usable when loading series fails and offers retry", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("Snapshot unavailable"));
    await render({ ...initial, series: "group" });
    await openColors();
    expect(host.textContent).toContain("Не удалось загрузить серии");
    await openAxis("Ось Y");
    await click("Показывать ось Y");
    expect(current.showYAxis).toBe(false);
    const retry = [...host.querySelectorAll("button")].find(
      (el) => el.textContent === "Повторить",
    )!;
    await act(async () => retry.click());
    expect(control("Цвет · Выручка · South")).toBeTruthy();
  });
  it("disables all appearance editors in read-only mode", async () => {
    await render(initial, true);
    await openColors();
    const hint = control<HTMLButtonElement>("О данных графика");
    expect(hint.matches(":disabled")).toBe(false);
    for (const el of host.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLButtonElement
    >("input, select, button"))
      if (el !== hint) expect(el.matches(":disabled")).toBe(true);
    expect(current).toEqual(initial);
  });
  it("can switch off breakdown after a failed load and edit metric colors", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("Snapshot unavailable"));
    await render({ ...initial, series: "group" });
    await openColors();
    expect(host.textContent).toContain("Не удалось загрузить серии");
    await change("Разбивка", "");
    expect(host.textContent).not.toContain("Не удалось загрузить серии");
    await chooseColor("Цвет · Выручка", "Стандартная · #8EC9B0");
    expect(
      Object.values(current.seriesStyles ?? {}).map((style) => style.color),
    ).toEqual(["#8ec9b0"]);
  });
  it("keeps the search clearable after switching from many groups to a single metric", async () => {
    vi.mocked(api).mockResolvedValueOnce({
      result,
      rows: Array.from({ length: 31 }, (_, i) => ["Jan", i, `Region ${i}`]),
    });
    await render({ ...initial, series: "group" });
    await openColors();
    await change("Найти серию", "Region 30");
    expect(control("Цвет · Выручка · Region 30")).toBeTruthy();
    await change("Разбивка", "");
    await change("Найти серию", "");
    expect(control("Цвет · Выручка")).toBeTruthy();
  });
});
