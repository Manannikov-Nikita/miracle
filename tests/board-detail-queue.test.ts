// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scheduleCardMount } from "../src/client/board/after-camera-move";

function card(x: number, y: number) {
  return {
    rootBounds: new DOMRect(-200, -200, 1400, 1200),
    boundingClientRect: new DOMRect(x, y, 80, 80),
  } as IntersectionObserverEntry;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("restores the center and visible corners ahead of the prefetch band in each pane", () => {
  const left = document.createElement("div"), right = document.createElement("div");
  const order: string[] = [];
  scheduleCardMount(left, card(-81, 360), "editor", () => order.push("margin"));
  scheduleCardMount(left, card(0, 0), "table", () => order.push("corner"));
  scheduleCardMount(left, card(460, 360), "table", () => order.push("center"));
  scheduleCardMount(right, card(0, 0), "editor", () => order.push("other pane"));
  vi.advanceTimersToNextFrame();
  expect(order).toEqual(["center", "other pane"]);
  scheduleCardMount(left, card(460, 360), "editor", () => order.push("new center"));
  vi.advanceTimersToNextFrame();
  expect(order.at(-1)).toBe("new center");
  vi.advanceTimersToNextFrame();
  expect(order.at(-1)).toBe("corner");
  vi.advanceTimersToNextFrame();
  expect(order.at(-1)).toBe("margin");
});

it("splits a large cohort of cheap cards and drops cancelled visits", () => {
  const viewport = document.createElement("div");
  const mount = vi.fn();
  const cancels = Array.from({ length: 20 }, () =>
    scheduleCardMount(viewport, card(0, 0), "artwork", mount));
  vi.advanceTimersToNextFrame();
  expect(mount).toHaveBeenCalledTimes(8);
  cancels.forEach(cancel => cancel());
  expect(vi.getTimerCount()).toBe(0);
});

it("yields even for light cards when a mount has spent the available frame time", () => {
  const viewport = document.createElement("div");
  let time = 0;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  const next = vi.fn();
  scheduleCardMount(viewport, card(0, 0), "note", () => { time += 6; });
  scheduleCardMount(viewport, card(0, 0), "note", next);
  vi.advanceTimersToNextFrame();
  expect(next).not.toHaveBeenCalled();
  vi.advanceTimersToNextFrame();
  expect(next).toHaveBeenCalledOnce();
});
