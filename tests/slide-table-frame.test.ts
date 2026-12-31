// @vitest-environment jsdom
import { act, createElement, useContext, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createEmptyVisualTable } from "../src/shared/visual-table";
import { presentationTableStyle } from "../src/client/board/presentation-table-style";
import { useSlideTable, useSlideTableMeasure } from "../src/client/board/slide-table-context";
import SlideTableFrame from "../src/client/board/SlideTableFrame";
import BoardCardMenu from "../src/client/board/BoardCardMenu";
import { BoardActions } from "../src/client/board/board-actions";

function Grid() {
  const { report } = useSlideTable()!;
  const actions = useContext(BoardActions);
  useLayoutEffect(() => {
    report({ sourceSchema: "", total: 2, header: 39, row: 38, summary: 0, scrollable: false });
  }, [report]);
  return createElement(BoardCardMenu, {
    id: "table",
    data: { kind: "table", title: "" },
    actions: { ...actions, editable: true, presentation: true },
    children: createElement("article"),
  });
}

it("keeps the row controls hidden when only columns or captions overflow", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const viewport = document.createElement("div");
  viewport.innerHTML = '<table><thead><tr><th class="table-header-sort"><span>Long caption</span></th></tr></thead></table>';
  Object.defineProperty(viewport, "clientWidth", { value: 100 });
  Object.defineProperty(viewport.querySelector("table")!, "offsetWidth", { value: 300 });
  Object.defineProperties(viewport.querySelector("span")!, {
    clientHeight: { value: 20 }, scrollHeight: { value: 60 },
  });
  function MeasuredTable() {
    useSlideTableMeasure(viewport, 2, undefined);
    return null;
  }
  try {
    await act(async () => root.render(createElement(SlideTableFrame, {
      data: { kind: "table", title: "" },
      zoom: 1, top: 100, height: 150,
      style: presentationTableStyle(undefined, undefined, "#ffffff"),
      selected: true, editor: true, playback: false,
      update: vi.fn(), fit: vi.fn(), children: createElement(MeasuredTable),
    })));
    expect(host.querySelector(".slide-table-trigger")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  { headerRow: false, sql: false, count: 3 },
  { headerRow: true, sql: false, count: 2 },
  { headerRow: false, sql: true, count: 2 },
])("counts a plain manual first row without changing saved data limits (header=$headerRow, sql=$sql)", async ({ headerRow, sql, count }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const update = vi.fn();
  const visualTable = createEmptyVisualTable();
  visualTable.headerRow = headerRow;
  if (sql) visualTable.sourceResultSetId = crypto.randomUUID();
  try {
    const render = (top: number, limit?: number) => act(async () => root.render(createElement(SlideTableFrame, {
      data: { kind: "table", title: "", visualTable, slideTable: limit ? { limit } : undefined },
      zoom: 1, top, height: 115,
      style: presentationTableStyle(undefined, undefined, "#ffffff"),
      selected: true, editor: true, playback: false,
      update, fit: vi.fn(), children: createElement(Grid),
    })));
    await render(100);
    const trigger = () => host.querySelector(".slide-table-trigger");
    expect(trigger()).toBeNull();
    await act(async () => host.querySelector("article")!.dispatchEvent(
      new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }),
    ));
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(item => item.textContent === "Строки на слайде");
    expect(rows).toBeDefined();
    await act(async () => rows!.click());
    const field = document.querySelector<HTMLInputElement>('[aria-label="Число строк на слайде"]')!;
    expect(field.valueAsNumber).toBe(count);
    expect(field.max).toBe(String(count));
    await act(async () => field.form!.requestSubmit());
    expect(update).toHaveBeenCalledWith({ slideTable: { limit: 2 } });
    expect(trigger()).toBeNull();

    await render(100, 1);
    expect(trigger()?.textContent).toBe(`Строки 1–${count - 1} из ${count}`);
    await render(810);
    expect(trigger()?.textContent).toBe(`Видно ${count - 1} из ${count} строк`);
    expect(trigger()?.hasAttribute("data-warning")).toBe(true);
    await render(100);
    expect(trigger()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
