import { it, expect, vi } from "vitest";
import { tableLoad, withTableSlot } from "../src/server/table-scheduler.js";
import { createTableResponseCache } from "../src/server/table-response-cache.js";

it("admits only two source reads and cancels queued work without fetching rows", async () => {
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const a = withTableSlot(undefined, async () => wait);
  const b = withTableSlot(undefined, async () => wait);
  const controller = new AbortController();
  const fetch = vi.fn(async () => 1);
  const queued = withTableSlot(controller.signal, fetch);
  try {
    expect(tableLoad()).toEqual({ active: 2, queued: 1 });
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    resume();
    await Promise.all([a, b]);
  }
  expect(tableLoad()).toEqual({ active: 0, queued: 0 });
});

it("coalesces reads, preserves other subscribers and evicts by byte size", async () => {
  const cache = createTableResponseCache(8);
  const a = new AbortController(),
    b = new AbortController();
  const read = vi.fn(async (signal: AbortSignal) => {
    signal.throwIfAborted();
    return "abc";
  });
  try {
    const first = cache.read(["a"], a.signal, read);
    const second = cache.read(["a"], b.signal, read);
    a.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(JSON.parse((await second).toString())).toBe("abc");
    await cache.read(["a"], b.signal, read);
    expect(read).toHaveBeenCalledTimes(1);
    await cache.read(["b"], b.signal, read);
    await cache.read(["a"], b.signal, read);
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    cache.clear();
  }
});

it("never caches errors or resurrects a calculation after all readers leave", async () => {
  const cache = createTableResponseCache();
  const controller = new AbortController();
  const compute = vi.fn(async () => 7);
  const pending = cache.read("key", controller.signal, compute);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(compute).not.toHaveBeenCalled();
  const { signal } = new AbortController();
  await expect(
    cache.read("key", signal, async () => {
      throw new Error("failed");
    }),
  ).rejects.toThrow("failed");
  expect((await cache.read("key", signal, compute)).toString()).toBe("7");
  cache.clear();
});
