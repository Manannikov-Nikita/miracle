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
