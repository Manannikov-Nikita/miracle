// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TableSettings from "../src/client/board/TableSettings";
import { tableSpecSchema } from "../src/shared/table-schema";
import { createTableSpec } from "../src/shared/tableModel";
import type { TableSpec } from "../src/shared/types";

const columns = [
  { id: "platform", name: "Платформа", type: "String" },
  { id: "dau", name: "DAU", type: "UInt64" },
  { id: "date", name: "Дата", type: "Date" },
  { id: "hidden", name: "Служебное", type: "String" },
  { id: "country", name: "Страна", type: "String" },
];
let host: HTMLDivElement, root: Root, current: TableSpec;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  current = {
    ...createTableSpec(columns),
    order: ["date", "dau", "country"],
    columns: { hidden: { hidden: true }, country: { label: "Регион" } },
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

function button(label: string) {
  return [...host.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label ||
      item.textContent?.trim() === label,
  )!;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function key(target: HTMLElement, key: string) {
  await act(async () => {
    target.focus();
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}
async function openView() {
  function render() {
    root.render(
      createElement(TableSettings, {
        result: { columns },
        spec: current,
        onChange(next) {
          current = tableSpecSchema.parse(JSON.parse(JSON.stringify(next)));
          render();
        },
      }),
    );
  }
  await act(async () => render());
  await click("Вид");
}
async function enableNesting() {
  const check = [...host.querySelectorAll("label")].find(
    (label) => label.textContent?.trim() === "Вложенные строки",
  )!;
  await act(async () => check.click());
}
it("takes visible dimensions from left to right, allows reordering and resets the levels", async () => {
  await openView();
  await enableNesting();
  const defaults = {
    multilevel: true,
    root: "total",
    groupBy: ["date", "country"],
    column: "platform",
  };
  expect(current.nesting).toEqual(defaults);
  expect(
    [...host.querySelectorAll("ol li span")].map((s) => s.textContent),
  ).toEqual(["1. Дата", "2. Регион", "3. Платформа"]);
  expect(button("Переместить Дата выше").disabled).toBe(true);
  await click("Переместить Регион ниже");
  expect(current.nesting).toEqual({
    ...defaults,
    groupBy: ["date", "platform"],
    column: "country",
  });
  await click("Убрать уровень Платформа");
  expect(current.nesting?.groupBy).toEqual(["date"]);
  await key(button("Добавить уровень"), "ArrowDown");
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  expect(options.map((o) => o.textContent)).toEqual([
    "DAU",
    "Платформа",
    "Служебное",
  ]);
  await key(options[0], "Enter");
  expect(current.nesting?.column).toBe("dau");
  await click("Слева направо");
  expect(current.nesting).toEqual(defaults);
});

it("opens a legacy single-level layout unchanged and preserves its root in either mode", async () => {
  const legacy = { groupBy: ["date"], column: "platform", root: "ИТОГО" };
  current.nesting = legacy;
  await openView();
  expect(button("Один уровень").getAttribute("aria-pressed")).toBe("true");
  expect(current.nesting).toEqual(legacy);
  await click("Иерархия");
  expect(current.nesting).toEqual({ ...legacy, multilevel: true });
  await click("Использовать NULL");
  await click("Один уровень");
  expect(current.nesting).toEqual({ ...legacy, multilevel: false, root: null });
});

it("does not leave an empty hierarchy when there is a single visible dimension", async () => {
  current.columns = {
    ...current.columns,
    platform: { hidden: true },
    country: { hidden: true },
  };
  await openView();
  await enableNesting();
  expect(current.nesting).toMatchObject({ groupBy: [], column: "date" });
  expect(button("Убрать уровень Дата").disabled).toBe(true);
});
