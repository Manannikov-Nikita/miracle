import { AsyncLocalStorage } from "node:async_hooks";
import { problem } from "./project-store.js";

type Status = "preparing" | "queued" | "running" | "completed" | "failed" | "cancelled";
export type BrowserCellProgress = (status: "queued" | "running") => void;
export interface BrowserCellRequest { path: string; cellId: string; mutationId: string }

interface Receipt<T> {
  target?: Pick<BrowserCellRequest, "path" | "cellId">;
  status: Status;
  controller?: AbortController;
  promise?: Promise<T>;
  bytes: number;
}

const cancelled = () => problem(409, "Запуск ячейки отменён.", "NOTEBOOK_EXECUTION_CANCELLED");

// Receipts belong to one browser-owned kernel. A retried HTTP request joins
// the original execution, including the interval after Python returned but before saving.
export class BrowserExecutions<T> {
  private entries = new Map<string, Receipt<T>>();
  private bytes = 0;
  private readonly executing = new AsyncLocalStorage<string>();
  currentId() { return this.executing.getStore(); }

  private reserve() {
    if (this.entries.size < 256) return;
    for (const [id, entry] of this.entries) {
      if (entry.status === "preparing" || entry.status === "queued" || entry.status === "running") continue;
      this.bytes -= entry.bytes;
      this.entries.delete(id);
      return;
    }
    throw problem(429, "Очередь запусков заполнена.");
  }

  status(id: string) {
    const entry = this.entries.get(id);
    if (!entry) throw problem(404, "Запуск не найден.");
    return { status: entry.status };
  }

  cancel(id: string) {
    const entry = this.entries.get(id);
    if (!entry) {
      // The stop request can reach the server before the POST that started it.
      this.reserve();
      this.entries.set(id, { status: "cancelled", bytes: 0 });
      return { cancelled: true };
    }
    if (entry.status === "preparing" || entry.status === "queued") {
      entry.status = "cancelled";
      entry.controller?.abort(cancelled());
    }
    return { cancelled: entry.status === "cancelled" };
  }

  async run(
    request: BrowserCellRequest,
    perform: (signal: AbortSignal, report: BrowserCellProgress) => Promise<T>,
    publish: BrowserCellProgress,
  ): Promise<T> {
    const { mutationId, path, cellId } = request;
    const previous = this.entries.get(mutationId);
    if (previous) {
      if (previous.target && (previous.target.path !== path || previous.target.cellId !== cellId))
        throw problem(409, "mutationId уже использован для другой ячейки.");
      if (previous.status === "cancelled") throw cancelled();
      if (previous.promise) return previous.promise;
      throw problem(409, "Результат запуска больше не хранится в памяти. Обновите ноутбук.", "NOTEBOOK_RECEIPT_EXPIRED");
    }
    this.reserve();
    const controller = new AbortController();
    const entry: Receipt<T> = { target: { path, cellId }, status: "preparing", bytes: 0, controller };
    this.entries.set(mutationId, entry);
    const setStatus = (status: Status) => {
      entry.status = status;
      if (status === "queued" || status === "running") publish(status);
    };
    entry.promise = this.executing.run(mutationId, perform, controller.signal, setStatus).then(result => {
      setStatus("completed");
      entry.bytes = Buffer.byteLength(JSON.stringify(result));
      this.bytes += entry.bytes;
      // Keep lightweight tombstones when output-heavy receipts exceed the per-kernel budget.
      for (const receipt of this.entries.values()) {
        if (this.bytes <= 4 * 1024 * 1024) break;
        if (!receipt.bytes) continue;
        this.bytes -= receipt.bytes;
        receipt.bytes = 0;
        receipt.promise = undefined;
      }
      return result;
    }, error => {
      setStatus(controller.signal.aborted ? "cancelled" : "failed");
      throw error;
    }).finally(() => { entry.controller = undefined; });
    return entry.promise;
  }
}
