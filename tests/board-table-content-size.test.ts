// @vitest-environment jsdom
import { createGrid, type GridOptions } from "ag-grid-community";
import { afterEach, expect, it, vi } from "vitest";
import { boardTableGridOptions } from "../src/client/board/board-table-grid";
import {
  observeTableColumnWidths,
  syncColumnWidth,
} from "../src/client/board/board-table-column-sizing";
import { SqlTableHeader } from "../src/client/board/SqlTableHeader";
import { bindCanvasDividers } from "../src/client/board/table-column-resize";
import { formatCellAt } from "../src/client/board/table-cell-selection";
import { selectionBounds } from "../src/client/board/table-range-bounds";
import {
  liveTableRowHeight,
  measureBoardTableContent,
  measureBoardTableFit,
  measureTableColumnsForResize,
  observeWrappedRows,
  previewTableRowHeight,
  registerBoardTableGrid,
  slideGridMetrics,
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

it("positions grid rows without a second transform under the board zoom", () => {
  const { grid } = renderGrid({
    columnDefs: [{ field: "a" }],
    rowData: [{ a: "First" }, { a: "Second" }],
    getRowHeight: () => 37,
  });
  const row = grid.querySelector<HTMLElement>('.ag-row[row-index="1"]')!;
  expect(row.style.transform).toBe("");
  expect(row.style.top).toBe("37px");
});

it("snapshots actual widths in displayed order, excluding hidden columns during an edge resize", () => {
  const { article, grid, api } = renderGrid({
    columnDefs: [
      { colId: "last", pinned: "right", width: 85 },
      { colId: "hidden", hide: true, width: 110 },
      { colId: "middle", width: 100 },
      { colId: "first", pinned: "left", width: 80 },
    ],
  });
  api.setColumnWidths([{ key: "middle", newWidth: 130 }]);
  const measured = measureTableColumnsForResize(article);
  api.setColumnWidths([{ key: "middle", newWidth: 200 }]);
  expect(measured).toEqual([
    { id: "first", width: 80 },
    { id: "middle", width: 130 },
    { id: "last", width: 85 },
  ]);
  grid.dataset.boardTableSizePending = "true";
  expect(measureTableColumnsForResize(article)).toBeUndefined();
});

it("keeps pivot row and column keys distinct when drawing a range across escaped cells", () => {
  const columnIds = ['pivot:["string","A&B"]', 'pivot:["string","A&amp;B"]'];
  const rowIds = ['["string","<cart>"]', '["string","&lt;cart&gt;"]'];
  const { grid } = renderGrid({
    columnDefs: columnIds.map(colId => ({ colId, width: 100 })),
    getRowId: ({ data }) => data.a,
    rowData: rowIds.map(a => ({ a })),
  });
  const rect = (element: Element, x: number, y: number, width: number, height: number) =>
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(x, y, width, height));
  rect(grid, 0, 0, 200, 90);
  rect(grid.querySelector(".ag-header")!, 0, 0, 200, 30);
  rect(grid.querySelector(".ag-grid-viewport")!, 0, 0, 200, 90);
  grid.querySelectorAll(".ag-header-cell[col-id]").forEach((el, i) => rect(el, i * 100, 0, 100, 30));
  rowIds.forEach((rowId, i) => {
    const row = grid.querySelector(`.ag-row[row-index="${i}"]`)!;
    rect(row, 0, 30 + i * 30, 200, 30);
    const cells = row.querySelectorAll(".ag-cell[col-id]");
    columnIds.forEach((columnId, j) =>
      expect(formatCellAt(cells[j])).toEqual({ kind: "cell", columnId, rowId }));
  });
  expect(selectionBounds(grid, { kind: "range", columnIds, rowIds }))
    .toEqual({ left: 0, top: 30, width: 200, height: 60 });
});

