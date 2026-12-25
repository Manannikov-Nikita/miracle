import { subagentStartTimeout } from "./subagent-start.js";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  agentWorkKey,
  type AgentWorkTarget,
  type AgentWorkWorker,
} from "../../shared/agent-work.js";
import { problem, type ProjectStore } from "../project-store.js";
import type { AgentProcess } from "./adapter.js";
import type { BoardWorkerScope } from "./entity-work.js";
import type { ActiveAgent } from "./manager.js";

const entityIds = z.array(z.string().min(1).max(200)).max(100).default([]);
export const notebookTaskInput = z.strictObject({
  mutationId: z.uuid(),
  name: z.string().trim().min(1).max(80),
  task: z.string().trim().min(1).max(4000),
  connectionId: z.uuid(),
  path: z.string().min(1).max(4096).endsWith(".ipynb"),
  cellIds: z.array(z.string().min(1).max(200)).min(1).max(100),
  proposalOnly: z.boolean().optional(),
});
const assignment = z
  .object({
    id: z.uuid(),
    mutationId: z.uuid(),
    name: z.string().trim().min(1).max(80),
    task: z.string().trim().min(1).max(4000),
    nodeIds: entityIds,
    edgeIds: entityIds,
    proposalOnly: z.boolean().optional(),
  })
  .strict()
  .refine(
    ({ nodeIds, edgeIds }) => nodeIds.length + edgeIds.length > 0,
    "Укажите область работы",
  );
export const reviewInput = z.strictObject({
  mutationId: z.uuid(),
  name: z.string().trim().min(1).max(80),
  task: z.string().trim().min(1).max(4000),
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("result"), id: z.uuid() }),
    z.strictObject({ kind: z.literal("board"), id: z.uuid() }),
    z.strictObject({
      kind: z.literal("notebook"),
      connectionId: z.uuid(),
      path: z.string().min(1).max(4096).endsWith(".ipynb"),
    }),
  ]),
});
const statusInput = z
  .object({
    taskId: z.uuid().optional(),
    waitMs: z.number().int().min(0).max(10_000).default(0),
  })
  .strict();
const cancelInput = z.object({ taskId: z.uuid() }).strict();

const maxRunning = 2;
const maxTasks = 16;
const workerTimeout = 180_000;
const summaryLimit = 800;
const selectionBudget = 8_000;

function summaryTail(text: string, limit: number) {
  const tail = text.slice(-limit);
  return /^[\uDC00-\uDFFF]/u.test(tail) ? tail.slice(1) : tail;
}
type Status =
  | "queued"
  | "running"
  | "waiting"
  | "stopping"
  | "completed"
  | "failed"
  | "cancelled";
type Outcome = Extract<Status, "completed" | "failed" | "cancelled">;

export function workerIdentity({
  id,
  name,
  color,
}: BoardWorkerScope): AgentWorkWorker {
  return { id, name, color };
}

interface Task {
  active: ActiveAgent;
  scope: BoardWorkerScope;
  signature: string;
  instruction: string;
  targets: AgentWorkTarget[];
  keys: string[];
  status: Status;
  summary?: string;
  completion: Promise<void>;
  resolve: () => void;
  calls: Set<Promise<unknown>>;
  stop?: Promise<void>;
  startTimer?: ReturnType<typeof setTimeout>;
}

const pending = (task: Task) =>
  task.status === "queued" ||
  task.status === "stopping" ||
  task.status === "running" ||
  task.status === "waiting";

// Shared by every chat in the same project. Never share locks or workers
// across stores, and leave the parent CLI free to accept user input.
type WorkerPool = { running: Set<Task>; owners: Set<BoardWorkers> };
const pools = new WeakMap<ProjectStore, WorkerPool>();

export class BoardWorkers {
  private readonly pool: WorkerPool;
  private readonly tasks = new Map<string, Task>();
  private readonly requests = new Map<string, Task>();
  private readonly changes = new Set<(task: Task) => void>();
  private closing = false;

  constructor(
    private readonly store: ProjectStore,
    private readonly root: ActiveAgent,
    private readonly launch: (
      active: ActiveAgent,
      instruction: string,
      onReady: () => void,
    ) => AgentProcess,
    private readonly revoke: (active: ActiveAgent) => void,
  ) {
    this.pool = pools.get(store) ?? { running: new Set<Task>(), owners: new Set<BoardWorkers>() };
    pools.set(store, this.pool);
    this.pool.owners.add(this);
    store.events.on("event", this.onEvent);
    store.events.on("notebook.activityEnded", this.onNotebookActivityEnded);
  }

