import { isMarkdownFile } from "../../shared/markdown-result.js";
import { syncMarkdownResultRefs, moveMarkdownResultRefs } from "../markdown-result-refs.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { notebookCellLockId } from "../../shared/notebook-cells.js";
import { NotebookExecution, type NotebookResource } from "./notebook-execution.js";
import type { ProjectStore } from "../project-store.js";
import {
  projectEntryWorkMatcher,
  projectFileWorkPath,
  readProjectFile,
} from "../project-files.js";
import {
  agentWorkKey,
  type AgentEntityWork,
  type AgentWorkSnapshot,
  type AgentWorkTarget,
  type AgentWorkWorker,
  type NotebookCellTarget,
} from "../../shared/agent-work.js";
import type { BoardDocument } from "../../shared/types.js";

const boardPart = z.strictObject({
  kind: z.enum(["board-node", "board-edge", "board-slide"]),
  boardId: z.uuid(),
  id: z.string().min(1).max(200),
});
const targetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("notebook"),
    connectionId: z.uuid(),
    id: z.string().min(1).max(4096).endsWith(".ipynb"),
  }),
  z.strictObject({
    kind: z.literal("notebook-cell"),
    connectionId: z.uuid(),
    path: z.string().min(1).max(4096).endsWith(".ipynb"),
    id: z.string().min(1).max(200),
  }),
  z
    .object({ kind: z.enum(["editor", "query", "board"]), id: z.uuid() })
    .strict(),
  z
    .object({ kind: z.literal("file"), id: z.string().min(1).max(4096) })
    .strict(),
  boardPart,
]);
export const entityWorkInput = z
  .object({
    entities: z.array(targetSchema).min(1).max(100),
    response: z
      .enum(["compact", "locks"])
      .optional()
      .describe(
        "Board claims default to counts. Use locks for individual lock details when they fit. Read the board for its editable revision.",
      ),
  })
  .strict();
export const boardWorkInput = entityWorkInput.extend({
  entities: z.array(z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("board"), id: z.uuid() }),
    boardPart,
  ])).min(1).max(100),
});
export interface AgentWorkActor {
  turnId: string;
  chatId: string;
  isActive: () => boolean;
  worker?: BoardWorkerScope;
}
export type BoardWorkerScope = Readonly<
  AgentWorkWorker & {
    boardId?: string;
    proposalOnly?: boolean;
    review?: Readonly<
      | { kind: "result" | "board"; id: string }
      | { kind: "notebook"; connectionId: string; path: string }
    >;
    nodeIds: readonly string[];
    edgeIds: readonly string[];
  }
>;
type HeldWork = AgentEntityWork & { roots?: string[] };
const failure = (statusCode: number, message: string, code: string) =>
  Object.assign(new Error(message), { statusCode, code });
const owner = (work: Pick<AgentEntityWork, "turnId" | "worker">) =>
  work.worker?.id ?? work.turnId;
const isNotebookTarget = (target: AgentWorkTarget): target is Extract<AgentWorkTarget, { connectionId: string }> =>
  "connectionId" in target;
const notebookPath = (target: Extract<AgentWorkTarget, { connectionId: string }>) =>
  target.kind === "notebook" ? target.id : target.path;

function locked(target: AgentWorkTarget, message = "Агент работает с этим объектом. Дождитесь завершения работы"): never {
  throw Object.assign(
    failure(423, message, "ENTITY_AGENT_LOCKED"),
    { target },
  );
}