it("requires a complete set of identified, measured headers for HTML tables", () => {
  const article = document.createElement("article");
  article.innerHTML = `
    <div class="table-view"><div class="board-table-scroll">
      <table><thead><tr><th data-column-id="a">Value</th><th>Value</th></tr></thead></table>
    </div></div>
  `;
  const [first, last] = article.querySelectorAll("th");
  Object.defineProperty(first, "offsetWidth", { value: 104 });
  Object.defineProperty(last, "offsetWidth", { value: 162 });
  expect(measureTableColumnsForResize(article)).toBeUndefined();
  last.dataset.columnId = "b";
  expect(measureTableColumnsForResize(article)).toEqual([
    { id: "a", width: 104 },
    { id: "b", width: 162 },
  ]);
  article.querySelector(".board-table-scroll")!.setAttribute("aria-busy", "true");
  expect(measureTableColumnsForResize(article)).toBeUndefined();
});

it("does not save a generated grid id as a document column", () => {
  const { article } = renderGrid({
    columnDefs: [{ field: "a" }, { headerName: "No column ID" }],
  });
  expect(measureTableColumnsForResize(article)).toBeUndefined();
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

it("grows a wrapped page up to the slide edge without changing the saved frame", async () => {
  const node = document.createElement("div");
  node.style.height = "180px";
  const { article } = renderGrid({
    columnDefs: [{ field: "a", wrapText: true, autoHeight: true }],
    rowData: [{ a: "Long paragraph" }, { a: "Last row" }],
    getRowHeight: () => 120,
  }, node);
  const minimum = () => node.style.getPropertyValue("--board-table-wrapped-height");
  const full = measureBoardTableContent(article)!.height;
  expect(full).toBeGreaterThan(240);
  article.dataset.tableGrowLimit = "240";
  await vi.waitFor(() => expect(minimum()).toBe("240px"));
  article.dataset.tableGrowLimit = "900";
  await vi.waitFor(() => expect(minimum()).toBe(`${full}px`));
  delete article.dataset.tableGrowLimit;
  await vi.waitFor(() => expect(minimum()).toBe(""));
  expect(node.style.height).toBe("180px");
});

it.each([false, true])("grows down to the last row, then releases the authored height (filled=%s)", async fill => {
  const node = document.createElement("div");
  node.style.cssText = "height: 180px; top: 42px";
  const { grid, article, api } = renderGrid({
    columnDefs: [{ field: "a" }],
    rowData: [{ a: "one" }, { a: "wrapped" }, { a: "three" }],
    pinnedBottomRowData: [{ a: "Total" }],
  }, node);
  api.getDisplayedRowAtIndex(1)!.setRowHeight(80);
  api.onRowHeightChanged();
  const viewport = grid.querySelector<HTMLElement>(".ag-grid-viewport")!;
  Object.defineProperty(viewport, "clientHeight", { value: 143 });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-top-rows")!, "offsetHeight", { value: 37 });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-bottom-rows")!, "offsetHeight", { value: 30 });
  const minimum = () => node.style.getPropertyValue("--board-table-wrapped-height");
  if (fill) article.dataset.tableFillHeight = "true";
  grid.dataset.tableScrollable = "true";
  viewport.scrollTop = 34;
  grid.dataset.tableScrollable = "false";
  // 30 outside grid + 28 footer + 37 header + 140 body + 30 pinned total.
  await vi.waitFor(() => expect(minimum()).toBe("265px"));
  expect(viewport.scrollTop).toBe(0);
  expect(grid.style.getPropertyValue("--table-visible-body-height")).toBe("");
  api.setGridOption("rowData", Array.from({ length: 501 }, () => ({ a: "new" })));
  await vi.waitFor(() => expect(minimum()).toBe("15155px"));
  api.setGridOption("rowData", [{ a: "one" }, { a: "two" }]);
  await vi.waitFor(() => expect(minimum()).toBe("185px"));
  grid.dataset.tableScrollable = "true";
  await vi.waitFor(() => expect(minimum()).toBe(""));
  expect([node.style.top, node.style.height]).toEqual(["42px", "180px"]);
});

