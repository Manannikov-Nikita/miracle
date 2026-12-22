import { afterEach, expect, it, vi } from "vitest";
import { MemoryBudget } from "../src/server/memory-budget";
import { createTableResponseCache } from "../src/server/table-response-cache";
import { ProjectEventReader } from "../src/client/agents/events";
import { setMemoryPressure } from "../src/client/memory-pressure";
import { acquireTableSnapshot } from "../src/client/board/tableSnapshot";
import { api } from "../src/client/api";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));

const GiB = 1024 ** 3;
afterEach(() => {
  setMemoryPressure(false);
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("limits combined reservations, preserves running queries and recovers with hysteresis", async () => {
  let available = 2 * GiB;
  const memory = new MemoryBudget(16 * GiB, () => available);
  const local = await memory.reserve(256);
  const table = await memory.reserve(128);
  const pending = memory.reserve(256);
  expect(memory.snapshot()).toMatchObject({
    reserved: 384e6,
    budget: 384e6,
    queued: 1,
  });
  available = GiB / 2;
  const now = performance.now();
  expect(memory.pressure(now + 2100)).toBe(true);
  expect(memory.snapshot()).toMatchObject({
    reserved: 384e6,
    budget: 256e6,
    queued: 1,
  });
  local();
  local();
  available = 1.2 * GiB;
  expect(memory.pressure(now + 4200)).toBe(true);
  expect(memory.snapshot()).toMatchObject({ reserved: 128e6, queued: 1 });
  available = 2 * GiB;
  expect(memory.pressure(now + 6300)).toBe(false);
  (await pending)();
  table();
  expect(memory.snapshot().reserved).toBe(0);
});

it("honors FIFO until the head cancels and bounds queue length and wait time", async () => {
  vi.useFakeTimers();
  const memory = new MemoryBudget(4 * GiB, () => GiB);
  const running = await memory.reserve(128);
  const controller = new AbortController();
  const head = memory.reserve(256, controller.signal);
  const follower = memory.reserve(128);
  expect(memory.snapshot().queued).toBe(2);
  controller.abort();
  await expect(head).rejects.toMatchObject({ name: "AbortError" });
  const done = await follower;
  const pending = Promise.allSettled(
    Array.from({ length: 16 }, () => memory.reserve(128)),
  );
  await expect(memory.reserve(128)).rejects.toMatchObject({ statusCode: 429 });
  await vi.advanceTimersByTimeAsync(15001);
  expect(
    (await pending).every(
      (r) => r.status === "rejected" && r.reason.statusCode === 429,
    ),
  ).toBe(true);
  done();
  running();
  expect(memory.snapshot()).toMatchObject({
    reserved: 0,
    queued: 0,
    budget: 256e6,
  });
});

it("reclaims serialized responses on pressure and still coalesces in-flight requests", async () => {
  let available = 4 * GiB;
  const memory = new MemoryBudget(16 * GiB, () => available);
  const cache = createTableResponseCache(8 * 1024 ** 2, memory);
  const payload = "x".repeat(1024 ** 2 - 2);
  const calculate = vi.fn(async () => payload);
  const read = (key: number) =>
    cache.read(key, new AbortController().signal, calculate);
  for (let i = 0; i < 9; i++) await read(i);
  expect(cache.bytes()).toEqual(8 * 1024 ** 2);
  available = GiB / 4;
  memory.pressure(performance.now() + 2100);
  expect(cache.bytes()).toBe(0);
  const [first, second] = await Promise.all([read(8), read(8)]);
  expect(first).toBe(second);
  expect(calculate).toHaveBeenCalledTimes(10);
  expect(cache.bytes()).toBe(0);
  cache.clear();
});

it("handles split pressure comments without consuming an event id", () => {
  const change = vi.fn();
  const reader = new ProjectEventReader(change);
  expect(reader.push(": connected\n: mem", 8).cursor).toBe(8);
  expect(
    reader.push(
      'ory low\n\ndata: {"id":9}\n\n: heartbeat\n: memory normal\n\n',
      8,
    ),
  ).toEqual({ events: [{ id: 9 }], cursor: 9 });
  expect(change.mock.calls).toEqual([[true], [false]]);
});

it("evicts large idle snapshots by bytes and keeps only mounted readers under pressure", async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ rows: [["x".repeat(4 * 1024 ** 2)]] })
    .mockResolvedValue({ rows: [[1, 2]] });
  const read = async (id: string) => {
    const entry = acquireTableSnapshot(id);
    await entry.promise;
    entry.release();
  };
  await read("large");
  await read("large");
  await read("large");
  expect(api).toHaveBeenCalledTimes(2);
  const active = acquireTableSnapshot("mounted");
  await active.promise;
  setMemoryPressure(true);
  await read("large");
  await read("mounted");
  expect(api).toHaveBeenCalledTimes(4);
  active.release();
  await read("mounted");
  expect(api).toHaveBeenCalledTimes(5);
});
