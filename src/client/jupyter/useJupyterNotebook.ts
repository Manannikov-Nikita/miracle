import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { jupyterExecutionFailed } from "../../shared/jupyter";
import type {
  JupyterCell,
  JupyterCompletion,
  JupyterInspection,
  JupyterCellExecution,
  JupyterKernelSpec,
  JupyterNotebook,
  JupyterNotebookModel,
  JupyterNotebookChange,
  JupyterNotebookRename,
} from "../../shared/jupyter";
import { api } from "../api";
import { projectPathContains } from "../project-file-drafts";
import { notebookWriteBody, prepareCell, prepareNotebook, prepareOutputs } from "./notebook-output-memory";
import { useAutosaveInterval } from "../autosave-preferences";
import { useProjectSync } from "../agents/ProjectSync";
import {
  currentAgentWork,
  findAgentWork,
  useAgentWorkLocks,
} from "../agents/useAgentWork";
import {
  sourceText,
  asCellType,
  mergedCell,
  splitNotebookCell,
  refreshedCellKeys,
  notebookContentsEqual,
  notebookCellsEqual,
  notebookCellId,
  notebookCellLockMatches,
  notebookCellLockId,
  newCell,
} from "../../shared/notebook-cells";
import type { AgentEntityWork } from "../../shared/agent-work";
import { jsonValuesEqual } from "../../shared/json-values";

import {
  connectionPath,
  useJupyterConnection,
  type NotebookConnection,
} from "./useJupyterConnection";
export { connectionPath } from "./useJupyterConnection";

type KernelHints = { complete: JupyterCompletion; inspect: JupyterInspection };
type CellRun = {
  key: string;
  id: string;
  status: "preparing" | "queued" | "running";
  batch: boolean;
  legacyEpoch: number;
  kernelId?: string;
  sent: boolean;
  cancelled: boolean;
};
type CellRequest = { path: string; cellId: string; mutationId: string };
type RunResult = "success" | "error";
type RunCompletion = { status: RunResult; dismiss(): void };
export type NotebookTabStatus = CellRun["status"] | RunResult | "agent";
type NotebookRun = {
  kind: "execute" | "runAll";
  ticket: symbol;
  stopped: boolean;
  jobs: Map<string, CellRun>;
  batches: number;
  runAll: boolean;
  result?: RunResult;
  interrupt: Promise<boolean> | null;
  restart?: Promise<boolean>;
};
type NotebookWrite = {
  path: string;
  eventRevision?: string;
  done: Promise<boolean>;
  queued?: Promise<boolean>;
};
type SaveStatus = "saved" | "pending" | "saving" | "error";

function post(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body) };
}

export { sourceText } from "../../shared/notebook-cells";
export function validateNotebook(model: JupyterNotebookModel) {
  const notebook = model.content;
  if (
    model.type !== "notebook" ||
    typeof model.path !== "string" ||
    typeof model.name !== "string" ||
    typeof model.last_modified !== "string" ||
    notebook?.nbformat !== 4 ||
    !notebook.metadata ||
    !Array.isArray(notebook.cells) ||
    !notebook.cells.every(
      (cell) =>
        cell &&
        typeof cell.cell_type === "string" &&
        (typeof cell.source === "string" ||
          (Array.isArray(cell.source) &&
            cell.source.every((line) => typeof line === "string"))) &&
        (cell.execution_count == null ||
          Number.isInteger(cell.execution_count)) &&
        (cell.outputs === undefined || Array.isArray(cell.outputs)),
    )
  ) {
    throw new Error("Поддерживаются ноутбуки в формате Jupyter nbformat 4.");
  }
}

export async function readNotebook(base: string, path: string, signal?: AbortSignal) {
  const model = await api<JupyterNotebookModel>(
    base + "/contents?path=" + encodeURIComponent(path),
    { signal },
  );
  validateNotebook(model);
  return prepareNotebook(model);
}

function withKernel(
  content: JupyterNotebook,
  spec: JupyterKernelSpec,
): JupyterNotebook {
  return {
    ...content,
    metadata: {
      ...content.metadata,
      kernelspec: {
        ...content.metadata.kernelspec,
        name: spec.name,
        display_name: spec.displayName,
        language: "python",
      },
    },
  };
}

function preferredKernel(kernels: JupyterKernelSpec[], model: JupyterNotebookModel) {
  const preferred = model.content.metadata.kernelspec?.name;
  return kernels.find((spec) => spec.name === preferred)?.name ?? kernels[0]?.name ?? "";
}

function onlyOutputChanged(old: JupyterCell, next: JupyterCell) {
  return old.cell_type === "code" && notebookCellsEqual(old, {
    ...next, outputs: old.outputs, execution_count: old.execution_count,
  });
}

// Keep the local cell order and keys. Apply remote edits by ID only when the
// server still has the saved structure, including the order of native IDs.
function mergeSeparateCellEdits(
  base: JupyterNotebook, local: JupyterNotebook, remote: JupyterNotebook,
  runningAt: (index: number) => boolean,
) {
  const { cells: before, ...header } = base;
  const { cells: mine, ...localHeader } = local;
  const { cells: theirs } = remote;
  if (before.length !== theirs.length || !jsonValuesEqual(header, localHeader)) return;
  const positions = new Map<string, number>();
  for (const [i, cell] of mine.entries()) {
    if (!cell.id) continue;
    if (positions.has(cell.id)) return;
    positions.set(cell.id, i);
  }
  const cells = [...mine];
  const seen = new Set<string>();
  let remoteEdits = false;
  for (const [i, old] of before.entries()) {
    const updated = theirs[i];
    if (old.id !== updated.id || (old.id && seen.has(old.id))) return;
    if (old.id) seen.add(old.id);
    if (notebookCellsEqual(old, updated)) continue;
    // Legacy cells have no stable IDs. A submitted job pins its index until
    // completion. Otherwise only the original, unmoved cell can take output.
    if (!old.id && ((!runningAt(i) && old !== mine[i]) || !onlyOutputChanged(old, updated))) return;
    const index = old.id ? positions.get(old.id) : i;
    if (index === undefined || !mine[index]) return;
    const current = mine[index];
    if (old === current || notebookCellsEqual(old, current)) {
      cells[index] = updated;
    } else {
      // The output event may beat the execution receipt while the user types.
      if (!notebookCellsEqual(old, { ...current, source: old.source }) || !onlyOutputChanged(old, updated)) return;
      cells[index] = { ...updated, source: current.source };
    }
    remoteEdits = true;
  }
  if (remoteEdits) return { ...remote, cells };
}