it("keeps the last row of a long table paintable as the canvas pans without a huge grid viewport", async () => {
  const node = document.createElement("div");
  const { grid } = renderGrid({
    columnDefs: [{ field: "a" }],
    rowData: Array.from({ length: 602 }, (_, i) => ({ a: String(i) })),
  }, node);
  const canvas = document.createElement("div");
  canvas.className = "react-flow";
  const camera = document.createElement("div");
  camera.className = "react-flow__viewport";
  canvas.append(camera);
  document.body.append(canvas);
  camera.append(node);
  dispose.push(() => canvas.remove());
  const viewport = grid.querySelector<HTMLElement>(".ag-grid-viewport")!;
  Object.defineProperty(grid, "offsetHeight", { value: 18097 });
  let top = 40;
  vi.spyOn(grid, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top, 129, 9048.5));
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 40, 1000, 600));
  grid.dataset.tableScrollable = "false";
  await vi.waitFor(() => expect(viewport.style.height).toBe("2400px"));
  expect(viewport.scrollTop).toBe(0);
  top = 640 - 9048.5;
  camera.style.transform = "translateY(-9048.5px) scale(0.5)";
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(15000));
  expect(viewport.scrollTop + parseInt(viewport.style.height)).toBe(18097);
  expect(viewport.style.top).toBe(viewport.scrollTop + "px");
  grid.dataset.tableScrollable = "true";
  await vi.waitFor(() => expect(viewport.style.height).toBe(""));
  expect(viewport.scrollTop).toBe(0);
  expect(viewport.style.top).toBe("");
});

it("fits all displayed columns without replacing the authored frame or counting flex space twice", async () => {
  const node = document.createElement("div");
  node.style.cssText = "width: 260px; height: 180px; left: 48px;";
  const { grid, api } = renderGrid({
    defaultColDef: { minWidth: 60 },
    columnDefs: [
      { field: "a", pinned: "left", width: 110 },
      { field: "b", width: 140 },
      { colId: "hidden", width: 600, hide: true },
      ...Array.from({ length: 40 }, (_, i) => ({ colId: `auto${i}`, flex: 1, width: 160 })),
    ],
    rowData: [{ a: "one", b: "two" }],
  }, node);
  const minimum = () => node.style.getPropertyValue("--board-table-content-width");
  expect(minimum()).toBe("");
  grid.dataset.tableScrollable = "false";
  // Frozen + manual + 40 default widths, with the two-pixel card border.
  await vi.waitFor(() => expect(minimum()).toBe("6652px"));
  api.setColumnWidths([{ key: "b", newWidth: 360 }]);
  await vi.waitFor(() => expect(minimum()).toBe("6872px"));
  api.setColumnsVisible(["b", "auto0"], false);
  await vi.waitFor(() => expect(minimum()).toBe("6352px"));
  grid.dataset.tableScrollable = "true";
  await vi.waitFor(() => expect(minimum()).toBe(""));
  const viewport = grid.querySelector<HTMLElement>(".ag-grid-viewport")!;
  Object.defineProperty(viewport, "clientHeight", { value: 160 });
  viewport.scrollLeft = 120;
  grid.dataset.tableScrollable = "false";
  await vi.waitFor(() => expect(minimum()).toBe("6352px"));
  expect(viewport.scrollLeft).toBe(0);
  api.setGridOption("columnDefs", [{ field: "a", width: 100 }]);
  await vi.waitFor(() => expect(minimum()).toBe("102px"));
  expect([node.style.left, node.style.width, node.style.height]).toEqual(["48px", "260px", "180px"]);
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

it("shares spare height with a plain first row and keeps headings and totals fixed", async () => {
  const { article, grid, api } = renderGrid({
    headerHeight: 30,
    columnDefs: [{ field: "a" }],
    rowData: Array.from({ length: 4 }, () => ({ a: "value" })),
    pinnedBottomRowData: [{ a: "Total" }],
  }, document.createElement("div"));
  const heights = () => [
    api.getGridOption("headerHeight")! + 1,
    ...Array.from({ length: 4 }, (_, i) => api.getDisplayedRowAtIndex(i)?.rowHeight),
    api.getPinnedBottomRow(0)?.rowHeight,
  ];
  let height = 330;
  Object.defineProperty(grid.querySelector(".ag-grid-viewport")!, "clientHeight", { get: () => height });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-top-rows")!, "offsetHeight", { get: () => heights()[0] });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-bottom-rows")!, "offsetHeight", { value: 30 });
  grid.dataset.plainFirstRowHeight = "30";
  grid.dataset.tableScrollable = "false";
  const natural = measureBoardTableContent(article);
  const header = slideGridMetrics(grid, 30, true)!.header;
  article.dataset.tableFillHeight = "true";
  await vi.waitFor(() => expect(heights()).toEqual([60, 60, 60, 60, 60, 30]));
  expect(await measureBoardTableFit(article)).toEqual(natural);
  expect(slideGridMetrics(grid, 30, true)!.header).toBe(header);
  expect(article.parentElement!.style.getPropertyValue("--board-table-wrapped-height")).toBe(natural!.height + "px");

  // Shrink from an already stretched state, then toggle the first row in place.
  height = 230;
  grid.dataset.tableScrollable = "true";
  await vi.waitFor(() => expect(heights()).toEqual([40, 40, 40, 40, 40, 30]));
  delete grid.dataset.plainFirstRowHeight;
  api.setGridOption("headerHeight", 36);
  await vi.waitFor(() => expect(heights()).toEqual([37, 41, 41, 41, 40, 30]));
  grid.dataset.plainFirstRowHeight = "30";
  api.setGridOption("headerHeight", 30);
  await vi.waitFor(() => expect(heights()).toEqual([40, 40, 40, 40, 40, 30]));
  delete article.dataset.tableFillHeight;
  await vi.waitFor(() => expect(heights()).toEqual([31, 30, 30, 30, 30, 30]));
});

