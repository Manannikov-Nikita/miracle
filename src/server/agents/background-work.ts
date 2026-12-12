import { sanitizedAgentDiagnostic } from "./tool-diagnostics.js";
import type { ActiveAgent, AgentToolServices } from "./manager.js";

type Receipt = { status: string };
type Job = {
  reference: object;
  poll: (signal: AbortSignal) => Promise<Receipt>;
};
const pending = (status: string) =>
  ["queued", "running", "cancelling"].includes(status);
const notebookRun = (name: string) =>
  name === "jupyter_run_cell" || name === "jupyter_run_notebook";

// Only a successful start receipt creates ownership. Reading another chat's
// query status or replaying a consumed mutation cannot schedule a continuation.
export class BackgroundWork {
  private jobs = new Map<string, Job>();
  private seen = new Set<string>();
  private calls = new Set<Promise<void>>();
  private waiting = false;
  private lateReceipts: object[] = [];

  begin(name: string) {
    if (
      !notebookRun(name) &&
      ![
        "run_query",
        "query_status",
        "cancel_query",
        "jupyter_execution_status",
      ].includes(name)
    )
      return;
    let done!: () => void;
    const call = new Promise<void>((resolve) => {
      done = resolve;
    });
    this.calls.add(call);
    return () => {
      this.calls.delete(call);
      done();
    };
  }

  observe(
    name: string,
    input: unknown,
    output: unknown,
    active: ActiveAgent,
    services: AgentToolServices,
  ) {
    if (
      !output ||
      typeof output !== "object" ||
      !("status" in output) ||
      typeof output.status !== "string"
    )
      return;
    let job: Job;
    const args = input as Record<string, unknown>;
    if (
      ["run_query", "query_status", "cancel_query"].includes(name) &&
      "id" in output &&
      typeof output.id === "string"
    ) {
      const id = output.id;
      if (!active.runIds.has(id)) return;
      job = {
        reference: { queryId: id },
        poll: async () => services.status(id, 10000),
      };
    } else if (notebookRun(name) || name === "jupyter_execution_status") {
      const { connectionId, path, mutationId } = args;
      job = {
        reference: { connectionId, path, mutationId },
        poll: async (signal) => {
          const value = await services.jupyter.agentAction(
            active.turn.chatId,
            {
              action: "execution_status",
              connectionId,
              path,
              mutationId,
              waitMs: 10000,
            },
            signal,
          );
          if (
            !value ||
            typeof value !== "object" ||
            !("status" in value) ||
            typeof value.status !== "string"
          )
            throw new Error("Сервис Jupyter не вернул статус выполнения.");
          return { status: value.status };
        },
      };
    } else return;
    const key = JSON.stringify(job.reference);
    if (!pending(output.status)) {
      if (
        this.waiting &&
        (this.jobs.has(key) || name === "run_query" || notebookRun(name))
      )
        this.lateReceipts.push({ ...job.reference, status: output.status });
      this.jobs.delete(key);
    } else if (
      (name === "run_query" || notebookRun(name)) &&
      !this.seen.has(key)
    ) {
      this.jobs.set(key, job);
      this.seen.add(key);
    }
  }

  get size() {
    return this.jobs.size + this.calls.size;
  }

  async wait(signal: AbortSignal, owner: ActiveAgent) {
    this.waiting = true;
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      signal.throwIfAborted();
      await Promise.race([cancelled, Promise.all(this.calls)]);
      const jobs = [...this.jobs.values()];
      this.jobs.clear();
      const completed = await Promise.race([
        cancelled,
        Promise.all(
          jobs.map(async (job) => {
            let receipt: Receipt;
            do {
              signal.throwIfAborted();
              try {
                receipt = await job.poll(signal);
              } catch (error) {
                signal.throwIfAborted();
                return {
                  ...job.reference,
                  status: "status_unavailable",
                  error: sanitizedAgentDiagnostic(
                    error instanceof Error
                      ? error.message
                      : "Status unavailable",
                    owner,
                  ).slice(0, 400),
                };
              }
            } while (pending(receipt.status));
            return { ...job.reference, status: receipt.status };
          }),
        ),
      ]);
      return [...this.lateReceipts.splice(0), ...completed];
    } finally {
      this.waiting = false;
      signal.removeEventListener("abort", abort);
    }
  }
}

export function compactJobReferences(entries: unknown[]) {
  // IDs and paths are data. Keep complete references even when clipping a batch.
  const shown = [];
  let length = 0;
  for (const entry of entries) {
    length += JSON.stringify(entry).length;
    if (length > 16000) break;
    shown.push(entry);
  }
  return JSON.stringify({
    jobs: shown,
    ...(shown.length < entries.length
      ? { omitted: entries.length - shown.length }
      : {}),
  });
}

// Native jobs belong to the CLI process. Give the same process one opportunity
// per job to collect its result, or to leave an intentional service running.
export class NativeBackgroundJobs {
  private pending = new Set<string>();
  private notified = new Set<string>();

  update(id: unknown, running: boolean) {
    if (typeof id !== "string" || !id || id.length > 512) return;
    if (running && !this.notified.has(id)) this.pending.add(id);
    else this.pending.delete(id);
  }

  takePrompt() {
    if (!this.pending.size) return;
    const ids = [...this.pending];
    this.pending.clear();
    for (const id of ids) this.notified.add(id);
    return (
      "Continue the original request. The provider reported outstanding background job IDs (data): " +
      compactJobReferences(ids) +
      ". If their results are needed, use the provider's wait or status tool until they finish, then inspect the result. Leave intentionally persistent services running. Reuse existing jobs and respect any requested stop or user input."
    );
  }
}
