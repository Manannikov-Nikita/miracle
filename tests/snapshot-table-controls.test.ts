// @vitest-environment jsdom
import { getGridApi } from "ag-grid-community";
import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BoardVisualTable from "../src/client/board/BoardVisualTable";
import TableView from "../src/client/board/TableView";
import { BoardTableMenuContext, createTableMenuRegistry } from "../src/client/board/board-table-menu";
import { createTableSpec } from "../src/client/board/tableModel";
import type { Cell, ResultSet, TableSpec } from "../src/shared/types";
import { createResultVisualTable, type VisualTableSpec } from "../src/shared/visual-table";

const { snapshot, evaluate } = vi.hoisted(() => ({ snapshot: vi.fn(), evaluate: vi.fn() }));
vi.mock("../src/client/api", () => ({
  api: snapshot, evaluateVisualTable: evaluate, getResultRows: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;
let menu: ReturnType<typeof createTableMenuRegistry>;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  if (!globalThis.CSS?.escape)
    vi.stubGlobal("CSS", { ...globalThis.CSS, escape: (id: string) => id.replace(/[^\w-]/g, c => "\\" + c) });
  await import("../src/client/board/SnapshotTableGrid");
  menu = createTableMenuRegistry();
  host = document.createElement("div");
  host.className = "board-workspace";
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pivot(count = 2, period = "Q1") {
  const result: ResultSet = {
    id: crypto.randomUUID(),
    columns: [
      { id: "city", name: "Город", type: "String" },
      { id: "period", name: "Период", type: "String" },
      { id: "sales", name: "Продажи", type: "Int64" },
    ],
    rowCount: count, byteCount: count * 30, createdAt: "2026-10-23T00:00:00Z",
    source: { connectionId: "source", sql: "select city, period, sales" },
  };
  const rows: Cell[][] = Array.from({ length: count }, (_, i) => [`Город ${i + 1}`, period, i + 1]);
  const spec: TableSpec = {
    ...createTableSpec(result.columns),
    reshape: { kind: "pivot", rows: ["city"], column: "period", value: "sales" },
  };
  return { result, rows, spec };
}

const grid = () => host.querySelector<HTMLElement>(".sql-table-grid")!;
const api = () => getGridApi(grid().querySelector<HTMLElement>(".ag-root-wrapper")!)!;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
function cell(columnId: string, index = 0) {
  // Use the display order, independent of how AG Grid escapes pivot IDs in the DOM.
  const position = api().getAllDisplayedColumns().findIndex(column => column.getColId() === columnId);
  return grid().querySelector<HTMLElement>(
    `.ag-row[row-index="${index}"] .ag-cell[aria-colindex="${position + 1}"]`,
  )!;
}

async function pressKey(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event;
}

async function focusPivotCell(columnId: string) {
  await act(async () => api().setFocusedCell(0, columnId));
  await vi.waitFor(() => expect(document.activeElement).toBe(cell(columnId)));
}

async function renderCard(content: ReactElement) {
  await act(async () => root.render(
    createElement(BoardTableMenuContext.Provider, { value: menu },
      createElement("div", { className: "board-canvas" },
        createElement("article", {
          className: "board-artifact-selected", "data-board-table-card": true, "data-canvas-table": true,
        }, content))),
  ));
  await vi.waitFor(() => expect(host.querySelector(".ag-root-wrapper")).not.toBeNull());
}

async function renderSnapshot(count = 2, period = "Q1") {
  const { result, rows, spec } = pivot(count, period);
  const initialRows = rows.slice(0, 200);
  snapshot.mockResolvedValue({ result, rows });
  const save = vi.fn();
  function Card() {
    const [table, setTable] = useState(spec);
    return createElement(TableView, {
      result, initialRows, spec: table, boardGrid: true, formattingActive: true,
      onChange(next) { save(next); setTable(next); },
    });
  }
  await renderCard(createElement(Card));
  return save;
}

// The overlay clips its grips against the grid and the visible canvas.
function showControls() {
  const rect = (element: Element, x: number, y: number, width: number, height: number) =>
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(x, y, width, height));
  rect(host.querySelector(".table-format-layer")!, 0, 0, 900, 600);
  rect(grid(), 100, 100, 400, 180);
  rect(grid().querySelector(".ag-header")!, 100, 100, 400, 30);
  rect(grid().querySelector(".ag-grid-viewport")!, 100, 130, 400, 150);
  grid().querySelectorAll(".ag-header-cell[col-id]").forEach((header, i) =>
    rect(header, 100 + 200 * i, 100, 200, 30));
  grid().querySelectorAll(".ag-row[row-index]").forEach(row =>
    rect(row, 100, 130 + Number(row.getAttribute("row-index")) * 30, 400, 30));
}

it("fits the full pivot on the canvas and keeps the expanded view scrollable", async () => {
  const save = await renderSnapshot(205);
  expect(host.querySelector('.board-canvas [role="toolbar"][aria-label="Форматирование таблицы"]')).not.toBeNull();
  const scroll = "Прокрутка таблицы";
  expect(button(scroll).getAttribute("aria-pressed")).toBe("true");
  expect(api().getDisplayedRowCount()).toBe(200);
  await act(async () => button(scroll).click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ scrollable: false }));
  expect(grid().dataset.tableScrollable).toBe("false");
  expect(api().getDisplayedRowCount()).toBe(205);
  expect(api().getDisplayedRowAtIndex(204)?.data).toEqual(["Город 205", 205]);

  const expand = menu.getItems().find(item => item.label === "Развернуть таблицу")!;
  await act(async () => expand.onSelect!());
  expect(grid().closest(".board-table-surface-expanded")).not.toBeNull();
  expect(grid().dataset.tableScrollable).not.toBe("false");
  expect(api().getDisplayedRowCount()).toBe(200);
  expect(button(scroll)).toBeNull();
  await act(async () => button("Вернуться на доску").click());
  expect(grid().dataset.tableScrollable).toBe("false");
  expect(api().getDisplayedRowCount()).toBe(205);
  await act(async () => button(scroll).click());
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ scrollable: true }));
  expect(grid().dataset.tableScrollable).toBe("true");
  expect(api().getDisplayedRowCount()).toBe(200);
  expect(snapshot).toHaveBeenCalledOnce();
});