  private readonly onNotebookActivityEnded = () => {
    if ([...this.tasks.values()].some(task => task.scope.notebook && task.status === "queued"))
      this.pump();
  };

  private readonly onEvent = ({ type }: { type: string }) => {
    if (type === "agent.work") this.pump();
  };

  private result(task: Task, summaryLimitForList = summaryLimit) {
    return {
      ...workerIdentity(task.scope),
      ...(task.scope.review
        ? { review: task.scope.review.kind }
        : task.scope.notebook ? { notebook: true } : { boardId: task.scope.boardId }),
      status: task.status,
      ...(task.scope.proposalOnly
        ? {
            proposalOnly: true,
            next: task.scope.notebook
              ? "Review proposals, read the current cells and apply approved edits yourself with jupyter_edit_cell."
              : "After all proposals finish, review them, claim the requested IDs, read fresh content and save approved changes yourself in one board_patch. Verify the saved items.",
          }
        : !task.scope.review && {
            confirmedEdits: task.active.confirmedEdits ?? 0,
          }),
      ...(task.summary
        ? {
            summary:
              task.status === "completed"
                ? summaryTail(task.summary, summaryLimitForList)
                : task.summary.slice(0, summaryLimitForList),
          }
        : {}),
    };
  }

  private notify(task: Task, status: Status, summary?: string) {
    task.status = status;
    task.summary = summary;
    const worker = workerIdentity(task.scope);
    this.store.message(
      this.root.turn.chatId,
      this.root.turn.id,
      "action",
      worker.name,
      {
        worker,
        subagent: {
          id: worker.id,
          name: worker.name,
          status:
            status === "queued"
              ? "pending"
              : status === "stopping"
                ? "cancelled"
                : status,
          ...(summary ? { message: summary } : {}),
        },
      },
    );
    for (const change of this.changes) change(task);
  }

  start(input: unknown) {
    return this.enqueue(assignment.parse(input));
  }

  notebook(input: unknown) {
    const request = notebookTaskInput.parse(input);
    return this.enqueue({
      ...request,
      cellIds: [...new Set(request.cellIds)].sort(),
    });
  }

  review(input: unknown) {
    return this.enqueue(reviewInput.parse(input));
  }

  private enqueue(
    parsed: z.infer<typeof assignment> | z.infer<typeof reviewInput> | z.infer<typeof notebookTaskInput>,
  ) {
    if (this.root.economical) throw problem(409, "В экономном режиме помощники отключены.");
    const review = "target" in parsed ? parsed.target : undefined;
    const boardId = "id" in parsed ? parsed.id : undefined;
    const notebook = "cellIds" in parsed ? Object.freeze({
      connectionId: parsed.connectionId, path: parsed.path, cellIds: Object.freeze(parsed.cellIds),
    }) : undefined;
    const nodeIds =
      "nodeIds" in parsed ? [...new Set(parsed.nodeIds)].sort() : [];
    const edgeIds =
      "edgeIds" in parsed ? [...new Set(parsed.edgeIds)].sort() : [];
    if (Buffer.byteLength(JSON.stringify(notebook?.cellIds ?? [nodeIds, edgeIds])) > selectionBudget)
      throw problem(
        400,
        "Список назначенных объектов слишком длинный",
        "BOARD_TASK_SCOPE_LIMIT",
      );
    const signature = JSON.stringify({
      ...parsed, nodeIds, edgeIds,
      proposalOnly: "proposalOnly" in parsed && parsed.proposalOnly === true,
    });
    const previous = this.requests.get(parsed.mutationId);
    if (previous) {
      if (previous.signature !== signature)
        throw problem(
          409,
          "Идентификатор делегирования уже использован",
          "MUTATION_CONFLICT",
        );
      return this.result(previous);
    }
    if (this.tasks.size >= maxTasks)
      throw problem(
        409,
        "Лимит задач исполнителей на этот ход исчерпан",
        "BOARD_TASK_LIMIT",
      );
    const targets: AgentWorkTarget[] = notebook
      ? notebook.cellIds.map(id => ({
          kind: "notebook-cell", connectionId: notebook.connectionId, path: notebook.path, id,
        }))
      : boardId === undefined
        ? []
        : [
            ...nodeIds.map((id) => ({
              kind: "board-node" as const,
              id,
              boardId,
            })),
            ...edgeIds.map((id) => ({
              kind: "board-edge" as const,
              id,
              boardId,
            })),
          ];
    const expanded = this.store.work.reservationTargets(targets);
    const scope: BoardWorkerScope = Object.freeze({
      id: randomUUID(),
      name: parsed.name,
      color: this.tasks.size,
      boardId,
      notebook,
      ...(review && { review: Object.freeze(review) }),
      ...("proposalOnly" in parsed &&
        parsed.proposalOnly && { proposalOnly: true }),
      nodeIds: Object.freeze(nodeIds),
      edgeIds: Object.freeze([
        ...new Set([
          ...edgeIds,
          ...expanded.flatMap((target) =>
            target.kind === "board-edge" ? [target.id] : [],
          ),
        ]),
      ]),
    });
    let resolve!: () => void;
    const completion = new Promise<void>((done) => {
      resolve = done;
    });
    const parent = this.root;
    const active: ActiveAgent = {
      turn: parent.turn,
      get colorContext() { return parent.colorContext; },
      rootMessageId: parent.rootMessageId,
      worker: scope,
      token: randomBytes(32).toString("base64url"),
      completion,
      cancelled: false,
      approvals: new Map(),
      questions: new Map(),
      steers: new Map(),
      runIds: new Set(),
      images: [],
      buffer: "",
    };
    const task: Task = {
      active,
      scope,
      signature,
      instruction: parsed.task,
      targets: scope.proposalOnly ? [] : notebook ? targets : expanded,
      keys: scope.proposalOnly ? [] : expanded.map(agentWorkKey),
      status: "queued",
      completion,
      resolve,
      calls: new Set(),
    };
    this.tasks.set(scope.id, task);
    this.requests.set(parsed.mutationId, task);
    task.startTimer = setTimeout(() => {
      void this.stopTask(task, "failed", "Истекло время ожидания запуска исполнителя в очереди");
    }, workerTimeout);
    this.notify(task, "queued");
    this.pump();
    return this.result(task);
  }

