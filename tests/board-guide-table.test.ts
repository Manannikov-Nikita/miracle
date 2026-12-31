// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BoardGuideTable from "../src/client/board/BoardGuideTable";
import { nextRowAppendPhase } from "../src/client/board/useTableRowAppend";

let host: HTMLDivElement;
let table: HTMLTableElement;
let root: Root;
const onComplete = vi.fn();
const cell = (r: number, c: number) => table.rows[r].cells[c];
const preview = () => table.querySelector("tr[aria-hidden=true]");

async function render(active: boolean, key = 0) {
  await act(async () => root.render(createElement(BoardGuideTable, { active, onComplete, key })));
  table = host.querySelector("table")!;
}
async function press(key: string, repeat = false) {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, repeat, bubbles: true }));
  });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render(true);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  onComplete.mockClear();
  vi.unstubAllGlobals();
});

it("navigates the grid and requires a distinct second press before adding one empty row", async () => {
  await act(async () => cell(2, 1).click());
  await press("ArrowRight");
  await press("ArrowDown");
  expect(document.activeElement).toBe(cell(3, 2));
  expect(cell(3, 2).textContent).toBe("60");
  expect(table.rows.length).toBe(4);
  await press("ArrowDown");
  await press("ArrowDown", true);
  expect(preview()?.children.length).toBe(3);
  expect(document.activeElement).toBe(cell(3, 2));
  expect(onComplete).not.toHaveBeenCalled();
  await press("ArrowDown");
  expect(preview()).toBeNull();
  expect(document.activeElement).toBe(cell(4, 2));
  expect(table.rows[4].textContent).toBe("");
  await press("ArrowDown");
  await render(false);
  await render(true);
  expect(table.rows.length).toBe(5);
  expect(onComplete).toHaveBeenCalledTimes(1);
  await render(true, 1);
  expect(table.rows.length).toBe(4);
  // The actual board allows continued additions after the first confirmation.
  expect(nextRowAppendPhase("adding", true)).toBe("adding");
});

it("cancels the preview on escape, navigation, blur or leaving the page", async () => {
  await act(async () => cell(3, 0).focus());
  for (const key of ["Escape", "ArrowRight", "ArrowLeft"]) {
    await press("ArrowDown");
    expect(preview()).not.toBeNull();
    await press(key);
    expect(preview()).toBeNull();
  }
  await press("ArrowDown");
  await act(async () => cell(3, 0).blur());
  expect(preview()).toBeNull();
  await act(async () => cell(3, 0).focus());
  await press("ArrowDown");
  await render(false);
  expect(preview()).toBeNull();
  expect(onComplete).not.toHaveBeenCalled();
});

it("offers the same two steps through the on-screen arrow", async () => {
  const down = host.querySelector<HTMLButtonElement>('[aria-label="Стрелка вниз"]')!;
  await act(async () => cell(3, 1).click());
  await act(async () => down.click());
  expect(preview()).not.toBeNull();
  await act(async () => down.click());
  expect(document.activeElement).toBe(cell(4, 1));
  expect(onComplete).toHaveBeenCalledTimes(1);
});