export function useNotebookEditor(session: NotebookConnection, initial?: JupyterNotebookModel) {
  const { scope: transport } = session;
  const connection = transport.connection;
  const connectionId = connection?.id ?? "";
  const scope = useMemo(
    () => ({
      active: true,
      document: initial ?? null,
      savedContent: initial?.content ?? null,
      verifyRenamedContent: false,
      checkingRemote: false,
      remoteConflict: false,
      write: null as NotebookWrite | null,
      rename: null as Promise<JupyterNotebookRename> | null,
      writeEchoes: new Set<string>(),
      unconfirmedWrite: null as JupyterNotebookModel | null,
      rejectedWriteAt: undefined as string | undefined,
      legacyEpoch: 0,
      version: 0,
      keys: initial?.content.cells.map<string>(() => crypto.randomUUID()) ?? [],
      openingPath: null as string | null,
      deleted: [] as {
        cell: JupyterCell;
        key: string;
        index: number;
        before?: string;
        after?: string;
      }[],
      connectionId,
      kernelId: "",
      kernelGeneration: 0,
      automaticStartAfter: 0,
      starting: null as Promise<string> | null,
      run: null as NotebookRun | null,
      unconfirmedRuns: new Map<string, CellRequest>(),
      wake: new Set<() => void>(),
      checkingRevision: undefined as string | undefined,
    }),
    [transport, connectionId, initial],
  );
  const [document, renderDocument] = useState<JupyterNotebookModel | null>(
    scope.document,
  );
  const [savedContent, renderSavedContent] = useState<JupyterNotebook | null>(
    scope.savedContent,
  );
  const [selectedKey, selectCellKey] = useState<string>();
  const selectedCellKey = selectedKey && scope.keys.includes(selectedKey) ? selectedKey : scope.keys[0];
  function getCellReference(key = selectedCellKey) {
    const index = key === undefined ? -1 : scope.keys.indexOf(key);
    const doc = scope.document;
    const cell = doc?.content.cells[index];
    return doc && cell ? { index, id: notebookCellId(cell, index, doc.last_modified) } : undefined;
  }
  function setSavedContent(content: JupyterNotebook | null) {
    scope.savedContent = content;
    renderSavedContent(content);
  }
  const version = scope.version;
  function setDocument(doc: JupyterNotebookModel | null) {
    scope.document = doc;
    renderDocument(doc);
  }
  function replaceDocument(doc: JupyterNotebookModel | null) {
    if (doc?.path !== scope.document?.path) setRunCompletion(undefined);
    scope.version++;
    scope.verifyRenamedContent = false;
    scope.remoteConflict = false;
    scope.writeEchoes.clear();
    scope.unconfirmedWrite = null;
    scope.rejectedWriteAt = undefined;
    setSaveError("");
    scope.keys =
      doc && scope.document?.path === doc.path
        ? refreshedCellKeys(
            scope.document.content.cells,
            scope.keys,
            doc.content.cells,
          )
        : (doc?.content.cells.map(() => crypto.randomUUID()) ?? []);
    scope.deleted = [];
    setDocument(doc);
  }
  const initialKernel = initial && connection ? preferredKernel(connection.kernels, initial) : "";
  const [kernelName, setKernelName] = useState(initialKernel);
  const [hasKernel, setHasKernel] = useState(false);
  const [localHints, setLocalHints] = useState(() => {
    try { return localStorage.getItem("miracle.jupyter.localHints") === "1"; }
    catch { return false; }
  });
  const kernelGeneration = scope.kernelGeneration;
  const [busy, setBusy] = useState("");
  const [runningCell, setRunningCell] = useState<number | null>(null);
  const [preparingCell, setPreparingCell] = useState<number | null>(null);
  const [queuedCells, setQueuedCells] = useState<number[]>([]);
  const [runCompletion, setRunCompletion] = useState<RunCompletion>();
  const [interrupting, setInterrupting] = useState(false);
  const [failure, setFailure] = useState<{
    kind: string;
    message: string;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [checkRemote, renderCheckRemote] = useState<{
    id: string;
    path: string;
    revision?: string;
  } | null>(null);
  function setCheckRemote(check: { id: string; path: string; revision?: string } | null) {
    scope.checkingRemote = check !== null;
    scope.checkingRevision = check?.revision;
    renderCheckRemote(check);
  }
  const [remoteNotice, setRemoteNotice] = useState("");
  const localEditVersion = useRef(0);
  const operation = useRef<symbol | null>(null);
  const dirty = Boolean(document && document.content !== savedContent);
  const base = connection ? connectionPath(connection.id) : "";

  useEffect(() => {
    scope.active = true;
    operation.current = null;
    setBusy("");
    setFailure(null);
    setSaving(false);
    setRenaming(false);
    setSaveError("");
    setRemoteNotice("");
    setCheckRemote(null);
    renderDocument(scope.document);
    renderSavedContent(scope.savedContent);
    setRunningCell(null);
    setPreparingCell(null);
    setQueuedCells([]);
    setRunCompletion(undefined);
    setHasKernel(false);
    setInterrupting(false);
    setKernelName(initialKernel);
    return () => {
      scope.active = false;
      for (const wake of scope.wake) wake();
      scope.run = null;
    };
  }, [scope]);
  // A local draft may have to wait for a claim or remote refresh before it
  // can be saved and submitted. Wake those jobs when the editor changes.
  useEffect(() => { for (const wake of scope.wake) wake(); });

  const path = document?.path;
  const lastModified = document?.last_modified;
  const project = useProjectSync();
  type AgentRun = { cellId?: string; status: CellRun["status"] };
  const [agentRuns, setAgentRuns] = useState<AgentRun[]>([]);
  useEffect(() => {
    setAgentRuns([]);
    if (!path || !connectionId || !project) return;
    let version = 0;
    function refresh() {
      const current = ++version;
      void api<AgentRun[]>(base + "/agent-executions?path=" + encodeURIComponent(path!))
        .then(rows => { if (current === version && Array.isArray(rows)) setAgentRuns(rows); })
        .catch(() => {});
    }
    const unsubscribe = project.subscribe(event => {
      const data = event.data as { agent?: boolean; path?: string } | undefined;
      if (event.type === "jupyter.execution" && event.entityId === connectionId && data?.agent && data.path === path)
        refresh();
    });
    const reconnect = project.onReconnect(refresh);
    refresh();
    return () => { version++; unsubscribe(); reconnect(); };
  }, [base, connectionId, path, project]);

  const target =
    path && connectionId
      ? { kind: "notebook" as const, connectionId, id: path }
      : undefined;
  const locks = useAgentWorkLocks();
  const agentWork = findAgentWork(locks, target);
  function indexCellLocks(active: AgentEntityWork[], file?: string) {
    const cells = new Map<string, AgentEntityWork>();
    for (const work of active) {
      const t = work.target;
      if (t.kind !== "notebook-cell" || t.connectionId !== connectionId || t.path !== file) continue;
      const key = notebookCellLockId(t.id);
      if (!cells.has(key)) cells.set(key, work);
    }
    return cells;
  }
  const cellLocks = useMemo(() => indexCellLocks(locks, path), [locks, connectionId, path]);
  const tabWork = agentWork ?? cellLocks.values().next().value;
  const agentActive = !!tabWork || agentRuns.length > 0;
  useEffect(() => {
    if (agentActive) runCompletion?.dismiss();
  }, [agentActive, runCompletion]);
  const tabStatus: NotebookTabStatus | undefined = agentActive ? "agent"
    : runningCell !== null ? "running"
    : preparingCell !== null ? "preparing"
    : queuedCells.length ? "queued"
    : runCompletion?.status;
  function liveCellLocks() {
    const active = currentAgentWork(project), file = scope.document?.path;
    return active === locks && file === path ? cellLocks : indexCellLocks(active, file);
  }
  function cellWorkAt(index: number, current = false) {
    const relevant = current ? liveCellLocks() : cellLocks;
    const doc = scope.document, cell = doc?.content.cells[index];
    if (!doc || !cell || !relevant.size) return undefined;
    return relevant.get(notebookCellLockId(notebookCellId(cell, index, doc.last_modified)));
  }
  // An insertion or removal also moves every following cell to a different index.
  function shiftsLockedCell(from: number) {
    const active = liveCellLocks(), doc = scope.document;
    if (scope.run && scope.keys.some((key, index) => index >= from && scope.run?.jobs.has(key))) return true;
    return !!doc && !!active.size && doc.content.cells.some((cell, i) =>
      i >= from && active.has(notebookCellLockId(notebookCellId(cell, i, doc.last_modified))));
  }
  const previouslyLocked = useRef<typeof target>(undefined);
  useEffect(() => {
    const previous = previouslyLocked.current;
    previouslyLocked.current = agentWork ? target : undefined;
    if (
      previous &&
      !agentWork &&
      path === previous.id &&
      connectionId === previous.connectionId
    )
      setCheckRemote({ id: connectionId, path });
  }, [agentWork, connectionId, path]);

  // A command already captured by a shortcut or pending kernel request can run
  // before React renders the lock received on the event stream.
  function agentEditing() {
    const doc = scope.document;
    return (
      !!doc &&
      !!findAgentWork(currentAgentWork(project), {
        kind: "notebook",
        connectionId,
        id: doc.path,
      })
    );
  }
  function lockedDraft(doc: JupyterNotebookModel) {
    if (agentEditing()) return true;
    const saved = scope.savedContent;
    if (!saved) return false;
    return currentAgentWork(project).some(({ target }) => {
      if (target.kind !== "notebook-cell" || target.connectionId !== connectionId || target.path !== doc.path)
        return false;
      const index = saved.cells.findIndex((cell, i) =>
        notebookCellLockMatches(target.id, notebookCellId(cell, i, doc.last_modified)));
      const previous = saved.cells[index], current = doc.content.cells[index];
      return !previous || !current || (previous !== current && !notebookCellsEqual(previous, current));
    });
  }
  useEffect(() => {
    if (
      !checkRemote ||
      connection?.id !== checkRemote.id ||
      path !== checkRemote.path ||
      (busy && !scope.run) ||
      saving
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    const editVersion = localEditVersion.current;
    void readNotebook(base, path, signal)
      .then((model) => {
        if (
          signal.aborted ||
          version !== scope.version ||
          scope.document?.path !== path
        )
          return;
        setCheckRemote(null);
        const attempted = scope.unconfirmedWrite;
        if (
          attempted?.path === path &&
          model.path === path &&
          notebookContentsEqual(model.content, attempted.content)
        ) {
          // A lost HTTP acknowledgement may follow a committed remote write.
          // Only the confirmed snapshot becomes clean. Keep intervening edits.
          scope.unconfirmedWrite = null;
          scope.rejectedWriteAt = undefined;
          scope.remoteConflict = false;
          scope.verifyRenamedContent = false;
          setSavedContent(attempted.content);
          setDocument({
            ...scope.document,
            last_modified: model.last_modified,
          });
          setSaveError("");
          setRemoteNotice("");
          return;
        }
        // A rerun after a kernel restart can write the same output and count.
        // Advance only if the event revision and the full saved data agree.
        const executionEcho = !scope.remoteConflict && model.last_modified === checkRemote.revision &&
          ((scope.run && [...scope.run.jobs.values()].some(job => job.sent)) || liveCellLocks().size > 0);
        if (
          (model.last_modified === lastModified || executionEcho ||
            scope.verifyRenamedContent) &&
          notebookContentsEqual(model.content, scope.savedContent)
        ) {
          scope.remoteConflict = false;
          if (scope.rejectedWriteAt && scope.rejectedWriteAt !== model.last_modified) {
            scope.rejectedWriteAt = undefined;
            setSaveError("");
          }
          if (scope.verifyRenamedContent || executionEcho) {
            scope.verifyRenamedContent = false;
            setDocument({
              ...scope.document,
              last_modified: model.last_modified,
            });
          }
          setRemoteNotice("");
        } else if (
          scope.verifyRenamedContent ||
          dirty ||
          (operation.current && !scope.run) ||
          editVersion !== localEditVersion.current
        ) {
          const merged = !scope.verifyRenamedContent && (!operation.current || scope.run) && scope.savedContent &&
            mergeSeparateCellEdits(scope.savedContent, scope.document.content, model.content,
              index => !!scope.run?.jobs.get(scope.keys[index])?.sent);
          if (merged) {
            scope.remoteConflict = false;
            scope.unconfirmedWrite = null;
            setSavedContent(model.content);
            setDocument({ ...model, content: merged });
            setSaveError("");
            setRemoteNotice("");
            return;
          }
          scope.remoteConflict = true;
          setRemoteNotice(
            scope.verifyRenamedContent
              ? "Содержимое переименованного ноутбука изменилось на сервере. Загрузите серверную версию перед сохранением."
              : "Ноутбук изменён на сервере. В редакторе остаются ваши правки.",
          );
        } else {
          if (scope.run) {
            // Refresh cell identities without invalidating the kernel or queued commands.
            if (!notebookContentsEqual(scope.savedContent, model.content)) scope.legacyEpoch++;
            scope.keys = refreshedCellKeys(scope.document.content.cells, scope.keys, model.content.cells);
            setDocument(model);
          } else replaceDocument(model);
          setSavedContent(model.content);
          setRemoteNotice("");
        }
      })
      .catch((error) => {
        if (signal.aborted || scope.document?.path !== path) return;
        setCheckRemote(null);
        setRemoteNotice(
          "Не удалось загрузить изменения ноутбука. " +
            (error instanceof Error ? error.message : String(error)),
        );
      });
    return () => controller.abort();
  }, [
    checkRemote,
    connection?.id,
    path,
    lastModified,
    base,
    dirty,
    busy,
    saving,
  ]);

  function onRemoteChange(id: string, change?: JupyterNotebookChange) {
    if (connection?.id !== id) return;
    if (!change || change.created || change.deleted)
      setRevision((current) => current + 1);
    const openPath = scope.openingPath ?? scope.document?.path;
    if (change?.deleted && openPath && projectPathContains(change.path, openPath)) {
      setCheckRemote(null);
      if (scope.document?.path === openPath)
        setDocument({ ...scope.document, writable: false });
      setRemoteNotice(
        "Ноутбук удалён на сервере. Содержимое открытой вкладки сохранено в редакторе.",
      );
      return;
    }
    if (!openPath || (change && change.path !== openPath)) return;
    if (change?.lastModified && !change.created) {
      if (change.lastModified === scope.document?.last_modified && !scope.verifyRenamedContent) return;
      if (
        scope.writeEchoes.delete(
          JSON.stringify([openPath, change.lastModified]),
        )
      )
        return;
      if (scope.write?.path === openPath) {
        // The server normally broadcasts our PUT before HTTP acknowledges it.
        scope.write.eventRevision = change.lastModified;
        return;
      }
    }
    setCheckRemote({ id, path: openPath, revision: change?.lastModified });
  }

  function followRename(change: JupyterNotebookRename | Pick<JupyterNotebookRename, "previousPath" | "path">) {
    const doc = scope.document;
    if (!doc || doc.path !== change.previousPath) return false;
    // A parent directory rename only changes this notebook's path. Only an
    // individual file rename carries comparable timestamps for the notebook.
    if ("lastModified" in change)
      scope.verifyRenamedContent ||=
        doc.last_modified !== change.previousLastModified ||
        doc.last_modified !== change.lastModified;
    setDocument({
      ...doc,
      name: "name" in change ? change.name : doc.name,
      path: change.path,
    });
    if (scope.verifyRenamedContent || scope.checkingRemote)
      setCheckRemote({ id: connectionId, path: change.path });
    return true;
  }

  async function reloadRemote() {
    if (scope.write) await scope.write.done;
    const document = currentDocument(false);
    if (
      !document ||
      operation.current ||
      (document.content !== scope.savedContent &&
        !window.confirm(
          "Загрузить версию с сервера и заменить несохранённые изменения?",
        ))
    )
      return;
    return perform("reload", async () => {
      const model = await readNotebook(base, document.path);
      if (!scope.active || scope.document?.path !== document.path) return;
      replaceDocument(model);
      setSavedContent(model.content);
      setRemoteNotice("");
      setCheckRemote(null);
    });
  }

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function flushBeforeReplace() {
    while (
      scope.active &&
      scope.document &&
      scope.document.content !== scope.savedContent
    ) {
      if (!(await save())) {
        return (
          scope.active &&
          window.confirm(
            "Не удалось сохранить ноутбук. Закрыть его без сохранения изменений?",
          )
        );
      }
      // Input and kernel results can arrive during an earlier PUT.
    }
    return scope.active;
  }

  async function perform(
    kind: string,
    work: (ticket: symbol) => Promise<void | boolean>,
  ) {
    // A restart can replace a hung execution. Other actions wait for the
    // current request, including an interrupt on its way to the same kernel.
    const previous = kind === "restart" ? scope.run : null;
    if (
      !scope.active ||
      !transport.active ||
      transport.busy ||
      transport.connection?.id !== scope.connectionId ||
      (operation.current && operation.current !== previous?.ticket)
    )
      return false;
    const ticket = Symbol(kind);
    transport.failure = null;
    operation.current = ticket;
    setBusy(kind);
    setFailure(null);
    try {
      const completed = await work(ticket);
      return (
        scope.active && operation.current === ticket && completed !== false
      );
    } catch (e) {
      if (scope.active && operation.current === ticket)
        setFailure({
          kind,
          message: e instanceof Error ? e.message : String(e),
        });
      return false;
    } finally {
      if (scope.active && operation.current === ticket) {
        if (previous && scope.run === previous) {
          // A failed restart leaves the old execution in control until its
          // reply arrives. The operator can interrupt it or retry the restart.
          operation.current = previous.ticket;
          setBusy(previous.kind);
          setInterrupting(previous.interrupt !== null);
        } else {
          operation.current = null;
          setBusy("");
          setRunningCell(null);
          setPreparingCell(null);
          setQueuedCells([]);
          setInterrupting(false);
        }
      }
    }
  }

  async function ensureKernel(path: string, name: string) {
    if (scope.kernelId) return scope.kernelId;
    if (!scope.starting) {
      const connectionId = scope.connectionId;
      scope.starting = api<{ id: string }>(
        base + "/kernels",
        post({ name, path }),
      )
        .then((kernel) => {
          if (
            scope.active &&
            connectionId &&
            scope.connectionId === connectionId
          ) {
            scope.kernelId = kernel.id;
            setHasKernel(true);
          }
          return kernel.id;
        })
        .catch((error) => {
          // A failing environment must not launch another process on every key.
          scope.automaticStartAfter = Date.now() + 15_000;
          throw error;
        })
        .finally(() => {
          scope.starting = null;
        });
    }
    return scope.starting;
  }

  function currentRuntime() {
    return (
      scope.active &&
      transport.active &&
      !transport.busy &&
      scope.version === version &&
      scope.kernelGeneration === kernelGeneration &&
      transport.connection?.id === scope.connectionId
    );
  }

  async function kernelHint<Kind extends keyof KernelHints>(
    kind: Kind,
    code: string,
    cursorPos: number,
    explicit: boolean,
    signal: AbortSignal,
  ) {
    if (
      !document ||
      agentEditing() ||
      !kernelName ||
      !currentRuntime() ||
      operation.current ||
      signal.aborted ||
      (!explicit && !scope.kernelId && (localHints || Date.now() < scope.automaticStartAfter))
    )
      return null;
    const kernel = await ensureKernel(document.path, kernelName);
    if (
      !currentRuntime() ||
      scope.kernelId !== kernel ||
      operation.current ||
      signal.aborted
    )
      return null;
    const reply = await api<KernelHints[Kind]>(
      base + "/kernels/" + encodeURIComponent(kernel) + "/" + kind,
      { ...post({ code, cursorPos }), signal },
    );
    return currentRuntime() &&
      scope.kernelId === kernel &&
      !operation.current &&
      !signal.aborted
      ? reply
      : null;
  }

  async function releaseKernel() {
    // A completion may have requested the first kernel just before a
    // notebook or kernel switch. Release that kernel before changing documents.
    if (scope.starting) await scope.starting.catch(() => {});
    if (!scope.kernelId) return;
    await api(`${base}/kernels/${encodeURIComponent(scope.kernelId)}`, {
      method: "DELETE",
    });
    scope.kernelId = "";
    scope.unconfirmedRuns.clear();
    if (scope.active) setHasKernel(false);
  }

  async function closeNotebook() {
    if (!currentDocument(false)) return false;
    if (!(await flushBeforeReplace())) return false;
    return perform("close", async () => {
      await releaseKernel();
      if (!scope.active) return;
      replaceDocument(null);
      setSavedContent(null);
      setRemoteNotice("");
      setCheckRemote(null);
      setKernelName("");
    });
  }

  async function loadNotebook(
    path: string,
    create = false,
    initial?: JupyterNotebookModel,
  ) {
    if (!connection || operation.current) return false;
    if (!create && scope.document?.path === path) return true;
    if (scope.document && !(await flushBeforeReplace())) return false;
    scope.openingPath = create ? null : path;
    setCheckRemote(null);
    return perform(create ? "create" : "open", async () => {
      const loaded = create
        ? await api<JupyterNotebookModel>(base + "/contents", post({ path }))
        : (initial ?? (await readNotebook(base, path)));

      if (create && scope.active) setRevision((value) => value + 1);
      if (create || initial) validateNotebook(loaded);
      const model = create || initial ? prepareNotebook(loaded) : loaded;
      if (!scope.active) return;
      await releaseKernel();
      if (!scope.active) return;
      replaceDocument(model);
      setSavedContent(model.content);
      setRemoteNotice("");
      scope.automaticStartAfter = 0;
      setKernelName(preferredKernel(connection.kernels, model));
    }).finally(() => {
      scope.openingPath = null;
    });
  }

  async function chooseKernel(name: string) {
    const document = currentDocument(false);
    const spec = connection?.kernels.find((item) => item.name === name);
    if (!document || !spec || !currentRuntime() || agentEditing()) return false;
    if (name === kernelName) return true;
    if (
      scope.kernelId &&
      !window.confirm("Сменить ядро? Переменные текущего ядра будут потеряны.")
    )
      return false;
    return perform("kernel", async () => {
      scope.kernelGeneration++;
      await releaseKernel();
      if (!scope.active) return;
      scope.automaticStartAfter = 0;
      setKernelName(name);
      const current = scope.document;
      if (current && current.writable !== false && !agentEditing()) {
        setDocument({
          ...current,
          content: withKernel(current.content, spec),
        });
      }
    });
  }

  // Keep the command target synchronous: a keyboard chord or a run-followed-by-
  // insert may issue two operations before React commits the next render.
  function currentDocument(writable = true, allowedTicket?: symbol) {
    const doc = scope.document;
    if (
      !doc ||
      !scope.active ||
      !transport.active ||
      transport.busy ||
      transport.connection?.id !== scope.connectionId ||
      scope.version !== version ||
      (operation.current && operation.current !== allowedTicket) ||
      (writable && (doc.writable === false || agentEditing()))
    )
      return null;
    return doc;
  }
  function setCells(
    doc: JupyterNotebookModel,
    cells: JupyterCell[],
    keys = scope.keys,
  ) {
    localEditVersion.current++;
    scope.keys = keys;
    setDocument({ ...doc, content: { ...doc.content, cells } });
  }
  function editCell(index: number, source: string) {
    const doc = currentDocument(true, scope.run?.ticket),
      cell = doc?.content.cells[index];
    if (!doc || !cell || cellWorkAt(index, true) || sourceText(cell.source) === source) return;
    const cells = [...doc.content.cells];
    cells[index] = { ...cell, source };
    setCells(doc, cells);
  }
  function insertCell(index: number, template?: JupyterCell) {
    const doc = currentDocument(true, scope.run?.ticket);
    if (
      !doc ||
      !Number.isInteger(index) ||
      index < 0 ||
      shiftsLockedCell(index) ||
      index > doc.content.cells.length
    )
      return false;
    const cells = [...doc.content.cells],
      keys = [...scope.keys];
    cells.splice(index, 0, prepareCell(newCell(doc.content.nbformat_minor, template)));
    keys.splice(index, 0, crypto.randomUUID());
    setCells(doc, cells, keys);
    return true;
  }
  function addCell() {
    return insertCell(scope.document?.content.cells.length ?? 0);
  }
  function deleteCell(index: number) {
    const doc = currentDocument(true, scope.run?.ticket),
      cell = doc?.content.cells[index];
    if (!doc || !cell || shiftsLockedCell(index)) return false;
    const cells = [...doc.content.cells],
      keys = [...scope.keys];
    scope.deleted.push({
      cell,
      index,
      key: keys[index],
      before: keys[index - 1],
      after: keys[index + 1],
    });
    if (scope.deleted.length > 32) scope.deleted.shift();
    cells.splice(index, 1);
    keys.splice(index, 1);
    setCells(doc, cells, keys);
    return true;
  }
  function undoDeleteCell() {
    const doc = currentDocument(true, scope.run?.ticket);
    if (!doc) return null;
    const last = scope.deleted.at(-1);
    if (!last) return null;
    const cells = [...doc.content.cells],
      keys = [...scope.keys];
    const after = last.after ? keys.indexOf(last.after) : -1,
      before = last.before ? keys.indexOf(last.before) : -1;
    const index =
      after >= 0
        ? after
        : before >= 0
          ? before + 1
          : Math.min(last.index, cells.length);
    if (shiftsLockedCell(index)) return null;
    scope.deleted.pop();
    cells.splice(index, 0, last.cell);
    keys.splice(index, 0, last.key);
    setCells(doc, cells, keys);
    return index;
  }
  function copyCell(index: number) {
    const cell = currentDocument(false, scope.run?.ticket)?.content.cells[index];
    if (!cell) return false;
    transport.clipboard = structuredClone(cell);
    return true;
  }
  function cutCell(index: number) {
    return !!currentDocument(true, scope.run?.ticket) && !shiftsLockedCell(index) && copyCell(index) && deleteCell(index);
  }
  function pasteCell(index: number, clipboardText?: string) {
    const cell = transport.clipboard;
    if (
      !cell ||
      (clipboardText !== undefined && clipboardText !== sourceText(cell.source))
    )
      return false;
    return insertCell(index, cell);
  }
  function changeCellType(index: number, type: "code" | "markdown") {
    const doc = currentDocument(true, scope.run?.ticket),
      cell = doc?.content.cells[index];
    if (!doc || !cell || cellWorkAt(index, true) || scope.run?.jobs.has(scope.keys[index])) return false;
    if (cell.cell_type !== type) {
      const cells = [...doc.content.cells];
      cells[index] = asCellType(cell, type);
      setCells(doc, cells);
    }
    return true;
  }
  function moveCell(index: number, direction: -1 | 1) {
    const doc = currentDocument(true, scope.run?.ticket),
      to = index + direction;
    if (scope.run?.jobs.has(scope.keys[index]) || scope.run?.jobs.has(scope.keys[to])) return false;
    if (!doc?.content.cells[index] || !doc.content.cells[to] || cellWorkAt(index, true) || cellWorkAt(to, true)) return false;
    const cells = [...doc.content.cells],
      keys = [...scope.keys];
    [cells[index], cells[to]] = [cells[to], cells[index]];
    [keys[index], keys[to]] = [keys[to], keys[index]];
    setCells(doc, cells, keys);
    return true;
  }
  function splitCell(index: number, pos: number) {
    const doc = currentDocument(true, scope.run?.ticket),
      cell = doc?.content.cells[index];
    if (!doc || !cell || shiftsLockedCell(index)) return false;
    const split = splitNotebookCell(cell, doc.content.nbformat_minor, pos);
    if (!split) return false;
    const cells = [...doc.content.cells],
      keys = [...scope.keys];
    cells.splice(index, 1, ...split);
    keys.splice(index + 1, 0, crypto.randomUUID());
    setCells(doc, cells, keys);
    return true;
  }
  function mergeCellBelow(index: number) {
    const doc = currentDocument(true, scope.run?.ticket),
      first = doc?.content.cells[index],
      second = doc?.content.cells[index + 1];
    if (!doc || !first || !second || shiftsLockedCell(index)) return false;
    const merged = mergedCell(first, second);
    if (!merged) {
      setFailure({
        kind: "cells",
        message:
          "Ячейки содержат разные вложения с одинаковым именем. Переименуйте вложение перед объединением.",
      });
      return false;
    }
    const cells = [...doc.content.cells],
      keys = [...scope.keys];
    cells.splice(index, 2, merged);
    keys.splice(index + 1, 1);
    setCells(doc, cells, keys);
    return true;
  }
  function publishRuns(run: NotebookRun) {
    if (!scope.active || scope.run !== run) return;
    const queued: number[] = [];
    let running: number | null = null;
    let preparing: number | null = null;
    for (const job of run.jobs.values()) {
      if (job.cancelled) continue;
      const index = scope.keys.indexOf(job.key);
      if (index < 0) continue;
      if (job.status === "running") running = index;
      else if (job.status === "preparing" && preparing === null && running === null && !queued.length)
        preparing = index;
      else queued.push(index);
    }
    setQueuedCells(queued);
    setPreparingCell(preparing);
    setRunningCell(running);
    run.kind = run.runAll ? "runAll" : "execute";
    if (operation.current === run.ticket) setBusy(run.kind);
  }

  useEffect(() => {
    if (!project || !connectionId) return;
    const unsubscribe = project.subscribe((event) => {
      if (event.type !== "jupyter.execution" || event.entityId !== connectionId) return;
      const data = event.data as { mutationId?: string; kernelId?: string; status?: string };
      const run = scope.run;
      if (!run || data.kernelId !== scope.kernelId) return;
      const job = [...run.jobs.values()].find((item) => item.id === data.mutationId);
      if (job && (data.status === "queued" || data.status === "running")) {
        job.status = data.status;
        publishRuns(run);
      }
    });
    const reconnect = project.onReconnect(() => {
      const run = scope.run;
      if (!run) return;
      for (const job of run.jobs.values()) {
        if (!job.sent || !job.kernelId) continue;
        void api<{ status: string }>(executionUrl(job)).then(({ status }) => {
          if (scope.run === run && run.jobs.get(job.key) === job &&
              (status === "preparing" || status === "queued" || status === "running")) {
            job.status = status;
            publishRuns(run);
          }
        }).catch(() => {});
      }
    });
    return () => { unsubscribe(); reconnect(); };
  }, [scope, project, connectionId]);

  const runningJob = runningCell === null ? undefined : scope.run?.jobs.get(scope.keys[runningCell]);

  function executionUrl(job: CellRun) {
    return base + "/kernels/" + encodeURIComponent(job.kernelId!) + "/executions/" + encodeURIComponent(job.id);
  }

  // The addressed endpoint has already committed the output. Advance the saved
  // baseline as well as the live view so autosave only sends subsequent edits.
  function receiveExecution(job: CellRun, result: JupyterCellExecution, sentPath: string) {
    const doc = scope.document;
    if (!doc || doc.path !== sentPath) return;
    const index = scope.keys.indexOf(job.key);
    const cell = doc.content.cells[index], saved = scope.savedContent;
    if (!cell || !saved) return;
    if (result.persisted && doc.last_modified === result.lastModified) return;
    if (doc.last_modified !== result.previousLastModified || !saved.cells[index] ||
        notebookCellId(saved.cells[index], index, doc.last_modified) !== result.previousCellId ||
        sourceText(saved.cells[index].source) !== result.source) {
      setCheckRemote({ id: connectionId, path: doc.path });
      return;
    }
    const outputs = prepareOutputs(result.outputs);
    const withOutput = (content: JupyterNotebook) => {
      const cells = [...content.cells];
      cells[index] = { ...cells[index], outputs, execution_count: result.executionCount };
      return { ...content, cells };
    };
    const baseline = withOutput(saved);
    if (scope.checkingRevision === result.lastModified) setCheckRemote(null);
    setSavedContent(baseline);
    setDocument({
      ...doc, last_modified: result.lastModified,
      content: doc.content === saved ? baseline : withOutput(doc.content),
    });
  }

  async function executeQueuedCell(run: NotebookRun, job: CellRun) {
    const valid = () => scope.active && scope.run === run && operation.current === run.ticket &&
      !run.stopped && !job.cancelled && currentRuntime();
    const before = scope.document!;
    const kernel = await ensureKernel(before.path, kernelName);
    const outstanding = scope.unconfirmedRuns.get(job.key);
    while (!outstanding && valid()) {
      const current = scope.document;
      if (!current) return false;
      if (scope.checkingRemote || (current.content !== scope.savedContent && lockedDraft(current))) {
        if (!scope.checkingRemote && job.status !== "queued") {
          job.status = "queued";
          publishRuns(run);
        }
        // Waiting is event driven. No polling of either Jupyter or the kernel.
        let wake!: () => void;
        await new Promise<void>((resolve) => { wake = resolve; scope.wake.add(wake); });
        scope.wake.delete(wake);
        continue;
      }
      if (scope.remoteConflict || scope.verifyRenamedContent)
        throw new Error("Проверьте изменения ноутбука на сервере перед выполнением.");
      if (saveableContent(current) === scope.savedContent && !scope.write) break;
      if (!(await savePending())) {
        if (scope.checkingRemote || (scope.document && lockedDraft(scope.document))) continue;
        throw new Error("Не удалось сохранить ноутбук перед выполнением ячейки.");
      }
    }
    if (!valid()) return false;
    const doc = scope.document!;
    const index = scope.keys.indexOf(job.key);
    const cell = doc.content.cells[index];
    if (!cell || cell.cell_type !== "code" || (!cell.id && scope.legacyEpoch !== job.legacyEpoch))
      throw new Error("Ячейка больше не доступна для выполнения.");
    const request = outstanding ?? { path: doc.path, cellId: notebookCellId(cell, index, doc.last_modified), mutationId: job.id };
    job.kernelId = kernel;
    job.sent = true;
    job.status = agentEditing() || cellWorkAt(index, true) ||
      [...run.jobs.values()].some((other) => other !== job && other.sent)
      ? "queued" : "running";
    publishRuns(run);
    const submit = async () => {
      const result = await api<JupyterCellExecution>(base + "/kernels/" + encodeURIComponent(kernel) + "/execute", post(request));
      if (!result?.lastModified || result.persisted === undefined)
        throw new TypeError("Сервер не подтвердил версию результата ячейки.");
      return result;
    };
    let result: JupyterCellExecution;
    try {
      try {
        result = await submit();
      } catch (error) {
        if (!(error instanceof TypeError) || !valid()) throw error;
        result = await submit();
      }
      scope.unconfirmedRuns.delete(job.key);
    } catch (error) {
      if (error instanceof TypeError && scope.kernelId === kernel && scope.kernelGeneration === kernelGeneration) {
        // The request may already have reached Python. Rejoin it even if the
        // user edits this cell or its legacy revision changes while offline.
        scope.unconfirmedRuns.set(job.key, request);
        throw new Error("Нет подтверждения запуска. Восстановите соединение и нажмите «Выполнить», чтобы получить результат.");
      }
      scope.unconfirmedRuns.delete(job.key);
      throw error;
    }
    if (run.restart) await run.restart;
    if (!scope.active || scope.run !== run || scope.kernelGeneration !== kernelGeneration || job.cancelled) return false;
    receiveExecution(job, result, request.path);
    if (jupyterExecutionFailed(result)) {
      run.result = "error";
      if (job.batch && !run.stopped)
        throw new Error(`Выполнение остановлено из-за ошибки в ячейке ${index + 1}.`);
    } else run.result ??= "success";
    return !run.stopped;
  }

  async function runCells(onlyIndex?: number, onStart?: () => void) {
    const previous = scope.run;
    const doc = currentDocument(false, previous?.ticket);
    if (!doc || !kernelName || !currentRuntime() || previous?.stopped ||
        (onlyIndex === undefined && previous)) return false;
    const indices = onlyIndex === undefined
      ? doc.content.cells.flatMap((cell, index) => cell.cell_type === "code" ? [index] : [])
      : doc.content.cells[onlyIndex]?.cell_type === "code" ? [onlyIndex] : [];
    const keys = indices.map((index) => scope.keys[index]);
    if (!keys.length || keys.some((key) => previous?.jobs.has(key))) return false;
    // At the last cell, navigation can append the next draft before the run locks the structure.
    onStart?.();
    if (!previous) setRunCompletion(undefined);
    const run: NotebookRun = previous ?? {
      kind: "execute", ticket: Symbol("execute"), stopped: false, jobs: new Map(),
      batches: 0, runAll: false, interrupt: null,
    };
    scope.run = run;
    operation.current = run.ticket;
    run.batches++;
    if (onlyIndex === undefined) run.runAll = true;
    const batch = keys.map((key) => {
      const job: CellRun = {
        key, id: scope.unconfirmedRuns.get(key)?.mutationId ?? crypto.randomUUID(), sent: false, status: "preparing", cancelled: false,
        batch: onlyIndex === undefined, legacyEpoch: scope.legacyEpoch,
      };
      run.jobs.set(key, job);
      return job;
    });
    setFailure(null);
    publishRuns(run);
    try {
      let completed = false;
      for (const job of batch) {
        if (run.stopped || scope.run !== run) return false;
        if (job.cancelled) continue;
        try {
          if (await executeQueuedCell(run, job)) completed = true;
          else if (!job.cancelled) return false;
        } catch (error) {
          if ((error as {code?: string})?.code !== "NOTEBOOK_EXECUTION_CANCELLED" && !job.cancelled) throw error;
        }
        if (run.jobs.get(job.key) === job) run.jobs.delete(job.key);
        publishRuns(run);
      }
      return completed;
    } catch (error) {
      if (scope.active && scope.run === run && !run.stopped) {
        run.result = "error";
        setFailure({ kind: onlyIndex === undefined ? "runAll" : "execute",
          message: error instanceof Error ? error.message : String(error) });
      }
      return false;
    } finally {
      for (const job of batch)
        if (run.jobs.get(job.key) === job) run.jobs.delete(job.key);
      if (run.interrupt) await run.interrupt;
      run.batches--;
      if (onlyIndex === undefined) run.runAll = false;
      if (scope.active && scope.run === run) {
        publishRuns(run);
        if (!run.batches && operation.current === run.ticket) {
          // A series of manual submissions shares one indicator until the
          // last batch settles. Cancellation alone has no result to announce.
          if (!run.stopped && run.result) {
            const completion: RunCompletion = {
              status: run.result,
              dismiss: () => setRunCompletion(current => current === completion ? undefined : current),
            };
            setRunCompletion(completion);
          }
          scope.run = null;
          operation.current = null;
          setBusy("");
          setInterrupting(false);
        }
      }
    }
  }

  async function cancelQueuedJob(run: NotebookRun, job: CellRun) {
    if (job.cancelled) return true;
    if (job.sent) {
      const { cancelled } = await api<{ cancelled: boolean }>(executionUrl(job), { method: "DELETE" });
      if (!cancelled) return false;
    }
    job.cancelled = true;
    if (run.jobs.get(job.key) === job) run.jobs.delete(job.key);
    for (const wake of scope.wake) wake();
    publishRuns(run);
    return true;
  }
  async function cancelQueuedCell(index: number) {
    const run = scope.run, job = run?.jobs.get(scope.keys[index]);
    if (!run || !job) return;
    try {
      await cancelQueuedJob(run, job);
    } catch (error) {
      if (scope.run === run) setFailure({ kind: "execute", message: String(error) });
    }
  }

  async function interrupt(): Promise<boolean> {
    const run = scope.run;
    if (!currentRuntime() || !run || operation.current !== run.ticket) return false;
    if (run.interrupt) return run.interrupt;
    run.stopped = true;
    setInterrupting(true);
    for (const wake of scope.wake) wake();
    const stop = async () => {
      await Promise.all([...run.jobs.values()].map(async (job) => {
        const kernel = job.kernelId;
        if (!job.sent || !kernel) { await cancelQueuedJob(run, job); return; }
        const signal = () => api<{ interrupted: boolean }>(
          base + "/kernels/" + encodeURIComponent(kernel) + "/interrupt", post({ mutationId: job.id }),
        );
        if (job.status === "running" && (await signal()).interrupted !== false) return;
        if (!(await cancelQueuedJob(run, job))) await signal();
      }));
      return true;
    };
    run.interrupt = stop().catch((error) => {
      run.interrupt = null;
      if (scope.active && scope.run === run) {
        setInterrupting(false);
        setFailure({ kind: "interrupt", message: error instanceof Error ? error.message : String(error) });
      }
      return false;
    });
    return run.interrupt;
  }

  async function restartKernel() {
    const kernel = scope.kernelId;
    const run = scope.run;
    if (
      !kernel ||
      !currentRuntime() ||
      (run && operation.current !== run.ticket)
    )
      return false;
    const restart = perform("restart", async () => {
      if (run) {
        run.stopped = true;
        if (run.interrupt) await run.interrupt;
      }
      if (!scope.active || scope.kernelId !== kernel) return false;
      await api(`${base}/kernels/${encodeURIComponent(kernel)}/restart`, {
        method: "POST",
      });
      scope.kernelGeneration++;
      scope.unconfirmedRuns.clear();
      if (scope.run === run) scope.run = null;
    });
    if (run) run.restart = restart;
    return restart;
  }

  async function shutdownKernel() {
    if (!scope.kernelId || !currentRuntime()) return false;
    return perform("shutdown", async () => {
      scope.kernelGeneration++;
      await releaseKernel();
      // Respect Stop until the user runs a cell or explicitly requests completion.
      scope.automaticStartAfter = Infinity;
    });
  }

  // Keep the submitted source on disk until Python has committed its output.
  // A sibling can still save and run without sending the in-flight cell draft.
  function saveableContent(doc: JupyterNotebookModel): JupyterNotebook {
    const saved = scope.savedContent, run = scope.run;
    if (!run || !saved || doc.content === saved) return doc.content;
    let cells: JupyterCell[] | undefined;
    for (const job of run.jobs.values()) {
      if (!job.sent) continue;
      const index = scope.keys.indexOf(job.key);
      const previous = saved.cells[index], current = doc.content.cells[index];
      if (!previous || !current || previous === current ||
          sourceText(previous.source) === sourceText(current.source)) continue;
      cells ??= [...doc.content.cells];
      cells[index] = previous;
    }
    if (!cells) return doc.content;
    if (cells.length === saved.cells.length && doc.content.metadata === saved.metadata &&
        cells.every((cell, index) => cell === saved.cells[index])) return saved;
    return { ...doc.content, cells };
  }

  function writableSnapshot() {
    if (
      scope.rename ||
      scope.verifyRenamedContent ||
      scope.remoteConflict ||
      scope.checkingRemote ||
      (scope.document && scope.document.content !== scope.savedContent && lockedDraft(scope.document))
    )
      return null;
    const doc = currentDocument(true, scope.run?.ticket);
    if (!doc) return null;
    const content = saveableContent(doc);
    return content === doc.content ? doc : { ...doc, content };
  }

  async function save(): Promise<boolean> {
    const ok = await savePending();
    return ok && (!scope.run || !scope.document || saveableContent(scope.document) === scope.document.content);
  }

  async function savePending(): Promise<boolean> {
    if (scope.rename) await scope.rename.catch(() => {});
    const snapshot = writableSnapshot();
    if (!snapshot) return false;
    if (scope.write) {
      // Multiple explicit saves join this write and flush only the latest draft.
      const current = scope.write;
      current.queued ??= current.done.then((ok) => ok && savePending());
      return current.queued;
    }
    if (snapshot.content === scope.savedContent) return true;
    setSaving(true);
    setSaveError("");
    const body = notebookWriteBody(snapshot);
    const put = (body: string | Blob) =>
      api<{ lastModified: string }>(base + "/contents", { method: "PUT", body });
    const write: NotebookWrite = {
      path: snapshot.path,
      done: (typeof body === "string" ? put(body) : body.then(put))
        .then((result) => {
          if (!scope.active || scope.version !== version || !scope.document)
            return false;
          if (!result.lastModified)
            throw new Error(
              "Jupyter не подтвердил версию сохранённого ноутбука.",
            );
          scope.unconfirmedWrite = null;
          scope.rejectedWriteAt = undefined;
          setSavedContent(snapshot.content);
          const current = scope.document;
          if (current.path === snapshot.path && !scope.verifyRenamedContent) {
            // Edits and execution output received during the PUT belong to the
            // next write. Adopt only the revision from this response.
            setDocument({ ...current, last_modified: result.lastModified });
            if (write.eventRevision !== result.lastModified) {
              // A disconnected event stream can miss echoes indefinitely.
              if (scope.writeEchoes.size === 32)
                scope.writeEchoes.delete(
                  scope.writeEchoes.values().next().value!,
                );
              scope.writeEchoes.add(
                JSON.stringify([current.path, result.lastModified]),
              );
              if (write.eventRevision)
                setCheckRemote({ id: connectionId, path: current.path });
            }
          } else {
            scope.verifyRenamedContent = true;
            setCheckRemote({ id: connectionId, path: current.path });
          }
          return true;
        })
        .catch((error: unknown) => {
          if (scope.active && scope.version === version && scope.document) {
            const conflict = (error as { status?: number })?.status === 409;
            if (conflict) scope.rejectedWriteAt = snapshot.last_modified;
            // A revision rejection definitively excludes this PUT. An earlier
            // network failure may still correspond to the version now on disk.
            if (!conflict || !scope.unconfirmedWrite)
              scope.unconfirmedWrite = snapshot;
            setSaveError(
              error instanceof Error ? error.message : String(error),
            );
            if (conflict || write.eventRevision) {
              scope.remoteConflict = true;
              setCheckRemote({ id: connectionId, path: scope.document.path });
            }
          }
          return false;
        })
        .finally(() => {
          if (scope.write === write) scope.write = null;
          if (scope.active) setSaving(false);
        }),
    };
    scope.write = write;
    return write.done;
  }

  function withRename(
    path: string,
    send: (revision: string) => Promise<JupyterNotebookRename>,
  ) {
    if (scope.rename)
      throw new Error("Переименование ноутбука уже выполняется.");
    setRenaming(true);
    async function move() {
      if (scope.write) await scope.write.done;
      const current = scope.document;
      if (!scope.active || current?.path !== path)
        throw new Error("Ноутбук уже закрыт или переименован.");
      return send(current.last_modified);
    }
    scope.rename = move().finally(() => {
      scope.rename = null;
      if (scope.active) setRenaming(false);
    });
    return scope.rename;
  }
  const snapshot = !renaming && writableSnapshot();
  const canSave = !!snapshot && (!dirty || snapshot.content !== scope.savedContent);
  const persistenceError =
    saveError ||
    (dirty && (scope.remoteConflict || scope.verifyRenamedContent)
      ? remoteNotice
      : "");
  const status: SaveStatus = saving
    ? "saving"
    : persistenceError
      ? "error"
      : dirty
        ? "pending"
        : "saved";
  const autosaveInterval = useAutosaveInterval("notebooks");
  const saveLatest = useEffectEvent(() => {
    if (!scope.write) void save();
  });
  useEffect(() => {
    if (autosaveInterval === null || !dirty || !canSave || saveError) return;
    // Keystrokes and incoming cell outputs leave the deadline intact.
    const timer = window.setInterval(saveLatest, autosaveInterval);
    return () => window.clearInterval(timer);
  }, [scope, path, version, dirty, canSave, saveError, autosaveInterval]);

  return {
    connection,
    document,
    busy: transport.busy || busy,
    agentWork,
    tabWork,
    tabStatus,
    runCompletion,
    cellWorkAt,
    hasCellWork: cellLocks.size > 0,
    selectedCellKey,
    selectCellKey,
    getCellReference,
    connectionFailure: transport.failure,
    error: transport.failure?.message ?? failure?.message ?? saveError,
    errorKind:
      transport.failure?.kind ??
      failure?.kind ??
      (saveError ? "save" : undefined),
    saveStatus: status,
    autosaveInterval,
    saveError: persistenceError,
    canSave,
    dirty,
    revision,
    remoteNotice,
    onRemoteChange,
    followRename,
    withRename,
    reloadRemote,
    kernelName,
    kernelGeneration,
    hasKernel,
    localHints,
    setLocalHints: (enabled: boolean) => {
      setLocalHints(enabled);
      try { localStorage.setItem("miracle.jupyter.localHints", enabled ? "1" : "0"); }
      catch { /* The preference still applies to the current editor. */ }
    },
    runningCell,
    preparingCell,
    runningOutputUrl: runningJob?.kernelId ? executionUrl(runningJob) : undefined,
    queuedCells,
    agentRuns,
    cancelQueuedCell,
    interrupting,
    connectionStatus: () => ({
      busy: !!operation.current || !!scope.write || !!scope.rename,
      dirtyPath:
        scope.document && scope.document.content !== scope.savedContent
          ? scope.document.path
          : undefined,
    }),
    closeNotebook,
    openNotebook: (path: string, initial?: JupyterNotebookModel) =>
      loadNotebook(path, false, initial),
    createNotebook: (directory: string) => loadNotebook(directory, true),
    chooseKernel,
    complete: (code: string, pos: number, explicit: boolean, signal: AbortSignal) =>
      kernelHint("complete", code, pos, explicit, signal),
    inspect: (code: string, pos: number, explicit: boolean, signal: AbortSignal) =>
      kernelHint("inspect", code, pos, explicit, signal),
    editCell,
    addCell,
    insertCell,
    deleteCell,
    undoDeleteCell,
    changeCellType,
    copyCell,
    cutCell,
    pasteCell,
    moveCell,
    mergeCellBelow,
    splitCell,
    cellKeys: scope.keys,
    isCellOrderCurrent: (rendered: readonly string[]) => rendered === scope.keys,
    canUndoDelete: scope.deleted.length > 0,
    runCell: (index: number, onStart?: () => void) => runCells(index, onStart),
    runAllCells: () => runCells(),
    restartKernel,
    shutdownKernel,
    save,
    interrupt,
  };
}

export function withConnection(
  editor: ReturnType<typeof useNotebookEditor>,
  session: NotebookConnection,
  editors: ReturnType<typeof useNotebookEditor>[],
) {
  const { connectionStatus, ...workspace } = editor;
  return {
    ...workspace,
    canDisconnect:
      !session.scope.busy &&
      !editors.some((slot) => slot.connectionStatus().busy),
    revision: editors.reduce((revision, slot) => revision + slot.revision, 0),
    connect: session.connect,
    disconnect: (dirtyFiles?: readonly string[]) =>
      workspace.connection?.id === session.scope.connection?.id
        ? session.disconnect(
            editors.map((slot) => slot.connectionStatus()),
            dirtyFiles,
          )
        : Promise.resolve(false),
  };
}

export function useJupyterNotebook(workspaceId: string) {
  const session = useJupyterConnection(workspaceId);
  const editor = useNotebookEditor(session);
  return withConnection(editor, session, [editor]);
}

export type NotebookWorkspace = ReturnType<typeof useJupyterNotebook>;
