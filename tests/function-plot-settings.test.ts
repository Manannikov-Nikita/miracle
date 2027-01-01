// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FunctionPlotSettings from "../src/client/board/FunctionPlotSettings";
import {
  FUNCTION_PLOT_LIMIT,
  createFunctionPlot,
  functionPlotColors,
  functionPlotSchema,
  type FunctionPlotSpec,
} from "../src/shared/function-plot";
import { chooseSelectOption } from "./helpers/select";

let dispose: () => void;
let current: FunctionPlotSpec;
let changes: FunctionPlotSpec[];
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  dispose = () => { root.unmount(); host.remove(); };
  changes = [];
  function Editor() {
    const [spec, setSpec] = useState(createFunctionPlot);
    current = spec;
    return createElement(FunctionPlotSettings, {
      spec,
      onChange(next) {
        changes.push(next);
        setSpec(next);
      },
    });
  }
  await act(async () => root.render(createElement(Editor)));
});
afterEach(async () => {
  await act(async () => dispose());
  vi.unstubAllGlobals();
  for (const change of changes) expect(functionPlotSchema.parse(change)).toEqual(change);
});

const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const add = () => document.querySelector<HTMLButtonElement>(".function-plot-add")!;
async function click(element: HTMLElement) {
  await act(async () => element.click());
}
async function type(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function escape(label: string) {
  await act(async () => {
    field(label).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

it("keeps incomplete bounds local and applies a valid pair together, including localized negatives", async () => {
  const min = "Минимум по оси X", max = "Максимум по оси X";
  for (const value of ["", "−", "-1,", "1e", "-1000000001", "12,5"]) {
    await type(min, value);
    expect(field(min).getAttribute("aria-invalid")).toBe("true");
  }
  expect(changes).toEqual([]);
  await type(max, "25.75");
  expect(changes).toHaveLength(1);
  expect(current).toMatchObject({ xMin: 12.5, xMax: 25.75 });
  await type(min, "−0,25");
  await type(max, "1e9");
  expect(current).toMatchObject({ xMin: -0.25, xMax: 1e9 });
  await type(min, "0");
  await type(max, "1e-9");
  expect(current.xMax).toBe(1e9);
  await escape(max);
  expect(field(max).value).toBe("1000000000");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("edits Y independently and toggles the two axes and grid without clearing the range", async () => {
  await type("Минимум по оси Y", "-.5");
  await type("Максимум по оси Y", ".5");
  await click(field("Показывать ось Y"));
  expect(current).toMatchObject({ showX: true, showY: false, showGrid: true });
  await click(field("Показывать ось X"));
  await click(document.querySelector<HTMLInputElement>('.function-plot-settings fieldset > label input')!);
  expect(current).toEqual({
    ...createFunctionPlot(), yMin: -0.5, yMax: 0.5, showX: false, showY: false, showGrid: false,
  });
});

it("keeps invalid expressions out of the saved graph, including while editing other settings", async () => {
  const input = "Формула 1";
  const initial = current.functions[0];
  await type(input, "2cos(");
  expect(changes).toHaveLength(0);
  expect(field(input).getAttribute("aria-invalid")).toBe("true");
  await click(field("Скрыть функцию 1"));
  expect(current.functions[0]).toEqual({ ...initial, visible: false });
  expect(field(input).value).toBe("2cos(");
  await escape(input);
  expect(field(input).value).toBe(initial.expression);
  await click(field("Показать функцию 1"));
  await type(input, "exp(x)+2x");
  await chooseSelectOption(field("Вид функции 1"), "x =");
  expect(current.functions[0]).toEqual({ ...initial, expression: "exp(y)+2y", variable: "y" });
  await type(input, "2sin(x)");
  expect(current.functions[0].expression).toBe("exp(y)+2y");
  await type(input, "2sin(y)");
  expect(current.functions[0].expression).toBe("2sin(y)");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("edits the color through the shared palette and permits an empty coordinate plane", async () => {
  await click(field("Цвет функции 1"));
  await click(field("Базовый цвет #000000"));
  expect(current.functions[0].color).toBe("#000000");
  await click(field("Закрыть выбор цвета"));
  await click(field("Удалить функцию 1"));
  expect(current.functions).toEqual([]);
  await click(add());
  expect(current.functions[0].color).toBe(functionPlotColors[0]);
});

it("focuses new functions, reuses freed colors and limits the number of curves", async () => {
  await click(add());
  const second = field("Формула 2");
  expect(document.activeElement).toBe(second);
  expect([second.selectionStart, second.selectionEnd]).toEqual([0, second.value.length]);
  await type("Формула 2", "x^2");
  const saved = current.functions[1];
  await click(field("Удалить функцию 1"));
  await click(add());
  expect(current.functions[0]).toEqual(saved);
  expect(current.functions[1].color).toBe(functionPlotColors[0]);
  for (let n = 2; n < FUNCTION_PLOT_LIMIT; n++) await click(add());
  expect(new Set(current.functions.map(f => f.color)).size).toBe(FUNCTION_PLOT_LIMIT);
  expect(add().disabled).toBe(true);
});
