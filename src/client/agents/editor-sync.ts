import { StringSHA1 } from "monaco-editor/base/common/hash.js";
import type { EditorDocument } from "../../shared/agents";
import type { DateRangeOptions } from "../../shared/types";
import { ApiRequestError } from "../api";
export interface EditorTab {
  id: string;
  name: string;
  sql: string;
  connectionId: string;
  database?: string;
  catalog?: string;
  schema?: string;
  queryId?: string;
  projectPath?: string;
  boardSource?: EditorDocument["boardSource"];
  createQueryFile?: boolean;
  revision?: number;
  documentRevision?: number;
  externalSqlRevision?: number;
  resultSetId?: string;
  runId?: string;
  dateRange?: DateRangeOptions;
  cursor?: { lineNumber: number; column: number };
  scrollTop?: number;
}
/** Accept completed operations without overwriting fields changed since they began. */
export function acknowledgeEditor(
  current: EditorTab,
  before: EditorTab,
  values: Partial<EditorTab>,
  identity: (keyof EditorTab)[],
): EditorTab {
  const unchanged = (key: keyof EditorTab) =>
    same(current[key], before[key]);
  if (identity.some((key) => !unchanged(key))) return current;
  const accepted = Object.fromEntries(
    Object.entries(values).filter(([key]) => unchanged(key as keyof EditorTab)),
  );
  return Object.keys(accepted).length ? { ...current, ...accepted } : current;
}
export function documentToTab(doc: EditorDocument): EditorTab {
  const { revision, queryRevision, updatedAt: _, ...fields } = doc;
  return {
    ...fields,
    revision: queryRevision,
    documentRevision: revision,
    externalSqlRevision: revision,
  };
}
export function tabFields(tab: EditorTab) {
  return {
    name: tab.name.trim(),
    sql: tab.sql,
    connectionId: tab.connectionId,
    database: tab.database,
    catalog: tab.catalog,
    schema: tab.schema,
    queryId: tab.queryId,
    queryRevision: tab.revision,
    boardSource: tab.boardSource,
    resultSetId: tab.resultSetId,
    runId: tab.runId,
    dateRange: tab.dateRange
      ? {
          alias: tab.dateRange.alias,
          startDate: tab.dateRange.startDate,
          endDate: tab.dateRange.endDate,
          granularity: tab.dateRange.granularity,
          weekStartsOn: tab.dateRange.weekStartsOn,
          retries: tab.dateRange.retries,
        }
      : undefined,
  };
}
// A managed query owns its path, name allocation and query revision on the server.
// A reply may arrive after the next keystroke; accept its binding independently.
function applyFileBinding(
  tab: EditorTab,
  remote: EditorDocument,
  submitted?: EditorTab,
): EditorTab {
  if (!remote.projectPath) return tab;
  return {
    ...tab,
    name:
      submitted?.createQueryFile && tab.name === submitted.name
        ? remote.name
        : tab.name,
    projectPath: remote.projectPath,
    createQueryFile: undefined,
    queryId: remote.queryId,
    revision: remote.queryRevision,
  };
}
export const isFileBackedQuery = (tab: EditorTab) => Boolean(tab.projectPath || tab.createQueryFile);
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, i) => same(value, b[i]));
  return typeof a === "object" && typeof b === "object" &&
    JSON.stringify(a) === JSON.stringify(b);
}
type Fields = ReturnType<typeof tabFields>;
// Compare the immutable source strings directly. Keep only the actual retry
// snapshot, not another escaped JSON copy of every pending SQL document.
function sameTab(a: EditorTab, b: EditorTab) {
  if (a === b) return true;
  if (a.sql !== b.sql) return false;
  const left = tabFields(a), right = tabFields(b);
  return (Object.keys(left) as (keyof Fields)[])
    .every(key => same(left[key], right[key]));
}
const sourceFields = (f: Fields) => [
  f.sql,
  f.connectionId,
  f.database,
  f.catalog,
  f.schema,
  f.dateRange,
];
const queryBinding = (f: Fields) => [f.queryId, f.queryRevision];
const runFields = (f: Fields) => [f.runId, f.resultSetId];

