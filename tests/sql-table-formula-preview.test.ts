// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SqlTableFormulaPreview from "../src/client/board/SqlTableFormulaPreview";
import type {
  VisualTableColumn,
  VisualTableResult,
  VisualTableScalar,
  VisualTableSpec,
} from "../src/shared/visual-table";

const quantity: VisualTableColumn = {
  id: "quantity",
  name: "Количество",
  type: "number",
};
const cost: VisualTableColumn = {
  id: "cost",
  name: "Стоимость",
  type: "number",
  formula: "[Количество] * 10",
};
const spec: VisualTableSpec = {
  version: 1,
  columns: [quantity, cost],
  rows: [5, 4, 1].map((value) => ({
    id: `row-${value}`,
    values: { quantity: value },
  })),
  edits: [],
  filters: [{ columnId: "quantity", op: "gte", value: "4" }],
  sort: { columnId: "quantity", direction: "desc" },
};

const page = (
  values: VisualTableScalar[],
  column = cost,
  offset = 0,
  totalRowCount = values.length,
): VisualTableResult => ({
  columns: [quantity, column],
  rows: values.map((value, index) => ({
    id: `row-${offset + index}`,
    values: { [column.id]: value },
  })),
  summaries: {},
  sourceRowCount: 3,
  totalRowCount,
  offset,
  limit: 500,
  sql: "",
  parameters: [],
  elapsedMs: 1,
});

let host: HTMLDivElement;
let root: Root;
let fetchTable: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fetchTable = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchTable);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function render(
  props: Partial<ComponentProps<typeof SqlTableFormulaPreview>> = {},
) {
  await act(async () =>
    root.render(
      createElement(SqlTableFormulaPreview, { spec, column: cost, ...props }),
    ),
  );
}
const previous = () =>
  host.querySelector<HTMLButtonElement>('[aria-label="Предыдущая строка"]')!;
const next = () =>
  host.querySelector<HTMLButtonElement>('[aria-label="Следующая строка"]')!;
const finishDebounce = () => act(async () => vi.advanceTimersByTimeAsync(500));

it("reuses the loaded page for both rows when only the reference quotes changed", async () => {
  await render({
    column: { ...cost, formula: '"Количество" * 10' },
    initialRow: 1,
    page: page(["50", "40"]),
  });
  expect(host.textContent).toContain("= 40");
  expect(host.textContent).toContain("2 из 2");
  expect(next().disabled).toBe(true);
  await act(async () => previous().click());
  expect(host.textContent).toContain("= 50");
  expect(host.textContent).toContain("1 из 2");
  expect(previous().disabled).toBe(true);
  await finishDebounce();
  expect(fetchTable).not.toHaveBeenCalled();
});

it("shows the raw formula beside the override for the sorted row, including a manual blank", async () => {
  const edited: VisualTableSpec = {
    ...spec,
    edits: [{ rowId: "row-4", columnId: cost.id, value: null }],
  };
  const saved = page(["50", null]);
  saved.rows[0].id = "row-5";
  saved.rows[1].id = "row-4";
  const preview = structuredClone(saved);
  preview.rows[1].formulaValue = "40";
  fetchTable.mockResolvedValueOnce(Response.json(preview));
  await render({ spec: edited, page: saved, initialRow: 1 });
  await finishDebounce();
  expect(fetchTable).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetchTable.mock.calls[0][1]?.body))).toMatchObject({
    previewColumnId: cost.id,
    table: { edits: edited.edits, filters: edited.filters, sort: edited.sort },
  });
  expect(host.querySelector("output")?.textContent).toBe("По формуле · 40");
  expect(host.textContent).toContain("Вручную · пусто");
  await act(async () => previous().click());
  expect(host.querySelector("output")?.textContent).toBe("= 50");
  expect(host.textContent).not.toContain("Вручную");
  expect(fetchTable).toHaveBeenCalledOnce();
});

