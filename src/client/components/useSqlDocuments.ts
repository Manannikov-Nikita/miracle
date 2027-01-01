import { mapMarkdownPosition, markdownResultPosition } from "../board/markdown-live-preview";
import { formatMarkdownResult, insertMarkdownResult, isMarkdownFile, type MarkdownResult } from "../../shared/markdown-result";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFileAutosave } from "../use-file-autosave";
import { disposeEditorModel, getEditorModel } from "./DeferredEditor";
import { createSqlModelRetention } from "./sql-model-retention";
import type { TabStatus } from "./TabStatus";
import type {
  DateRangeOptions,
  QueryRun,
  QuerySource,
  QueryDocument,
  ResultSet,
} from "../../shared/types";
import type { BoardSqlSource, EditorDocument } from "../../shared/agents";
import { useCanvasWorkspace } from "../canvas-workspace";
import {
  MAX_SQL_FILE_CHARACTERS,
  type ProjectFileDeletion,
  type ProjectFileMove,
  type ProjectTextFile,
} from "../../shared/project-files";
import type { TextSearchNavigationRequest } from "../../shared/workspace-search";
import { duckDBExportFolder } from "../../shared/query-exports";
import { LOCAL_DUCKDB_ID } from "../../shared/local-duckdb";
import { api, ApiRequestError, json, readEditorRun } from "../api";
import {
  editorModelPath,
  isSqlProjectFile,
  loadProjectFileDrafts,
  projectDraftContent,
  projectPathContains,
  projectPathsOverlap,
  type ProjectFileDeleter,
  type ProjectFileDraft,
  type ProjectFileMover,
} from "../project-file-drafts";
import type { MarkdownEditorSnapshot } from "../board/MarkdownEditor";
import { describeError } from "../error-message";
import { recoveryFileKey } from "../agents/editor-recovery";
import {
  documentToTab,
  acknowledgeEditor,
  type EditorTab as Tab,
} from "../agents/editor-sync";
import { recoveryKey, useEditorSync } from "../agents/useEditorSync";
import { useProjectSync } from "../agents/ProjectSync";
import {
  currentAgentWork,
  editorAgentWork,
  useAgentWorkLocks,
} from "../agents/useAgentWork";
import { createSqlMetadataLoader } from "../sql-completion";
import {
  placeSqlDocument,
  readSqlColumnLayout,
  remapSqlDocument,
  SQL_COLUMN_IDS,
  sqlColumnValues,
  sqlDocumentColumn,
  type SqlDocumentDrop,
  type SqlColumnId,
} from "./sql-column-layout";
import type {
  SqlExplorerEditor,
  SqlWorkspaceProps as Props,
} from "./sql-workspace-types";

const queryStatuses = {
  running: { state: "running", label: "Запрос выполняется" },
  paused: { state: "paused", label: "Серия приостановлена" },
  cancelling: { state: "cancelling", label: "Остановка запроса" },
  completed: { state: "success", label: "Запрос выполнен" },
  failed: { state: "error", label: "Ошибка запроса" },
  cancelled: { state: "cancelled", label: "Запрос отменён" },
  interrupted: { state: "interrupted", label: "Запрос прерван" },
} satisfies Record<QueryRun["status"], TabStatus>;
const inProgress = (run?: QueryRun) =>
  run?.status === "running" || run?.status === "cancelling" || run?.status === "paused";

