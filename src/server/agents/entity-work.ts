import { isMarkdownFile } from "../../shared/markdown-result.js";
import { syncMarkdownResultRefs, moveMarkdownResultRefs } from "../markdown-result-refs.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { AgentFileChanges } from "./file-changes.js";
import { z } from "zod";
import { notebookCellLockId } from "../../shared/notebook-cells.js";
import { inNotebookDirectories, NotebookExecution, type NotebookResource } from "./notebook-execution.js";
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
    notebook?: Readonly<{ connectionId: string; path: string; cellIds: readonly string[] }>;
    proposalOnly?: boolean;
    review?: Readonly<
      | { kind: "result" | "board"; id: string }
      | { kind: "notebook"; connectionId: string; path: string }
    >;
    nodeIds: readonly string[];
    edgeIds: readonly string[];
  }
>;
// One visible reservation per object. Parent roots and a running assignment
// have independent lifetimes, even when both use the same object.
type HeldWork = AgentEntityWork & { roots?: string[] };
const failure = (statusCode: number, message: string, code: string) =>
  Object.assign(new Error(message), { statusCode, code });
type Group = Pick<AgentEntityWork, "chatId" | "turnId">;
const sameGroup = (a: Group, b: Group) => a.chatId === b.chatId && a.turnId === b.turnId;
const owner = ({ chatId, turnId }: Group) => JSON.stringify([chatId, turnId]);
const isNotebookTarget = (target: AgentWorkTarget): target is Extract<AgentWorkTarget, { connectionId: string }> =>
  "connectionId" in target;
const notebookPath = (target: Extract<AgentWorkTarget, { connectionId: string }>) =>
  target.kind === "notebook" ? target.id : target.path;

export class EntityLockedError extends Error {
  readonly statusCode = 423;
  readonly code = "ENTITY_AGENT_LOCKED";
  readonly target: AgentWorkTarget;
  readonly lockedBy: Pick<AgentEntityWork, "chatId" | "chatTitle" | "worker">;
  constructor({ target, chatId, chatTitle, worker }: AgentEntityWork) {
    super(`Объект занят чатом «${chatTitle || chatId}»${worker ? ` (исполнитель «${worker.name}»)` : ""}. Дождитесь окончания работы.`);
    this.target = target;
    this.lockedBy = { chatId, chatTitle, worker };
  }
}

function locked(target: AgentWorkTarget, message = "Агент работает с этим объектом. Дождитесь завершения работы"): never {
  throw Object.assign(
    failure(423, message, "ENTITY_AGENT_LOCKED"),
    { target },
  );
}