it("keeps the wrapped minimum of the first row separate from its stretched height", async () => {
  let resizeCaption!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(readonly notify: () => void) {}
    observe(target: Element) {
      if (target.classList.contains("ag-header-cell-comp-wrapper")) resizeCaption = this.notify;
    }
    unobserve() {}
    disconnect() {}
  });
  dispose.push(() => vi.unstubAllGlobals());
  const { grid, article, api } = renderGrid({
    headerHeight: 30,
    columnDefs: [{ field: "a", autoHeaderHeight: true }],
    rowData: [{ a: "One" }, { a: "Two" }],
  }, document.createElement("div"));
  const column = api.getColumn("a")!;
  const wrapped = vi.spyOn(column, "getAutoHeaderHeight").mockReturnValue(57);
  const heights = () => [
    Math.max(api.getGridOption("headerHeight")!, column.getAutoHeaderHeight() ?? 0) + 1,
    api.getDisplayedRowAtIndex(0)?.rowHeight, api.getDisplayedRowAtIndex(1)?.rowHeight,
  ];
  Object.defineProperty(grid.querySelector(".ag-grid-viewport")!, "clientHeight", { value: 208 });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-top-rows")!, "offsetHeight", { get: () => heights()[0] });
  grid.dataset.plainFirstRowHeight = "30";
  article.dataset.tableFillHeight = "true";
  await vi.waitFor(() => expect(heights()).toEqual([88, 60, 60]));
  wrapped.mockReturnValue(30);
  resizeCaption();
  await vi.waitFor(() => expect(heights()).toEqual([70, 69, 69]));
});