  private task(id: string) {
    const found = this.tasks.get(id);
    if (!found)
      throw problem(
        404,
        "Задача исполнителя не найдена",
        "BOARD_TASK_NOT_FOUND",
      );
    return found;
  }

  private async wait(waitMs: number, forTask?: Task) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.changes.delete(changed);
        resolve();
      };
      const changed = (task: Task) => {
        if (!forTask || task === forTask) done();
      };
      const timer = setTimeout(done, waitMs);
      this.changes.add(changed);
    });
  }

  async status(input: unknown) {
    const { taskId, waitMs } = statusInput.parse(input);
    if (!taskId) {
      if (waitMs && [...this.tasks.values()].some(pending))
        await this.wait(waitMs);
      return {
        tasks: [...this.tasks.values()].map((task) => this.result(task, 320)),
      };
    }
    const task = this.task(taskId);
    if (waitMs && pending(task)) await this.wait(waitMs, task);
    return this.result(task);
  }

  async cancel(input: unknown) {
    const task = this.task(cancelInput.parse(input).taskId);
    await this.stopTask(task, "cancelled", "Задача отменена");
    return this.result(task);
  }

  activeAgents() {
    return [...this.tasks.values()]
      .filter(({ status }) => status === "running" || status === "waiting")
      .map(({ active }) => active);
  }

  owns(active: ActiveAgent) {
    return Boolean(
      active.worker && this.tasks.get(active.worker.id)?.active === active,
    );
  }

  async track<T>(active: ActiveAgent, run: () => T | Promise<T>): Promise<T> {
    const task = this.task(active.worker!.id);
    const call = Promise.resolve().then(run);
    task.calls.add(call);
    try {
      return await call;
    } finally {
      task.calls.delete(call);
    }
  }

  interactionChanged(active: ActiveAgent) {
    const task = this.task(active.worker!.id);
    const status =
      active.questions.size || active.approvals.size ? "waiting" : "running";
    if (
      (task.status === "running" || task.status === "waiting") &&
      task.status !== status
    )
      this.notify(task, status);
  }

  private pump() {
    if (this.closing || this.root.cancelled || this.root.ending) return;
    if (this.pool.running.size >= maxRunning) return;
    // The parent and its helpers share access. Competing assignments (including
    // shared edges or cell aliases) still wait for the active helper to finish.
    const blocked = new Set(
      this.store.work
        .snapshot()
        .locks.filter(lock => lock.worker || lock.turnId !== this.root.turn.id || lock.chatId !== this.root.turn.chatId)
        .map(({ target }) => agentWorkKey(target)),
    );
    for (const task of this.tasks.values()) {
      if (this.pool.running.size >= maxRunning) break;
      if (task.status !== "queued") continue;
      if (task.keys.some((key) => blocked.has(key))) {
        for (const key of task.keys) blocked.add(key);
        continue;
      }
      const { active, scope } = task;
      try {
        if (task.targets.length)
          this.store.work.runAs(
            {
              turnId: this.root.turn.id,
              chatId: this.root.turn.chatId,
              worker: scope,
              isActive: () =>
                !this.closing && !this.root.cancelled && !this.root.ending,
            },
            () => this.store.work.begin(task.targets),
          );
        this.pool.running.add(task);
        this.notify(task, "running");
        clearTimeout(task.startTimer);
        task.startTimer = setTimeout(() => {
          void this.stopTask(task, "failed", "Исполнитель не запустился за 60 секунд");
        }, subagentStartTimeout);
        active.process = this.launch(active, task.instruction, () => clearTimeout(task.startTimer));
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "ENTITY_AGENT_LOCKED" || code === "NOTEBOOK_WRITE_PENDING") {
          for (const key of task.keys) blocked.add(key);
          continue;
        }
        this.settle(task, "failed", this.errorText(task, error));
        continue;
      }
      for (const key of task.keys) blocked.add(key);
      const timer = setTimeout(() => {
        void this.stopTask(
          task,
          "failed",
          "Исполнитель превысил лимит времени",
        );
      }, workerTimeout);
      void active.process.completion
        .then(
          () => this.complete(task, "completed", active.buffer.trim()),
          (error) => this.complete(task, "failed", this.errorText(task, error)),
        )
        .finally(() => clearTimeout(timer));
    }
  }

  private errorText(task: Task, error: unknown) {
    const message =
      error instanceof Error ? error.message : "Ошибка исполнителя";
    return message
      .replaceAll(task.active.token, "[redacted]")
      .slice(0, summaryLimit);
  }

  private complete(task: Task, outcome: Outcome, summary: string) {
    if (task.stop) return;
    task.active.ending = true;
    task.stop = Promise.resolve().then(async () => {
      this.revoke(task.active);
      await Promise.allSettled(task.calls);
      this.settle(task, outcome, summary);
    });
    return task.stop;
  }

  private stopTask(
    task: Task,
    outcome: Outcome,
    summary: string,
  ): Promise<void> {
    if (task.stop) return task.stop;
    if (!pending(task)) return task.completion;
    task.active.cancelled = true;
    if (task.status === "queued") {
      this.settle(task, outcome, summary);
      return task.completion;
    }
    clearTimeout(task.startTimer);
    this.notify(task, "stopping");
    task.stop = Promise.resolve().then(async () => {
      this.revoke(task.active);
      if (task.active.process)
        await Promise.allSettled([
          task.active.process.cancel(),
          task.active.process.completion,
        ]);
      await Promise.allSettled(task.calls);
      this.settle(task, outcome, summary);
    });
    return task.stop;
  }

  private settle(task: Task, outcome: Outcome, summary: string) {
    clearTimeout(task.startTimer);
    this.pool.running.delete(task);
    task.active.token = "";
    this.store.work.releaseOwner(task.scope.id);
    this.notify(task, outcome, summary.slice(0, summaryLimit) || undefined);
    task.active.buffer = "";
    task.resolve();
    // Read-only tasks release no entity locks, hence there may be no agent.work event.
    queueMicrotask(() => {
      // Give waiting chats priority over another assignment from this chat.
      for (const owner of this.pool.owners) if (owner !== this) owner.pump();
      this.pump();
    });
  }

  hasPending() {
    return [...this.tasks.values()].some(pending);
  }

  async stopAll() {
    this.closing = true;
    this.pool.owners.delete(this);
    this.store.events.off("event", this.onEvent);
    this.store.events.off("notebook.activityEnded", this.onNotebookActivityEnded);
    await Promise.all(
      [...this.tasks.values()].map((task) =>
        this.stopTask(task, "cancelled", "Родительская задача завершена"),
      ),
    );
  }
}

export function appendWorkerSummary(
  active: ActiveAgent,
  text: string,
  messageStart = false,
) {
  active.buffer = summaryTail(
    messageStart ? text : active.buffer + text.slice(-summaryLimit),
    summaryLimit,
  );
}
