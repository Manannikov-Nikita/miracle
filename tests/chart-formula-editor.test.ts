// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import ChartFormulaEditor from "../src/client/board/ChartFormulaEditor";
import { CHART_EXPRESSION_LIMIT } from "../src/shared/chart-expression";
import { chooseSelectOption } from "./helpers/select";

type Props = ComponentProps<typeof ChartFormulaEditor>;
let dispose: () => void;
afterEach(async () => {
  await act(async () => dispose());
  vi.unstubAllGlobals();
});

async function mount(options: Partial<Props> = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  dispose = () => { root.unmount(); host.remove(); };
  const onSave = vi.fn(), onCancel = vi.fn();
  await act(async () => root.render(createElement(ChartFormulaEditor, {
    columns: [
      { id: "gross", name: "выручка", type: "Float64" },
      { id: "orders", name: "заказы", type: "UInt64" },
      { id: "product", name: "товар", type: "String" },
    ],
    onSave, onCancel, ...options,
  })));
  return {
    onSave, onCancel,
    name: host.querySelector<HTMLInputElement>('[aria-label="Название метрики"]')!,
    formula: host.querySelector<HTMLTextAreaElement>('[aria-label="Формула метрики"]')!,
    apply: host.querySelector<HTMLButtonElement>('[aria-label="Применить формулу"]')!,
    cancel: host.querySelector<HTMLButtonElement>('[aria-label="Отменить ввод формулы"]')!,
    aggregate: host.querySelector<HTMLButtonElement>('[aria-label="Агрегатная функция"]')!,
    insert: host.querySelector<HTMLButtonElement>('[aria-label="Вставить столбец"]')!,
  };
}
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function key(input: HTMLElement, key: string, metaKey = false) {
  await act(async () => {
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, bubbles: true, cancelable: true }));
  });
}
async function insertItem(trigger: HTMLElement, label: string) {
  await key(trigger, "ArrowDown");
  const item = [...document.querySelectorAll<HTMLElement>('.chart-formula-columns [role="menuitem"]')]
    .find(el => el.querySelector("span")?.textContent === label)!;
  await act(async () => item.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

it("keeps a calculated metric local until the name and expression are valid and explicitly applied", async () => {
  const { name, formula, apply, onSave } = await mount();
  expect(name.maxLength).toBe(200);
  expect(formula.maxLength).toBe(CHART_EXPRESSION_LIMIT);
  expect(apply.disabled).toBe(true);
  await type(formula, "sum(выручка)");
  await type(name, "  ");
  expect(apply.disabled).toBe(true);
  await type(name, "  Средний чек ");
  for (const invalid of ["sum(", "sum(нет)", "avg(товар)"]) {
    await type(formula, invalid);
    expect(formula.getAttribute("aria-invalid")).toBe("true");
    expect(apply.disabled).toBe(true);
    await key(formula, "Enter", true);
  }
  const expression = "sum(выручка) / sum(заказы)";
  await type(formula, expression);
  expect(onSave).not.toHaveBeenCalled();
  expect(apply.disabled).toBe(false);
  await act(async () => apply.click());
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ name: "Средний чек", expression });
});

it("inserts a call at the caret and replaces just the selected column in a call", async () => {
  const { aggregate, formula, insert } = await mount();
  expect(aggregate.textContent).toBe("sum");
  await type(formula, "100 *  / count(*)");
  formula.setSelectionRange(6, 6);
  await insertItem(insert, "выручка");
  expect(formula.value).toBe("100 * sum([выручка]) / count(*)");
  expect(document.activeElement).toBe(formula);
  expect(formula.selectionStart).toBe("100 * sum([выручка])".length);
  formula.setSelectionRange(formula.value.indexOf("["), formula.value.indexOf("]") + 1);
  await insertItem(insert, "заказы");
  expect(formula.value).toBe("100 * sum([заказы]) / count(*)");
  await type(formula, "count(");
  await insertItem(insert, "товар");
  expect(formula.value).toBe("count([товар])");
});

it("supports text counts and the row count shortcut, including edits and keyboard save", async () => {
  const initial = { name: "Заполненность", expression: "count(*)" };
  const { aggregate, formula, insert, onSave } = await mount({ initial });
  await chooseSelectOption(aggregate, "count");
  formula.select();
  await insertItem(insert, "товар");
  expect(formula.value).toBe("count([товар])");
  await type(formula, formula.value + " / ");
  await insertItem(insert, "Все строки");
  await key(formula, "Enter", true);
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    name: initial.name, expression: "count([товар]) / count(*)",
  });
});

it("disambiguates repeated names, escapes the column ID and cancels without saving", async () => {
  const { aggregate, formula, insert, onSave, onCancel } = await mount({ columns: [
    { name: "Цена", type: "Float64", id: "old" },
    { name: "Цена", type: "Float64", id: "new]price" },
  ] });
  await chooseSelectOption(aggregate, "median");
  await insertItem(insert, "Цена · new]price");
  expect(formula.value).toBe("median(@[new]]price])");
  expect(formula.getAttribute("aria-invalid")).toBe("false");
  await key(formula, "Escape");
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
});

it("disables edits when read-only and lets the user close the editor", async () => {
  const { name, formula, apply, aggregate, insert, cancel, onCancel, onSave } = await mount({
    initial: { name: "Заказы", expression: "sum(заказы)" }, disabled: true,
  });
  for (const field of [name, formula, apply, aggregate, insert]) expect(field.disabled).toBe(true);
  await act(async () => cancel.click());
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
});
