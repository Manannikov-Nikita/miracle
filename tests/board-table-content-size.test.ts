// @vitest-environment jsdom
import { createGrid, type GridOptions } from "ag-grid-community";
import { afterEach, expect, it, vi } from "vitest";
import { boardTableGridOptions } from "../src/client/board/board-table-grid";
import {
  observeTableColumnWidths,
  syncColumnWidth,
} from "../src/client/board/board-table-column-sizing";
import { SqlTableHeader } from "../src/client/board/SqlTableHeader";
import {
  measureBoardTableContent,
  measureBoardTableFit,
  registerBoardTableGrid,
} from "../src/client/board/table-content-size";

type Row = { a: string; b?: string; height?: number };
const dispose: Array<() => void> = [];

function renderGrid(options: GridOptions<Row>, canvasNode?: HTMLDivElement) {
  const article = document.createElement("article");
  article.innerHTML = `
    <header></header>
    <div class="board-sql-table">
      <div class="sql-table-grid"></div>
      <footer class="sql-table-footer"></footer>
    </div>
  `;
  if (canvasNode) {
    canvasNode.className = "react-flow__node";
    article.dataset.canvasTable = "true";
    canvasNode.append(article);
    document.body.append(canvasNode);
  } else document.body.append(article);
  const table = article.querySelector<HTMLElement>(".board-sql-table")!;
  const grid = table.querySelector<HTMLElement>(".sql-table-grid")!;
  const footer = table.querySelector<HTMLElement>("footer")!;
  Object.defineProperties(article, {
    offsetWidth: { value: 260 },
    offsetHeight: { value: 180 },
  });
  Object.defineProperty(table, "offsetHeight", { value: 150 });
  Object.defineProperty(grid, "offsetWidth", { value: 258 });
  Object.defineProperty(footer, "offsetHeight", { value: 28 });
  const api = createGrid(grid, { ...boardTableGridOptions, ...options });
  const unregister = registerBoardTableGrid(grid, api);
  dispose.push(() => {
    unregister();
    api.destroy();
    article.remove();
    canvasNode?.remove();
  });
  return { article, grid, api };
}

afterEach(() => {
  dispose.splice(0).forEach((cleanup) => cleanup());
  vi.restoreAllMocks();
});

it("limits an existing canvas table to its displayed page while retaining the authored height", () => {
  const node = document.createElement("div");
  node.style.height = "420px";
  const { article } = renderGrid({
    columnDefs: [{ field: "a" }],
    rowData: Array.from({ length: 5 }, () => ({ a: "value" })),
  }, node);
  const height = measureBoardTableContent(article)!.height;
  expect(height).toBeLessThan(420);
  expect(node.style.getPropertyValue("--board-table-content-height")).toBe(`${height}px`);
  expect(node.style.height).toBe("420px");
});

it("distributes extra pixels across rows and restores their natural size on fit", async () => {
  const node = document.createElement("div");
  const { article, grid, api } = renderGrid({
    columnDefs: [{ field: "a" }],
    rowData: Array.from({ length: 5 }, () => ({ a: "value" })),
  }, node);
  Object.defineProperty(grid.querySelector(".ag-grid-viewport")!, "clientHeight", { value: 299 });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-top-rows")!, "offsetHeight", { value: 37 });
  const natural = measureBoardTableContent(article);
  const heights = () => Array.from({ length: 5 }, (_, i) =>
    api.getDisplayedRowAtIndex(i)?.rowHeight,
  );
  article.dataset.tableFillHeight = "true";
  await vi.waitFor(() => expect(heights()).toEqual([53, 53, 52, 52, 52]));
  expect(node.style.getPropertyValue("--board-table-content-height")).toBe("");
  expect(await measureBoardTableFit(article)).toEqual(natural);
  delete article.dataset.tableFillHeight;
  await vi.waitFor(() => expect(heights()).toEqual([30, 30, 30, 30, 30]));
});