it("starts the next page at the top without moving sideways", async () => {
  await renderSnapshot(405);
  const viewport = grid().querySelector<HTMLElement>(".ag-grid-viewport")!;
  viewport.scrollLeft = 95;
  viewport.scrollTop = 320;
  await act(async () => button("Следующая страница").click());
  expect(api().getDisplayedRowAtIndex(0)?.data).toEqual(["Город 201", 201]);
  expect(viewport.scrollTop).toBe(0);
  expect(viewport.scrollLeft).toBe(95);
});

it.each([
  { scope: "table", key: "b", modifier: "metaKey", field: "bold", label: "Жирный" },
  { scope: "column", key: "i", modifier: "ctrlKey", field: "italic", label: "Курсив" },
  { scope: "cell", key: "u", modifier: "metaKey", field: "underline", label: "Подчёркнутый" },
] as const)("toggles $field on the pivot $scope once per keypress", async ({ scope, key, modifier, field, label }) => {
  const save = await renderSnapshot();
  showControls();
  const columnId = api().getAllDisplayedColumns()[1].getColId();
  const rowId = api().getDisplayedRowAtIndex(0)!.id!;
  if (scope === "table") {
    host.tabIndex = -1;
    await act(async () => host.focus());
    expect(document.activeElement).toBe(host);
  } else {
    await focusPivotCell(columnId);
    if (scope === "column")
      await pressKey("ArrowDown", { shiftKey: true, [modifier]: true });
  }
  const target = scope === "table" ? { kind: scope }
    : scope === "column" ? { kind: scope, columnId } : { kind: scope, columnId, rowId };
  const toggle = (repeat = false) => pressKey(key, {
    code: "Key" + key.toUpperCase(), [modifier]: true, repeat,
  });
  expect((await toggle()).defaultPrevented).toBe(true);
  expect(save.mock.lastCall![0].formatting).toEqual([{ target, style: { [field]: true } }]);
  expect(button(label).getAttribute("aria-pressed")).toBe("true");
  await toggle(true);
  expect(save).toHaveBeenCalledOnce();
  expect(button(label).getAttribute("aria-pressed")).toBe("true");
  expect((await toggle()).defaultPrevented).toBe(true);
  expect(save).toHaveBeenCalledTimes(2);
  expect(button(label).getAttribute("aria-pressed")).toBe("false");
});