/** Ownership is server supplied, never accepted from a browser request body. */
export class EntityWork {
  private readonly actor = new AsyncLocalStorage<AgentWorkActor>();
  constructor(private readonly store: ProjectStore) {}
  runAs<T>(actor: AgentWorkActor, run: () => T): T {
    return this.actor.run(actor, run);
  }
  assertActor() {
    const actor = this.actor.getStore();
    if (actor && !actor.isActive())
      throw failure(401, "Задача агента уже завершена", "AGENT_TASK_ENDED");
    return actor;
  }
  private held(): HeldWork[] {
    const row = this.store.db.query(
      "SELECT payload FROM project_events WHERE type='agent.work' ORDER BY id DESC LIMIT 1",
    ).rows[0];
    return row ? JSON.parse(row.payload).locks : [];
  }
  // The same Jupyter Contents API can be open in several browser windows.
  private readonly notebookServers = new Map<string, string>();
  private readonly pendingNotebookWrites = new Set<string>();
  private cachedNotebookClaims?: { revision: number; claims: (NotebookResource & { owner: string })[] };
  private readonly executions = new NotebookExecution(
    () => this.notebookClaims(),
    (notebook) => this.pendingNotebookWrites.has(notebook),
  );
  private notebookWriteKey(id: string, path: string) {
    return JSON.stringify([this.notebookServers.get(id), path]);
  }
  private notebookResource(target: Extract<AgentWorkTarget, { connectionId: string }>) {
    return {
      notebook: this.notebookWriteKey(target.connectionId, notebookPath(target)),
      cell: target.kind === "notebook-cell" ? notebookCellLockId(target.id) : undefined,
    };
  }
  private notebookClaims() {
    // Board reservations can contain hundreds of nodes. Rebuild the notebook
    // projection only when the persisted lock set changes, once per physical target.
    const revision = this.store.db.query(
      "SELECT id FROM project_events WHERE type='agent.work' ORDER BY id DESC LIMIT 1",
    ).rows[0]?.id ?? 0;
    if (this.cachedNotebookClaims && this.cachedNotebookClaims.revision === revision) return this.cachedNotebookClaims.claims;
    const claims = new Map<string, NotebookResource & { owner: string }>();
    for (const lock of this.held()) {
      if (!isNotebookTarget(lock.target) || !this.notebookServers.has(lock.target.connectionId)) continue;
      const claim = { ...this.notebookResource(lock.target), owner: owner(lock) };
      claims.set(JSON.stringify([claim.notebook, claim.cell, claim.owner]), claim);
    }
    this.cachedNotebookClaims = { revision, claims: [...claims.values()] };
    return this.cachedNotebookClaims.claims;
  }
  private duringNotebookJob<T>(
    targets: Extract<AgentWorkTarget, { connectionId: string }>[],
    kernelKey: string | undefined, signal: AbortSignal | undefined,
    run: (signal: AbortSignal) => Promise<T>,
  ) {
    const actor = this.assertActor();
    for (const target of targets)
      if (!this.notebookServers.has(target.connectionId))
        throw failure(404, "Подключитесь к Jupyter заново.", "ENTITY_NOT_FOUND");
    this.ensureScope(targets, actor);
    return this.executions.during({
      targets: targets.map((target) => this.notebookResource(target)),
      connections: targets.map((target) => target.connectionId),
      kernel: kernelKey && JSON.stringify([this.notebookServers.get(targets[0].connectionId), kernelKey]),
      owner: actor && owner(actor),
      turnId: actor?.turnId,
      active: actor?.isActive,
    }, signal, run);
  }
  duringNotebookExecution<T>(
    connectionId: string, path: string, cellId: string | undefined, kernelKey: string,
    signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>,
  ) {
    return this.duringNotebookJob(
      [cellId === undefined ? { kind: "notebook", connectionId, id: path }
        : { kind: "notebook-cell", connectionId, path, id: cellId }],
      kernelKey, signal, run,
    );
  }
  // Remote writes cannot share the SQLite transaction used to acquire a lock.
  // Prevent a new claim between issuing the remote PUT/PATCH and receiving its reply.
  async duringNotebookWrite<T>(connectionId: string, paths: string[], write: () => Promise<T>) {
    const keys = paths.map((path) => this.notebookWriteKey(connectionId, path));
    for (const key of keys) this.pendingNotebookWrites.add(key);
    try { return await write(); }
    finally {
      for (const key of keys) this.pendingNotebookWrites.delete(key);
      this.executions.changed();
    }
  }
  notebookConnections(id: string) {
    const server = this.notebookServers.get(id);
    return [...this.notebookServers]
      .filter(([, key]) => key === server)
      .map(([id]) => id);
  }
  registerNotebookConnection(id: string, server: string) {
    this.notebookServers.set(id, server);
    const peer = this.notebookConnections(id).find((alias) => alias !== id);
    if (!peer) return;
    this.store.atomic(() => {
      const locks = this.held();
      const aliases = locks.flatMap((lock) =>
        isNotebookTarget(lock.target) && lock.target.connectionId === peer
          ? [{ ...lock, target: { ...lock.target, connectionId: id } }]
          : [],
      );
      if (aliases.length)
        this.store.publish("agent.work", undefined, {
          locks: [...locks, ...aliases],
        });
    });
  }
  snapshot(): AgentWorkSnapshot {
    return {
      revision: this.store.eventCursor(),
      locks: this.held().map(({ roots: _, ...lock }) => lock),
    };
  }
  private boardDocument(id: string): BoardDocument | undefined {
    return this.store.db.query("SELECT document FROM boards WHERE id=?1", [id])
      .rows[0]?.document;
  }
  private canonical(target: AgentWorkTarget): AgentWorkTarget {
    return target.kind === "file"
      ? { ...target, id: projectFileWorkPath(this.store.context, target.id) }
      : target;
  }
  private ensureScope(targets: AgentWorkTarget[], actor?: AgentWorkActor) {
    const worker = actor?.worker;
    if (
      worker &&
      targets.some(
        (target) =>
          !!worker.review ||
          !("boardId" in target) ||
          target.boardId !== worker.boardId ||
          !(
            (target.kind === "board-node" &&
              worker.nodeIds.includes(target.id)) ||
            (target.kind === "board-edge" && worker.edgeIds.includes(target.id))
          ),
      )
    )
      throw failure(
        403,
        "Объект вне назначенной области работы",
        "AGENT_WORK_SCOPE",
      );
  }
  boardReservation(targets: AgentWorkTarget[]): AgentWorkTarget[] {
    const documents = new Map<string, BoardDocument | undefined>();
    const expanded = targets.flatMap((target) =>
      this.expand(target, true, true, documents),
    );
    return [
      ...new Map(
        expanded.map((target) => [agentWorkKey(target), target]),
      ).values(),
    ];
  }
  private expand(
    target: AgentWorkTarget,
    validate: boolean,
    incidents: boolean,
    documents?: Map<string, BoardDocument | undefined>,
  ): AgentWorkTarget[] {
    const result = new Map<string, AgentWorkTarget>();
    const add = (item: AgentWorkTarget) => result.set(agentWorkKey(item), item);
    target = this.canonical(target);
    add(target);
    if (isNotebookTarget(target)) {
      const connections = this.notebookConnections(target.connectionId);
      if (validate && !connections.length)
        throw failure(
          404,
          "Подключитесь к Jupyter заново.",
          "ENTITY_NOT_FOUND",
        );
      for (const connectionId of connections) add({ ...target, connectionId });
    } else if (target.kind === "editor" || target.kind === "query") {
      const editors = this.store.editors();
      const editor =
        target.kind === "editor"
          ? editors.find((item) => item.id === target.id)
          : undefined;
      const queryId = target.kind === "query" ? target.id : editor?.queryId;
      if (validate && target.kind === "editor" && !editor)
        throw failure(404, "Документ редактора не найден", "ENTITY_NOT_FOUND");
      if (queryId) {
        if (
          validate &&
          target.kind === "query" &&
          !this.store.db.query("SELECT id FROM queries WHERE id=?1", [queryId])
            .rowCount
        )
          throw failure(404, "Запрос не найден", "ENTITY_NOT_FOUND");
        add({ kind: "query", id: queryId });
        for (const item of editors)
          if (item.queryId === queryId) add({ kind: "editor", id: item.id });
      }
    } else if (target.kind === "board" || "boardId" in target) {
      const boardId = "boardId" in target ? target.boardId : target.id;
      let document: BoardDocument | undefined;
      if (validate || (target.kind === "board-node" && incidents)) {
        if (documents?.has(boardId)) document = documents.get(boardId);
        else {
          document = this.boardDocument(boardId);
          documents?.set(boardId, document);
        }
      }
      if (
        validate &&
        (!document ||
          (target.kind === "board-node" &&
            !document.nodes.some((n) => n.id === target.id)) ||
          (target.kind === "board-edge" &&
            !document.edges.some((e) => e.id === target.id)) ||
          (target.kind === "board-slide" &&
            !document.slides?.some((slide) => slide.id === target.id)))
      )
        throw failure(404, "Объект доски не найден", "ENTITY_NOT_FOUND");
      if (target.kind === "board-node" && incidents)
        for (const edge of document?.edges || [])
          if (edge.source === target.id || edge.target === target.id)
            add({ kind: "board-edge", boardId, id: edge.id });
    }
    return [...result.values()];
  }
  private ensureAvailable(
    targets: AgentWorkTarget[],
    held: HeldWork[],
    actor?: AgentWorkActor,
  ) {
    const keys = new Set(targets.map(agentWorkKey));
    const notebooks = targets.filter(isNotebookTarget);
    const lock = held.find(
      (item) => {
        if (actor && owner(item) === owner(actor)) return false;
        const heldTarget = item.target;
        return keys.has(agentWorkKey(heldTarget)) || (isNotebookTarget(heldTarget) &&
          notebooks.some((target) => target.connectionId === heldTarget.connectionId &&
            notebookPath(target) === notebookPath(heldTarget) &&
            (target.kind === "notebook" || heldTarget.kind === "notebook")));
      },
    );
    if (lock) locked(lock.target);
  }
  // A notebook PUT carries every cell. Content checks in JupyterService allow
  // the user to save changes to a sibling while the agent holds a cell lock.
  notebookSaveGuards(connectionId: string, path: string): NotebookCellTarget[] {
    const actor = this.assertActor();
    const notebook = this.notebookWriteKey(connectionId, path);
    const otherClaims = this.notebookClaims().filter((claim) =>
      claim.notebook === notebook && (!actor || claim.owner !== owner(actor)));
    const ids = new Set([...this.executions.activeTargets(notebook), ...otherClaims].map((target) => target.cell));
    return [...ids].map((id) => {
      if (id === undefined) locked({ kind: "notebook", connectionId, id: path });
      return { kind: "notebook-cell", connectionId, path, id };
    });
  }
  private acquire(targets: AgentWorkTarget[], validate: boolean) {
    const actor = this.assertActor();
    this.checkNotebookJobs(targets);
    const held = this.held();
    const documents = new Map<string, BoardDocument | undefined>();
    const groups = targets.map((target) => ({
      root: agentWorkKey(this.canonical(target)),
      targets: this.expand(target, validate, Boolean(actor), documents),
    }));
    this.ensureScope(
      groups.flatMap((group) => group.targets),
      actor,
    );
    this.ensureAvailable(
      groups.flatMap((group) => group.targets),
      held,
      actor,
    );
    if (!actor) return this.snapshot();
    let changed = false;
    for (const group of groups)
      for (const target of group.targets) {
        const existing = held.find(
          (item) => agentWorkKey(item.target) === agentWorkKey(target),
        );
        if (existing) {
          if (validate && !existing.roots?.includes(group.root)) {
            existing.roots = [...(existing.roots || []), group.root];
            changed = true;
          }
        } else {
          held.push({
            target,
            turnId: actor.turnId,
            chatId: actor.chatId,
            startedAt: new Date().toISOString(),
            roots: [group.root],
            ...(actor.worker
              ? {
                  worker: {
                    id: actor.worker.id,
                    name: actor.worker.name,
                    color: actor.worker.color,
                  },
                }
              : {}),
          });
          changed = true;
        }
      }
    if (changed) this.store.publish("agent.work", undefined, { locks: held });
    return this.snapshot();
  }
  begin(targets: AgentWorkTarget[]) {
    if (!this.assertActor())
      throw failure(401, "Нужна активная задача агента", "AGENT_TASK_ENDED");
    for (const target of targets)
      if (isNotebookTarget(target) && this.pendingNotebookWrites.has(
        this.notebookWriteKey(target.connectionId, notebookPath(target)),
      )) throw failure(409, "Дождитесь сохранения ноутбука и повторите захват.", "NOTEBOOK_WRITE_PENDING");
    return this.store.atomic(() => this.acquire(targets, true));
  }
  async beginWhenIdle(targets: AgentWorkTarget[], signal?: AbortSignal, validate?: () => Promise<void>, implicit = false) {
    const actor = this.assertActor();
    if (!actor) throw failure(401, "Нужна активная задача агента", "AGENT_TASK_ENDED");
    const notebooks = targets.filter(isNotebookTarget);
    if (!notebooks.length) return this.begin(targets);
    const keyOf = (target: typeof notebooks[number]) => this.notebookWriteKey(target.connectionId, notebookPath(target));
    for (const target of notebooks) {
      const key = keyOf(target);
      // An existing browser save may be changing/deleting the exact cell.
      // An admitted execution instead retains priority until its output is saved.
      if (this.pendingNotebookWrites.has(key) && !this.executions.activeTargets(key).length)
        throw failure(409, "Дождитесь сохранения ноутбука и повторите захват.", "NOTEBOOK_WRITE_PENDING");
    }
    return this.duringNotebookJob(notebooks, undefined, signal, async (lifetime) => {
      if (validate) {
        // A Contents API read can outlive its originating tab or turn. Release
        // this read-only admission immediately on cancellation; it may never acquire a lock afterwards.
        let cancel!: () => void;
        const aborted = new Promise<never>((_, reject) => {
          cancel = () => reject(lifetime.reason);
          lifetime.addEventListener("abort", cancel, { once: true });
        });
        try { await Promise.race([validate(), aborted]); }
        finally { lifetime.removeEventListener("abort", cancel); }
      }
      lifetime.throwIfAborted();
      const target = notebooks[0];
      // Reusing a notebook-level claim must not create persistent child locks.
      if (implicit && target.kind === "notebook-cell" && this.held().some((lock) =>
        owner(lock) === owner(actor) && lock.target.kind === "notebook" &&
        lock.target.connectionId === target.connectionId && lock.target.id === target.path,
      )) return this.snapshot();
      // Any PUT started after admission already guards these targets. A sibling
      // save during remote validation must not invalidate a successfully queued claim.
      return this.store.atomic(() => this.acquire(targets, true));
    });
  }
  claimNotebookMutation(target: Extract<AgentWorkTarget, { connectionId: string }>, signal?: AbortSignal) {
    return this.beginWhenIdle([target], signal, undefined, true);
  }
  /** Called inside the same transaction as the write, including after awaits. */
  write(targets: AgentWorkTarget[], dependencies: AgentWorkTarget[] = []) {
    const actor = this.assertActor();
    this.ensureAvailable(
      dependencies.map((target) => this.canonical(target)),
      this.held(),
      actor,
    );
    return this.acquire(targets, false);
  }
  private checkNotebookJobs(targets: AgentWorkTarget[]) {
    for (const target of targets.filter(isNotebookTarget)) {
      const resource = this.notebookResource(target);
      if (this.executions.activeTargets(resource.notebook).some((other) =>
        !resource.cell || !other.cell || resource.cell === other.cell))
        locked(target, "В ноутбуке идёт работа. Дождитесь её завершения.");
    }
  }
  check(targets: AgentWorkTarget[]) {
    this.checkNotebookJobs(targets);
    this.ensureAvailable(
      targets.flatMap((target) => this.expand(target, false, false)),
      this.held(),
      this.assertActor(),
    );
  }
  checkStagedNotebookCleanup(connectionId: string, path: string) {
    // Cleanup belongs to the runtime and can outlive the agent operation that staged the file.
    this.actor.exit(() => this.check([{ kind: "notebook", connectionId, id: path }]));
  }
  checkProjectFileEntries(paths: string[], descendants: boolean) {
    const actor = this.assertActor();
    const matches = paths.map((path) =>
      projectEntryWorkMatcher(this.store.context, path, descendants),
    );
    const held = this.held();
    this.ensureAvailable(
      held.flatMap(({ target }) =>
        target.kind === "file" && matches.some((match) => match(target.id))
          ? [target]
          : [],
      ),
      held,
      actor,
    );
  }
  // Native agent edits bypass the browser save route. Record result references
  // before releasing a Markdown file, including automatic release at turn end.
  private syncReleasedFiles(before: HeldWork[], remaining: HeldWork[]) {
    const heldFiles = new Set(remaining.flatMap(({target}) => target.kind === "file" ? [target.id] : []));
    for (const {target} of before) {
      if (target.kind !== "file" || !isMarkdownFile(target.id) || heldFiles.has(target.id)) continue;
      heldFiles.add(target.id);
      let file;
      try {
        file = readProjectFile(this.store.context, target.id);
      } catch (error) {
        if ((error as {code?: string}).code === "FILE_NOT_FOUND") moveMarkdownResultRefs(this.store.db, target.id);
        continue;
      }
      syncMarkdownResultRefs(this.store.db, file.path, file.content);
    }
  }
  end(targets: AgentWorkTarget[]) {
    const actor = this.assertActor();
    if (!actor)
      throw failure(401, "Нужна активная задача агента", "AGENT_TASK_ENDED");
    this.ensureScope(targets, actor);
    // Scheduler reservations stay in force for the life of the worker.
    if (actor.worker) return this.snapshot();
    const snapshot = this.store.atomic(() => {
      const keys = new Set(
        targets
          .flatMap((target) => this.expand(target, false, false))
          .map(agentWorkKey),
      );
      const before = this.held();
      const locks = before.flatMap((lock) => {
        if (owner(lock) !== owner(actor)) return [lock];
        const roots = lock.roots?.filter((root) => !keys.has(root));
        return roots?.length ? [{ ...lock, roots }] : [];
      });
      if (JSON.stringify(locks) !== JSON.stringify(before)) {
        this.syncReleasedFiles(before, locks);
        this.store.publish("agent.work", undefined, { locks });
      }
      return this.snapshot();
    });
    this.executions.changed();
    return snapshot;
  }
  releaseNotebookConnection(id: string) {
    this.executions.cancelConnection(id);
    this.notebookServers.delete(id);
    this.store.atomic(() => {
      const before = this.held();
      const locks = before.flatMap((lock) => {
        if (!isNotebookTarget(lock.target)) return [lock];
        if (lock.target.connectionId === id) return [];
        const closedRoot = agentWorkKey({ ...lock.target, connectionId: id });
        if (!lock.roots?.includes(closedRoot)) return [lock];
        const roots = lock.roots.filter((key) => key !== closedRoot);
        return roots.length ? [{ ...lock, roots }] : [];
      });
      if (JSON.stringify(locks) !== JSON.stringify(before))
        this.store.publish("agent.work", undefined, { locks });
    });
    this.executions.changed();
  }
  releaseOwner(ownerId: string) {
    this.executions.cancelOwner(ownerId);
    const snapshot = this.release((lock) => owner(lock) === ownerId);
    this.executions.changed();
    return snapshot;
  }
  releaseTurn(turnId?: string) {
    this.executions.cancelOwner(turnId, true);
    const snapshot = this.release((lock) => !turnId || lock.turnId === turnId);
    this.executions.changed();
    return snapshot;
  }
  private release(matches: (lock: HeldWork) => boolean) {
    return this.store.atomic(() => {
      const before = this.held();
      const locks = before.filter((lock) => !matches(lock));
      if (locks.length !== before.length) {
        this.syncReleasedFiles(before, locks);
        this.store.publish("agent.work", undefined, { locks });
      }
    });
  }
}