// Each window must POST the same UUID for the same draft. The source revision
// distinguishes fresh typing after an earlier copy was edited. Cursor positions
// and query execution metadata are not changes to the draft itself.
function recoveryCopyId(tab: EditorTab) {
  const fields = tabFields(tab);
  const hash = new StringSHA1();
  hash.update(
    JSON.stringify([
      "miracle:sql-draft",
      tab.id,
      tab.documentRevision,
      fields.name,
      fields.queryId,
      sourceFields(fields),
    ]),
  );
  const hex = hash.digest();
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "8" + hex.slice(13, 16),
    "a" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}

/** Rebase independent edits. A SQL source and the connection it runs on move together. */
function mergeRemote(
  base: EditorDocument | undefined,
  local: EditorTab,
  remote: EditorDocument,
  submitted?: EditorTab,
): EditorTab | null {
  local = applyFileBinding(local, remote, submitted);
  const sent =
    submitted && tabFields(applyFileBinding(submitted, remote, submitted));
  // A new document returned at revision > 1 has already been created and
  // subsequently edited. Rebase newer local typing on its original POST.
  const before = base
    ? tabFields(documentToTab(base))
    : remote.revision > 1
      ? sent
      : undefined;
  const mine = tabFields(local);
  const theirs = tabFields(documentToTab(remote));
  // These groups describe authored work. Concurrent runs of the same SQL
  // update execution metadata, which can simply converge on the server result.
  // Undo can return to the old base after a write has gone out. That undo
  // is a local edit, and a server echo of the submitted value is not a rival edit.
  const localChanged = (select: (fields: Fields) => unknown) =>
    !before ||
    !same(select(mine), select(before)) ||
    (sent && !same(select(mine), select(sent)));
  const remoteChanged = (select: (fields: Fields) => unknown) =>
    (!before || !same(select(theirs), select(before))) &&
    (!sent || !same(select(theirs), select(sent)));
  const overlap = (select: (fields: Fields) => unknown) =>
    localChanged(select) &&
    remoteChanged(select) &&
    !same(select(mine), select(theirs));
  if (overlap(sourceFields) || overlap(queryBinding) || overlap((f) => f.name))
    return null;

  const merged = { ...theirs };
  for (const key of Object.keys(mine) as (keyof Fields)[]) {
    if (key === "runId" || key === "resultSetId") continue;
    if (localChanged((fields) => fields[key]))
      Object.assign(merged, { [key]: mine[key] });
  }
  if (!remoteChanged(runFields)) {
    merged.runId = mine.runId;
    merged.resultSetId = mine.resultSetId;
  }
  const { queryRevision, ...fields } = merged;
  return {
    ...documentToTab(remote),
    ...fields,
    revision: queryRevision,
    cursor: local.cursor,
    scrollTop: local.scrollTop,
    externalSqlRevision:
      merged.sql === local.sql ? local.externalSqlRevision : remote.revision,
  };
}
type Request = <T>(path: string, options?: RequestInit) => Promise<T>;
type RecoveryTab = EditorTab & {
  recoveryBase?: EditorDocument;
  recoveryWrite?: { mutationId: string; snapshot?: EditorTab };
};
/** Owns server revisions independently from saved-query revisions and Monaco view state. */
export class EditorSync {
  tabs: EditorTab[];
  private followingDraft = new Set<{ id: string }>();
  private writes = new Map<string, Promise<void>>();
  private deleting = new Set<string>();
  // An agent may still be writing to the shared editor. Dismissing its view
  // must neither delete that editor nor reopen it on the next project event.
  private dismissed = new Set<string>();
  private base = new Map<string, EditorDocument>();
  private pendingDeletionSets = new Set<Set<string>>();
  private retries = new Map<
    string,
    {
      snapshot: EditorTab;
      mutationId: string;
      baseRevision?: number;
    }
  >();
  private pending?: Promise<void>;
  private fileErrors = new Map<string, { revision?: number; message: string }>();
  constructor(
    documents: EditorDocument[],
    private request: Request,
    private changed: (tabs: EditorTab[]) => void,
    private locked: (tab: EditorTab) => boolean = () => false,
    private forked?: (originalId: string, draftId: string) => void,
    private waitForRefresh?: () => Promise<void> | undefined,
    private keepFileDraft?: (tab: EditorTab) => boolean,
  ) {
    this.tabs = documents.map(documentToTab);
    for (const doc of documents) this.base.set(doc.id, doc);
  }
  local(tabs: EditorTab[]) {
    if (this.dismissed.size) for (const tab of tabs) this.dismissed.delete(tab.id);
    this.tabs = tabs;
  }
  get dismissedIds() {
    return [...this.dismissed];
  }
  restore(tabs: RecoveryTab[], dismissed?: ReadonlySet<string>) {
    // Hide only the clean server copies. Pending local edits must still be
    // reconciled, even if a previous window left a dismissal for this ID.
    if (dismissed?.size) {
      tabs = tabs.filter((tab) => {
        if (!dismissed.has(tab.id) || tab.recoveryWrite ||
            this.dirty(tab) || this.keepFileDraft?.(tab)) return true;
        this.dismissed.add(tab.id);
        this.base.delete(tab.id);
        return false;
      });
    }
    this.tabs = tabs;
    for (const recovered of tabs) {
      const { recoveryBase, recoveryWrite, ...tab } = recovered;
      const remote = this.base.get(tab.id);
      const submitted = recoveryWrite && (recoveryWrite.snapshot ?? tab);
      let next = recoveryBase || recoveryWrite ? tab : recovered;
      if (
        recoveryWrite &&
        submitted &&
        remote?.revision === tab.documentRevision
      ) {
        this.retries.set(tab.id, {
          snapshot: submitted,
          mutationId: recoveryWrite.mutationId,
          baseRevision: tab.documentRevision,
        });
      }
      if (!remote) {
        if (tab.documentRevision !== undefined) {
          this.fork(tab);
          continue;
        }
      } else if (tab.documentRevision !== remote.revision) {
        const server = documentToTab(remote);
        const base =
          recoveryBase?.id === tab.id &&
          recoveryBase.revision === tab.documentRevision
            ? recoveryBase
            : undefined;
        if (base || submitted) {
          const merged = mergeRemote(base, tab, remote, submitted);
          if (!merged) {
            this.fork(tab, remote);
            continue;
          }
          next = merged;
        } else {
          // Older recovery records have no merge base. Equal authored content
          // needs no second tab even if a newer run changed the result ID.
          const mine = tabFields(tab),
            theirs = tabFields(server);
          if (
            mine.name !== theirs.name ||
            mine.queryId !== theirs.queryId ||
            !same(sourceFields(mine), sourceFields(theirs))
          ) {
            this.fork(tab, remote);
            continue;
          }
          next = { ...server, cursor: tab.cursor, scrollTop: tab.scrollTop };
        }
      } else if (remote.projectPath && (tab.projectPath !== remote.projectPath ||
                 tab.queryId !== remote.queryId || tab.revision !== remote.queryRevision)) {
        // Older recovery records may contain the draft text without the disk binding.
        next = applyFileBinding(tab, remote);
      }
      if (next !== recovered)
        this.tabs = this.tabs.map((t) => (t.id === tab.id ? next : t));
    }
    return this.tabs;
  }
  recoveryTabs(): RecoveryTab[] {
    return this.tabs
      .filter((t) => this.dirty(t))
      .map((tab) => {
        const recoveryBase = this.base.get(tab.id);
        const write = this.retries.get(tab.id);
        if (!write || write.baseRevision !== recoveryBase?.revision)
          return { ...tab, recoveryBase };
        return {
          ...tab,
          recoveryBase,
          recoveryWrite: {
            mutationId: write.mutationId,
            snapshot:
              sameTab(tab, write.snapshot)
                ? undefined
                : write.snapshot,
          },
        };
      });
  }
  private fork(local: EditorTab, remote?: EditorDocument) {
    const suffix = " (копия)";
    const id = recoveryCopyId(local);
    const saved = this.base.get(id);
    const existing =
      this.tabs.find((tab) => tab.id === id) ?? (saved && documentToTab(saved));
    let copy: EditorTab;
    if (existing) {
      copy =
        existing.sql === local.sql
          ? {
              ...existing,
              cursor: local.cursor ?? existing.cursor,
              scrollTop: local.scrollTop ?? existing.scrollTop,
            }
          : existing;
    } else {
      copy = {
        ...local,
        id,
        name: local.name.trim().slice(0, 200 - suffix.length) + suffix,
        documentRevision: undefined,
        externalSqlRevision: undefined,
        // A conflict copy must not replace the original card on execution.
        boardSource: undefined,
        queryId: undefined,
        revision: undefined,
        createQueryFile: Boolean(local.projectPath || local.createQueryFile),
        projectPath: undefined,
      };
      // Another window may already be saving this ID. Keep the original POST
      // even if the user types again before autosave or reloads in the meantime.
      this.retries.set(id, {
        snapshot: copy,
        mutationId: crypto.randomUUID(),
      });
    }
    if (remote) this.base.set(local.id, remote);
    else this.base.delete(local.id);
    this.retries.delete(local.id);
    this.tabs = this.tabs
      .filter((tab) => tab.id !== id)
      .flatMap((tab) => {
        if (tab.id !== local.id) return [tab];
        return remote ? [copy, documentToTab(remote)] : [copy];
      });
    for (const target of this.followingDraft) {
      if (target.id === local.id) target.id = copy.id;
    }
    this.forked?.(local.id, copy.id);
  }
  dirty(tab: EditorTab) {
    const base = this.base.get(tab.id);
    // A lost or pending reply can also precede a local undo back to the old base.
    const attempt = this.retries.get(tab.id);
    return !base || attempt?.baseRevision === base.revision ||
      !sameTab(tab, documentToTab(base));
  }
  private publish() {
    this.changed([...this.tabs]);
  }
  receive(doc: EditorDocument) {
    if (this.dismissed.has(doc.id)) return;
    const base = this.base.get(doc.id);
    if (doc.revision <= (base?.revision ?? 0)) return;
    const local = this.tabs.find((t) => t.id === doc.id);
    const replacement = documentToTab(doc);
    const attempt = this.retries.get(doc.id);
    const submitted =
      attempt?.baseRevision === base?.revision ? attempt?.snapshot : undefined;
    const acknowledged =
      submitted &&
      sameTab(applyFileBinding(submitted, doc, submitted), replacement);
    const next = !local
      ? replacement
      : acknowledged
        ? {
            ...applyFileBinding(local, doc, submitted),
            documentRevision: doc.revision,
          }
        : base || submitted
          ? mergeRemote(base, local, doc, submitted)
          : sameTab(local, replacement)
            ? {
                ...replacement,
                cursor: local.cursor,
                scrollTop: local.scrollTop,
              }
            : null;
    if (!next) {
      this.fork(local!, doc);
      this.publish();
      return;
    }
    this.base.set(doc.id, doc);
    this.tabs = local
      ? this.tabs.map((t) => (t.id === doc.id ? next : t))
      : [...this.tabs, next];
    this.publish();
  }
  deleted(id: string) {
    this.dismissed.delete(id);
    this.fileErrors.delete(id);
    for (const deleted of this.pendingDeletionSets) deleted.add(id);
    const tab = this.tabs.find((t) => t.id === id);
    const closingHere = this.deleting.has(id);
    if (
      tab &&
      ((this.dirty(tab) && (!closingHere || tab.projectPath)) ||
        (!closingHere && this.keepFileDraft?.(tab)))
    ) {
      this.fork(tab);
      this.publish();
      return;
    }
    this.tabs = this.tabs.filter((t) => t.id !== id);
    this.base.delete(id);
    this.publish();
  }
  private async trackDeletions<T>(
    read: (deleted: ReadonlySet<string>) => Promise<T>,
  ) {
    const deleted = new Set<string>();
    this.pendingDeletionSets.add(deleted);
    try {
      return await read(deleted);
    } finally {
      this.pendingDeletionSets.delete(deleted);
    }
  }
  acceptCreated(request: Promise<EditorDocument>) {
    return this.trackDeletions(async (deleted) => {
      const doc = await request;
      if (deleted.has(doc.id)) return;
      this.dismissed.delete(doc.id);
      this.receive(doc);
      return doc;
    });
  }
  refresh() {
    const before = new Map(this.base);
    return this.trackDeletions(async (deleted) => {
      const documents = await this.request<EditorDocument[]>(
        "/api/editor-documents",
      );
      for (const doc of documents) {
        // Even a tab first discovered during this request may already be closed.
        if (!deleted.has(doc.id)) this.receive(doc);
      }
      const ids = new Set(documents.map((doc) => doc.id));
      for (const [id, doc] of before) {
        if (!ids.has(id) && this.base.get(id) === doc) this.deleted(id);
      }
    });
  }
  flush(): Promise<void> {
    if (this.pending) return this.pending;
    this.pending = this.save().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  flushDrafts() {
    return this.save(tab => !isFileBackedQuery(tab));
  }
  fileSaveError(tab: EditorTab) {
    const failure = this.fileErrors.get(tab.id);
    return failure && failure.revision === tab.documentRevision ? failure.message : undefined;
  }
  async autosaveFile(tab: EditorTab) {
    if (!isFileBackedQuery(tab) || this.fileSaveError(tab) || this.deleting.has(tab.id) ||
        this.writes.has(tab.id) || this.locked(tab) || this.waitForRefresh?.()) return;
    if (this.dirty(tab)) await this.saveOnce(tab);
  }
  private async save(include: (tab: EditorTab) => boolean = () => true) {
    for (;;) {
      const dirty = this.tabs.filter(
        (tab) => include(tab) && !this.deleting.has(tab.id) && this.dirty(tab),
      );
      const refresh = dirty.length && this.waitForRefresh?.();
      if (refresh) {
        await refresh;
        continue;
      }
      const next = dirty.find((tab) => !this.locked(tab));
      if (!next) {
        if (dirty.length) this.assertUnlocked(dirty[0]);
        return;
      }
      await this.saveOnce(next);
    }
  }
  /** Save exactly the text being sent, following its local draft if a write races. */
  async flushEditor(id: string): Promise<string> {
    const target = { id };
    this.followingDraft.add(target);
    try {
      for (;;) {
        const refresh = this.waitForRefresh?.();
        if (refresh) {
          await refresh;
          continue;
        }
        const tab = this.tabs.find((tab) => tab.id === target.id);
        if (!tab) throw new Error("Вкладка SQL закрыта.");
        if (!this.dirty(tab) && !this.writes.has(tab.id)) return tab.id;
        this.assertUnlocked(tab);
        await this.saveOnce(tab);
      }
    } finally {
      this.followingDraft.delete(target);
    }
  }
  private saveOnce(tab: EditorTab): Promise<void> {
    const current = this.writes.get(tab.id);
    if (current) return current;
    const pending = this.write(tab).catch(error => {
      if (isFileBackedQuery(tab) && (error as { code?: string })?.code !== "ENTITY_AGENT_LOCKED") {
        this.fileErrors.set(tab.id, { revision: tab.documentRevision, message: error instanceof Error ? error.message : String(error) });
        this.publish();
      }
      throw error;
    }).finally(() => this.writes.delete(tab.id));
    this.writes.set(tab.id, pending);
    return pending;
  }
  private async write(current: EditorTab) {
    const base = this.base.get(current.id);
    const previous = this.retries.get(current.id);
    // The previous PATCH may already have committed. Replay its exact
    // operation before submitting text typed while the reply was lost.
    const attempt =
      previous && previous.baseRevision === base?.revision
        ? previous
        : {
            snapshot: current,
            mutationId: crypto.randomUUID(),
            baseRevision: base?.revision,
          };
    const { snapshot, mutationId } = attempt;
    const fields = tabFields(snapshot);
    this.retries.set(snapshot.id, attempt);
    try {
      const saved = await this.request<EditorDocument>(
        base
          ? `/api/editor-documents/${snapshot.id}`
          : snapshot.createQueryFile
            ? "/api/editor-documents/query"
            : "/api/editor-documents",
        {
          method: base ? "PATCH" : "POST",
          body: JSON.stringify({
            ...Object.fromEntries(
              Object.entries(fields).map(([key, value]) => [
                key,
                base && value === undefined ? null : value,
              ]),
            ),
            ...(base
              ? { baseRevision: base.revision, mutationId }
              : { id: snapshot.id }),
          }),
        },
      );
      const latest = this.base.get(saved.id);
      if (
        this.tabs.some((t) => t.id === saved.id) &&
        (!latest || latest.revision <= saved.revision)
      ) {
        this.base.set(saved.id, saved);
        this.tabs = this.tabs.map((t) =>
          t.id === saved.id
            ? {
                ...applyFileBinding(
                  acknowledgeEditor(t, snapshot, { name: saved.name }, []),
                  saved,
                  snapshot,
                ),
                documentRevision: saved.revision,
              }
            : t,
        );
      }
      this.retries.delete(saved.id);
      this.fileErrors.delete(saved.id);
      this.publish();
    } catch (error) {
      const failure = error as { status?: number; code?: string };
      if (base && failure.status === 404) {
        this.retries.delete(snapshot.id);
        if (this.base.get(snapshot.id)?.revision === base.revision)
          this.deleted(snapshot.id);
        return;
      }
      if (
        failure.status === 409 &&
        (!failure.code || failure.code === "REVISION_CONFLICT")
      ) {
        const docs = await this.request<EditorDocument[]>(
          "/api/editor-documents",
        );
        const remote = docs.find((doc) => doc.id === snapshot.id);
        // SSE may already have rebased this document or split the draft while
        // the PATCH was in flight. Only act on a newer authoritative revision.
        if (remote && remote.revision > (base?.revision ?? 0)) {
          if (this.tabs.some((t) => t.id === snapshot.id)) this.receive(remote);
          this.retries.delete(snapshot.id);
          return;
        }
        if (base && !remote) {
          if (this.base.get(snapshot.id)?.revision === base.revision)
            this.deleted(snapshot.id);
          return;
        }
      }
      if (failure.status && failure.status < 500)
        this.retries.delete(snapshot.id);
      throw error;
    }
  }
  async remove(id: string, nativeFile = false) {
    const target = { id };
    this.followingDraft.add(target);
    try {
      const initial = this.tabs.find((tab) => tab.id === target.id);
      if (initial?.projectPath || initial?.createQueryFile) {
        // Closing the tab must persist edits made during the autosave delay.
        await this.flushEditor(target.id);
      }
      while (this.writes.has(target.id)) await this.writes.get(target.id);
      const tab = this.tabs.find((tab) => tab.id === target.id);
      if (!tab) return target.id;
      const closingId = tab.id;
      const base = this.base.get(closingId);
      const dismiss = this.locked(tab);
      // The native file dialog has already resolved any unsaved disk edits.
      if (dismiss && !nativeFile && this.dirty(tab)) this.assertUnlocked(tab);
      this.deleting.add(closingId);
      try {
        if (base && !dismiss)
          await this.request(`/api/editor-documents/${closingId}`, {
            method: "DELETE",
            body: JSON.stringify({
              baseRevision: base.revision,
              mutationId: crypto.randomUUID(),
            }),
          });
        this.deleted(closingId);
        if (dismiss) this.dismissed.add(closingId);
        this.retries.delete(closingId);
        return closingId;
      } finally {
        this.deleting.delete(closingId);
      }
    } finally {
      this.followingDraft.delete(target);
    }
  }
  private assertUnlocked(tab: EditorTab) {
    if (this.locked(tab))
      throw new ApiRequestError(
        "Агент работает с этим объектом. Ваш черновик сохранён в браузере.",
        423,
        "ENTITY_AGENT_LOCKED",
      );
  }
}
