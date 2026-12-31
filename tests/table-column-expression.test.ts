// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TableSettings from "../src/client/board/TableSettings";
import { ColorPaletteContext } from "../src/client/colors/ColorSwatches";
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

it("edits threshold swatches in the shared palette and gives new rules unused colors", async () => {
  const palette = { id: "local", name: "Отчёт", colors: ["#123abc", "#654321"] };
  const thresholds = [{ value: "-10", color: "red" }, { value: "30", color: "#123ABC" }];
  const onChange = vi.fn();
  await act(async () => root.render(createElement(ColorPaletteContext.Provider, { value: palette },
    createElement(TableSettings, {
      grid,
      result: { columns: visualTableResultColumns(grid) },
      spec: {
        ...visualTableLayout(grid),
        columns: { price: { display: "color-background", thresholds } },
      },
      target: { section: "columns", columnId: "price" },
      onChange,
    }),
  )));
  const row = host.querySelector<HTMLElement>(".table-threshold")!;
  expect(row.querySelector('[role="combobox"] .table-threshold-symbol')?.textContent).toBe("≥");
  expect(row.querySelectorAll('[role="combobox"]')).toHaveLength(1);
  const color = row.querySelector<HTMLButtonElement>('[aria-label="Цвет порога 1"]')!;
  expect(color.title).toBe("Цвет порога 1");
  expect(color.querySelector<HTMLElement>(".miracle-color-chip")!.style.backgroundColor).toBe("rgb(239, 156, 156)");
  await act(async () => host.querySelector<HTMLButtonElement>(".table-threshold-add")!.click());
  const added = tableSpecSchema.parse(onChange.mock.calls[0][0]);
  expect(added.columns?.price.thresholds).toEqual([...thresholds, { value: "0", color: "#654321" }]);
  await act(async () => color.click());
  const picker = document.querySelector('[role="dialog"]')!;
  expect(picker.textContent).toContain("#EF9C9C");
  await act(async () => picker.querySelector<HTMLButtonElement>('[aria-label="Отчёт · #654321"]')!.click());
  const edited = tableSpecSchema.parse(onChange.mock.calls[1][0]);
  expect(edited.columns?.price.thresholds).toEqual([{ value: "-10", color: "#654321" }, thresholds[1]]);
  expect(edited.columns?.price.display).toBe("color-background");
  expect(picker.isConnected).toBe(true);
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
  const group = section.querySelector('[role="group"][aria-label="Оформление ячейки"]')!;
  expect(group.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")).toBe("Цветовая шкала");
  const scale = section.querySelectorAll<HTMLElement>(
    'button[aria-label="Цвет минимума"], .table-scale-preview, button[aria-label="Цвет максимума"]',
  );
  expect(Array.from(scale, item => item.getAttribute("aria-label") ?? "preview"))
    .toEqual(["Цвет минимума", "preview", "Цвет максимума"]);
  expect([scale[0].title, scale[2].title]).toEqual(["Цвет минимума", "Цвет максимума"]);
  expect(section.textContent).not.toMatch(/#[a-f0-9]{6}|Чем ближе значение/i);
  expect(section.querySelector('[aria-label="Цвет порога 1"]')).toBeNull();
  await act(async () => scale[0].click());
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
