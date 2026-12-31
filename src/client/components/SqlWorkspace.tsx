import { useSqlDocuments } from "./useSqlDocuments";
import { SQL_IDLE_MS } from "./sql-model-retention";
import { useMemoryPressure } from "../memory-pressure";
import { editorPanes } from "../workspace-panes";
import { formatShortcut } from "../shortcuts";
import type {
  SqlExplorerEditor,
  SqlWorkspaceProps as Props,
} from "./sql-workspace-types";
import { createPortal } from "react-dom";
import {
  SQL_COLUMN_IDS, SQL_TAB_DRAG_TYPE, sqlColumnValues, sqlDocumentColumn, type SqlColumnId,
} from "./sql-column-layout";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { OnMount } from "@monaco-editor/react";
import { DeferredEditor as Editor, loadedMonaco } from "./DeferredEditor";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { Group, Panel, Separator, useGroupRef } from "react-resizable-panels";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  Rows,
  ArrowsOutSimple,
  ArrowsInSimple,
  Code,
  Database,
  DotsThree,
  FloppyDisk,
  FileArrowDown,
  Minus,
  Plus,
  Play,
  Square,
  Table,
  X,
  CheckCircle,
  WarningCircle,
  TextAlignLeft,
  FolderOpen,
  DownloadSimple,
  CalendarBlank,
  MagnifyingGlass,
} from "@phosphor-icons/react";
import type {
  QueryDocument,
  QuerySource,
  SchemaTable,
  SqlFunctionCatalog,
} from "../../shared/types";
import { isMarkdownFile } from "../../shared/markdown-result";
import { api, ApiRequestError, json } from "../api";
import { revealMonacoText, selectedWholeLine } from "./text-editor-reveal";
import ProjectTextEditor from "./ProjectTextEditor";
import { describeError } from "../error-message";
import type { EditorDocument } from "../../shared/agents";
import { isFileBackedQuery, type EditorTab } from "../agents/editor-sync";
import { loadEditorDocuments } from "../agents/useEditorSync";
import { AgentWorkIndicator, workStyle } from "../agents/AgentWorkIndicator";
import { useDateAlias } from "../date-alias-preference";
import {
  AUTO_SQL_RULER_COLUMN,
  useSqlFormatPreferences,
} from "../sql-format-preferences";
import { DEFAULT_DATE_ALIAS, hasDatePlaceholder, resolveSqlDateAlias } from "../../shared/date-batch";
import DateBatchDialog from "./DateBatchDialog";
import MonacoDocumentFind from "./MonacoDocumentFind";
import { useDocumentFindShortcut } from "./DocumentFind";
import SqlQueryExport from "./SqlQueryExport";
import {
  completionFontSize,
  completionRowHeight,
} from "../editor-completion-theme";
import DateBatchProgress from "./DateBatchProgress";
import { QueryDuration } from "./QueryTiming";
import { EmptyState, ErrorBox, IconButton, Modal, Spinner } from "./UI";
import { TabStatusIcon, useTabCompletion } from "./TabStatus";
import ResultTable from "./ResultTable";
import ResultCanvasActions from "./ResultCanvasActions";
import { Select } from "./Select";
import { ConnectionIcon, connectionTypeNames } from "./ConnectionIcon";
import { formatSql, sqlFileName } from "../sql-files";
import { formatSelection } from "../sql-format-selection";
import { sqlCommentShortcut, toggleSqlComment } from "../sql-comments";
import { useSqlCommentStyle } from "../sql-editor-preferences";
import { sqlStatementAt } from "../sql-statements";
import SqlRelationColors from "./SqlRelationColors";
import { attachSqlDiagnostics } from "../sql-diagnostics-controller";
import { sqlCompletionInput, sqlSuggestions } from "../sql-completion";
import { duckDBExportFolder } from "../../shared/query-exports";
import { LOCAL_DUCKDB_ID } from "../../shared/local-duckdb";
import {
  clickhouseSqlLanguageId,
  sqlLanguageForEngine,
} from "../sql-highlighting";
export type { SqlSourceRequest } from "./sql-workspace-types";
export {
  SQL_COLUMN_IDS,
  SQL_TAB_DRAG_TYPE,
  type SqlColumnId,
  type SqlDocumentDrop,
  type SqlWorkspaceColumns,
} from "./sql-column-layout";
type Tab = EditorTab;
const inactiveSqlTab: Tab = { id: "", name: "", sql: "", connectionId: "" };
function isEditorLayout(
  value: unknown,
): value is { editor: number; results: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const layout = value as Record<string, unknown>;
  return (
    Object.keys(layout).length === 2 &&
    [layout.editor, layout.results].every(
      (size) =>
        typeof size === "number" &&
        Number.isFinite(size) &&
        size >= 0 &&
        size <= 100,
    ) &&
    Math.abs((layout.editor as number) + (layout.results as number) - 100) <=
      0.01
  );
}
function renderSqlColumns(columns: Props["columns"], render: (column: SqlColumnId) => ReactNode) {
  return SQL_COLUMN_IDS.map(column => {
    const host = columns?.hosts[column];
    if (host) return createPortal(render(column), host, String(column));
    return column === 0 ? <Fragment key={column}>{render(column)}</Fragment> : null;
  });
}

export default function SqlWorkspace(p: Props) {
  const [documents, setDocuments] = useState<EditorDocument[] | null>(null);
  const [error, setError] = useState("");
  const explorer = useRef<SqlExplorerEditor | null>(null);
  const waiting = useRef(new Set<() => void>());
  const loadError = useRef("");
  const wakeExplorer = useCallback(() => {
    for (const ready of waiting.current) ready();
  }, []);
  const bindExplorer = useCallback(
    (editor: SqlExplorerEditor | null) => {
      explorer.current = editor;
      if (editor) wakeExplorer();
    },
    [wakeExplorer],
  );
  useLayoutEffect(() => {
    let registered = true;
    p.onExplorerEditorChange?.({
      windows: () => explorer.current?.windows() ?? [],
      select: (...args) => explorer.current?.select(...args) ?? false,
      place: (...args) => explorer.current?.place(...args) ?? false,
      active: (column) => explorer.current?.active(column),
      close: (...args) =>
        explorer.current?.close(...args) ?? Promise.resolve(false),
      open: async (target, column, signal, replaceId) => {
        if (!registered) return;
        if (!explorer.current && !loadError.current && !signal?.aborted) {
          await new Promise<void>((resolve) => {
            const ready = () => {
              waiting.current.delete(ready);
              signal?.removeEventListener("abort", ready);
              resolve();
            };
            waiting.current.add(ready);
            signal?.addEventListener("abort", ready, { once: true });
          });
        }
        if (!registered || signal?.aborted) return;
        if (loadError.current) {
          p.onNotify(loadError.current, "error");
          return;
        }
        return explorer.current?.open(target, column, signal, replaceId);
      },
    });
    return () => {
      registered = false;
      p.onExplorerEditorChange?.(null);
      wakeExplorer();
    };
  }, [p.onExplorerEditorChange, p.onNotify, wakeExplorer]);
  const load = () => {
    loadError.current = "";
    setError("");
    void loadEditorDocuments(p.workspaceId)
      .then(setDocuments)
      .catch((e) => {
        loadError.current = describeError(e).details;
        setError(loadError.current);
        wakeExplorer();
      });
  };
  useEffect(load, [p.workspaceId]);
  if (!documents) {
    const status = (
      <section className="sql-workspace" aria-label="SQL-редактор">
        {error ? (
          <>
            <ErrorBox>{error}</ErrorBox>
            <button className="button" onClick={load}>
              Повторить загрузку SQL
            </button>
          </>
        ) : (
          <span role="status">
            <Spinner /> Загружаем SQL-документы…
          </span>
        )}
      </section>
    );
    if (!p.columns) return p.visible === false ? null : status;
    return renderSqlColumns(p.columns, column => p.columns?.visible[column] ? status : null);
  }
  return (
    <LoadedSqlWorkspace
      {...p}
      onExplorerEditorChange={bindExplorer}
      documents={documents}
    />
  );
}
function LoadedSqlWorkspace(p: Props & { documents: EditorDocument[] }) {
  const shared = useSqlDocuments(p);
  useLayoutEffect(() => {
    p.onExplorerEditorChange?.(shared.explorerEditor);
  });
  useLayoutEffect(
    () => () => p.onExplorerEditorChange?.(null),
    [p.onExplorerEditorChange],
  );
  const counts = sqlColumnValues(() => 0);
  for (const tab of shared.sqlTabs) counts[sqlDocumentColumn(shared.placement, tab.id)]++;
  for (const file of shared.textFiles) counts[sqlDocumentColumn(shared.placement, file.id)]++;
  const columnCount = p.columns?.hosts.length ?? 1;
  const reportCount = p.columns?.onDocumentCountChange;
  useLayoutEffect(() => {
    for (const column of SQL_COLUMN_IDS)
      if (column < columnCount) reportCount?.(column, counts[column]);
  }, [reportCount, columnCount, ...counts]);
  return renderSqlColumns(p.columns, column => (
    <SqlColumn column={column} options={p} shared={shared} />
  ));
}

