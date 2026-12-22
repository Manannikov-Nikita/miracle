import { availableParallelism, totalmem } from "node:os";
import type { DuckDBInstance } from "@duckdb/node-api";

const MiB = 1024 ** 2;
const MB = 1_000_000; // DuckDB's configured "MB" is decimal.
const constrained = process.constrainedMemory?.() || Infinity;
const capacity = Math.min(totalmem(), constrained);
const cores = availableParallelism();

type Request = { bytes: number; admit: () => void };

/** One FIFO for local queries, Parquet writers and visual calculations.
 * The reservations cover configured buffer pools, not the process RSS. */
export class MemoryBudget {
  private readonly queue: Request[] = [];
  private readonly listeners = new Set<() => void>();
  private reserved = 0;
  private low = false;
  private nextSample = 0;
  private readonly threshold: number;
  private readonly normal: number;

  constructor(
    total = capacity,
    private readonly available = () => process.availableMemory?.() ?? Infinity,
  ) {
    this.threshold = Math.min(total / 10, 1024 * MiB);
    this.normal = (total < 8192 * MiB ? 256 : 384) * MB;
  }

  private get budget() {
    return this.low ? 256 * MB : this.normal;
  }

  pressure(now = performance.now()) {
    if (now < this.nextSample) return this.low;
    this.nextSample = now + 2000;
    // Available includes reclaimable pages, unlike free memory on macOS.
    const low = this.available() < this.threshold * (this.low ? 1.5 : 1);
    if (this.low !== low) {
      this.low = low;
      if (low) for (const trim of this.listeners) trim();
      this.drain();
    }
    return this.low;
  }

  onPressure(trim: () => void) {
    this.listeners.add(trim);
    return () => { this.listeners.delete(trim); };
  }

  snapshot() {
    const pressure = this.pressure();
    return { pressure, budget: this.budget, reserved: this.reserved, queued: this.queue.length };
  }

  // Up to three analytical engines share this pool. Exports override this
  // default to keep CSV import and Parquet writing within their own limits.
  queryThreads() {
    this.pressure();
    return cores >= 9 && this.budget >= 384 * MB ? 3 : Math.min(2, cores);
  }

  private drain() {
    // Never interrupt an admitted query when available memory drops.
    while (this.queue.length && this.reserved + this.queue[0].bytes <= this.budget)
      this.queue.shift()!.admit();
  }

  async reserve(limit: 128 | 256, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    this.pressure();
    const bytes = limit * MB;
    if (this.queue.length >= 16) throw queueFull();
    if (!this.queue.length && this.reserved + bytes <= this.budget) {
      this.reserved += bytes;
    } else await new Promise<void>((resolve, reject) => {
      const request = { bytes, admit: () => {
        cleanup();
        this.reserved += bytes;
        resolve();
      } };
      const cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
      };
      const cancel = () => {
        cleanup();
        const index = this.queue.indexOf(request);
        if (index !== -1) this.queue.splice(index, 1);
        reject(signal?.reason ?? queueFull());
        this.drain();
      };
      const timeout = setTimeout(cancel, 15_000);
      signal?.addEventListener("abort", cancel, { once: true });
      this.queue.push(request);
    });
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.reserved -= bytes;
      this.pressure();
      this.drain();
    };
  }
}

function queueFull() {
  return Object.assign(new Error("Все ресурсы DuckDB заняты. Повторите запрос позже."), { statusCode: 429 });
}

export const projectMemory = new MemoryBudget();

export async function openDuckDB(
  limit: 128 | 256,
  signal: AbortSignal | undefined,
  options: Record<string, string>,
) {
  const release = await projectMemory.reserve(limit, signal);
  let instance: DuckDBInstance | undefined;
  function close() {
    try { instance?.closeSync(); }
    finally { instance = undefined; release(); }
  }
  try {
    signal?.throwIfAborted();
    const { DuckDBInstance } = await import("@duckdb/node-api");
    signal?.throwIfAborted();
    instance = await DuckDBInstance.create(":memory:", {
      threads: String(projectMemory.queryThreads()),
      ...options,
      memory_limit: limit + "MB",
    });
    signal?.throwIfAborted();
    return { instance, close };
  } catch (error) {
    close();
    throw error;
  }
}
