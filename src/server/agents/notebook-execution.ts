import { AsyncLocalStorage } from "node:async_hooks";

export interface NotebookResource {
  notebook: string;
  // Absence means the entire notebook. A legacy cell key reserves its position.
  cell?: string;
}

// Contents API keys pair a physical server with a path, independent of the connection alias.
export function inNotebookDirectories(fileScope: string, directories: string[]) {
  return (key: string) => {
    const [scope, path]: [string, string] = JSON.parse(key);
    return scope === fileScope && directories.some((directory) => path === directory || path.startsWith(directory + "/"));
  };
}

interface Claim extends NotebookResource {
  owner: string;
}

interface Job {
  targets: NotebookResource[];
  kernel?: string;
  owner?: string;
  workerId?: string;
  turnId?: string;
  connections: string[];
  active?(): boolean;
  onQueued?(): void;
}

interface Ticket extends Job {
  token: symbol;
  abort: AbortController;
  admit(): void;
  reject(error: Error): void;
}

const overlap = (left: NotebookResource, right: NotebookResource) =>
  left.notebook === right.notebook &&
  (left.cell === undefined || right.cell === undefined || left.cell === right.cell);
const sameTarget = (left: Job, right: Job) =>
  left.targets.some((a) => right.targets.some((b) => overlap(a, b)));
const failure = (message: string, code: string) =>
  Object.assign(new Error(message), { statusCode: 409, code });

/** Admission covers both kernel execution and persistence of that exact result.
 * An admitted claim is a short barrier until EntityWork registers the durable lock. */
export class NotebookExecution {
  private waiting: Ticket[] = [];
  private running = new Set<Ticket>();
  private current = new AsyncLocalStorage<symbol>();

  constructor(
    private claims: () => Claim[],
    private writing: (notebook: string) => boolean,
  ) {}

  async during<T>(job: Job, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    const abort = new AbortController();
    const combined = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
    let ticket!: Ticket;
    const admitted = new Promise<void>((admit, reject) => {
      ticket = { ...job, token: Symbol(), abort, admit, reject };
    });
    const cancel = () => {
      // Running Python or a remote PUT has to finish its cleanup before the
      // next invocation is admitted, even after its caller disconnects.
      const index = this.waiting.indexOf(ticket);
      if (index >= 0) {
        this.waiting.splice(index, 1);
        ticket.reject(combined.reason);
        this.changed();
      }
    };
    combined.addEventListener("abort", cancel, { once: true });
    this.waiting.push(ticket);
    try {
      this.changed();
      await admitted;
      combined.throwIfAborted();
      if (job.active && !job.active())
        throw failure("Задача агента уже завершена.", "AGENT_TASK_ENDED");
      return await this.current.run(ticket.token, run, combined);
    } finally {
      combined.removeEventListener("abort", cancel);
      this.running.delete(ticket);
      this.changed();
    }
  }

  private claimsBlocking(job: Job, claims: Claim[]): Set<string> {
    const owners = new Set<string>();
    for (const claim of claims) {
      if (!job.targets.some((target) => overlap(target, claim))) continue;
      if (claim.owner !== job.owner) owners.add(claim.owner);
    }
    return owners;
  }

  changed() {
    if (!this.waiting.length) return;
    const claims = this.claims();
    const earlier: { job: Job; owners: Set<string>; parked: boolean }[] = [];
    // Detect circular upgrades between durable owners. A task may release its
    // narrower claim and retry, without leaving a partial notebook claim.
    const waits = new Map<string, Set<string>>();
    const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
      if (from === to) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return [...(waits.get(from) ?? [])].some((next) => reaches(next, to, seen));
    };
    for (const ticket of [...this.waiting]) {
      try {
        if (ticket.active && !ticket.active())
          throw failure("Задача агента уже завершена.", "AGENT_TASK_ENDED");
        const owners = this.claimsBlocking(ticket, claims);
        const parked = owners.size > 0;
        let blocked = parked || ticket.targets.some(({ notebook }) => this.writing(notebook)) ||
          [...this.running].some((other) =>
            sameTarget(ticket, other) || (ticket.kernel && ticket.kernel === other.kernel));
        for (const earlierEntry of earlier) {
          const other = earlierEntry.job;
          // The holder must be able to use or upgrade its claim, even with a
          // parked browser run ahead of it. Otherwise neither side could finish.
          if (ticket.owner && earlierEntry.owners.has(ticket.owner)) continue;
          if (!sameTarget(ticket, other) && (!ticket.kernel || ticket.kernel !== other.kernel || earlierEntry.parked)) continue;
          blocked = true;
          for (const owner of earlierEntry.owners) owners.add(owner);
        }
        if (blocked) {
          if (ticket.owner && owners.size) {
            for (const owner of owners)
              if (reaches(owner, ticket.owner))
                throw failure("Освободите удерживаемые ячейки и повторите захват ноутбука.", "NOTEBOOK_CLAIM_DEADLOCK");
            const held = waits.get(ticket.owner) ?? new Set<string>();
            for (const owner of owners) held.add(owner);
            waits.set(ticket.owner, held);
          }
          // A free kernel can start immediately. Only publish a queue entry
          // if admission actually had to wait, and only on the first pass.
          const notify = ticket.onQueued;
          ticket.onQueued = undefined;
          notify?.();
          earlier.push({ job: ticket, owners, parked });
          continue;
        }
        this.running.add(ticket);
        ticket.admit();
      } catch (error) {
        ticket.reject(error as Error);
      }
      this.waiting.splice(this.waiting.indexOf(ticket), 1);
    }
  }

  activeTargets(notebook: string): NotebookResource[] {
    const current = this.current.getStore();
    return [...this.running].flatMap((job) =>
      job.token !== current
        ? job.targets.filter((target) => target.notebook === notebook)
        : []);
  }

  hasJobs(matches: (notebook: string) => boolean) {
    return [...this.running, ...this.waiting].some((job) =>
      job.targets.some((target) => matches(target.notebook)));
  }

  cancelConnection(connectionId: string) {
    this.cancel((job) => job.connections.includes(connectionId), "Подключение Jupyter закрыто.", "NOTEBOOK_DISCONNECTED");
  }
  cancelOwner(ownerId?: string, turn = false) {
    this.cancel((job) => !!job.owner && (!ownerId || (turn ? job.turnId : job.workerId) === ownerId),
      "Задача агента уже завершена.", "AGENT_TASK_ENDED");
  }
  private cancel(matches: (job: Job) => boolean, message: string, code: string) {
    const all = [...this.waiting, ...this.running];
    for (const job of all)
      if (matches(job)) job.abort.abort(failure(message, code));
  }
}