function SqlColumn({
  column,
  options: p,
  shared,
}: {
  column: SqlColumnId;
  options: Props;
  shared: ReturnType<typeof useSqlDocuments>;
}) {
  const {
    editorOverlays,
    modelPath,
    modelRetention,
    markdownSnapshots,
    files,
    filesById,
    headerWorkForId,
    readOnlyFiles,
    pathMutating,
    fileSaving,
    fileErrors,
    closeFileId,
    setCloseFileId,
    batchRequest,
    setBatchRequest,
    launchingTabs,
    documentSync,
    projectSync,
    closingEditorTabs,
    workForId,
    results,
    runs,
    runActions,
    runActionErrors,
    trackingErrors,
    patch,
    acknowledge,
    completionMetadata,
    fileQueryActive,
    createQuery,
    track,
    closeDocumentTab,
    boardSourceChanged,
    closeProjectFile,
    saveProjectFile,
    reloadProjectFile,
    downloadProjectDraft,
    contexts,
    placement,
    selectDocument,
    finishSearchReveal,
    focusRequest,
    activeStorage,
  } = shared;

  const visible = p.columns?.visible[column] ?? p.visible !== false;
  const focused = !p.columns || p.columns.focused === column;
  const owns = (id: string) => !p.columns || sqlDocumentColumn(placement, id) === column;
  const textFiles = shared.textFiles.filter((f) => owns(f.id));
  const sqlTabs = shared.sqlTabs.filter((t) => owns(t.id));
  const documentCount = sqlTabs.length + textFiles.length;
  const hasOpenDocuments = documentCount > 0;
  const activeId = placement.selected[column];
  const setActiveId = (id: string) => selectDocument(id, column);
  const searchReveal =
    shared.searchReveal && owns(shared.searchReveal.documentId)
      ? shared.searchReveal
      : null;
  const active =
    sqlTabs.find((tab) => tab.id === activeId) ?? sqlTabs[0] ?? inactiveSqlTab;
  const activeTextFile =
    textFiles.find((file) => file.id === activeId) ??
    (active.id ? undefined : textFiles[0]);
  const activeFile =
    activeTextFile ?? filesById.get(active.id);
  const activeTextFileRef = useRef(activeTextFile);
  activeTextFileRef.current = activeTextFile;
  const visibleId = activeTextFile?.id || active.id;
  const linkReveal = visible && p.linkNavigation?.windowId === "editor:" + visibleId &&
    !p.linkNavigation.signal.aborted ? p.linkNavigation : undefined;
  const textReveal = linkReveal ?? (searchReveal?.documentId === visibleId &&
    p.searchNavigation?.requestId === searchReveal.requestId
    ? { requestId: searchReveal.requestId, match: searchReveal.target.match }
    : undefined);
  const finishTextReveal = linkReveal?.complete ?? finishSearchReveal;
  const activeWork = visibleId ? workForId(visibleId) : undefined;
  const visibleQuery = visible && !activeTextFile && !p.columns?.notebookActive?.[column]
    ? active.id : undefined;
  useLayoutEffect(() => {
    if (!visibleQuery) return;
    const queries = shared.visibleQueries.current;
    queries.add(visibleQuery);
    p.onQueryVisible?.(visibleQuery);
    return () => { queries.delete(visibleQuery); };
  }, [visibleQuery, shared.visibleQueries, p.onQueryVisible]);
  useTabCompletion(visibleQuery, visibleQuery ? shared.tabStatus(visibleQuery)?.dismiss : undefined);
  const activeRef = useRef(active);
  activeRef.current = active;
  const activeTabRef = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  const lastFocusRequest = useRef<typeof focusRequest>(undefined);
  const searchRequestRevealed = useRef<string | null>(null);
  const revealSqlSearch = useRef<() => void>(() => {});
  function activateTab(id: string) {
    if (searchReveal) finishSearchReveal(searchReveal.requestId, true);
    setActiveId(id);
  }
  useEffect(() => {
    if (p.columns?.tabHosts) return;
    const node = activeTabRef.current;
    const strip = node?.parentElement;
    if (!node || !strip) return;
    const reveal = () => {
      if (strip.clientWidth)
        node.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [visibleId, Boolean(p.columns?.tabHosts)]);
  const [saving, setSaving] = useState(false);
  const [suspended, setSuspended] = useState(!visible);
  const pressure = useMemoryPressure();
  const canSuspend = !visible && !saving && !activeWork &&
    !fileSaving.has(visibleId) &&
    (activeFile
      ? !activeFile.deleted && activeFile.savedContent === (activeTextFile?.content ?? active.sql)
      : !active.id || !documentSync.sync.dirty(active));
  useEffect(() => {
    if (visible) {
      setSuspended(false);
      return;
    }
    if (!canSuspend || suspended) return;
    const timer = setTimeout(() => setSuspended(true), pressure ? 0 : SQL_IDLE_MS);
    return () => clearTimeout(timer);
  }, [visible, canSuspend, suspended, visibleId, pressure]);
  const renderEditor = visible || !suspended;
  const sqlPath = !activeTextFile && active.id ? modelPath(active.id) : undefined;
  useEffect(() => {
    if (!sqlPath) return;
    if (!renderEditor) {
      // The widget has already waited out the grace period.
      modelRetention.idle(sqlPath, true);
      return;
    }
    modelRetention.cancel(sqlPath);
    return () => modelRetention.idle(sqlPath);
  }, [modelRetention, renderEditor, sqlPath]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [exportRequest, setExportRequest] = useState<{
    source: QuerySource;
    name: string;
    snapshot?: { id: string; rowCount: number };
  }>();
  const exportOpener = useRef<HTMLElement | null>(null);
  const [findDocumentId, setFindDocumentId] = useState<string | null>(null);
  useEffect(() => {
    setFindDocumentId((id) =>
      id === visibleId && visible ? id : null,
    );
  }, [visibleId, visible]);
  const findField = useRef<HTMLInputElement | null>(null);
  const findFromMenu = useRef(false);
  const [saveName, setSaveName] = useState("");
  const [saveError, setSaveError] = useState("");
  const [executionSql, setExecutionSql] = useState(active.sql);
  const executableSqlReader = useRef<() => string | null | undefined>(
    () => undefined,
  );

  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  useLayoutEffect(() => {
    if (!visibleQuery) return;
    const readers = shared.selectedLines.current;
    readers.set(visibleQuery, () => {
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!editor || model?.uri.toString() !== modelPath(visibleQuery)) return;
      return selectedWholeLine(editor);
    });
    return () => { readers.delete(visibleQuery); };
  }, [visibleQuery, shared.selectedLines, modelPath]);
  const [mountedSqlEditor, setMountedSqlEditor] =
    useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  useEffect(() => {
    if (
      !focusRequest ||
      focusRequest === lastFocusRequest.current ||
      !visible ||
      !focused ||
      focusRequest.column !== column ||
      focusRequest.id !== visibleId
    )
      return;
    if (
      !activeTextFile &&
      mountedSqlEditor?.getModel()?.uri.toString() === modelPath(visibleId)
    ) {
      mountedSqlEditor.focus();
      lastFocusRequest.current = focusRequest;
      return;
    }
    // Text files can lazy-load their Monaco model. Focus the editable surface
    // when it is mounted, unless navigation has already gone elsewhere.
    const root = section.current;
    if (!root) return;
    const focusEditor = () => {
      const input = root.querySelector<HTMLElement>(
        ".editor-area .cm-content, .editor-area .native-edit-context, .editor-area textarea",
      );
      if (!input) return false;
      input.focus();
      lastFocusRequest.current = focusRequest;
      return true;
    };
    if (focusEditor()) return;
    const observer = new MutationObserver(() => {
      if (focusEditor()) observer.disconnect();
    });
    observer.observe(root, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [
    focusRequest,
    visible,
    focused,
    column,
    visibleId,
    activeTextFile,
    mountedSqlEditor,
    modelPath,
  ]);
  const sqlDiagnostics = useRef<ReturnType<typeof attachSqlDiagnostics> | null>(
    null,
  );
  useEffect(() => () => sqlDiagnostics.current?.dispose(), []);
  const restoreEditorFocus = useRef(false);
  const applyActiveSql = useRef(() => {});
  applyActiveSql.current = () => {
    const monaco = loadedMonaco();
    if (!active.id || activeTextFile || !monaco) return;
    const editor = editorRef.current,
      model = editor?.getModel();
    if (
      !editor ||
      !model ||
      model.uri.toString() !== modelPath(active.id) ||
      model.getValue() === active.sql
    )
      return;
    const before = model.getValue(),
      after = active.sql;
    let from = 0,
      oldEnd = before.length,
      newEnd = after.length;
    while (from < oldEnd && from < newEnd && before[from] === after[from])
      from++;
    while (
      oldEnd > from &&
      newEnd > from &&
      before[oldEnd - 1] === after[newEnd - 1]
    ) {
      oldEnd--;
      newEnd--;
    }
    const start = model.getPositionAt(from),
      end = model.getPositionAt(oldEnd);
    const selection = editor.getSelection(),
      scroll = editor.getScrollTop();
    // Remote changes must reach the model even while the agent's claim makes
    // the editor read-only. Editor.executeEdits rejects edits in that state.
    model.pushStackElement();
    model.pushEditOperations(
      selection ? [selection] : null,
      [
        {
          range: new monaco.Range(
            start.lineNumber,
            start.column,
            end.lineNumber,
            end.column,
          ),
          text: after.slice(from, newEnd),
        },
      ],
      () => (selection ? [selection] : null),
    );
    model.pushStackElement();
    if (selection) editor.setSelection(selection);
    editor.setScrollTop(scroll);
  };
  useEffect(() => {
    applyActiveSql.current();
    // Local keystroke renders and save acknowledgments may trail Monaco's latest
    // input. Only an explicit remote replacement may execute a programmatic edit.
  }, [active.id, active.externalSqlRevision, p.workspaceId]);
  const runAction = useRef<() => void>(() => {});
  const formatAction = useRef<() => void>(() => {});
  const saveAction = useRef<() => void>(() => {});
  const importInput = useRef<HTMLInputElement>(null);
  const group = useGroupRef();
  const pane = column === 0 ? "" : editorPanes[column];
  const prefix = pane ? pane + "-" : "";
  const editorPaneId = prefix + "editor";
  const resultsPaneId = prefix + "results";
  const layoutStorageKey = `miracle:editor-layout:${p.workspaceId}${pane ? ":" + pane : ""}`;
  const showSqlPanels = hasOpenDocuments && !activeTextFile;
  const defaultLayout = useMemo(() => {
    if (!showSqlPanels) return undefined;
    let layout = { editor: 55, results: 45 };
    try {
      const saved = localStorage.getItem(layoutStorageKey);
      if (saved) {
        const stored: unknown = JSON.parse(saved);
        if (isEditorLayout(stored)) layout = stored;
      }
    } catch {}
    return { [editorPaneId]: layout.editor, [resultsPaneId]: layout.results };
  }, [showSqlPanels, layoutStorageKey, editorPaneId, resultsPaneId]);
  const paneLayout = (editor: number, results: number) => ({
    [editorPaneId]: editor,
    [resultsPaneId]: results,
  });

  function openDocumentFind() {
    if (group.current?.getLayout()[editorPaneId] === 0)
      group.current.setLayout(paneLayout(55, 45));
    setFindDocumentId(active.id);
    findField.current?.focus();
    findField.current?.select();
  }
  useDocumentFindShortcut(
    section,
    visible && !activeTextFile && !!active.id && !!mountedSqlEditor,
    openDocumentFind,
  );
  useEffect(() => {
    const reset = () => group.current?.setLayout(paneLayout(55, 45));
    window.addEventListener("miracle:reset-layout", reset);
    return () => window.removeEventListener("miracle:reset-layout", reset);
  }, [group]);
  const [resultActionsTarget, setResultActionsTarget] = useState<HTMLSpanElement | null>(null);
  const [resultExpanded, setResultExpanded] = useState(true);
  const [resultMaximized, setResultMaximized] = useState(false);
  const [cursor, setCursor] = useState({ lineNumber: 1, column: 1 });
  const activeRun = runs[active.id];
  const savedResult = results[active.id];
  const result = savedResult?.columns.length ? savedResult : undefined;
  const commandCompleted =
    activeRun?.status === "completed" &&
    savedResult?.id === activeRun.resultSetId &&
    savedResult?.columns.length === 0;
  // Progress already explains these summaries; keep specific execution errors.
  const summarizedBatchError =
    activeRun?.batch &&
    ((activeRun.status === "failed" &&
      activeRun.error ===
        `Не удалось выполнить ${activeRun.batch.failed} из ${activeRun.batch.total} дат. Успешные результаты сохранены.`) ||
      (activeRun.status === "cancelled" &&
        activeRun.error ===
          "Пакет остановлен. Успешные результаты сохранены."));
  const runError =
    summarizedBatchError || activeRun?.status === "paused"
      ? undefined
      : activeRun?.error;
  const running =
    activeRun && ["running", "cancelling"].includes(activeRun.status);
  const paused = activeRun?.status === "paused";
  const unfinished = running || paused;
  const restoringRun = Boolean(active.runId && !activeRun);
  const launching = launchingTabs.has(active.id);
  const connection =
    active.id && !activeTextFile
      ? p.connections.find(
          (c) => c.id === (active.connectionId || p.activeConnectionId),
        )
      : undefined;
  const activeLanguage = sqlLanguageForEngine(connection?.engine);
  const activeLanguageRef = useRef(activeLanguage);
  activeLanguageRef.current = activeLanguage;
  const validationCatalog = useRef<SqlFunctionCatalog | undefined>(undefined);
  const getValidationOptions = () => ({
    engine: connection?.engine,
    database: active.database ?? connection?.database,
    catalog: active.catalog ?? connection?.catalog,
    schema: active.schema ?? connection?.schema,
    functions: validationCatalog.current,
    tables: connection ? p.metadata.getTables(connection.id) : undefined,
    isTableMissing: (table: SchemaTable) =>
      !!connection && p.metadata.isTableMissing(connection.id, table),
    hasLoadedColumns: (table: SchemaTable) =>
      !!connection && p.metadata.hasLoadedColumns(connection.id, table),
  });
  const validationOptions = useRef(getValidationOptions);
  validationOptions.current = getValidationOptions;
  useEffect(() => {
    if (!visible) return;
    sqlDiagnostics.current?.refresh();
  }, [
    visible, active.id, active.database, active.catalog, active.schema, connection?.id,
    connection?.engine, connection?.database, connection?.catalog, connection?.schema,
    p.metadata,
  ]);
  useEffect(() => {
    if (visible && connection)
      return p.metadata.subscribe(connection.id, () => {
        sqlDiagnostics.current?.metadataChanged();
      });
  }, [visible, connection?.id, p.metadata]);

  useLayoutEffect(() => {
    contexts.current[column] = () => {
      if (!visible || !active.id || activeFile) return {};
      const editor = editorRef.current,
        selection = editor?.getSelection();
      return {
        editorDocumentId: active.id,
        selection: selection
          ? editor?.getModel()?.getValueInRange(selection) || undefined
          : undefined,
      };
    };
    return () => { delete contexts.current[column]; };
  }, [contexts, column, visible, active.id, activeFile]);
  useEffect(() => {
    if (focused) projectSync?.contextChanged();
  }, [visibleId, focused, visible, projectSync]);
  useEffect(() => {
    if (column === 0) localStorage.setItem(activeStorage, visibleId);
  }, [visibleId, activeStorage]);
  useEffect(() => {
    if (active.id && !active.connectionId && p.activeConnectionId)
      patch(active.id, { connectionId: p.activeConnectionId });
  }, [p.activeConnectionId, active.connectionId, active.id, patch]);
  useEffect(() => {
    if (
      focused &&
      visible &&
      active.connectionId &&
      p.connections.some((c) => c.id === active.connectionId)
    )
      p.onConnectionChange(active.connectionId);
  }, [active.id, focused, visible]);
  useEffect(() => {
    if (!hasOpenDocuments) {
      setSaveOpen(false);
      setContextOpen(false);
    }
  }, [hasOpenDocuments]);
  revealSqlSearch.current = () => {
    const request = textReveal;
    const monaco = loadedMonaco();
    const editor = editorRef.current,
      model = editor?.getModel();
    if (
      !request || !monaco ||
      searchRequestRevealed.current === request.requestId ||
      activeTextFile ||
      !editor ||
      !model ||
      model.uri.toString() !== modelPath(visibleId)
    )
      return;
    searchRequestRevealed.current = request.requestId;
    if (group.current?.getLayout()[editorPaneId] === 0)
      group.current.setLayout(paneLayout(50, 50));
    finishTextReveal(request.requestId, revealMonacoText(editor, request));
  };
  useEffect(() => {
    if (searchReveal && visibleId !== searchReveal.documentId) {
      finishSearchReveal(searchReveal.requestId, true);
      return;
    }
    revealSqlSearch.current();
  }, [searchReveal, linkReveal, visibleId, active.sql, active.externalSqlRevision]);
  useEffect(() => {
    if (visible && connection?.id)
      p.metadata.activate(connection.id, {
        database: active.database ?? connection.database,
        engine: connection.engine,
        catalog: active.catalog ?? connection.catalog,
        schema: active.schema ?? connection.schema,
      });
  }, [
    visible,
    connection,
    active.database,
    active.catalog,
    active.schema,
    p.metadata,
    completionMetadata,
  ]);
  useEffect(() => {
    // Opening a saved query should provide the same diagnostics as typing a
    // completion, without enumerating every table in the remote catalog.
    if (!p.metadata.onDemand || !visible || !connection?.id ||
        !active.sql.trim() || active.sql.length > 200_000) return;
    const warm = () => {
      if (document.visibilityState === "hidden") {
        document.addEventListener("visibilitychange", warm, { once: true });
        return;
      }
      void completionMetadata.tables(connection.id, active.sql, {
        engine: connection.engine,
        catalog: active.catalog ?? connection.catalog,
        database: active.database ?? connection.database,
        schema: active.schema ?? connection.schema,
      }, active.sql + " ").catch(() => {});
    };
    const timer = setTimeout(warm, 450);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", warm);
    };
  }, [p.metadata, visible, connection, active.sql, active.database, active.catalog, active.schema, completionMetadata]);
  useEffect(() => {
    validationCatalog.current = undefined;
    if (!visible || !connection?.id) return;
    let active = true;
    void completionMetadata
      .functionCatalog(connection.id)
      .then((catalog) => {
        if (active) {
          validationCatalog.current = catalog;
          sqlDiagnostics.current?.refresh();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [visible, connection?.id, completionMetadata]);
  useEffect(() => {
    const monaco = loadedMonaco();
    if (!visible || !mountedSqlEditor || !monaco) return;
    const provider = monaco.languages.registerCompletionItemProvider(
      ["sql", clickhouseSqlLanguageId],
      {
        triggerCharacters: [".", '"', "`"],
        async provideCompletionItems(model, position, _context, token) {
          if (model !== editorRef.current?.getModel())
            return { suggestions: [] };
          const tab = activeRef.current;
          const connectionId = tab.connectionId || p.activeConnectionId;
          const selectedConnection = p.connections.find(
            (item) => item.id === connectionId,
          );
          const context = {
            database: tab.database ?? selectedConnection?.database,
            catalog: tab.catalog ?? selectedConnection?.catalog,
            schema: tab.schema ?? selectedConnection?.schema,
            engine: selectedConnection?.engine,
            url: selectedConnection?.url,
          };
          const sql = model.getValue();
          const modelVersion = model.getVersionId();
          const offset = model.getOffsetAt(position);
          const input = sqlCompletionInput(sql, offset, context.engine);
          const range = {
            startLineNumber: position.lineNumber,
            endLineNumber: position.lineNumber,
            startColumn: position.column - (offset - input.start),
            endColumn: position.column + (input.end - offset),
          };
          let tables: SchemaTable[] = connectionId
            ? p.metadata.getTables(connectionId)
            : [];
          let functions: SqlFunctionCatalog | undefined;
          if (connectionId) {
            const requests = [
              completionMetadata
                .tables(connectionId, input.sql, context, input.before)
                .then((value) => {
                  tables = value;
                }),
              completionMetadata.functionCatalog(connectionId).then((value) => {
                functions = value;
              }),
            ];
            // Do not hold basic dialect completions behind a slow/offline source.
            // Requests keep warming the per-connection cache for the next prefix.
            let timer: ReturnType<typeof setTimeout> | undefined;
            const ready = Promise.allSettled(requests).then(() => true);
            try {
              await Promise.race([
                ready,
                new Promise<false>((resolve) => {
                  timer = setTimeout(() => resolve(false), 300);
                }),
              ]);
            } finally {
              clearTimeout(timer);
            }
          }
          if (
            token.isCancellationRequested ||
            model !== editorRef.current?.getModel() ||
            modelVersion !== model.getVersionId() ||
            connectionId !==
              (activeRef.current.connectionId || p.activeConnectionId)
          )
            return { suggestions: [] };
          // Requests that exceed the deadline still publish incremental cache
          // pages; retain those suggestions while the rest is loading.
          if (connectionId) tables = p.metadata.getTables(connectionId);
          const snapshot = connectionId
            ? p.metadata.getSnapshot(connectionId)
            : undefined;
          const suggestions = sqlSuggestions(
            input.sql,
            input.before,
            tables,
            context,
            functions,
            {
              schemas: snapshot?.schemas,
              prefix: input.prefix,
              quotedIdentifier: input.quoted,
              limit: 200,
            },
          );
          const kinds = {
            keyword: monaco.languages.CompletionItemKind.Keyword,
            table: monaco.languages.CompletionItemKind.Struct,
            column: monaco.languages.CompletionItemKind.Field,
            schema: monaco.languages.CompletionItemKind.Module,
            function: monaco.languages.CompletionItemKind.Function,
          };
          return {
            // Recompute substring matches and prefix ranking on each keystroke,
            // including when an earlier query produced no suggestions.
            incomplete: true,
            suggestions: suggestions.map((suggestion) => ({
              ...suggestion,
              ...(input.quoted
                ? { filterText: sql.slice(input.start, offset) }
                : {}),
              kind: kinds[suggestion.kind],
              range,
            })),
          };
        },
      },
    );
    return () => provider.dispose();
  }, [
    visible,
    mountedSqlEditor,
    connection,
    p.activeConnectionId,
    p.connections,
    p.metadata,
    completionMetadata,
  ]);
  function readExecutableSql() {
    const tab = activeRef.current;
    const selectedConnection = p.connections.find(
      (item) => item.id === (tab.connectionId || p.activeConnectionId),
    );
    const editor = editorRef.current;
    const model = editor?.getModel();
    const position = editor?.getPosition();
    if (!model || !position || model.uri.toString() !== modelPath(tab.id))
      return undefined;
    const selection = editor?.getSelection();
    const selected = selection ? model.getValueInRange(selection).trim() : "";
    return (
      selected ||
      sqlStatementAt(
        model.getValue(),
        model.getOffsetAt(position),
        selectedConnection?.engine ?? "clickhouse",
      )
    );
  }
  function updateExecutableSql() {
    const sql = executableSqlReader.current();
    if (sql !== undefined) setExecutionSql(sql ?? "");
  }
  // Monaco keeps mount listeners for its lifetime; read the current connection.
  executableSqlReader.current = readExecutableSql;
  useEffect(() => {
    updateExecutableSql();
  }, [active.id, active.sql, connection?.engine]);
  const preferredAlias = useDateAlias();
  const formatEngine = connection?.engine ?? "clickhouse";
  const commentStyle = useSqlCommentStyle();
  const { settings: formatPreferences } = useSqlFormatPreferences(formatEngine);
  useEffect(() => {
    if (!mountedSqlEditor) return;
    // Monaco's global editor settings are shared across panes. Apply the
    // active dialect's indentation to its own model, including restored tabs.
    const { indent, tabSize } = formatPreferences;
    const applyIndent = () => mountedSqlEditor.getModel()?.updateOptions?.({
      tabSize, indentSize: indent === "tab" ? "tabSize" : indent, insertSpaces: indent !== "tab",
    });
    applyIndent();
    const subscription = mountedSqlEditor.onDidChangeModel?.(applyIndent);
    return () => subscription?.dispose();
  }, [mountedSqlEditor, formatPreferences.indent, formatPreferences.tabSize]);
  const dateMode = useMemo(() => {
    const alias = resolveSqlDateAlias(executionSql, connection?.engine, preferredAlias, active.dateRange?.alias);
    return hasDatePlaceholder(executionSql, connection?.engine, alias);
  }, [executionSql, connection?.engine, preferredAlias, active.dateRange?.alias]);

  async function startRun(tabId: string, source: QuerySource) {
    if ((await shared.startRun(tabId, source)) && !resultExpanded) {
      group.current?.setLayout(paneLayout(55, 45));
      setResultExpanded(true);
    }
  }
  function actOnRun(action: "resume" | "cancel") {
    return shared.actOnRun(active.id, action);
  }
  function getActiveQuery() {
    if (!visible || activeTextFileRef.current) return;
    const tab = activeRef.current;
    if (!tab.id || closingEditorTabs.current.has(tab.id) || workForId(tab.id))
      return;
    if (batchRequest || fileQueryActive(tab.id)) return;
    const conn = p.connections.find(
      (item) => item.id === (tab.connectionId || p.activeConnectionId),
    );
    if (!conn) {
      p.onOpenConnections();
      return;
    }
    const sql = readExecutableSql();
    if (sql === undefined) {
      p.onNotify("Редактор ещё открывает файл. Повторите запуск.", "info");
      return;
    }
    if (!sql) {
      p.onNotify(
        "Нет SQL для запуска. Поставьте курсор на запрос или выделите SQL.",
        "info",
      );
      return;
    }
    const source: QuerySource = {
      connectionId: conn.id,
      sql,
      database: tab.database ?? conn.database,
      catalog: tab.catalog ?? conn.catalog,
      schema: tab.schema ?? conn.schema,
    };
    const alias = resolveSqlDateAlias(sql, conn.engine, preferredAlias, tab.dateRange?.alias);
    return { tab, conn, source, alias };
  }
  function openQueryExport(opener: HTMLElement) {
    if (exportRequest) return;
    const query = getActiveQuery();
    if (!query || hasDatePlaceholder(query.source.sql, query.conn.engine, query.alias))
      return;
    exportOpener.current = opener;
    setExportRequest({ source: query.source, name: query.tab.name });
  }
  function openResultExport(opener: HTMLElement) {
    if (exportRequest || !result || (activeRun?.batch && unfinished)) return;
    exportOpener.current = opener;
    setExportRequest({
      source: result.source,
      name: active.name,
      snapshot: { id: result.id, rowCount: result.rowCount },
    });
  }
  async function run() {
    const query = getActiveQuery();
    if (!query) return;
    const { tab, conn, source, alias } = query;
    p.onConnectionChange(conn.id);
    if (hasDatePlaceholder(source.sql, conn.engine, alias)) {
      setBatchRequest({ tabId: tab.id, source, initial: tab.dateRange, alias });
      return;
    }
    try {
      await startRun(tab.id, source);
    } catch (error) {
      p.onNotify(error instanceof Error ? error.message : String(error), "error", "query");
    }
  }
  runAction.current = () => {
    if (!unfinished && !launching && !restoringRun) void run();
  };
  function formatActive() {
    if (
      !visible ||
      formatPreferences.disabled ||
      activeTextFileRef.current ||
      !activeRef.current.id ||
      workForId(activeRef.current.id)
    )
      return;
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    try {
      const source = model.getValue();
      const formatted = formatSql(source, formatEngine, formatPreferences)
        .replace(/\r?\n/g, model.getEOL());
      if (formatted !== source) {
        const selection = formatSelection(
          loadedMonaco()!, model, editor.getSelections() ?? [], source, formatted,
        );
        editor.pushUndoStop();
        editor.executeEdits("miracle.format", [
          {
            range: model.getFullModelRange(),
            text: formatted,
            forceMoveMarkers: true,
          },
        ], selection);
        editor.pushUndoStop();
      }
      editor.revealPositionInCenterIfOutsideViewport(editor.getPosition()!);
      editor.focus();
    } catch (e) {
      p.onNotify(
        `Не удалось форматировать SQL: ${(e as Error).message}`,
        "error",
      );
    }
  }
  formatAction.current = formatActive;
  saveAction.current = () => {
    const id = activeTextFileRef.current?.id ?? activeRef.current.id;
    if (!visible || !id || closingEditorTabs.current.has(id) || workForId(id))
      return;
    if (activeFile) {
      void saveProjectFile(activeFile.id);
      return;
    }
    if (isFileBackedQuery(activeRef.current)) {
      void documentSync.sync
        .flushEditor(id)
        .catch((error) => p.onNotify(describeError(error).details, "error"));
      return;
    }
    setSaveName(activeRef.current.name);
    setSaveError("");
    setSaveOpen(true);
  };
  async function importFiles(files: FileList | null) {
    if (!visible || !activeRef.current.id || !files) return;
    const added: string[] = [];
    for (const file of Array.from(files)) {
      if (!/\.sql$/i.test(file.name)) {
        p.onNotify(`Файл ${file.name}: нужен формат .sql`, "error");
        continue;
      }
      if (file.size > 262144) {
        p.onNotify(`Файл ${file.name} превышает 256 KiB`, "error");
        continue;
      }
      const id = await createQuery(column, {
        name: sqlFileName(file.name),
        sql: await file.text(),
        connectionId: p.activeConnectionId,
      });
      if (id) added.push(id);
    }
    if (added.length) setActiveId(added[0]);
    if (importInput.current) importInput.current.value = "";
  }
  function downloadFile() {
    const blob = new Blob([active.sql], {
      type: "application/sql;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = sqlFileName(active.name);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const mount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    setMountedSqlEditor(editor);
    editor.onDidDispose(() => {
      if (editorRef.current === editor) {
        editorRef.current = null;
        sqlDiagnostics.current?.dispose();
        sqlDiagnostics.current = null;
      }
      setMountedSqlEditor((current) => (current === editor ? null : current));
    });
    const updateModelLanguage = () => {
      const model = editor.getModel();
      if (model)
        monaco.editor.setModelLanguage(model, activeLanguageRef.current);
    };
    updateModelLanguage();
    applyActiveSql.current();
    sqlDiagnostics.current?.dispose();
    sqlDiagnostics.current = attachSqlDiagnostics(editor, monaco, () =>
      validationOptions.current(),
    );
    const executeAction = editor.addAction({
      id: "miracle.runSql",
      label: "Выполнить SQL",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      run: () => runAction.current(),
    });
    const format = editor.addAction({
      id: "miracle.formatSql",
      label: "Форматировать SQL",
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyL,
      ],
      contextMenuGroupId: "1_modification",
      contextMenuOrder: 1,
      run: () => formatAction.current(),
    });
    const save = editor.addAction({
      id: "miracle.saveSql",
      label: "Сохранить SQL",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => saveAction.current(),
    });
    editor.onDidDispose(() => {
      executeAction.dispose();
      format.dispose();
      save.dispose();
    });
    // Monaco can report position and selection together or individually.
    // Check both, but parse a long statement just once per event turn.
    let pendingStatement = false;
    const refreshStatement = () => {
      if (pendingStatement) return;
      pendingStatement = true;
      queueMicrotask(() => {
        pendingStatement = false;
        if (editorRef.current === editor) updateExecutableSql();
      });
    };
    editor.onDidChangeCursorPosition((e) => {
      refreshStatement();
      setCursor(e.position);
      patch(activeRef.current.id, {
        cursor: {
          lineNumber: e.position.lineNumber,
          column: e.position.column,
        },
      });
    });
    editor.onDidChangeCursorSelection(refreshStatement);
    editor.onDidChangeModel(() => {
      updateModelLanguage();
      updateExecutableSql();
    });
    editor.onDidChangeModel(() => revealSqlSearch.current());
    updateExecutableSql();
    editor.onDidScrollChange((e) => {
      patch(activeRef.current.id, { scrollTop: e.scrollTop });
    });
    const t = documentSync.sync.tabs.find(tab => tab.id === activeRef.current.id) ?? activeRef.current;
    if (t.cursor && editor.getSelection()?.isEmpty?.() !== false) editor.setPosition(t.cursor);
    if (t.scrollTop) editor.setScrollTop(t.scrollTop);
    revealSqlSearch.current();
  };
  const cancel = () => actOnRun("cancel");
  async function save() {
    const targetId = activeRef.current.id;
    if (
      !visible ||
      !targetId ||
      activeTextFileRef.current ||
      closingEditorTabs.current.has(targetId) ||
      workForId(targetId)
    )
      return;
    setSaving(true);
    setSaveError("");
    try {
      // Publish the local draft first: a saved-query update must not echo an
      // older server editor over keystrokes made during this explicit save.
      const savedId = await documentSync.sync.flushEditor(targetId);
      // Acknowledgements or agent edits may arrive while flushing. Keep the
      // original target even if focus changed, but save its latest revision.
      const t = documentSync.sync.tabs.find((tab) => tab.id === savedId);
      if (!t) throw new Error("SQL-файл был закрыт до сохранения");
      if (workForId(savedId))
        throw new ApiRequestError(
          "Агент работает с этим запросом. Ваш черновик сохранён.",
          423,
          "ENTITY_AGENT_LOCKED",
        );
      const c = p.connections.find(
        (c) => c.id === (t.connectionId || p.activeConnectionId),
      );
      if (!c) throw new Error("Сначала выберите подключение");
      const alias = resolveSqlDateAlias(t.sql, c.engine, preferredAlias, t.dateRange?.alias);
      const saved = await api<QueryDocument>(
        `/api/queries${t.queryId ? "/" + t.queryId : ""}`,
        {
          method: t.queryId ? "PATCH" : "POST",
          body: json({
            name: sqlFileName(saveName),
            connectionId: c.id,
            sql: t.sql,
            database: t.database ?? c.database,
            catalog: t.catalog ?? c.catalog,
            schema: t.schema ?? c.schema,
            ...(hasDatePlaceholder(t.sql, c.engine, alias) && t.dateRange
              ? { dateRange: { ...t.dateRange, alias: alias === DEFAULT_DATE_ALIAS ? undefined : alias } }
              : {}),
            ...(t.queryId ? { baseRevision: t.revision } : {}),
          }),
        },
      );
      acknowledge(
        t.id,
        t,
        {
          queryId: saved.id,
          revision: saved.revision,
          name: saved.name,
        },
        ["queryId", "revision"],
      );
      setSaveOpen(false);
      p.onQueriesChanged();
      p.onNotify("Запрос сохранён", "success");
    } catch (e) {
      setSaveError(describeError(e).details);
    } finally {
      setSaving(false);
    }
  }
  const closingDeletedDraft = files.find(
    (file) => file.id === closeFileId && file.deleted,
  );
  const closingSource = sqlTabs.find(t => t.id === closeFileId && t.boardSource);
  function dragTab(event: React.DragEvent, id: string) {
    event.dataTransfer.setData(
      SQL_TAB_DRAG_TYPE,
      JSON.stringify({ workspaceId: p.workspaceId, id, group: column }),
    );
    event.dataTransfer.effectAllowed = "move";
  }
  const tabHost = p.columns?.tabHosts?.[column];
  const tabSlots = p.columns?.tabSlots?.[column];
  const selectedTabId = p.columns?.notebookActive?.[column]
    ? undefined
    : visibleId;
  const showHeader = (doc: { id: string }) =>
    !p.columns?.hiddenTabHeaders?.some((tab) => tab.group === column && tab.id === doc.id);
  const documentTabs = [
      ...sqlTabs.filter(showHeader).map((t) => {
        const file = filesById.get(t.id);
        const name = file?.name ?? t.name;
        const work = headerWorkForId(t.id);
        const status = work ? undefined : shared.tabStatus(t.id);
        const title = t.boardSource
          ? `Источник «${name}». Выполнение всего SQL обновит данные.`
          : file?.path ?? t.projectPath ?? name;
        const draftTitle = t.boardSource
          ? boardSourceChanged(t) && "Изменения SQL не применены к таблице"
          : file || isFileBackedQuery(t)
            ? (file ? file.savedContent !== t.sql : documentSync.sync.dirty(t)) &&
              "Есть несохранённые изменения"
            : !t.queryId && "Личный черновик";
        return (
          <div
            key={t.id}
            ref={t.id === selectedTabId ? activeTabRef : undefined}
            className={`query-tab ${t.id === selectedTabId ? "active" : ""}${work ? " agent-work-active" : ""}`}
            data-tab-status={status?.state}
            style={workStyle(work)}
          >
            <button
              role="tab"
              aria-selected={t.id === selectedTabId}
              aria-description={status?.label}
              title={status ? title + "\n" + status.label : title}
              draggable={Boolean(p.columns)}
              onDragStart={(event) => dragTab(event, t.id)}
              onClick={() => activateTab(t.id)}
            >
              {status ? <TabStatusIcon state={status.state} />
                : t.boardSource ? <Table size={13} /> : <Code size={13} />}
              <span>{file?.deleted ? `${name} (черновик)` : name}</span>
              <AgentWorkIndicator work={work} compact />
              {draftTitle && <i className="unsaved-dot" title={draftTitle} />}
            </button>
            <IconButton
              data-close-tab
              label={`Закрыть вкладку ${name}`}
              disabled={
                ["running", "cancelling", "paused"].includes(
                  runs[t.id]?.status || "",
                ) ||
                fileSaving.has(t.id)
              }
              onClick={() => {
                if (file) closeProjectFile(file);
                else void closeDocumentTab(t.id);
              }}
            >
              <X size={12} />
            </IconButton>
          </div>
        );
      }),
      ...textFiles.filter(showHeader).map((file) => {
        const work = headerWorkForId(file.id);
        return (
          <div
            className={`query-tab ${file.id === selectedTabId ? "active" : ""}${work ? " agent-work-active" : ""}`}
            style={workStyle(work)}
            key={file.id}
            ref={file.id === selectedTabId ? activeTabRef : undefined}
          >
            <button
              role="tab"
              title={file.path}
              draggable={Boolean(p.columns)}
              onDragStart={(event) => dragTab(event, file.id)}
              aria-selected={file.id === selectedTabId}
              onClick={() => activateTab(file.id)}
            >
              <Code size={13} />
              <span>{file.deleted ? `${file.name} (черновик)` : file.name}</span>
              <AgentWorkIndicator work={work} compact />
              {file.content !== file.savedContent && (
                <i className="unsaved-dot" title="Есть несохранённые изменения" />
              )}
            </button>
            <IconButton
              data-close-tab
              label={`Закрыть вкладку ${file.name}`}
              disabled={fileSaving.has(file.id)}
              onClick={() => closeProjectFile(file)}
            >
              <X size={12} />
            </IconButton>
          </div>
        );
      }),
  ];
  useLayoutEffect(() => {
    if (!tabSlots || (tabSlots.size === documentTabs.length &&
      documentTabs.every(tab => tabSlots.has(tab.key!)))) return;
    p.columns?.onTabIdsChange?.(column, documentTabs.map(tab => tab.key!));
  });
  if (!visible && !hasOpenDocuments && !exportRequest && !p.columns)
    return null;
  return (
    <section
      className="sql-workspace"
      ref={section}
      data-editor-column={column}
      data-agent-window={visibleId ? "editor:" + visibleId : undefined}
      onFocusCapture={() => p.columns?.onFocus(column)}
      onPointerDownCapture={() => p.columns?.onFocus(column)}
      aria-label="Редактор проекта"
      onKeyDownCapture={(event) => {
        const style = sqlCommentShortcut(event.nativeEvent, commentStyle);
        if (
          style && visible && !activeTextFile && mountedSqlEditor?.hasTextFocus() &&
          !event.defaultPrevented && !event.getModifierState("AltGraph")
        ) {
          event.preventDefault();
          event.stopPropagation();
          const monaco = loadedMonaco();
          if (monaco && !event.repeat && !activeWork && !readOnlyFiles.has(active.id))
            toggleSqlComment(mountedSqlEditor, monaco, style, formatEngine);
          return;
        }
      }}
      // Monaco's EditContext uses a div, which document-level canvas shortcuts
      // do not recognize as an input. Let the editor handle keys, then isolate
      // them from the adjacent board (including Space and Backspace/Delete).
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
    >
      {documentSync.error && (
        <div className="query-error">
          <ErrorBox>{documentSync.error}</ErrorBox>
          <button
            className="text-button"
            onClick={() => void documentSync.retry().catch(() => {})}
          >
            Повторить сохранение
          </button>
        </div>
      )}
      {p.columns?.tabHosts ? (
        // The trailing host shows new headers immediately, before the parent
        // assigns their individual positions in the mixed tab strip.
        tabHost && documentTabs.map(tab =>
          createPortal(tab, tabSlots?.get(tab.key!) ?? tabHost, tab.key))
      ) : (
        <div className="sql-tabs-bar">
          <div
            className="query-tabs"
            role="tablist"
            aria-label="Файлы и запросы"
          >
            {documentTabs}
            <IconButton
              label="Новый SQL-файл"
              onClick={() => void createQuery(column)}
            >
              <Plus size={14} />
            </IconButton>
          </div>
          <div className="sql-pane-controls">
            <IconButton
              label="Развернуть редактор"
              onClick={() => p.onMaximize(column)}
            >
              <ArrowsOutSimple size={16} />
            </IconButton>
            <IconButton
              label="Свернуть редактор"
              onClick={() => p.onCollapse(column)}
            >
              <Minus size={16} />
            </IconButton>
          </div>
        </div>
      )}
      {activeFile && (activeFile.deleted || fileErrors[activeFile.id]) && (
        <div className="query-error" role="alert">
          <ErrorBox>
            {activeFile.deleted
              ? "Файл удалён с диска. Вы можете скачать его черновик."
              : fileErrors[activeFile.id]}
          </ErrorBox>
          {!activeFile.deleted && (
            <button
              className="text-button"
              disabled={Boolean(activeWork) || fileSaving.has(activeFile.id)}
              onClick={() => void saveProjectFile(activeFile.id)}
            >
              Повторить сохранение
            </button>
          )}
          <button
            className="text-button"
            onClick={() => downloadProjectDraft(activeFile)}
          >
            Скачать мой черновик
          </button>
          {!activeFile.deleted && (
            <button
              className="text-button"
              disabled={Boolean(activeWork) || fileSaving.has(activeFile.id)}
              onClick={() => {
                if (
                  window.confirm(
                    "Заменить ваш черновик версией с диска? Несохранённые изменения будут потеряны.",
                  )
                )
                  void reloadProjectFile(activeFile.id);
              }}
            >
              Загрузить с диска
            </button>
          )}
        </div>
      )}
      {exportRequest && (
        <SqlQueryExport
          exportFolder={duckDBExportFolder(p.connections)}
          {...exportRequest}
          onClose={() => {
            setExportRequest(undefined);
            requestAnimationFrame(() => exportOpener.current?.focus());
          }}
          onComplete={({ path, rowCount }) => {
            p.onProjectFileSaved?.();
            p.metadata.refresh(LOCAL_DUCKDB_ID);
            p.onNotify(
              `Сохранено строк: ${rowCount.toLocaleString("ru-RU")}. ${path}`,
              "success",
            );
          }}
        />
      )}
      {activeTextFile ? (
        renderEditor && <ProjectTextEditor
          workspaceId={p.workspaceId}
          modelPath={modelPath(activeTextFile.id)}
          file={activeTextFile}
          wikiLinks={p.fileWikiLinks?.(activeTextFile.path, column)}
          sqlFormatting={visible && !activeWork ? {
            engine: p.connections.find((item) => item.id === p.activeConnectionId)?.engine,
            onNotify: p.onNotify,
          } : undefined}
          markdownSnapshots={markdownSnapshots.current}
          onInsertionCaret={position => shared.markdownCarets.current.set(activeTextFile.id, position)}
          resultReveal={shared.resultReveal?.id === activeTextFile.id ? shared.resultReveal : undefined}
          onResultRevealed={() => shared.setResultReveal(undefined)}
          saving={fileSaving.has(activeTextFile.id)}
          readOnly={readOnlyFiles.has(activeTextFile.id)}
          onChange={(content) =>
            shared.editTextFile(activeTextFile.id, content)
          }
          onSave={() => void saveProjectFile(activeTextFile.id)}
          revealRequest={textReveal}
          onRevealComplete={finishTextReveal}
        />
      ) : hasOpenDocuments ? (
        <>
          <div className="sql-toolbar">
            <div className="sql-toolbar-context">
              <div className="sql-connection">
                {connection ? <ConnectionIcon engine={connection.engine} size={14} /> : <Database size={14} aria-hidden="true" />}
                <Select
                  aria-label="Подключение запроса"
                  disabled={Boolean(activeWork)}
                  value={connection?.id || ""}
                  placeholder="Выберите источник"
                  options={p.connections.map((c) => ({
                    value: c.id,
                    label: c.name,
                    icon: <ConnectionIcon engine={c.engine} />,
                  }))}
                  onValueChange={(value) => {
                    if (workForId(active.id)) return;
                    const c = p.connections.find((c) => c.id === value);
                    patch(active.id, {
                      connectionId: value,
                      database: c?.database,
                      catalog: c?.catalog,
                      schema: c?.schema,
                    });
                    p.onConnectionChange(value);
                  }}
                />
              </div>
            </div>
            <div className="sql-toolbar-actions">
              <AgentWorkIndicator work={activeWork} />
              <input
                ref={importInput}
                type="file"
                accept=".sql"
                multiple
                hidden
                onChange={(e) => void importFiles(e.target.files)}
              />
              <IconButton
                label="Сохранить SQL-файл"
                data-shortcut="Mod+S"
                disabled={
                  Boolean(activeWork) ||
                  Boolean(
                    activeFile &&
                    (activeFile.deleted || fileSaving.has(activeFile.id)),
                  )
                }
                onClick={() => saveAction.current()}
              >
                <FloppyDisk size={16} />
              </IconButton>
              <IconButton
                label={
                  dateMode
                    ? "Экспорт Parquet доступен для запросов без диапазона дат"
                    : "Сохранить результат в Parquet"
                }
                disabled={
                  Boolean(activeWork) ||
                  Boolean(exportRequest) ||
                  unfinished ||
                  launching ||
                  restoringRun ||
                  dateMode
                }
                aria-expanded={Boolean(exportRequest)}
                onClick={(event) => openQueryExport(event.currentTarget)}
              >
                <FileArrowDown size={16} />
              </IconButton>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <IconButton label="Действия SQL">
                    <DotsThree size={20} />
                  </IconButton>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    className="dropdown-menu"
                    align="end"
                    sideOffset={6}
                    collisionPadding={8}
                    onCloseAutoFocus={(event) => {
                      if (findFromMenu.current) {
                        findFromMenu.current = false;
                        event.preventDefault();
                        findField.current?.focus();
                        return;
                      }
                      if (contextOpen) {
                        event.preventDefault();
                        return;
                      }
                      if (!restoreEditorFocus.current) return;
                      restoreEditorFocus.current = false;
                      if (editorRef.current) {
                        event.preventDefault();
                        editorRef.current.focus();
                      }
                    }}
                  >
                    <DropdownMenu.Item
                      disabled={!mountedSqlEditor}
                      onSelect={() => {
                        findFromMenu.current = true;
                        openDocumentFind();
                      }}
                    >
                      <MagnifyingGlass size={16} /> Найти в SQL
                      <span>{formatShortcut("Mod+F")}</span>
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      onSelect={() => importInput.current?.click()}
                    >
                      <FolderOpen size={16} /> Открыть .sql файлы
                    </DropdownMenu.Item>
                    <DropdownMenu.Item onSelect={downloadFile}>
                      <DownloadSimple size={16} /> Скачать .sql файл
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    {connection && connection.id !== LOCAL_DUCKDB_ID && (
                      <DropdownMenu.Item onSelect={() => setContextOpen(true)}>
                        <Database size={16} /> Контекст запроса
                      </DropdownMenu.Item>
                    )}
                    <DropdownMenu.Item
                      disabled={Boolean(activeWork) || formatPreferences.disabled}
                      onSelect={() => {
                        restoreEditorFocus.current = true;
                        formatActive();
                      }}
                    >
                      <TextAlignLeft size={16} /> Форматировать SQL
                      <span>{formatShortcut("Mod+Alt+L")}</span>
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item
                      onSelect={() =>
                        group.current?.setLayout(paneLayout(55, 45))
                      }
                    >
                      <Rows size={16} /> Восстановить размеры SQL и результата
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              {unfinished ? (
                <button
                  className="button run-button stopping"
                  data-tooltip={activeRun.status === "cancelling" ? "Запрос останавливается" : "Остановить запрос"}
                  onClick={cancel}
                  disabled={
                    Boolean(activeWork) ||
                    activeRun.status === "cancelling" ||
                    !!runActions[active.id]
                  }
                >
                  <Square weight="fill" size={11} />
                  {activeRun.status === "cancelling"
                    ? "Остановка…"
                    : "Остановить"}
                </button>
              ) : (
                <button
                  className="button run-button"
                  data-shortcut="Mod+Enter"
                  data-tooltip={
                    dateMode
                      ? "Выполнить запрос для диапазона дат"
                      : "Выполнить запрос под курсором или выделенный SQL"
                  }
                  disabled={
                    Boolean(activeWork) ||
                    launching ||
                    restoringRun ||
                    Boolean(activeFile && pathMutating(activeFile.path))
                  }
                  onClick={run}
                >
                  {launching ? (
                    <Spinner />
                  ) : dateMode ? (
                    <CalendarBlank size={14} />
                  ) : (
                    <Play weight="fill" size={12} />
                  )}
                  {launching
                    ? "Запускаем…"
                    : dateMode
                      ? "По датам"
                      : active.boardSource && executionSql.trim() === active.sql.trim()
                        ? "Обновить таблицу"
                        : "Выполнить"}
                  <span className="shortcut" aria-hidden="true">{formatShortcut("Mod+Enter")}</span>
                </button>
              )}
            </div>
          </div>
          <Group
            key={layoutStorageKey}
            orientation="vertical"
            groupRef={group}
            defaultLayout={defaultLayout}
            onLayoutChanged={(sizes) => {
              const l = {
                editor: sizes[editorPaneId],
                results: sizes[resultsPaneId],
              };
              // A hidden or not-yet-registered group may briefly report no usable
              // sizes. Keep the last real layout for the next SQL tab mount.
              if (!isEditorLayout(l)) return;
              localStorage.setItem(layoutStorageKey, JSON.stringify(l));
              setResultExpanded((l.results || 0) > 0);
              setResultMaximized(l.editor === 0);
            }}
            className="editor-results-group"
          >
            <Panel
              id={editorPaneId}
              defaultSize="55%"
              minSize="100px"
              collapsible
            >
              <div
                className={`editor-area${activeWork ? " agent-work-active" : ""}`}
                style={workStyle(activeWork)}
              >
                {findDocumentId === active.id && mountedSqlEditor && (
                  <MonacoDocumentFind
                    scope="SQL"
                    editor={mountedSqlEditor}
                    field={findField}
                    onClose={() => {
                      setFindDocumentId(null);
                      mountedSqlEditor.focus();
                    }}
                  />
                )}
                {renderEditor && editorOverlays && (
                  <Editor
                    path={modelPath(active.id)}
                    defaultValue={active.sql}
                    onChange={(value) => patch(active.id, { sql: value || "" })}
                    language={activeLanguage}
                    onMount={mount}
                    saveViewState
                    keepCurrentModel
                    loading={
                      <div className="editor-loading">
                        <Spinner />
                        Открываем редактор…
                      </div>
                    }
                    options={{
                      readOnly:
                        Boolean(activeWork) || readOnlyFiles.has(active.id),
                      overflowWidgetsDomNode: editorOverlays,
                      fixedOverflowWidgets: true,
                      fontSize: 13,
                      lineHeight: 23,
                      minimap: { enabled: false },
                      scrollBeyondLastLine: false,
                      padding: { top: 18, bottom: 14 },
                      lineNumbersMinChars: 3,
                      renderLineHighlight: "line",
                      renderValidationDecorations: "on",
                      automaticLayout: true,
                      wordWrap: "off",
                      rulers: [formatPreferences.maxLineLength || AUTO_SQL_RULER_COLUMN],
                      ariaLabel: "Редактор SQL",
                      quickSuggestions: true,
                      suggestFontSize: completionFontSize,
                      suggestLineHeight: completionRowHeight,
                      overviewRulerLanes: 0,
                      hideCursorInOverviewRuler: true,
                      scrollbar: {
                        verticalScrollbarSize: 7,
                        horizontalScrollbarSize: 7,
                      },
                      stickyScroll: { enabled: false },
                    }}
                  />
                )}
                <SqlRelationColors
                  editor={visible ? mountedSqlEditor : null}
                  engine={connection?.engine}
                  connectionId={connection?.id}
                  database={active.database ?? connection?.database ?? active.schema ?? connection?.schema}
                  metadata={p.metadata}
                />
                <div className="editor-status">
                  <span>
                    {connection ? `${connectionTypeNames[connection.engine]} SQL` : "SQL"}
                  </span>
                  <span>
                    Стр {cursor.lineNumber}, стлб {cursor.column}
                    <span className="footer-divider" />
                    UTF-8
                  </span>
                </div>
              </div>
            </Panel>
            <Separator
              className="resize-separator horizontal"
              onDoubleClick={() => group.current?.setLayout(paneLayout(55, 45))}
              aria-label="Размер редактора и результатов"
            />
            <Panel
              id={resultsPaneId}
              defaultSize="45%"
              minSize="120px"
              collapsible
            >
              <div className="query-results">
                <div className="results-heading">
                  <span>
                    <Table size={15} />
                    <strong>Результат</strong>
                    {result && (
                      <span className="result-dimensions" data-tooltip="Строки × столбцы">
                        {result.rowCount.toLocaleString("ru-RU")}×{result.columns.length.toLocaleString("ru-RU")}
                      </span>
                    )}
                  </span>
                  <div className="result-table-actions">
                    {activeRun && (
                      <span className={`run-status ${activeRun.status}`}>
                        {running ? (
                          <Spinner />
                        ) : activeRun.status === "completed" ? (
                          <CheckCircle size={13} />
                        ) : (
                          <WarningCircle size={13} />
                        )}
                        <span>
                          {running
                            ? "Выполняется"
                            : activeRun.status === "completed"
                              ? activeRun.batch
                                ? `${((activeRun.elapsedMs ?? new Date(activeRun.finishedAt || 0).getTime() - new Date(activeRun.startedAt).getTime()) / 1000).toFixed(2)} с`
                                : "Выполнен"
                              : paused
                                ? "Приостановлен"
                                : activeRun.status === "cancelled"
                                  ? "Отменён"
                                  : activeRun.status === "interrupted"
                                    ? "Прерван"
                                    : "Ошибка"}
                        </span>
                        {visible && !activeRun.batch && <QueryDuration run={activeRun} />}
                      </span>
                    )}
                    <span className="result-table-actions-slot" ref={setResultActionsTarget} />
                    {result && (
                      <IconButton
                        label="Сохранить снимок результата в Parquet"
                        disabled={Boolean(exportRequest || (activeRun?.batch && unfinished))}
                        onClick={(event) =>
                          openResultExport(event.currentTarget)
                        }
                      >
                        <FileArrowDown size={15} />
                      </IconButton>
                    )}
                    {result && (
                      <ResultCanvasActions
                        result={result}
                        disabled={Boolean(activeRun?.batch && unfinished)}
                        targets={[
                          ...(p.resultCanvases ?? []),
                          ...shared.textFiles.filter((file) => !file.deleted && isMarkdownFile(file.path)).map((file) => ({
                            kind: "markdown" as const, id: file.id, name: file.name, path: file.path,
                            disabled: fileSaving.has(file.id) || readOnlyFiles.has(file.id) || pathMutating(file.path) || Boolean(workForId(file.id)),
                          })),
                        ]}
                        onMarkdown={shared.insertResultIntoFile}
                        onNotify={p.onNotify}
                      />
                    )}
                    <IconButton
                      label={
                        resultMaximized
                          ? "Восстановить запрос и результат"
                          : "Развернуть результат"
                      }
                      onClick={() => {
                        const panels = group.current;
                        if (!panels) return;
                        panels.setLayout(
                          panels.getLayout()[editorPaneId] === 0
                            ? paneLayout(50, 50)
                            : paneLayout(0, 100),
                        );
                      }}
                    >
                      {resultMaximized ? (
                        <ArrowsInSimple size={13} />
                      ) : (
                        <ArrowsOutSimple size={13} />
                      )}
                    </IconButton>
                  </div>
                </div>
                {visible && activeRun?.batch && (
                  <DateBatchProgress
                    run={activeRun}
                    onResume={() => void actOnRun("resume")}
                    action={runActions[active.id]}
                    actionError={runActionErrors[active.id]}
                  />
                )}
                {trackingErrors[active.id] && (
                  <div className="query-error">
                    <ErrorBox
                      error={trackingErrors[active.id].message}
                      title="Не удалось получить статус или результат запроса."
                      hint="Нажмите «Обновить результат», чтобы проверить текущий запуск. Повторно выполнять SQL не требуется."
                    />
                    <small>
                      {trackingErrors[active.id].paused
                        ? "Не удалось обновить статус или результат. Выполнение на сервере продолжается независимо от этой вкладки."
                        : "Связь с сервером прервалась. Повторяем обновление…"}
                    </small>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        const runId = activeRun?.id || active.runId;
                        if (runId) void track(active.id, runId);
                      }}
                    >
                      Обновить результат
                    </button>
                  </div>
                )}
                {runError && (
                  <div className="query-error">
                    <ErrorBox key={activeRun?.id} context="query">{runError}</ErrorBox>
                  </div>
                )}
                {result && activeRun && result.id !== activeRun.resultSetId && (
                  <div className="query-error">
                    <small>Показан результат предыдущего запуска.</small>
                  </div>
                )}
                {result ? (
                  <ResultTable
                    key={result.id}
                    result={result}
                    visible={visible && resultExpanded}
                    actionsTarget={resultActionsTarget}
                    onNotify={p.onNotify}
                  />
                ) : commandCompleted ? (
                  <EmptyState
                    icon={<CheckCircle size={27} />}
                    title="Команда выполнена"
                    description="База данных не вернула таблицу."
                  />
                ) : runError ? null : !p.connections.length ? (
                  <EmptyState
                    icon={<Database size={27} />}
                    title="Подключите первый источник"
                    description="Добавьте подключение ClickHouse, Trino или JDBC, чтобы выполнить SQL-запрос."
                    action={
                      <button
                        className="button primary"
                        onClick={p.onOpenConnections}
                      >
                        <Plus size={16} /> Подключить источник
                      </button>
                    }
                  />
                ) : (
                  <EmptyState
                    icon={<Table size={27} />}
                    title={
                      paused
                        ? "Серия ожидает продолжения"
                        : running
                          ? "Запрос выполняется"
                          : "Здесь появятся ваши данные"
                    }
                    description={
                      paused
                        ? "Продолжите с неудачной даты или остановите серию."
                        : running
                          ? activeRun?.batch
                            ? "Строки появятся после первого успешного запроса."
                            : "Результат сохранится после завершения запроса."
                          : "Выберите источник, напишите SQL и нажмите «Выполнить»."
                    }
                    action={
                      !unfinished && (
                        <span className="keyboard-hint">
                          <kbd>{formatShortcut("Mod")}</kbd>
                          <span>+</span>
                          <kbd>Enter</kbd>
                        </span>
                      )
                    }
                  />
                )}
              </div>
            </Panel>
          </Group>
        </>
      ) : null}
      <Modal
        open={Boolean(closeFileId && owns(closeFileId))}
        onOpenChange={(open) => {
          if (!open) setCloseFileId(null);
        }}
        title={
          closingSource ? "Закрыть источник SQL?" :
          closingDeletedDraft ? "Закрыть черновик?" : "Сохранить изменения?"
        }
        description={
          closingSource
            ? `Изменения SQL не применены к таблице «${closingSource.name}». При закрытии вкладки черновик будет потерян.`
            : closingDeletedDraft
            ? "Файл удалён с диска. Скачайте черновик, если хотите сохранить его."
            : "В файле есть несохранённые изменения."
        }
        className="save-changes-dialog"
      >
        <div className="modal-actions">
          <button className="button" onClick={() => setCloseFileId(null)}>
            Отмена
          </button>
          <button
            className="button"
            disabled={Boolean(closeFileId && fileSaving.has(closeFileId))}
            onClick={() => {
              if (closeFileId) void closeDocumentTab(closeFileId, true);
            }}
          >
            Закрыть без сохранения
          </button>
          {closingSource ? null : closingDeletedDraft ? (
            <button
              className="button primary"
              onClick={() => downloadProjectDraft(closingDeletedDraft)}
            >
              Скачать черновик
            </button>
          ) : (
            <button
              className="button primary"
              disabled={Boolean(
                closeFileId &&
                (fileSaving.has(closeFileId) || workForId(closeFileId)),
              )}
              onClick={async () => {
                if (!closeFileId) return;
                const id = closeFileId;
                if (await saveProjectFile(id)) await closeDocumentTab(id);
              }}
            >
              Сохранить и закрыть
            </button>
          )}
        </div>
      </Modal>
      <Modal
        open={
          contextOpen &&
          Boolean(connection && connection.id !== LOCAL_DUCKDB_ID) &&
          !activeTextFile
        }
        onOpenChange={setContextOpen}
        title="Контекст запроса"
        onCloseAutoFocus={(event) => {
          if (editorRef.current) {
            event.preventDefault();
            editorRef.current.focus();
          }
        }}
      >
        {connection && (
          <>
            {connection.engine === "trino" || connection.engine === "jdbc" ? (
              <>
                <label>
                  Каталог
                  <input
                    aria-label="Каталог запроса"
                    disabled={Boolean(activeWork)}
                    value={active.catalog ?? connection.catalog ?? ""}
                    placeholder="catalog"
                    onChange={(e) =>
                      patch(active.id, { catalog: e.target.value })
                    }
                  />
                </label>
                <label>
                  Схема
                  <input
                    aria-label="Схема запроса"
                    disabled={Boolean(activeWork)}
                    value={active.schema ?? connection.schema ?? ""}
                    placeholder="schema"
                    onChange={(e) =>
                      patch(active.id, { schema: e.target.value })
                    }
                  />
                </label>
              </>
            ) : (
              <label>
                База
                <input
                  aria-label="База запроса"
                  disabled={Boolean(activeWork)}
                  value={active.database ?? connection.database ?? ""}
                  placeholder="default"
                  onChange={(e) =>
                    patch(active.id, { database: e.target.value })
                  }
                />
              </label>
            )}
            <div className="modal-actions">
              <button
                className="button primary"
                onClick={() => setContextOpen(false)}
              >
                Готово
              </button>
            </div>
          </>
        )}
      </Modal>
      <DateBatchDialog
        open={Boolean(batchRequest && owns(batchRequest.tabId))}
        initial={batchRequest?.initial}
        alias={batchRequest?.alias}
        onOpenChange={(open) => {
          if (!open) setBatchRequest(null);
        }}
        onSubmit={async (options) => {
          if (!batchRequest) return;
          await startRun(batchRequest.tabId, {
            ...batchRequest.source,
            dateRange: { ...options, alias: batchRequest.alias === DEFAULT_DATE_ALIAS ? undefined : batchRequest.alias },
          });
          setBatchRequest(null);
        }}
      />
      <Modal
        open={saveOpen}
        dismissible={!saving}
        onOpenChange={setSaveOpen}
        title="Сохранить SQL-файл"
        description="Запрос сохранится в вашей рабочей области."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            Название
            <input
              autoFocus
              required
              disabled={saving || Boolean(activeWork)}
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="Выручка по месяцам"
              maxLength={160}
            />
          </label>
          {saveError && <ErrorBox>{saveError}</ErrorBox>}
          <div className="modal-actions">
            <button
              type="button"
              className="button"
              onClick={() => setSaveOpen(false)}
              disabled={saving}
            >
              Отмена
            </button>
            <button
              className="button primary"
              disabled={saving || Boolean(activeWork)}
            >
              {saving ? <Spinner /> : "Сохранить"}
            </button>
          </div>
        </form>
      </Modal>
    </section>
  );
}