it.each(["grip", "shortcut"])("formats a generated pivot column selected by %s", async method => {
  const period = 'Q1 "Север" & &quot;';
  const save = await renderSnapshot(2, period);
  showControls();
  const id = api().getColumns()!.find(column => column.getColDef().headerName === period)!.getColId();
  expect(id).toBe("reshape:pivot:" + JSON.stringify(["string", period]));
  expect(cell(id).textContent).toBe("1");
  expect(button("Условное форматирование")).toBeNull();
  if (method === "grip") {
    await act(async () => {
      cell(id).dispatchEvent(new PointerEvent("pointermove", {
        bubbles: true, pointerType: "mouse", clientX: 400, clientY: 145,
      }));
    });
    await act(async () => button("Форматировать столбец").click());
  } else {
    await focusPivotCell(id);
    const key = await pressKey("ArrowDown", { metaKey: true, shiftKey: true });
    expect(key.defaultPrevented).toBe(true);
  }
  const toolbar = host.querySelector('[role="toolbar"][aria-label="Форматирование столбца"]')!;
  expect(host.querySelector<HTMLElement>('.table-format-outline[data-selection="column"]')?.hidden).toBe(false);
  expect(toolbar.contains(button("Формат значения"))).toBe(true);
  expect(toolbar.contains(button("Условное форматирование"))).toBe(true);
  expect(toolbar.contains(button("Жирный"))).toBe(true);
  await act(async () => button("Жирный").click());
  expect(save.mock.lastCall![0].formatting).toEqual([
    { target: { kind: "column", columnId: id }, style: { bold: true } },
  ]);
  await vi.waitFor(() => expect(cell(id, 1).style.fontWeight).toBe("700"));
  expect(cell("city").style.fontWeight).not.toBe("700");

  const trigger = button("Условное форматирование");
  await act(async () => trigger.focus());
  await pressKey("ArrowDown");
  const scale = host.querySelector<HTMLButtonElement>('[role="menu"] button[aria-label="Цветовая шкала"]')!;
  await act(async () => scale.click());
  const saved: TableSpec = save.mock.lastCall![0];
  // The literal &quot; belongs to the source caption. Decoding it twice
  // would write the settings to a different, invisible output column.
  expect(saved.columns).toEqual({ [id]: { display: "color-scale" } });
  expect(saved.formatting).toEqual([{ target: { kind: "column", columnId: id }, style: { bold: true } }]);
  expect(button("Условное форматирование").getAttribute("aria-description")).toBe("Цветовая шкала");
});

it("persists pivot widths without replacing the mounted grid or reevaluating the source", async () => {
  const { result, rows, spec } = pivot();
  evaluate.mockResolvedValue({ rows });
  const save = vi.fn();
  const render = (table: TableSpec, sheet: VisualTableSpec) => renderCard(createElement(BoardVisualTable, {
    result, table, spec: sheet, onTableChange: save, onChange: vi.fn(),
    editable: true, formattingActive: true,
  }));
  await render(spec, createResultVisualTable(result));
  const original = grid();
  const originalApi = api();
  expect(evaluate).toHaveBeenCalledOnce();
  const generated = originalApi.getColumns()!.find(column => column.getColDef().headerName === "Q1")!.getColId();
  await act(async () => originalApi.setColumnWidths([
    { key: "city", newWidth: 225 }, { key: generated, newWidth: 275 },
  ], true, "uiColumnResized"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  const [layout, sheet] = save.mock.lastCall! as [TableSpec, VisualTableSpec];
  expect(sheet.columns.find(column => column.id === "city")?.width).toBe(225);
  expect(layout.columns?.[generated]?.width).toBe(275);
  await render(layout, sheet);
  expect(grid()).toBe(original);
  expect(api()).toBe(originalApi);
  expect(api().getColumn("city")?.getActualWidth()).toBe(225);
  expect(api().getColumn(generated)?.getActualWidth()).toBe(275);
  expect(evaluate).toHaveBeenCalledOnce();
});
