// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TableSettings from "../src/client/board/TableSettings";
import {
  visualTableLayout,
  visualTableResultColumns,
} from "../src/shared/board-table-layout";
import type { VisualTableSpec } from "../src/shared/visual-table";
import { tableSpecSchema } from "../src/shared/table-schema";

const grid: VisualTableSpec = {
  version: 1,
  sourceResultSetId: "11111111-1111-4111-8111-111111111111",
  sourceSchema: JSON.stringify([["price", "Цена", "UInt32"]]),
  columns: [
    { id: "price", name: "Цена", type: "number", sourceColumnId: "price" },
    { id: "total", name: "Итог", type: "number", formula: "Цена * 2" },
    { id: "note", name: "Примечание", type: "text" },
    { id: "paid", name: "Оплачено", type: "boolean" },
  ],
  edits: [],
};
let host: HTMLDivElement, root: Root;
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

async function render(
  columnId: string,
  editExpression?: (id: string) => void,
  disabled = false,
) {
  await act(async () =>
    root.render(
      createElement(TableSettings, {
        grid,
        result: { columns: visualTableResultColumns(grid) },
        spec: visualTableLayout(grid),
        target: { section: "columns", columnId },
        editExpression,
        disabled,
        onChange: vi.fn(),
      }),
    ),
  );
  return host.querySelector<HTMLButtonElement>(
    'button[aria-label="Тип и SQL-выражение"]',
  );
}

it("shows the selected column type and formula and opens its editor by id", async () => {
  const edit = vi.fn();
  const total = await render("total", edit);
  expect(total?.textContent).toContain("Число");
  expect(total?.textContent).toContain("Цена * 2");
  await act(async () => total!.click());
  expect(edit).toHaveBeenCalledOnce();
  expect(edit).toHaveBeenCalledWith("total");

  const note = await render("note", edit);
  expect(note?.textContent).toContain("Текст");
  expect(note?.textContent).not.toContain("Цена * 2");
  const paid = await render("paid", edit, true);
  expect(paid?.textContent).toContain("Да / нет");
  expect(paid?.disabled).toBe(true);
  await act(async () => paid!.click());
  expect(edit).toHaveBeenCalledOnce();
});

it("hides the editor for SQL source columns or when editing is unavailable", async () => {
  expect(await render("price", vi.fn())).toBeNull();
  expect(await render("total")).toBeNull();
});

it("offers both custom scale colors instead of thresholds for numeric cells", async () => {
  const colorScale = { min: "#00aabb", max: "#abba00" };
  const layout = visualTableLayout(grid);
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(TableSettings, {
        grid,
        result: { columns: visualTableResultColumns(grid) },
        spec: {
          ...layout,
          columns: {
            price: {
              display: "color-scale",
              colorScale,
              thresholds: [{ value: "30", color: "red" }],
            },
          },
        },
        target: { section: "columns", columnId: "price" },
        onChange,
      }),
    ),
  );
  const section = host.querySelector(
    'summary[aria-label="Условное оформление"]',
  )!.parentElement!;
  expect(section.textContent).toContain("Цветовая шкала");
  expect(section.textContent).toContain("#00AABB");
  expect(section.textContent).toContain("#ABBA00");
  expect(section.querySelector('[aria-label="Цвет порога 1"]')).toBeNull();
  await act(async () =>
    section
      .querySelector<HTMLButtonElement>('[aria-label="Цвет минимума"]')!
      .click(),
  );
  const picker = document.querySelector('[role="dialog"]')!;
  const swatch = picker.querySelector<HTMLButtonElement>(
    ".miracle-color-swatch",
  )!;
  await act(async () => swatch.click());
  expect(picker.isConnected).toBe(true);
  expect(picker.querySelector("h2")?.hidden).toBe(true);
  expect(picker.textContent).not.toMatch(/Отмена|Применить/);
  expect(onChange).toHaveBeenCalledOnce();
  const saved = tableSpecSchema.parse(onChange.mock.calls[0][0]);
  expect(saved.columns?.price.colorScale?.max).toBe(colorScale.max);
  expect(saved.columns?.price.colorScale?.min).not.toBe(colorScale.min);
});
