import { act } from "react";
import { afterEach, vi } from "vitest";
import { DELETE_DELAY } from "../src/client/components/deferred-delete";

export function startDeleteClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

export async function expireDeletes() {
  await act(async () => { await vi.advanceTimersByTimeAsync(DELETE_DELAY); });
}

afterEach(() => {
  if (vi.isFakeTimers()) vi.useRealTimers();
});