it("uses the new font's minimum height even when the previous stretch was exactly that tall", async () => {
  const node = document.createElement("div");
  const { article, grid, api } = renderGrid({
    columnDefs: [{ field: "a" }],
    rowData: [{ a: "One" }, { a: "Two" }],
  }, node);
  Object.defineProperty(grid.querySelector(".ag-grid-viewport")!, "clientHeight", { value: 141 });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-top-rows")!, "offsetHeight", { value: 37 });
  article.dataset.tableFillHeight = "true";
  await vi.waitFor(() => expect(api.getDisplayedRowAtIndex(0)?.rowHeight).toBe(52));
  const stretched = measureBoardTableContent(article)!;
  api.setGridOption("rowHeight", 52);
  expect(await measureBoardTableFit(article)).toEqual(stretched);
  delete article.dataset.tableFillHeight;
  await vi.waitFor(() =>
    expect(node.style.getPropertyValue("--board-table-content-height")).toBe(`${stretched.height}px`),
  );
  expect(api.getDisplayedRowAtIndex(0)?.rowHeight).toBe(52);
});

it("reserves the wrapped total before paint and refits when a scrollbar takes viewport space", async () => {
  let resizeViewport!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    card = false;
    constructor(readonly notify: () => void) {}
    observe(element: Element) {
      if (element.matches("[data-canvas-table]")) this.card = true;
      if (this.card && element.matches(".ag-grid-viewport")) resizeViewport = this.notify;
    }
    unobserve() {}
    disconnect() {}
  });
  dispose.push(() => vi.unstubAllGlobals());
  const { article, grid, api } = renderGrid({
    columnDefs: [{ field: "a" }],
    rowData: [{ a: "One" }, { a: "Two" }],
    pinnedBottomRowData: [{ a: "Total" }],
  }, document.createElement("div"));
  let height = 299;
  Object.defineProperty(grid.querySelector(".ag-grid-viewport")!, "clientHeight", { get: () => height });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-top-rows")!, "offsetHeight", { value: 37 });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-bottom-rows")!, "offsetHeight", { value: 30 });
  // The model already has two lines while the bottom container still has one.
  const total = api.getPinnedBottomRow(0)!;
  total.setRowHeight(60);
  const body = () => [0, 1].map(index => api.getDisplayedRowAtIndex(index)?.rowHeight);
  article.dataset.tableFillHeight = "true";
  await vi.waitFor(() => expect(body()).toEqual([101, 101]));
  const natural = await measureBoardTableFit(article);
  expect(natural?.height).toBe(58 + 37 + 60 + 60);
  height = 282;
  resizeViewport();
  await vi.waitFor(() => expect(body()).toEqual([93, 92]));
  height = 145;
  resizeViewport();
  await vi.waitFor(() => expect(body()).toEqual([30, 30]));
  height = 299;
  resizeViewport();
  await vi.waitFor(() => expect(body()).toEqual([101, 101]));
  expect(total.rowHeight).toBe(60);
  expect(await measureBoardTableFit(article)).toEqual(natural);
});

it("includes unrendered variable-height rows and pinned totals in the height", () => {
  const { article, grid, api } = renderGrid({
    columnDefs: [{ field: "a", width: 340 }],
    rowData: Array.from({ length: 70 }, (_, index) => ({
      a: String(index),
      height: index % 2 === 0 ? 20 : 40,
    })),
    pinnedBottomRowData: [{ a: "Total", height: 45 }],
    getRowHeight: ({ data }) => data?.height,
  });
  api.forEachNode((row) => row.setRowHeight(row.data?.height));
  api.onRowHeightChanged();
  const top = grid.querySelector(".ag-grid-pinned-top-rows")!;
  Object.defineProperty(top, "offsetHeight", { value: 37 });
  expect(api.getRenderedNodes().length).toBeLessThan(70);
  expect(measureBoardTableContent(article)).toEqual({
    width: 342,
    height: 2241,
  });
});

it("uses the preferred widths of flexible columns and skips hidden columns", () => {
  const { article, api } = renderGrid({
    columnDefs: [
      { colId: "a", field: "a", width: 160, minWidth: 130, flex: 1 },
      { colId: "b", field: "b", width: 210, minWidth: 130, flex: 1 },
      { colId: "hidden", width: 900, hide: true },
    ],
    rowData: [{ a: "A", b: "B" }],
  });
  expect(measureBoardTableContent(article)?.width).toBe(372);
  api.setColumnWidths([{ key: "a", newWidth: 280 }], true, "uiColumnResized");
  expect(measureBoardTableContent(article)?.width).toBe(492);
});

