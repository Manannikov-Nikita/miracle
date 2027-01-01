// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tableAppearanceProps } from "../src/client/board/table-appearance";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getGridApi } from "ag-grid-community";

import type { Cell, ResultSet } from "../src/shared/types";
import type { TableSpec } from "../src/shared/tableTypes";
import TableView from "../src/client/board/TableView";
import * as columnWidths from "../src/client/board/table-column-widths";
import { BoardTableMenuContext, createTableMenuRegistry } from "../src/client/board/board-table-menu";
import { createTableSpec } from "../src/client/board/tableModel";
import { api, getResultRows } from "../src/client/api";
import { NotifyContext } from "../src/client/notifications";

it("selects legible ink for each custom fill and preserves explicit colors", () => {
  const colors = {
    headerBackground: "#000000",
    striped: true,
    alternateBackground: "#f1f6fa",
  };
  const auto = tableAppearanceProps(colors);
  expect(auto.style).toMatchObject({
    "--table-header-color": "#eeeff0",
    "--table-row-color": undefined,
    "--table-alternate-color": "#20252b",
  });
  expect(tableAppearanceProps({ ...colors, rowBackground: "#ffffff" }).style)
    .toMatchObject({ "--table-row-color": "#20252b" });
  expect(tableAppearanceProps({ ...colors, rowColor: "#123456", headerColor: "#abcdef" }).style)
    .toMatchObject({ "--table-row-color": "#123456", "--table-alternate-color": "#123456", "--table-header-color": "#abcdef" });
});