it("evaluates only the settled draft with the existing filters and ignores a late obsolete response", async () => {
  const first = { ...cost, formula: "[Количество] * 11" };
  const second = {
    ...cost,
    formula: "[Количество] > 4",
    type: "boolean" as const,
  };
  const obsolete = Promise.withResolvers<Response>();
  fetchTable.mockReturnValueOnce(obsolete.promise);
  fetchTable.mockResolvedValueOnce(Response.json(page([true, false], second)));
  const existing = page(["50", "40"]);
  await render({ page: existing });
  await render({
    page: existing,
    column: { ...cost, formula: "[Количество] *" },
  });
  await render({ page: existing, column: first });
  expect(host.textContent).not.toContain("= 50");
  expect(fetchTable).not.toHaveBeenCalled();
  await finishDebounce();
  expect(fetchTable).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetchTable.mock.calls[0][1]?.body))).toMatchObject({
    offset: 0,
    table: {
      filters: spec.filters,
      sort: spec.sort,
      columns: [quantity, { ...first, formula: '"Количество" * 11' }],
    },
  });

  await render({ page: existing, column: second });
  expect(fetchTable.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await finishDebounce();
  expect(host.textContent).toContain("= Да");
  await act(async () => next().click());
  expect(host.textContent).toContain("= Нет");
  await act(async () =>
    obsolete.resolve(Response.json(page(["55", "44"], first))),
  );
  expect(host.textContent).toContain("= Нет");
  expect(fetchTable).toHaveBeenCalledTimes(2);
  expect(spec.columns[1]).toBe(cost);
});

it("clamps the selected row when a draft filter leaves fewer results", async () => {
  const changed = { ...cost, formula: "[Количество] * 20" };
  fetchTable.mockImplementation(async (_url, init) => {
    const { offset } = JSON.parse(String(init?.body));
    return Response.json(page(offset === 0 ? ["100"] : [], changed, offset, 1));
  });
  await render({ initialRow: 100, column: changed });
  await finishDebounce();
  await finishDebounce();
  expect(host.textContent).toContain("= 100");
  expect(host.textContent).toContain("1 из 1");
  expect(next().disabled).toBe(true);
  expect(previous().disabled).toBe(true);
  expect(fetchTable).toHaveBeenCalledTimes(2);
});

it("keeps an incomplete draft neutral while suggestions are open and shows its error after they close", async () => {
  const column = { ...cost, formula: "sum" };
  await render({ column, suggestionsOpen: true });
  await finishDebounce();
  expect(host.querySelector("output")?.textContent).toBe("= —");
  expect(fetchTable).not.toHaveBeenCalled();

  await render({ column, suggestionsOpen: false });
  expect(host.querySelector("output")?.textContent).toBe("Нет столбца «sum».");
  expect(fetchTable).not.toHaveBeenCalled();
});

it("evaluates a complete draft while suggestions are open", async () => {
  const column = { ...cost, formula: "SUM([Количество])" };
  fetchTable.mockResolvedValueOnce(Response.json(page(["9"], column)));
  await render({ column, suggestionsOpen: true });
  await finishDebounce();
  expect(host.querySelector("output")?.textContent).toBe("= 9");
  expect(fetchTable).toHaveBeenCalledOnce();
});

it("shows empty results and reports evaluator errors in place", async () => {
  fetchTable.mockResolvedValueOnce(Response.json(page([])));
  fetchTable.mockResolvedValueOnce(
    Response.json(
      { error: "Формула должна возвращать число." },
      { status: 422 },
    ),
  );
  await render();
  await finishDebounce();
  expect(host.textContent).toContain("Нет строк");
  expect(host.textContent).not.toContain("1 из 0");

  await render({
    column: { ...cost, formula: "'текст'" },
    suggestionsOpen: true,
  });
  await finishDebounce();
  expect(host.textContent).toContain("Формула должна возвращать число.");
  expect(host.textContent).not.toContain("Нет строк");
});