it("reflows wrapped cells and an active draft within a stretched page before the next paint", async () => {
  const { article, grid, api } = renderGrid({
    columnDefs: [
      { field: "b", pinned: "left", width: 75, wrapText: true, autoHeight: true },
      { field: "a", width: 165, wrapText: true, autoHeight: true },
    ],
    rowData: [{ a: "ДлиннаяСтрокаБезПробелов", b: "Закреплённая колонка" }, { a: "Ниже" }],
    getRowHeight: ({ node }) => liveTableRowHeight(node, 30, true),
  }, document.createElement("div"));
  Object.defineProperty(grid.querySelector(".ag-grid-viewport")!, "clientHeight", { value: 137 });
  Object.defineProperty(grid.querySelector(".ag-grid-pinned-top-rows")!, "offsetHeight", { value: 37 });
  article.dataset.tableFillHeight = "true";
  article.dataset.tableGrowLimit = "10000";
  const minimum = () => article.parentElement!.style.getPropertyValue("--board-table-wrapped-height");
  const first = api.getDisplayedRowAtIndex(0)!;
  const next = api.getDisplayedRowAtIndex(1)!;
  await vi.waitFor(() => expect(first.rowHeight).toBe(50));
  expect(minimum()).toBe("");

  const wrapped = (key: string) => grid.querySelector<HTMLElement>(
    `.ag-row[row-index="0"] [col-id="${key}"] > .ag-cell-wrapper`,
  )!;
  const wrapper = wrapped("a");
  const pinned = wrapped("b");
  const cell = wrapper.parentElement!;
  for (const element of [cell, pinned.parentElement!]) {
    element.style.padding = "0";
    element.style.border = "0";
  }
  let resize!: (height: number) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: (entries: Partial<ResizeObserverEntry>[]) => void) {}
    observe(target: Element) {
      if (target !== wrapper) return;
      resize = height => {
        Object.defineProperty(wrapper, "offsetHeight", { configurable: true, value: height });
        this.callback([{ target, contentRect: new DOMRect(0, 0, 100, height) }]);
      };
    }
    unobserve() {}
    disconnect() {}
  });
  dispose.unshift(observeWrappedRows(grid, api, () => 30), () => vi.unstubAllGlobals());
  const redraw = vi.spyOn(api, "onRowHeightChanged");
  resize(70);
  expect([first.rowHeight, next.rowTop, next.rowHeight]).toEqual([70, 70, 30]);
  resize(70);
  expect(redraw).toHaveBeenCalledTimes(1);
  Object.defineProperty(pinned, "offsetHeight", { value: 50 });
  resize(40);
  expect([first.rowHeight, next.rowTop, next.rowHeight]).toEqual([60, 60, 40]);
  const before = minimum();
  cell.classList.add("ag-cell-inline-editing");
  const draft = previewTableRowHeight(api, first, cell);
  draft.resize(90);
  expect([first.rowHeight, next.rowTop, next.rowHeight]).toEqual([90, 90, 30]);
  expect(minimum()).toBe(`${measureBoardTableContent(article)!.height}px`);
  expect(minimum()).not.toBe(before);
  api.resetRowHeights();
  expect(first.rowHeight).toBe(90);
  cell.classList.remove("ag-cell-inline-editing");
  draft.restore();
  await Promise.resolve();
  expect([first.rowHeight, next.rowTop, next.rowHeight]).toEqual([60, 60, 40]);
  expect(minimum()).toBe(before);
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

it.each(["board", "slide"])("keeps neighbouring %s columns fixed even before the viewport follows a divider", async view => {
  const { article, grid, api } = renderGrid({
    columnDefs: [
      { colId: "a", width: 160 },
      {
        colId: "b", width: 210, headerComponent: SqlTableHeader,
        headerComponentParams: { definition: { id: "b", name: "B" }, editable: false },
      },
      { colId: "c", width: 160 },
    ],
  }, document.createElement("div"));
  if (view === "board") article.dataset.boardTableCard = "true";
  grid.dataset.tableScrollable = "false";
  const viewport = vi.spyOn(api, "getHorizontalPixelRange").mockReturnValue({ left: 0, right: 530 });
  const columns = api.getAllDisplayedColumns();
  const widths = () => columns.map(column => column.getActualWidth());
  dispose.unshift(observeTableColumnWidths(grid, api));
  dispose.unshift(bindCanvasDividers(article, () => ({
    minDelta: -150, maxDelta: 300,
    preview: delta => syncColumnWidth(api, columns[1], 210 + delta),
    finish: vi.fn(),
  })));
  const header = grid.querySelector<HTMLElement>('.ag-header-cell[col-id="b"]')!;
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(new DOMRect(160, 0, 210, 30));
  const pointer = (type: string, clientX: number) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType: "mouse", clientX,
  });
  header.querySelector(".ag-header-cell-resize")!.dispatchEvent(pointer("pointerdown", 370));
  document.dispatchEvent(pointer("pointermove", 350));
  // The grid may still report the old viewport in this frame.
  await new Promise(resolve => requestAnimationFrame(resolve));
  expect(widths()).toEqual([160, 190, 160]);
  document.dispatchEvent(pointer("pointermove", 370));
  expect(widths()).toEqual([160, 210, 160]);
  document.dispatchEvent(pointer("pointermove", 350));
  viewport.mockReturnValue({ left: 0, right: 510 });
  document.dispatchEvent(pointer("pointerup", 350));
  expect(widths()).toEqual([160, 190, 160]);
  viewport.mockReturnValue({ left: 0, right: 1020 });
  api.dispatchEvent({ type: "columnResized", source: "flex", finished: true, column: null, columns: [] });
  await vi.waitFor(() => expect(widths()).toEqual([320, 380, 320]));
});

