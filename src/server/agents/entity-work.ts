import { isMarkdownFile } from "../../shared/markdown-result.js";
import { syncMarkdownResultRefs, moveMarkdownResultRefs } from "../markdown-result-refs.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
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
  z
    .object({
      kind: z.enum(["board-node", "board-edge", "board-slide"]),
      boardId: z.uuid(),
      id: z.string().min(1).max(200),
    })
    .strict(),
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
export interface AgentWorkActor {
  turnId: string;
  chatId: string;
  isActive: () => boolean;
  worker?: BoardWorkerScope;
}
export type BoardWorkerScope = Readonly<
  AgentWorkWorker & {
    boardId: string;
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

function locked(target: AgentWorkTarget): never {
  throw Object.assign(
    failure(423, "Агент работает с этим объектом. Дождитесь завершения работы", "ENTITY_AGENT_LOCKED"),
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
  private notebookWriteKey(id: string, path: string) {
    return JSON.stringify([this.notebookServers.get(id), path]);
  }
  // Remote writes cannot share the SQLite transaction used to acquire a lock.
  // Prevent a new claim between issuing the remote PUT/PATCH and receiving its reply.
  async duringNotebookWrite<T>(connectionId: string, paths: string[], write: () => Promise<T>) {
    const keys = paths.map((path) => this.notebookWriteKey(connectionId, path));
    for (const key of keys) this.pendingNotebookWrites.add(key);
    try { return await write(); }
    finally { for (const key of keys) this.pendingNotebookWrites.delete(key); }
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
    const cells: NotebookCellTarget[] = [];
    for (const item of this.held()) {
      const target = item.target;
      if (!isNotebookTarget(target) || target.connectionId !== connectionId ||
          notebookPath(target) !== path || (actor && owner(item) === owner(actor))) continue;
      if (target.kind === "notebook") locked(target);
      cells.push(target);
    }
    return cells;
  }
  private acquire(targets: AgentWorkTarget[], validate: boolean) {
    const actor = this.assertActor();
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
  claimNotebookMutation(target: Extract<AgentWorkTarget, { connectionId: string }>) {
    const actor = this.assertActor();
    // A broad claim already protects every cell. An implicit child lock must
    // not survive release of the notebook after a batch edit or run-all.
    if (target.kind === "notebook-cell" && actor && this.held().some((lock) =>
      owner(lock) === owner(actor) && lock.target.kind === "notebook" &&
      lock.target.connectionId === target.connectionId && lock.target.id === target.path,
    )) return;
    this.begin([target]);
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
  check(targets: AgentWorkTarget[]) {
    this.ensureAvailable(
      targets.flatMap((target) => this.expand(target, false, false)),
      this.held(),
      this.assertActor(),
    );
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
    return this.store.atomic(() => {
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
  }
  releaseNotebookConnection(id: string) {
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
  }
  releaseOwner(ownerId: string) {
    return this.release((lock) => owner(lock) === ownerId);
  }
  releaseTurn(turnId?: string) {
    return this.release((lock) => !turnId || lock.turnId === turnId);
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
