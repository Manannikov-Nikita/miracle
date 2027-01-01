// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { batchBoardPan } from "../src/client/board/board-pan";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  vi.useRealTimers();
});

function trackpad() {
  vi.useFakeTimers();
  const pane = document.createElement("div");
  const board = document.createElement("div");
  board.append(pane);
  document.body.append(board);
  cleanups.push(batchBoardPan(pane), () => board.remove());
  const delivered: number[][] = [];
  board.addEventListener("wheel", e => delivered.push([e.clientX, e.deltaY, Number(e.ctrlKey)]));
  const pinch = (deltaY: number, x = 70, ctrlKey = true) => pane.dispatchEvent(new WheelEvent("wheel", {
    deltaY, clientX: x, clientY: 15, bubbles: true, cancelable: true, ctrlKey,
  }));
  return { board, pane, delivered, pinch };
}

it("delivers the first pinch immediately and combines only deltas about the same point", () => {
  const { pinch, delivered } = trackpad();
  pinch(1);
  pinch(2);
  pinch(3);
  expect(delivered).toEqual([[70, 1, 1]]);
  vi.advanceTimersByTime(17);
  expect(delivered).toEqual([[70, 1, 1], [70, 5, 1]]);
  pinch(4);
  pinch(1, 90);
  pinch(2, 90);
  pinch(-3, 90);
  pinch(10, 90, false);
  vi.advanceTimersByTime(32);
  expect(delivered.slice(2)).toEqual([[70, 4, 1], [90, 1, 1], [90, 2, 1], [90, -3, 1], [90, 10, 0]]);
});

it("flushes before a press or a wheel over a nested scroller without swallowing its event", () => {
  const { pinch, delivered, pane, board } = trackpad();
  const table = document.createElement("div");
  table.className = "nowheel";
  pane.append(table);
  pinch(-1);
  pinch(-2);
  const atPress = vi.fn(() => delivered.length);
  board.addEventListener("pointerdown", atPress, true);
  pane.dispatchEvent(new Event("pointerdown"));
  expect(atPress).toHaveReturnedWith(2);
  expect(delivered).toEqual([[70, -1, 1], [70, -2, 1]]);
  pinch(2);
  pinch(3);
  const local = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 9, deltaY: 12 });
  table.dispatchEvent(local);
  vi.advanceTimersByTime(32);
  expect(local.defaultPrevented).toBe(false);
  expect(delivered.slice(2)).toEqual([[70, 2, 1], [70, 3, 1], [9, 12, 0]]);
});