it.each(["board", "slide"])("fills an enlarged %s table with fixed columns without changing its natural size", async (view) => {
  const { article, grid, api } = renderGrid({
    columnDefs: [
      { field: "a", width: 100, pinned: "left" },
      { field: "b", width: 200 },
      { colId: "hidden", width: 800, hide: true },
    ],
    rowData: [{ a: "West", b: "12" }],
  });
  if (view === "board") article.dataset.boardTableCard = "true";
  else article.dataset.canvasTable = "true";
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

it.each([true, false])("fits five columns in a narrow slide, then restores saved widths (last automatic: %s)", async automatic => {
  const { article, grid, api } = renderGrid({
    defaultColDef: { minWidth: 60 },
    columnDefs: [
      { colId: "a", width: 160, pinned: "left" },
      { colId: "b", width: 160 },
      { colId: "hidden", width: 480, hide: true },
      { colId: "c", width: 160 },
      { colId: "d", width: 160 },
      { colId: "e", width: 160, flex: automatic ? 1 : 0 },
    ],
  });
  article.classList.add("presentation-artifact");
  article.dataset.canvasTable = "true";
  grid.dataset.tableScrollable = "true";
  let viewport = 680;
  const columns = api.getAllDisplayedColumns();
  vi.spyOn(api, "getHorizontalPixelRange").mockImplementation(() => ({
    left: 0, right: viewport - columns[0].getActualWidth(),
  }));
  dispose.unshift(observeTableColumnWidths(grid, api));
  // jsdom doesn't lay out flex columns, so check their allocated weight.
  const widths = () => columns.map(column => column.getFlex() || column.getActualWidth());
  const resize = (width: number) => {
    viewport = width;
    api.dispatchEvent({
      type: "columnResized", source: "flex", finished: true, column: null, columns: [],
    });
  };
  await vi.waitFor(() => expect(widths()).toEqual([136, 136, 136, 136, 136]));
  expect(measureBoardTableContent(article)?.width).toBe(802);
  expect(api.getColumn("hidden")?.getActualWidth()).toBe(480);
  resize(501);
  await vi.waitFor(() => expect(widths().reduce((a, b) => a + b)).toBe(501));
  // Disabling scrolling grows the card to its natural size. The automatic
  // neighbour must not keep the extra space from temporary compression.
  grid.dataset.tableScrollable = "false";
  resize(800);
  await vi.waitFor(() => expect(columns.slice(0, 4).map(column => column.getActualWidth())).toEqual([160, 160, 160, 160]));
  grid.dataset.tableScrollable = "true";
  resize(680);
  await vi.waitFor(() => expect(widths()).toEqual([136, 136, 136, 136, 136]));
  resize(800);
  await vi.waitFor(() => expect(columns.map(column => column.getActualWidth())).toEqual([160, 160, 160, 160, 160]));
  expect(!!columns[4].getFlex()).toBe(automatic);
});

it("keeps a wrapped column at its dragged width when an automatic neighbour has room", async () => {
  const { article, grid, api } = renderGrid({
    defaultColDef: { minWidth: 60, wrapText: true, autoHeight: true },
    columnDefs: [
      { field: "a", width: 120 },
      { field: "b", width: 160, flex: 1 },
    ],
    rowData: [{ a: "Long text that wraps in a narrow cell", b: "Short" }],
  });
  article.dataset.boardTableCard = "true";
  vi.spyOn(api, "getHorizontalPixelRange").mockReturnValue({ left: 0, right: 760 });
  dispose.unshift(observeTableColumnWidths(grid, api));
  api.setColumnWidths([{ key: "a", newWidth: 80 }], true, "uiColumnResized");
  api.dispatchEvent({
    type: "columnResized", source: "flex", finished: true, column: null, columns: [],
  });
  expect(api.getColumn("a")?.getActualWidth()).toBe(80);
  expect(api.getColumn("b")?.getFlex()).toBeTruthy();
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
  }, document.createElement("div"));
  expect(api.getRenderedNodes().length).toBeLessThan(70);
  const viewport = vi
    .spyOn(api, "getHorizontalPixelRange")
    .mockReturnValue({ left: 0, right: 360 });
  article.dataset.boardTableCard = "true";
  dispose.unshift(observeTableColumnWidths(grid, api));
  const flex = () =>
    api.getDisplayedCenterColumns().map((column) => column.getFlex() || 0);
  await vi.waitFor(() => expect(flex()).toEqual([60, 200, 0]));
  grid.dataset.tableScrollable = "false";
  await vi.waitFor(() => expect(article.parentElement!.style.getPropertyValue("--board-table-content-width")).toBe("532px"));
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
  const node = document.createElement("div");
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
  }, node);
  grid.dataset.tableScrollable = "false";
  vi.spyOn(api, "getHorizontalPixelRange").mockReturnValue({ left: 0, right: 180 });
  article.dataset.boardTableCard = "true";
  dispose.unshift(observeTableColumnWidths(grid, api));
  await vi.waitFor(() => expect(api.getColumn("b")?.getActualWidth()).toBe(140));
  expect(api.getColumn("a")?.getActualWidth()).toBe(60);
  expect(node.style.getPropertyValue("--board-table-content-width")).toBe("322px");
});

