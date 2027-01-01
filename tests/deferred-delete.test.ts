import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cancelDeletes, deferDelete, DELETE_DELAY, pendingDeletes, showInline, subscribeDeletes,
} from "../src/client/components/deferred-delete";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const task of pendingDeletes()) task.cancel();
  vi.useRealTimers();
});

it("does no work before the deadline and does not restart a timer on repeat", () => {
  const owner = Symbol();
  const commit = vi.fn();
  deferDelete(owner, "a", "Первый слайд", commit);
  const first = pendingDeletes()[0];
  vi.advanceTimersByTime(DELETE_DELAY - 1);
  deferDelete(owner, "a", "Второй слайд", vi.fn());
  expect(pendingDeletes()).toEqual([first]);
  expect(commit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(commit).toHaveBeenCalledExactlyOnceWith(false);
  expect(pendingDeletes()).toHaveLength(0);
});

it("keeps independent deadlines, cancels even at the last millisecond, and scopes IDs to the owner", () => {
  const left = Symbol(), right = Symbol();
  const commit = vi.fn();
  deferDelete(left, "a", "A", commit);
  deferDelete(left, "b", "B", commit);
  vi.advanceTimersByTime(100);
  deferDelete(right, "a", "A", commit);
  vi.advanceTimersByTime(DELETE_DELAY - 101);
  pendingDeletes()[0].cancel();
  cancelDeletes(left);
  expect(pendingDeletes()).toHaveLength(1);
  vi.advanceTimersByTime(100);
  expect(commit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(commit).toHaveBeenCalledExactlyOnceWith(false);
});

it("retains the original deadline and the linked-chart choice after closing the menu", () => {
  const commit = vi.fn();
  const changed = vi.fn();
  const unsubscribe = subscribeDeletes(changed);
  deferDelete(Symbol(), "source", "Таблица", commit, "Удалить и графики");
  const task = pendingDeletes()[0];
  expect(task.option?.checked).toBe(false);
  showInline(task, true);
  vi.advanceTimersByTime(1200);
  task.option!.toggle();
  showInline(task, false);
  expect(pendingDeletes()[0]).toMatchObject({
    due: task.due, inline: false, option: { checked: true },
  });
  unsubscribe();
  changed.mockClear();
  vi.advanceTimersByTime(DELETE_DELAY - 1200);
  expect(commit).toHaveBeenCalledExactlyOnceWith(true);
  expect(changed).not.toHaveBeenCalled();
});