it("fills an enlarged board table, including frozen columns, without changing its natural size", async () => {
  const { article, grid, api } = renderGrid({
    columnDefs: [
      { field: "a", width: 100, pinned: "left" },
      { field: "b", width: 200 },
      { colId: "hidden", width: 800, hide: true },
    ],
    rowData: [{ a: "West", b: "12" }],
  });
  article.dataset.boardTableCard = "true";
  let viewport = 900;
  const columns = api.getAllDisplayedColumns();
  vi.spyOn(api, "getHorizontalPixelRange").mockImplementation(() => ({
    left: 0,
    right: Math.max(0, viewport - columns[0].getActualWidth()),
  }));
  dispose.unshift(observeTableColumnWidths(grid, api));
  const widths = () => columns.map((column) => column.getActualWidth());
  const resize = (width: number) => {
    viewport = width;
    api.dispatchEvent({
      type: "columnResized", source: "flex", finished: true, column: null, columns: [],
    });
  };
  await vi.waitFor(() => expect(widths()).toEqual([300, 600]));
  expect(measureBoardTableContent(article)?.width).toBe(302);
  syncColumnWidth(api, columns[1], 200);
  expect(widths()).toEqual([300, 600]);
  resize(3001);
  await vi.waitFor(() => expect(widths()).toEqual([1000, 2001]));
  resize(200);
  await vi.waitFor(() => expect(widths()).toEqual([100, 200]));
  resize(900);
  await vi.waitFor(() => expect(widths()).toEqual([300, 600]));
  expect(api.getColumn("hidden")?.getActualWidth()).toBe(800);
});

it("uses the whole formatted page for automatic widths and the card resize limit", async () => {
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  dispose.push(() => vi.unstubAllGlobals());
  const measureText = vi.fn((text: string) => ({ width: text.length * 10 }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText,
  } as unknown as CanvasRenderingContext2D);
  const { article, grid, api } = renderGrid({
    defaultColDef: { minWidth: 60, maxWidth: 800, width: 160, flex: 1 },
    columnDefs: [
      {
        field: "a",
        headerName: "Код",
        headerComponent: SqlTableHeader,
        headerComponentParams: {
          definition: { id: "a", name: "Код" },
          editable: false,
        },
      },
      {
        field: "b",
        headerName: "Цена",
        valueFormatter: ({ value }) => value + " руб.",
      },
      { colId: "fixed", width: 100, flex: 0 },
      { colId: "hidden", headerName: "Д".repeat(90), hide: true },
    ],
    rowData: Array.from({ length: 70 }, (_, i) => ({
      a: "1",
      b: i === 69 ? "2".repeat(30) : "3",
    })),
  });
  expect(api.getRenderedNodes().length).toBeLessThan(70);
  const viewport = vi
    .spyOn(api, "getHorizontalPixelRange")
    .mockReturnValue({ left: 0, right: 360 });
  article.dataset.boardTableCard = "true";
  dispose.unshift(observeTableColumnWidths(grid, api));
  const flex = () =>
    api.getDisplayedCenterColumns().map((column) => column.getFlex() || 0);
  await vi.waitFor(() => expect(flex()).toEqual([60, 200, 0]));
  // 60 for the short code + 370 for the formatted value + fixed width + chrome.
  expect(measureBoardTableContent(article)?.width).toBe(532);
  measureText.mockClear();
  viewport.mockReturnValue({ left: 0, right: 460 });
  api.dispatchEvent({
    type: "columnResized",
    source: "flex",
    finished: true,
    column: null,
    columns: [],
  });
  await vi.waitFor(() => expect(flex()).toEqual([60, 300, 0]));
  expect(measureText).not.toHaveBeenCalled();
  expect(api.getColumn("fixed")?.getActualWidth()).toBe(100);
  viewport.mockReturnValue({ left: 0, right: 1060 });
  api.dispatchEvent({
    type: "columnResized",
    source: "flex",
    finished: true,
    column: null,
    columns: [],
  });
  await vi.waitFor(() => expect(flex()).toEqual([120, 740, 0]));
  expect(api.getColumn("fixed")?.getActualWidth()).toBe(200);
  expect(measureBoardTableContent(article)?.width).toBe(532);
  expect(measureText).not.toHaveBeenCalled();
});