vi.mock("../src/client/api", () => ({ api: vi.fn(), getResultRows: vi.fn() }));
// Table behavior is independent of viewport layout; render every row of the
// current 200-row page deterministically instead of depending on jsdom geometry.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({
    count,
    estimateSize,
  }: {
    count: number;
    estimateSize: () => number;
  }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * estimateSize(),
        end: (index + 1) * estimateSize(),
      })),
    getTotalSize: () => count * estimateSize(),
    measure: () => {},
    measureElement: () => {},
  }),
}));
let sequence = 0;
function resultSet(rowCount = 2): ResultSet {
  return {
    id: `table-view-test-${++sequence}`,
    columns: [
      { id: "name", name: "Название", type: "String" },
      { id: "value", name: "Значение", type: "Decimal(38, 4)" },
    ],
    rowCount,
    byteCount: 100,
    createdAt: "2026-10-23T00:00:00Z",
    source: { connectionId: "connection", sql: "select name, value" },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
describe("table snapshot rendering", () => {
  let container: HTMLDivElement;
  let root: Root;
  let uncaught: unknown[];
  const notify = vi.fn();
  function notifiedTable(props: ComponentProps<typeof TableView>) {
    return createElement(NotifyContext.Provider, { value: notify }, createElement(TableView, props));
  }
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("IntersectionObserver", undefined);
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: vi.fn(),
    });
    container = document.createElement("div");
    document.body.append(container);
    uncaught = [];
    root = createRoot(container, {
      onUncaughtError: (error) => uncaught.push(error),
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(navigator, "clipboard");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  async function render(
    result: ResultSet,
    initialRows: Cell[][],
    spec: TableSpec,
  ) {
    await act(async () => {
      root.render(
        createElement(
          "main",
          null,
          createElement("h1", null, "Доска"),
          notifiedTable({ result, initialRows, spec }),
        ),
      );
    });
  }
  function bodyRows() {
    return [...container.querySelectorAll("tbody .table-view-row")];
  }
  async function sortBy(label: string) {
    const header = [
      ...container.querySelectorAll<HTMLButtonElement>("thead button"),
    ].find((button) => button.textContent?.includes(label))!;
    await act(async () => header.click());
  }
  function names() {
    return bodyRows().map((row) => row.querySelector("td")?.textContent);
  }

  it("fits only automatic HTML card columns and reuses page measurements when resized", async () => {
    let available = 390;
    let resize!: () => void;
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
      function (this: Element) {
        return this.classList.contains("board-table-scroll") ? available : 0;
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        callback: () => void;
        constructor(callback: () => void) {
          this.callback = callback;
        }
        observe(element: Element) {
          if (element.classList.contains("board-table-scroll"))
            resize = this.callback;
        }
        disconnect() {}
      },
    );
    const measure = vi
      .spyOn(columnWidths, "measureTableColumns")
      .mockReturnValue({ headers: [400, 80], summaries: [0, 40], preferred: [400, 80], wrapped: undefined });
    const result = resultSet();
    result.columns.push({ id: "comment", name: "Заметка", type: "String" });
    const rows: Cell[][] = [
      ["abc", 1, "A"],
      ["def", 2, "B"],
    ];
    const label =
      "very_long_sql_column_name_without_spaces_for_the_first_column";
    const spec: TableSpec = {
      ...createTableSpec(result.columns),
      wrap: true,
      frozenColumns: 2,
      columns: {
        name: { label, prefix: "≈" },
        value: { summary: "sum" },
        comment: { width: 110 },
      },
    };
    vi.mocked(api).mockResolvedValue({ result, rows });
    const widths = () =>
      [...container.querySelectorAll("col")].map((col) => col.style.width);
    await render(result, rows, spec);
    expect(measure).not.toHaveBeenCalled();
    expect(widths()).toEqual(["160px", "160px", "110px"]);
    await act(async () => {
      root.render(
        createElement(
          "article",
          { "data-canvas-table": true },
          createElement(TableView, { result, initialRows: rows, spec }),
        ),
      );
    });
    const measured = measure.mock.lastCall![1];
    expect(measured).toHaveLength(2);
    expect(measured[0].name).toBe(label);
    expect([...measured[0].values()]).toEqual(["≈abc", "≈def"]);
    expect(measured[1].summary).toBe("3");
    expect(
      container.querySelector(".table-header-sort span")?.getAttribute("title"),
    ).toBe(label);
    expect(container.querySelector("table")?.dataset.tablePreferredWidth).toBe(
      "590",
    );
    expect(widths()).toEqual(["200px", "80px", "110px"]);
    expect(container.querySelectorAll("th")[1].style.left).toBe("200px");

    const calls = measure.mock.calls.length;
    available = 470;
    await act(async () => resize());
    expect(widths()).toEqual(["280px", "80px", "110px"]);
    expect(container.querySelectorAll("td")[1].style.left).toBe("280px");
    expect(container.querySelectorAll("tfoot td")[1].style.left).toBe("280px");
    expect(measure).toHaveBeenCalledTimes(calls);
  });

  it("compresses fixed snapshot columns on slides without changing saved widths or sticky offsets", async () => {
    let available = 240;
    let resize!: () => void;
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("board-table-scroll") ? available : 0;
    });
    vi.stubGlobal("ResizeObserver", class {
      constructor(readonly notify: () => void) {}
      observe(element: Element) {
        if (element.classList.contains("board-table-scroll")) resize = this.notify;
      }
      disconnect() {}
    });
    const result = resultSet();
    const rows: Cell[][] = [["A", 1]];
    const spec = {
      ...createTableSpec(result.columns), frozenColumns: 2,
      columns: { name: { width: 160 }, value: { width: 240 } },
    };
    vi.mocked(api).mockResolvedValue({ result, rows });
    await act(async () => root.render(createElement("article",
      { "data-canvas-table": true, className: "presentation-artifact" },
      createElement(TableView, { result, initialRows: rows, spec }),
    )));
    const widths = () => [...container.querySelectorAll("col")].map(col => col.style.width);
    expect(widths()).toEqual(["107px", "133px"]);
    expect(container.querySelectorAll("th")[1].style.left).toBe("107px");
    available = 400;
    await act(async () => resize());
    expect(widths()).toEqual(["160px", "240px"]);
    expect(container.querySelectorAll("th")[1].style.left).toBe("160px");
  });

  it("reserves the HTML total's width and refills only body rows when its height changes", async () => {
    let refit!: () => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(readonly notify: () => void) {}
      observe(element: Element) {
        if (element.matches("tfoot")) refit = this.notify;
      }
      disconnect() {}
    });
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(200);
    vi.spyOn(columnWidths, "measureTableColumns").mockReturnValue({
      headers: [90, 90], summaries: [0, 170], preferred: [90, 170], wrapped: undefined,
    });
    const result = resultSet();
    const rows: Cell[][] = [["a", 1], ["b", 2]];
    const spec: TableSpec = {
      ...createTableSpec(result.columns), columns: { value: { summary: "sum" } },
    };
    vi.mocked(api).mockResolvedValue({ result, rows });
    container.className = "react-flow__node";
    await act(async () => root.render(createElement(
      "article", { "data-canvas-table": true, "data-table-fill-height": true },
      createElement(TableView, { result, initialRows: rows, spec }),
    )));
    const table = container.querySelector("table")!;
    const viewport = table.parentElement!;
    expect(table.tFoot!.rows[0].cells[1].style.width).toBe("170px");
    expect(table.tBodies[0].rows[0].cells[1].style.width).toBe("170px");
    Object.defineProperty(container.querySelector("article")!, "offsetWidth", { value: 202 });
    Object.defineProperty(viewport, "clientHeight", { value: 181 });
    Object.defineProperty(table, "offsetHeight", { get: () => Math.round(parseFloat(table.style.height)) });
    for (const row of bodyRows()) Object.defineProperty(row, "offsetHeight", { value: 28 });
    const heights = () => [...table.tBodies[0].rows].map(row => row.style.height);
    table.style.height = "101.4px";
    refit();
    await vi.waitFor(() => expect(heights()).toEqual(["68px", "67px"]));
    table.style.height = "132.4px";
    refit();
    await vi.waitFor(() => expect(heights()).toEqual(["52px", "52px"]));
    expect(table.tFoot!.rows[0].style.height).toBe("");
    expect(table.tFoot!.textContent).toContain("3");
  });

  it("keeps a full snapshot mounted in an already visited board card", async () => {
    const observe = vi.fn();
    vi.stubGlobal("IntersectionObserver", class { observe = observe; disconnect() {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const result = resultSet();
    const rows: Cell[][] = [["A", "1"], ["B", "2"]];
    const spec: TableSpec = { ...createTableSpec(result.columns), sort: { column: "name", direction: "desc" } };
    vi.mocked(api).mockResolvedValue({ result, rows });
    const menu = createTableMenuRegistry();
    await act(async () => {
      await import("../src/client/board/SnapshotTableGrid");
      root.render(createElement(BoardTableMenuContext.Provider, { value: menu },
        createElement("article", { "data-board-table-card": true },
          notifiedTable({ result, initialRows: rows, spec, boardGrid: true }))));
    });
    expect(container.querySelector(".ag-root-wrapper")).not.toBeNull();
    expect(container.querySelector(".sql-table-footer")).toBeNull();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const copy = menu.getItems().find(
      (item) => item.label === "Скопировать таблицу в Markdown",
    );
    await act(async () => copy!.onSelect!());
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("| A |"));
    expect(notify).not.toHaveBeenCalled();
    writeText.mockRejectedValueOnce(new Error("denied"));
    await act(async () => copy!.onSelect!());
    expect(notify.mock.calls).toEqual([["Не удалось скопировать таблицу", "error"]]);
    expect(container.querySelector(".sql-table-footer")).toBeNull();
    // Only the card observes the canvas. A second observer would clear its rows,
    // destroy the grid and lose its native scroll position when it moves offscreen.
    expect(observe.mock.calls.filter(([element]) => element.classList.contains("board-sql-table"))).toHaveLength(0);
  });

  it("renders a saved pivot and its formatting in the board grid and allows read-only sorting", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const result = resultSet(3);
    result.columns.push({ id: "period", name: "Период", type: "String" });
    const rows: Cell[][] = [
      ["B", "1250.50", "Q1"],
      ["A", "15", "Q1"],
      ["A", "20", "Q2"],
    ];
    const spec: TableSpec = {
      ...createTableSpec(result.columns),
      pivot: {
        row: "name",
        column: "period",
        value: "value",
        aggregate: "sum",
      },
      columns: {
        name: { label: "Клиент", width: 140 },
        value: { format: "currency", currency: "RUB" },
      },
      frozenColumns: 1,
    };
    vi.mocked(api).mockResolvedValue({ result, rows });
    await act(async () => {
      await import("../src/client/board/SnapshotTableGrid");
      root.render(
        createElement(TableView, {
          boardGrid: true,
          result,
          initialRows: rows,
          spec,
        }),
      );
    });
    const headings = () =>
      [...container.querySelectorAll(".sql-table-column-name")].map(
        (el) => el.textContent,
      );
    await vi.waitFor(() => expect(headings()).toContain("Клиент"));
    expect(headings()).toEqual(expect.arrayContaining(["Q1", "Q2"]));
    const grid = getGridApi(
      container.querySelector<HTMLElement>(".ag-root-wrapper")!,
    )!;
    expect(grid.getColumn("name")?.getColDef().pinned).toBe("left");
    const q1 = grid
      .getColumns()!
      .find((col) => col.getColDef().headerName === "Q1")!;
    expect(
      grid.getCellValue({
        rowNode: grid.getDisplayedRowAtIndex(0)!,
        colKey: q1,
        useFormatter: true,
      }),
    ).toBe("₽1,250.50");
    const q2 = grid.getColumns()!.find((col) => col.getColDef().headerName === "Q2")!;
    expect(
      grid.getCellValue({
        rowNode: grid.getDisplayedRowAtIndex(0)!,
        colKey: q2,
        useFormatter: true,
      }),
    ).toBe("");
    expect(container.querySelector("thead")).toBeNull();
    expect(container.textContent).toContain("Строк: 2");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Сортировка: Клиент"]')!
        .click(),
    );
    expect(spec.sort).toBeUndefined();
    await vi.waitFor(() =>
      expect(
        container.querySelector('[aria-label="Сортировка: Клиент"]')
          ?.textContent,
      ).toBe("↑"),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Сортировка: Q1"]')!.click(),
    );
    await vi.waitFor(() =>
      expect(container.querySelector('[aria-label="Сортировка: Q1"]')?.textContent).toBe("↑2"),
    );
    expect(container.querySelector('[aria-label="Сортировка: Клиент"]')?.textContent).toBe("↑1");
    expect(spec.sort).toBeUndefined();
    expect(uncaught).toEqual([]);
  });

  it("copies the full formatted and filtered table as Markdown, not just its page", async () => {
    const result = resultSet(205);
    const rows: Cell[][] = Array.from({ length: 205 }, (_, index) => [
      `A${index}`,
      String(index),
    ]);
    vi.mocked(api).mockResolvedValue({ result, rows });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const spec = createTableSpec(result.columns);
    spec.columns = { name: { label: "Имя" }, value: { hidden: true } };
    await render(result, rows.slice(0, 200), spec);
    const button = container.querySelector<HTMLButtonElement>(
      '[aria-label="Скопировать таблицу в Markdown"]',
    );
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    expect(writeText).toHaveBeenCalledOnce();
    expect(notify.mock.calls).toEqual([["Скопировано в Markdown", "success"]]);
    expect(container.textContent).not.toContain("Скопировано в Markdown");
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied.startsWith("| Имя |\n| --- |\n| A0 |")).toBe(true);
    expect(copied.endsWith("| A204 |")).toBe(true);
    expect(copied.split("\n")).toHaveLength(207);
    expect(copied).not.toContain("Значение");
  });

  it("saves whole-pixel widths together after resizing snapshot columns", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const result = resultSet();
    const onChange = vi.fn();
    const spec = createTableSpec(result.columns);
    spec.columns = { name: { label: "Имя" } };
    await act(async () => {
      await import("../src/client/board/SnapshotTableGrid");
      root.render(
        createElement(TableView, {
          boardGrid: true,
          result,
          initialRows: [
            ["A", 1],
            ["B", 2],
          ],
          spec,
          onChange,
        }),
      );
    });
    await vi.waitFor(() =>
      expect(container.querySelector(".ag-root-wrapper")).not.toBeNull(),
    );
    const grid = getGridApi(
      container.querySelector<HTMLElement>(".ag-root-wrapper")!,
    )!;
    await act(async () =>
      grid.setColumnWidths(
        [
          { key: "name", newWidth: 160.25 },
          { key: "value", newWidth: 200.75 },
        ],
        true,
        "uiColumnResized",
      ),
    );
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledOnce());
    expect(onChange.mock.calls[0][0].columns).toEqual({
      name: { label: "Имя", width: 160 },
      value: { width: 201 },
    });
  });

  it("reports clipboard failure instead of claiming a successful Markdown copy", async () => {
    const result = resultSet();
    const rows: Cell[][] = [["A", "1"]];
    vi.mocked(api).mockResolvedValue({ result, rows });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    await render(result, rows, createTableSpec(result.columns));
    const button = container.querySelector<HTMLButtonElement>(
      '[aria-label="Скопировать таблицу в Markdown"]',
    );
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    expect(notify.mock.calls).toEqual([["Не удалось скопировать таблицу", "error"]]);
    expect(container.textContent).not.toContain("Не удалось скопировать");
  });

  it("reports a rejected column rename without inserting an alert below the table", async () => {
    const result = resultSet(1);
    const onChange = () => { throw new Error("Название уже занято"); };
    await act(async () => root.render(notifiedTable({
      result, initialRows: [["А", "1"]], spec: createTableSpec(result.columns), onChange,
    })));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Переименовать столбец Значение"]')!.click());
    const editor = container.querySelector<HTMLSpanElement>(".table-column-rename")!;
    await act(async () => {
      editor.textContent = "Название";
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(notify.mock.calls).toEqual([["Название уже занято", "error"]]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(editor);
    expect(editor.getAttribute("aria-invalid")).toBe("true");
  });

  it.each([false, true])("renames a snapshot column in place preserving its id and format (boardGrid=%s)", async (boardGrid) => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const result = resultSet();
    const rows: Cell[][] = [["A", "1"]];
    const spec = { ...createTableSpec(result.columns), columns: { value: { prefix: "$" } } };
    const onChange = vi.fn();
    await act(async () => {
      if (boardGrid) await import("../src/client/board/SnapshotTableGrid");
      root.render(createElement(TableView, { boardGrid, result, initialRows: rows, spec, onChange }));
    });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Переименовать столбец Значение"]')!.click());
    const input = container.querySelector<HTMLSpanElement>(".table-column-rename")!;
    expect(document.activeElement).toBe(input);
    await act(async () => {
      input.textContent = "Цена";
      input.blur();
    });
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith({
      ...spec,
      columns: { value: { prefix: "$", label: "Цена" } },
    });
  });

  it("persists editable header sorting so another view can use the same order", async () => {
    const result = resultSet();
    const rows: Cell[][] = [
      ["B", "2"],
      ["A", "1"],
    ];
    vi.mocked(api).mockResolvedValue({ result, rows });
    let saved = createTableSpec(result.columns);
    const mount = () =>
      root.render(
        createElement(TableView, {
          result,
          initialRows: rows,
          spec: saved,
          onChange: (next: TableSpec) => {
            saved = next;
            mount();
          },
        }),
      );
    await act(async () => mount());
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Сортировка: Название"]')!.click());
    expect(saved.sort).toEqual({ column: "name", direction: "asc" });
    expect(names()).toEqual(["A", "B"]);
    await act(async () => root.render(null));
    await act(async () => mount());
    expect(names()).toEqual(["A", "B"]);
    expect(container.querySelector("th")?.getAttribute("aria-sort")).toBe(
      "ascending",
    );
  });

  it("omits pagination for a single page while keeping its row range", async () => {
    const result = resultSet();
    await render(
      result,
      [
        ["A", "1"],
        ["B", "2"],
      ],
      createTableSpec(result.columns),
    );
    expect(container.textContent).toContain("1–2 из 2");
    expect(
      container.querySelector('[aria-label="Предыдущая страница"]'),
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Следующая страница"]'),
    ).toBeNull();
  });

  it("returns to the first page when a filter reduces a later page to one row", async () => {
    const result = resultSet(205);
    const rows: Cell[][] = Array.from({ length: 205 }, (_, i) => [
      `row-${i + 1}`,
      String(i + 1),
    ]);
    vi.mocked(api).mockResolvedValue({ result, rows });
    const spec: TableSpec = {
      ...createTableSpec(result.columns),
      sort: { column: "value", direction: "asc" },
    };
    await render(result, rows.slice(0, 200), spec);
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Следующая страница"]')!
        .click(),
    );
    expect(container.textContent).toContain("201–205 из 205");
    await render(result, rows.slice(0, 200), {
      ...spec,
      filters: [{ column: "name", op: "eq", value: "row-1" }],
    });
    expect(bodyRows()).toHaveLength(1);
    expect(bodyRows()[0].textContent).toContain("row-1");
    expect(container.textContent).toContain("1–1 из 1");
    expect(
      container.querySelector('[aria-label="Предыдущая страница"]'),
    ).toBeNull();
    expect(
      container.querySelector('[aria-label="Следующая страница"]'),
    ).toBeNull();
  });

  it("paginates a full snapshot and keeps summaries over all 205 rows", async () => {
    const result = resultSet(205);
    const rows: Cell[][] = Array.from({ length: 205 }, (_, i) => [
      `строка-${i + 1}`,
      String(i + 1),
    ]);
    vi.mocked(api).mockResolvedValue({ result, rows });
    const spec = {
      ...createTableSpec(result.columns),
      columns: { value: { summary: "sum" as const } },
    };
    await render(result, rows.slice(0, 200), spec);
    expect(bodyRows()).toHaveLength(200);
    expect(container.querySelector('tfoot span[title="21115"]')).not.toBeNull();
    expect(container.textContent).toContain("1–200 из 205");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Следующая страница"]')!
        .click(),
    );
    expect(bodyRows()).toHaveLength(5);
    expect(bodyRows()[0].textContent).toContain("строка-201");
    expect(container.textContent).toContain("201–205 из 205");
    expect(container.querySelector('tfoot span[title="21115"]')).not.toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
    expect(getResultRows).not.toHaveBeenCalled();
  });

  it("melts the full snapshot before paginating the expanded rows", async () => {
    const result = resultSet(205);
    result.columns.push({ id: "cost", name: "Расход", type: "Float64" });
    const rows: Cell[][] = Array.from({ length: 205 }, (_, i) => [
      `row-${i + 1}`,
      String(i + 1),
      String((i + 1) * 10),
    ]);
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows.slice(0, 200), {
      ...createTableSpec(result.columns),
      reshape: {
        kind: "melt",
        columns: ["value", "cost"],
        keyName: "Показатель",
        valueName: "Число",
      },
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("thead")?.textContent).toContain(
      "Показатель",
    );
    expect(bodyRows()).toHaveLength(200);
    expect(container.textContent).toContain("1–200 из 410");
    for (let page = 0; page < 2; page++)
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            '[aria-label="Следующая страница"]',
          )!
          .click(),
      );
    expect(bodyRows()).toHaveLength(10);
    expect(
      bodyRows()
        .slice(-2)
        .map((row) =>
          [...row.querySelectorAll("td")].map((cell) => cell.textContent),
        ),
    ).toEqual([
      ["row-205", "Значение", "205"],
      ["row-205", "Расход", "2.1k"],
    ]);
    expect(container.textContent).toContain("401–410 из 410");
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/api/result-sets/${result.id}/table`,
      { signal: expect.any(AbortSignal) },
    );
    expect(getResultRows).not.toHaveBeenCalled();
    expect(uncaught).toEqual([]);
  });

  it("pivots raw values from the full snapshot, including groups beyond the initial page", async () => {
    const result = resultSet(205);
    result.columns.push({ id: "category", name: "Категория", type: "String" });
    const rows: Cell[][] = Array.from({ length: 205 }, (_, i) => [
      `group-${Math.floor(i / 2) + 1}`,
      String(i + 1),
      i % 2 === 0 ? "West" : "East",
    ]);
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows.slice(0, 200), {
      ...createTableSpec(result.columns),
      reshape: {
        kind: "pivot",
        rows: ["name"],
        column: "category",
        value: "value",
      },
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(bodyRows()).toHaveLength(103);
    expect(bodyRows().at(-1)?.querySelectorAll("td").length).toBe(3);
    expect(
      [...bodyRows().at(-1)!.querySelectorAll("td")].map(
        (cell) => cell.textContent,
      ),
    ).toEqual(["group-103", "205", ""]);
    expect(container.textContent).toContain("1–103 из 103");
    expect(api).toHaveBeenCalledExactlyOnceWith(
      `/api/result-sets/${result.id}/table`,
      { signal: expect.any(AbortSignal) },
    );
    expect(getResultRows).not.toHaveBeenCalled();
    expect(uncaught).toEqual([]);
  });

  it("ignores a late full snapshot after a different snapshot becomes active", async () => {
    const old = resultSet(),
      next = resultSet();
    const oldRead = deferred<{ result: ResultSet; rows: Cell[][] }>();
    const nextRead = deferred<{ result: ResultSet; rows: Cell[][] }>();
    vi.mocked(api).mockImplementation((path) =>
      path.includes(old.id) ? oldRead.promise : nextRead.promise,
    );
    const spec = (result: ResultSet): TableSpec => ({
      ...createTableSpec(result.columns),
      sort: { column: "name", direction: "asc" },
    });
    await render(old, [["old-page", "1"]], spec(old));
    await render(next, [["new-page", "2"]], spec(next));
    await act(async () =>
      oldRead.resolve({ result: old, rows: [["OLD-FULL", "99"]] }),
    );
    expect(container.textContent).not.toContain("OLD-FULL");
    await act(async () =>
      nextRead.resolve({ result: next, rows: [["NEW-FULL", "22"]] }),
    );
    expect(container.textContent).toContain("NEW-FULL");
    expect(container.textContent).not.toContain("OLD-FULL");
    expect(uncaught).toEqual([]);
  });

  it("does not display rows from a previously loaded full snapshot while the next snapshot loads", async () => {
    const old = resultSet(),
      next = resultSet();
    const pending = deferred<{ result: ResultSet; rows: Cell[][] }>();
    vi.mocked(api).mockImplementation((path) =>
      path.includes(old.id)
        ? Promise.resolve({ result: old, rows: [["OLD-LOADED", "99"]] })
        : pending.promise,
    );
    const spec = (result: ResultSet): TableSpec => ({
      ...createTableSpec(result.columns),
      sort: { column: "name", direction: "asc" },
    });
    await render(old, [], spec(old));
    expect(container.textContent).toContain("OLD-LOADED");
    await render(next, [], spec(next));
    expect(container.textContent).not.toContain("OLD-LOADED");
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(
      /Загрузка/,
    );
    await act(async () =>
      pending.resolve({ result: next, rows: [["NEW-LOADED", "2"]] }),
    );
    expect(container.textContent).toContain("NEW-LOADED");
  });

  it("shows static checkboxes and blank cells while respecting explicit labels", async () => {
    const result = resultSet(3);
    result.columns.push({ id: "paid", name: "Оплачено", type: "Bool" });
    const rows: Cell[][] = [
      ["true", null, true],
      ["—", null, false],
      ["Да", null, null],
    ];
    const spec = createTableSpec(result.columns);
    const texts = () => bodyRows().map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent),
    );
    await render(result, rows, spec);
    expect(texts()).toEqual([
      ["true", "", "☑"],
      ["—", "", "☐"],
      ["Да", "", ""],
    ]);
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows, {
      ...spec,
      columns: {
        value: { summary: "sum" },
        paid: {
          mappings: [{ value: "true", text: "Готово" }, { value: null, text: "Не задано" }],
          nullText: "нет",
          suffix: "!",
        },
      },
    });
    expect(texts().map((row) => row[2])).toEqual(["Готово", "☐!", "Не задано"]);
    expect(container.querySelector('tfoot span[title="NULL"]')?.textContent).toBe("");
  });

  it("formats locally and preserves raw titles without executing SQL", async () => {
    const result = resultSet();
    const rows: Cell[][] = [
      ["Альфа", "12.3456"],
      ["Бета", null],
    ];
    const plain = createTableSpec(result.columns);
    await render(result, rows, plain);
    const formatted: TableSpec = {
      ...plain,
      columns: {
        value: {
          label: "Сумма",
          format: "number",
          decimals: 2,
          prefix: "≈",
          suffix: " ед.",
          nullText: "нет",
        },
      },
    };
    await render(result, rows, formatted);
    const cell = container.querySelector('tbody td[title="12.3456"]');
    expect(cell?.textContent).toContain("≈12.35 ед.");
    expect(container.querySelector("thead")?.textContent).toContain("Сумма");
    expect(container.querySelector("tbody")?.textContent).toContain("нет");
    expect(api).not.toHaveBeenCalled();
    expect(getResultRows).not.toHaveBeenCalled();
    expect(uncaught).toEqual([]);
  });

  it("sorts the full snapshot locally and cycles back to its original order", async () => {
    const result = resultSet(205);
    const rows: Cell[][] = Array.from({ length: 205 }, (_, i) => [
      `row-${205 - i}`,
      String(205 - i),
    ]);
    const initialRows = rows.slice(0, 200);
    const spec = createTableSpec(result.columns);
    const original = JSON.stringify(spec);
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, initialRows, spec);
    expect(names()[0]).toBe("row-205");
    await sortBy("Значение");
    expect(names()[0]).toBe("row-1");
    expect(names().at(-1)).toBe("row-200");
    expect(container.querySelectorAll("th")[1].getAttribute("aria-sort")).toBe(
      "ascending",
    );
    await sortBy("Значение");
    expect(names()[0]).toBe("row-205");
    expect(container.querySelectorAll("th")[1].getAttribute("aria-sort")).toBe(
      "descending",
    );
    await sortBy("Значение");
    expect(names()[0]).toBe("row-205");
    expect(container.querySelectorAll("th")[1].getAttribute("aria-sort")).toBe(
      "none",
    );
    expect(JSON.stringify(spec)).toBe(original);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith(`/api/result-sets/${result.id}/table`, {
      signal: expect.any(AbortSignal),
    });
    expect(getResultRows).not.toHaveBeenCalled();
  });

  it("keeps local sorting, pagination and scroll when equivalent saved settings echo back", async () => {
    const result = resultSet(205);
    const rows: Cell[][] = Array.from({ length: 205 }, (_, i) => [
      `row-${205 - i}`,
      String(205 - i),
    ]);
    const initialRows = rows.slice(0, 200);
    const spec: TableSpec = {
      ...createTableSpec(result.columns),
      sort: { column: "value", direction: "desc" },
    };
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, initialRows, spec);
    await sortBy("Название");
    expect(container.querySelector("th")?.getAttribute("aria-sort")).toBe(
      "ascending",
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Следующая страница"]')!
        .click(),
    );
    const pageNames = names();
    expect(container.textContent).toContain("201–205 из 205");
    const scroll = container.querySelector<HTMLDivElement>(
      ".board-table-scroll",
    )!;
    await act(async () => {
      scroll.scrollTop = 84;
      scroll.dispatchEvent(new Event("scroll"));
    });
    vi.mocked(scroll.scrollTo).mockClear();
    await render({ ...result }, initialRows, {
      sort: { direction: "desc", column: "value" },
      sourceSchema: spec.sourceSchema,
      version: 1,
    });
    expect(names()).toEqual(pageNames);
    expect(container.textContent).toContain("201–205 из 205");
    expect(container.querySelector("th")?.getAttribute("aria-sort")).toBe(
      "ascending",
    );
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    expect(scroll.scrollTop).toBe(84);
    expect(api).toHaveBeenCalledTimes(1);
    expect(getResultRows).not.toHaveBeenCalled();
  });

  it("adopts changed saved sorting and preserves other remote settings", async () => {
    const result = resultSet(3);
    const rows: Cell[][] = [
      ["C", "2"],
      ["A", "2"],
      ["B", "1"],
    ];
    const spec: TableSpec = {
      ...createTableSpec(result.columns),
      sort: { column: "value", direction: "asc" },
    };
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows, spec);
    expect(names()).toEqual(["B", "C", "A"]);
    expect(container.querySelector(".table-sort-indicator")?.textContent).toBe("↑");
    await sortBy("Название");
    expect(names()).toEqual(["B", "A", "C"]);
    expect(Array.from(container.querySelectorAll("th .table-sort-indicator b"), el => el.textContent))
      .toEqual(["2", "1"]);
    const relabeled: TableSpec = {
      ...spec,
      columns: { value: { label: "Сумма" } },
    };
    await render(result, rows, relabeled);
    expect(names()).toEqual(["B", "A", "C"]);
    expect(container.querySelector("thead")?.textContent).toContain("Сумма");
    await render(result, rows, {
      ...relabeled,
      sort: { column: "value", direction: "desc" },
    });
    expect(names()).toEqual(["C", "A", "B"]);
    expect(container.querySelector(".table-sort-indicator")?.textContent).toBe("↓");
    expect(container.querySelectorAll("th")[1].getAttribute("aria-sort")).toBe(
      "descending",
    );
    await render(result, rows, spec);
    expect(names()).toEqual(["B", "C", "A"]);
    expect(container.querySelector("th")?.getAttribute("aria-sort")).toBe(
      "none",
    );
  });

  it("clears a local override for another snapshot and ignores the old pending read", async () => {
    const old = resultSet(),
      next = resultSet();
    const pending = deferred<{ result: ResultSet; rows: Cell[][] }>();
    const oldRows: Cell[][] = [
      ["old-B", "2"],
      ["old-A", "1"],
    ];
    const nextRows: Cell[][] = [
      ["next-B", "4"],
      ["next-A", "3"],
    ];
    const spec = createTableSpec(old.columns);
    vi.mocked(api).mockReturnValue(pending.promise);
    await render(old, oldRows, spec);
    await sortBy("Название");
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(
      /Загрузка/,
    );
    await render(next, nextRows, structuredClone(spec));
    expect(names()).toEqual(["next-B", "next-A"]);
    expect(container.querySelector("th")?.getAttribute("aria-sort")).toBe(
      "none",
    );
    await act(async () => pending.resolve({ result: old, rows: oldRows }));
    expect(names()).toEqual(["next-B", "next-A"]);
    await render(old, oldRows, structuredClone(spec));
    expect(names()).toEqual(["old-B", "old-A"]);
    expect(container.querySelector("th")?.getAttribute("aria-sort")).toBe(
      "none",
    );
    expect(api).toHaveBeenCalledTimes(1);
    expect(uncaught).toEqual([]);
  });

  it("discards an incompatible local sort when a remote update changes the pivot", async () => {
    const result = resultSet(3);
    result.columns.push({ id: "category", name: "Категория", type: "String" });
    const rows: Cell[][] = [
      ["C", "2", "West"],
      ["A", "3", "East"],
      ["B", "1", "West"],
    ];
    const spec = createTableSpec(result.columns);
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows, spec);
    await sortBy("Значение");
    expect(names()).toEqual(["B", "C", "A"]);
    await render(result, rows, {
      ...spec,
      pivot: {
        row: "name",
        column: "category",
        value: "value",
        aggregate: "sum",
      },
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(names()).toEqual(["C", "A", "B"]);
    expect(container.querySelectorAll("th")).toHaveLength(3);
    await sortBy("West");
    expect(container.querySelector('[aria-sort="ascending"]')).not.toBeNull();
    await render(result, rows, spec);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(names()).toEqual(["C", "A", "B"]);
    expect(container.querySelector('[aria-sort="ascending"]')).toBeNull();
  });

  it("resets local sorting when reshape changes and preserves it for an equivalent echo", async () => {
    const result = resultSet(3);
    result.columns.push({ id: "cost", name: "Расход", type: "Float64" });
    const rows: Cell[][] = [
      ["C", "2", "20"],
      ["A", "3", "10"],
      ["B", "1", "30"],
    ];
    const plain = createTableSpec(result.columns);
    const melt: TableSpec = {
      ...plain,
      reshape: {
        kind: "melt",
        columns: ["value"],
        valueName: "Число",
      },
    };
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows, plain);
    await sortBy("Значение");
    expect(names()).toEqual(["B", "C", "A"]);
    await render(result, rows, melt);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(names()).toEqual(["C", "A", "B"]);
    expect(container.querySelector('[aria-sort="ascending"]')).toBeNull();
    await sortBy("Число");
    expect(names()).toEqual(["B", "C", "A"]);
    await render({ ...result }, rows, {
      ...plain,
      reshape: { valueName: "Число", columns: ["value"], kind: "melt" },
    });
    expect(names()).toEqual(["B", "C", "A"]);
    expect(container.querySelector('[aria-sort="ascending"]')).not.toBeNull();
    await render(result, rows, {
      ...plain,
      reshape: { kind: "melt", columns: ["cost"], valueName: "Число" },
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(names()).toEqual(["C", "A", "B"]);
    expect(container.querySelector('[aria-sort="ascending"]')).toBeNull();
    await sortBy("Число");
    expect(names()).toEqual(["A", "C", "B"]);
    await render(result, rows, plain);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(names()).toEqual(["C", "A", "B"]);
    expect(container.querySelector('[aria-sort="ascending"]')).toBeNull();
    expect(uncaught).toEqual([]);
  });

  it("paginates and scrolls an unsorted snapshot using reads only", async () => {
    const result = resultSet(205);
    const rows: Cell[][] = Array.from({ length: 205 }, (_, i) => [
      `row-${i + 1}`,
      String(i + 1),
    ]);
    const spec = createTableSpec(result.columns);
    vi.mocked(getResultRows).mockResolvedValue({
      result,
      rows: rows.slice(200),
      offset: 200,
      total: 205,
    });
    await render(result, rows.slice(0, 200), spec);
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Следующая страница"]')!
        .click(),
    );
    expect(names()).toEqual([
      "row-201",
      "row-202",
      "row-203",
      "row-204",
      "row-205",
    ]);
    await act(async () =>
      container
        .querySelector(".board-table-scroll")!
        .dispatchEvent(new Event("scroll")),
    );
    expect(getResultRows).toHaveBeenCalledExactlyOnceWith(result.id, 200, 200);
    expect(api).not.toHaveBeenCalled();
    expect(spec.sort).toBeUndefined();
  });

  it("opens a legacy layout on its stored data and keeps matching column settings", async () => {
    const result = resultSet();
    const oldColumns = [
      result.columns[0],
      { ...result.columns[1], name: "Старый столбец" },
    ];
    const saved = {
      ...createTableSpec(oldColumns),
      columns: { name: { label: "Товар" }, value: { hidden: true } },
    };
    await render(result, [["Блокнот", "25"]], saved);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("thead")?.textContent).toContain("Товар");
    expect(container.querySelector("tbody")?.textContent).toContain("Блокнот");
    expect(container.querySelector("tbody")?.textContent).toContain("25");
  });

  it("shows a raw pivot conflict and recovery advice without opening error details", async () => {
    const result = resultSet();
    result.columns.push({ id: "category", name: "Категория", type: "String" });
    const rows: Cell[][] = [
      ["A", "1", "West"],
      ["A", "2", "West"],
    ];
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows, {
      ...createTableSpec(result.columns),
      reshape: {
        kind: "pivot",
        rows: ["name"],
        column: "category",
        value: "value",
      },
    });
    const alert = container.querySelector('[role="alert"]')!;
    const hint = alert.querySelector(".error-hint")!;
    expect(hint.textContent).toMatch(/конфликт.*несколько значений/i);
    expect(hint.textContent).toMatch(/добавьте.*ключ строки/i);
    expect(hint.closest("details")).toBeNull();
    expect(alert.querySelector<HTMLDetailsElement>("details")?.open).toBe(
      false,
    );
    expect(uncaught).toEqual([]);
  });

  it("retries a failed full snapshot read without exposing the technical error by default", async () => {
    const result = resultSet();
    const rows: Cell[][] = [
      ["A", "1"],
      ["B", "2"],
    ];
    vi.mocked(api)
      .mockRejectedValueOnce(
        Object.assign(new Error("Не удалось загрузить снимок"), {
          details: "SQLITE_CANTOPEN: snapshot storage unavailable",
        }),
      )
      .mockResolvedValueOnce({ result, rows });
    await render(result, rows, {
      ...createTableSpec(result.columns),
      sort: { column: "value", direction: "asc" },
    });
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Не удалось загрузить таблицу");
    const details = alert?.querySelector<HTMLDetailsElement>("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("pre")?.textContent).toContain(
      "SQLITE_CANTOPEN: snapshot storage unavailable",
    );
    await act(async () => alert!.querySelector("button")!.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(names()).toEqual(["A", "B"]);
  });
  it("shows a row count without the measured column units or precision", async () => {
    const result = resultSet();
    const rows: Cell[][] = [
      ["A", "1.25"],
      ["B", null],
    ];
    vi.mocked(api).mockResolvedValue({ result, rows });
    await render(result, rows, {
      ...createTableSpec(result.columns),
      columns: {
        value: {
          format: "number",
          decimals: 2,
          suffix: " кг",
          summary: "count",
        },
      },
    });
    expect(container.querySelector("tfoot")?.textContent).toBe("Кол-во2");
  });
});