function loadTabs(key: string): Tab[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(stored) && stored.length ? stored : [];
  } catch {
    return [];
  }
}
interface PendingTab {
  id: string;
  queryId?: string;
  visibleBefore?: Set<string>;
}
function pendingTabMatches(
  pending: PendingTab,
  tab: Pick<Tab, "id" | "queryId" | "projectPath">,
) {
  return (
    !pending.visibleBefore?.has(tab.id) &&
    (pending.id === tab.id ||
      Boolean(
        pending.queryId && tab.projectPath && pending.queryId === tab.queryId,
      ))
  );
}
export function useSqlDocuments(p: Props & { documents: EditorDocument[] }) {
  const [editorOverlays, setEditorOverlays] = useState<HTMLDivElement | null>(
    null,
  );
  useEffect(() => {
    // Monaco reads this host at construction. Keep floating widgets outside the
    // clipped resizable panels, while retaining Monaco's theme/style ancestor.
    const host = document.createElement("div");
    host.className = "monaco-editor vs-dark miracle-editor-overlays";
    document.body.append(host);
    setEditorOverlays(host);
    return () => host.remove();
  }, []);
  const exportFolder = duckDBExportFolder(p.connections);
  const storage = `miracle:sql-tabs:${p.workspaceId}`;
  const [files, setFiles] = useState<ProjectFileDraft[]>(() => {
    const open = new Set([
      ...p.documents.map((doc) => doc.id),
      ...loadTabs(recoveryKey(p.workspaceId)).map((tab) => tab.id),
    ]);
    return loadProjectFileDrafts(p.workspaceId).filter(
      (file) =>
        !isSqlProjectFile(file.path) ||
        open.has(file.id) ||
        file.deleted ||
        file.content !== file.savedContent,
    );
  });
  const restoredFiles = useRef(files);
  const filesRef = useRef(files);
  filesRef.current = files;
  const modelIds = useRef(new Map<string, string>());
  const modelPath = useCallback(
    (id: string) =>
      editorModelPath(p.workspaceId, modelIds.current.get(id) ?? id),
    [p.workspaceId],
  );
  const markdownSnapshots = useRef(new Map<string, MarkdownEditorSnapshot>());
  const markdownCarets = useRef(new Map<string, number>());
  const [resultReveal, setResultReveal] = useState<{id:string; position:number}>();
  const recoveryFailed = useRef(false);
  const [fileSaving, setFileSaving] = useState(new Set<string>());
  const fileSavingRef = useRef(new Map<string, { id: string; autosave?: Promise<boolean> }>());
  const [readOnlyFiles, setReadOnlyFiles] = useState(new Set<string>());
  const readOnlyFilesRef = useRef(new Set<string>());
  const fileMutationPaths = useRef(new Set<string>());
  const pathMutating = useCallback(
    (path: string) =>
      [...fileMutationPaths.current].some((root) =>
        projectPathsOverlap(root, path),
      ),
    [],
  );
  const pendingFileRefresh = useRef(new Set<string>());
  const fileRefreshVersions = useRef(new Map<string, number>());
  const refreshFile = useRef<(id: string) => Promise<void>>(async () => {});
  const [fileErrors, setFileErrors] = useState<Record<string, string>>({});
  const [closeFileId, setCloseFileId] = useState<string | null>(null);
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const initial = p.documents.map(documentToTab);
    const recovery = loadTabs(recoveryKey(p.workspaceId));
    // Keep pending local edits for reconciliation with the current documents.
    for (const tab of recovery) {
      const index = initial.findIndex((candidate) => candidate.id === tab.id);
      if (index < 0) initial.push(tab);
      else initial[index] = tab;
    }
    for (const file of files) {
      if (!isSqlProjectFile(file.path)) continue;
      const index = initial.findIndex((tab) => tab.id === file.id);
      if (index === -1) {
        initial.push({
          // Only disk recovery remains. Revision zero asks restore() to fork
          // this text into a new tab instead of recreating the closed editor.
          documentRevision: 0,
          id: file.id,
          name: file.name,
          sql: file.content,
          connectionId: p.activeConnectionId,
        });
      } else if (
        (file.deleted || file.content !== file.savedContent) &&
        file.content !== initial[index].sql &&
        !recovery.some((tab) => tab.id === file.id)
      ) {
        // File drafts predate editor revision tracking. Preserve the disk draft
        // as a local copy if the shared SQL changed while this window was closed.
        initial[index] = {
          ...initial[index],
          name: file.name,
          sql: file.content,
          documentRevision: undefined,
        };
      }
    }
    return initial;
  });
  const activeStorage = recoveryKey(p.workspaceId) + ":active";

  const layoutKey = activeStorage + ":columns";
  const [placement, setPlacement] = useState(() =>
    readSqlColumnLayout(
      layoutKey,
      localStorage.getItem(activeStorage) ??
        localStorage.getItem(storage + ":active") ??
        "",
      p.columns?.hosts.length ?? 1,
    ),
  );
  const placementRef = useRef(placement);
  placementRef.current = placement;
  const recent = useRef(sqlColumnValues(column =>
    placement.selected[column] ? [placement.selected[column]] : [],
  ));
  const columns = useRef(p.columns);
  columns.current = p.columns;
  const [focusRequest, setFocusRequest] = useState<{
    id: string;
    column: SqlColumnId;
  }>();
  const contexts = useRef<
    Partial<
      Record<
        SqlColumnId,
        () => { editorDocumentId?: string; selection?: string }
      >
    >
  >({});
  const selectDocument = (
    id: string,
    column: SqlColumnId,
    activate: ((column: SqlColumnId) => void) | null | undefined = columns
      .current?.onSelectFile,
  ) => {
    const current = placementRef.current;
    const previous = sqlDocumentColumn(current, id);
    const next = placeSqlDocument(current, id, column);
    if (previous !== column) {
      recent.current[previous] = recent.current[previous].filter(candidate => candidate !== id);
      if (current.selected[previous] === id) {
        const available = new Set(
          [...tabsRef.current, ...filesRef.current].map(doc => doc.id),
        );
        next.selected[previous] = recent.current[previous].find(candidate =>
          available.has(candidate) && sqlDocumentColumn(next, candidate) === previous,
        ) ?? "";
      }
    }
    recent.current[column] = [
      id,
      ...recent.current[column].filter((candidate) => candidate !== id),
    ];
    placementRef.current = next;
    setPlacement(next);
    activate?.(column);
  };
  function selectExplorerDocument(id: string, column: SqlColumnId, focus = true) {
    selectDocument(id, column, null);
    if (focus) setFocusRequest({ id, column });
    return id;
  }
  function openDocument(
    id: string,
    existing: boolean,
    requested?: SqlColumnId,
  ) {
    const layout = columns.current;
    const target = !layout
      ? 0
      : requested !== undefined
        ? requested
        : existing
          ? sqlDocumentColumn(placementRef.current, id)
          : layout.focused;
    selectDocument(id, target);
    if (layout && (target !== layout.focused || !layout.visible[target]))
      layout.onOpenBeside(target);
  }
  useEffect(() => {
    if (p.columns) localStorage.setItem(layoutKey, JSON.stringify(placement));
  }, [layoutKey, placement, Boolean(p.columns)]);
  function remapDocument(from: string, to: string) {
    const next = remapSqlDocument(placementRef.current, from, to);
    placementRef.current = next;
    setPlacement(next);
    for (const column of SQL_COLUMN_IDS)
      recent.current[column] = recent.current[column].map(id => id === from ? to : id).filter(Boolean);
  }
  const [batchRequest, setBatchRequest] = useState<{
    tabId: string;
    source: QuerySource;
    initial?: DateRangeOptions;
    alias?: string;
  } | null>(null);
  const [launchingTabs, setLaunchingTabs] = useState(new Set<string>());
  // A pending launch follows the local text if the user and another window edit it.
  const launchingRef = useRef(new Map<string, { id: string }>());
  const documentSync = useEditorSync(
    p.workspaceId,
    p.documents,
    tabs,
    setTabs,
    p.onNotify,
    (id) =>
      filesRef.current.find((file) => file.id === id && !file.deleted)?.path,
    (from, to) => {
      // Keep Monaco's model, undo stack and selection with the text being edited.
      modelIds.current.set(to, modelIds.current.get(from) ?? from);
      modelIds.current.set(from, to);
      remapDocument(from, to);
      setBatchRequest((batch) =>
        batch?.tabId === from ? { ...batch, tabId: to } : batch,
      );
      const launch = launchingRef.current.get(from);
      if (launch) {
        launchingRef.current.delete(from);
        launch.id = to;
        launchingRef.current.set(to, launch);
        setLaunchingTabs(new Set(launchingRef.current.keys()));
      }
      if (filesRef.current.some((file) => file.id === from)) {
        const next = filesRef.current.map((file) =>
          file.id === from ? { ...file, id: to } : file,
        );
        filesRef.current = next;
        setFiles(next);
        const write = fileSavingRef.current.get(from);
        if (write) {
          fileSavingRef.current.delete(from);
          write.id = to;
          fileSavingRef.current.set(to, write);
          setFileSaving(new Set(fileSavingRef.current.keys()));
        }
        if (pendingFileRefresh.current.delete(from))
          pendingFileRefresh.current.add(to);
        setCloseFileId((current) => (current === from ? to : current));
        setFileErrors((errors) => {
          if (!(from in errors)) return errors;
          const next = { ...errors, [to]: errors[from] };
          delete next[from];
          return next;
        });
      }
    },
    (tab) => {
      const file = filesRef.current.find((entry) => entry.id === tab.id);
      return Boolean(
        file &&
        isSqlProjectFile(file.path) &&
        (file.deleted || tab.sql !== file.savedContent),
      );
    },
  );
  const projectSync = useProjectSync();
  const canvases = useCanvasWorkspace();
  const locks = useAgentWorkLocks();
  const tabsRef = useRef(tabs);
  tabsRef.current = documentSync.sync.tabs;
  const sync = documentSync.sync;
  const modelRetention = useMemo(() => createSqlModelRetention(
    getEditorModel,
    path => sync.tabs.find(tab => modelPath(tab.id) === path)?.sql,
  ), [sync, modelPath]);
  useEffect(modelRetention.listen, [modelRetention]);
  // All SQL columns share the model registry. A conflict can pass the same
  // model (including its undo stack) to a different document before closing
  // the original tab. Compare actual URIs after committing all columns.
  const previousModels = useRef(new Set<string>());
  const ownersKey = JSON.stringify([files.map(f => f.id), tabs.map(t => t.id)]);
  useEffect(() => {
    const ids = new Set([...files, ...tabs].map(({ id }) => id));
    const paths = new Set([...ids].map(modelPath));
    for (const path of previousModels.current) {
      if (paths.has(path)) continue;
      modelRetention.cancel(path);
      disposeEditorModel(path);
    }
    previousModels.current = paths;
    for (const [id, alias] of modelIds.current)
      if (!ids.has(id) && !ids.has(alias)) modelIds.current.delete(id);
    for (const id of markdownSnapshots.current.keys())
      if (!ids.has(id)) markdownSnapshots.current.delete(id);
    for (const id of markdownCarets.current.keys())
      if (!ids.has(id)) markdownCarets.current.delete(id);
  }, [ownersKey, modelPath, modelRetention]);
  useEffect(() => () => {
    for (const path of previousModels.current) disposeEditorModel(path);
    previousModels.current.clear();
  }, []);
  const closingEditorTabs = useRef(
    new Map<string, Promise<string | undefined>>(),
  );
  const workForId = useCallback(
    (id: string) =>
      editorAgentWork(
        currentAgentWork(projectSync),
        tabsRef.current.find((tab) => tab.id === id) ?? { id },
        filesRef.current.find((file) => file.id === id && !file.deleted)?.path,
      ),
    [projectSync],
  );
  // A server event can deliver the incoming editor before its open request
  // returns. Keep that document in sync without publishing a tab in the default
  // column. Likewise, a successful replacement owns the old tab's slot while
  // the old document is being saved and closed.
  const heldTabs = useRef(new Set<PendingTab>());
  const [pendingTabs, setPendingTabs] = useState<PendingTab[]>([]);
  const cancelledEditors = useRef(new Set<string>());
  function holdTab(tab: PendingTab) {
    heldTabs.current.add(tab);
    setPendingTabs([...heldTabs.current]);
  }
  function showTab(tab: PendingTab) {
    if (!heldTabs.current.delete(tab)) return;
    if (mounted.current) setPendingTabs([...heldTabs.current]);
  }
  function isTabVisible(tab: Pick<Tab, "id" | "queryId" | "projectPath">) {
    return !pendingTabs.some((held) => pendingTabMatches(held, tab));
  }
  const textFiles = files.filter(
    (file) => !isSqlProjectFile(file.path) && isTabVisible(file),
  );
  const textFileIds = new Set(textFiles.map(file => file.id));
  const sqlTabs = tabs.filter(
    (tab) => isTabVisible(tab) && !textFileIds.has(tab.id),
  );
  const [searchReveal, setSearchReveal] = useState<
    (TextSearchNavigationRequest & { documentId: string }) | null
  >(null);
  const searchRequestSeen = useRef<string | null>(null);
  function finishSearchReveal(requestId: string, found: boolean) {
    if (p.searchNavigation?.requestId !== requestId) return;
    setSearchReveal(null);
    if (!found)
      p.onNotify(
        "Совпадение найдено в сохранённой версии; в открытом документе оно изменено.",
        "info",
      );
    p.onSearchNavigationConsumed?.(requestId);
  }
  const [results, setResults] = useState<Record<string, ResultSet>>({});
  // The editor document is autosaved even before a query is applied, and its
  // last result can be a selected fragment. Only the pinned SQL is a baseline.
  const [boardSql, setBoardSql] = useState<Record<string, string>>({});
  function rememberBoardSql(id: string, sql: string) {
    setBoardSql(current => current[id] === sql ? current : { ...current, [id]: sql });
  }
  function boardSourceChanged(tab: Tab) {
    return !!tab.boardSource && tab.sql.trim() !== boardSql[tab.boardSource.resultSetId]?.trim();
  }
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const [runs, setRuns] = useState<Record<string, QueryRun>>({});
  const runsRef = useRef(runs);
  runsRef.current = runs;
  // Restoring a finished run is not a new failure. Arm notifications only for
  // work launched here or observed in progress, and consume them once per run.
  const pendingRunErrors = useRef(new Set<string>());
  // Polls outlive tab switches. Each mounted column reports the query it shows.
  const visibleQueries = useRef(new Set<string>());
  const selectedLines = useRef(new Map<string, () => number | undefined>());
  // Only an explicit full-source execution in this window can replace the
  // snapshot. Restored runs, history tabs and selected snippets are previews.
  const sourceRuns = useRef(new Map<string, BoardSqlSource>());
  const [runActions, setRunActions] = useState<
    Record<string, "resume" | "cancel">
  >({});
  const runActionsRef = useRef(new Map<string, "resume" | "cancel">());
  const [runActionErrors, setRunActionErrors] = useState<
    Record<string, string>
  >({});
  const [trackingErrors, setTrackingErrors] = useState<
    Record<string, { message: string; paused: boolean }>
  >({});
  const [completions, setCompletions] = useState<
    Record<string, { runId?: string; status: TabStatus }>
  >({});
  useEffect(() => {
    if (!locks.length) return;
    for (const [tabId, completion] of Object.entries(completions))
      if (workForId(tabId)) completion.status.dismiss?.();
  }, [locks, completions, workForId]);
  function clearCompletion(tabId: string, expected?: TabStatus) {
    setCompletions((current) => {
      if (!current[tabId] || (expected && current[tabId].status !== expected)) return current;
      const next = { ...current };
      delete next[tabId];
      return next;
    });
  }
  function completeTab(tabId: string, runId: string | undefined, outcome: TabStatus) {
    // A previous run's timer must never dismiss a newer outcome in the same tab.
    const status: TabStatus = { ...outcome, dismiss: () => clearCompletion(tabId, status) };
    setCompletions((current) => ({ ...current, [tabId]: { runId, status } }));
  }
  function receiveRun(tabId: string, run: QueryRun, launched = false) {
    const previous = runsRef.current[tabId];
    runsRef.current = { ...runsRef.current, [tabId]: run };
    setRuns((current) => ({ ...current, [tabId]: run }));
    // A launch may already be finished when POST returns. A terminal snapshot
    // read from history, or a duplicate poll after dismissal, is not a new event.
    if (!inProgress(run) && (launched || (previous?.id === run.id && inProgress(previous))))
      completeTab(tabId, run.id, queryStatuses[run.status]);
  }
  function tabStatus(tabId: string): TabStatus | undefined {
    if (launchingTabs.has(tabId)) return { state: "preparing", label: "Запуск запроса" };
    if (runActions[tabId] === "resume")
      return { state: "preparing", label: "Возобновление запроса" };
    if (runActions[tabId] === "cancel") return queryStatuses.cancelling;
    const runId = openTabs.get(tabId)?.runId;
    const run = runs[tabId];
    if (runId && trackingErrors[tabId]) {
      return {
        state: "waiting",
        label: trackingErrors[tabId].paused
          ? "Не удалось обновить статус запроса"
          : "Ожидание ответа сервера",
      };
    }
    if (run && run.id === runId && inProgress(run)) return queryStatuses[run.status];
    const completion = completions[tabId];
    if (completion && completion.runId === runId) return completion.status;
  }
  const mounted = useRef(true);
  const completionMetadata = useMemo(
    () => createSqlMetadataLoader(p.metadata),
    [p.metadata],
  );
  const pollers = useRef(new Map<string, AbortController>());
  const trackedRuns = useRef(new Map<string, string>());
  const resultReads = useRef(new Map<string, {
    controller: AbortController;
    request: Promise<ResultSet>;
  }>());
  const viewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(viewTimer.current), []);
  const patch = useCallback(
    (id: string, values: Partial<Tab>) => {
      if ("sql" in values && readOnlyFilesRef.current.has(id)) return;
      const viewOnly = Object.keys(values).every(key => key === "cursor" || key === "scrollTop");
      if (!viewOnly && workForId(id)) return;
      const next = documentSync.sync.tabs.map((tab) =>
        tab.id === id ? { ...tab, ...values } : tab,
      );
      tabsRef.current = next;
      documentSync.sync.local(next);
      clearTimeout(viewTimer.current);
      // Retain every view change in memory without resetting autosave or
      // rewriting draft text for every scroll event. Text edits stay immediate.
      if (viewOnly)
        viewTimer.current = setTimeout(() => setTabs(documentSync.sync.tabs), 200);
      else setTabs(next);
    },
    [documentSync.sync, workForId],
  );
  const acknowledge = useCallback(
    (
      id: string,
      before: Tab,
      values: Partial<Tab>,
      identity: (keyof Tab)[],
    ) => {
      // Confirmations are not new user edits. Rebase only unchanged fields onto
      // the latest streamed document; the normal flush still honors its claim.
      const next = documentSync.sync.tabs.map((tab) =>
        tab.id === id ? acknowledgeEditor(tab, before, values, identity) : tab,
      );
      tabsRef.current = next;
      documentSync.sync.local(next);
      setTabs(next);
      return next.find((tab) => tab.id === id);
    },
    [documentSync.sync],
  );
  useEffect(() => {
    if (!projectSync) return;
    return projectSync.register("editor", {
      editorTabs: () => [
        ...tabsRef.current.flatMap((tab) => {
          const file = filesRef.current.find((item) => item.id === tab.id);
          if (file && (file.deleted || !isSqlProjectFile(file.path))) return [];
          return [
            file
              ? { id: file.id, name: file.name, path: file.path }
              : { id: tab.id, name: tab.name },
          ];
        }),
        ...filesRef.current
          .filter((file) => !file.deleted && !isSqlProjectFile(file.path))
          .map((file) => ({ id: file.id, name: file.name, path: file.path })),
      ],
      context: () => {
        const layout = columns.current;
        const column = layout?.focused ?? 0;
        if (layout ? !layout.visible[column] || layout.notebookActive?.[column] : p.visible === false) return {};
        return contexts.current[column]?.() ?? {};
      },
      flush: async (context) => {
        const editorDocumentId = context?.editorDocumentId
          ? await documentSync.sync.flushEditor(context.editorDocumentId)
          : undefined;
        // Native files are saved explicitly, so an @ reference must flush its
        // open draft before the agent reads the path. Other file drafts stay local.
        const paths = new Set(context?.filePaths || []);
        for (const tab of documentSync.sync.tabs) {
          if (
            tab.projectPath &&
            paths.has(tab.projectPath) &&
            tab.id !== editorDocumentId
          )
            await documentSync.sync.flushEditor(tab.id);
        }
        for (const file of filesRef.current.filter(
          (item) => !item.deleted && paths.has(item.path),
        )) {
          const content = projectDraftContent(file, tabsRef.current);
          if (
            pathMutating(file.path) ||
            (content !== file.savedContent && !(await saveProjectFile(file.id)))
          )
            throw new Error(
              `Не удалось сохранить файл ${file.path} перед отправкой агенту. Проверьте черновик и повторите отправку.`,
            );
        }
        if (editorDocumentId) return { editorDocumentId };
      },
    });
  }, [projectSync, documentSync.sync, pathMutating, p.visible]);
  useEffect(() => {
    projectSync?.editorTabsChanged?.();
  }, [tabs, files, projectSync]);
  const lastRecovery = useRef<ProjectFileDraft[] | undefined>(undefined);
  useEffect(() => {
    const open = new Map(tabs.map((tab) => [tab.id, tab]));
    const recovery = files.flatMap((file) => {
      if (!isSqlProjectFile(file.path)) return [file];
      // The server owns native SQL tab membership. Remote deletion already
      // forked any unsaved disk text and transferred its binding to the copy.
      const tab = open.get(file.id);
      if (!tab) return [];
      return [tab.sql === file.content ? file : { ...file, content: tab.sql }];
    });
    if (
      recovery.length !== files.length ||
      recovery.some((file, index) => file !== files[index])
    ) {
      filesRef.current = recovery;
      setFiles(recovery);
    }
    // Cursor moves, execution status and server acknowledgements also update
    // tabs. Avoid serializing unrelated file contents on each of those edits.
    const previous = lastRecovery.current;
    if (previous?.length === recovery.length &&
        previous.every((file, index) => file === recovery[index])) return;
    try {
      localStorage.setItem(
        recoveryFileKey(p.workspaceId),
        JSON.stringify(recovery),
      );
      lastRecovery.current = recovery;
      recoveryFailed.current = false;
    } catch {
      if (!recoveryFailed.current) {
        recoveryFailed.current = true;
        p.onNotify(
          "Не удалось сохранить копию черновиков в браузере. Скачайте черновики или сохраните файлы на диск перед закрытием страницы.",
          "error",
        );
      }
    }
  }, [files, tabs, p.workspaceId]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (
        files.some(
          (file) =>
            (file.deleted && recoveryFailed.current) ||
            projectDraftContent(file, tabsRef.current) !== file.savedContent,
        )
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [files]);
  async function applySourceRun(tab: Tab, runId: string, target: BoardSqlSource, sql: string) {
    try {
      const handle = canvases?.getCanvas(target.kind, target.boardId);
      if (handle?.destination()?.boardId === target.boardId) await handle.flush?.();
      const { resultSetId } = await api<{ resultSetId: string }>(
        `/api/boards/${encodeURIComponent(target.boardId)}/sql-result`,
        {
          method: "POST",
          body: json({ nodeId: target.nodeId, previousResultSetId: target.resultSetId, runId }),
        },
      );
      if (!mounted.current) return;
      rememberBoardSql(resultSetId, sql);
      acknowledge(tab.id, tab, { boardSource: { ...target, resultSetId } }, ["boardSource"]);
      p.onNotify(`Данные «${tab.name}» обновлены`, "success");
    } catch (error) {
      if (mounted.current)
        p.onNotify(`SQL выполнен. Таблица не обновлена. ${describeError(error).details}`, "error");
    }
  }
  async function track(tabId: string, id: string) {
    trackedRuns.current.set(tabId, id);
    pollers.current.get(tabId)?.abort();
    const controller = new AbortController();
    pollers.current.set(tabId, controller);
    const valid = () =>
      mounted.current &&
      !controller.signal.aborted &&
      pollers.current.get(tabId) === controller &&
      tabsRef.current.some((tab) => tab.id === tabId && tab.runId === id);
    let resultVersion = "";
    let failures = 0;
    const clearTrackingError = () =>
      setTrackingErrors((current) => {
        if (!current[tabId]) return current;
        const next = { ...current };
        delete next[tabId];
        return next;
      });
    clearTrackingError();
    const wait = (delay: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          controller.signal.removeEventListener("abort", abort);
          resolve();
        }, delay);
        const abort = () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        };
        controller.signal.addEventListener("abort", abort, { once: true });
      });
    try {
      while (valid()) {
        let delay = document.visibilityState === "hidden" ? 3_000 : 600;
        const requested = tabsRef.current.find((tab) => tab.id === tabId)!;
        try {
          const update = await readEditorRun(id, runsRef.current[tabId], controller.signal);
          if (!valid()) return;
          receiveRun(tabId, update);
          const terminal = !["running", "cancelling"].includes(update.status);
          if (!terminal) pendingRunErrors.current.add(id);
          if (
            update.resultSetId &&
            (update.batch || update.status === "completed")
          ) {
            const version = `${update.resultSetId}:${update.rowCount ?? ""}:${update.batch?.completed ?? ""}`;
            if (version !== resultVersion || terminal) {
              // Restoring a tab can restore its result and run concurrently.
              // Share immutable snapshots only. Date batches grow in place.
              const prior = resultsRef.current[tabId];
              const restored = update.batch ? undefined
                : prior?.id === update.resultSetId ? prior
                : resultReads.current.get(update.resultSetId)?.request;
              const saved = await (restored ?? api<ResultSet>(
                `/api/result-sets/${update.resultSetId}`,
                { signal: controller.signal },
              ));
              if (!valid()) return;
              resultVersion = version;
              setResults((current) => ({ ...current, [tabId]: saved }));
              acknowledge(tabId, requested, { resultSetId: saved.id }, [
                "runId",
              ]);
              const target = sourceRuns.current.get(id);
              if (target && update.status === "completed" && saved.columns.length) {
                sourceRuns.current.delete(id);
                await applySourceRun(requested, id, target, saved.source.sql);
              }
            }
          }
          failures = 0;
          clearTrackingError();
          if (terminal) {
            if (update.status !== "paused") sourceRuns.current.delete(id);
            const notifyError = pendingRunErrors.current.delete(id);
            if (
              notifyError &&
              !visibleQueries.current.has(tabId) &&
              (update.status === "failed" || update.status === "interrupted")
            )
              p.onNotify(update.error || "Запрос не завершён", "error", "query", tabId);
            return;
          }
        } catch (error) {
          if (!valid() || (error as Error).name === "AbortError") return;
          if (
            error instanceof ApiRequestError &&
            error.status === 404 &&
            !runsRef.current[tabId]
          )
            acknowledge(tabId, requested, { runId: undefined }, ["runId"]);
          failures++;
          const retryable =
            !(error instanceof ApiRequestError) ||
            error.status >= 500 ||
            [408, 429].includes(error.status);
          const paused = !retryable || failures >= 5;
          setTrackingErrors((current) => ({
            ...current,
            [tabId]: { message: describeError(error).details, paused },
          }));
          if (paused) return;
          delay = Math.min(5000, 600 * 2 ** (failures - 1));
        }
        await wait(delay);
      }
    } catch (error) {
      if ((error as Error).name !== "AbortError" && valid())
        p.onNotify(describeError(error).details, "error");
    } finally {
      if (pollers.current.get(tabId) === controller)
        pollers.current.delete(tabId);
    }
  }
  const trackingKey = JSON.stringify(tabs.map(t => [t.id, t.resultSetId, t.runId, t.boardSource?.resultSetId]));
  const openTabs = useMemo(() => new Map(tabs.map(t => [t.id, t])), [tabs]);
  // All columns render from the same snapshot. Event handlers still check
  // current locks and pending local edits through workForId at action time.
  const filesById = useMemo(() => new Map(files.map(file => [file.id, file])), [files]);
  function headerWorkForId(id: string) {
    if (!locks.length) return;
    const file = filesById.get(id);
    return editorAgentWork(locks, openTabs.get(id) ?? { id }, file?.deleted ? undefined : file?.path);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const c of pollers.current.values()) c.abort();
      for (const read of resultReads.current.values()) read.controller.abort();
      trackedRuns.current.clear();
      resultReads.current.clear();
    };
  }, []);
  useEffect(() => {
    // A result appearing in one tab must not restart any other tab's poller,
    // including the backoff for a transient failure or an explicit retry.
    const open = openTabs;
    const openRuns = new Set(tabs.map(t => t.runId));
    for (const id of pendingRunErrors.current)
      if (!openRuns.has(id)) pendingRunErrors.current.delete(id);
    for (const id of sourceRuns.current.keys())
      if (!openRuns.has(id)) sourceRuns.current.delete(id);
    const needed = new Set<string>();
    const pinned = new Set<string>();
    for (const [id, runId] of trackedRuns.current) {
      if (open.get(id)?.runId === runId) continue;
      pollers.current.get(id)?.abort();
      trackedRuns.current.delete(id);
    }
    for (const t of tabs) {
      if (t.runId && t.runId !== trackedRuns.current.get(t.id))
        void track(t.id, t.runId);
      if (t.resultSetId && results[t.id]?.id !== t.resultSetId)
        needed.add(t.resultSetId);
      if (t.boardSource) {
        const id = t.boardSource.resultSetId;
        pinned.add(id);
        if (boardSql[id] === undefined) needed.add(id);
      }
    }
    setBoardSql(current => Object.keys(current).every(id => pinned.has(id))
      ? current
      : Object.fromEntries(Object.entries(current).filter(([id]) => pinned.has(id))));
    for (const [id, read] of resultReads.current) {
      if (needed.has(id)) continue;
      read.controller.abort();
      resultReads.current.delete(id);
    }
    for (const id of needed) {
      if (resultReads.current.has(id)) continue;
      const controller = new AbortController();
      const read = {
        controller,
        request: api<ResultSet>(`/api/result-sets/${id}`, { signal: controller.signal }),
      };
      resultReads.current.set(id, read);
      void read.request
        .then(result => {
          if (controller.signal.aborted || !mounted.current) return;
          if (result.id === id && result.source && tabsRef.current.some(t => t.boardSource?.resultSetId === id))
            rememberBoardSql(id, result.source.sql);
          setResults(current => {
            const next = { ...current };
            for (const tab of tabsRef.current)
              if (tab.resultSetId === id && current[tab.id]?.id !== id)
                next[tab.id] = result;
            return next;
          });
        })
        .catch(() => {})
        .finally(() => {
          if (resultReads.current.get(id) === read) resultReads.current.delete(id);
        });
    }
    function retain<T>(values: Record<string, T>, keep: (tab: Tab, value: T) => boolean) {
      let next = values;
      for (const [id, value] of Object.entries(values)) {
        const tab = open.get(id);
        if (tab && keep(tab, value)) continue;
        if (next === values) next = { ...values };
        delete next[id];
      }
      return next;
    }
    setRuns(current => retain(current, (tab, run) => tab.runId === run.id));
    setCompletions(current => retain(current, (tab, completion) => tab.runId === completion.runId));
    setResults(current => retain(current, (tab, result) => tab.resultSetId === result.id));
    setTrackingErrors(current => retain(current, tab => !!tab.runId));
    setRunActionErrors(current => retain(current, tab => !!tab.runId));
  }, [trackingKey]);
  function appendTabs(added: Tab[]) {
    const next = [...documentSync.sync.tabs, ...added];
    tabsRef.current = next;
    documentSync.sync.local(next);
    setTabs(next);
  }
  function afterPendingClose(id: string | undefined, action: () => void) {
    const pending = id ? closingEditorTabs.current.get(id) : undefined;
    if (!pending) {
      action();
      return;
    }
    let cancelled = false;
    void pending.then(() => {
      if (!cancelled) action();
    });
    return () => {
      cancelled = true;
    };
  }
  // Keep the command id until the server confirms creation. A retry after a
  // lost response reuses the same editor and file, including in StrictMode.
  const creatingQueries = useRef(
    new Map<
      SqlColumnId,
      {
        input: string;
        id: string;
        pending?: Promise<EditorDocument | undefined>;
      }
    >(),
  );
  async function createSqlEditor(
    input:
      | { queryId: string }
      | (QuerySource & { name?: string; runId?: string; resultSetId?: string; boardSource?: BoardSqlSource }),
    column: SqlColumnId,
    requestId?: string,
    onRequest?: (id: string) => void,
  ) {
    const key = json(input);
    let command = creatingQueries.current.get(column);
    if (!command || command.input !== key) {
      command = { input: key, id: requestId ?? crypto.randomUUID() };
      creatingQueries.current.set(column, command);
    }
    onRequest?.(command.id);
    if (command.pending) return command.pending;
    const current = command;
    const forget = () => {
      if (creatingQueries.current.get(column) === current)
        creatingQueries.current.delete(column);
    };
    const scratch = "boardSource" in input && Boolean(input.boardSource);
    const path = scratch ? "/api/editor-documents" : "/api/editor-documents/query";
    const request = api<EditorDocument>(path, {
      method: "POST",
      body: json({ ...input, id: current.id }),
    });
    const pending = documentSync.sync
      .acceptCreated(request)
      .then((doc) => {
        forget();
        if (mounted.current) {
          tabsRef.current = documentSync.sync.tabs;
          if (!scratch && !("queryId" in input)) p.onQueriesChanged();
        }
        return doc;
      })
      .catch((error) => {
        if (
          error instanceof ApiRequestError &&
          (error.code === "EDITOR_CLOSED" || error.code === "MUTATION_CONFLICT")
        )
          forget();
        throw error;
      })
      .finally(() => {
        current.pending = undefined;
      });
    current.pending = pending;
    return pending;
  }
  async function createQuery(
    column: SqlColumnId,
    source: QuerySource & { name?: string } = {
      sql: "",
      connectionId: p.activeConnectionId,
    },
    request?: Props["createQueryRequest"],
  ) {
    try {
      const doc = await createSqlEditor(source, column, request?.id);
      if (!doc || !mounted.current) return;
      if (request?.onOpen) selectDocument(doc.id, column, request.onOpen);
      else openDocument(doc.id, false, column);
      setFocusRequest({ id: doc.id, column });
      return doc.id;
    } catch (error) {
      if (mounted.current) p.onNotify(describeError(error).details, "error");
    }
  }
  const lastCreateRequest = useRef<string | undefined>(undefined);
  useEffect(() => {
    const request = p.createQueryRequest;
    if (!request || request.id === lastCreateRequest.current) return;
    lastCreateRequest.current = request.id;
    void createQuery(request.column, undefined, request).then(() => {
      if (mounted.current) p.onCreateQueryConsumed?.(request.id);
    });
  }, [p.createQueryRequest]);
  function open(
    source: QuerySource,
    document: QueryDocument | undefined,
    name: string | undefined,
    run: QueryRun | undefined,
    consumed: () => void,
    boardSource?: BoardSqlSource,
  ) {
    const tabName = boardSource
      ? (name?.trim() || "Таблица").slice(0, 200)
      : document?.name || name || "source.sql";
    const findExisting = () =>
      documentSync.sync.tabs.find((t) => {
        if (boardSource)
          return t.boardSource?.boardId === boardSource.boardId &&
            t.boardSource.nodeId === boardSource.nodeId &&
            t.boardSource.resultSetId === boardSource.resultSetId;
        if (t.boardSource) return false;
        return run
          ? t.runId === run.id
          : document
            ? t.queryId === document.id && Boolean(t.projectPath)
            : name !== undefined &&
              t.name === tabName &&
              !filesRef.current.some((file) => file.id === t.id);
      });
    let cancelled = false;
    const requested = document ? p.savedTargetColumn : undefined;
    const target = requested ?? columns.current?.focused ?? 0;
    const stopWaiting = afterPendingClose(findExisting()?.id, async () => {
      try {
        const existing = findExisting();
        if (existing) {
          openDocument(existing.id, true, requested);
          p.onConnectionChange(existing.connectionId);
          if (run) void track(existing.id, run.id);
        } else {
          const doc = await createSqlEditor(
            document
              ? { queryId: document.id }
              : {
                  ...source,
                  name: tabName,
                  ...(boardSource && { boardSource, resultSetId: boardSource.resultSetId }),
                  ...(run && { runId: run.id, resultSetId: run.resultSetId }),
                },
            target,
          );
          if (!doc || cancelled || !mounted.current) return;
          openDocument(doc.id, false, target);
          p.onConnectionChange(doc.connectionId);
        }
        if (boardSource) rememberBoardSql(boardSource.resultSetId, source.sql);
      } catch (error) {
        if (!cancelled && mounted.current)
          p.onNotify(describeError(error).details, "error");
      } finally {
        if (!cancelled && mounted.current) consumed();
      }
    });
    return () => {
      cancelled = true;
      stopWaiting?.();
    };
  }
  useEffect(() => {
    if (p.sourceToOpen) {
      return open(
        p.sourceToOpen.source,
        undefined,
        p.sourceToOpen.name,
        p.sourceToOpen.run,
        p.onSourceConsumed,
        p.sourceToOpen.boardSource,
      );
    }
  }, [p.sourceToOpen]);
  useEffect(() => {
    if (p.savedToOpen) {
      return open(
        p.savedToOpen,
        p.savedToOpen,
        undefined,
        undefined,
        p.onSavedConsumed,
      );
    }
  }, [p.savedToOpen]);
  function fileAtPath(path: string) {
    return filesRef.current.find((file) => !file.deleted && file.path === path);
  }
  function openProjectFile(
    document: ProjectTextFile,
    explorerColumn?: SqlColumnId,
  ) {
    if (pathMutating(document.path)) return;
    if (
      isSqlProjectFile(document.path) &&
      document.content.length > MAX_SQL_FILE_CHARACTERS
    ) {
      p.onNotify(
        "SQL-файл превышает лимит редактора: 1 000 000 символов.",
        "error",
      );
      return;
    }
    let file = fileAtPath(document.path);
    if (
      file?.editorId &&
      document.editorId &&
      file.editorId !== document.editorId
    ) {
      // A replacement may have the same name (and even the same bytes) as the deleted entry.
      const replaced = file;
      filesRef.current = filesRef.current.map((draft) =>
        draft === replaced ? { ...draft, deleted: true } : draft,
      );
      file = undefined;
    }
    if (!file && document.editorId) {
      // A move in another window keeps the backing editor and its unsaved text.
      const moved = filesRef.current.find(
        (draft) => !draft.deleted && draft.editorId === document.editorId,
      );
      if (moved) {
        file = { ...moved, path: document.path, name: document.name };
        const rebound = file;
        filesRef.current = filesRef.current.map((draft) =>
          draft === moved ? rebound : draft,
        );
        setFiles(filesRef.current);
      }
    }
    const existing = Boolean(
      file ||
      (document.editorId &&
        tabsRef.current.some((tab) => tab.id === document.editorId)),
    );
    if (!file) {
      file = {
        ...document,
        id: document.editorId ?? crypto.randomUUID(),
        savedContent: document.content,
      };
      filesRef.current = [...filesRef.current, file];
      setFiles(filesRef.current);
    } else {
      const currentContent = projectDraftContent(file, tabsRef.current);
      if (
        currentContent === file.savedContent &&
        !fileSavingRef.current.has(file.id)
      ) {
        file = { ...document, id: file.id, savedContent: document.content };
        const refreshed = file;
        filesRef.current = filesRef.current.map((existing) =>
          existing.id === refreshed.id ? refreshed : existing,
        );
        setFiles(filesRef.current);
        setFileErrors((errors) => {
          const next = { ...errors };
          delete next[refreshed.id];
          return next;
        });
        if (isSqlProjectFile(file.path))
          patch(file.id, {
            sql: file.content,
            externalSqlRevision: Date.now(),
          });
      }
    }
    // Clean tabs can refresh from disk; dirty tabs retain their original revision.
    if (
      isSqlProjectFile(file.path) &&
      !tabsRef.current.some((tab) => tab.id === file.id)
    ) {
      const tab: Tab = {
        id: file.id,
        name: file.name,
        sql: file.content,
        connectionId: p.activeConnectionId,
      };
      appendTabs([tab]);
    }
    if (explorerColumn !== undefined)
      return selectExplorerDocument(file.id, explorerColumn);
    if (p.columns && p.fileTargetColumn !== undefined) {
      selectDocument(file.id, p.fileTargetColumn);
      setFocusRequest({ id: file.id, column: p.fileTargetColumn });
      p.columns.onOpenBeside(p.fileTargetColumn);
    } else openDocument(file.id, existing);
    return file.id;
  }
  useEffect(() => {
    const document = p.fileToOpen;
    if (!document) return;
    return afterPendingClose(fileAtPath(document.path)?.id, () => {
      openProjectFile(document);
      p.onFileConsumed?.();
    });
  }, [p.fileToOpen]);
  useEffect(() => {
    const request = p.searchNavigation;
    if (!request) {
      setSearchReveal(null);
      return;
    }
    if (searchRequestSeen.current === request.requestId) return;
    const target = request.target;
    const queryTabs = target.kind === "query"
      ? tabsRef.current.filter((tab) => tab.queryId === target.id)
      : [];
    const documentId =
      target.kind === "file"
        ? fileAtPath(target.path)?.id
        : (queryTabs.find((tab) => tab.projectPath) ??
          (p.savedToOpen?.id !== target.id ? queryTabs[0] : undefined))?.id;
    if (!documentId) {
      if (p.fileToOpen || p.savedToOpen) return;
      searchRequestSeen.current = request.requestId;
      p.onSearchNavigationConsumed?.(request.requestId);
      return;
    }
    if (closingEditorTabs.current.has(documentId)) return;
    searchRequestSeen.current = request.requestId;
    setSearchReveal({ ...request, documentId });
    openDocument(documentId, true);
  }, [p.searchNavigation, p.fileToOpen, p.savedToOpen, tabs, files]);
  refreshFile.current = async (id: string) => {
    const file = filesRef.current.find((item) => item.id === id);
    if (!file || file.deleted || workForId(id)) return;
    if (fileSavingRef.current.has(id) || pathMutating(file.path)) {
      pendingFileRefresh.current.add(id);
      return;
    }
    const version = (fileRefreshVersions.current.get(id) ?? 0) + 1;
    fileRefreshVersions.current.set(id, version);
    try {
      const remote = await api<ProjectTextFile>(
        `/api/project/file?path=${encodeURIComponent(file.path)}`,
      );
      if (fileRefreshVersions.current.get(id) !== version || workForId(id))
        return;
      if (fileSavingRef.current.has(id)) {
        pendingFileRefresh.current.add(id);
        return;
      }
      const latest = filesRef.current.find((item) => item.id === id);
      if (
        !latest ||
        latest.deleted ||
        pathMutating(latest.path) ||
        latest.path !== file.path ||
        latest.revision !== file.revision
      )
        return;
      const content = projectDraftContent(latest, tabsRef.current);
      const dirty = content !== latest.savedContent;
      if (
        dirty &&
        remote.content !== latest.savedContent &&
        remote.content !== content
      ) {
        setFileErrors((errors) => ({
          ...errors,
          [id]: "Файл изменён на диске. Ваш черновик сохранён в браузере. Загрузите версию с диска или скачайте свой черновик.",
        }));
        return;
      }
      filesRef.current = filesRef.current.map((item) =>
        item.id === id
          ? {
              ...remote,
              id,
              content: dirty ? content : remote.content,
              savedContent: remote.content,
            }
          : item,
      );
      setFiles(filesRef.current);
      if (!dirty && isSqlProjectFile(file.path))
        patch(id, { sql: remote.content, externalSqlRevision: Date.now() });
      setFileErrors((errors) => {
        const next = { ...errors };
        delete next[id];
        return next;
      });
    } catch (error) {
      const latest = filesRef.current.find((item) => item.id === id);
      if (
        fileRefreshVersions.current.get(id) !== version ||
        latest?.deleted ||
        latest?.path !== file.path
      )
        return;
      setFileErrors((errors) => ({
        ...errors,
        [id]: describeError(error).details,
      }));
    }
  };
  const fileQueryActive = useCallback((id: string) => {
    const run = runsRef.current[id];
    return (
      launchingRef.current.has(id) ||
      runActionsRef.current.has(id) ||
      (!run && pollers.current.has(id)) ||
      inProgress(run)
    );
  }, []);
  const mutateProjectFiles = useCallback(
    async <T>(
      source: string,
      destination: string | undefined,
      mutate: () => Promise<T>,
    ): Promise<T> => {
      const paths =
        destination === undefined ? [source] : [source, destination];
      const affected = filesRef.current.filter(
        (file) => !file.deleted && projectPathContains(source, file.path),
      );
      if (
        paths.some(pathMutating) ||
        currentAgentWork(projectSync).some(
          ({ target }) =>
            target.kind === "file" &&
            paths.some((path) => projectPathsOverlap(path, target.id)),
        ) ||
        affected.some(
          ({ id }) =>
            closingEditorTabs.current.has(id) ||
            fileSavingRef.current.has(id) ||
            workForId(id) ||
            fileQueryActive(id),
        )
      )
        throw new Error(
          "Дождитесь завершения работы с файлами перед изменением.",
        );
      if (
        destination !== undefined &&
        filesRef.current.some(
          (file) =>
            !file.deleted &&
            projectPathsOverlap(destination, file.path) &&
            !projectPathContains(source, file.path),
        )
      )
        throw new Error(
          "В редакторе уже открыт файл с целевым путём. Сначала закройте его вкладку.",
        );
      for (const path of paths) fileMutationPaths.current.add(path);
      const writes = affected.map(({ id }) => ({ id }));
      for (const write of writes) {
        const { id } = write;
        fileRefreshVersions.current.set(
          id,
          (fileRefreshVersions.current.get(id) ?? 0) + 1,
        );
        fileSavingRef.current.set(id, write);
      }
      if (affected.length) setFileSaving(new Set(fileSavingRef.current.keys()));
      try {
        const result = await mutate();
        p.onProjectFileSaved?.();
        return result;
      } finally {
        for (const path of paths) fileMutationPaths.current.delete(path);
        for (const { id } of writes) {
          fileSavingRef.current.delete(id);
          if (pendingFileRefresh.current.delete(id))
            void refreshFile.current(id);
        }
        if (affected.length)
          setFileSaving(new Set(fileSavingRef.current.keys()));
      }
    },
    [
      fileQueryActive,
      p.onProjectFileSaved,
      pathMutating,
      projectSync,
      workForId,
    ],
  );
  const moveProjectFile = useCallback<ProjectFileMover>(
    (input) => {
      const name = input.name ?? input.path.split("/").at(-1)!;
      const destination = input.directory ? `${input.directory}/${name}` : name;
      return mutateProjectFiles(input.path, destination, async () => {
        const sourceFile = filesRef.current.find(
          (file) => !file.deleted && file.path === input.path,
        );
        if (
          sourceFile &&
          isSqlProjectFile(destination) &&
          projectDraftContent(sourceFile, tabsRef.current).length >
            MAX_SQL_FILE_CHARACTERS
        )
          throw new Error(
            "SQL-файл превышает лимит редактора: 1 000 000 символов. Сократите текст перед переименованием.",
          );
        const changingMode =
          sourceFile &&
          !isSqlProjectFile(sourceFile.path) &&
          isSqlProjectFile(destination);
        if (changingMode) {
          readOnlyFilesRef.current.add(sourceFile.id);
          setReadOnlyFiles(new Set(readOnlyFilesRef.current));
        }
        let moved: ProjectFileMove;
        try {
          moved = await api<ProjectFileMove>("/api/project/file/move", {
            method: "POST",
            body: json(input),
          });
        } finally {
          if (changingMode) {
            readOnlyFilesRef.current.delete(sourceFile.id);
            setReadOnlyFiles(new Set(readOnlyFilesRef.current));
          }
        }
        const rebound = new Map<string, ProjectFileDraft>();
        filesRef.current = filesRef.current.map((file) => {
          if (file.deleted || !projectPathContains(moved.from, file.path))
            return file;
          const next = {
            ...file,
            path: moved.path + file.path.slice(moved.from.length),
            name: file.path === moved.from ? moved.name : file.name,
            content: projectDraftContent(file, tabsRef.current),
          };
          rebound.set(file.id, next);
          return next;
        });
        if (rebound.size) {
          // SQL tabs retain their document id and metadata when a file switches modes.
          const nextTabs = tabsRef.current.map((tab) => {
            const file = rebound.get(tab.id);
            return file ? { ...tab, name: file.name, sql: file.content } : tab;
          });
          for (const file of rebound.values()) {
            if (
              isSqlProjectFile(file.path) &&
              !nextTabs.some((tab) => tab.id === file.id)
            )
              nextTabs.push({
                id: file.id,
                name: file.name,
                sql: file.content,
                connectionId: p.activeConnectionId,
              });
          }
          tabsRef.current = nextTabs;
          documentSync.sync.local(nextTabs);
          setTabs(nextTabs);
          setFiles(filesRef.current);
        }
        if (
          projectPathsOverlap(exportFolder, moved.from) ||
          projectPathsOverlap(exportFolder, moved.path)
        )
          p.metadata.refresh(LOCAL_DUCKDB_ID);
        return moved;
      });
    },
    [documentSync.sync, exportFolder, mutateProjectFiles, p.activeConnectionId, p.metadata],
  );
  const deleteProjectFile = useCallback<ProjectFileDeleter>(
    (input) =>
      mutateProjectFiles(input.path, undefined, async () => {
        const params = new URLSearchParams({ path: input.path });
        if (input.expectedKind) params.set("expectedKind", input.expectedKind);
        if (input.expectedUpdatedAt) params.set("expectedUpdatedAt", input.expectedUpdatedAt);
        const deleted = await api<ProjectFileDeletion>(
          `/api/project/entry?${params}`,
          { method: "DELETE" },
        );
        filesRef.current = filesRef.current.map((file) =>
          !file.deleted && projectPathContains(deleted.path, file.path)
            ? {
                ...file,
                content: projectDraftContent(file, tabsRef.current),
                deleted: true,
              }
            : file,
        );
        setFiles(filesRef.current);
        if (projectPathsOverlap(exportFolder, deleted.path))
          p.metadata.refresh(LOCAL_DUCKDB_ID);
        return deleted;
      }),
    [exportFolder, mutateProjectFiles, p.metadata],
  );
  useEffect(() => {
    p.onFileMoverChange?.(moveProjectFile);
    return () => p.onFileMoverChange?.(null);
  }, [p.onFileMoverChange, moveProjectFile]);
  useEffect(() => {
    p.onFileDeleterChange?.(deleteProjectFile);
    return () => p.onFileDeleterChange?.(null);
  }, [p.onFileDeleterChange, deleteProjectFile]);
  useEffect(() => {
    const restored = restoredFiles.current;
    restoredFiles.current = [];
    if (!projectSync) return;
    let previous = currentAgentWork(projectSync);
    const unsubscribe = projectSync.subscribeWork?.((snapshot) => {
      for (const file of filesRef.current) {
        const target = { id: file.id };
        if (
          !file.deleted &&
          editorAgentWork(previous, target, file.path) &&
          !workForId(file.id)
        )
          void refreshFile.current(file.id);
      }
      previous = snapshot.locks;
    });
    const reconnect = projectSync.onReconnect(() => {
      for (const file of filesRef.current) void refreshFile.current(file.id);
    });
    // The event stream can open while SqlWorkspace is still loading editor documents.
    // Only reconcile Markdown recovered from storage. Explicit file opens already read disk.
    if (projectSync.hasRehydrated) {
      for (const file of restored) {
        if (isMarkdownFile(file.path) && file.path !== p.fileToOpen?.path)
          void refreshFile.current(file.id);
      }
    }
    const gitChanged = projectSync.subscribe((event) => {
      if (event.type !== "git.changed") return;
      const action = (event.data as { action?: string })?.action;
      if (action !== "switch" && action !== "create_branch" && action !== "task") return;
      for (const file of filesRef.current) void refreshFile.current(file.id);
      p.onProjectFileSaved?.();
    });
    return () => {
      unsubscribe?.();
      reconnect();
      gitChanged();
    };
  }, [projectSync, workForId]);
  async function saveProjectFile(
    id: string,
    notifyFailure = false,
    append?: MarkdownResult,
    automatic = false,
  ): Promise<boolean> {
    if (closingEditorTabs.current.has(id) || workForId(id)) return false;
    const previous = fileSavingRef.current.get(id);
    if (!automatic && previous?.autosave) {
      // A manual save, reference, or Markdown transfer follows the in-flight
      // write's acknowledged revision and any draft forked to a new editor ID.
      if (!(await previous.autosave)) return false;
      return saveProjectFile(previous.id, notifyFailure, append);
    }
    const file = filesRef.current.find((file) => file.id === id);
    if (
      !file ||
      file.deleted ||
      (append && (!isMarkdownFile(file.path) || readOnlyFilesRef.current.has(id))) ||
      fileSavingRef.current.has(id) ||
      pathMutating(file.path)
    )
      return false;
    // Transfer only the new block to disk. Keep other local edits as a draft.
    const at = append ? markdownResultPosition(file.content, markdownCarets.current.get(id)) : 0;
    const original = file.content;
    function transferred(source: string, block: MarkdownResult) {
      const position = source === original ? at : markdownResultPosition(source, mapMarkdownPosition(original, source, at));
      return {content: insertMarkdownResult(source, block, position), position};
    }
    const content = append ? transferred(file.savedContent, append).content : projectDraftContent(file, tabsRef.current);
    if (!append && content === file.savedContent) return true;
    let acknowledge: ((saved: boolean) => void) | undefined;
    const write = {
      id,
      autosave: automatic ? new Promise<boolean>(resolve => { acknowledge = resolve; }) : undefined,
    };
    let persisted = false;
    fileSavingRef.current.set(id, write);
    setFileSaving(new Set(fileSavingRef.current.keys()));
    setFileErrors((errors) => {
      const next = { ...errors };
      delete next[id];
      return next;
    });
    try {
      const saved = await api<ProjectTextFile>(
        `/api/project/file?path=${encodeURIComponent(file.path)}`,
        {
          method: "PUT",
          body: json({ content, baseRevision: file.revision, insertedResultId: append?.resultSetId }),
        },
      );
      // Edits made during the request stay dirty against the acknowledged disk content.
      const draft = filesRef.current.find(latest => latest.id === write.id);
      const inserted = append && draft ? transferred(draft.content, append) : undefined;
      filesRef.current = filesRef.current.map((latest) =>
        latest.id === write.id
          ? {
              ...latest,
              revision: saved.revision,
              size: saved.size,
              updatedAt: saved.updatedAt,
              savedContent: saved.content,
              content: inserted?.content ?? latest.content,
            }
          : latest,
      );
      persisted = true;
      setFiles(filesRef.current);
      p.onProjectFileSaved?.();
      if (!automatic) p.onNotify(append ? `Результат добавлен в ${file.name}` : `Файл ${file.name} сохранён`, "success");
      if (append && inserted) {
        const fence = formatMarkdownResult(append);
        const end = inserted.content.indexOf(fence, inserted.position) + fence.length;
        setResultReveal({id:write.id,position:Math.min(end + 1, inserted.content.length)});
        return true;
      }
      const latest = filesRef.current.find((item) => item.id === write.id);
      return Boolean(
        latest &&
        projectDraftContent(latest, documentSync.sync.tabs) === saved.content,
      );
    } catch (error) {
      const message =
        error instanceof ApiRequestError && error.status === 409 && error.code !== "RESULT_NOT_EMBEDDED"
          ? "Файл изменён на диске. Ваш черновик сохранён в браузере. Загрузите версию с диска или скачайте свой черновик."
          : describeError(error).details;
      setFileErrors((errors) => ({ ...errors, [write.id]: message }));
      if (append) throw new Error(message);
      if (notifyFailure) p.onNotify(message, "error");
      return false;
    } finally {
      fileSavingRef.current.delete(write.id);
      acknowledge?.(persisted);
      setFileSaving(new Set(fileSavingRef.current.keys()));
      if (pendingFileRefresh.current.delete(write.id))
        void refreshFile.current(write.id);
    }
  }
  useFileAutosave(
    files.some(file => !file.deleted && !fileErrors[file.id] && projectDraftContent(file, tabs) !== file.savedContent),
    () => {
      for (const file of filesRef.current) {
        if (!fileErrors[file.id] && !file.deleted && !readOnlyFilesRef.current.has(file.id) &&
            projectDraftContent(file, tabsRef.current) !== file.savedContent)
          void saveProjectFile(file.id, false, undefined, true);
      }
    },
  );
  async function insertResultIntoFile(id: string, result: ResultSet) {
    if (!await saveProjectFile(id, false, {resultSetId: result.id, view: "table"}))
      throw new Error("Файл недоступен для записи. Проверьте выбранную вкладку.");
    if (filesRef.current.some(file => file.id === id)) openDocument(id, true);
  }
  async function reloadProjectFile(id: string) {
    const file = filesRef.current.find((item) => item.id === id);
    if (
      !file ||
      file.deleted ||
      fileSavingRef.current.has(id) ||
      pathMutating(file.path) ||
      workForId(id)
    )
      return;
    const version = (fileRefreshVersions.current.get(id) ?? 0) + 1;
    fileRefreshVersions.current.set(id, version);
    const contentBeforeReload = projectDraftContent(file, tabsRef.current);
    try {
      const remote = await api<ProjectTextFile>(
        `/api/project/file?path=${encodeURIComponent(file.path)}`,
      );
      const latestFile = filesRef.current.find((item) => item.id === id);
      if (
        !latestFile ||
        latestFile.deleted ||
        latestFile.path !== file.path ||
        latestFile.revision !== file.revision ||
        fileRefreshVersions.current.get(id) !== version ||
        fileSavingRef.current.has(id) ||
        workForId(id)
      )
        return;
      const latestContent = projectDraftContent(latestFile, tabsRef.current);
      if (latestContent !== contentBeforeReload) {
        p.onNotify(
          "Черновик изменился во время загрузки. Ваши изменения сохранены; повторите загрузку с диска.",
          "info",
        );
        return;
      }
      filesRef.current = filesRef.current.map((latest) =>
        latest.id === id
          ? { ...remote, id, savedContent: remote.content }
          : latest,
      );
      setFiles(filesRef.current);
      if (isSqlProjectFile(file.path))
        patch(id, {
          sql: remote.content,
          externalSqlRevision: Date.now(),
        });
      setFileErrors((errors) => {
        const next = { ...errors };
        delete next[id];
        return next;
      });
    } catch (error) {
      if (
        fileRefreshVersions.current.get(id) !== version ||
        filesRef.current.find((item) => item.id === id)?.path !== file.path
      )
        return;
      p.onNotify(describeError(error).details, "error");
    }
  }
  const hasUnsavedFiles =
    tabs.some((tab) => tab.projectPath && documentSync.sync.dirty(tab)) ||
    files.some(
      (file) =>
        !file.deleted && projectDraftContent(file, tabs) !== file.savedContent,
    );
  const prepareGitMutation = useCallback(async () => {
    for (const tab of documentSync.sync.tabs) {
      if (tab.projectPath && documentSync.sync.dirty(tab))
        await documentSync.sync.flushEditor(tab.id);
    }
    if (fileSavingRef.current.size || fileMutationPaths.current.size)
      throw new Error("Дождитесь сохранения файлов перед действием Git.");
    if (
      filesRef.current.some(
        (file) =>
          !file.deleted &&
          projectDraftContent(file, tabsRef.current) !== file.savedContent,
      )
    )
      throw new Error("Сначала сохраните изменения открытых файлов на диск.");
  }, [documentSync.sync]);
  const refreshGitFiles = useCallback(async () => {
    await Promise.all(
      filesRef.current.map((file) => refreshFile.current(file.id)),
    );
    p.onProjectFileSaved?.();
  }, [p.onProjectFileSaved]);
  useEffect(() => {
    p.onGitEditorStateChange?.({
      hasUnsavedFiles,
      onBeforeMutation: prepareGitMutation,
      onBranchChanged: refreshGitFiles,
    });
  }, [
    p.onGitEditorStateChange,
    hasUnsavedFiles,
    prepareGitMutation,
    refreshGitFiles,
  ]);
  useEffect(
    () => () => p.onGitEditorStateChange?.(null),
    [p.onGitEditorStateChange],
  );
  function downloadProjectDraft(file: ProjectFileDraft) {
    const content = projectDraftContent(file, tabsRef.current);
    const url = URL.createObjectURL(
      new Blob([content], { type: "text/plain;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function removeProjectFile(id: string) {
    if (fileSavingRef.current.has(id)) return;
    return removeEditorTab(id, (removed) => {
      filesRef.current = filesRef.current.filter((file) => file.id !== removed);
      setFiles(filesRef.current);
      fileRefreshVersions.current.delete(removed);
      pendingFileRefresh.current.delete(removed);
      setCloseFileId((current) => (current === removed ? null : current));
    });
  }
  // Only an explicit, successful close belongs in the launcher. Automatic
  // replacement and cleanup of a cancelled open also use removeEditorTab.
  async function closeDocumentTab(id: string, discard = false) {
    const file = filesRef.current.find((entry) => entry.id === id);
    const tab = documentSync.sync.tabs.find((entry) => entry.id === id);
    if (!discard && tab?.boardSource && boardSourceChanged(tab)) {
      const sourceId = tab.boardSource.resultSetId;
      const pending = boardSql[sourceId] === undefined && resultReads.current.get(sourceId);
      const saved = pending ? await pending.request.catch(() => undefined) : undefined;
      if (!mounted.current || !documentSync.sync.tabs.some(t => t.id === id)) return;
      if (saved?.id !== sourceId || saved.source.sql.trim() !== tab.sql.trim() ||
          !documentSync.sync.tabs.includes(tab)) {
        setCloseFileId(id);
        return;
      }
    }
    const path = file?.path ?? tab?.projectPath;
    const removed = file ? await removeProjectFile(id) : await removeEditorTab(id);
    if (removed && tab?.boardSource) setCloseFileId(current => current === id ? null : current);
    if (removed && path && !file?.deleted)
      p.onFileClosed?.(path, tab?.projectPath ? tab.queryId : undefined);
  }
  function closeProjectFile(file: ProjectFileDraft) {
    if (fileSavingRef.current.has(file.id) || fileQueryActive(file.id)) return;
    const content = projectDraftContent(file, tabsRef.current);
    if (file.deleted || content !== file.savedContent) setCloseFileId(file.id);
    else void closeDocumentTab(file.id);
  }
  async function startRun(tabId: string, source: QuerySource) {
    const file = filesRef.current.find((item) => item.id === tabId);
    if (file && (pathMutating(file.path) || !isSqlProjectFile(file.path)))
      return;
    if (workForId(tabId))
      throw new ApiRequestError(
        "Агент работает с этим запросом. Повторите запуск после завершения работы.",
        423,
        "ENTITY_AGENT_LOCKED",
      );
    const requested = tabsRef.current.find((tab) => tab.id === tabId);
    if (
      !requested ||
      closingEditorTabs.current.has(tabId) ||
      fileQueryActive(tabId)
    )
      return;
    const launch = { id: tabId };
    clearCompletion(tabId);
    launchingRef.current.set(tabId, launch);
    setLaunchingTabs(new Set(launchingRef.current.keys()));
    pollers.current.get(tabId)?.abort();
    try {
      const started = await api<QueryRun>("/api/query-runs", {
        method: "POST",
        body: json(source),
      });
      tabId = launch.id;
      if (
        !mounted.current ||
        !documentSync.sync.tabs.some((tab) => tab.id === tabId)
      )
        return;
      const accepted = acknowledge(
        tabId,
        requested,
        {
          runId: started.id,
          connectionId: source.connectionId,
          ...(source.dateRange ? { dateRange: source.dateRange } : {}),
        },
        ["runId"],
      );
      if (accepted?.runId !== started.id) return;
      if (requested.boardSource && source.sql.trim() === requested.sql.trim())
        sourceRuns.current.set(started.id, requested.boardSource);
      pendingRunErrors.current.add(started.id);
      receiveRun(tabId, started, true);
      void track(tabId, started.id);
      return true;
    } catch (error) {
      if (mounted.current && tabsRef.current.some(t => t.id === launch.id && t.runId === requested.runId))
        completeTab(launch.id, requested.runId, { state: "error", label: "Не удалось запустить запрос" });
      throw error;
    } finally {
      launchingRef.current.delete(launch.id);
      if (mounted.current)
        setLaunchingTabs(new Set(launchingRef.current.keys()));
    }
  }
  async function actOnRun(tabId: string, action: "resume" | "cancel") {
    if (workForId(tabId)) return;
    const currentRun = runsRef.current[tabId];
    if (!currentRun || runActionsRef.current.has(tabId)) return;
    if (action === "resume" && currentRun.status !== "paused") return;
    const stillCurrent = () =>
      mounted.current && tabsRef.current.some((tab) => tab.id === tabId && tab.runId === currentRun.id);
    runActionsRef.current.set(tabId, action);
    setRunActions(Object.fromEntries(runActionsRef.current));
    setRunActionErrors((current) => ({ ...current, [tabId]: "" }));
    try {
      const run = await api<QueryRun>(
        `/api/query-runs/${currentRun.id}/${action}`,
        { method: "POST" },
      );
      if (!stillCurrent()) return;
      if (action === "resume") pendingRunErrors.current.add(run.id);
      receiveRun(tabId, run);
      void track(tabId, run.id);
    } catch (e) {
      if (!stillCurrent()) return;
      const message = describeError(e).details;
      setRunActionErrors((current) => ({ ...current, [tabId]: message }));
      p.onNotify(message, "error");
      // An action may have reached the server even when its response was lost.
      // Reconcile the same run instead of leaving a stale paused/cancelling UI.
      void track(tabId, currentRun.id);
    } finally {
      runActionsRef.current.delete(tabId);
      if (mounted.current)
        setRunActions(Object.fromEntries(runActionsRef.current));
    }
  }
  function removeEditorTab(id: string, onRemoved?: (id: string) => void) {
    if (
      closingEditorTabs.current.has(id) ||
      fileQueryActive(id)
    )
      return;
    const close = async () => {
      const removed = documentSync.sync.tabs.some((tab) => tab.id === id)
        ? await documentSync.sync.remove(id, filesRef.current.some(file => file.id === id))
        : id;
      tabsRef.current = documentSync.sync.tabs;
      remapDocument(removed, "");
      onRemoved?.(removed);
      return removed;
    };
    const pending = close()
      .catch((error) => {
        p.onNotify(describeError(error).details, "error");
        return undefined;
      })
      .finally(() => closingEditorTabs.current.delete(id));
    closingEditorTabs.current.set(id, pending);
    return pending;
  }

  function positionReplacement(
    id: string,
    replacementId: string,
    before: Tab[],
  ) {
    const previous = before.filter((entry) => entry.id !== replacementId);
    const index = previous.findIndex((entry) => entry.id === id);
    const current = documentSync.sync.tabs;
    const replacement = current.find((entry) => entry.id === replacementId);
    if (!replacement || index < 0) return;
    const next = current.filter((entry) => entry.id !== replacementId);
    const following = new Set(
      previous.slice(index + 1).map((entry) => entry.id),
    );
    const position = next.findIndex((entry) => following.has(entry.id));
    next.splice(position < 0 ? next.length : position, 0, replacement);
    if (next.every((tab, index) => current[index] === tab)) return;
    documentSync.sync.local(next);
    tabsRef.current = next;
    setTabs(next);
  }
  function canReplace(id: string, column: SqlColumnId) {
    if (
      sqlDocumentColumn(placementRef.current, id) !== column ||
      fileQueryActive(id) ||
      closingEditorTabs.current.has(id)
    )
      return false;
    const file = filesRef.current.find((entry) => entry.id === id);
    if (file)
      return (
        !file.deleted &&
        !fileSavingRef.current.has(id) &&
        !readOnlyFilesRef.current.has(id) &&
        !pathMutating(file.path)
      );
    const tab = documentSync.sync.tabs.find((entry) => entry.id === id);
    // A personal editor with SQL can be the only durable copy of that text.
    return Boolean(tab && !tab.boardSource && (!tab.sql || tab.projectPath || tab.createQueryFile));
  }
  async function releaseUnopenedTab(
    held: PendingTab,
    column: SqlColumnId,
    aborted: boolean,
  ) {
    if (!heldTabs.current.has(held)) return;
    try {
      const tab = documentSync.sync.tabs.find((entry) =>
        pendingTabMatches(held, entry),
      );
      if (!tab || placementRef.current.selected.includes(tab.id)) return;
      if (aborted && tab.id === held.id) cancelledEditors.current.add(tab.id);
      if (
        [...heldTabs.current].some(
          (other) => other !== held && pendingTabMatches(other, tab),
        )
      )
        return;
      // Only a cancelled request that created this editor can discard it.
      // Other requests may reuse the same editor. The saved SQL file outlives it.
      if (
        cancelledEditors.current.delete(tab.id) &&
        (await removeEditorTab(tab.id))
      )
        return;
      const current = placementRef.current;
      if (
        mounted.current &&
        sqlDocumentColumn(current, tab.id) !== column
      ) {
        const next = {
          ...placeSqlDocument(current, tab.id, column),
          selected: current.selected,
        };
        placementRef.current = next;
        setPlacement(next);
      }
    } finally {
      showTab(held);
    }
  }
  const explorerEditor: SqlExplorerEditor = {
    windows() {
      const byId = new Map(files.map((file) => [file.id, file]));
      const columnOf = (id: string) => sqlDocumentColumn(placementRef.current, id);
      return [
        ...sqlTabs.map((tab) => ({
          id: tab.id, name: byId.get(tab.id)?.name ?? tab.name, kind: "sql" as const,
          path: byId.get(tab.id)?.path ?? tab.projectPath, deleted: byId.get(tab.id)?.deleted,
          queryId: tab.projectPath ? tab.queryId : undefined, column: columnOf(tab.id),
          selectedLine: selectedLines.current.get(tab.id)?.(),
        })),
        ...textFiles.map((file) => ({
          id: file.id, name: file.name, path: file.path, deleted: file.deleted, column: columnOf(file.id),
          kind: isMarkdownFile(file.path) ? "markdown" as const : "file" as const,
        })),
      ];
    },
    place(id, column) {
      if (![...sqlTabs, ...textFiles].some(tab => tab.id === id)) return false;
      selectDocument(id, column, null);
      return true;
    },
    select(id, column, focus) {
      if (![...sqlTabs, ...textFiles].some((tab) => tab.id === id) ||
          sqlDocumentColumn(placementRef.current, id) !== column) return false;
      selectExplorerDocument(id, column, focus);
      return true;
    },
    active(column) {
      const layout = columns.current;
      if (
        layout
          ? !layout.visible[column] || layout.notebookActive?.[column]
          : column !== 0 || p.visible === false
      )
        return;
      const placement = placementRef.current;
      const text = filesRef.current.filter(
        (file) => !isSqlProjectFile(file.path),
      );
      const sql = documentSync.sync.tabs.filter(
        (tab) => !text.some((file) => file.id === tab.id),
      );
      const available = [...sql, ...text].filter(
        (tab) =>
          isTabVisible(tab) &&
          sqlDocumentColumn(placement, tab.id) === column,
      );
      return (
        available.find((tab) => tab.id === placement.selected[column])?.id ??
        available[0]?.id
      );
    },
    async open(target, column, signal, replaceId) {
      if (signal?.aborted || !mounted.current) return;
      let incoming: PendingTab | undefined;
      try {
        let openedId: string | undefined;
        if ("file" in target) {
          const id = fileAtPath(target.file.path)?.id ?? target.file.editorId;
          if (id) await closingEditorTabs.current.get(id);
          if (signal?.aborted || !mounted.current) return;
          openedId = openProjectFile(target.file, column);
        } else {
          const queryId = "queryId" in target ? target.queryId : undefined;
          const existing = () =>
            queryId
              ? documentSync.sync.tabs.find(
                  (tab) => tab.projectPath && tab.queryId === queryId,
                )
              : undefined;
          const id = existing()?.id;
          if (id) await closingEditorTabs.current.get(id);
          if (signal?.aborted || !mounted.current) return;
          const doc =
            existing() ??
            (await createSqlEditor(
              "queryId" in target
                ? target
                : { ...target.source, name: "source.sql" },
              column,
              undefined,
              (id) => {
                // A saved query may upgrade a legacy editor or reuse an existing
                // editor id. Keep those already-visible tabs in their own groups.
                const visibleBefore = new Set(
                  documentSync.sync.tabs
                    .filter(isTabVisible)
                    .map((tab) => tab.id),
                );
                incoming = { id, queryId, visibleBefore };
                holdTab(incoming);
              },
            ));
          if (
            !doc ||
            signal?.aborted ||
            !mounted.current ||
            (incoming && !heldTabs.current.has(incoming))
          )
            return;
          p.onConnectionChange(doc.connectionId);
          openedId = selectExplorerDocument(doc.id, column);
        }
        if (openedId) {
          cancelledEditors.current.delete(openedId);
          const tab = documentSync.sync.tabs.find(
            (entry) => entry.id === openedId,
          );
          // Another column can acquire this streamed editor before the original
          // POST returns. That acquisition also settles its pending visibility.
          for (const pending of heldTabs.current) {
            if (pending.visibleBefore && tab && pendingTabMatches(pending, tab))
              showTab(pending);
          }
        }
        if (incoming) showTab(incoming);
        incoming = undefined;
        if (
          openedId &&
          replaceId &&
          replaceId !== openedId &&
          canReplace(replaceId, column)
        ) {
          const outgoing = { id: replaceId };
          holdTab(outgoing);
          positionReplacement(replaceId, openedId, documentSync.sync.tabs);
          try {
            // The new tab is already selected. A subsequent click can cancel
            // an outstanding read, but must not undo this committed replacement.
            await explorerEditor.close(replaceId, column);
          } finally {
            showTab(outgoing);
          }
        }
        return openedId;
      } catch (error) {
        if (!signal?.aborted && mounted.current)
          p.onNotify(describeError(error).details, "error");
      } finally {
        if (incoming && mounted.current)
          await releaseUnopenedTab(incoming, column, Boolean(signal?.aborted));
      }
    },
    async close(id, column, replacementId, signal, onlyClean) {
      const inGroup = () => sqlDocumentColumn(placementRef.current, id) === column;
      if (id === replacementId || signal?.aborted || !canReplace(id, column))
        return false;
      const file = filesRef.current.find((entry) => entry.id === id);
      const before = documentSync.sync.tabs;
      if (
        file &&
        projectDraftContent(file, before) !== file.savedContent &&
        (onlyClean || !(await saveProjectFile(id, true)))
      )
        return false;
      if (!mounted.current || !inGroup() || signal?.aborted) return false;
      let removed: string | undefined;
      if (file) {
        // Once the disk write has succeeded, prevent new edits to the closing
        // native editor while its separate editor-document DELETE is in flight.
        readOnlyFilesRef.current.add(id);
        setReadOnlyFiles(new Set(readOnlyFilesRef.current));
        try {
          removed = await removeProjectFile(id);
        } finally {
          readOnlyFilesRef.current.delete(id);
          if (mounted.current)
            setReadOnlyFiles(new Set(readOnlyFilesRef.current));
        }
      } else {
        removed = await removeEditorTab(id);
      }
      if (!removed) return false;
      if (replacementId) positionReplacement(id, replacementId, before);
      return true;
    },
  };
  const moveDocument = useCallback<SqlDocumentDrop>((id, target) => {
    if (
      !columns.current ||
      !SQL_COLUMN_IDS.includes(target) || target >= columns.current.hosts.length ||
      (!tabsRef.current.some((t) => t.id === id) &&
        !filesRef.current.some((f) => f.id === id))
    )
      return false;
    selectDocument(id, target);
    setFocusRequest({ id, column: target });
    columns.current.onOpenBeside(target);
    return true;
  }, []);
  const registerDrop = p.columns?.onRegisterDocumentDrop;
  useEffect(() => {
    registerDrop?.(moveDocument);
    return () => registerDrop?.(null);
  }, [registerDrop, moveDocument]);
  function editTextFile(id: string, content: string) {
    if (readOnlyFilesRef.current.has(id) || workForId(id)) return;
    filesRef.current = filesRef.current.map((file) =>
      file.id === id ? { ...file, content } : file,
    );
    setFiles(filesRef.current);
  }
  return {
    explorerEditor,
    visibleQueries,
    selectedLines,
    editTextFile,
    insertResultIntoFile,
    editorOverlays,
    modelPath,
    modelRetention,
    markdownSnapshots,
    markdownCarets,
    resultReveal,
    setResultReveal,
    files,
    filesById,
    headerWorkForId,
    readOnlyFiles,
    pathMutating,
    fileSaving,
    fileErrors,
    closeFileId,
    setCloseFileId,
    tabs,
    batchRequest,
    setBatchRequest,
    launchingTabs,
    tabStatus,
    documentSync,
    projectSync,
    closingEditorTabs,
    workForId,
    textFiles,
    sqlTabs,
    results,
    runs,
    runActions,
    runActionErrors,
    trackingErrors,
    patch,
    acknowledge,
    completionMetadata,
    fileQueryActive,
    track,
    startRun,
    actOnRun,
    createQuery,
    closeDocumentTab,
    boardSourceChanged,
    closeProjectFile,
    saveProjectFile,
    reloadProjectFile,
    downloadProjectDraft,
    contexts,
    placement,
    selectDocument,
    searchReveal,
    finishSearchReveal,
    focusRequest,
    activeStorage,
  };
}