it("holds an automatic column at its formatted total width on a narrow board", async () => {
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  dispose.push(() => vi.unstubAllGlobals());
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 10 }),
  } as unknown as CanvasRenderingContext2D);
  const { article, grid, api } = renderGrid({
    defaultColDef: { minWidth: 60, maxWidth: 800, width: 160, flex: 1 },
    columnDefs: [
      {
        field: "a", headerName: "Код", headerComponent: SqlTableHeader,
        headerComponentParams: { definition: { id: "a", name: "Код" }, editable: false },
      },
      { field: "b", headerName: "₽", valueFormatter: ({ value }) => value + " ₽" },
    ],
    rowData: [{ a: "A", b: "1" }],
    pinnedBottomRowData: [{ a: "", b: "12 345 678" }],
  });
  vi.spyOn(api, "getHorizontalPixelRange").mockReturnValue({ left: 0, right: 180 });
  article.dataset.boardTableCard = "true";
  dispose.unshift(observeTableColumnWidths(grid, api));
  await vi.waitFor(() => expect(api.getColumn("b")?.getActualWidth()).toBe(140));
  expect(api.getColumn("a")?.getActualWidth()).toBe(60);
});

it("provides an empty-state row for a loaded table and skips pending data", () => {
  const { article, grid } = renderGrid({
    columnDefs: [{ field: "a", width: 160 }],
    rowData: [],
  });
  expect(measureBoardTableContent(article)).toEqual({
    width: 162,
    height: 125,
  });
  grid.dataset.boardTableSizePending = "";
  expect(measureBoardTableContent(article)).toBeUndefined();
});

it("fits wrapped rows beyond the viewport and restores the normal row buffer", async () => {
  const readHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  )!.get!;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      if (
        this.classList.contains("ag-cell-wrapper") &&
        this.closest(".ag-cell-wrap-text")
      ) {
        return this.textContent === "Длинный текст" ? 100 : 20;
      }
      return readHeight.call(this);
    },
  );
  const { article, api } = renderGrid({
    columnDefs: [{ field: "a", width: 160, wrapText: true, autoHeight: true }],
    rowData: Array.from({ length: 70 }, (_, index) => ({
      a: index === 69 ? "Длинный текст" : "Текст",
    })),
    rowBuffer: 2,
  });
  expect(api.getRenderedNodes().length).toBeLessThan(70);
  const fit = await measureBoardTableFit(article);
  expect(fit?.height).toBe(2265);
  expect(api.getGridOption("rowBuffer")).toBe(2);
  expect(api.getRenderedNodes().length).toBeLessThan(70);
});

it("releases the extra row buffer when a wrapped fit is cancelled", async () => {
  const { article, api } = renderGrid({
    columnDefs: [{ field: "a", width: 160, wrapText: true, autoHeight: true }],
    rowData: Array.from({ length: 30 }, () => ({ a: "Текст" })),
    rowBuffer: 2,
  });
  const controller = new AbortController();
  const fit = measureBoardTableFit(article, controller.signal);
  controller.abort();

  expect(await fit).toBeUndefined();
  expect(api.getGridOption("rowBuffer")).toBe(2);
  expect(api.getRenderedNodes().length).toBeLessThan(30);
});

it("reserves classic scrollbar space only on the axis that overflows", () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("ag-scrollbar-probe") ? 100 : 0;
    },
  );
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("ag-scrollbar-probe") ? 86 : 0;
    },
  );
  const { article } = renderGrid({
    columnDefs: [{ field: "a", width: 340 }],
    rowData: [{ a: "Текст" }],
  });

  expect(measureBoardTableContent(article, 260, 400)).toEqual({
    width: 342,
    height: 139,
  });
  expect(measureBoardTableContent(article, 350, 120)).toEqual({
    width: 356,
    height: 125,
  });
});
