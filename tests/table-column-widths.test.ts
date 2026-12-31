// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  fillTableColumnWidths,
  fitTableColumnWidths,
  measureTableColumns,
  shrinkTableColumnWidths,
} from "../src/client/board/table-column-widths";

it("fills the card proportionally without rounding gaps or shrinking authored widths", () => {
  expect(fillTableColumnWidths(900, [120, 240, 90])).toEqual([240, 480, 180]);
  expect(fillTableColumnWidths(1000.7, [80, 80, 80])).toEqual([333, 334, 333]);
  expect(fillTableColumnWidths(2800, [100])).toEqual([2800]);
  expect(fillTableColumnWidths(299, [100, 200])).toBeUndefined();
  expect(fillTableColumnWidths(400, [])).toBeUndefined();
});

it("compresses slide columns within the available pixels down to their minimums", () => {
  const fit = (width: number) => shrinkTableColumnWidths(width, [60, 160, 260], [60, 60, 60]);
  expect(fit(480)).toBeUndefined();
  expect(fit(360.9)).toEqual([60, 120, 180]);
  expect(fit(181)).toEqual([60, 60, 61]);
  expect(fit(150)).toEqual([60, 60, 60]);
  expect(fit(0)).toBeUndefined();
});

it("shares space only among clipped columns until all content fits", () => {
  const preferred = [320, 80, 160];
  const fit = (width: number) =>
    fitTableColumnWidths(width, preferred, 80, 400);
  expect(fit(300)).toEqual([110, 80, 110]);
  expect(fit(420)).toEqual([180, 80, 160]);
  expect(fit(560)).toEqual(preferred);
  expect(fit(650)).toEqual([350, 110, 190]);
  expect(fit(360)).toEqual([140, 80, 140]);
  expect(fit(420)).toEqual([180, 80, 160]);
});

it("keeps slide columns equal while every label fits and allocates extra space to long values", () => {
  const fit = (preferred: number[]) =>
    fitTableColumnWidths(600, preferred, 80, 600, preferred);
  expect(fit([100, 150, 90])).toEqual([200, 200, 200]);
  expect(fit([400, 150, 90])).toEqual([360, 150, 90]);
});

it("respects width limits, rounding and the available pixel budget", () => {
  const fit = (width: number) =>
    fitTableColumnWidths(width, [10, 100.1, 2000], 80, 400);
  expect(fit(120)).toEqual([80, 80, 80]);
  expect(fit(300.9)).toEqual([80, 101, 119]);
  expect(fit(581)).toEqual([80, 101, 400]);
  expect(fit(601)).toEqual([90, 111, 400]);
  expect(fit(1500)).toEqual([400, 400, 400]);
  expect(fitTableColumnWidths(500, [], 80, 400)).toEqual([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("measures repeated values with each cell's font, even outside the viewport", () => {
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  const context = {
    font: "",
    measureText(text: string) {
      const size = Number(this.font.match(/(\d+)px/)?.[1]);
      const scale = this.font.includes("JetBrains Mono") ? 2 : 1;
      return { width: size * scale * text.length };
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  const host = document.createElement("div");
  host.className = "sql-table-grid";
  host.style.setProperty("--table-row-font-size", "14px");
  host.style.setProperty("--font-table", "Arial");
  host.innerHTML = `
    <button class="sql-table-column-name" style="font-size: 32px">A</button>
    <div class="ag-row"><div class="ag-cell-not-inline-editing" style="font-size: 144px">X</div></div>
  `;
  const values = () => ["X", "X"];
  const widths = measureTableColumns(host, [
    { name: "A", values, headerFormat: { fontSize: 32 }, cellFormat: () => ({ fontSize: 144 }) },
    { name: "B", values, cellFormat: () => ({}) },
    { name: "C", values, cellFormat: (i) => i ? { fontFamily: "mono" } : {} },
    { name: "D", values, cellFormat: (i) => i ? { fontSize: 48 } : {} },
  ], 400);
  expect(widths?.headers).toEqual([52, 32, 32, 32]);
  expect(widths?.preferred).toEqual([164, 34, 48, 68]);
});

it.each([
  {
    renderer: "SQL grid",
    markup:
      '<button class="sql-table-column-name">Код</button><div class="ag-row"><div class="ag-cell-not-inline-editing">1</div></div>',
    padding: 20,
    sortIcon: 24,
  },
  {
    renderer: "snapshot",
    markup:
      '<table><tr><th><button class="table-header-sort">Код</button></th></tr><tr class="table-view-row"><td>1</td></tr></table>',
    padding: 24,
    sortIcon: 17,
  },
])(
  "measures headers, offscreen values and totals in the $renderer",
  ({ renderer, markup, padding, sortIcon }) => {
    vi.stubGlobal("CanvasRenderingContext2D", class {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: (text: string) => ({ width: text.length * 10 }),
    } as CanvasRenderingContext2D);
    const host = document.createElement("div");
    if (renderer === "SQL grid") host.className = "sql-table-grid";
    host.innerHTML = markup;
    const header = "Название региона";
    const offscreen = "12 345 678,90 ₽";
    const summary = "Всего 10 000";
    const values = () => ["1"];
    const widths = measureTableColumns(
      host,
      [
        { name: header, values },
        { name: header, sorted: true, values },
        { name: "Код", values: () => ["1", offscreen] },
        { name: "Сумма", values, summary },
        { name: header.repeat(8), values },
      ],
      300,
    );
    expect(widths?.preferred).toEqual([
      header.length * 10 + padding,
      header.length * 10 + padding + sortIcon,
      offscreen.length * 10 + padding,
      summary.length * 10 + padding,
      300,
    ]);
    expect(widths?.wrapped).toBeUndefined();
    host.classList.add("presentation-artifact");
    const slide = measureTableColumns(
      host,
      [
        { name: "АБВГДЕЖЗИ", values },
        { name: "АБ ВГ ДЕ ЖЗ", values },
        { name: "А Б В", values: () => ["1234567"] },
      ],
      300,
    )!;
    expect(slide.wrapped).toEqual([90 + padding, 50 + padding, 70 + padding]);
    expect(
      fitTableColumnWidths(
        210 + padding * 3,
        slide.preferred,
        40,
        300,
        slide.wrapped,
      ),
    ).toEqual(slide.wrapped);
  },
);