it("keeps slide captions readable when the fixed column leaves little space", async () => {
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  dispose.push(() => vi.unstubAllGlobals());
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 10 }),
  } as unknown as CanvasRenderingContext2D);
  const node = document.createElement("div");
  const { article, grid, api } = renderGrid({
    defaultColDef: { minWidth: 60, maxWidth: 800 },
    columnDefs: [
      {
        field: "a", width: 220, headerName: "Код", headerComponent: SqlTableHeader,
        headerComponentParams: { definition: { id: "a", name: "Код" }, editable: false },
      },
      {
        field: "b", flex: 1, headerName: "Столбец 2", headerComponent: SqlTableHeader,
        headerComponentParams: { definition: { id: "b", name: "Столбец 2" }, reserveActions: true },
      },
    ],
    rowData: [{ a: "1", b: "2" }],
  }, node);
  article.classList.add("presentation-artifact");
  grid.dataset.tableScrollable = "false";
  dispose.unshift(observeTableColumnWidths(grid, api));
  // 220 fixed + 90 title + 24 sort + 20 cell padding + 2 border.
  await vi.waitFor(() => expect(node.style.getPropertyValue("--board-table-content-width")).toBe("356px"));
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
  let scrollbar = 14;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("ag-scrollbar-probe") ? 100 : 0;
    },
  );
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("ag-scrollbar-probe") ? 100 - scrollbar : 0;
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
  // A fixed-width system scrollbar can occupy fewer CSS pixels at 2x.
  article.toggleAttribute("data-board-zoomed-in", true);
  scrollbar = 7;
  expect(measureBoardTableContent(article, 260, 400)?.height).toBe(132);
  article.removeAttribute("data-board-zoomed-in");
  scrollbar = 14;
  expect(measureBoardTableContent(article, 260, 400)?.height).toBe(139);
});
