import type { FastifyReply } from "fastify";

/** Reading the request body may already close its stream. Only a response
 * closed before it was sent means the caller stopped waiting. */
export function tableRequestSignal(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  if (reply.raw.destroyed) controller.abort();
  else
    reply.raw.once("close", () => {
      if (!reply.raw.writableFinished) controller.abort();
    });
  return controller.signal;
}

const executionMs = 15000;
const issue = (message: string, statusCode: number) =>
  Object.assign(new Error(message), { statusCode });
let active = 0;
const queue: Array<() => void> = [];
async function acquire(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (active < 2) {
    active++;
    return;
  }
  if (queue.length >= 8)
    throw issue(
      "Слишком много таблиц пересчитываются. Повторите через несколько секунд.",
      429,
    );
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const ready = () => {
      cleanup();
      active++;
      resolve();
    };
    const cancel = (reason: unknown) => {
      cleanup();
      const index = queue.indexOf(ready);
      if (index >= 0) queue.splice(index, 1);
      reject(reason);
    };
    const abort = () => cancel(signal?.reason);
    const timer = setTimeout(() => {
      cancel(
        issue("Не удалось дождаться пересчёта таблицы. Повторите запрос.", 429),
      );
    }, executionMs);
    signal?.addEventListener("abort", abort, { once: true });
    queue.push(ready);
  });
}
function release() {
  active--;
  queue.shift()?.();
}

export type TableSlot = { readonly acquired: true };
const held = new WeakSet<TableSlot>();

/** One shared admission point for HTTP, agent and chart work. Resolve the
 * source inside this callback so queued jobs own no decoded SQL rows. */
export async function withTableSlot<T>(
  signal: AbortSignal | undefined,
  fn: (slot: TableSlot) => Promise<T>,
): Promise<T> {
  await acquire(signal);
  const slot = { acquired: true } as const;
  held.add(slot);
  try {
    signal?.throwIfAborted();
    return await fn(slot);
  } finally {
    held.delete(slot);
    release();
  }
}

export function requireTableSlot(slot: TableSlot) {
  if (!held.has(slot)) throw new Error("Table execution slot has expired");
}

export function tableLoad() {
  return { active, queued: queue.length };
}
