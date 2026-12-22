import { createHash } from "node:crypto";
import { projectMemory, type MemoryBudget } from "./memory-budget.js";

type Active = {
  controller: AbortController;
  promise: Promise<Buffer>;
  users: number;
};

/** Per-workspace memoization of pure calculations. Store serialized responses
 * so the bound is in bytes and cache hits do not need a parse/stringify cycle. */
export function createTableResponseCache(budget = 8 * 1024 ** 2, memory: MemoryBudget = projectMemory) {
  const running = new Map<string, Active>();
  const cache = new Map<string, Buffer>();
  let bytes = 0;
  let idle: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;

  function clear() {
    cache.clear();
    bytes = 0;
    clearTimeout(idle);
    unsubscribe?.();
    unsubscribe = undefined;
  }
  function remember(key: string, value: Buffer) {
    if (value.length > budget || memory.pressure()) return;
    unsubscribe ??= memory.onPressure(clear);
    cache.set(key, value);
    bytes += value.length;
    while (bytes > budget || cache.size > 32) {
      const oldest = cache.keys().next().value!;
      bytes -= cache.get(oldest)!.length;
      cache.delete(oldest);
    }
    clearTimeout(idle);
    idle = setTimeout(clear, 60000);
    idle.unref();
  }

  function read(
    input: unknown,
    signal: AbortSignal,
    calculate: (signal: AbortSignal) => Promise<unknown>,
  ): Promise<Buffer> {
    signal.throwIfAborted();
    const key = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    const value = !memory.pressure() && cache.get(key);
    if (value) {
      cache.delete(key);
      cache.set(key, value);
      return Promise.resolve(value);
    }
    let job = running.get(key);
    if (!job) {
      const controller = new AbortController();
      const promise = Promise.resolve()
        .then(async () => {
          controller.signal.throwIfAborted();
          const value = await calculate(controller.signal);
          controller.signal.throwIfAborted();
          const buffer = Buffer.from(JSON.stringify(value));
          remember(key, buffer);
          return buffer;
        })
        .finally(() => {
          if (running.get(key)?.controller === controller) running.delete(key);
        });
      job = { controller, promise, users: 0 };
      running.set(key, job);
    }
    const current = job;
    current.users++;
    return new Promise<Buffer>((resolve, reject) => {
      const abort = () => {
        if (--current.users === 0 && running.get(key) === current) {
          running.delete(key);
          current.controller.abort();
        }
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      current.promise.then(resolve, reject).finally(() => {
        signal.removeEventListener("abort", abort);
      });
    });
  }
  return { read, clear, bytes: () => bytes };
}
