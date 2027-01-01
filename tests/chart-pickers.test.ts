// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ChartTypePicker from "../src/client/board/ChartTypePicker";
import { ChartYColumnPicker } from "../src/client/board/ChartYColumnPicker";
import { defaultChart } from "../src/client/board/model";
import { withMetricSelection } from "../src/client/board/chart-metrics";
import type { ChartSpec, Column } from "../src/shared/types";

const city = { id: "city", name: "Город", type: "String" };
const amount = { id: "amount", name: "Сумма", type: "Float64" };
const orders = { id: "orders", name: "Заказы", type: "UInt64" };
const cost = { id: "cost", name: "Затраты", type: "Decimal(12,2)" };
const columns = [city, amount, orders, cost];
const base: ChartSpec = {
  kind: "bar",
  x: city.id,
  y: [amount.id],
  legend: true,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function key(element: HTMLElement, key: string) {
  return act(async () => {
    element.focus();
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

it("chooses distinct fields regardless of column order and starts new charts on a transparent background", () => {
  expect(defaultChart([amount, city, orders])).toMatchObject({
    kind: "bar",
    x: city.id,
    y: [amount.id],
    surface: { mode: "transparent" },
  });
  expect(defaultChart([amount, orders])).toMatchObject({
    x: amount.id,
    y: [orders.id],
  });
  const identifier = { ...orders, id: "store_id", name: "store_id" };
  expect(defaultChart([amount, identifier])).toMatchObject({
    x: identifier.id,
    y: [amount.id],
  });
  expect(defaultChart([amount])).toMatchObject({
    kind: "histogram",
    x: amount.id,
    y: [],
  });
  expect(defaultChart([city])).toMatchObject({
    x: city.id,
    countRows: true,
    y: [],
  });
});

async function openTypes(spec: ChartSpec, source: Column[]) {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(ChartTypePicker, {
        spec,
        columns: source,
        disabled: false,
        onChange,
      }),
    ),
  );
  const trigger = host.querySelector("button")!;
  await key(trigger, "ArrowDown");
  const scatter = document.querySelector<HTMLElement>(
    '[role="menuitemradio"][aria-label="Точки"]',
  )!;
  return { scatter, onChange };
}

it.each([
  { spec: base, x: orders.id, y: [amount.id] },
  {
    spec: { ...base, y: [amount.id, orders.id] },
    x: cost.id,
    y: [amount.id, orders.id],
  },
  {
    spec: { ...base, y: [amount.id, orders.id, cost.id] },
    x: cost.id,
    y: [amount.id, orders.id],
  },
  { spec: { ...base, x: orders.id }, x: orders.id, y: [amount.id] },
  { spec: { ...base, countRows: true, y: [] }, x: amount.id, y: [orders.id] },
  {
    spec: { ...base, kind: "histogram" as const, x: orders.id, y: [] },
    x: orders.id,
    y: [amount.id],
  },
])("offers a valid scatter pair for $spec", async ({ spec, x, y }) => {
  const { scatter, onChange } = await openTypes(spec, columns);
  await key(scatter, "Enter");
  expect(onChange.mock.calls[0][0]).toMatchObject({ kind: "scatter", x, y });
  expect(onChange.mock.calls[0][0].countRows).toBeUndefined();
});

it("explains disabled chart types without requiring a hover", async () => {
  const { scatter, onChange } = await openTypes(base, [city, amount]);
  expect(scatter.getAttribute("aria-disabled")).toBe("true");
  expect(scatter.textContent).toContain("Нужны два числовых поля");
  await act(async () => scatter.click());
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps repeated aggregates together when choosing a numeric scatter axis", async () => {
  const saved: ChartSpec = {
    ...base, y: [amount.id, orders.id, "metric:mean"],
    analysis: { metricSources: { "metric:mean": amount.id }, metricAggregates: { "metric:mean": "avg" } },
  };
  const menu = await openTypes(saved, [city, amount, orders]);
  await key(menu.scatter, "Enter");
  expect(menu.onChange.mock.calls[0][0]).toMatchObject({
    kind: "scatter", x: orders.id, y: [amount.id, "metric:mean"],
  });
  const onlyOne = await openTypes({ ...saved, y: [amount.id, "metric:mean"] }, [city, amount]);
  expect(onlyOne.scatter.getAttribute("aria-disabled")).toBe("true");
});

it("binds task endpoints without grouping them and restores numerical metrics on exit", async () => {
  const source = [
    { id: "finish", name: "Окончание", type: "Date" },
    { id: "task", name: "Задача", type: "String" },
    { id: "pct", name: "Прогресс, %", type: "UInt8" },
    { id: "start", name: "Дата начала", type: "String" },
    city,
  ];
  const filter = { column: city.id, value: "Пермь" };
  const chart: ChartSpec = { ...base, x: "task", y: ["pct"], series: city.id,
    analysis: { month: true, aggregate: "sum", filter } };
  const menu = await openTypes(chart, source);
  await key(document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="Гант"]')!, "Enter");
  const gantt = withMetricSelection(chart, menu.onChange.mock.calls[0][0], source);
  expect(gantt).toMatchObject({
    kind: "gantt", x: "task", y: ["start", "finish"], ganttProgress: "pct", series: city.id,
  });
  expect(gantt.analysis).toEqual({ filter });
  const next = await openTypes(gantt, source);
  await key(document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="Столбцы"]')!, "Enter");
  expect(next.onChange.mock.calls[0][0]).toMatchObject({ kind: "bar", y: ["pct"] });
  expect(next.onChange.mock.calls[0][0].ganttProgress).toBeUndefined();
});

it("keeps the metric list mounted through a WebKit button press", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(ChartYColumnPicker, {
        columns: [amount, orders, cost],
        value: [amount.id],
        onAdd: onChange,
      }),
    ),
  );
  const trigger = host.querySelector<HTMLButtonElement>(".chart-metric-add")!;
  await act(async () => trigger.click());
  const option = host.querySelector<HTMLButtonElement>(
    '[aria-label="Добавить · Затраты"]',
  )!;
  const press = async (button: HTMLButtonElement) => {
    await act(async () => {
      // On macOS WebKit blurs the previous control without focusing a clicked button.
      if (
        button.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        )
      )
        (document.activeElement as HTMLElement)?.blur();
    });
    await act(async () => button.click());
  };
  await press(option);
  expect(onChange).toHaveBeenCalledExactlyOnceWith(cost.id);
  await press(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

it("searches unselected metrics and keeps the add panel ready for the next field", async () => {
  const metrics = Array.from({ length: 25 }, (_, i) => ({
    id: String(i),
    name: "Метрика " + i,
  }));
  const changed = vi.fn();
  function Picker() {
    const [value, setValue] = useState(["2"]);
    return createElement(ChartYColumnPicker, {
      columns: metrics,
      value,
      onAdd: (id) => {
        const ids = [...value, id];
        changed(ids);
        setValue(ids);
      },
    });
  }
  await act(async () => root.render(createElement(Picker)));
  const trigger = host.querySelector<HTMLButtonElement>(
    '[aria-label="Добавить метрику"]',
  )!;
  const search = () =>
    host.querySelector<HTMLInputElement>('[aria-label="Найти метрику"]')!;
  const options = () => [
    ...host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Добавить · "]',
    ),
  ];
  expect(trigger.textContent).toBe("Добавить метрику");
  await key(trigger, "ArrowDown");
  expect(document.activeElement).toBe(search());
  expect(options()).toHaveLength(24);
  expect(options().map((o) => o.textContent)).not.toContain("Метрика 2");
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(search(), value);
      search().dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("метрика 24");
  expect(options().map((o) => o.textContent)).toEqual(["Метрика 24"]);
  await key(search(), "Enter");
  expect(changed).toHaveBeenLastCalledWith(["2", "24"]);
  expect(search().value).toBe("");
  expect(options()).toHaveLength(23);
  expect(options().map((o) => o.textContent)).not.toContain("Метрика 24");
  expect(host.textContent).not.toContain("/20");
  await key(search(), "ArrowDown");
  expect(document.activeElement).toBe(options()[0]);
  await key(options()[0], "ArrowUp");
  expect(document.activeElement).toBe(search());
  await key(search(), "ArrowUp");
  expect(document.activeElement).toBe(trigger);
  await key(trigger, "ArrowDown");
  expect(document.activeElement).toBe(search());
  await type("zzz");
  expect(options()).toHaveLength(0);
  expect(document.body.textContent).toContain("Метрики не найдены");
  await key(search(), "Escape");
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  await key(trigger, "ArrowDown");
  expect(search().value).toBe("");
  expect(options()).toHaveLength(23);
  await act(async () => options()[0].click());
  expect(changed).toHaveBeenLastCalledWith(["2", "24", "0"]);
  expect(document.activeElement).toBe(search());
  await act(async () => search().blur());
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
