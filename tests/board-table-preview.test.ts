// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import BoardTablePreview from "../src/client/board/BoardTablePreview";
import type { BoardNodeData, TableSpec } from "../src/shared/types";
import { createEmptyVisualTable, type VisualTableSpec } from "../src/shared/visual-table";

const table: TableSpec = { version: 1, sourceSchema: "" };
const manual: VisualTableSpec = {
  version: 1,
  columns: [
    { id: "city", name: "Город", type: "text" },
    { id: "sales", name: "Продажи", type: "number" },
    { id: "secret", name: "Заметки", type: "text" },
  ],
  rows: [
    { id: "a", values: { city: "Москва", sales: 11, secret: "скрыто" } },
    { id: "b", values: { city: "Казань", sales: 29 } },
  ],
  edits: [{ rowId: "a", columnId: "sales", value: 17 }],
};

function render(data: Partial<BoardNodeData>) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(BoardTablePreview, {
    data: { kind: "table", title: "", visualTable: manual, ...data } as BoardNodeData,
    width: 480,
    height: 240,
  }));
  return host.firstElementChild as HTMLElement;
}

it("renders visible captions and edited values locally, without leaking hidden columns", () => {
  const preview = render({ table: { ...table, columns: { secret: { hidden: true } } } });
  expect(preview.textContent).toContain("Город");
  expect(preview.textContent).toContain("Москва\nКазань");
  expect(preview.textContent).toContain("17\n29");
  expect(preview.textContent).not.toMatch(/Заметки|скрыто|11/);
  expect(preview.querySelector("button, input, table, .ag-root")).toBeNull();
  expect(manual.rows![0].values.sales).toBe(11);
});

it("uses the authored heading color and masks mapped or unevaluated manual cells", () => {
  const preview = render({
    visibleColumns: ["city", "sales"],
    visualTable: {
      ...manual,
      formatting: [{ target: { kind: "headerCell", columnId: "city" }, style: { background: "#112233" } }],
      columns: manual.columns.map(column => column.id === "sales" ? { ...column, formula: "2 * 3" } : column),
    },
    table: { ...table, columns: { city: { mappings: [{ value: "Москва", text: "Регион 1" }] } } },
  });
  expect(preview.querySelector("span")?.style.backgroundColor).toBe("rgb(17, 34, 51)");
  expect(preview.textContent).toContain("Регион 1");
  expect(preview.textContent).not.toMatch(/Москва|Заметки|скрыто|2 \* 3|17|29/);
});

it("keeps all three columns of a new table blank and respects the plain first row", () => {
  const preview = render({ visualTable: createEmptyVisualTable() });
  expect(preview.children).toHaveLength(3);
  expect(preview.textContent?.trim()).toBe("");
  expect(preview.hasAttribute("data-plain-first-row")).toBe(true);
});

it("uses the saved snapshot schema, aliases, visible subset and order without SQL row data", () => {
  const preview = render({
    kind: "result", visualTable: undefined, resultSetId: "source",
    visibleColumns: ["a", "b"],
    table: {
      ...table, sourceSchema: '[["a","Город","String"],["b","qty","Int64"],["c","Личное","String"]]',
      order: ["b", "c", "a"], columns: { b: { label: "Итого" } },
      appearance: { headerBackground: "#113355", rowBackground: "#eafaff" },
    },
  });
  expect(preview.textContent).toBe("ИтогоГород");
  expect(preview.style.getPropertyValue("--table-header-background")).toBe("#113355");
  expect(preview.style.getPropertyValue("--table-row-background")).toBe("#eafaff");
});

it.each([
  { visualTable: { ...manual, filters: [{ columnId: "city", op: "eq" as const, value: "Пермь" }] } },
  { visualTable: { ...manual, sort: { columnId: "sales", direction: "desc" as const } } },
  { visualTable: { ...manual, sourceResultSetId: "sql" } },
  { visualTable: { ...manual, rowOrder: ["b", "a"] } },
  { table: { ...table, filters: [{ column: "city", op: "isNull" as const }] } },
  { table: { ...table, sort: { column: "sales", direction: "desc" as const } } },
])("never substitutes raw values for an unavailable result %#", patch => {
  const preview = render(patch);
  expect(preview.textContent).toContain("Город");
  expect(preview.textContent).not.toMatch(/Москва|Казань|скрыто|17/);
});

it("falls back to a neutral grid for transformed and unknown schemas", () => {
  const transformed = render({ table: { ...table, pivot: { row: "city", column: "secret", value: "sales", aggregate: "sum" } } });
  const unknown = render({ kind: "result", visualTable: undefined, table: { ...table, sourceSchema: "legacy" } });
  for (const preview of [transformed, unknown]) {
    expect(preview.classList.contains("board-table-preview")).toBe(true);
    expect(preview.textContent).toBe("");
  }
});

it("bounds both DOM and text for a large table", () => {
  const preview = render({ visualTable: {
    ...manual,
    columns: Array.from({ length: 100 }, (_, i) => ({ id: String(i), name: "X" + i, type: "text" as const })),
    rows: Array.from({ length: 1000 }, (_, i) => ({ id: String(i), values: { "0": "Y".repeat(9000) } })),
    edits: [],
  } });
  expect(preview.querySelectorAll("*").length).toBeLessThan(20);
  expect(preview.textContent!.length).toBeLessThan(2000);
});
