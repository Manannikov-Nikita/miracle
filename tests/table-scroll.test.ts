// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import ResultTable from "../src/client/components/ResultTable";
import { bindTableScroll } from "../src/client/table-scroll";
import type { ResultSet } from "../src/shared/types";

vi.mock("../src/client/api", () => ({
  api: vi.fn(),
  getResultRows: async () => ({ rows: [[1, 2, 3, 4]] }),
}));

function size(viewport: HTMLElement, width = 900) {
  Object.defineProperties(viewport, {
    clientWidth: { value: 300 },
    scrollWidth: { value: width },
  });
}

function wheel(target: Element, options: WheelEventInit) {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}

it("translates Shift+wheel from pixels, lines and viewport pages, up to both edges", () => {
  const viewport = document.createElement("div");
  size(viewport);
  const unbind = bindTableScroll(viewport);
  const shift = (deltaY: number, deltaMode = 0) =>
    wheel(viewport, { shiftKey: true, deltaY, deltaMode }).defaultPrevented;
  expect(shift(2.5)).toBe(true);
  expect(viewport.scrollLeft).toBe(2.5);
  expect(shift(2, WheelEvent.DOM_DELTA_LINE)).toBe(true);
  expect(viewport.scrollLeft).toBe(34.5);
  expect(shift(1, WheelEvent.DOM_DELTA_PAGE)).toBe(true);
  expect(viewport.scrollLeft).toBe(334.5);
  expect(shift(500)).toBe(true);
  expect(viewport.scrollLeft).toBe(600);
  expect(shift(4)).toBe(false);
  expect(shift(-3, WheelEvent.DOM_DELTA_PAGE)).toBe(true);
  expect(viewport.scrollLeft).toBe(0);
  expect(shift(-4)).toBe(false);
  unbind();
  expect(shift(12)).toBe(false);
  expect(viewport.scrollLeft).toBe(0);
});

it("leaves native scrolling, modifiers, uncancelable events and narrow tables alone", () => {
  const viewport = document.createElement("div");
  size(viewport);
  bindTableScroll(viewport);
  for (const options of [
    { deltaX: 20 }, { deltaX: 20, deltaY: 3 }, { deltaY: 20 },
    { shiftKey: true, deltaX: 20 }, { shiftKey: true, deltaX: 20, deltaY: 3 },
    { shiftKey: true, deltaY: 20, ctrlKey: true },
    { shiftKey: true, deltaY: 20, metaKey: true },
    { shiftKey: true, deltaY: 20, altKey: true },
    { shiftKey: true, deltaY: 20, cancelable: false },
  ]) expect(wheel(viewport, options).defaultPrevented).toBe(false);
  expect(viewport.scrollLeft).toBe(0);

  const narrow = document.createElement("div");
  size(narrow, 300);
  bindTableScroll(narrow);
  expect(wheel(narrow, { shiftKey: true, deltaY: 20 }).defaultPrevented).toBe(false);
  expect(narrow.scrollLeft).toBe(0);
});

it.each(["ag-grid-pinned-top-rows", "ag-grid-pinned-bottom-rows"])(
  "keeps %s from consuming horizontal gestures with vertical drift",
  (className) => {
    const host = document.createElement("div");
    host.className = "sql-table-grid";
    const viewport = document.createElement("div");
    host.append(viewport);
    size(viewport);
    const sticky = document.createElement("div");
    sticky.className = className;
    const cell = document.createElement("span");
    sticky.append(cell);
    viewport.append(sticky);
    const gridWheel = vi.fn((event: WheelEvent) => {
      if (event.deltaY) event.preventDefault();
    });
    sticky.addEventListener("wheel", gridWheel);
    bindTableScroll(viewport);
    expect(wheel(cell, { deltaX: 25, deltaY: 2 }).defaultPrevented).toBe(false);
    expect(viewport.scrollLeft).toBe(0);
    expect(wheel(cell, { shiftKey: true, deltaY: 20 }).defaultPrevented).toBe(true);
    expect(viewport.scrollLeft).toBe(20);
    expect(gridWheel).not.toHaveBeenCalled();
    wheel(cell, { deltaY: 25 });
    expect(gridWheel).toHaveBeenCalledOnce();

    host.dataset.tableScrollable = "false";
    wheel(cell, { shiftKey: true, deltaY: 20 });
    expect(viewport.scrollLeft).toBe(20);
    expect(gridWheel).toHaveBeenCalledTimes(2);
  },
);

it("keeps the result table's horizontal position on both page transitions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    const result = {
      id: "result", rowCount: 501, byteCount: 10000,
      columns: ["a", "b", "c", "d"].map(id => ({ id, name: id, type: "Int64" })),
    } as ResultSet;
    await act(async () => root.render(createElement(ResultTable, { result, onNotify() {} })));
    const viewport = host.querySelector<HTMLElement>(".result-table-scroll")!;
    size(viewport);
    wheel(viewport, { shiftKey: true, deltaY: 90 });
    expect(viewport.scrollLeft).toBe(90);
    for (const label of ["Следующая страница", "Предыдущая страница"]) {
      viewport.scrollTop = 42;
      const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
      await act(async () => button.click());
      expect(viewport.scrollTop).toBe(0);
      expect(viewport.scrollLeft).toBe(90);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
