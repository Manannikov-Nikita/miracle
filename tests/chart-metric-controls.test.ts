// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ChartSettings } from "../src/client/board/ResultView";
import { chartSpecSchema } from "../src/shared/board-schema";
import { chartMetricColumns } from "../src/shared/chart-aggregates";
import { prepareTableData } from "../src/shared/tableModel";
import type { ChartSpec, ResultSet } from "../src/shared/types";
import { chooseSelectOption } from "./helpers/select";

const result: ResultSet = {
  id: crypto.randomUUID(),
  columns: [
    { id: "month", name: "Месяц", type: "String" },
    { id: "orders", name: "Заказы", type: "UInt64" },
    { id: "sales", name: "Выручка", type: "Float64" },
  ],
  rowCount: 0,
  byteCount: 0,
  createdAt: "2026-11-04",
  source: { connectionId: "connection", sql: "select month, orders, sales" },
};

// Keep the real data hook and the projected output schema. Only the server
// boundary is stubbed, so the editor must distinguish derived and source fields.
vi.mock("../src/client/api", () => ({
  api: async (_url: string, init: { body: string }) => {
    const data = prepareTableData(result.columns, []);
    return { ...data, columns: chartMetricColumns(JSON.parse(init.body).query, data.columns) };
  },
  getResultRows: vi.fn(),
  evaluateVisualTable: vi.fn(),
}));

let dispose: () => void;
afterEach(async () => {
  await act(async () => dispose());
  vi.unstubAllGlobals();
});

async function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  dispose = () => { root.unmount(); host.remove(); };
  let current: ChartSpec = { kind: "bar", x: "month", y: ["orders"], legend: true };
  function Editor() {
    const [spec, setSpec] = useState(current);
    return createElement(ChartSettings, {
      result, spec,
      onChange(next) {
        current = chartSpecSchema.parse(next);
        setSpec(current);
      },
    });
  }
  const field = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  const click = async (label: string) => act(async () => field(label).click());
  async function type(label: string, value: string) {
    const input = field(label);
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await act(async () => root.render(createElement(Editor)));
  await click("Ось Y");
  return { field, click, type, getSpec: () => current };
}

it("keeps the legend name local to a metric and cancels or resets an edit", async () => {
  const { field, type, getSpec } = await setup();
  const label = "Название в легенде · Заказы";
  const name = field(label) as HTMLInputElement;
  const press = async (key: string) => act(async () => {
    name.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await type(label, "  Сделки  ");
  expect(getSpec().metricNames).toBeUndefined();
  await press("Enter");
  expect(getSpec().metricNames).toEqual({ orders: "Сделки" });
  expect(name.value).toBe("Сделки");
  expect(field("Столбец метрики · Заказы").textContent).toBe("Заказы");
  expect(result.columns[1].name).toBe("Заказы");
  expect(getSpec().analysis).toBeUndefined();
  await type(label, "Не сохранять");
  await press("Escape");
  expect(name.value).toBe("Сделки");
  await type(label, "");
  await act(async () => name.blur());
  expect(getSpec().metricNames).toBeUndefined();
  expect(name.value).toBe("Заказы");
});

it("switches between both add panels without inserting another metric", async () => {
  const { field, click, getSpec } = await setup();
  await click("Добавить метрику");
  await click("Добавить формулу");
  expect(field("Добавить · Выручка")).toBeNull();
  expect(field("Формула метрики")).toBeTruthy();
  await click("Добавить метрику");
  expect(field("Формула метрики")).toBeNull();
  expect(field("Добавить · Выручка")).toBeTruthy();
  expect(getSpec().y).toEqual(["orders"]);
});

it("adds a sum to a raw chart, changes its aggregate, then adds and edits a formula in place", async () => {
  const { field, click, type, getSpec } = await setup();
  expect(field("Агрегация · Заказы").textContent).toBe("Без агрегации");
  expect(getSpec().analysis).toBeUndefined();
  await click("Добавить метрику");
  await click("Добавить · Выручка");
  expect(getSpec().y).toEqual(["orders", "sales"]);
  expect(getSpec().analysis?.metricAggregates?.sales).toBe("sum");
  expect(field("Агрегация · Выручка").textContent).toBe("Сумма");
  await chooseSelectOption(field("Агрегация · Выручка"), "Среднее");
  expect(getSpec().analysis?.metricAggregates?.sales).toBe("avg");
  await click("Добавить формулу");
  await type("Название метрики", "Средний чек");
  const expression = "sum(выручка) / sum(заказы)";
  await type("Формула метрики", expression);
  expect(getSpec().analysis?.formulas).toBeUndefined();
  await click("Применить формулу");
  const id = getSpec().y[2];
  expect(id).toMatch(/^calc:/);
  expect(getSpec().analysis?.formulas).toEqual({ [id]: { name: "Средний чек", expression } });
  await click("Изменить формулу · Средний чек");
  await type("Формула метрики", "sum(Средний чек)");
  expect(field("Применить формулу").hasAttribute("disabled")).toBe(true);
  await type("Формула метрики", "sum(выручка) / count(*)");
  await click("Применить формулу");
  expect(getSpec().y).toEqual(["orders", "sales", id]);
  expect(getSpec().analysis?.formulas?.[id]?.expression).toBe("sum(выручка) / count(*)");
  expect(getSpec().analysis?.metricAggregates?.sales).toBe("avg");
  await click("Удалить метрику · Средний чек");
  expect(getSpec().y).toEqual(["orders", "sales"]);
  expect(getSpec().analysis?.formulas).toBeUndefined();
});