/** Ownership is server supplied, never accepted from a browser request body. */
export class EntityWork {
  private readonly actor = new AsyncLocalStorage<AgentWorkActor & { importing?: boolean }>();
  private readonly changes: AgentFileChanges;
  constructor(private readonly store: ProjectStore) {
    this.changes = new AgentFileChanges(store);
  }
  fileChanges() {
    return this.changes.list();
  }
  clearFileChanges(paths: string[]) {
    this.changes.clear(paths);
  }
  beforeWrite(path: string, initial?: string | null) {
    const actor = this.assertActor();
    if (actor && !actor.importing)
      this.changes.begin(actor.turnId, actor.chatId, projectFileWorkPath(this.store.context, path), initial);
  }
  written(path: string, updated?: string | null) {
    const actor = this.assertActor();
    if (actor && !actor.importing)
      this.changes.written(actor.turnId, projectFileWorkPath(this.store.context, path), updated);
  }
  // Reading a file may refresh SQLite from disk. Check existing ownership,
  // but never turn a read or a recovered write into an agent edit.
  importDocument<T>(run: () => T): T {
    const actor = this.assertActor();
    return actor ? this.actor.run({ ...actor, importing: true }, run) : run();
  }
  // The merged board was checked in the same transaction. Projecting it back
  // to its existing path must not promote a block edit to a file reservation.
  stageDocument(id: string, paths: string[]) {
    const actor = this.assertActor();
    const targets = paths.map((id) => ({ kind: "file" as const, id }));
    const binding = paths.length === 1 && this.store.documents?.lookup(paths[0]);
    const board = binding && binding.id === id && binding.kind !== "query";
    if (actor?.worker && (!board || actor.worker.boardId !== id))
      throw failure(403, "Файл вне назначенной области работы", "AGENT_WORK_SCOPE");
    if (board) this.ensureAvailable(targets.map(target => this.canonical(target)), this.held(), actor);
    else if (actor && !actor.importing) this.write(targets);
    else this.check(targets);
  }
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
  private readonly detached = new Map<string, HeldWork[]>();
  private readonly pendingNotebookWrites = new Map<string, number>();
  private readonly changingDirectories = new Map<string, (key: string) => boolean>();
  private cachedNotebookClaims?: { revision: number; claims: (NotebookResource & { owner: string })[] };
  private readonly executions = new NotebookExecution(
    () => this.notebookClaims(),
    (notebook) => this.pendingNotebookWrites.has(notebook),
  );
  private notebookWriteKey(id: string, path: string) {
    return JSON.stringify([this.notebookServers.get(id), path]);
  }
  private checkDirectoryChange(key: string) {
    for (const contains of this.changingDirectories.values())
      if (contains(key))
        throw failure(409, "Дождитесь завершения изменений в папке Jupyter.", "NOTEBOOK_DIRECTORY_BUSY");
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
    onQueued?: () => void,
  ) {
    const actor = this.assertActor();
    for (const target of targets)
      if (!this.notebookServers.has(target.connectionId))
        throw failure(404, "Подключитесь к Jupyter заново.", "ENTITY_NOT_FOUND");
    this.ensureScope(targets, actor);
    const resources = targets.map((target) => this.notebookResource(target));
    for (const { notebook } of resources) this.checkDirectoryChange(notebook);
    return this.executions.during({
      targets: resources,
      connections: targets.map((target) => target.connectionId),
      kernel: kernelKey && JSON.stringify([this.notebookServers.get(targets[0].connectionId), kernelKey]),
      owner: actor && owner(actor),
      workerId: actor?.worker?.id,
      turnId: actor?.turnId,
      active: actor?.isActive,
      onQueued,
    }, signal, run).finally(() => this.notebookActivityEnded());
  }
  // Temporary admissions are not persisted as agent.work events. Wake any
  // pending assignments after kernel cleanup or a remote write has settled.
  private notebookActivityEnded() {
    queueMicrotask(() => this.store.events.emit("notebook.activityEnded"));
  }
  duringNotebookExecution<T>(
    connectionId: string, path: string, cellId: string | undefined, kernelKey: string,
    signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>,
    onQueued?: () => void,
  ) {
    return this.duringNotebookJob(
      [cellId === undefined ? { kind: "notebook", connectionId, id: path }
        : { kind: "notebook-cell", connectionId, path, id: cellId }],
      kernelKey, signal, run, onQueued,
    );
  }
  // Remote writes cannot share the SQLite transaction used to acquire a lock.
  // Prevent a new claim between issuing the remote PUT/PATCH and receiving its reply.
  async duringNotebookWrite<T>(connectionId: string, paths: string[], write: () => Promise<T>) {
    const keys = paths.map((path) => this.notebookWriteKey(connectionId, path));
    for (const key of keys) this.checkDirectoryChange(key);
    for (const key of keys) this.pendingNotebookWrites.set(key, (this.pendingNotebookWrites.get(key) ?? 0) + 1);
    try { return await write(); }
    finally {
      for (const key of keys) {
        const remaining = this.pendingNotebookWrites.get(key)! - 1;
        if (remaining) this.pendingNotebookWrites.set(key, remaining);
        else this.pendingNotebookWrites.delete(key);
      }
      this.executions.changed();
      this.notebookActivityEnded();
    }
  }
  // Reserve the entire subtree and, for a rename, its destination in the same admission.
  async duringNotebookDirectoryChange<T>(connectionId: string, paths: string[], change: () => Promise<T>): Promise<T> {
    const scope = this.notebookServers.get(connectionId);
    if (scope === undefined) throw failure(404, "Подключитесь к Jupyter заново.", "ENTITY_NOT_FOUND");
    this.ensureScope(paths.map(id => ({ kind: "notebook", connectionId, id })), this.assertActor());
    const keys = paths.map(path => this.notebookWriteKey(connectionId, path));
    for (const key of keys) this.checkDirectoryChange(key);
    const contains = inNotebookDirectories(scope, paths);
    const lock = this.held().find(({ target }) =>
      isNotebookTarget(target) && contains(this.notebookResource(target).notebook));
    if (lock) throw new EntityLockedError(lock);
    if (this.executions.hasJobs(contains) || [...this.pendingNotebookWrites.keys(), ...this.changingDirectories.keys()].some(contains))
      throw failure(409, "В папке Jupyter идёт работа. Дождитесь её завершения.", "NOTEBOOK_DIRECTORY_BUSY");
    for (const key of keys) this.changingDirectories.set(key, contains);
    try { return await change(); }
    finally {
      for (const key of keys) this.changingDirectories.delete(key);
      this.notebookActivityEnded();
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
    if (!peer && !this.detached.has(server)) return;
    this.store.atomic(() => {
      const locks = this.held();
      const aliases = (peer ? locks : this.detached.get(server) ?? []).flatMap((lock) =>
        isNotebookTarget(lock.target) && (!peer || lock.target.connectionId === peer)
          ? [{ ...lock, target: { ...lock.target, connectionId: id } }]
          : [],
      );
      this.detached.delete(server);
      if (aliases.length)
        this.store.publish("agent.work", undefined, {
          locks: [...locks, ...aliases],
        });
    });
  }
  snapshot(): AgentWorkSnapshot {
    return this.snapshotOf(this.held());
  }
  private snapshotOf(held: HeldWork[]): AgentWorkSnapshot {
    return {
      revision: this.store.eventCursor(),
      locks: held.map(({ roots: _, ...lock }) => lock),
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
    if (!worker) return;
    const assigned = (target: AgentWorkTarget) => {
      if (worker.review || worker.proposalOnly) return false;
      if (worker.notebook) {
        const { connectionId, path, cellIds } = worker.notebook;
        return target.kind === "notebook-cell" && target.connectionId === connectionId &&
          target.path === path && cellIds.includes(target.id);
      }
      if (!("boardId" in target) || target.boardId !== worker.boardId) return false;
      return (target.kind === "board-node" && worker.nodeIds.includes(target.id)) ||
        (target.kind === "board-edge" && worker.edgeIds.includes(target.id));
    };
    if (!targets.every(assigned))
      throw failure(
        403,
        "Объект вне назначенной области работы",
        "AGENT_WORK_SCOPE",
      );
  }
  reservationTargets(targets: AgentWorkTarget[]): AgentWorkTarget[] {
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
      const editor = target.kind === "editor" ? this.store.db.query(
        "SELECT json_extract(document, '$.queryId') AS queryId FROM editor_documents WHERE id=?1",
        [target.id],
      ).rows[0] : undefined;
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
  // Only whole-document claims acquire file aliases. Child reservations
  // conflict with a whole-document claim, never with unrelated siblings.
  private fileScope(targets: AgentWorkTarget[]): AgentWorkTarget[] {
    const files = new Set<string>();
    const boards = new Set<string>();
    const queries = new Set<string>();
    const result = new Map<string, AgentWorkTarget>();
    const add = (target: AgentWorkTarget) => result.set(agentWorkKey(target), target);
    for (const target of targets) {
      if (target.kind === "file") {
        files.add(target.id);
        const doc = this.store.documents?.lookup(target.id);
        if (doc) (doc.kind === "query" ? queries : boards).add(doc.id);
      } else if (target.kind === "query") queries.add(target.id);
      else if (target.kind === "board") boards.add(target.id);
      else if (target.kind === "notebook") add(target);
    }
    for (const id of boards) add({ kind: "board", id });
    for (const id of queries) {
      add({ kind: "query", id });
      for (const editor of this.store.db.query(
        "SELECT id FROM editor_documents WHERE json_extract(document, '$.queryId')=?1", [id],
      ).rows) add({ kind: "editor", id: editor.id });
    }
    for (const id of [...boards, ...queries]) {
      const path = this.store.documents?.documentPath(id);
      if (path) files.add(projectFileWorkPath(this.store.context, path));
    }
    for (const id of files) add({ kind: "file", id });
    return [...result.values()];
  }
  private matches(targets: AgentWorkTarget[]) {
    const keys = new Set(targets.map(agentWorkKey));
    const boards = new Set(targets.flatMap(target => target.kind === "board" ? [target.id] : []));
    const parts = new Set(targets.flatMap(target => "boardId" in target ? [target.boardId] : []));
    const notebooks = targets.filter(isNotebookTarget);
    const files = targets.filter((target) => target.kind === "file");
    return ({ target: heldTarget }: HeldWork) => {
      if (heldTarget.kind === "board" && parts.has(heldTarget.id)) return true;
      if ("boardId" in heldTarget && boards.has(heldTarget.boardId)) return true;
      if (heldTarget.kind === "file" && files.some((file) =>
        file.id.normalize().toLowerCase() === heldTarget.id.normalize().toLowerCase() &&
        (file.id === heldTarget.id || projectEntryWorkMatcher(this.store.context, file.id, false)(heldTarget.id))
      )) return true;
      return keys.has(agentWorkKey(heldTarget)) || (isNotebookTarget(heldTarget) &&
        notebooks.some((target) => target.connectionId === heldTarget.connectionId &&
          notebookPath(target) === notebookPath(heldTarget) &&
          (target.kind === "notebook" || heldTarget.kind === "notebook")));
    };
  }
  inspect(targets: AgentWorkTarget[]) {
    const actor = this.assertActor();
    this.ensureScope(targets, actor);
    const documents = new Map<string, BoardDocument | undefined>();
    // Notebook holds already exist on each alias. Report only the connection
    // requested, so a second open tab doesn't duplicate each cell.
    const expanded = targets.flatMap(target =>
      isNotebookTarget(target) ? [target] : this.expand(target, false, true, documents));
    const matches = this.matches([...expanded, ...this.fileScope(expanded)]);
    return this.held().filter(matches).map(lock => ({
      target: lock.target, chatId: lock.chatId, chatTitle: lock.chatTitle, worker: lock.worker,
      own: !!actor && sameGroup(lock, actor),
    }));
  }
  private ensureAvailable(targets: AgentWorkTarget[], held: HeldWork[], actor?: AgentWorkActor) {
    const matches = this.matches(targets);
    const lock = held.find(item => (!actor || !sameGroup(item, actor)) && matches(item));
    if (lock) throw new EntityLockedError(lock);
  }
  // A notebook PUT carries every cell. Guard the cells of other writers,
  // including pending execution outputs, even on a sibling-only save.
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
    const held = this.held();
    const documents = new Map<string, BoardDocument | undefined>();
    const groups = targets.map((target) => ({
      root: agentWorkKey(this.canonical(target)),
      targets: this.expand(target, validate, Boolean(actor), documents),
    }));
    const expanded = groups.flatMap((group) => group.targets);
    // Validate the requested connection before mirroring a notebook reservation
    // onto other connections to the same physical server.
    this.ensureScope(actor?.worker?.notebook ? targets : expanded, actor);
    const scope = this.fileScope(expanded);
    this.checkNotebookJobs(expanded);
    this.ensureAvailable([...expanded, ...scope], held, actor);
    if (!actor || actor.importing) return this.snapshotOf(held);
    for (const target of scope)
      groups.push({ root: agentWorkKey(target), targets: [target] });
    const chatTitle = this.store.db.query(
      "SELECT title FROM agent_chats WHERE id=?1", [actor.chatId],
    ).rows[0]?.title;
    const byKey = new Map(held.map((item) => [agentWorkKey(item.target), item]));
    const worker = actor.worker && {
      id: actor.worker.id, name: actor.worker.name, color: actor.worker.color,
    };
    let changed = false;
    for (const group of groups)
      for (const target of group.targets) {
        const key = agentWorkKey(target);
        const existing = byKey.get(key);
        if (existing) {
          if (worker && existing.worker?.id !== worker.id) {
            // Overlapping managed assignments are serialized by the pool.
            if (existing.worker) throw new EntityLockedError(existing);
            existing.worker = worker;
            changed = true;
          } else if (!worker && (validate || !existing.roots?.length) && !existing.roots?.includes(group.root)) {
            existing.roots = [...(existing.roots || []), group.root];
            changed = true;
          }
        } else {
          if (target.kind === "file")
            this.changes.begin(actor.turnId, actor.chatId, target.id);
          const item: HeldWork = {
            target,
            turnId: actor.turnId,
            chatId: actor.chatId,
            chatTitle,
            startedAt: new Date().toISOString(),
            roots: worker ? [] : [group.root],
            worker,
          };
          held.push(item);
          byKey.set(key, item);
          changed = true;
        }
      }
    if (changed) this.store.publish("agent.work", undefined, { locks: held });
    return this.snapshotOf(held);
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
  async beginWhenIdle(targets: AgentWorkTarget[], signal?: AbortSignal, validate?: () => Promise<void>, implicit?: { onQueued?: () => void }) {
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
    this.ensureAvailable(notebooks, this.held(), actor);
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
    }, implicit?.onQueued);
  }
  claimNotebookMutation(target: Extract<AgentWorkTarget, { connectionId: string }>, signal?: AbortSignal, onQueued?: () => void) {
    return this.beginWhenIdle([target], signal, undefined, { onQueued });
  }
  /** Called inside the same transaction as the write, including after awaits. */
  write(targets: AgentWorkTarget[], dependencies: AgentWorkTarget[] = []) {
    const actor = this.assertActor();
    if (dependencies.length) this.ensureAvailable(
      dependencies.map((target) => this.canonical(target)),
      this.held(),
      actor,
    );
    return this.acquire(targets, false);
  }
  private checkNotebookJobs(targets: AgentWorkTarget[]) {
    for (const target of targets.filter(isNotebookTarget)) {
      const resource = this.notebookResource(target);
      this.checkDirectoryChange(resource.notebook);
      if (this.executions.activeTargets(resource.notebook).some((other) =>
        !resource.cell || !other.cell || resource.cell === other.cell))
        locked(target, "В ноутбуке идёт работа. Дождитесь её завершения.");
    }
  }
  check(targets: AgentWorkTarget[]) {
    this.checkNotebookJobs(targets);
    const expanded = targets.flatMap((target) => this.expand(target, false, false));
    this.ensureAvailable(
      [...expanded, ...this.fileScope(expanded)],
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
    const documents = new Map<string, string | undefined>();
    this.ensureAvailable(
      held.flatMap<AgentWorkTarget>(({ target }) => {
        if ("boardId" in target) {
          if (!documents.has(target.boardId))
            documents.set(target.boardId, this.store.documents?.documentPath(target.boardId));
          const path = documents.get(target.boardId);
          return path && matches.some(match => match(path)) ? [target] : [];
        }
        return target.kind === "file" && matches.some(match => match(target.id)) ? [target] : [];
      }),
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
    // Workers relinquish their object reservations only when they stop.
    // Parents may hand objects back to their own workers. The document,
    // file and editor aliases remain locked until the whole turn ends.
    if (actor.worker) return this.snapshot();
    const children = targets.filter((target) => "boardId" in target || target.kind === "notebook-cell");
    if (!children.length) return this.snapshot();
    const snapshot = this.store.atomic(() => {
      const keys = new Set(
        children
          .flatMap((target) => this.expand(target, false, false))
          .map(agentWorkKey),
      );
      const before = this.held();
      const locks = before.flatMap((lock) => {
        if (!sameGroup(lock, actor)) return [lock];
        if (!("boardId" in lock.target) && lock.target.kind !== "notebook-cell") return [lock];
        // A cell may have been reserved through a now disconnected alias.
        const roots = lock.target.kind === "notebook-cell" && keys.has(agentWorkKey(lock.target))
          ? [] : lock.roots?.filter((root) => !keys.has(root));
        return roots?.length || lock.worker ? [{ ...lock, roots }] : [];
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
    const server = this.notebookServers.get(id);
    this.notebookServers.delete(id);
    this.store.atomic(() => {
      const before = this.held();
      const closed = before.filter((lock) => isNotebookTarget(lock.target) && lock.target.connectionId === id);
      if (!closed.length) return;
      if (server && ![...this.notebookServers.values()].includes(server))
        this.detached.set(server, closed);
      const locks = before.filter((lock) => !isNotebookTarget(lock.target) || lock.target.connectionId !== id);
      if (locks.length !== before.length)
        this.store.publish("agent.work", undefined, { locks });
    });
    this.executions.changed();
  }
  releaseOwner(ownerId: string) {
    this.executions.cancelOwner(ownerId);
    const snapshot = this.release((lock) => lock.worker?.id === ownerId, true);
    this.executions.changed();
    return snapshot;
  }
  releaseTurn(turnId?: string) {
    this.executions.cancelOwner(turnId, true);
    this.changes.end(turnId);
    const snapshot = this.release((lock) => !turnId || lock.turnId === turnId);
    this.executions.changed();
    return snapshot;
  }
  private release(matches: (lock: HeldWork) => boolean, workerOnly = false) {
    const keep = (lock: HeldWork): HeldWork[] => {
      if (!matches(lock)) return [lock];
      return workerOnly && lock.roots?.length ? [{ ...lock, worker: undefined }] : [];
    };
    for (const [server, claims] of this.detached) {
      const remaining = claims.flatMap(keep);
      if (remaining.length) this.detached.set(server, remaining);
      else this.detached.delete(server);
    }
    return this.store.atomic(() => {
      const before = this.held();
      if (before.some(matches)) {
        const locks = before.flatMap(keep);
        this.syncReleasedFiles(before, locks);
        this.store.publish("agent.work", undefined, { locks });
      }
    });
  }
}
